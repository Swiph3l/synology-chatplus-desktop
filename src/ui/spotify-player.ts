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
  volumePercent?: number | null;
  actions: Action[];
  available: boolean;
  protection?:
    | "idle"
    | "pending"
    | "emeMissing"
    | "aacMissing"
    | "accepted"
    | "indeterminate"
    | "noTestedSystem"
    | null;
  issue?: "emeMissing" | "source" | "decode" | "network" | null;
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
  setRailPlaying: (id: string, playing: boolean) => void,
  activate: (service: ServiceConfig) => Promise<void>,
) {
  let configured: ServiceConfig[] = [];
  let sources: ServiceConfig[] = [];
  let selected: ServiceConfig | undefined;
  let landingService: ServiceConfig | undefined;
  const appAvailability = new Map<string, boolean>();
  let observed = "";
  let observingDesktop = false;
  let observingDetails = false;
  let expanded = false;
  let signature = "";
  let generation = 0;
  let busy = false;
  let dirty = false;
  let listening = false;
  const railReads = new Map<string, { desktop: boolean; revision: number }>();
  let playback: SpotifyPlayback | undefined;
  let actionPending = false;
  let active: string | null = null;
  let signInService: string | undefined;
  let signInNotice: "email" | "google" | "" = "";
  let signInRevision = 0;
  let disposed = false;

  const open = (
    id: string | undefined,
    command: "open_spotify_app" | "open_spotify_web_player",
  ) => {
    if (id)
      void invoke(command, { id }).catch(() => report(t("rail.openError")));
  };
  // These buttons are reused when the displayed account changes. A press
  // must not follow a new account between pointerdown and click.
  const playerButton = (source: () => ServiceConfig | undefined) => {
    let pressed: ServiceConfig | undefined;
    const element = document.createElement("button");
    element.type = "button";
    element.addEventListener("pointerdown", () => {
      pressed = source();
    });
    element.addEventListener("click", (event) => {
      const current = source();
      const target = event.detail && pressed ? pressed : current;
      pressed = undefined;
      if (target && target.id === current?.id && element.isConnected)
        void activate(target);
    });
    return element;
  };
  const landing = document.createElement("section");
  landing.className = "spotify-landing";
  const name = document.createElement("h1");
  const help = document.createElement("p");
  const openEmbedded = playerButton(() => landingService);
  const openWeb = button(() =>
    open(landingService?.id, "open_spotify_web_player"),
  );
  const openApp = button(() => open(landingService?.id, "open_spotify_app"));
  landing.append(brand(), name, help, openEmbedded, openWeb, openApp);

  const compact = button(() => {
    expanded = !expanded;
    select(selected);
  });
  compact.className = "spotify-compact";
  compact.setAttribute("aria-controls", "spotify-panel");
  compact.append(providerIcon("spotify"));
  const playing = document.createElement("span");
  playing.setAttribute("aria-hidden", "true");
  playing.textContent = "♪";
  compact.append(playing);
  const quick = button(() => {
    const action = quickAction();
    if (action) void controlPlayback(action);
  });
  quick.className = "spotify-quick-control";
  const panel = document.createElement("section");
  panel.className = "spotify-panel";
  panel.id = "spotify-panel";
  const signInHelp = document.createElement("p");
  signInHelp.className = "spotify-sign-in-help";
  signInHelp.setAttribute("role", "status");
  const selector = document.createElement("select");
  selector.addEventListener("change", () =>
    select(sources.find((s) => s.id === selector.value)),
  );
  const info = playerButton(() => selected);
  info.className = "spotify-info";
  const title = document.createElement("strong");
  const artist = document.createElement("span");
  info.append(title, artist);
  const state = document.createElement("span");
  const timeline = document.createElement("span");
  const issue = document.createElement("small");
  const checkMedia = button(() => void refresh(true));
  const transport = document.createElement("div");
  transport.className = "spotify-transport";
  const controls = actions.map((action) => {
    const control = button(() => void controlPlayback(action));
    transport.append(control);
    return control;
  });
  const volumeControl = document.createElement("label");
  const volumeLabel = document.createElement("span");
  const volume = document.createElement("input");
  volume.type = "range";
  volume.min = "0";
  volume.max = "100";
  volume.step = "1";
  volume.addEventListener(
    "change",
    () => void controlPlayback({ volumePercent: Number(volume.value) }),
  );
  volumeControl.append(volumeLabel, volume);

  function quickAction(): "play" | "pause" | undefined {
    if (
      expanded ||
      !playback?.available ||
      !playback.sessionId ||
      playback.serviceId !== selected?.id
    )
      return;
    const play = playback.actions.includes("play");
    const pause = playback.actions.includes("pause");
    if (play && pause) {
      if (playback.state === "playing") return "pause";
      if (playback.state === "paused" || playback.state === "stopped")
        return "play";
      return;
    }
    return play ? "play" : pause ? "pause" : undefined;
  }

  async function controlPlayback(action: Action | { volumePercent: number }) {
    const session = playback;
    if (
      actionPending ||
      !session?.available ||
      !session.sessionId ||
      session.serviceId !== selected?.id ||
      (typeof action === "string"
        ? !session.actions.includes(action)
        : session.source !== "web" ||
          session.volumePercent == null ||
          !expanded)
    )
      return;
    const request = generation;
    actionPending = true;
    draw();
    try {
      await invoke("control_spotify_playback", {
        serviceId: session.serviceId,
        sessionId: session.sessionId,
        action,
        ...(!expanded && { detail: "transport" }),
      });
    } catch {
      if (request === generation && playback?.sessionId === session.sessionId) {
        playback = undefined;
        report(t("common.unavailable"));
      }
    } finally {
      actionPending = false;
      draw();
      if (expanded && request === generation) void refresh();
    }
  }
  const panelOpen = playerButton(() => selected);
  const browserFallback = button(() =>
    open(selected?.id, "open_spotify_web_player"),
  );
  const appFallback = button(() => open(selected?.id, "open_spotify_app"));
  const preview = document.createElement("details");
  preview.className = "spotify-preview";
  const summary = document.createElement("summary");
  const form = document.createElement("form");
  const label = document.createElement("label");
  const track = document.createElement("input");
  track.className = "spotify-track-url";
  track.id = "spotify-track-url";
  track.type = "url";
  track.maxLength = 4096;
  track.autocomplete = "off";
  track.placeholder = "https://open.spotify.com/track/…";
  label.htmlFor = track.id;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "spotify-open-preview";
  const full = button(() => void navigateTrack("fullTrack"));
  full.className = "spotify-open-track";
  const close = button(() => {
    expanded = false;
    select(sources.find((s) => s.id === selected?.id) ?? sources[0]);
    compact.focus();
  });
  close.className = "spotify-preview-close";
  const trackStatus = document.createElement("small");
  trackStatus.setAttribute("role", "status");
  let trackEdit = 0;
  track.addEventListener("input", (event) => {
    trackEdit++;
    trackStatus.textContent = "";
    if (!("inputType" in event) || event.inputType !== "insertFromPaste")
      return;
    // Chat clients can wrap one URL in angle brackets to suppress previews.
    // Keep the destination visible and let Rust validate the catalog route.
    const raw = track.value.trim();
    const link = /^<([^<>\s]+)>$/.exec(raw)?.[1] ?? raw;
    if (/^(?:https:\/\/)?open\.spotify\.com(?::443)?\/[^<>\s\\]+$/i.test(link))
      track.value = /^https:/i.test(link) ? link : "https://" + link;
  });
  form.append(label, track, submit, full, close, trackStatus);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void navigateTrack("preview");
  });
  preview.append(summary, form);

  let trackRequest = 0;
  function resetTrack() {
    trackRequest++;
    track.value = "";
    trackStatus.textContent = "";
    full.disabled = submit.disabled = false;
  }
  async function navigateTrack(destination: "preview" | "fullTrack") {
    const id = selected?.id;
    if (!id || submit.disabled || !form.reportValidity()) return;
    const request = ++trackRequest;
    const edit = trackEdit;
    const submitted = track.value;
    // Pasting a different link, then the original one, is still a new edit.
    const unchanged = () =>
      request === trackRequest &&
      edit === trackEdit &&
      track.value === submitted;
    full.disabled = submit.disabled = true;
    trackStatus.textContent = "";
    try {
      await invoke("open_spotify_track", {
        id,
        trackUrl: submitted.trim() || null,
        destination,
      });
      if (unchanged()) track.value = "";
    } catch (error) {
      if (unchanged())
        trackStatus.textContent = t(
          error === "invalidTrack" ? "media.invalidTrack" : "rail.openError",
        );
    } finally {
      if (request === trackRequest) full.disabled = submit.disabled = false;
    }
  }
  panel.append(
    signInHelp,
    brand(),
    selector,
    info,
    state,
    timeline,
    transport,
    volumeControl,
    issue,
    checkMedia,
    panelOpen,
    preview,
    browserFallback,
    appFallback,
  );

  function draw() {
    const isPlaying =
      playback?.available === true &&
      playback.serviceId === selected?.id &&
      playback.state === "playing";
    playing.hidden = !isPlaying;
    compact.title = isPlaying
      ? t("media.mini") + " · " + t("media.playing")
      : t("media.mini");
    compact.setAttribute("aria-label", compact.title);
    compact.setAttribute("aria-expanded", String(expanded));
    const action = quickAction();
    quick.hidden = !action;
    quick.disabled = !action || actionPending;
    if (action) {
      quick.textContent = t(`media.${action}`);
      const source = selected?.name;
      quick.title = [
        quick.textContent,
        t("media.spotify"),
        source !== t("media.spotify") && source,
      ]
        .filter(Boolean)
        .join(" · ");
      quick.setAttribute("aria-label", quick.title);
    }
    const miniVisible = expanded && !!selected;
    const visible = miniVisible || !!signInNotice;
    if (visible && !panel.isConnected) app.append(panel);
    if (!visible) panel.remove();
    app.classList.toggle("media-expanded", visible);
    panel.classList.toggle("spotify-sign-in-only", !miniVisible);
    signInHelp.hidden = !signInNotice;
    signInHelp.textContent = signInNotice
      ? t(`media.signIn.${signInNotice}`)
      : "";
    panel.classList.toggle(
      "spotify-preview-only",
      selected?.showMiniPlayer === false,
    );
    summary.textContent = t("media.trackPreview");
    label.textContent = t("media.trackLink");
    submit.textContent = t("media.openPreview");
    full.textContent = t("media.openFullTrack");
    close.textContent = t("common.close");
    panel.setAttribute("aria-label", compact.title);
    selector.setAttribute("aria-label", t("media.source"));
    selector.hidden = sources.length < 2;
    for (const option of selector.querySelectorAll("option")) {
      option.selected = option.value === selected?.id;
    }
    const session = expanded && playback?.available ? playback : undefined;
    issue.textContent = session?.issue ? t(`media.issue.${session.issue}`) : "";
    checkMedia.hidden = session?.source !== "web";
    checkMedia.textContent = t("media.check");
    const result = session?.protection;
    if (
      result &&
      result !== "idle" &&
      result !== "pending" &&
      result !== session.issue
    )
      issue.textContent = [issue.textContent, t(`media.issue.${result}`)]
        .filter(Boolean)
        .join(" ");
    issue.hidden = !issue.textContent;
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
      control.disabled = actionPending;
    }
    volumeControl.hidden =
      session?.source !== "web" || session.volumePercent == null;
    volumeLabel.textContent = t("media.volume");
    if (!volumeControl.hidden) volume.value = String(session!.volumePercent);
    volume.disabled = actionPending;
    openEmbedded.textContent = panelOpen.textContent = t("media.openWebPlayer");
    openWeb.textContent = browserFallback.textContent = t("media.openBrowser");
    appFallback.textContent = t("media.openApp");
    appFallback.hidden = !appAvailability.get(selected?.id ?? "");
    info.title = panelOpen.textContent;
    openApp.textContent = t("media.openApp");
    openApp.hidden = !appAvailability.get(landingService?.id ?? "");
    help.textContent = t("media.embedded");
  }

  let requestedProbe: string | undefined;
  // The transport-only native read returns cached state. It never starts a
  // WebView or requests track details from another account.
  async function refreshRail(id: string) {
    const account = railReads.get(id);
    if (!account) return;
    const request = ++account.revision;
    const result = await invoke<SpotifyPlayback>("get_spotify_playback", {
      serviceId: id,
      detail: "transport",
      checkMedia: false,
    }).catch(() => undefined);
    if (
      !disposed &&
      railReads.get(id) === account &&
      account.revision === request
    )
      setRailPlaying(
        id,
        result?.serviceId === id &&
          result.available &&
          result.state === "playing",
      );
  }

  async function refresh(check = false) {
    if (!observed || disposed) return;
    if (check) requestedProbe = observed;
    if (busy) {
      dirty = true;
      return;
    }
    busy = true;
    const request = generation;
    const serviceId = observed;
    const account = railReads.get(serviceId);
    const railRevision = account && ++account.revision;
    let result: SpotifyPlayback | undefined;
    const checkMedia = requestedProbe === serviceId;
    requestedProbe = undefined;
    try {
      result = await invoke<SpotifyPlayback>("get_spotify_playback", {
        serviceId,
        checkMedia,
        ...(!expanded && { detail: "transport" }),
      });
      if (request === generation)
        playback = result?.serviceId === serviceId ? result : undefined;
    } catch {
      if (request === generation) playback = undefined;
    } finally {
      busy = false;
      if (
        !disposed &&
        account &&
        railReads.get(serviceId) === account &&
        railRevision === account.revision
      )
        setRailPlaying(
          serviceId,
          result?.serviceId === serviceId &&
            result.available &&
            result.state === "playing",
        );
      if (request === generation) draw();
      if (dirty) {
        dirty = false;
        void refresh();
      }
    }
  }

  function select(source: ServiceConfig | undefined) {
    if (source?.id !== selected?.id || !expanded) {
      resetTrack();
      preview.open = false;
    }
    selected = source;
    if (expanded && source?.showMiniPlayer !== false) checkApp(source?.id);
    const target = source?.showMiniPlayer !== false ? (source?.id ?? "") : "";
    const desktop = source?.controlSpotifyApp === true;
    if (
      target !== observed ||
      desktop !== observingDesktop ||
      expanded !== observingDetails
    ) {
      observingDesktop = desktop;
      observingDetails = expanded;
      requestedProbe = undefined;
      observed = target;
      playback = undefined;
      generation++;
      if (target && listening) void refresh();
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
    configured = services.filter((s) => s.provider === "spotify" && s.enabled);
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
    const added = [];
    for (const [id, account] of railReads) {
      if (
        !configured.some(
          (s) => s.id === id && !!s.controlSpotifyApp === account.desktop,
        )
      ) {
        railReads.delete(id);
        setRailPlaying(id, false);
      }
    }
    for (const source of configured) {
      if (!railReads.has(source.id)) {
        railReads.set(source.id, {
          desktop: !!source.controlSpotifyApp,
          revision: 0,
        });
        added.push(source.id);
      }
    }
    const primary = configured.find((s) => s.id === activeId);
    if (primary?.id !== signInService) {
      signInService = primary?.id;
      signInNotice = "";
      const request = ++signInRevision;
      if (primary)
        void invoke<boolean>("spotify_sign_in_page", { id: primary.id })
          .then((show) => {
            if (request !== signInRevision || disposed) return;
            signInNotice = show === true ? "email" : "";
            draw();
          })
          .catch(() => {});
    }
    for (const id of appAvailability.keys()) {
      if (!configured.some((s) => s.id === id)) appAvailability.delete(id);
    }
    landingService = showLanding ? primary : undefined;
    checkApp(landingService?.id);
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
        (footer.querySelector(".footer-actions") ?? footer).prepend(
          compact,
          quick,
        );
    } else {
      compact.remove();
      quick.remove();
    }
    const newlySelected =
      active !== activeId && sources.find((s) => s.id === activeId);
    active = activeId;
    select(
      newlySelected ||
        (expanded &&
          selected?.showMiniPlayer === false &&
          configured.find((s) => s.id === selected?.id)) ||
        sources.find((s) => s.id === selected?.id) ||
        sources.find((s) => !s.controlSpotifyApp) ||
        sources[0],
    );
    if (listening)
      for (const id of added) {
        if (id !== observed) void refreshRail(id);
      }
  }
  const playerEvents = listen<string>(
    "spotify-playback-changed",
    ({ payload }) => {
      if (disposed || !railReads.has(payload)) return;
      if (observed === payload) void refresh();
      else void refreshRail(payload);
    },
  ).catch(() => undefined);
  void playerEvents.then(() => {
    listening = true;
    if (disposed) return;
    for (const id of railReads.keys()) {
      if (id === observed) void refresh();
      else void refreshRail(id);
    }
  });
  const signInEvents = listen<[string, string]>(
    "spotify-sign-in",
    ({ payload: [id, notice] }) => {
      if (id !== signInService || disposed) return;
      signInRevision++;
      // WebView2 can finish the original login document again after cancelling
      // Google's handoff. Keep the specific guidance while that form is open.
      if (notice !== "email" || signInNotice !== "google")
        signInNotice = notice === "email" || notice === "google" ? notice : "";
      draw();
    },
  ).catch(() => undefined);
  const previewMenu = listen<string>("spotify-track-preview", ({ payload }) => {
    const source = configured.find((s) => s.id === payload);
    if (!source || disposed) return;
    expanded = true;
    select(source);
    preview.open = true;
    track.focus();
  }).catch(() => undefined);
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    disposed = true;
    generation++;
    observed = "";
    resetTrack();
    void previewMenu.then((stop) => stop?.());
    void signInEvents.then((stop) => stop?.());
    void playerEvents.then((stop) => stop?.());
  });
  return { update };
}
