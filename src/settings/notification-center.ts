import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  Notice,
  NotificationPolicy,
  QuietHours,
} from "../app/notifications";
import { providers, type ServiceConfig } from "../app/providers";
import { providerIcon } from "../ui/rail-icons";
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
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let muteTimer: ReturnType<typeof setTimeout> | undefined;
  let unlisten: (() => void) | undefined;
  let disposed = false;
  const visible = () =>
    root.open && !root.closest<HTMLElement>("[data-panel]")?.hidden;
  const byId = <T extends HTMLElement>(id: string) =>
    root.querySelector<T>(`#center-${id}`)!;
  const select = (id: string) => byId<HTMLSelectElement>(id);
  const check = (id: string) => byId<HTMLInputElement>(id);
  const account = () => select("service").value;
  const providerFilter = () => select("provider").value;
  const message = (key?: TranslationKey) => {
    byId("status").textContent = key ? t(key) : "";
  };
  const groups = new Map<
    string,
    { section: HTMLElement; list: HTMLUListElement }
  >();
  const rows = new Map<number, HTMLLIElement>();
  const conversations = new Map<string, HTMLLIElement>();
  const formatter = new Intl.DateTimeFormat(currentLanguage(), {
    dateStyle: "short",
    timeStyle: "short",
  });
  const empty = document.createElement("p");
  empty.textContent = t("center.empty");

  function place(parent: HTMLElement, node: HTMLElement, index: number) {
    const next = parent.children[index];
    if (next !== node) parent.insertBefore(node, next ?? null);
  }

  function createRow(notice: Notice) {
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
    return row;
  }

  function renderNotices() {
    const history = byId("history");
    const focused = history.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    const services = new Map(
      settings.services.filter((s) => s.enabled).map((s) => [s.id, s]),
    );
    const retained = new Set<number>();
    const positions = new Map<string, number>();
    const conversationPositions = new Map<string, number>();
    const filter = account();
    const provider = providerFilter();
    const unreadOnly = check("unread").checked;
    for (const notice of notices) {
      const service = services.get(notice.serviceId);
      if (
        !service ||
        (provider && service.provider !== provider) ||
        (filter && service.id !== filter) ||
        (unreadOnly && notice.read)
      )
        continue;
      let group = groups.get(service.id);
      if (!group) {
        const section = document.createElement("section");
        const heading = document.createElement("h3");
        heading.append(
          providerIcon(service.provider),
          document.createTextNode(
            `${providers[service.provider].name} · ${service.name}`,
          ),
        );
        const list = document.createElement("ul");
        section.append(heading, list);
        group = { section, list };
        groups.set(service.id, group);
      }
      const position = positions.get(service.id) ?? 0;
      if (position === 0) place(history, group.section, positions.size);
      let list = group.list;
      let index = position;
      if (notice.conversationGroup !== undefined) {
        const key = `${service.id}/${notice.conversationGroup}`;
        const count = conversationPositions.get(key) ?? 0;
        if (count === 0) {
          let container = conversations.get(key);
          if (!container) {
            container = document.createElement("li");
            container.className = "center-conversation";
            container.append(
              document.createElement("h4"),
              document.createElement("ul"),
            );
            conversations.set(key, container);
          }
          container.firstElementChild!.textContent = t("center.conversation", {
            time: formatter.format(new Date(notice.time)),
          });
          place(list, container, position);
          positions.set(service.id, position + 1);
        }
        list = conversations.get(key)!.lastElementChild as HTMLUListElement;
        index = count;
        conversationPositions.set(key, count + 1);
      } else {
        positions.set(service.id, position + 1);
      }
      const row = rows.get(notice.id) ?? createRow(notice);
      rows.set(notice.id, row);
      if (row.dataset.read !== String(notice.read)) {
        row.dataset.read = String(notice.read);
        row.querySelector<HTMLButtonElement>(
          `[data-notice-action="${notice.id}-read"]`,
        )!.hidden = notice.read;
      }
      place(list, row, index);
      retained.add(notice.id);
    }
    for (const [id, row] of rows) {
      if (!retained.has(id)) {
        row.remove();
        rows.delete(id);
      }
    }
    for (const [key, section] of conversations) {
      if (!conversationPositions.has(key)) {
        section.remove();
        conversations.delete(key);
      }
    }
    byId<HTMLButtonElement>("clear").disabled = retained.size === 0;
    for (const [id, group] of groups) {
      if (!positions.has(id)) {
        group.section.remove();
        groups.delete(id);
      }
    }
    if (positions.size) empty.remove();
    else if (!history.contains(empty)) history.append(empty);
    if (focused && (!history.contains(focused) || focused.hidden)) {
      (
        history.querySelector<HTMLElement>("button:not([hidden])") ??
        select("service")
      ).focus();
    } else if (focused && document.activeElement !== focused) focused.focus();
  }
  async function refresh() {
    refreshNeeded = true;
    if (fetching || !mounted || !visible()) return;
    fetching = true;
    try {
      // Combine same-turn arrival and conversation grouping events. Events
      // received during IPC still request another snapshot in the loop.
      await Promise.resolve();
      while (refreshNeeded && visible() && !disposed) {
        refreshNeeded = false;
        const revision = settingsRevision;
        const snapshot = await invoke<Notice[]>("get_notification_center");
        if (disposed || !visible()) return;
        if (revision !== settingsRevision) {
          refreshNeeded = true;
          continue;
        }
        notices = snapshot;
        clearTimeout(expiryTimer);
        if (snapshot.length) {
          const oldest = Math.min(...snapshot.map((notice) => notice.time));
          // One wake-up at the retention boundary while history is displayed.
          const delay = Math.min(
            86_400_000,
            Math.max(1000, oldest + 86_400_000 - Date.now()),
          );
          expiryTimer = setTimeout(() => {
            if (visible()) void refresh();
          }, delay);
        }
        renderNotices();
      }
    } catch {
      message("center.error");
    } finally {
      fetching = false;
    }
  }
  function selectedPolicy() {
    const id = account();
    return Object.hasOwn(policy.services, id) ? policy.services[id] : undefined;
  }
  function updateMute() {
    clearTimeout(muteTimer);
    if (disposed || !visible()) return;
    const until = selectedPolicy()?.muteUntil ?? 0;
    const remaining = until - Date.now();
    const muted = remaining > 0;
    byId("mute").textContent = t(muted ? "center.unmute" : "center.mute");
    byId("mute").dataset.muted = String(muted);
    byId("until").textContent = muted
      ? t("center.until", {
          time: new Date(until).toLocaleTimeString(currentLanguage(), {
            hour: "2-digit",
            minute: "2-digit",
          }),
        })
      : "";
    // Imported deadlines can exceed the browser's signed 32-bit timer limit.
    if (muted)
      muteTimer = setTimeout(updateMute, Math.min(remaining, 2_147_483_647));
  }
  function showPolicy(refreshHours: boolean) {
    check("dnd").checked = policy.doNotDisturb;
    if (refreshHours) {
      check("quiet").checked = Boolean(policy.quietHours);
      check("start").value = clockValue(policy.quietHours?.startMinute ?? 1320);
      check("end").value = clockValue(policy.quietHours?.endMinute ?? 420);
    }
    const entry = selectedPolicy();
    byId("service-prefs").hidden = !account();
    updateMute();
    check("priority").checked = entry?.priority ?? false;
    check("sound").checked = entry?.sound ?? true;
    select("preview").value = entry?.preview ?? "";
  }
  function setServices() {
    const selected = account();
    const supported = settings.services.filter(
      (s) => s.enabled && supportsNotifications(s),
    );
    const provider = providerFilter();
    const available = [
      ...new Set(supported.map((service) => service.provider)),
    ];
    select("provider").replaceChildren(
      option("", t("center.allProviders")),
      ...available.map((id) => option(id, providers[id].name)),
    );
    select("provider").value = available.some((id) => id === provider)
      ? provider
      : "";
    const accounts = supported.filter(
      (s) => !providerFilter() || s.provider === providerFilter(),
    );
    select("service").replaceChildren(
      option("", t("center.allServices")),
      ...accounts.map((s) => option(s.id, s.name)),
    );
    select("service").value = accounts.some((s) => s.id === selected)
      ? selected
      : "";
  }
  async function run(action: () => Promise<void>) {
    if (updating) return;
    updating = true;
    const controls = byId<HTMLFieldSetElement>("controls");
    // Disabling a fieldset blurs its focused child in Chromium and WebKit.
    const focused = controls.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    controls.disabled = true;
    message();
    try {
      await action();
    } catch {
      message("center.error");
    } finally {
      updating = false;
      controls.disabled = false;
      showPolicy(false);
      if (
        focused &&
        visible() &&
        (document.activeElement === document.body ||
          document.activeElement === focused)
      ) {
        const target =
          controls.contains(focused) && !focused.matches(":disabled, [hidden]")
            ? focused
            : (byId("history").querySelector<HTMLElement>(
                "button:not([hidden])",
              ) ?? select("service"));
        target.focus();
      }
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
      updateMute();
      await refresh();
      return;
    }
    mounted = true;
    const controls = document.createElement("fieldset");
    controls.id = "center-controls";
    controls.setAttribute("aria-labelledby", "notification-center-title");
    controls.innerHTML = `
      <small>${t("center.retention")}</small>
      <label class="toggle"><input id="center-dnd" type="checkbox">${t("center.dnd")}</label>
      <details><summary>${t("center.quiet")}</summary>
        <label class="toggle"><input id="center-quiet" type="checkbox">${t("center.quiet")}</label>
        <div class="center-times"><label>${t("center.from")} <input id="center-start" type="time"></label>
        <label>${t("center.to")} <input id="center-end" type="time"></label>
        <button id="center-save-hours" type="button" class="secondary">${t("common.save")}</button></div>
      </details>
      <label for="center-provider">${t("services.provider")}</label><select id="center-provider"></select>
      <label for="center-service">${t("common.services")}</label><select id="center-service"></select>
      <div id="center-service-prefs" hidden>
        <label class="toggle"><input id="center-priority" type="checkbox">${t("center.priority")}</label>
        <label class="toggle"><input id="center-sound" type="checkbox">${t("notifications.sound")}</label>
        <label for="center-preview">${t("notifications.preview")}</label><select id="center-preview"></select>
        <button type="button" id="center-mute" class="secondary"></button> <small id="center-until"></small>
        <button type="button" id="center-reset" class="secondary">${t("center.reset")}</button>
      </div>
      <label class="toggle"><input id="center-unread" type="checkbox">${t("center.unreadOnly")}</label>
      <button type="button" class="secondary" id="center-clear" disabled>${t("center.clearVisible")}</button>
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
    select("provider").onchange = () => {
      setServices();
      showPolicy(false);
      renderNotices();
    };
    byId("clear").onclick = () => {
      const ids = [...rows.keys()];
      void run(async () => {
        await invoke("dismiss_local_notices", { ids });
        await refresh();
      });
    };
    byId("mute").onclick = () =>
      change({
        type: "mute",
        id: account(),
        muted: (selectedPolicy()?.muteUntil ?? 0) <= Date.now(),
      });
    check("priority").onchange = () =>
      change({
        type: "priority",
        id: account(),
        enabled: check("priority").checked,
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
    else clearTimeout(muteTimer);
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
      clearTimeout(expiryTimer);
      clearTimeout(muteTimer);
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
