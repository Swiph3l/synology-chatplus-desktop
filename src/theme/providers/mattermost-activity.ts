import { visibleElement } from "./dom";

const sidebar = '#sidebar-left.SidebarNavContainer[role="application"]';
const threads = ".SidebarGlobalThreads #sidebar-threads-button";
const teams = "#teamSidebarWrapper";
const roots = [sidebar, threads, teams].join(",");
const channel = 'a.SidebarLink[id^="sidebarItem_"]';
const threadLink = "a#sidebarItem_threads.SidebarLink.unread-title";
const channelBadge = "#unreadMentions.badge .unreadMentions";
const teamBadge = '.team-container .team-btn [data-testid^="team-badge-"]';

function unique(root: ParentNode, selector: string): HTMLElement | null {
  const found = root.querySelectorAll<HTMLElement>(selector);
  return found.length === 1 ? found[0] : null;
}

export function mattermostRoute(document: Document, base: URL | null) {
  const location = document.defaultView?.location;
  if (
    !base ||
    document.defaultView?.navigator?.onLine === false ||
    !location ||
    location.origin !== base.origin ||
    !location.pathname.startsWith(base.pathname)
  )
    return null;
  const path = location.pathname.slice(base.pathname.length);
  return /^[\w-]+\/(?:(?:channels|messages)\/[^/]+|threads(?:\/[a-z0-9]{26})?)\/?$/.test(
    path,
  )
    ? location.pathname
    : null;
}

// Each decoration represents a different scope. A team badge can include the
// very same channel/thread, so none of these numbers are service totals.
export function mattermostActivity(
  document: Document,
  base: URL | null,
): boolean | null {
  if (!mattermostRoute(document, base)) return null;
  const list = unique(document, sidebar);
  if (
    !list ||
    list.closest('[aria-busy="true"], [aria-hidden="true"]') ||
    !visibleElement(document, list)
  )
    return null;
  const visible = (root: ParentNode, selector: string) => {
    const indicators = root.querySelectorAll(selector);
    for (let i = 0; i < Math.min(indicators.length, 256); i++) {
      const indicator = indicators[i];
      if (
        !indicator.closest('[aria-hidden="true"],[aria-busy="true"]') &&
        visibleElement(document, indicator)
      )
        return true;
    }
    return false;
  };
  return (
    visible(
      list,
      `${channel}.unread-title:not(.muted), ${channel} ${channelBadge}`,
    ) ||
    visible(
      document,
      `${threads}.unread ${threadLink}, ${teams} ${teamBadge}.unread-badge, ${teams} ${teamBadge}.badge`,
    )
  );
}

// Ancestors can hide the sidebar without changing anything inside it. Watch
// their own visibility attributes only, never the rest of their subtrees.
export function observeMattermostActivity(
  document: Document,
  changed: () => void,
) {
  const Observer = document.defaultView?.MutationObserver;
  if (!Observer) return () => {};
  const detail = new Observer(changed);
  const visibility = ["class", "aria-busy", "aria-hidden", "hidden", "style"];
  let mounted: Element[] = [];
  function bind() {
    detail.disconnect();
    mounted = [...document.querySelectorAll(roots)];
    const observed = new Set(mounted);
    for (const root of mounted) {
      detail.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [...visibility, "id", "data-testid"],
      });
      for (
        let parent = root.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (observed.has(parent)) break;
        observed.add(parent);
        detail.observe(parent, {
          attributes: true,
          attributeFilter: visibility,
        });
      }
    }
  }
  const mounts = new Observer((records) => {
    const replaced = records.some((record) =>
      [...record.removedNodes, ...record.addedNodes].some((node) => {
        if (node.nodeType !== 1) return false;
        const element = node as Element;
        if (mounted.some((root) => element.contains(root))) return true;
        if (mounted.some((root) => root.contains(element))) return false;
        return element.matches(roots) || Boolean(element.querySelector(roots));
      }),
    );
    if (replaced) {
      bind();
      changed();
    }
  });
  bind();
  mounts.observe(document, { subtree: true, childList: true });
  return () => {
    detail.disconnect();
    mounts.disconnect();
  };
}

export function mattermostChannelAction(document: Document, base: URL | null) {
  let pending: {
    operation: string;
    path: string;
    button: HTMLElement;
    id: string;
  } | null = null;
  return {
    cancel() {
      pending = null;
    },
    step(
      operation: string,
      begin: boolean,
    ): "waiting" | "submitted" | "unavailable" {
      const path = mattermostRoute(document, base);
      const header = unique(
        document,
        '#channel-header[role="banner"][data-channelid]',
      );
      const id = header?.getAttribute("data-channelid");
      if (
        !path ||
        !header ||
        !id ||
        !/^[a-z0-9]{26}$/.test(id) ||
        !visibleElement(document, header)
      )
        return "unavailable";
      const row = unique(
        document,
        `${sidebar} li.SidebarChannel.active > ${channel}.unread-title`,
      );
      const href = row?.getAttribute("href");
      if (!row || !href || !base) return "unavailable";
      let destination: URL;
      try {
        destination = new URL(href, base);
      } catch {
        return "unavailable";
      }
      if (destination.origin !== base.origin || destination.pathname !== path)
        return "unavailable";
      const menu = `SidebarChannelMenu-MenuList-${id}`;
      const button = unique(
        row,
        `button#SidebarChannelMenu-Button-${id}[aria-controls="${menu}"]:not([disabled])`,
      );
      if (!button || !visibleElement(document, row)) return "unavailable";
      if (begin) {
        pending = { operation, path, button, id };
        if (button.getAttribute("aria-expanded") === "false") button.click();
      }
      if (
        !pending ||
        pending.operation !== operation ||
        pending.button !== button ||
        pending.id !== id ||
        pending.path !== path
      )
        return "unavailable";
      const list = unique(document, `#${menu}[role="menu"]`);
      if (!list) return "waiting";
      const item = unique(
        list,
        `#markAsRead-${id}[role="menuitem"]:not([aria-disabled="true"])`,
      );
      if (
        !item ||
        button.getAttribute("aria-expanded") !== "true" ||
        !visibleElement(document, item)
      )
        return "unavailable";
      pending = null;
      item.click();
      return "submitted";
    },
  };
}
