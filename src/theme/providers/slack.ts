import { visibleElement } from "./dom";
import type { ProviderUnreadAdapter } from "./types";

const sidebar = ".p-channel_sidebar";
const unreadRow = ".p-channel_sidebar__channel--unread";
const visibilityAttributes = [
  "class",
  "style",
  "aria-busy",
  "aria-hidden",
  "hidden",
  "inert",
];
const inactive =
  '.p-channel_sidebar__channel--muted, [aria-hidden="true"], [aria-busy="true"], [hidden], [inert]';

export function createSlackAdapter(document: Document): ProviderUnreadAdapter {
  const view = document.defaultView;
  const client = () =>
    view?.location.origin === "https://app.slack.com" &&
    view.location.pathname.startsWith("/client/");

  return {
    source: "slack-dom",
    tracksNotificationArrivals: false,
    snapshot() {
      const rail =
        client() &&
        view?.navigator?.onLine !== false &&
        document.querySelector(sidebar);
      const marked =
        rail &&
        Array.from(rail.querySelectorAll(unreadRow)).some(
          (row) => !row.closest(inactive) && visibleElement(document, row),
        );
      // Slack virtualizes and filters its sidebar. An absent row cannot prove a read.
      return { hasUnread: marked ? true : null, count: null };
    },
    readContext: () => null,
    contentContext: () => null,
    interactionContext: () => null,
    isViewingNotification: () => false,
    observe(changed) {
      if (
        !view?.MutationObserver ||
        view.location.origin !== "https://app.slack.com"
      )
        return () => {};
      let root: Element | null = null;
      let active: boolean | undefined;
      let disposed = false;
      const refresh = () => {
        if (disposed) return;
        const enabled = client();
        const next = enabled ? document.querySelector(sidebar) : null;
        if (enabled !== active || root !== next) {
          observer.disconnect();
          root = next;
          active = enabled;
          if (root) {
            observer.observe(root, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: visibilityAttributes,
            });
            for (
              let parent = root.parentNode;
              parent;
              parent = parent.parentNode
            ) {
              observer.observe(parent, {
                childList: true,
                attributes: true,
                attributeFilter: visibilityAttributes,
              });
            }
          } else if (active) {
            observer.observe(document, { childList: true, subtree: true });
          }
        }
        changed();
      };
      const observer = new view.MutationObserver((records) => {
        if (disposed) return;
        const current = root;
        if (
          current?.isConnected &&
          current.matches(sidebar) &&
          records.every((record) => current.contains(record.target))
        ) {
          changed();
          return;
        }
        if (
          !root &&
          !records.some((record) =>
            Array.from(record.addedNodes).some(
              (node) =>
                node.nodeType === 1 &&
                ((node as Element).matches(sidebar) ||
                  (node as Element).querySelector(sidebar)),
            ),
          )
        )
          return;
        refresh();
      });
      const events = [
        "DOMContentLoaded",
        "pageshow",
        "online",
        "offline",
        "popstate",
      ];
      const navigation = (view as Window & { navigation?: EventTarget })
        .navigation;
      for (const event of events) view.addEventListener(event, refresh);
      navigation?.addEventListener("currententrychange", refresh);
      refresh();
      return () => {
        disposed = true;
        observer.disconnect();
        for (const event of events) view.removeEventListener(event, refresh);
        navigation?.removeEventListener("currententrychange", refresh);
      };
    },
  };
}
