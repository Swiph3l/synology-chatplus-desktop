import type {
  ProviderNotification,
  ProviderUnreadAdapter,
  ProviderUnreadSnapshot,
} from "./providers/types";
import { currentReadArrivals, readCapabilities } from "./providers/read";
import { nativeBridge, type NativeBridgeHost } from "./native-bridge";

type ReadSurface = ProviderUnreadSnapshot["readSurface"];
// Bound the handoff to four ordinary WebKit polling intervals.
const webkitReadWindowMs = 2_000;

function sameSurface(previous: ReadSurface, current: ReadSurface) {
  return (
    previous !== undefined &&
    previous.controls.length > 0 &&
    previous.controls.length === current?.controls.length &&
    previous.controls.every(
      (control, index) => control === current.controls[index],
    )
  );
}

export interface ProviderHostWindow extends NativeBridgeHost {
  readonly __chatplusUnreadObservationEpoch?: string;
  __chatplusExtendedActivity?: (enabled: boolean) => void;
  __chatplusSetForeground?: (
    foreground: boolean,
    generation: number,
    incomingSequence?: number,
  ) => void;
  __chatplusNotificationConversation?: (tag: string) => string | null;
  __chatplusIsViewingNotification?: (
    notification: ProviderNotification,
  ) => boolean;
  __chatplusAcceptRead?: (
    arrivals: number[],
    completeThrough?: number | null,
  ) => void;
  __chatplusWebkitQueued?: (key: string) => void;
  __chatplusCompleteArrival?: (arrival: number, key?: string) => void;
  __chatplusMarkCurrentRead?: () => boolean;
  __chatplusCurrentChannelReadStep?: ProviderUnreadAdapter["currentChannelReadStep"];
  __chatplusReadAllStep?: (
    operation: string,
  ) => import("./providers/discord-read").InboxReadStatus;
  __chatplusAcknowledgeAllLocal?: (through: number) => void;
  __chatplusPrepareToastRead?: (
    notification: ProviderNotification,
    expectedGeneration: number,
    expectedIncoming: number,
  ) => boolean;
}

export function installUnreadAdapter(
  adapter: ProviderUnreadAdapter,
  document: Document,
  host: ProviderHostWindow,
) {
  let lastKey: string | undefined;
  let lastAttentionKey: string | undefined;
  let lastConversationReadKey: string | undefined;
  let lastDiagnosticKey: string | undefined;
  let duplicateDiagnosticKey: string | undefined;
  let readContextDiagnosticGeneration = -1;
  const readContextDiagnostics = new Set<string>();
  let disposed = false;
  let scheduled = false;
  let foreground = false;
  let generation = 0;
  let interaction: string | null = null;
  let interactionContent: string | null = null;
  let interactionSequence = 0;
  let lastUnread: boolean | null = null;
  let unreadSurface: ReadSurface;
  // WebKit can drain a notification and the subsequent visible read together.
  // Only the most recently queued notification can resume that transition.
  let queued: {
    key: string;
    expectedGeneration: number;
    previousArrival: number;
    expires: number;
  } | null = null;
  let interactionSawUnread = false;
  let toastRead: {
    notification: ProviderNotification;
    generation: number;
    incoming: number;
    expires: number;
    context: string | null;
    content: string | null;
  } | null = null;
  let incomingSequence = 0;
  let localAcknowledgedThrough = 0;
  let providerRevision = 0;
  let evidenceKey: string | undefined;
  let observedState: ProviderUnreadSnapshot = { hasUnread: null, count: null };
  let pendingRead: {
    context: string;
    content: string;
    generation: number;
    incomingSequence: number;
    sequence: number;
    sawUnread: boolean;
    providerZero: boolean;
    surface?: ReadSurface;
    retry?: boolean;
  } | null = null;
  const unseenArrivals = new Map<number, ProviderNotification | null>();
  const acceptedArrivals = new Set<number>();
  let arrivalOverflow = false;
  let observationEpoch: string | null = null;
  if (adapter.source === "whatsapp-dom") {
    try {
      const epoch = globalThis.crypto?.randomUUID();
      if (epoch) {
        // Swiph3l: Native checks this document-owned nonce before accepting a
        // counter snapshot; delayed packets from a replaced document stay stale.
        Object.defineProperty(host, "__chatplusUnreadObservationEpoch", {
          get: () => epoch,
          configurable: false,
        });
        observationEpoch = epoch;
      }
    } catch {
      // Without a document identity, retain unknown rather than weaken ordering.
    }
  }
  const revokeGesture = () => {
    interaction = null;
    interactionContent = null;
    interactionSawUnread = false;
    if (!pendingRead?.surface) pendingRead = null;
  };
  const revokeRead = (preserveQueuedView = false) => {
    revokeGesture();
    if (!preserveQueuedView) {
      queued = null;
      unreadSurface = undefined;
      pendingRead = null;
    }
    toastRead = null;
  };
  const post = (payload: object): boolean => {
    const bridge = nativeBridge(host);
    if (disposed || !bridge) return false;
    try {
      bridge.postMessage(JSON.stringify(payload));
      return true;
    } catch {
      // Navigation can revoke the native bridge. A later observation may retry;
      // a failed send must not reserve a dedup key or manufacture read evidence.
      return false;
    }
  };
  const diagnostic = (
    event: "detected" | "normalized" | "duplicate-suppressed",
    reason: "provider-observation" | "unchanged-state",
  ) =>
    post({
      chatplusUnreadDiagnostic: 1,
      source: adapter.source,
      event,
      reason,
      generation,
    });
  const normalize = (
    state: ProviderUnreadSnapshot,
  ): ProviderUnreadSnapshot => ({
    hasUnread:
      state.hasUnread === true
        ? true
        : state.hasUnread === false
          ? false
          : null,
    // Swiph3l: Current providers expose dots/overlapping mentions, not reliable message
    // totals. Preserve unknown and reject malformed counts rather than inventing zero.
    count:
      state.hasUnread === true &&
      Number.isSafeInteger(state.count) &&
      state.count! > 0 &&
      state.count! <= 0xffffffff
        ? state.count
        : null,
    conversations: state.conversations,
    // Synology ChatPlus shows aggregate badges in the background. Resolving
    // its scroll container walks the whole thread. Recheck it on foreground.
    currentConversation:
      state.currentConversation ??
      (adapter.source === "chatplus-dom" && !foreground
        ? null
        : adapter.readContext(undefined, state)),
    // Republish the unknown state when a login screen replaces a loading SPA.
    // Native verifies the actual top-level login URL before dropping old observations.
    signInScreen: state.signInScreen,
    discordActivity: state.discordActivity,
    unreadScope: state.unreadScope,
    unattributedUnread: state.unattributedUnread,
  });
  const observeState = (snapshot = adapter.snapshot()) => {
    observedState = normalize(snapshot);
    const next = JSON.stringify(observedState);
    if (next !== evidenceKey) {
      providerRevision += 1;
      evidenceKey = next;
    }
    return observedState;
  };
  const retain = (
    arrival: number,
    notification: ProviderNotification | null,
  ) => {
    if (arrival <= localAcknowledgedThrough || acceptedArrivals.has(arrival))
      return;
    // Swiph3l: Never evict an unproven arrival to manufacture a read zero.
    // Saturated history requires a proven provider-wide zero to recover.
    if (!unseenArrivals.has(arrival) && unseenArrivals.size >= 256) {
      arrivalOverflow = true;
      return;
    }
    unseenArrivals.set(arrival, notification);
  };
  const visible = () =>
    foreground && document.visibilityState === "visible" && document.hasFocus();
  const publish = (
    hasUnread: boolean | null,
    count: number | null,
    reason: string,
    acknowledgement: number | null = null,
    readArrivals: number[] = [],
    proofOnly = false,
    readScope?: "provider-zero" | "conversation-read",
    proposalKey?: string,
  ) => {
    const arrivals =
      acknowledgement === null
        ? []
        : [...new Set(readArrivals)].filter(
            (arrival) => Number.isSafeInteger(arrival) && arrival > 0,
          );
    // Swiph3l: State equality is separate from exact read-token equality. A new arrival
    // proof cannot disappear merely because its provider badge is unchanged.
    const proofKey = [...arrivals].sort((a, b) => a - b).join(",");
    const key =
      proposalKey ??
      `${providerRevision}:${hasUnread === null ? "unknown" : Number(hasUnread)}:${count ?? "dot"}:${proofOnly ? "proof" : "state"}:${readScope ?? "exact"}:${acknowledgement === null ? "observation" : `${acknowledgement}:${interactionSequence}:${proofKey}`}`;
    if (lastKey === key) {
      if (
        duplicateDiagnosticKey !== key &&
        diagnostic("duplicate-suppressed", "unchanged-state")
      )
        duplicateDiagnosticKey = key;
      return true;
    }
    if (
      post({
        chatplusUnread: 1,
        source: adapter.source,
        hasUnread,
        count,
        reason,
        acknowledgement,
        readArrivals: arrivals,
        proofOnly: proofOnly || undefined,
        readScope,
        providerRevision,
        certainty:
          observedState.hasUnread === null
            ? "unknown"
            : observedState.hasUnread
              ? "known-unread"
              : "known-read",
        currentConversation: observedState.currentConversation,
        conversations: observedState.conversations,
        discordActivity: observedState.discordActivity,
        unreadScope: observedState.unreadScope,
        unattributedUnread: observedState.unattributedUnread,
      })
    ) {
      lastKey = key;
      duplicateDiagnosticKey = undefined;
      return true;
    }
    return false;
  };
  const publishConversationRead = (
    state: ProviderUnreadSnapshot,
    context: string,
    content: string,
    reason: string,
  ) => {
    const key = JSON.stringify([
      "conversation-read",
      generation,
      incomingSequence,
      context,
      content,
      providerRevision,
    ]);
    // Swiph3l: Repeated pane input cannot reread the same native owner. Keep one
    // successful proposal apart from observations; changed evidence can retry.
    if (lastConversationReadKey === key) return true;
    const sent = publish(
      state.hasUnread,
      state.count,
      reason,
      generation,
      [],
      false,
      "conversation-read",
      key,
    );
    if (sent) lastConversationReadKey = key;
    return sent;
  };
  const publishAttention = (state: ProviderUnreadSnapshot) => {
    if (observationEpoch === null) return;
    const key = `${providerRevision}:${incomingSequence}:${state.hasUnread === null ? "unknown" : Number(state.hasUnread)}:${state.count ?? "dot"}`;
    if (key === lastAttentionKey) return;
    // Swiph3l: WhatsApp's own notification counter has a narrower scope than
    // all chats. Its zero is attention state, never a message-read proof.
    if (
      post({
        chatplusUnread: 1,
        source: adapter.source,
        unreadScope: "notification-attention",
        hasUnread: state.hasUnread,
        count: state.count,
        certainty: "unknown",
        providerRevision,
        observationEpoch,
        reason: "notification-attention",
      })
    )
      lastAttentionKey = key;
  };
  const report = () => {
    scheduled = false;
    if (disposed) return;
    if (queued && Date.now() > queued.expires) revokeRead();
    const sample = adapter.snapshot();
    const state = observeState(sample);
    const diagnosticKey = `${state.hasUnread === null ? "unknown" : Number(state.hasUnread)}:${state.count ?? "dot"}`;
    if (lastDiagnosticKey !== diagnosticKey) {
      diagnostic("detected", "provider-observation");
      if (diagnostic("normalized", "provider-observation"))
        lastDiagnosticKey = diagnosticKey;
    }
    if (
      adapter.source === "whatsapp-dom" &&
      state.unreadScope === "notification-attention"
    ) {
      revokeRead();
      publishAttention(state);
      return;
    }
    if (!visible()) revokeRead();
    // Both samples must be from the same foreground and arrival generation.
    // A restore into an already empty navigation has no positive baseline.
    const continuous = sameSurface(unreadSurface, sample.readSurface);
    const clearedSurface = state.hasUnread === false && continuous;
    // A tab may clear one render after the aggregate. It can preserve a
    // proven positive on the same controls, but cannot start one.
    unreadSurface =
      visible() &&
      state.hasUnread === true &&
      (sample.readSurface?.marked || continuous)
        ? sample.readSurface
        : undefined;
    if (state.hasUnread === true) {
      // Swiph3l: Input before a new message cannot acknowledge it; a gesture is retained only when it already observed the unread being read.
      if (lastUnread !== true && !interactionSawUnread) interaction = null;
    }
    // Swiph3l: Read evidence stays conversation-specific. Service selection or
    // retained WebView focus alone is insufficient, including Discord view proof.
    const viewedConversation =
      adapter.source === "discord-dom" &&
      state.currentConversation !== null &&
      state.currentConversation !== undefined &&
      state.conversations?.some(
        (conversation) =>
          conversation.id === state.currentConversation &&
          conversation.hasUnread === false,
      ) === true;
    // Recheck the visible pane and any outstanding proof on every mutation.
    const checkRead =
      visible() &&
      (clearedSurface ||
        viewedConversation ||
        interaction !== null ||
        pendingRead !== null ||
        toastRead !== null);
    const content = checkRead ? adapter.contentContext(sample) : null;
    const context = checkRead
      ? adapter.readContext(
          clearedSurface || pendingRead?.surface ? "automatic" : undefined,
          sample,
        )
      : null;
    if (toastRead !== null) {
      if (
        !visible() ||
        toastRead.generation !== generation ||
        toastRead.incoming !== incomingSequence ||
        Date.now() > toastRead.expires ||
        (toastRead.context !== null &&
          (toastRead.context !== context || toastRead.content !== content))
      ) {
        toastRead = null;
      } else if (
        context !== null &&
        content !== null &&
        adapter.isViewingNotification(toastRead.notification)
      ) {
        toastRead.context = context;
        toastRead.content = content;
        if (
          state.currentConversation === context &&
          state.conversations?.some(
            (entry) => entry.id === context && entry.hasUnread === false,
          )
        ) {
          // Swiph3l: A native toast is only intent. The exact retained message
          // must actually appear unobscured at latest in its mapped DM before a
          // scoped local read proposal; native still checks prior DM ownership.
          publishConversationRead(
            state,
            context,
            content,
            "toast-view-read-proof",
          );
          toastRead = null;
          interaction = null;
          interactionSawUnread = false;
          return;
        }
      }
    }
    // Swiph3l: Returning to the same pane/content cannot revive a proof after an
    // observed navigation, replacement or scroll away from latest. Keep new input.
    if (
      pendingRead !== null &&
      (pendingRead.context !== context ||
        pendingRead.content !== content ||
        (pendingRead.surface &&
          !sameSurface(pendingRead.surface, sample.readSurface)) ||
        (pendingRead.providerZero && state.hasUnread !== false))
    )
      pendingRead = null;
    // Typing in the same composer can race the WebKit receipt. The validated
    // view must survive until its own arrival, even with older tokens pending.
    // A failed latest-post check also consumes the prior gesture. Otherwise
    // an unrelated later mutation could retry it without checking the post.
    if ((queued && pendingRead?.surface) || (clearedSurface && !context))
      revokeGesture();
    const genuineRead =
      visible() &&
      interaction !== null &&
      context === interaction &&
      content !== null &&
      interactionContent === content;
    if (
      visible() &&
      viewedConversation &&
      !genuineRead &&
      context !== null &&
      content !== null &&
      state.currentConversation === context
    ) {
      // Swiph3l: This reads only the matching previously observed DM owner.
      // Native foreground/generation checks reject queued proof after arrivals;
      // an incomplete sidebar never becomes provider-wide zero here. A gesture
      // for older content cannot block this fresh provider/view evidence.
      publishConversationRead(
        state,
        context,
        content,
        "conversation-view-read-proof",
      );
      interaction = null;
      interactionSawUnread = false;
      lastUnread = state.hasUnread;
      return;
    }
    const readArrivals: number[] = [];
    // An observed provider read still requires the latest unobscured pane.
    // It can only authorize a complete zero, never an exact message read.
    const viewRead =
      (clearedSurface || pendingRead?.retry === true) &&
      context !== null &&
      content !== null &&
      context === state.currentConversation;
    if (pendingRead) pendingRead.retry = false;
    const providerZero =
      (genuineRead || viewRead) &&
      state.hasUnread === false &&
      adapter.providerUnreadZero?.() === true;
    const conversationRead =
      genuineRead &&
      adapter.source === "discord-dom" &&
      state.currentConversation === context &&
      state.conversations?.some(
        (conversation) =>
          conversation.id === context && conversation.hasUnread === false,
      ) === true;
    if (conversationRead && !providerZero) {
      // Swiph3l: A partial DM list is not global zero. Fresh input may read only
      // its exact observed conversation while native retains every other owner.
      publishConversationRead(
        state,
        context!,
        content!,
        "conversation-read-acknowledgement",
      );
      interaction = null;
      interactionSawUnread = false;
      lastUnread = state.hasUnread;
      return;
    }
    if (genuineRead || providerZero) {
      // Swiph3l: Changed content may be an old avatar or another message. Retry retained native tags against actual visible rows; unrelated DOM changes cannot read unseen arrivals.
      for (const [arrival, notification] of unseenArrivals)
        if (
          providerZero ||
          (notification && adapter.isViewingNotification(notification))
        )
          readArrivals.push(arrival);
    }
    // Swiph3l: Read proofs are fresh for this gesture. Native revalidation may reject a stale foreground snapshot, so only its acknowledgement can retire retained event tags.
    const acknowledged =
      providerZero ||
      (genuineRead &&
        !arrivalOverflow &&
        (unseenArrivals.size === 0 || readArrivals.length > 0));
    // Swiph3l: Exact and provider-zero proofs can beat native query completion.
    // Completion must revalidate the whole scope of the original proof.
    const waitingForWebkit = queued && viewRead && providerZero;
    if (acknowledged && (unseenArrivals.size > 0 || waitingForWebkit))
      pendingRead = {
        context: context!,
        content: content!,
        generation,
        incomingSequence,
        sequence: interactionSequence,
        sawUnread: interactionSawUnread,
        providerZero,
        surface: viewRead ? sample.readSurface : undefined,
      };
    if (waitingForWebkit) {
      // The pre-drain generation cannot acknowledge this notification.
      publish(false, null, "provider-empty");
      interaction = null;
      interactionSawUnread = false;
      lastUnread = false;
      return;
    }
    if (state.hasUnread === null) {
      // Swiph3l: Missing aggregate UI cannot become zero, but an exact current-message read must still progress independently of another unread/unknown conversation.
      if (acknowledged && readArrivals.length > 0) {
        publish(
          false,
          null,
          "native-read-proof",
          generation,
          readArrivals,
          true,
        );
        interaction = null;
        interactionSawUnread = false;
      } else publish(null, null, "provider-unknown");
      return;
    }
    if (state.hasUnread) {
      lastUnread = true;
      const partialRead = acknowledged && readArrivals.length > 0;
      publish(
        true,
        state.count,
        "badge-present",
        partialRead ? generation : null,
        readArrivals,
      );
      if (partialRead) {
        interaction = null;
        interactionSawUnread = false;
      }
      return;
    }
    publish(
      false,
      null,
      providerZero && viewRead
        ? "provider-view-read-proof"
        : acknowledged
          ? "user-read-acknowledgement"
          : "provider-empty",
      acknowledged ? generation : null,
      readArrivals,
      false,
      providerZero ? "provider-zero" : undefined,
    );
    lastUnread = false;
    if (acknowledged) {
      interaction = null;
    }
    interactionSawUnread = false;
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    queueMicrotask(report);
  };
  if (adapter.enableExtendedActivity) {
    host.__chatplusExtendedActivity = (enabled) => {
      if (disposed) return;
      adapter.enableExtendedActivity!(enabled === true);
      schedule();
    };
  }
  if (adapter.source === "chatplus-dom" && host.__chatplusWebkitBridge) {
    host.__chatplusWebkitQueued = (key) => {
      if (disposed || !visible()) return;
      // Each foreground notification advances the native generation once.
      // Drop earlier gestures and require a fresh marked sample after enqueue.
      const expected =
        queued && Date.now() <= queued.expires
          ? queued.expectedGeneration
          : generation;
      revokeRead();
      queued = {
        key,
        expectedGeneration: expected + 1,
        previousArrival: incomingSequence,
        expires: Date.now() + webkitReadWindowMs,
      };
      schedule();
    };
  }
  host.__chatplusSetForeground = (value, nextGeneration, nextIncoming = 0) => {
    if (disposed || !Number.isSafeInteger(nextGeneration) || nextGeneration < 0)
      return;
    // Swiph3l: Queued native snapshots may arrive out of order; old visibility must never revive a revoked conversation gesture.
    if (nextGeneration < generation) return;
    const newArrival =
      Number.isSafeInteger(nextIncoming) && nextIncoming > incomingSequence;
    if (value !== foreground || generation !== nextGeneration || newArrival) {
      revokeRead(
        queued !== null &&
          value &&
          visible() &&
          nextGeneration === generation + 1 &&
          nextGeneration <= queued.expectedGeneration &&
          // A query for an earlier member of a burst can precede both
          // this projection and the enqueue of the final notification.
          (nextIncoming > queued.previousArrival ||
            (nextGeneration < queued.expectedGeneration &&
              nextIncoming === incomingSequence &&
              nextIncoming === queued.previousArrival)),
      );
    }
    if (newArrival) {
      incomingSequence = nextIncoming;
      if (adapter.source === "whatsapp-dom") {
        // Swiph3l: A new event can follow a local Read all without changing the
        // official counter. Repost fresh scoped evidence, not the old suppression.
        providerRevision += 1;
        lastAttentionKey = undefined;
      }
      if (adapter.tracksNotificationArrivals !== false)
        retain(nextIncoming, null);
    }
    foreground = value;
    generation = nextGeneration;
    adapter.onHostForegroundChanged?.(value, generation, incomingSequence);
    schedule();
  };
  if (adapter.currentChannelReadStep)
    host.__chatplusCurrentChannelReadStep = (operation, begin) =>
      !disposed &&
      foreground &&
      document.visibilityState === "visible" &&
      /^[0-9]{1,20}$/.test(operation)
        ? adapter.currentChannelReadStep!(operation, begin === true)
        : "unavailable";
  host.__chatplusMarkCurrentRead = () => {
    // Swiph3l: The native menu owns keyboard focus. Its explicit action still
    // requires the selected foreground service and a provider-mapped latest pane.
    if (
      disposed ||
      !foreground ||
      document.visibilityState !== "visible" ||
      readCapabilities(adapter.source).current !== "local"
    )
      return false;
    const state = observeState();
    const arrivals = currentReadArrivals(adapter, unseenArrivals);
    // Swiph3l: Discord's DM badge uses scoped DOM evidence, not unclassified
    // browser arrivals. An explicit current action may acknowledge a complete
    // DM zero only from a stable, latest mapped conversation.
    const context = adapter.readContext();
    const content = adapter.contentContext();
    const scopedZero =
      adapter.tracksNotificationArrivals === false &&
      state.hasUnread === false &&
      adapter.providerUnreadZero?.() === true &&
      context !== null &&
      content !== null &&
      adapter.readContext() === context &&
      adapter.contentContext() === content;
    const scopedConversation =
      adapter.source === "discord-dom" &&
      context !== null &&
      content !== null &&
      state.currentConversation === context &&
      state.conversations?.some(
        (conversation) =>
          conversation.id === context && conversation.hasUnread === false,
      ) === true &&
      adapter.readContext() === context &&
      adapter.contentContext() === content;
    if (arrivals.length === 0 && !scopedZero && !scopedConversation)
      return false;
    revokeRead();
    interactionSequence += 1;
    return publish(
      scopedConversation ? state.hasUnread : (state.hasUnread ?? false),
      state.count,
      "explicit-current-local",
      generation,
      arrivals,
      scopedConversation ? false : state.hasUnread === null,
      scopedZero
        ? "provider-zero"
        : scopedConversation
          ? "conversation-read"
          : undefined,
    );
  };
  host.__chatplusPrepareToastRead = (
    notification,
    expectedGeneration,
    expectedIncoming,
  ) => {
    if (
      disposed ||
      adapter.source !== "discord-dom" ||
      !visible() ||
      expectedGeneration !== generation ||
      expectedIncoming !== incomingSequence ||
      !/^[0-9]{17,20}$/.test(notification?.tag ?? "")
    )
      return false;
    toastRead = {
      notification: { tag: notification.tag },
      generation,
      incoming: incomingSequence,
      expires: Date.now() + 10_000,
      context: null,
      content: null,
    };
    schedule();
    return true;
  };
  host.__chatplusReadAllStep = (operation) => {
    if (
      disposed ||
      !foreground ||
      document.visibilityState !== "visible" ||
      readCapabilities(adapter.source).all !== "provider"
    )
      return "unavailable";
    const result = adapter.readAllStep?.(operation) ?? "unavailable";
    if (result !== "submitted") return result;
    // Swiph3l: Disabled may mean a pending request, not a successful read. The
    // public action must also leave fresh complete provider evidence of zero;
    // partial/unknown DOM and network errors cannot clear the captured baseline.
    return observeState().hasUnread === false &&
      (adapter.providerAllUnreadZero?.() ?? adapter.providerUnreadZero?.()) ===
        true
      ? "submitted"
      : "waiting";
  };
  host.__chatplusAcknowledgeAllLocal = (through) => {
    if (disposed || !Number.isSafeInteger(through) || through < 0) return;
    // Swiph3l: Keep the explicit action's boundary so late queries cannot restore
    // acknowledged tokens, while newer arrivals remain eligible to become unread.
    localAcknowledgedThrough = Math.max(localAcknowledgedThrough, through);
    revokeRead();
    for (const arrival of unseenArrivals.keys())
      if (arrival <= through) unseenArrivals.delete(arrival);
    if (incomingSequence <= through) arrivalOverflow = false;
    lastKey = undefined;
  };
  if (adapter.notificationConversation) {
    host.__chatplusNotificationConversation = (tag) =>
      disposed ? null : adapter.notificationConversation!(tag);
  }
  host.__chatplusIsViewingNotification = (notification) => {
    if (disposed) return false;
    const arrival = notification.arrival;
    if (Number.isSafeInteger(arrival) && arrival! > 0) {
      if (arrival! > incomingSequence) {
        // Swiph3l: A notification query can beat its queued native projection;
        // revoke prior input here too so an old gesture cannot read a new event.
        revokeRead(queued !== null && visible());
        if (adapter.source === "whatsapp-dom") {
          providerRevision += 1;
          lastAttentionKey = undefined;
          schedule();
        }
      }
      incomingSequence = Math.max(incomingSequence, arrival!);
      if (adapter.tracksNotificationArrivals !== false)
        retain(arrival!, notification);
    }
    // Swiph3l: Renderer visibility may be stale by native callback time. This query only retains tags/returns evidence; it cannot mint a lasting read proof.
    // Swiph3l: Observation may capture QA metadata while backgrounded; it does
    // not supply view/read proof or bypass the native foreground requirement.
    adapter.onNotificationObserved?.(notification);
    return visible() && adapter.isViewingNotification(notification);
  };
  host.__chatplusAcceptRead = (arrivals, completeThrough) => {
    if (disposed || !Array.isArray(arrivals) || arrivals.length > 256) return;
    const accepted: number[] = [];
    for (const arrival of arrivals) {
      if (!Number.isSafeInteger(arrival) || arrival <= 0) continue;
      accepted.push(arrival);
      unseenArrivals.delete(arrival);
      acceptedArrivals.add(arrival);
      // Swiph3l: Bounded accepted history prevents late retries from restoring retired tags; eviction can only retain extra unread, never acknowledge an unseen event.
      if (acceptedArrivals.size > 256)
        acceptedArrivals.delete(acceptedArrivals.values().next().value!);
    }
    const through =
      typeof completeThrough === "number" &&
      Number.isSafeInteger(completeThrough) &&
      completeThrough > 0
        ? completeThrough
        : undefined;
    adapter.onReadAccepted?.(accepted, through);
    // A replacement document only receives the latest arrival. Even if that
    // token was accepted, an earlier native query can still be in flight.
    // Only the native completion boundary closes a provider-wide retry.
    if (
      !(queued && pendingRead?.surface) &&
      unseenArrivals.size === 0 &&
      (pendingRead === null ||
        (pendingRead.providerZero
          ? through !== undefined && through >= pendingRead.incomingSequence
          : acceptedArrivals.has(pendingRead.incomingSequence)))
    ) {
      arrivalOverflow = false;
      pendingRead = null;
    }
    schedule();
  };
  host.__chatplusCompleteArrival = (arrival, key) => {
    if (disposed) return;
    if (!visible()) {
      revokeRead();
      return;
    }
    const candidate = pendingRead;
    if (queued) {
      if (generation < queued.expectedGeneration) return;
      const matched =
        key === queued.key &&
        generation === queued.expectedGeneration &&
        arrival === incomingSequence &&
        arrival > queued.previousArrival &&
        Date.now() <= queued.expires;
      queued = null;
      if (!matched) {
        revokeRead();
        // A route change can leave a marked conversation on the new page.
        // Only a new positive sample can arm its next visible read.
        schedule();
        return;
      }
      if (candidate?.surface) {
        // Re-run the normal latest-post, same-controls and fresh zero checks
        // with the exact native token. Never carry a gesture across arrivals.
        candidate.generation = generation;
        candidate.incomingSequence = incomingSequence;
      }
    }
    if (
      !Number.isSafeInteger(arrival) ||
      arrival <= 0 ||
      arrival > incomingSequence ||
      candidate === null ||
      candidate.generation !== generation ||
      candidate.incomingSequence !== incomingSequence ||
      (candidate.providerZero && adapter.providerUnreadZero?.() !== true) ||
      adapter.readContext() !== candidate.context ||
      adapter.contentContext() !== candidate.content
    )
      return;
    // Retry provider evidence separately so it never becomes a user gesture.
    if (candidate.surface) candidate.retry = true;
    else {
      interaction = candidate.context;
      interactionContent = candidate.content;
      interactionSequence = candidate.sequence;
      interactionSawUnread = candidate.sawUnread;
    }
    lastKey = undefined;
    schedule();
  };
  const interact = (event: Event) => {
    if (disposed || !event.isTrusted || !visible()) return;
    toastRead = null;
    if (
      event instanceof KeyboardEvent &&
      ["Alt", "Control", "Meta", "Shift", "Tab"].includes(event.key)
    )
      return;
    const context = adapter.interactionContext(event);
    const content = context === null ? null : adapter.contentContext();
    if (adapter.source === "discord-dom") {
      const reason =
        context === null
          ? "conversation-unmapped"
          : adapter.readContext() !== context || content === null
            ? "latest-unavailable"
            : "conversation-ready";
      if (readContextDiagnosticGeneration !== generation) {
        readContextDiagnosticGeneration = generation;
        readContextDiagnostics.clear();
      }
      if (
        !readContextDiagnostics.has(reason) &&
        post({
          chatplusUnreadDiagnostic: 1,
          source: adapter.source,
          event: "read-context-checked",
          reason,
          generation,
        })
      )
        readContextDiagnostics.add(reason);
    }
    // Sidebar navigation ends the old gesture. The provider can still
    // independently confirm a visible read in the newly opened conversation.
    if (context === null) return revokeGesture();
    interaction = context;
    interactionContent = content;
    interactionSawUnread = adapter.snapshot().hasUnread === true;
    interactionSequence += 1;
    schedule();
  };
  document.addEventListener("pointerdown", interact, true);
  document.addEventListener("click", interact, true);
  document.addEventListener("keydown", interact, true);
  document.addEventListener("beforeinput", interact, true);
  document.addEventListener("input", interact, true);
  document.addEventListener("wheel", interact, true);
  const presentationChanged = (event: Event) => {
    // Window capture also sees focus transfers between elements of the same
    // document, including the provider focusing its composer after navigation.
    if (
      event.type !== "visibilitychange" &&
      event.target &&
      event.target !== document.defaultView
    ) {
      const owner =
        interaction ?? (pendingRead?.surface ? null : pendingRead?.context);
      // Keep input only when focus stays in the same pane or its composer.
      // Mattermost starts a server check on trusted interaction. Never invoke
      // that path for focus alone.
      if (
        event.type === "focus" &&
        owner &&
        adapter.source !== "mattermost-dom" &&
        adapter.interactionContext(event) !== owner
      )
        revokeGesture();
      return;
    }
    // Swiph3l: A child document can lose focus while its native frame stays foreground.
    // Restoring it is presentation, never continuation of an earlier read gesture.
    const prepared = event.type === "focus" && visible() ? toastRead : null;
    if (event.type === "blur" || event.type === "focus" || !visible())
      revokeRead();
    // Provider onclick may refocus its document after native activation. Preserve
    // only that existing bounded intent; focus itself never creates read intent.
    if (prepared) toastRead = prepared;
    schedule();
  };
  document.defaultView?.addEventListener("blur", presentationChanged, true);
  document.defaultView?.addEventListener("focus", presentationChanged, true);
  document.addEventListener("visibilitychange", presentationChanged, true);
  adapter.onHostForegroundChanged?.(false, generation, incomingSequence);
  const stop = adapter.observe(schedule);
  schedule();
  return () => {
    disposed = true;
    stop();
    document.removeEventListener("pointerdown", interact, true);
    document.removeEventListener("click", interact, true);
    document.removeEventListener("keydown", interact, true);
    document.removeEventListener("beforeinput", interact, true);
    document.removeEventListener("input", interact, true);
    document.removeEventListener("wheel", interact, true);
    document.defaultView?.removeEventListener(
      "blur",
      presentationChanged,
      true,
    );
    document.defaultView?.removeEventListener(
      "focus",
      presentationChanged,
      true,
    );
    document.removeEventListener("visibilitychange", presentationChanged, true);
    delete host.__chatplusExtendedActivity;
    delete host.__chatplusSetForeground;
    delete host.__chatplusNotificationConversation;
    delete host.__chatplusIsViewingNotification;
    delete host.__chatplusAcceptRead;
    delete host.__chatplusWebkitQueued;
    delete host.__chatplusCompleteArrival;
    delete host.__chatplusMarkCurrentRead;
    delete host.__chatplusCurrentChannelReadStep;
    delete host.__chatplusReadAllStep;
    delete host.__chatplusAcknowledgeAllLocal;
    delete host.__chatplusPrepareToastRead;
  };
}
