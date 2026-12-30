// Adapted from turbogizzmo's macOS fork, commit b53e860 (GPL-3.0-only).
import type { ProviderHostWindow } from "./provider-unread";
import { nativeBridge } from "./native-bridge";

// WKWebView has no usable web Notification API on macOS. Providers get a
// standards-shaped replacement that forwards to the shell; delivery, muting and
// focus suppression stay native decisions, exactly as with WebView2 on Windows.
export const TITLE_LIMIT = 512;
export const BODY_LIMIT = 4096;
export const TAG_LIMIT = 512;

type Permission = "default" | "granted" | "denied";

export interface WebkitNotificationHost extends ProviderHostWindow {
  Notification?: unknown;
  crypto?: Pick<Crypto, "getRandomValues">;
}

const text = (value: unknown, limit: number) =>
  value === undefined || value === null ? "" : String(value).slice(0, limit);

export function sessionId(host: WebkitNotificationHost): string {
  const bytes = new Uint8Array(16);
  try {
    host.crypto?.getRandomValues(bytes);
  } catch {
    // Random identity only separates page loads; a zeroed id still works for one load.
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function installWebkitNotifications(host: WebkitNotificationHost) {
  const session = sessionId(host);
  let next = 0;
  const live = new Map<number, ChatPlusNotification>();

  class ChatPlusNotification extends EventTarget {
    // Granting here only lets providers create notifications; the shell drops
    // them when global, service or macOS notification settings say no.
    static get permission(): Permission {
      return "granted";
    }
    static requestPermission(
      callback?: (permission: Permission) => void,
    ): Promise<Permission> {
      try {
        callback?.("granted");
      } catch {
        // A provider callback failure must not reject the permission promise.
      }
      return Promise.resolve("granted");
    }
    static get maxActions() {
      return 0;
    }

    readonly title: string;
    readonly body: string;
    readonly tag: string;
    readonly icon: string;
    readonly data: unknown;
    readonly silent: boolean | null;
    readonly lang: string;
    readonly dir: NotificationDirection;
    readonly timestamp = Date.now();
    onclick: ((event: Event) => void) | null = null;
    onshow: ((event: Event) => void) | null = null;
    onclose: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    #id: number;
    #closed = false;

    constructor(title: string, options: NotificationOptions = {}) {
      super();
      if (arguments.length === 0)
        throw new TypeError("Notification requires a title.");
      this.title = text(title, TITLE_LIMIT);
      this.body = text(options.body, BODY_LIMIT);
      // Correlation tags must remain exact; a clipped prefix could identify
      // another notification. Oversized tags carry no conversation evidence.
      const tag = text(options.tag, TAG_LIMIT + 1);
      this.tag = tag.length > TAG_LIMIT ? "" : tag;
      this.icon = text(options.icon, 2048);
      this.data = options.data ?? null;
      this.silent = typeof options.silent === "boolean" ? options.silent : null;
      this.lang = text(options.lang, 128);
      this.dir =
        options.dir === "rtl" || options.dir === "ltr" ? options.dir : "auto";
      this.#id = ++next;
      for (const type of ["click", "show", "close", "error"] as const) {
        this.addEventListener(type, (event) =>
          this[`on${type}`]?.call(this, event),
        );
      }
      let sent = false;
      const bridge = nativeBridge(host);
      if (bridge) {
        try {
          bridge.postMessage(
            JSON.stringify({
              chatplusNotification: 1,
              session,
              id: this.#id,
              title: this.title,
              body: this.body,
              tag: this.tag,
              silent: this.silent === true,
            }),
          );
          sent = true;
          if (live.size >= 128) live.delete(live.keys().next().value!);
          live.set(this.#id, this);
          host.__chatplusWebkitQueued?.(`${session}:${this.#id}`);
        } catch {
          // A navigating view can revoke the bridge; report the failure like a browser would.
        }
      }
      // Handing a packet to the outbox does not prove OS delivery.
      if (!sent) queueMicrotask(() => this.dispatchEvent(new Event("error")));
    }

    close() {
      if (this.#closed) return;
      this.#closed = true;
      live.delete(this.#id);
      queueMicrotask(() => this.dispatchEvent(new Event("close")));
    }
  }

  Object.defineProperty(host, "__chatplusNotificationEvent", {
    configurable: true,
    value: (documentSession: string, id: number, event: string) => {
      if (documentSession !== session || /^0+$/.test(session)) return false;
      const notice = live.get(id);
      if (!notice || !["show", "click", "close"].includes(event)) return false;
      if (event === "close") notice.close();
      else {
        if (event === "click") live.delete(id);
        notice.dispatchEvent(new Event(event));
      }
      return true;
    },
  });
  Object.defineProperty(host, "Notification", {
    configurable: true,
    writable: true,
    value: ChatPlusNotification,
  });
  return ChatPlusNotification;
}

(() => {
  if (typeof window === "undefined" || window.top !== window) return;
  installWebkitNotifications(window as unknown as WebkitNotificationHost);
})();
