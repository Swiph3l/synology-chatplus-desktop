import { visibleElement } from "./dom";
import type { ProviderUnreadAdapter } from "./types";

const gridSelector = '[role="navigation"] [role="grid"]';
const thread = '[data-testid="mwthreadlist-item"]';
const marker =
  ':is([role="status"], svg):is([aria-label="Unread" i], [aria-label="Unread message" i])';
const muted =
  ':is([aria-label="Muted" i], [aria-label="Notifications muted" i])';
const inactive = '[hidden], [inert], [aria-hidden="true"], [aria-busy="true"]';

// Keep account, search, login and media controls. Facebook reuses its banner
// in the media viewer, so never style a banner while a dialog is open.
const focusStyle = `
body:has([role="navigation"] [role="grid"] [data-testid="mwthreadlist-item"]):not(:has([role="dialog"])) [role="banner"] [role="navigation"]
  a:is([href="/watch/"], [href="/marketplace/"], [href="/gaming/"], [href="/groups/"]) {
  display: none !important;
}`;

function messagesPage(document: Document): boolean {
  const location = document.defaultView?.location;
  return (
    location?.origin === "https://www.facebook.com" &&
    (location.pathname === "/messages" ||
      location.pathname.startsWith("/messages/"))
  );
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
    const link = row.matches("a[href]")
      ? row
      : row.querySelector('a[href^="/messages/"]');
    if (
      /^\/messages\/(?:e2ee\/)?t\/[0-9]{1,32}\/?$/.test(
        link?.getAttribute("href") ?? "",
      ) &&
      visibleElement(document, badge)
    )
      return true;
  }
  return false;
}

export function createMessengerAdapter(
  document: Document,
): ProviderUnreadAdapter {
  return {
    source: "messenger-dom",
    tracksNotificationArrivals: false,
    snapshot() {
      const grid =
        messagesPage(document) && document.querySelector(gridSelector);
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
      if (!view?.MutationObserver) return () => {};
      let disposed = false;
      let grid: Element | null = null;
      let onInbox: boolean | undefined;
      let style: HTMLStyleElement | undefined;
      const refresh = () => {
        if (disposed) return;
        const active = messagesPage(document);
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
            observer.observe(document, { childList: true, subtree: true });
          }
        }
        changed();
      };
      const observer = new view.MutationObserver((records) => {
        if (disposed) return;
        if (
          grid?.isConnected &&
          grid.matches(gridSelector) &&
          messagesPage(document) &&
          records.every((record) => grid!.contains(record.target))
        ) {
          changed();
        } else {
          refresh();
        }
      });
      for (const name of ["online", "pageshow", "popstate", "focus"])
        view.addEventListener(name, refresh);
      view.navigation?.addEventListener("currententrychange", refresh);
      refresh();
      return () => {
        disposed = true;
        observer.disconnect();
        style?.remove();
        for (const name of ["online", "pageshow", "popstate", "focus"])
          view.removeEventListener(name, refresh);
        view.navigation?.removeEventListener("currententrychange", refresh);
      };
    },
  };
}
