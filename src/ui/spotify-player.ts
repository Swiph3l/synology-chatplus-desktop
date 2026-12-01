import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ServiceConfig } from "../app/providers";
import { currentLanguage, t } from "../i18n";
import { providerIcon } from "./rail-icons";

const actions = ["previous", "play", "pause", "next"] as const;
type Action = (typeof actions)[number];
export interface SpotifyPlayback {
  serviceId: string;
  source: string;
  sessionId: string | null;
  state: "playing" | "paused" | "buffering" | "stopped" | "unknown";
  title: string | null;
  artists: string[];
  durationMs: number | null;
  positionMs: number | null;
  actions: Action[];
  available: boolean;
}

function button(run: () => void) {
  const element = document.createElement("button");
  element.type = "button";
  element.addEventListener("click", run);
  return element;
}

function brand() {
  const image = document.createElement("img");
  image.src = "/providers/spotify-logo.svg";
  image.alt = "Spotify";
  image.width = 82;
  return image;
}

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

export function mountSpotifyPlayer(
  app: HTMLElement,
  footer: HTMLElement,
  report: (text: string) => void,
) {
  let sources: ServiceConfig[] = [];
  let selected: ServiceConfig | undefined;
  let landingId: string | undefined;
  const appAvailability = new Map<string, boolean>();
  let observed = "";
  let expanded = false;
  let signature = "";
  let generation = 0;
  let busy = false;
  let dirty = false;
  let unlisten: (() => void) | undefined;
  let playback: SpotifyPlayback | undefined;
  let active: string | null = null;
  let disposed = false;

  const open = (
    id: string | undefined,
    command:
      "activate_service" | "open_spotify_app" | "open_spotify_web_player",
  ) => {
    if (id)
      void invoke(command, { id }).catch(() => report(t("rail.openError")));
  };
  const landing = document.createElement("section");
  landing.className = "spotify-landing";
  const name = document.createElement("h1");
  const help = document.createElement("p");
  const openEmbedded = button(() => open(landingId, "activate_service"));
  const openWeb = button(() => open(landingId, "open_spotify_web_player"));
  const openApp = button(() => open(landingId, "open_spotify_app"));
  landing.append(brand(), name, help, openEmbedded, openWeb, openApp);

  const compact = button(() => {
    expanded = !expanded;
    select(selected);
  });
  compact.className = "spotify-compact";
  compact.setAttribute("aria-controls", "spotify-panel");
  compact.append(providerIcon("spotify"));
  const panel = document.createElement("section");
  panel.className = "spotify-panel";
  panel.id = "spotify-panel";
  const selector = document.createElement("select");
  selector.addEventListener("change", () =>
    select(sources.find((s) => s.id === selector.value)),
  );
  const openPlayer = () => open(selected?.id, "activate_service");
  const info = button(openPlayer);
  info.className = "spotify-info";
  const title = document.createElement("strong");
  const artist = document.createElement("span");
  info.append(title, artist);
  const state = document.createElement("span");
  const timeline = document.createElement("span");
  const transport = document.createElement("div");
  transport.className = "spotify-transport";
  const controls = actions.map((action) => {
    const control = button(async () => {
      const session = playback;
      if (
        !session?.sessionId ||
        !session.actions.includes(action) ||
        session.serviceId !== selected?.id
      )
        return;
      control.disabled = true;
      try {
        await invoke("control_spotify_playback", {
          serviceId: session.serviceId,
          sessionId: session.sessionId,
          action,
        });
      } catch {
        if (selected?.id === session.serviceId) report(t("common.unavailable"));
      } finally {
        control.disabled = false;
        void refresh();
      }
    });
    transport.append(control);
    return control;
  });
  const panelOpen = button(openPlayer);
  const browserFallback = button(() =>
    open(selected?.id, "open_spotify_web_player"),
  );
  const appFallback = button(() => open(selected?.id, "open_spotify_app"));
  panel.append(
    brand(),
    selector,
    info,
    state,
    timeline,
    transport,
    panelOpen,
    browserFallback,
    appFallback,
  );

  function draw() {
    compact.title = t("media.mini");
    compact.setAttribute("aria-label", compact.title);
    compact.setAttribute("aria-expanded", String(expanded));
    const visible = expanded && !!selected;
    if (visible && !panel.isConnected) app.append(panel);
    if (!visible) panel.remove();
    app.classList.toggle("media-expanded", visible);
    panel.setAttribute("aria-label", compact.title);
    selector.setAttribute("aria-label", t("media.source"));
    selector.hidden = sources.length < 2;
    for (const option of selector.querySelectorAll("option")) {
      option.selected = option.value === selected?.id;
    }
    const session = playback?.available ? playback : undefined;
    info.hidden = !session?.title && !session?.artists.length;
    title.textContent = session?.title || selected?.name || "";
    artist.textContent = session?.artists.join(", ") ?? "";
    state.textContent =
      session && session.state !== "unknown" ? t(`media.${session.state}`) : "";
    timeline.textContent =
      session?.positionMs != null && session.durationMs != null
        ? clock(session.positionMs) + " / " + clock(session.durationMs)
        : "";
    for (const [i, control] of controls.entries()) {
      control.textContent = t(`media.${actions[i]}`);
      control.hidden = !session?.actions.includes(actions[i]);
    }
    openEmbedded.textContent = panelOpen.textContent = t("media.openWebPlayer");
    openWeb.textContent = browserFallback.textContent = t("media.openBrowser");
    appFallback.textContent = t("media.openApp");
    appFallback.hidden = !appAvailability.get(selected?.id ?? "");
    info.title = panelOpen.textContent;
    openApp.textContent = t("media.openApp");
    openApp.hidden = !appAvailability.get(landingId ?? "");
    help.textContent = t("media.embedded");
  }

  async function refresh() {
    if (!observed || disposed) return;
    if (busy) {
      dirty = true;
      return;
    }
    busy = true;
    const request = generation;
    const serviceId = observed;
    try {
      const result = await invoke<SpotifyPlayback>("get_spotify_playback", {
        serviceId,
      });
      if (request === generation)
        playback = result?.serviceId === serviceId ? result : undefined;
    } catch {
      if (request === generation) playback = undefined;
    } finally {
      busy = false;
      if (request === generation) draw();
      if (dirty) {
        dirty = false;
        void refresh();
      }
    }
  }

  function select(source: ServiceConfig | undefined) {
    selected = source;
    if (expanded) checkApp(source?.id);
    const target =
      expanded && source?.controlSpotifyApp === true ? source.id : "";
    if (target !== observed) {
      observed = target;
      playback = undefined;
      const request = ++generation;
      unlisten?.();
      unlisten = undefined;
      if (target) {
        void listen<string>("spotify-playback-changed", ({ payload }) => {
          if (request === generation && payload === target) void refresh();
        })
          .then((stop) => {
            if (request !== generation) return stop();
            unlisten = stop;
            void refresh();
          })
          .catch(() => {
            if (request === generation) void refresh();
          });
      }
    }
    if (!source) expanded = false;
    draw();
  }

  function checkApp(id: string | undefined) {
    if (!id || appAvailability.has(id)) return;
    appAvailability.set(id, false);
    void invoke<boolean>("spotify_app_available", { id })
      .then((value) => {
        if (appAvailability.has(id) && !disposed) {
          appAvailability.set(id, value === true);
          draw();
        }
      })
      .catch(() => {});
  }

  function update(
    services: ServiceConfig[],
    activeId: string | null,
    showLanding: boolean,
  ) {
    const configured = services.filter(
      (s) => s.provider === "spotify" && s.enabled,
    );
    const key = JSON.stringify([
      currentLanguage(),
      activeId,
      showLanding,
      configured.map((s) => [
        s.id,
        s.name,
        s.showMiniPlayer,
        s.controlSpotifyApp,
      ]),
    ]);
    if (key === signature) return;
    signature = key;
    const primary = configured.find((s) => s.id === activeId);
    for (const id of appAvailability.keys()) {
      if (!configured.some((s) => s.id === id)) appAvailability.delete(id);
    }
    landingId = showLanding ? primary?.id : undefined;
    checkApp(landingId);
    if (primary && showLanding) {
      name.textContent = primary.name;
      name.hidden = primary.name.trim().toLowerCase() === "spotify";
      landing.setAttribute("aria-label", primary.name);
      if (!landing.isConnected) app.append(landing);
    } else landing.remove();
    sources = configured.filter((s) => s.showMiniPlayer !== false);
    selector.replaceChildren(
      ...sources.map((source) => {
        const option = document.createElement("option");
        option.value = source.id;
        option.textContent = source.name;
        return option;
      }),
    );
    if (sources.length) {
      if (!compact.isConnected)
        (footer.querySelector(".footer-actions") ?? footer).prepend(compact);
    } else compact.remove();
    const newlySelected =
      active !== activeId && sources.find((s) => s.id === activeId);
    active = activeId;
    select(
      newlySelected ||
        sources.find((s) => s.id === selected?.id) ||
        sources.find((s) => s.controlSpotifyApp) ||
        sources[0],
    );
  }
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    disposed = true;
    generation++;
    observed = "";
    unlisten?.();
  });
  return { update };
}
