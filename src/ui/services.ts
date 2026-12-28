import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getSettings, type Settings } from "../app/settings";
import { providers, type ServiceConfig } from "../app/providers";
import { bindShellTheme } from "../theme/theme";
import { providerIcon, railIcon } from "./rail-icons";
import { setLanguage, t } from "../i18n";
import { updates, type UpdateSnapshot } from "../app/updates";
import { createFooter } from "./footer";
import { mountSpotifyPlayer } from "./spotify-player";
import { renderTikTokLanding } from "./tiktok-landing";
import {
  acceptUnreadSnapshot,
  type ServiceUnreadState,
  type UnreadSnapshot,
} from "../app/unread";
import { applyNotificationColor } from "../app/notification-colors";
import {
  attachmentDownloadStatus,
  type AttachmentDownload,
} from "../app/downloads";
import { bindRailReorder } from "./rail-reorder";
import { sameSession } from "./service-press";
import { observeServiceViewport } from "./service-viewport";
import { observeNetworkRecovery } from "./service-recovery";
import {
  defaultSidebar,
  entryFor,
  isSidebar,
  mergeOrder,
  serviceBuckets,
  workspaces,
  workspaceUnread,
  type Sidebar,
} from "../app/sidebar";
import { organizer, quickSwitch, textButton } from "./sidebar-tools";
import type { TranslationKey } from "../i18n";

const connectionLabels = {
  connecting: "common.connecting",
  connected: "common.connected",
  unknown: "common.unknown",
  offline: "common.offline",
  error: "common.error",
} as const satisfies Record<string, TranslationKey>;
type Connection = keyof typeof connectionLabels;

const railContent = (value: Settings) =>
  JSON.stringify([
    value.services,
    value.sidebar,
    value.language,
    value.notificationPolicy?.services,
  ]);

function showServiceUnread(
  button: HTMLButtonElement,
  state: ServiceUnreadState | undefined,
) {
  const unread = state?.hasUnread === true;
  const kind = state?.activityKind;
  const combined = kind === "direct-mentions";
  const attention = state?.unreadScope === "notification-attention";
  const count = attention
    ? state.attentionCount
    : combined || kind === "mentions"
      ? state?.mentionCount
      : state?.totalUnreadCount;
  const hasCount =
    unread &&
    typeof count === "number" &&
    Number.isSafeInteger(count) &&
    count > 0;
  button.classList.toggle("has-unread", unread);
  button.classList.toggle("has-direct-mentions", unread && combined);
  const baseTitle = button.classList.contains("rail-playing")
    ? button.dataset.baseTitle + " · " + t("media.playing")
    : button.dataset.baseTitle!;
  const activity = attention
    ? t("rail.activity.attention")
    : combined
      ? t("services.discordDirectMentions")
      : t(kind ? `rail.activity.${kind}` : "rail.unread");
  const countLabel = hasCount
    ? combined
      ? ` (${t("rail.activity.mentions")}: ${count})`
      : `: ${count}`
    : "";
  const summary = unread ? `${baseTitle}, ${activity}${countLabel}` : baseTitle;
  const label = `${summary}\n${t("rail.reorderHint")}`;
  if (button.title !== label) button.title = label;
  if (button.getAttribute("aria-label") !== label)
    button.setAttribute("aria-label", label);

  let marker = button.querySelector<HTMLSpanElement>(".rail-unread-marker");
  if (!unread) {
    marker?.remove();
    return;
  }
  if (!marker) {
    marker = document.createElement("span");
    marker.className = "rail-unread-marker";
    marker.setAttribute("aria-hidden", "true");
    button.append(marker);
  }
  if (kind) marker.dataset.activity = kind;
  else delete marker.dataset.activity;
  marker.classList.toggle("rail-unread-count", hasCount);
  const displayed = hasCount ? String(count > 99 ? "99+" : count) : "";
  if (marker.textContent !== displayed) marker.textContent = displayed;
}

export async function renderServices() {
  document.body.classList.add("services-page");
  const app = document.getElementById("app")!;
  app.replaceChildren();
  const viewport = document.createElement("div");
  viewport.className = "service-viewport";
  viewport.setAttribute("aria-hidden", "true");
  app.append(viewport);
  observeNetworkRecovery();
  await bindShellTheme();
  let unread: UnreadSnapshot = {
    revision: -1,
    services: {},
    aggregate: { hasUnread: false },
  };
  let settings = await getSettings();
  const setSidebarWidth = (width: number, expanded: boolean) =>
    app.style.setProperty(
      "--sidebar-width",
      expanded ? `min(${width}px, 65vw)` : "56px",
    );
  const initialSidebar = settings.sidebar ?? defaultSidebar;
  setSidebarWidth(initialSidebar.width, initialSidebar.expanded);
  observeServiceViewport(app, viewport);
  setLanguage(settings.language ?? "en");
  const version = await invoke<string>("get_current_version").catch(() => "");
  const activeService = () =>
    settings.services.find((s) => s.enabled && s.id === settings.activeService);
  const reload = async (target: ServiceConfig) => {
    const stillActive = () => {
      const current = activeService();
      return current && sameSession(current, target);
    };
    if (!stillActive()) return;
    const { id, provider, url } = target;
    try {
      await invoke("reload_active_service", { id, provider, url });
    } catch {
      if (stillActive()) footer.report(t("errors.reload"));
    }
  };
  const footer = createFooter(version ?? "", activeService, reload);
  footer.setIncludeBetaUpdates(settings.includeBetaUpdates);
  app.append(footer.element);
  let spotify: ReturnType<typeof mountSpotifyPlayer> | undefined;
  const playingServices = new Set<string>();
  let reorder: ReturnType<typeof bindRailReorder> | undefined;
  let reorderSaving = false;
  let deferredRender = false;
  let settingsRevision = 0;
  let settingsObserved = false;
  // Native selection serializes persistence, WebView visibility and focus.
  // Keep the most recent request instead of queueing a worker for every click.
  let switching: { target: ServiceConfig; stale: boolean } | undefined;
  let waiting: ServiceConfig | undefined;
  const available = (snapshot: Settings, target: ServiceConfig) =>
    snapshot.services.some((s) => s.enabled && sameSession(s, target));
  const acceptSettings = (snapshot: Settings) => {
    const selectionChanged = settings.activeService !== snapshot.activeService;
    if (waiting && !available(snapshot, waiting)) waiting = undefined;
    if (
      switching &&
      (!available(snapshot, switching.target) ||
        (selectionChanged && settings.activeService === switching.target.id))
    ) {
      // Discard repeats made before the native selection moved on. A new
      // click after that change must survive the old command's late reply.
      if (waiting && sameSession(waiting, switching.target))
        waiting = undefined;
      switching.stale = true;
    }
    if (
      footer.activationFailure &&
      (selectionChanged || !available(snapshot, footer.activationFailure))
    )
      footer.setActivationFailure();
    settings = snapshot;
  };
  const showPending = () => {
    const target =
      waiting ?? (switching?.stale ? undefined : switching?.target);
    const id = target && available(settings, target) ? target.id : undefined;
    for (const button of app.querySelectorAll<HTMLButtonElement>(
      ".rail-services button[data-service]",
    )) {
      if (button.dataset.service === id)
        button.setAttribute("aria-busy", "true");
      else button.removeAttribute("aria-busy");
    }
  };
  const activate = async (target: ServiceConfig) => {
    if (!available(settings, target)) return;
    if (switching) {
      waiting = target;
      showPending();
      return;
    }
    switching = { target, stale: false };
    showPending();
    try {
      // Use the profile the user pressed, even if Settings reused its ID.
      const { id, provider, url } = target;
      await invoke("activate_service", { id, provider, url });
      if (switching.stale) return;
      footer.setActivationFailure();
      if (waiting && sameSession(waiting, target)) waiting = undefined;
    } catch {
      if (!switching.stale && !waiting && available(settings, target))
        footer.setActivationFailure(target);
    } finally {
      switching = undefined;
      const next = waiting;
      waiting = undefined;
      if (next && available(settings, next)) void activate(next);
      else showPending();
    }
  };
  window.addEventListener("pagehide", () => {
    waiting = undefined;
  });
  const recent: string[] = [];
  const remember = (id: string | null) => {
    if (!id || recent[0] === id) return;
    const index = recent.indexOf(id);
    if (index >= 0) recent.splice(index, 1);
    recent.unshift(id);
    recent.length = Math.min(12, recent.length);
  };
  remember(settings.activeService);
  const connections = new Map<string, Connection>();
  const updateMediaLandings = () => {
    const active = settings.services.find(
      (s) => s.id === settings.activeService,
    );
    const state = active && connections.get(active.id);
    spotify?.update(
      settings.services,
      settings.activeService,
      !state || state === "error",
    );
    renderTikTokLanding(
      app,
      state && state !== "error" ? undefined : active,
      activate,
    );
  };
  const sidebar = () => settings.sidebar ?? defaultSidebar;
  let pane: ReturnType<typeof quickSwitch> | undefined;
  let paneKey = "";
  let savingSidebar = false;
  const saveSidebar = async (value: Sidebar, expected = sidebar()) => {
    if (savingSidebar) return false;
    if (
      !isSidebar(value, new Set(settings.services.map((service) => service.id)))
    ) {
      footer.report(t("errors.save"));
      return false;
    }
    savingSidebar = true;
    const revision = settingsRevision;
    try {
      const saved = await invoke<Settings>("save_sidebar", {
        sidebar: value,
        expected,
      });
      if (revision === settingsRevision) {
        acceptSettings(saved);
        settingsObserved = true;
        render();
      }
      return true;
    } catch {
      footer.report(t("errors.save"));
      return false;
    } finally {
      savingSidebar = false;
    }
  };
  const closePane = () => {
    const key = "sidebar:" + paneKey;
    pane?.element.remove();
    pane = undefined;
    render();
    app.querySelector<HTMLButtonElement>(`[data-rail-key="${key}"]`)?.focus();
  };
  const openPane = (key: "quick" | "organize") => {
    if (pane && paneKey === key) {
      pane.focus();
      return;
    }
    reorder?.cancel();
    pane?.element.remove();
    paneKey = key;
    const snapshot = () => ({ settings, unread, recent });
    pane =
      key === "quick"
        ? quickSwitch(
            snapshot,
            saveSidebar,
            closePane,
            footer.report,
            activate,
            reload,
          )
        : organizer(snapshot, saveSidebar, closePane, (width) =>
            setSidebarWidth(width, true),
          );
    render();
    app.append(pane.element);
    pane.focus();
  };
  const persistOrder = async (ids: string[]) => {
    if (reorderSaving) return;
    reorderSaving = true;
    const revision = settingsRevision;
    try {
      const saved = await invoke<Settings>("reorder_services", { ids });
      // Swiph3l: Settings broadcasts can contain newer mute/active/preferences changes.
      if (settingsRevision === revision) {
        acceptSettings(saved);
        settingsObserved = true;
        footer.setIncludeBetaUpdates(settings.includeBetaUpdates);
      }
    } catch {
      footer.report(t("rail.reorderError"));
    } finally {
      reorderSaving = false;
      render();
    }
  };
  let contextRequest = 0;
  let muteExpiry: number | undefined;
  window.addEventListener("pagehide", () => window.clearTimeout(muteExpiry));
  const openContextMenu = async (
    button: HTMLButtonElement,
    id: string,
    x: number,
    y: number,
  ) => {
    const request = ++contextRequest;
    button.focus({ preventScroll: true });
    try {
      await invoke("show_service_context_menu", { id, x, y });
    } catch {
      footer.report(t("rail.menuError"));
    } finally {
      // Swiph3l: A native popup can outlive a rail refresh; only restore its trigger
      // if no newer popup or other window has taken the user's focus.
      if (request === contextRequest && document.hasFocus()) {
        const trigger = [
          ...app.querySelectorAll<HTMLButtonElement>("button"),
        ].find((item) => item.dataset.railKey === id);
        trigger?.focus({ preventScroll: true });
      }
    }
  };
  const updateWorkspaceBadges = (select: HTMLSelectElement) => {
    const counts = workspaceUnread(settings.services, sidebar(), unread);
    for (const option of select.querySelectorAll("option")) {
      const name = option.value || t("sidebar.all");
      const count = counts.get(option.value);
      const description = count
        ? t("sidebar.workspaceUnread", { name, count })
        : name;
      const label = count ? `${name} · ${count}` : name;
      if (option.textContent !== label) option.textContent = label;
      if (option.getAttribute("aria-label") !== description) {
        option.setAttribute("aria-label", description);
      }
      if (option.selected && select.title !== description)
        select.title = description;
    }
  };
  let renderedContent: string | undefined;
  // Keep the action bar mounted through workspace changes. Replacing it
  // mid-press silently drops clicks on Settings and Quick Switch.
  const rail = document.createElement("nav");
  const actions = document.createElement("div");
  actions.className = "rail-actions";
  rail.append(actions);
  app.prepend(rail);
  const openSettings = (section: string) =>
    void invoke("open_settings", { section }).catch(() =>
      footer.report(t("rail.settingsError")),
    );
  const actionButtons = (
    [
      ["quick", "sidebar.quick", () => openPane("quick")],
      ["center", "center.title", () => openSettings("notification-center")],
      ["organize", "sidebar.organize", () => openPane("organize")],
      ["add", "rail.add", () => openSettings("services-add")],
      ["settings", "rail.settings", () => openSettings("general")],
    ] as const
  ).map(([key, title, action]) => {
    const button = textButton("", action);
    button.dataset.railKey =
      key === "add" || key === "settings" ? key : "sidebar:" + key;
    const caption = document.createTextNode("");
    button.append(railIcon(key), caption);
    return { key, title, button, caption };
  });
  const render = () => {
    if (reorder?.interacting()) {
      deferredRender = true;
      return;
    }
    deferredRender = false;
    renderedContent = railContent(settings);
    window.clearTimeout(muteExpiry);
    const now = Date.now();
    const expiries = Object.values(settings.notificationPolicy?.services ?? {})
      .map((item) => item.muteUntil ?? 0)
      .filter((time) => time > now);
    if (expiries.length)
      muteExpiry = window.setTimeout(
        render,
        Math.min(2_147_483_647, Math.min(...expiries) - now),
      );
    const scrollTop =
      app.querySelector<HTMLElement>(".rail-services")?.scrollTop ?? 0;
    reorder?.dispose();
    const focused = document.activeElement as HTMLElement | null;
    // Swiph3l: An inactive shell retains activeElement while a provider WebView
    // owns input; unread refreshes must not steal focus back from that provider.
    const focusKey =
      app.contains(focused) && document.hasFocus()
        ? focused?.dataset.railKey
        : undefined;
    for (const child of [...rail.children]) {
      if (child !== actions) child.remove();
    }
    const prefs = sidebar();
    const expanded = prefs.expanded || !!pane;
    setSidebarWidth(prefs.width, expanded);
    rail.className = "service-rail";
    rail.classList.toggle("expanded", expanded);
    rail.hidden = !!pane;
    rail.setAttribute("aria-label", t("rail.services"));
    const brand = document.createElement("button");
    brand.type = "button";
    brand.className = "rail-brand";
    brand.dataset.railKey = "expand";
    brand.title = t(expanded ? "sidebar.compact" : "sidebar.expand");
    brand.setAttribute("aria-label", brand.title);
    brand.setAttribute("aria-expanded", String(expanded));
    brand.addEventListener(
      "click",
      () => void saveSidebar({ ...prefs, expanded: !expanded }),
    );
    const mark = document.createElement("img");
    mark.src = "/chatplus.png";
    mark.alt = "";
    mark.width = 28;
    mark.height = 28;
    brand.append(mark);
    if (expanded) brand.append(document.createTextNode("Chat+"));
    rail.insertBefore(brand, actions);
    if (expanded) {
      const controls = document.createElement("div");
      controls.className = "sidebar-controls";
      const work = document.createElement("select");
      work.setAttribute("aria-label", t("sidebar.workspace"));
      for (const name of ["", ...workspaces(settings.services, prefs)]) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name || t("sidebar.all");
        opt.selected = prefs.workspace === name;
        work.append(opt);
      }
      updateWorkspaceBadges(work);
      work.dataset.railKey = "workspace";
      work.addEventListener(
        "change",
        () => void saveSidebar({ ...prefs, workspace: work.value }),
      );
      const filter = textButton(
        t("sidebar.unreadOnly"),
        () => void saveSidebar({ ...prefs, unreadOnly: !prefs.unreadOnly }),
      );
      filter.dataset.railKey = "filter";
      filter.setAttribute("aria-pressed", String(prefs.unreadOnly));
      controls.append(work, filter);
      rail.insertBefore(controls, actions);
    }
    const services = document.createElement("div");
    services.className = "rail-services";
    const buckets = serviceBuckets(settings.services, prefs, unread);
    const appendServices = (items: Settings["services"], bucket: string) => {
      for (const service of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.railKey = service.id;
        button.dataset.service = service.id;
        if (service.provider === "spotify" && playingServices.has(service.id))
          button.classList.add("rail-playing");
        button.dataset.bucket = bucket;
        applyNotificationColor(button, service);
        button.setAttribute("aria-haspopup", "menu");
        const provider = providers[service.provider];
        const entry = entryFor(prefs, service.id);
        if (entry.icon) {
          const icon = document.createElement("span");
          icon.className = "rail-custom-icon";
          icon.textContent = entry.icon;
          icon.setAttribute("aria-hidden", "true");
          button.append(icon);
        } else button.append(providerIcon(service.provider));
        button.title = `${service.name} · ${provider.name}${provider.experimental ? ` (${t("rail.experimental")})` : ""}`;
        const muted =
          provider.notifications &&
          (service.notifications === false ||
            (settings.notificationPolicy?.services[service.id]?.muteUntil ??
              0) > now);
        button.classList.toggle("notifications-muted", muted);
        if (provider.notifications)
          button.title += ` · ${t(muted ? "services.notificationsOff" : "services.notificationsOn")}`;
        const connection = t(
          connectionLabels[connections.get(service.id) ?? "unknown"],
        );
        if (entry.pinned) button.title += ` · ${t("sidebar.pinned")}`;
        button.dataset.serviceTitle = button.title;
        button.dataset.baseTitle = button.title + " · " + connection;
        if (expanded) {
          const label = document.createElement("span");
          label.className = "rail-service-label";
          label.textContent = service.name;
          const status = document.createElement("small");
          status.className = "rail-service-status";
          status.textContent = connection;
          label.append(status);
          button.append(label);
        }
        button.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
        showServiceUnread(button, unread.services[service.id]);
        button.setAttribute(
          "aria-pressed",
          String(service.id === settings.activeService),
        );
        button.addEventListener("click", (event) => {
          if (railReorder.consumeClick(service.id, event)) return;
          if (button.isConnected) void activate(service);
        });
        button.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          const rect = button.getBoundingClientRect();
          const keyboard = event.clientX === 0 && event.clientY === 0;
          void openContextMenu(
            button,
            service.id,
            keyboard ? rect.right : event.clientX,
            keyboard ? rect.top : event.clientY,
          );
        });
        button.addEventListener("keydown", (event) => {
          if (
            event.altKey &&
            (event.key === "ArrowUp" || event.key === "ArrowDown")
          ) {
            event.preventDefault();
            if (reorderSaving || railReorder.interacting()) return;
            const ids = items.map((item) => item.id);
            const index = ids.indexOf(service.id);
            const target = index + (event.key === "ArrowUp" ? -1 : 1);
            if (index < 0 || target < 0 || target >= ids.length) return;
            [ids[index], ids[target]] = [ids[target], ids[index]];
            void persistOrder(mergeOrder(settings.services, ids));
            return;
          }
          if (
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey &&
            ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
          ) {
            event.preventDefault();
            const peers = [
              ...services.querySelectorAll<HTMLButtonElement>("button"),
            ];
            const i = peers.indexOf(button);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? peers.length - 1
                  : (i + (event.key === "ArrowDown" ? 1 : -1) + peers.length) %
                    peers.length;
            peers[next]?.focus();
            return;
          }
          if (
            event.key !== "ContextMenu" &&
            !(event.shiftKey && event.key === "F10")
          )
            return;
          event.preventDefault();
          const rect = button.getBoundingClientRect();
          void openContextMenu(button, service.id, rect.right, rect.top);
        });
        services.append(button);
      }
    };
    appendServices(buckets.pinned, "pin");
    appendServices(buckets.ungrouped, "default");
    for (const [group, items] of buckets.groups) {
      const collapsed = prefs.collapsed.includes(group);
      const heading = textButton(
        group,
        () =>
          void saveSidebar({
            ...prefs,
            collapsed: collapsed
              ? prefs.collapsed.filter((g) => g !== group)
              : [...prefs.collapsed, group],
          }),
      );
      heading.dataset.railKey = "group:" + group;
      heading.title = group;
      heading.setAttribute("aria-label", group);
      heading.setAttribute("aria-expanded", String(!collapsed));
      heading.className = "rail-group";
      services.append(heading);
      if (!collapsed) appendServices(items, "group:" + group);
    }
    if (
      prefs.unreadOnly &&
      !buckets.pinned.length &&
      !buckets.ungrouped.length &&
      !buckets.groups.size &&
      expanded
    ) {
      const empty = document.createElement("p");
      empty.textContent = t("sidebar.noUnread");
      services.append(empty);
    }
    const railReorder = bindRailReorder(services, {
      busy: () => reorderSaving,
      commit: (ids) => void persistOrder(mergeOrder(settings.services, ids)),
      end: () => {
        // Swiph3l: Keep the original click target alive until its pointerup/click sequence ends.
        if (deferredRender) window.setTimeout(render, 0);
      },
    });
    reorder = railReorder;
    rail.insertBefore(services, actions);
    if (switching) showPending();
    for (const [
      index,
      { key, title, button, caption },
    ] of actionButtons.entries()) {
      if (key === "organize" && !expanded) {
        button.remove();
        continue;
      }
      if (!button.isConnected)
        actions.insertBefore(button, actions.children[index] ?? null);
      const label = t(title);
      button.title = label;
      button.setAttribute("aria-label", label);
      caption.data = expanded ? label : "";
    }
    if (
      !spotify &&
      settings.services.some((s) => s.enabled && s.provider === "spotify")
    ) {
      spotify = mountSpotifyPlayer(
        app,
        footer.element,
        footer.report,
        (id, playing) => {
          if (playingServices.has(id) === playing) return;
          if (playing) playingServices.add(id);
          else playingServices.delete(id);
          for (const button of app.querySelectorAll<HTMLButtonElement>(
            ".rail-services button[data-service]",
          )) {
            if (button.dataset.service !== id) continue;
            button.classList.toggle("rail-playing", playing);
            showServiceUnread(button, unread.services[id]);
          }
        },
        activate,
      );
    }
    updateMediaLandings();
    app.querySelector(".workspace-empty:not(.tiktok-landing)")?.remove();
    if (!settings.services.length) {
      const empty = document.createElement("section");
      empty.className = "workspace-empty";
      empty.setAttribute("aria-labelledby", "workspace-empty-heading");
      const heading = document.createElement("h1");
      heading.id = "workspace-empty-heading";
      heading.textContent = t("onboarding.empty");
      const add = document.createElement("button");
      add.type = "button";
      add.textContent = t("onboarding.addService");
      add.addEventListener("click", () => {
        void invoke("open_settings", { section: "services-add" }).catch(() => {
          footer.report(t("rail.settingsError"));
        });
      });
      empty.append(heading, add);
      app.append(empty);
    }
    services.scrollTop = scrollTop;
    if (focusKey) {
      const target = [
        ...app.querySelectorAll<HTMLElement>("[data-rail-key]"),
      ].find((button) => button.dataset.railKey === focusKey);
      (target ?? actions.querySelector("button"))?.focus({
        preventScroll: true,
      });
    }
  };
  const refreshUnread = (previous: UnreadSnapshot) => {
    pane?.refresh();
    const workspace = app.querySelector<HTMLSelectElement>(
      '[data-rail-key="workspace"]',
    );
    if (workspace) updateWorkspaceBadges(workspace);
    const prefs = sidebar();
    if (
      prefs.unreadOnly &&
      settings.services.some(
        (s) =>
          s.enabled &&
          (!prefs.workspace ||
            prefs.workspace === entryFor(prefs, s.id).workspace) &&
          !!previous.services[s.id]?.hasUnread !==
            !!unread.services[s.id]?.hasUnread,
      )
    ) {
      render();
      return;
    }
    // Swiph3l: An arrival should not replace the hovered or keyboard-focused button.
    for (const button of app.querySelectorAll<HTMLButtonElement>(
      ".rail-services button[data-service]",
    )) {
      showServiceUnread(button, unread.services[button.dataset.railKey!]);
    }
  };
  await listen("quick-switch", () => openPane("quick"));
  const setConnection = (id: string, value: Connection) => {
    if (
      !Object.hasOwn(connectionLabels, value) ||
      !settings.services.some((s) => s.id === id && s.enabled)
    )
      return;
    connections.set(id, value);
    if (settings.activeService === id) updateMediaLandings();
    const button = [
      ...app.querySelectorAll<HTMLButtonElement>(
        ".rail-services button[data-service]",
      ),
    ].find((b) => b.dataset.service === id);
    if (!button) return;
    const status = t(connectionLabels[value]);
    button.dataset.baseTitle = button.dataset.serviceTitle + " · " + status;
    const badge = button.querySelector(".rail-service-status");
    if (badge) badge.textContent = status;
    showServiceUnread(button, unread.services[id]);
  };
  await listen<{ id: string; connection: Connection }>(
    "service-connection-changed",
    ({ payload }) => setConnection(payload.id, payload.connection),
  );
  await listen<Settings>("services-changed", ({ payload }) => {
    settingsObserved = true;
    settingsRevision++;
    const previousServices = settings.services.filter((s) => s.enabled);
    const nextServices = payload.services.filter((s) => s.enabled);
    if (
      previousServices.length !== nextServices.length ||
      previousServices.some((s, index) => !sameSession(s, nextServices[index]))
    )
      reorder?.cancel();
    for (const id of connections.keys()) {
      const previous = settings.services.find((s) => s.id === id);
      const next = payload.services.find((s) => s.id === id);
      if (
        !next?.enabled ||
        next.url !== previous?.url ||
        next.provider !== previous?.provider
      ) {
        connections.delete(id);
      }
    }
    acceptSettings(payload);
    remember(settings.activeService);
    setLanguage(settings.language ?? "en");
    pane?.refresh();
    footer.setIncludeBetaUpdates(settings.includeBetaUpdates);
    footer.refresh();
    // Replacing a button between pointerdown and pointerup loses the click.
    // A selection alone changes no labels, colors, buckets or button positions.
    if (railContent(payload) === renderedContent) {
      if (switching?.stale) showPending();
      for (const button of app.querySelectorAll<HTMLButtonElement>(
        ".rail-services button[data-service]",
      )) {
        const selected = String(
          button.dataset.service === settings.activeService,
        );
        if (button.getAttribute("aria-pressed") !== selected)
          button.setAttribute("aria-pressed", selected);
      }
      updateMediaLandings();
      return;
    }
    render();
  });
  let unreadObserved = false;
  await listen<typeof unread>("service-unread", ({ payload }) => {
    unreadObserved = true;
    const previous = unread;
    const nextUnread = acceptUnreadSnapshot(unread, payload);
    if (nextUnread === unread) return;
    unread = nextUnread;
    refreshUnread(previous);
  });
  let updateObserved = false;
  let connectionObserved = false;
  await listen<UpdateSnapshot>("update-state", ({ payload }) => {
    updateObserved = true;
    footer.setUpdate(payload);
  });
  await listen<string>("connection-changed", ({ payload }) => {
    connectionObserved = true;
    footer.setConnection(payload);
  });
  await listen("notification-issue", () => {
    footer.report(t("footer.status.notification"));
  });
  await listen<string>("tiktok-sign-in", ({ payload }) => {
    if (
      payload === settings.activeService &&
      settings.services.some(
        (s) =>
          s.id === payload &&
          s.provider === "tiktok" &&
          s.enabled &&
          s.tiktokExperimental,
      )
    )
      footer.report(t("services.tiktokSignIn"));
  });
  await listen<AttachmentDownload>("attachment-download", ({ payload }) => {
    // Swiph3l: A background download may finish after removal or a service switch;
    // validate its stable ID before showing the path as plain footer text.
    if (
      !payload ||
      !settings.services.some(
        (service) => service.id === payload.serviceId && service.enabled,
      )
    )
      return;
    const message = attachmentDownloadStatus(payload);
    if (message !== null) footer.report(message);
  });
  render();
  // Swiph3l: Subscribe before reading snapshots so startup checks and transport
  // events cannot disappear between mounting the footer and its first refresh.
  // A later event also takes precedence over an older in-flight snapshot reply.
  const [
    update,
    connection,
    initialUnread,
    initialSettings,
    serviceConnections,
  ] = await Promise.allSettled([
    updates.getState(),
    invoke<string>("get_connection_state"),
    invoke<typeof unread>("get_unread_state"),
    getSettings(),
    invoke<Record<string, Connection>>("get_service_connections"),
  ]);
  if (!updateObserved && update.status === "fulfilled" && update.value)
    footer.setUpdate(update.value);
  if (
    !connectionObserved &&
    connection.status === "fulfilled" &&
    connection.value
  )
    footer.setConnection(connection.value);
  if (!settingsObserved && initialSettings.status === "fulfilled") {
    acceptSettings(initialSettings.value);
    setLanguage(settings.language ?? "en");
    footer.setIncludeBetaUpdates(settings.includeBetaUpdates);
    footer.refresh();
    render();
  }
  if (
    !unreadObserved &&
    initialUnread.status === "fulfilled" &&
    initialUnread.value
  ) {
    const previous = unread;
    unread = acceptUnreadSnapshot(unread, initialUnread.value);
    refreshUnread(previous);
  }
  if (serviceConnections.status === "fulfilled" && serviceConnections.value) {
    for (const [id, value] of Object.entries(serviceConnections.value))
      if (!connections.has(id)) setConnection(id, value);
  }
}
