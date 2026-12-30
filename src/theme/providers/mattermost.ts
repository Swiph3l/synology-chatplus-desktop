import { createViewContext, eventInside, visibleElement } from "./dom";
import { verifyMattermostReadZero } from "./mattermost-read-state";
import type { ProviderUnreadAdapter } from "./types";
import type { ProviderHostWindow } from "../provider-unread";
import { nativeBridge } from "../native-bridge";
import {
  mattermostActivity,
  mattermostChannelAction,
  mattermostRoute,
  observeMattermostActivity,
} from "./mattermost-activity";

interface Options {
  verifyReadZero?: typeof verifyMattermostReadZero;
  retryDelayMs?: number;
  requestTimeoutMs?: number;
}

interface RemoteCheck {
  path: string;
  resumable: boolean;
  timer?: number;
  controller?: AbortController;
}

// Swiph3l: Older Mattermost releases put message text in Notification.tag. Use
// documented same-origin read counters instead of guessing a post from that text.
// No token, cookie, private store, message body or contact list is read/exported.
export function createMattermostAdapter(
  document: Document,
  options: Options = {},
): ProviderUnreadAdapter {
  const view = document.defaultView;
  const configured = (
    view as (Window & { __chatplusServiceBase?: string }) | null
  )?.__chatplusServiceBase;
  const base = (() => {
    try {
      if (!configured || !view) return null;
      const url = new URL(configured);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.origin !== view.location.origin ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        return null;
      url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
      return url;
    } catch {
      return null;
    }
  })();
  const verify = options.verifyReadZero ?? verifyMattermostReadZero;
  const fetcher = view?.fetch?.bind(view);
  const channelAction = mattermostChannelAction(document, base);
  let disposed = false;
  let foreground = false;
  let generation = 0;
  let incoming = 0;
  let readThrough = 0;
  let epoch = 0;
  const contexts = createViewContext(
    document,
    "#postListContent",
    "mattermost-view",
  );
  let zero: { key: string; epoch: number; checkedAt: number } | null = null;
  let pending: {
    key: string;
    epoch: number;
    controller: AbortController;
  } | null = null;
  let nextAllowedAt = 0;
  let changed = () => {};
  let stopContext: (() => void) | null = null;
  let stopReceiptTimer: number | undefined;
  let markedSidebar: {
    path: string;
    interrupted: boolean;
    retry?: boolean;
  } | null = null;
  let activityRoot: Element | null = null;
  let sawUnread = false;
  let remoteCheck: RemoteCheck | null = null;
  let remoteNext = 0;
  let receipt: {
    token: string;
    path: string;
    root: Element;
    through: number;
    until: number;
  } | null = null;
  let receiptRevision = 0;
  const liveReceipt = () =>
    receipt &&
    !disposed &&
    Date.now() <= receipt.until &&
    receipt.through === incoming &&
    receipt.path === mattermostRoute(document, base) &&
    receipt.root === document.getElementById("sidebar-left") &&
    mattermostActivity(document, base) === false
      ? receipt.token
      : null;
  let supportsReceipt = false;
  if (base && view && typeof globalThis.crypto?.randomUUID === "function") {
    try {
      Object.defineProperty(view, "__chatplusUnreadObservationEpoch", {
        get: liveReceipt,
      });
      supportsReceipt = true;
    } catch {
      /* An existing document owner retains its bridge. */
    }
  }
  const cancelRemote = () => {
    receipt = null;
    remoteCheck?.controller?.abort();
    if (remoteCheck?.timer !== undefined) view?.clearTimeout(remoteCheck.timer);
    remoteCheck = null;
  };
  const reconcile = (resumable = false) => {
    if (
      !supportsReceipt ||
      !view ||
      !fetcher ||
      !base ||
      remoteCheck ||
      disposed
    )
      return;
    const path = mattermostRoute(document, base);
    const root = document.getElementById("sidebar-left");
    if (!root || !path || mattermostActivity(document, base) !== false) return;
    const through = incoming;
    const attempt: RemoteCheck = { path, resumable };
    remoteCheck = attempt;
    const eligible = () =>
      !disposed &&
      through === incoming &&
      root === document.getElementById("sidebar-left") &&
      path === mattermostRoute(document, base) &&
      mattermostActivity(document, base) === false;
    const check = () => {
      if (remoteCheck !== attempt) return;
      attempt.timer = undefined;
      if (pending || currentZero() || !eligible()) {
        remoteCheck = null;
        return;
      }
      const controller = new AbortController();
      attempt.controller = controller;
      remoteNext = Date.now() + 30_000;
      const deadline = view.setTimeout(
        () => controller.abort(),
        options.requestTimeoutMs ?? 8_000,
      );
      void verify({
        base: new URL(base),
        fetch: fetcher,
        signal: controller.signal,
      })
        .then((result) => {
          if (
            result !== true ||
            controller.signal.aborted ||
            remoteCheck !== attempt ||
            !eligible()
          )
            return;
          attempt.resumable = false;
          const token = globalThis.crypto.randomUUID();
          receipt = { token, root, path, through, until: Date.now() + 5_000 };
          nativeBridge(view as ProviderHostWindow)?.postMessage(
            JSON.stringify({
              chatplusUnread: 1,
              source: "mattermost-dom",
              hasUnread: false,
              certainty: "known-read",
              readScope: "server-zero",
              readThrough: through,
              observationEpoch: token,
              providerRevision: ++receiptRevision,
            }),
          );
        })
        .catch(() => {})
        .finally(() => {
          view.clearTimeout(deadline);
          if (remoteCheck === attempt) remoteCheck = null;
        });
    };
    if (Date.now() >= remoteNext) check();
    else attempt.timer = view.setTimeout(check, remoteNext - Date.now());
  };
  const diagnostic = (verified: boolean) => {
    try {
      nativeBridge((view ?? {}) as ProviderHostWindow)?.postMessage(
        JSON.stringify({
          chatplusUnreadDiagnostic: 1,
          source: "mattermost-dom",
          event: "read-state-checked",
          reason: verified ? "verified-zero" : "unverified-zero",
          generation,
        }),
      );
    } catch {
      // The exact origin/session bridge may already be gone; no raw error is logged.
    }
  };

  const scope = () => {
    if (!base || !view || view.navigator?.onLine === false) return null;
    const route = view.location.pathname;
    if (
      !route.startsWith(base.pathname) ||
      !/^[^/]+\/(?:channels|messages)\/[^/]+\/?$/.test(
        route.slice(base.pathname.length),
      )
    )
      return null;
    const roots = [
      ...document.querySelectorAll<HTMLElement>("#postListContent"),
    ];
    const scrollers = [
      ...document.querySelectorAll<HTMLElement>("#postListScrollContainer"),
    ];
    if (roots.length !== 1 || scrollers.length !== 1) return null;
    const root = roots[0];
    const scroller = scrollers[0];
    if (
      !root.contains(scroller) ||
      !visibleElement(document, root) ||
      !visibleElement(document, scroller)
    )
      return null;
    const bounds = scroller.getBoundingClientRect();
    const hit = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    if (!hit || !scroller.contains(hit)) return null;
    const posts = [...root.querySelectorAll('[data-testid="postView"][id]')];
    if (
      posts.length === 0 ||
      posts.some((post) => !/^post_[a-z0-9]{26}$/.test(post.id))
    )
      return null;
    return {
      // Drain queued mutations before accepting a server receipt. Even an edit
      // or detach/reinsert of the same post/root revokes the previous gesture.
      key: `${contexts.key(root)}:${posts.at(-1)!.id}`,
      scroller,
    };
  };
  const active = () =>
    !disposed &&
    foreground &&
    document.visibilityState === "visible" &&
    document.hasFocus();
  const currentZero = () =>
    zero !== null &&
    zero.epoch === epoch &&
    Date.now() - zero.checkedAt <= 1_500 &&
    active() &&
    scope()?.key === zero.key;
  const invalidate = () => {
    zero = null;
    pending?.controller.abort();
    pending = null;
    nextAllowedAt = 0;
    stopContext?.();
    stopContext = null;
    if (stopReceiptTimer !== undefined) view?.clearTimeout(stopReceiptTimer);
  };
  const updateContext = () => {
    const key = scope()?.key;
    if (
      (pending && pending.key !== key) ||
      (zero && zero.key !== key) ||
      !active()
    )
      invalidate();
    changed();
  };
  const request = (key: string) => {
    if (
      !base ||
      !fetcher ||
      !view ||
      !active() ||
      remoteCheck?.controller ||
      (incoming <= readThrough && !sawUnread)
    )
      return;
    if (pending?.key === key && pending.epoch === epoch) return;
    if (currentZero() || Date.now() < nextAllowedAt) return;
    invalidate();
    stopContext = contexts.observe(updateContext);
    nextAllowedAt = Date.now() + 5_000;
    const candidate = { key, epoch, controller: new AbortController() };
    pending = candidate;
    const valid = () =>
      pending === candidate &&
      !candidate.controller.signal.aborted &&
      candidate.epoch === epoch &&
      active() &&
      scope()?.key === candidate.key;
    const deadline = view.setTimeout(
      () => candidate.controller.abort(),
      options.requestTimeoutMs ?? 8_000,
    );
    void (async () => {
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const result = await verify({
            base: new URL(base),
            fetch: fetcher,
            signal: candidate.controller.signal,
          });
          if (!valid()) return;
          diagnostic(result === true);
          if (result === true) {
            zero = { key, epoch: candidate.epoch, checkedAt: Date.now() };
            stopReceiptTimer = view.setTimeout(() => {
              invalidate();
              changed();
            }, 1_501);
            changed();
            return;
          }
          if (attempt === 0) {
            // A provider read updater may settle after the input handler. Retry
            // the same bounded server query; elapsed time itself is never proof.
            await new Promise<void>((resolve) => {
              const done = () => {
                view.clearTimeout(timer);
                candidate.controller.signal.removeEventListener("abort", done);
                resolve();
              };
              const timer = view.setTimeout(done, options.retryDelayMs ?? 700);
              candidate.controller.signal.addEventListener("abort", done, {
                once: true,
              });
            });
            if (!valid()) return;
          }
        }
      } catch {
        // Missing auth, incompatible versions and unavailable metadata stay unknown.
      } finally {
        view.clearTimeout(deadline);
        if (pending === candidate) pending = null;
        if (!pending && !zero) {
          stopContext?.();
          stopContext = null;
        }
      }
    })();
  };

  return {
    source: "mattermost-dom",
    snapshot: () => ({
      // Metadata is used only as an authoritative zero oracle. It does not
      // manufacture initial unread counts or browser notification content.
      hasUnread:
        mattermostActivity(document, base) === true
          ? true
          : currentZero()
            ? false
            : null,
      count: null,
    }),
    providerUnreadZero: currentZero,
    readContext: () =>
      active() && (pending || zero) ? (scope()?.key ?? null) : null,
    contentContext: () =>
      active() && (pending || zero) ? (scope()?.key ?? null) : null,
    currentChannelReadStep: (operation, begin) =>
      !disposed && foreground && document.visibilityState === "visible"
        ? channelAction.step(operation, begin)
        : "unavailable",
    interactionContext(event) {
      const current = scope();
      if (!current) return null;
      const editors = [
        ...document.querySelectorAll<HTMLElement>(
          "#create_post #post_textbox:not([disabled])",
        ),
      ].filter((editor) => visibleElement(document, editor));
      if (
        !eventInside(event, current.scroller) &&
        !(editors.length === 1 && eventInside(event, editors[0]))
      )
        return null;
      if (event.isTrusted) {
        // Swiph3l: Reuse only the same short-lived scoped receipt while native
        // work completes. Repeated input cannot bypass the query cooldown.
        request(current.key);
      }
      return current.key;
    },
    // Legacy text tags cannot identify a current message for foreground suppression.
    isViewingNotification: () => false,
    onReadAccepted(_arrivals, completeThrough) {
      // Swiph3l: A later accepted token can precede an earlier pending one.
      // Only native's complete boundary may stop queries/consume this receipt.
      if (completeThrough === undefined) return;
      readThrough = Math.max(readThrough, completeThrough);
      sawUnread = false;
      invalidate();
    },
    onHostForegroundChanged(value, nextGeneration = 0, nextIncoming = 0) {
      if (
        foreground !== value ||
        generation !== nextGeneration ||
        incoming !== nextIncoming
      ) {
        epoch += 1;
        invalidate();
        channelAction.cancel();
        if (incoming !== nextIncoming) {
          if (markedSidebar?.interrupted) markedSidebar = null;
          cancelRemote();
        }
      }
      foreground = value;
      generation = nextGeneration;
      incoming = nextIncoming;
    },
    observe(callback) {
      changed = callback;
      if (!base)
        return () => {
          disposed = true;
        };
      const offline = () => {
        markedSidebar = null;
        invalidate();
        cancelRemote();
        channelAction.cancel();
        callback();
      };
      const update = () => {
        if (view?.navigator?.onLine === false) return offline();
        const root = document.getElementById("sidebar-left");
        const path = mattermostRoute(document, base);
        const activity = mattermostActivity(document, base);
        // A second interruption can cancel the check started on recovery.
        // Allow one new attempt for this transition under the same cooldown.
        if (
          activity === null &&
          root === activityRoot &&
          remoteCheck?.resumable &&
          remoteCheck.path === path &&
          !remoteCheck.controller?.signal.aborted
        )
          markedSidebar = { path, interrupted: true, retry: true };
        // A busy or hidden sidebar can lose its final marker while unobservable.
        // Retain only the trigger for a fresh server check on the same route.
        const reset =
          root !== activityRoot ||
          !path ||
          ((activity === null || markedSidebar?.interrupted) &&
            markedSidebar?.path !== path);
        if (reset) {
          markedSidebar = null;
          sawUnread = false;
        }
        if (
          reset ||
          activity !== false ||
          (remoteCheck && remoteCheck.path !== path) ||
          (receipt && receipt.path !== path)
        )
          cancelRemote();
        if (activity === null) {
          if (markedSidebar) markedSidebar.interrupted = true;
        } else if (activity && path) {
          markedSidebar = { path, interrupted: false };
          sawUnread = true;
        } else if (markedSidebar) {
          const resumable = !markedSidebar.retry;
          markedSidebar = null;
          reconcile(resumable);
        }
        activityRoot = root;
        callback();
      };
      const recover = () => {
        update();
        if (sawUnread || incoming > readThrough) reconcile();
      };
      const stop = observeMattermostActivity(document, update);
      update();
      document.addEventListener("visibilitychange", updateContext, true);
      view?.addEventListener("blur", updateContext, true);
      view?.addEventListener("online", recover);
      view?.addEventListener("offline", offline);
      view?.addEventListener("pageshow", recover);
      view?.addEventListener("popstate", update);
      return () => {
        disposed = true;
        invalidate();
        cancelRemote();
        channelAction.cancel();
        stop();
        document.removeEventListener("visibilitychange", updateContext, true);
        view?.removeEventListener("blur", updateContext, true);
        view?.removeEventListener("online", recover);
        view?.removeEventListener("offline", offline);
        view?.removeEventListener("pageshow", recover);
        view?.removeEventListener("popstate", update);
      };
    },
  };
}
