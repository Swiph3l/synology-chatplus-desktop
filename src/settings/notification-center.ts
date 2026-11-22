import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  Notice,
  NotificationPolicy,
  QuietHours,
} from "../app/notifications";
import { providers, type ServiceConfig } from "../app/providers";
import type { Settings } from "../app/settings";
import { currentLanguage, t, type TranslationKey } from "../i18n";

const defaults: NotificationPolicy = {
  doNotDisturb: false,
  quietHours: null,
  services: {},
};

function option(value: string, label: string) {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = label;
  return node;
}

function minuteOfDay(value: string): number | undefined {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return undefined;
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function clockValue(minute: number) {
  return [Math.floor(minute / 60), minute % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function mountNotificationCenter(
  root: HTMLDetailsElement,
  initial: Settings,
  supportsNotifications: (service: ServiceConfig) => boolean,
) {
  let settings = initial;
  let policy = settings.notificationPolicy ?? defaults;
  let notices: Notice[] = [];
  let mounted = false;
  let updating = false;
  let refreshNeeded = false;
  let settingsRevision = 0;
  let fetching = false;
  let unlisten: (() => void) | undefined;
  let disposed = false;
  const visible = () =>
    root.open && !root.closest<HTMLElement>("[data-panel]")?.hidden;
  const byId = <T extends HTMLElement>(id: string) =>
    root.querySelector<T>(`#center-${id}`)!;
  const select = (id: string) => byId<HTMLSelectElement>(id);
  const check = (id: string) => byId<HTMLInputElement>(id);
  const account = () => select("service").value;
  const message = (key?: TranslationKey) => {
    byId("status").textContent = key ? t(key) : "";
  };
  function renderNotices() {
    const list = byId("history");
    const focus = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.noticeAction
      : undefined;
    list.replaceChildren();
    const grouped = new Map<string, Notice[]>();
    for (const notice of notices) {
      if (
        (account() && notice.serviceId !== account()) ||
        (check("unread").checked && notice.read)
      )
        continue;
      const entries = grouped.get(notice.serviceId) ?? [];
      entries.push(notice);
      grouped.set(notice.serviceId, entries);
    }
    const formatter = new Intl.DateTimeFormat(currentLanguage(), {
      dateStyle: "short",
      timeStyle: "short",
    });
    for (const [serviceId, entries] of grouped) {
      const service = settings.services.find(
        (s) => s.id === serviceId && s.enabled,
      );
      if (!service) continue;
      const heading = document.createElement("h3");
      heading.textContent = `${providers[service.provider].name} · ${service.name}`;
      const items = document.createElement("ul");
      for (const notice of entries) {
        const row = document.createElement("li");
        const time = document.createElement("time");
        const date = new Date(notice.time);
        time.dateTime = date.toISOString();
        time.textContent = formatter.format(date);
        row.append(time);
        for (const [action, label] of [
          ["open", "menu.open"],
          ["read", "center.markRead"],
          ["dismiss", "center.dismiss"],
        ] as const) {
          if (action === "read" && notice.read) continue;
          const button = document.createElement("button");
          button.type = "button";
          button.className = "secondary";
          button.textContent = t(label);
          button.dataset.noticeAction = `${notice.id}-${action}`;
          button.onclick = () => {
            void run(async () => {
              if (action === "open")
                await invoke("open_local_notice", { id: notice.id });
              else {
                await invoke("update_local_notice", { id: notice.id, action });
                await refresh();
              }
            });
          };
          row.append(button);
        }
        items.append(row);
      }
      list.append(heading, items);
    }
    if (!list.childElementCount) list.textContent = t("center.empty");
    if (focus)
      (
        list.querySelector<HTMLElement>(`[data-notice-action="${focus}"]`) ??
        list.querySelector<HTMLElement>("button") ??
        select("service")
      ).focus();
  }
  async function refresh() {
    refreshNeeded = true;
    if (fetching || !mounted || !visible()) return;
    fetching = true;
    try {
      while (refreshNeeded && visible() && !disposed) {
        refreshNeeded = false;
        const revision = settingsRevision;
        const snapshot = await invoke<Notice[]>("get_notification_center");
        if (revision !== settingsRevision) {
          refreshNeeded = true;
          continue;
        }
        notices = snapshot;
        renderNotices();
      }
    } catch {
      message("center.error");
    } finally {
      fetching = false;
    }
  }
  function showPolicy(refreshHours: boolean) {
    check("dnd").checked = policy.doNotDisturb;
    if (refreshHours) {
      check("quiet").checked = Boolean(policy.quietHours);
      check("start").value = clockValue(policy.quietHours?.startMinute ?? 1320);
      check("end").value = clockValue(policy.quietHours?.endMinute ?? 420);
    }
    const entry = Object.hasOwn(policy.services, account())
      ? policy.services[account()]
      : undefined;
    byId("service-prefs").hidden = !account();
    const mutedUntil = entry?.muteUntil ?? 0;
    const muted = mutedUntil > Date.now();
    byId("mute").textContent = t(muted ? "center.unmute" : "center.mute");
    byId("mute").dataset.muted = String(muted);
    byId("until").textContent = muted
      ? t("center.until", {
          time: new Date(mutedUntil).toLocaleTimeString(currentLanguage(), {
            hour: "2-digit",
            minute: "2-digit",
          }),
        })
      : "";
    check("sound").checked = entry?.sound ?? true;
    select("preview").value = entry?.preview ?? "";
  }
  function setServices() {
    const selected = account();
    const supported = settings.services.filter(
      (s) => s.enabled && supportsNotifications(s),
    );
    select("service").replaceChildren(
      option("", t("center.allServices")),
      ...supported.map((s) => option(s.id, s.name)),
    );
    if (supported.some((s) => s.id === selected))
      select("service").value = selected;
  }
  async function run(action: () => Promise<void>) {
    if (updating) return;
    updating = true;
    byId<HTMLFieldSetElement>("controls").disabled = true;
    message();
    try {
      await action();
    } catch {
      message("center.error");
    } finally {
      updating = false;
      byId<HTMLFieldSetElement>("controls").disabled = false;
      showPolicy(false);
    }
  }
  function change(change: Record<string, unknown>) {
    void run(async () => {
      const revision = settingsRevision;
      const saved = await invoke<NotificationPolicy>(
        "change_notification_policy",
        { change },
      );
      if (settingsRevision === revision) policy = saved;
      showPolicy(change.type === "quiet-hours");
    });
  }
  function setSettings(next: Settings) {
    settingsRevision++;
    const previous = policy;
    const accountsChanged =
      mounted &&
      (settings.services.length !== next.services.length ||
        next.services.some((service, i) => {
          const saved = settings.services[i];
          return (
            service.id !== saved.id ||
            service.name !== saved.name ||
            service.enabled !== saved.enabled ||
            service.provider !== saved.provider ||
            service.url !== saved.url
          );
        }));
    settings = next;
    policy = next.notificationPolicy ?? defaults;
    if (mounted) {
      if (accountsChanged) {
        setServices();
        notices = [];
        renderNotices();
        void refresh();
      }
      showPolicy(
        JSON.stringify(policy.quietHours) !==
          JSON.stringify(previous.quietHours),
      );
    }
  }
  async function mount() {
    if (mounted) {
      await refresh();
      return;
    }
    mounted = true;
    const controls = document.createElement("fieldset");
    controls.id = "center-controls";
    controls.innerHTML = `
      <legend>${t("center.title")}</legend>
      <small>${t("center.retention")}</small>
      <label class="toggle"><input id="center-dnd" type="checkbox">${t("center.dnd")}</label>
      <details><summary>${t("center.quiet")}</summary>
        <label class="toggle"><input id="center-quiet" type="checkbox">${t("center.quiet")}</label>
        <div class="center-times"><label>${t("center.from")} <input id="center-start" type="time"></label>
        <label>${t("center.to")} <input id="center-end" type="time"></label>
        <button id="center-save-hours" type="button" class="secondary">${t("common.save")}</button></div>
      </details>
      <label for="center-service">${t("common.services")}</label><select id="center-service"></select>
      <div id="center-service-prefs" hidden>
        <label class="toggle"><input id="center-sound" type="checkbox">${t("notifications.sound")}</label>
        <label for="center-preview">${t("notifications.preview")}</label><select id="center-preview"></select>
        <button type="button" id="center-mute" class="secondary"></button> <small id="center-until"></small>
        <button type="button" id="center-reset" class="secondary">${t("center.reset")}</button>
      </div>
      <label class="toggle"><input id="center-unread" type="checkbox">${t("center.unreadOnly")}</label>
      <div id="center-history"></div><small id="center-status" role="status"></small>`;
    root.append(controls);
    select("preview").append(
      option("", t("center.inherit")),
      ...(["full", "sender", "generic"] as const).map((value) =>
        option(value, t(`notifications.${value}`)),
      ),
    );
    setServices();
    showPolicy(true);
    byId("dnd").onchange = () =>
      change({ type: "do-not-disturb", enabled: check("dnd").checked });
    byId("save-hours").onclick = () => {
      let hours: QuietHours | null = null;
      if (check("quiet").checked) {
        const startMinute = minuteOfDay(check("start").value);
        const endMinute = minuteOfDay(check("end").value);
        if (
          startMinute === undefined ||
          endMinute === undefined ||
          startMinute === endMinute
        ) {
          message("center.hoursError");
          return;
        }
        hours = { startMinute, endMinute };
      }
      change({ type: "quiet-hours", hours });
    };
    select("service").onchange = () => {
      showPolicy(false);
      renderNotices();
    };
    byId("mute").onclick = () =>
      change({
        type: "mute",
        id: account(),
        muted: byId("mute").dataset.muted !== "true",
      });
    check("sound").onchange = () =>
      change({ type: "sound", id: account(), enabled: check("sound").checked });
    select("preview").onchange = () =>
      change({
        type: "preview",
        id: account(),
        preview: select("preview").value || null,
      });
    byId("reset").onclick = () => change({ type: "reset", id: account() });
    check("unread").onchange = renderNotices;
    unlisten = await listen("notification-center-changed", () => {
      void refresh();
    });
    if (disposed) {
      unlisten();
      return;
    }
    await refresh();
  }
  function show() {
    if (visible()) void mount().catch(() => message("center.error"));
  }
  root.addEventListener("toggle", show);
  document
    .getElementById("tab-notifications")
    ?.addEventListener("click", () => {
      void Promise.resolve().then(show);
    });
  window.addEventListener("focus", () => {
    if (mounted && visible()) showPolicy(false);
  });
  window.addEventListener(
    "pagehide",
    () => {
      disposed = true;
      unlisten?.();
    },
    { once: true },
  );
  return {
    setSettings,
    open() {
      root.open = true;
      root.querySelector("summary")?.focus();
      show();
    },
  };
}
