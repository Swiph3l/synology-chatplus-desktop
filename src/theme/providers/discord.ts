import type {
  DiscordActivity,
  ProviderNotification,
  ProviderUnreadAdapter,
  ProviderUnreadSnapshot,
} from "./types";
import { createDiscordInboxRead } from "./discord-read";

const snowflake = "[0-9]{17,20}";
const messageId = new RegExp(`^chat-messages-(${snowflake})-(${snowflake})$`);
const guildItem = new RegExp(`^guildsnav___${snowflake}$`);

function semanticClass(element: Element, name: string): boolean {
  return [...element.classList].some((token) => token.startsWith(`${name}_`));
}

function semanticAncestor(element: Element, name: string): HTMLElement | null {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (semanticClass(node, name)) return node as HTMLElement;
  }
  return null;
}

function semanticDescendant(element: Element, name: string): Element | null {
  return (
    [...element.querySelectorAll("[class]")].find((node) =>
      semanticClass(node, name),
    ) ?? null
  );
}

function visible(element: HTMLElement, document: Document): boolean {
  if (element.closest('[hidden], [aria-hidden="true"]')) return false;
  const view = document.defaultView;
  if (!view) return false;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    const style = view.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  const rect = element.getBoundingClientRect();
  return (
    [
      rect.left,
      rect.top,
      rect.right,
      rect.bottom,
      rect.width,
      rect.height,
    ].every(Number.isFinite) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function badgePresent(element: Element): boolean {
  return [...element.querySelectorAll("[class]")].some(
    (node) =>
      semanticClass(node, "numberBadge") &&
      /^[1-9][0-9]*\+?$/.test(node.textContent?.trim() ?? ""),
  );
}

function guildPill(item: Element): Element | null {
  const wrapper = semanticAncestor(item, "listItem");
  return wrapper
    ? ([...wrapper.querySelectorAll("span[class]")].find(
        (node) =>
          semanticClass(node, "item") &&
          node.parentElement &&
          semanticClass(node.parentElement, "wrapper") &&
          node.parentElement.getAttribute("aria-hidden") === "true",
      ) ?? null)
    : null;
}

function completeGroup(group: Element): Element[] | null {
  const rows = [
    ...group.querySelectorAll(
      '[data-list-item-id^="guildsnav___"][aria-setsize][aria-posinset]',
    ),
  ].filter((item) => item.closest('[role="group"]') === group);
  const size = Number(rows[0]?.getAttribute("aria-setsize"));
  if (!Number.isInteger(size) || size < 1 || rows.length !== size) return null;
  const positions = new Set(
    rows.map((row) => Number(row.getAttribute("aria-posinset"))),
  );
  return rows.every(
    (row) => Number(row.getAttribute("aria-setsize")) === size,
  ) &&
    positions.size === size &&
    [...positions].every(
      (position) =>
        Number.isInteger(position) && position >= 1 && position <= size,
    )
    ? rows
    : null;
}

function completePrivateList(
  list: Element,
  document: Document,
  viewedCurrent: string | null = null,
): boolean {
  // Swiph3l: The ordinary private sidebar excludes message requests/spam. Their separate row appears whenever either store is nonempty, so an ordinary DM list cannot clear that hidden scope.
  if (list.querySelector('a[href="/message-requests"]')) return false;
  const rows = [
    ...list.querySelectorAll("[aria-setsize][aria-posinset]"),
  ].filter(
    (row) => row.closest('[data-list-id^="private-channels-"]') === list,
  );
  const size = Number(rows[0]?.getAttribute("aria-setsize"));
  const positions = new Set(
    rows.map((row) => Number(row.getAttribute("aria-posinset"))),
  );
  if (
    !visible(list as HTMLElement, document) ||
    !Number.isInteger(size) ||
    size < 1 ||
    rows.length !== size ||
    positions.size !== size ||
    rows.some((row) => Number(row.getAttribute("aria-setsize")) !== size) ||
    [...positions].some(
      (position) =>
        !Number.isInteger(position) || position < 1 || position > size,
    )
  )
    return false;
  // Swiph3l: Discord's global DM group and row pill both use mention counts. Muted ordinary DMs may have unread with no pill, and selection/hover hides their muted styling, so neither can prove a global zero.
  return rows.every((row) => {
    const dm = row.querySelector(`a[href^="/channels/@me/"]`);
    if (!dm) return !semanticClass(row, "dm");
    if (
      !semanticClass(row, "channel") ||
      !semanticClass(row, "dm") ||
      !new RegExp(`^/channels/@me/${snowflake}/?$`).test(
        dm.getAttribute("href") ?? "",
      )
    )
      return false;
    // Swiph3l: Only the exact unobscured latest DM pane can resolve its own
    // selected/hovered row. Native foreground and scoped read evidence are required;
    // other rows and the provider-wide Inbox check retain the stricter rule.
    return (
      (viewedCurrent !== null &&
        new RegExp(`^/channels/@me/${viewedCurrent}/?$`).test(
          dm.getAttribute("href") ?? "",
        )) ||
      (!row.matches(":hover") &&
        !semanticDescendant(row, "muted") &&
        !semanticDescendant(row, "mutedIcon") &&
        !semanticDescendant(row, "selected") &&
        !semanticDescendant(row, "interactiveSelected"))
    );
  });
}

function guildState(
  item: Element,
  document: Document,
  folderChild = false,
): boolean | null {
  // Discord exposes one level of guild folders. A nested or cyclic aria-owns
  // reference cannot establish a provider-wide zero.
  if (folderChild && item.hasAttribute("aria-expanded")) return null;
  const id = item.getAttribute("data-list-item-id") ?? "";
  const favorite = id === "guildsnav___favorites";
  // Swiph3l: Discord Home's numeric badge also counts Nitro offers and other activity; only guild/folder/favorites and the dedicated unread-DM group represent messages.
  if (!item.hasAttribute("aria-expanded") && !guildItem.test(id) && !favorite)
    return null;
  const wrapper = semanticAncestor(item, "listItem");
  const pill = guildPill(item);
  if (!wrapper || !pill) return null;
  if (badgePresent(wrapper)) return true;
  if (item.hasAttribute("aria-expanded")) {
    if (item.getAttribute("aria-expanded") === "true") {
      const group = document.getElementById(
        item.getAttribute("aria-owns") ?? "",
      );
      const children = group && completeGroup(group);
      if (!children) return null;
      const states = children.map((child) => guildState(child, document, true));
      return states.includes(true)
        ? true
        : states.every((state) => state === false)
          ? false
          : null;
    }
  }
  // Swiph3l: Discord's guild pill also lights up for hover/selection. Those states cannot prove unread or zero, including collapsed folders.
  if (semanticClass(pill, "selected") || semanticClass(pill, "hovered")) {
    if (item.hasAttribute("aria-expanded") || favorite) return null;
    // Swiph3l: The public guild renderer leaves aria-label equal to data-dnd-name only when aggregate unread/mentions and media suffixes are absent; this works in every Discord locale.
    const name = item.closest("[data-dnd-name]")?.getAttribute("data-dnd-name");
    const label = item.getAttribute("aria-label");
    if (!name || !label) return null;
    // Swiph3l: Selecting a guild can hide its pill/label suffix while other
    // channels or threads remain unread. Name equality is not a global read proof.
    if (label === name) return null;
    // Swiph3l: A guild label changes for unread/mentions or media. Without the public media badge the different label is unread; media suffixes remain unknown instead of parsing translated text.
    return semanticDescendant(wrapper, "iconBadge") ||
      semanticDescendant(wrapper, "unavailableBadge")
      ? null
      : true;
  }
  return semanticClass(pill, "visible");
}

// Each concrete guild owns its own mention badge. Favorites, Home, DM shortcuts
// and folder summaries can overlap those counters and never enter a numeric sum.
function guildActivity(document: Document): DiscordActivity | undefined {
  const rail = document.querySelector('[data-list-id="guildsnav"]');
  if (!rail || rail.closest('[hidden], [aria-hidden="true"]')) return undefined;
  const items = [
    ...rail.querySelectorAll('[data-list-item-id^="guildsnav___"]'),
  ].filter(
    (item) =>
      !item.closest('#guild-list-unread-dms, [hidden], [aria-hidden="true"]'),
  );
  const groups = [...rail.querySelectorAll('[role="group"]')].filter(
    (group) =>
      group.id !== "guild-list-unread-dms" &&
      !group.parentElement?.closest('[role="group"]'),
  );
  const complete = groups.length === 1 ? completeGroup(groups[0]) : null;
  let exact =
    complete !== null &&
    complete.every(
      (row) =>
        guildItem.test(row.getAttribute("data-list-item-id") ?? "") &&
        !row.hasAttribute("aria-expanded"),
    );
  const covered = new Set(complete ?? []);
  let ambiguousPill = false;
  let total = 0;
  let hasMentions = false;
  let serverUnread = false;
  let channelUnread = false;
  let mutedUnread = false;
  const seen = new Set<string>();
  for (const item of items) {
    const id = item.getAttribute("data-list-item-id")!;
    const folder = item.hasAttribute("aria-expanded");
    if (!guildItem.test(id) && !folder) continue;
    const wrapper = semanticAncestor(item, "listItem");
    if (!wrapper) {
      exact = false;
      continue;
    }
    if (!visible(item as HTMLElement, document)) {
      exact = false;
      continue;
    }
    const badges = [
      ...wrapper.querySelectorAll('[class*="numberBadge_"]'),
    ].filter(
      (badge) =>
        semanticClass(badge, "numberBadge") &&
        semanticAncestor(badge, "listItem") === wrapper &&
        visible(badge as HTMLElement, document) &&
        !semanticDescendant(badge, "numberBadge"),
    );
    const badgeText = badges[0]?.textContent?.trim() ?? "";
    const positive = /^[1-9][0-9]*\+?$/.test(badgeText);
    const muted =
      semanticClass(item, "muted") ||
      semanticClass(wrapper, "muted") ||
      !!semanticDescendant(wrapper, "mutedIcon");
    const pill = guildPill(item);
    const clearPill =
      pill &&
      !semanticClass(pill, "hovered") &&
      !semanticClass(pill, "selected");
    if (!clearPill) ambiguousPill = true;
    const unread =
      positive || (clearPill && semanticClass(pill, "visible")) === true;
    if (muted) {
      mutedUnread ||= unread;
    } else {
      hasMentions ||= positive;
      serverUnread ||= unread;
    }
    if (
      folder ||
      !covered.has(item) ||
      seen.has(id) ||
      badges.length > 1 ||
      (badges.length && !/^[1-9][0-9]*$/.test(badgeText))
    )
      exact = false;
    if (!muted && !folder && positive && !seen.has(id))
      total += Number(badgeText);
    seen.add(id);
  }
  // Inspect only channel navigation links for the routed guild. A current row,
  // voice icon or a generic badge elsewhere in the chat is insufficient.
  const guild = /^\/channels\/([0-9]{17,20})(?:\/|$)/.exec(
    document.defaultView?.location.pathname ?? "",
  )?.[1];
  if (guild) {
    const channelPath = new RegExp(`^/channels/${guild}/${snowflake}/?$`);
    const list = document.querySelector('[data-list-id="channels"]');
    for (const link of list?.querySelectorAll('a[href^="/channels/"]') ?? []) {
      if (
        !channelPath.test(link.getAttribute("href") ?? "") ||
        link.closest('[hidden], [aria-hidden="true"]')
      )
        continue;
      const row =
        link.closest('[data-list-item-id^="channels___"]') ??
        semanticAncestor(link, "containerDefault");
      if (!row || !semanticDescendant(row, "unread")) continue;
      if (
        semanticClass(row, "modeMuted") ||
        semanticDescendant(row, "modeMuted")
      )
        mutedUnread = true;
      else channelUnread = true;
    }
  }
  if (
    !serverUnread &&
    !channelUnread &&
    !mutedUnread &&
    (!exact || ambiguousPill || seen.size !== covered.size)
  )
    return undefined;
  return {
    hasMentions,
    mentionCount:
      exact && seen.size === covered.size && total > 0 && total <= 0xffffffff
        ? total
        : null,
    serverUnread,
    channelUnread,
    mutedUnread,
  };
}

function conversationChannel(document: Document): string | null {
  // Swiph3l: A thread has its own identity; its viewport cannot acknowledge the
  // parent channel or unrelated threads merely because they share a route prefix.
  const path = document.defaultView?.location.pathname ?? "";
  const route = new RegExp(
    `^/channels/(?:@me|${snowflake})/(${snowflake})(?:/(?:threads/(${snowflake})|${snowflake}))?/?$`,
  ).exec(path);
  return route?.[2] ?? route?.[1] ?? null;
}

interface ConversationViewport {
  channel: string;
  list: HTMLElement;
  scroller: HTMLElement;
  wrapper: HTMLElement;
  rows: HTMLElement[];
}

function newestMessage(rows: HTMLElement[]): HTMLElement {
  return rows.reduce((latest, row) => {
    const previous = messageId.exec(latest.id)![2];
    const current = messageId.exec(row.id)![2];
    return current.length > previous.length ||
      (current.length === previous.length && current > previous)
      ? row
      : latest;
  });
}

function messageVisibleIn(
  document: Document,
  scroller: HTMLElement,
  row: HTMLElement,
): boolean {
  if (!visible(row, document)) return false;
  const bounds = scroller.getBoundingClientRect();
  const message = row.getBoundingClientRect();
  const left = Math.max(message.left, bounds.left);
  const right = Math.min(message.right, bounds.right);
  const top = Math.max(message.top, bounds.top);
  const bottom = Math.min(message.bottom, bounds.bottom);
  if (right <= left || bottom <= top) return false;
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return hit !== null && row.contains(hit);
}

function conversationViewport(
  document: Document,
  latest: boolean,
): ConversationViewport | null {
  const channel = conversationChannel(document);
  if (!channel) return null;
  const candidates: ConversationViewport[] = [];
  for (const list of document.querySelectorAll<HTMLElement>(
    '[data-list-id="chat-messages"]',
  )) {
    const rows = [
      ...list.querySelectorAll<HTMLElement>('[id^="chat-messages-"]'),
    ].filter((row) => messageId.test(row.id));
    if (
      rows.length < 1 ||
      rows.some((row) => messageId.exec(row.id)?.[1] !== channel)
    )
      continue;
    const scroller = semanticAncestor(list, "scroller");
    const wrapper = semanticAncestor(list, "messagesWrapper");
    if (!scroller || !wrapper || !visible(scroller, document)) continue;
    const rect = scroller.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    if (!hit || !scroller.contains(hit)) continue;
    if (latest) {
      // Swiph3l: Reaching the bottom of a virtualized history page is not reaching the latest message; Discord exposes that distinction with its jump-to-present bar.
      if (
        semanticDescendant(wrapper, "jumpToPresentBar") ||
        semanticDescendant(wrapper, "messagesErrorBar")
      )
        continue;
      // Swiph3l: Automatic view-read proof needs the newest retained message
      // itself on screen; a visible scroller can still contain an offscreen or
      // covered row while layout/virtualized content catches up.
      if (!messageVisibleIn(document, scroller, newestMessage(rows))) continue;
      const { scrollTop, scrollHeight, offsetHeight } = scroller;
      // Swiph3l: Discord uses a two-pixel tolerance for its own bottom/read check, accommodating fractional scroll rounding without acknowledging a scrolled-up conversation.
      if (
        ![scrollTop, scrollHeight, offsetHeight].every(Number.isFinite) ||
        scrollTop < 0 ||
        offsetHeight <= 0 ||
        scrollHeight < offsetHeight ||
        scrollTop < scrollHeight - offsetHeight - 2
      )
        continue;
    }
    candidates.push({ channel, list, scroller, wrapper, rows });
  }
  return candidates.length === 1 ? candidates[0] : null;
}

function directMessageViewport(
  document: Document,
  latest: boolean,
): ConversationViewport | null {
  const path = document.defaultView?.location.pathname ?? "";
  return new RegExp(`^/channels/@me/${snowflake}(?:/${snowflake})?/?$`).test(
    path,
  )
    ? conversationViewport(document, latest)
    : null;
}

export function createDiscordAdapter(
  document: Document,
): ProviderUnreadAdapter {
  const view = document.defaultView;
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "hasFocus",
  );
  const browserHasFocus = document.hasFocus.bind(document);
  let hostForeground: boolean | undefined;
  let projected = false;
  const projectedHasFocus = () => hostForeground === true && browserHasFocus();
  if (view) {
    try {
      // Swiph3l: Windows can leave a minimized WebView logically focused. Discord's public blur handler checks document.hasFocus(), so blur alone would still suppress notifications upstream.
      Object.defineProperty(document, "hasFocus", {
        configurable: true,
        value: projectedHasFocus,
      });
      projected = true;
    } catch {
      // Swiph3l: A browser-owned non-configurable method must stay intact; unknown focus is safer than invoking Discord's private stores.
    }
  }
  const blur = () => view?.dispatchEvent(new Event("blur"));
  const preventBackgroundFocus = (event: Event) => {
    if (projected && hostForeground !== true) {
      // Swiph3l: Discord's public focus handler always marks focused. A logical WebView focus event while the host is backgrounded must not undo the native visibility projection.
      event.stopImmediatePropagation();
      blur();
    }
  };
  view?.addEventListener("focus", preventBackgroundFocus, true);

  let extendedActivity = false;
  let rebindObservation: (() => void) | undefined;
  let activityPath: string | undefined;
  let cachedActivity: DiscordActivity | undefined;
  let activityDirty = true;
  const online = () => view?.navigator?.onLine !== false;
  const viewportForRead = (latest: boolean) =>
    online() ? directMessageViewport(document, latest) : null;
  const inbox = createDiscordInboxRead(document);
  const snapshot = (): ProviderUnreadSnapshot => {
    if (!online()) {
      return {
        hasUnread: null,
        count: null,
        unreadScope: "direct-messages",
        currentConversation: null,
      };
    }
    if (/^\/(?:login|register)\/?$/.test(view?.location.pathname ?? "")) {
      cachedActivity = undefined;
      activityDirty = true;
      return {
        hasUnread: null,
        count: null,
        unreadScope: "direct-messages",
        signInScreen: true,
        currentConversation: null,
      };
    }
    if (
      extendedActivity &&
      (activityDirty || activityPath !== view?.location.pathname)
    ) {
      activityPath = view?.location.pathname;
      cachedActivity = guildActivity(document);
      activityDirty = false;
    }
    const dms = document.getElementById("guild-list-unread-dms");
    const privateLists = [
      ...document.querySelectorAll('[data-list-id^="private-channels-"]'),
    ];
    const channelLink = new RegExp(`^/channels/@me/(${snowflake})/?$`);
    const channelOf = (link: Element) =>
      channelLink.exec(link.getAttribute("href") ?? "")?.[1] ?? null;
    const links = privateLists.flatMap((list) =>
      [...list.querySelectorAll('a[href^="/channels/@me/"]')].filter(channelOf),
    );
    const positive = new Set<string>();
    let unattributedUnread = false;
    for (const link of links) {
      if (
        semanticDescendant(semanticAncestor(link, "dm") ?? link, "unreadPill")
      )
        positive.add(channelOf(link)!);
    }
    // Swiph3l: Keep only public channel identities. An unmatched badge remains
    // unattributed instead of being silently assigned to the selected DM.
    for (const badge of dms?.querySelectorAll("[class]") ?? []) {
      if (
        !semanticClass(badge, "numberBadge") ||
        !/^[1-9][0-9]*\+?$/.test(badge.textContent?.trim() ?? "")
      )
        continue;
      let mapped: string | null = null;
      for (
        let row: Element | null = badge;
        row && row !== dms;
        row = row.parentElement
      ) {
        const candidates = new Set(
          [
            row,
            ...row.querySelectorAll(
              'a[href^="/channels/@me/"], [data-list-item-id]',
            ),
          ]
            .map(
              (node) =>
                channelOf(node) ??
                new RegExp(`^guildsnav___(${snowflake})$`).exec(
                  node.getAttribute("data-list-item-id") ?? "",
                )?.[1] ??
                null,
            )
            .filter((id): id is string => id !== null),
        );
        if (candidates.size > 1) break;
        if (candidates.size === 1) {
          mapped = [...candidates][0];
          break;
        }
      }
      if (mapped) positive.add(mapped);
      else unattributedUnread = true;
    }
    const current = viewportForRead(true)?.channel ?? null;
    const currentLinks = links.filter((link) => channelOf(link) === current);
    const currentRead =
      current !== null &&
      !positive.has(current) &&
      currentLinks.length === 1 &&
      visible(currentLinks[0] as HTMLElement, document);
    const limit = currentRead ? 63 : 64;
    if (positive.size > limit) unattributedUnread = true;
    const conversations: NonNullable<ProviderUnreadSnapshot["conversations"]> =
      [...positive].slice(0, limit).map((id) => ({ id, hasUnread: true }));
    if (currentRead) conversations.push({ id: current!, hasUnread: false });
    // Swiph3l: The rail dot is private-message-only. Empty mention badges cannot
    // clear hidden/muted/request DMs; guild unread belongs only to Inbox proof.
    const complete =
      dms &&
      privateLists.length === 1 &&
      completePrivateList(privateLists[0], document, current);
    return {
      hasUnread:
        positive.size > 0 || unattributedUnread
          ? true
          : complete
            ? false
            : null,
      count: null,
      ...(extendedActivity && cachedActivity
        ? { discordActivity: cachedActivity }
        : {}),
      unreadScope: "direct-messages",
      unattributedUnread,
      conversations,
      currentConversation: current,
    };
  };

  const providerSnapshot = (): ProviderUnreadSnapshot => {
    const rail = document.querySelector('[data-list-id="guildsnav"]');
    const dms = document.getElementById("guild-list-unread-dms");
    const privateLists = [
      ...document.querySelectorAll('[data-list-id^="private-channels-"]'),
    ];
    if (privateLists.some((list) => semanticDescendant(list, "unreadPill"))) {
      return { hasUnread: true, count: null };
    }
    if (dms && badgePresent(dms)) return { hasUnread: true, count: null };
    if (!rail) return { hasUnread: null, count: null };
    const items = [
      ...rail.querySelectorAll('[data-list-item-id^="guildsnav___"]'),
    ];
    const states = items.map((item) => guildState(item, document));
    if (states.includes(true)) return { hasUnread: true, count: null };
    if (!dms) return { hasUnread: null, count: null };
    const rootGroups = [...rail.querySelectorAll('[role="group"]')].filter(
      (group) =>
        !group.parentElement?.closest('[role="group"]') && completeGroup(group),
    );
    if (rootGroups.length !== 1) return { hasUnread: null, count: null };
    const roots = completeGroup(rootGroups[0])!;
    const guildRows = items.filter((item) =>
      guildItem.test(item.getAttribute("data-list-item-id") ?? ""),
    );
    const covered = guildRows.every(
      (item) =>
        item.closest('[role="group"]') === rootGroups[0] ||
        roots.some((root) => {
          const owned = document.getElementById(
            root.getAttribute("aria-owns") ?? "",
          );
          return owned?.contains(item);
        }),
    );
    // Swiph3l: Missing rows, animated/selected folders and unknown server labels are not a global zero. Mention numbers also overlap guild/DM aggregates, so they cannot be summed into a message count.
    const favorites = items.filter(
      (item) =>
        item.getAttribute("data-list-item-id") === "guildsnav___favorites",
    );
    const complete =
      covered &&
      roots.every((root) => guildState(root, document) === false) &&
      favorites.every((item) => guildState(item, document) === false) &&
      privateLists.length === 1 &&
      completePrivateList(privateLists[0], document);
    return { hasUnread: complete ? false : null, count: null };
  };

  return {
    enableExtendedActivity(enabled) {
      if (extendedActivity === enabled) return;
      extendedActivity = enabled;
      activityDirty = true;
      rebindObservation?.();
    },
    readAllStep: (operation) => (online() ? inbox(operation) : "unavailable"),
    source: "discord-dom",
    // Swiph3l: Browser tags identify messages but not DM versus guild scope.
    // They still drive toast delivery/viewing, never the DM-only unread latch.
    tracksNotificationArrivals: false,
    snapshot,
    // Swiph3l: Inbox read-all is provider-wide. A DM-only zero must never certify
    // unread guilds, folders or Favorites as read.
    providerAllUnreadZero: () =>
      online() && providerSnapshot().hasUnread === false,
    providerUnreadZero: () => snapshot().hasUnread === false,
    onHostForegroundChanged(foreground) {
      if (hostForeground === foreground) return;
      hostForeground = foreground;
      if (!projected) return;
      if (!foreground) blur();
      else if (browserHasFocus()) view?.dispatchEvent(new Event("focus"));
    },
    readContext: () => viewportForRead(true)?.channel ?? null,
    contentContext() {
      const viewport = viewportForRead(false);
      if (!viewport) return null;
      // Swiph3l: A conversation gesture must stay attached to actual message content. Scroll position and older virtualized rows can change independently, so use the newest retained message snowflake.
      const newest = messageId.exec(newestMessage(viewport.rows).id)![2];
      return `${viewport.channel}:${newest}`;
    },
    interactionContext(event) {
      const viewport = viewportForRead(false);
      const target = event
        .composedPath()
        .find(
          (node): node is Element =>
            typeof (node as Element)?.closest === "function",
        );
      if (!viewport || !target) return null;
      if (viewport.scroller.contains(target)) return viewport.channel;
      const editor = target.closest(
        '[contenteditable="true"], textarea, [role="textbox"]',
      );
      const chat = semanticAncestor(viewport.wrapper, "chatContent");
      return editor &&
        semanticAncestor(editor, "channelTextArea") &&
        chat?.contains(editor)
        ? viewport.channel
        : null;
    },
    notificationConversation(tag) {
      if (!online() || !new RegExp(`^${snowflake}$`).test(tag)) return null;
      const channel = conversationChannel(document);
      if (!channel) return null;
      const row = document.getElementById(`chat-messages-${channel}-${tag}`);
      return row?.closest('[data-list-id="chat-messages"]') ? channel : null;
    },
    isViewingNotification(notification: ProviderNotification) {
      if (!online() || !new RegExp(`^${snowflake}$`).test(notification.tag))
        return false;
      const viewport = conversationViewport(document, true);
      if (!viewport) return false;
      // Swiph3l: Discord's browser Notification tag is the message snowflake, not a channel ID. Match the actual visible message row; titles cannot distinguish same-named conversations.
      const row = viewport.rows.find(
        (node) => messageId.exec(node.id)?.[2] === notification.tag,
      );
      // A picker/popover can cover the newest message while the middle of the
      // conversation remains visible. Rectangle overlap alone is not proof that
      // this exact notification was observed; test its actual visible intersection.
      return (
        row !== undefined && messageVisibleIn(document, viewport.scroller, row)
      );
    },
    observe(changed) {
      const Observer = view?.MutationObserver;
      const navigation =
        '[data-list-id="guildsnav"], [data-list-id="channels"]';
      const rootsSelector = () =>
        (extendedActivity ? navigation : '[data-list-id="guildsnav"]') +
        ', #guild-list-unread-dms, [data-list-id^="private-channels-"], [class*="messagesWrapper_"]';
      const scoped = Observer
        ? new Observer((records) => {
            if (
              extendedActivity &&
              records.some((record) =>
                (record.target.nodeType === 1
                  ? (record.target as Element)
                  : record.target.parentElement
                )?.closest(navigation),
              )
            )
              activityDirty = true;
            changed();
          })
        : null;
      let roots: Element[] = [];
      const bind = () => {
        const next = [...document.querySelectorAll(rootsSelector())];
        if (
          next.length === roots.length &&
          next.every((root, index) => root === roots[index])
        )
          return;
        activityDirty = true;
        roots = next;
        scoped?.disconnect();
        for (const root of roots)
          scoped?.observe(root, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: [
              "id",
              "class",
              "hidden",
              "aria-hidden",
              "aria-label",
              "aria-expanded",
              "aria-owns",
              "aria-setsize",
              "aria-posinset",
              "data-dnd-name",
              "data-list-item-id",
              "href",
            ],
          });
        changed();
      };
      const discovery = Observer
        ? new Observer((records) => {
            const selector = rootsSelector();
            if (
              records.some((record) =>
                record.type === "attributes"
                  ? roots.includes(record.target as Element) ||
                    (record.target as Element).matches(selector)
                  : [...record.addedNodes, ...record.removedNodes].some(
                      (node) => {
                        if (node.nodeType !== 1) return false;
                        const element = node as Element;
                        return (
                          element.matches(selector) ||
                          roots.some((root) => element.contains(root)) ||
                          (!roots.some((root) =>
                            root.contains(record.target),
                          ) &&
                            element.querySelector(selector) !== null)
                        );
                      },
                    ),
              )
            )
              bind();
          })
        : null;
      // Swiph3l: WebView2 initialization can run before <body>; watching Document keeps Discord's later SPA mount and reconnect discoverable.
      discovery?.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-list-id"],
      });
      rebindObservation = bind;
      bind();
      const scroll = (event: Event) => {
        const target = event.target as Element | null;
        if (
          target &&
          typeof target.querySelector === "function" &&
          target.querySelector('[data-list-id="chat-messages"]')
        )
          changed();
      };
      document.addEventListener("scroll", scroll, true);
      view?.addEventListener("resize", changed);
      const navigated = () => {
        activityDirty = true;
        changed();
      };
      const lifecycle = ["popstate", "online", "offline", "pageshow"];
      for (const event of lifecycle) view?.addEventListener(event, navigated);
      return () => {
        rebindObservation = undefined;
        scoped?.disconnect();
        discovery?.disconnect();
        document.removeEventListener("scroll", scroll, true);
        view?.removeEventListener("resize", changed);
        for (const event of lifecycle)
          view?.removeEventListener(event, navigated);
        view?.removeEventListener("focus", preventBackgroundFocus, true);
        if (
          projected &&
          Object.getOwnPropertyDescriptor(document, "hasFocus")?.value ===
            projectedHasFocus
        ) {
          if (originalDescriptor)
            Object.defineProperty(document, "hasFocus", originalDescriptor);
          else Reflect.deleteProperty(document, "hasFocus");
        }
      };
    },
  };
}
