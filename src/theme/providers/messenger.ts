import { visibleElement } from "./dom";
import type { ProviderUnreadAdapter } from "./types";

const gridSelector = '[role="navigation"] [role="grid"]';
const thread = '[data-testid="mwthreadlist-item"]';
const marker =
  ':is([role="status"], svg):is([aria-label="Unread" i], [aria-label="Unread message" i])';
const muted =
  ':is([aria-label="Muted" i], [aria-label="Notifications muted" i])';
const inactive = '[hidden], [inert], [aria-hidden="true"], [aria-busy="true"]';
const facebookOrigin = "https://www.facebook.com";
const shortThread = /^\/t\/[0-9]{1,32}\/?$/;
const wakeEvents = [
  "DOMContentLoaded",
  "online",
  "offline",
  "pageshow",
  "popstate",
  "focus",
];

// Keep account, search, login and media controls. Facebook reuses its banner
// in the media viewer, so never style a banner while a dialog is open.
const focusStyle = `
body:has([role="navigation"] [role="grid"] [data-testid="mwthreadlist-item"]):not(:has([role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open])) [role="banner"] [role="navigation"]
  a:is([href="/watch/"], [href="/marketplace/"], [href="/gaming/"], [href="/groups/"]) {
  display: none !important;
}`;

function messagesPage(document: Document): boolean {
  const location = document.defaultView?.location;
  return (
    location?.origin === facebookOrigin &&
    (location.pathname === "/messages" ||
      location.pathname.startsWith("/messages/") ||
      shortThread.test(location.pathname))
  );
}

function threadLink(link: Element | null): boolean {
  const href = link?.getAttribute("href");
  if (
    !href ||
    href.length > 2048 ||
    !(href.startsWith("/") || href.startsWith(facebookOrigin + "/"))
  )
    return false;
  try {
    const url = new URL(href, facebookOrigin);
    return (
      url.origin === facebookOrigin &&
      !url.username &&
      !url.password &&
      (shortThread.test(url.pathname) ||
        /^\/messages\/(?:(?:e2ee|requests|marketplace)\/)?t\/[0-9]{1,32}\/?$/.test(
          url.pathname,
        ))
    );
  } catch {
    return false;
  }
}

// Older WebKit has no Navigation API, and pushState/replaceState do not
// dispatch popstate. Forward calls to the browser unchanged and observe only
// successful pathname changes. Preserve any later provider-installed wrapper.
function observeRoutes(
  view: Window & { navigation?: EventTarget },
  refresh: () => void,
): () => void {
  if (view.navigation) {
    view.navigation.addEventListener("currententrychange", refresh);
    return () =>
      view.navigation?.removeEventListener("currententrychange", refresh);
  }
  const history = view.history;
  const restore: Array<() => void> = [];
  if (history && view.location.origin === facebookOrigin) {
    for (const key of ["pushState", "replaceState"] as const) {
      const original = history[key];
      const previous = Object.getOwnPropertyDescriptor(history, key);
      function forward(
        this: History,
        ...args: Parameters<History[typeof key]>
      ) {
        const path = view.location.pathname;
        original.apply(this, args);
        if (view.location.pathname !== path) queueMicrotask(refresh);
      }
      if (Reflect.set(history, key, forward))
        restore.push(() => {
          if (history[key] !== forward) return;
          if (previous) Object.defineProperty(history, key, previous);
          else Reflect.deleteProperty(history, key);
        });
    }
  }
  return () => restore.forEach((remove) => remove());
}

function markedThread(document: Document, grid: Element): boolean {
  // Only an explicit status decoration on a real conversation qualifies.
  // Titles, names, message previews, row counts and action menu labels do not.
  const badges = grid.querySelectorAll(`${thread} ${marker}`);
  for (const badge of badges) {
    const row = badge.closest(thread)!;
    if (
      badge.closest(inactive) ||
      badge.closest(
        'button, [role="button"], [role="menu"], [role="menuitem"]',
      ) ||
      row.matches(muted) ||
      row.querySelector(muted)
    )
      continue;
    const link = row.closest("a[href]") ?? row.querySelector('a[href*="/t/"]');
    if (threadLink(link) && visibleElement(document, badge)) return true;
  }
  return false;
}

function branchMatches(node: Node, selector: string): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return (
    element.matches(selector) ||
    (element.childElementCount > 0 && element.querySelector(selector) !== null)
  );
}

function badgeChanged(record: MutationRecord): boolean {
  const target = record.target as Element;
  if (record.type === "attributes") {
    // These identities can disappear in the same mutation batch.
    if (
      ["aria-label", "role", "data-testid"].includes(record.attributeName ?? "")
    )
      return true;
    if (branchMatches(target, marker)) return true;
  } else {
    const children = [...record.addedNodes, ...record.removedNodes];
    if (!children.some((node) => node.nodeType === 1)) return false;
    if (children.some((node) => branchMatches(node, marker))) return true;
  }
  // A sibling link, mute icon or wrapper can change the interpretation of a
  // badge. A preview update in an unrelated row needs no full-grid scan.
  return !!target.closest(thread)?.querySelector(marker);
}

export function createMessengerAdapter(
  document: Document,
): ProviderUnreadAdapter {
  return {
    source: "messenger-dom",
    tracksNotificationArrivals: false,
    snapshot() {
      const grid =
        document.defaultView?.navigator?.onLine !== false &&
        messagesPage(document) &&
        document.querySelector(gridSelector);
      return {
        hasUnread: grid && markedThread(document, grid) ? true : null,
        count: null,
        conversations: [],
        currentConversation: null,
      };
    },
    providerUnreadZero: () => false,
    readContext: () => null,
    contentContext: () => null,
    interactionContext: () => null,
    isViewingNotification: () => false,
    observe(changed) {
      const view = document.defaultView as
        (Window & typeof globalThis & { navigation?: EventTarget }) | null;
      if (!view?.MutationObserver || view.location?.origin !== facebookOrigin)
        return () => {};
      let disposed = false;
      let grid: Element | null = null;
      let onInbox: boolean | undefined;
      let style: HTMLStyleElement | undefined;
      const refresh = () => {
        if (disposed) return;
        const active =
          messagesPage(document) && view.navigator?.onLine !== false;
        const next = active ? document.querySelector(gridSelector) : null;
        if (next !== grid || active !== onInbox) {
          observer.disconnect();
          style?.remove();
          grid = next;
          onInbox = active;
          if (grid) {
            if (document.head) {
              style = document.createElement("style");
              style.textContent = focusStyle;
              document.head.append(style);
            }
            observer.observe(grid, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: [
                "aria-busy",
                "aria-hidden",
                "aria-label",
                "class",
                "data-testid",
                "hidden",
                "href",
                "inert",
                "role",
                "style",
              ],
            });
            // Catch SPA replacement of a grid or a parent without subscribing
            // to the message pane, the Facebook header or message text.
            for (
              let parent = grid.parentNode;
              parent;
              parent = parent.parentNode
            )
              observer.observe(parent, {
                childList: true,
                attributes: true,
                attributeFilter: [
                  "aria-busy",
                  "aria-hidden",
                  "class",
                  "hidden",
                  "inert",
                  "role",
                  "style",
                ],
              });
          } else if (active) {
            // The provider injects the navigation grid after initial page load.
            observer.observe(document, {
              childList: true,
              subtree: true,
              attributeFilter: ["role"],
            });
          }
        }
        changed();
      };
      const observer = new view.MutationObserver((records) => {
        if (disposed) return;
        if (
          !grid &&
          !records.some((record) => {
            if (record.type === "attributes") {
              const target = record.target as Element;
              return (
                target.matches(gridSelector) ||
                (target.getAttribute("role") === "navigation" &&
                  !!target.querySelector('[role="grid"]'))
              );
            }
            return [...record.addedNodes].some((node) =>
              branchMatches(node, gridSelector),
            );
          })
        )
          return;
        if (
          grid?.isConnected &&
          grid.matches(gridSelector) &&
          messagesPage(document) &&
          records.every((record) => grid!.contains(record.target))
        ) {
          if (records.some(badgeChanged)) changed();
        } else {
          refresh();
        }
      });
      for (const name of wakeEvents) view.addEventListener(name, refresh);
      const stopRoutes = observeRoutes(view, refresh);
      refresh();
      return () => {
        disposed = true;
        observer.disconnect();
        style?.remove();
        for (const name of wakeEvents) view.removeEventListener(name, refresh);
        stopRoutes();
      };
    },
  };
}
