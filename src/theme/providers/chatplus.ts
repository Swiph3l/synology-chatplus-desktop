import { createViewContext, eventInside, visibleElement } from "./dom";
import type { ProviderUnreadAdapter, ProviderUnreadSnapshot } from "./types";

const tabSelector = '[id^="sidebar-tab-item-"]';
const indicatorSelector = '[data-testid="tab-item-indicator"]';
const viewSelector = "body.eos-scope .message-viewer-scrollbar";
const chatIcon = ".icn_functionbar_chat, .icn_functionbar_chat_fill";
const teamIcon = ".icn_functionbar_teams, .icn_functionbar_teams_fill";
const functionIcon = `.v-icon:is(${chatIcon}, ${teamIcon})`;
const functionBadge = "div.absolute.bg-signal-error.border-radius-full";
const inactive = '[hidden], [inert], [aria-busy="true"], [aria-hidden="true"]';

function loading(document: Document, wrapper: Element | null) {
  const mask = wrapper?.querySelector(":scope > .v-spin-wrapper-masking");
  return !!mask && visibleElement(document, mask);
}

function latestPostVisible(document: Document, scroll: HTMLElement) {
  const posts = scroll.querySelectorAll<HTMLElement>(
    ':scope > .v-scrollbar-inner div[id^="post-"]',
  );
  const post = posts[posts.length - 1];
  if (
    !post ||
    !/^post-\d+$/.test(post.id) ||
    post.closest(inactive) ||
    !visibleElement(document, post)
  )
    return false;
  const pane = scroll.getBoundingClientRect();
  const row = post.getBoundingClientRect();
  const top = Math.max(row.top, pane.top);
  const bottom = Math.min(row.bottom, pane.bottom);
  if (bottom <= top || row.bottom > pane.bottom + 2) return false;
  const hit = document.elementFromPoint(
    row.left + row.width / 2,
    (top + bottom) / 2,
  );
  return hit !== null && post.contains(hit);
}

function projectHostPresentation(document: Document) {
  const window = document.defaultView;
  const keys = ["hasFocus", "hidden", "visibilityState"] as const;
  const originals = keys.map((key) =>
    Object.getOwnPropertyDescriptor(document, key),
  );
  const browserHasFocus = document.hasFocus.bind(document);
  const originalReader = (key: "hidden" | "visibilityState") => {
    for (
      let owner: object | null = document;
      owner;
      owner = Object.getPrototypeOf(owner)
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, key);
      if (descriptor)
        return descriptor.get
          ? () => descriptor.get!.call(document)
          : () => descriptor.value;
    }
    return () => undefined;
  };
  const browserHidden = originalReader("hidden");
  const browserVisibility = originalReader("visibilityState");
  const browserVisible = () =>
    browserHidden() !== true && browserVisibility() === "visible";
  let foreground: boolean | undefined;
  const hidden = () => foreground !== true || !browserVisible();
  const visibilityState = () => (hidden() ? "hidden" : "visible");
  const hasFocus = () => !hidden() && browserHasFocus();
  const descriptors: PropertyDescriptor[] = [
    { configurable: true, writable: true, value: hasFocus },
    { configurable: true, get: hidden },
    { configurable: true, get: visibilityState },
  ];
  const restore = () => {
    keys.forEach((key, index) => {
      const current = Object.getOwnPropertyDescriptor(document, key);
      if (
        !current ||
        (index === 0
          ? current.value !== hasFocus
          : current.get !== descriptors[index].get)
      )
        return;
      const original = originals[index];
      if (original) Object.defineProperty(document, key, original);
      else Reflect.deleteProperty(document, key);
    });
  };
  let projected = false;
  if (window) {
    try {
      // Swiph3l: A minimized/background child WebView can stay logically focused and visible. Native foreground must reach the provider's public browser APIs before its scripts run; gating our bridge alone cannot repair upstream notification eligibility.
      keys.forEach((key, index) =>
        Object.defineProperty(document, key, descriptors[index]),
      );
      projected = true;
    } catch {
      // Swiph3l: Browser-owned non-configurable properties must stay intact; undo a partial projection instead of leaving inconsistent public focus/visibility.
      restore();
    }
  }
  let lastFocus = browserVisible() && browserHasFocus();
  let lastVisibility = browserVisible() ? "visible" : "hidden";
  let ownEvent: Event | undefined;
  const dispatch = (target: Document | Window, type: string) => {
    ownEvent = new (window?.Event ?? Event)(type);
    try {
      target.dispatchEvent(ownEvent);
    } finally {
      ownEvent = undefined;
    }
  };
  const sync = () => {
    const nextFocus = hasFocus();
    const nextVisibility = visibilityState();
    const focusChanged = nextFocus !== lastFocus;
    const visibilityChanged = nextVisibility !== lastVisibility;
    lastFocus = nextFocus;
    lastVisibility = nextVisibility;
    if (window && focusChanged && !nextFocus) dispatch(window, "blur");
    if (visibilityChanged) dispatch(document, "visibilitychange");
    if (window && focusChanged && nextFocus) dispatch(window, "focus");
  };
  const focusChanged = (event: Event) => {
    if (!projected || event === ownEvent) return;
    if (event.type === "focus" && !hasFocus()) {
      // Swiph3l: Logical child focus must not reactivate a hidden provider; restore can expose focus only when the original browser is genuinely focused and visible too.
      event.stopImmediatePropagation();
      return;
    }
    lastFocus = hasFocus();
  };
  const visibilityChanged = (event: Event) => {
    if (!projected || event === ownEvent) return;
    if (foreground !== true) {
      event.stopImmediatePropagation();
      return;
    }
    lastVisibility = visibilityState();
    const nextFocus = hasFocus();
    if (nextFocus !== lastFocus && window) {
      lastFocus = nextFocus;
      dispatch(window, nextFocus ? "focus" : "blur");
    }
  };
  if (projected) {
    window?.addEventListener("focus", focusChanged, true);
    window?.addEventListener("blur", focusChanged, true);
    document.addEventListener("visibilitychange", visibilityChanged, true);
  }
  return {
    setForeground(value: boolean) {
      foreground = value;
      if (projected) sync();
    },
    dispose() {
      window?.removeEventListener("focus", focusChanged, true);
      window?.removeEventListener("blur", focusChanged, true);
      document.removeEventListener("visibilitychange", visibilityChanged, true);
      restore();
      projected = false;
    },
  };
}

export function createChatplusAdapter(
  document: Document,
): ProviderUnreadAdapter {
  const presentation = projectHostPresentation(document);
  const contexts = createViewContext(document, viewSelector, "chatplus-view");
  let sawFunctionBar = false;
  const snapshot = (): ProviderUnreadSnapshot => {
    // ChatPlus 1.0.0-00783 keeps Chats and Teams mounted independently of
    // the selected sidebar. Both dots and capped counters mean activity.
    const app = document.querySelector("body.eos-scope #chat-main-app");
    const icons = app ? [...app.querySelectorAll(functionIcon)] : [];
    if (icons.length) sawFunctionBar = true;
    const buttons = icons
      .map((icon) => icon.closest("button"))
      .filter((button) => button !== null);
    const marked = buttons.some((button) =>
      [...button.children].some((child) => child.matches(functionBadge)),
    );
    const positive =
      marked ||
      !!document.querySelector(
        `body.eos-scope ${tabSelector} ${indicatorSelector}`,
      );
    const partial = { hasUnread: positive || null, count: null };
    if (
      document.defaultView?.navigator?.onLine === false ||
      (app && loading(document, app.querySelector(":scope > .v-spin-wrapper")))
    )
      return partial;
    if (sawFunctionBar) {
      if (
        icons.length !== 2 ||
        buttons.length !== 2 ||
        !icons.every((icon) =>
          icon.matches("button > div.flex.flex-row > .v-icon"),
        ) ||
        buttons[0] === buttons[1] ||
        !icons.some((icon) => icon.matches(chatIcon)) ||
        !icons.some((icon) => icon.matches(teamIcon)) ||
        buttons.some(
          (button) =>
            button.closest(inactive) || !visibleElement(document, button),
        )
      )
        return partial;
      return {
        hasUnread: positive,
        count: null,
        readSurface: { controls: buttons, marked },
      };
    }
    // Earlier layouts expose just the tabs. Never fall back to a partial
    // sidebar while a previously observed function bar is being rebuilt.
    if (positive) return partial;
    const tabs = [
      ...document.querySelectorAll(`body.eos-scope ${tabSelector}`),
    ];
    return tabs.length > 0 &&
      new Set(tabs.map((tab) => tab.id)).size === tabs.length &&
      tabs.every(
        (tab) => !tab.closest(inactive) && visibleElement(document, tab),
      )
      ? { hasUnread: false, count: null }
      : partial;
  };
  const view = (sample = snapshot()) => {
    if (sample.hasUnread === null) return null;
    const candidates = [
      ...document.querySelectorAll<HTMLElement>(viewSelector),
    ].filter(
      (element) =>
        !element.closest('[data-testid="thread-viewer-comments-section"]') &&
        !element.closest(inactive) &&
        !loading(document, element.closest(".v-spin-wrapper")) &&
        visibleElement(document, element) &&
        element.clientHeight > 0,
    );
    // Swiph3l: An ambiguous pane/thread layout cannot prove which conversation the user is reading.
    return candidates.length === 1 ? candidates[0] : null;
  };
  const viewport = (current: HTMLElement) => {
    // The provider scrolls its direct view. Code and attachment previews
    // inside a post can have their own unrelated scrollbars.
    const mapped = current.querySelectorAll<HTMLElement>(
      ":scope > .v-scrollbar-view",
    );
    if (mapped.length) {
      const scroll = mapped[0];
      return mapped.length === 1 &&
        scroll.querySelectorAll(":scope > .v-scrollbar-inner").length === 1 &&
        scroll.clientHeight > 0 &&
        ["auto", "scroll"].includes(
          document.defaultView?.getComputedStyle(scroll).overflowY ?? "",
        ) &&
        visibleElement(document, scroll)
        ? scroll
        : null;
    }
    // On other layouts require a unique native scroll container.
    const candidates = [
      current,
      ...current.querySelectorAll<HTMLElement>("*"),
    ].filter(
      (element) =>
        element.clientHeight > 0 &&
        ["auto", "scroll"].includes(
          document.defaultView?.getComputedStyle(element).overflowY ?? "",
        ) &&
        visibleElement(document, element),
    );
    return candidates.length === 1 ? candidates[0] : null;
  };
  const composer = (current: HTMLElement) => {
    const app = current.closest("#chat-main-app");
    const candidates = [
      ...(app?.querySelectorAll<HTMLElement>(
        '[data-testid="message-create-box-text-area"]',
      ) ?? []),
    ].filter(
      (element) =>
        !element.closest('[data-testid="thread-viewer-comments-section"]') &&
        visibleElement(document, element) &&
        !element.hasAttribute("disabled"),
    );
    // Swiph3l: The main composer has its own audited test ID; accepting every
    // textarea would also accept search, thread replies and settings controls.
    return candidates.length === 1 ? candidates[0] : null;
  };
  return {
    source: "chatplus-dom",
    snapshot,
    providerUnreadZero: () => snapshot().hasUnread === false,
    onHostForegroundChanged: presentation.setForeground,
    observe(changed) {
      const stop = contexts.observe(changed);
      document.defaultView?.addEventListener("online", changed);
      document.defaultView?.addEventListener("offline", changed);
      return () => {
        document.defaultView?.removeEventListener("online", changed);
        document.defaultView?.removeEventListener("offline", changed);
        stop();
        presentation.dispose();
      };
    },
    contentContext(sample) {
      const current = view(sample);
      return current && viewport(current) ? contexts.key(current) : null;
    },
    readContext(mode, sample) {
      const current = view(sample);
      if (!current) return null;
      const scroll = viewport(current);
      if (!scroll) return null;
      const { clientHeight, scrollHeight, scrollTop } = scroll;
      if (
        ![clientHeight, scrollHeight, scrollTop].every(Number.isFinite) ||
        scrollHeight < clientHeight ||
        scrollTop < 0 ||
        Math.abs(scrollHeight - clientHeight - scrollTop) > 2 ||
        (mode === "automatic" && !latestPostVisible(document, scroll)) ||
        [
          ...document.querySelectorAll(
            '#chat-main-app [data-testid="message-view-hover-button"]',
          ),
        ].some((button) => visibleElement(document, button))
      )
        return null;
      return contexts.key(current);
    },
    interactionContext(event) {
      const current = view();
      const scroll = current && viewport(current);
      const editor = current && composer(current);
      return current &&
        scroll &&
        (eventInside(event, scroll) ||
          (editor !== null && eventInside(event, editor)))
        ? contexts.key(current)
        : null;
    },
    // ChatPlus exposes aggregate badges but no verified notification-tag mapping.
    isViewingNotification: () => false,
  };
}
