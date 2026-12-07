(() => {
  // Runs only in the configured top document. The document token expires on
  // navigation so a queued action cannot operate a replacement account page.
  if (
    window.top !== window ||
    location.origin !== "https://open.spotify.com" ||
    window.__chatplusSpotifyPlayer
  )
    return;
  // Keep a user-selected catalog URI in the originating player's profile.
  // Only the three fixed public resource types map to an HTTPS document.
  const catalogClick = (event) => {
    if (
      !event.isTrusted ||
      !event.cancelable ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    const anchor = event.composedPath().find((node) => node.localName === "a");
    if (
      !anchor ||
      anchor.ownerDocument !== document ||
      !anchor.isConnected ||
      anchor.hasAttribute("download") ||
      anchor.isContentEditable ||
      anchor.closest('[inert], [aria-disabled="true"]')
    )
      return;
    const href = anchor.getAttribute("href") ?? "";
    const match = /^spotify:(track|album|playlist):([A-Za-z0-9]{22})$/.exec(
      href,
    );
    if (!match || match[0] !== href) return;
    const target = anchor.getAttribute("target")?.toLowerCase();
    if (target && !["_self", "_top", "_parent", "_blank"].includes(target))
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    location.assign("https://open.spotify.com/" + match[1] + "/" + match[2]);
  };
  window.addEventListener("click", catalogClick, true);
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  let probe = "idle";
  async function checkProtection() {
    probe = "pending";
    const contentType = 'audio/mp4; codecs="mp4a.40.2"';
    if (!document.createElement("audio").canPlayType(contentType)) {
      probe = "aacMissing";
      return;
    }
    if (!navigator.requestMediaKeySystemAccess) {
      probe = "emeMissing";
      return;
    }
    let unknown = false;
    for (const [system, init] of [
      ["com.widevine.alpha", "cenc"],
      ["com.microsoft.playready", "cenc"],
      ["com.apple.fps", "sinf"],
    ]) {
      try {
        await navigator.requestMediaKeySystemAccess(system, [
          {
            initDataTypes: [init],
            audioCapabilities: [{ contentType }],
            distinctiveIdentifier: "not-allowed",
            persistentState: "not-allowed",
            sessionTypes: ["temporary"],
          },
        ]);
        probe = "accepted";
        return;
      } catch (error) {
        if (error?.name !== "NotSupportedError") unknown = true;
      }
    }
    probe = unknown ? "indeterminate" : "noTestedSystem";
  }
  // The Web Player renders responsive duplicates. Operate only a single
  // visible control in the current layout.
  const visible = (selector) => {
    const list = [...document.querySelectorAll(selector)].filter(
      (element) =>
        element.getClientRects().length &&
        (!element.checkVisibility ||
          element.checkVisibility({ visibilityProperty: true })),
    );
    if (list.length <= 1) return list[0] ?? null;
    const exposed = list.filter((element) => {
      const rect = element.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return false;
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      return hit && element.contains(hit);
    });
    return exposed.length === 1 ? exposed[0] : null;
  };
  const button = (id) => {
    const element = visible(`button[data-testid="${id}"]`);
    return element &&
      !element.disabled &&
      element.getAttribute("aria-disabled") !== "true"
      ? element
      : null;
  };
  const trackPreview = /^\/embed\/track\/[a-zA-Z0-9]{22}\/?$/.test(
    location.pathname,
  );
  const previewLabels = {
    Play: "play",
    Pause: "pause",
    Odtwórz: "play",
    Pauza: "pause",
    Reproducir: "play",
    Pausar: "pause",
    播放: "play",
    暫停: "pause",
  };
  const previewControl = () => {
    const element = trackPreview && button("play-pause-button");
    const label = element && element.getAttribute("aria-label");
    const action =
      label && Object.hasOwn(previewLabels, label)
        ? previewLabels[label]
        : null;
    return { element, action };
  };
  // Spotify hydrates the public Embed after the native page-finished event.
  // Signal a changed control; the host reads capabilities from the live view.
  const bridge = window.chrome?.webview ?? window.__chatplusWebkitBridge;
  if (trackPreview && typeof bridge?.postMessage === "function") {
    const selector = 'button[data-testid="play-pause-button"]';
    let last = null;
    const notify = () => {
      const { action } = previewControl();
      if (action !== last) {
        try {
          bridge.postMessage("chatplus-spotify-preview-transport");
          last = action;
        } catch {
          /* A suspended WebKit document can have a full outbox. */
        }
      }
    };
    const containsControl = (node) =>
      node.nodeType === 1 &&
      (node.matches(selector) || node.querySelector(selector));
    const sizes = new ResizeObserver(notify);
    const watchControls = () => {
      sizes.disconnect();
      for (const control of document.querySelectorAll(selector))
        sizes.observe(control);
      notify();
    };
    const observer = new MutationObserver((changes) => {
      if (
        changes.some((change) =>
          change.type === "attributes"
            ? change.target.matches(selector) ||
              (change.attributeName === "data-testid" &&
                change.oldValue === "play-pause-button")
            : [...change.addedNodes, ...change.removedNodes].some(
                containsControl,
              ),
        )
      )
        watchControls();
    });
    const start = () => {
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
          "data-testid",
          "aria-label",
          "disabled",
          "aria-disabled",
        ],
        attributeOldValue: true,
      });
      window.addEventListener("resize", notify);
      watchControls();
    };
    start();
    window.addEventListener("pagehide", () => {
      observer.disconnect();
      sizes.disconnect();
      window.removeEventListener("resize", notify);
    });
    window.addEventListener("pageshow", ({ persisted }) => {
      if (persisted) start();
    });
  }
  Object.defineProperty(window, "__chatplusSpotifyPlayer", {
    value(expected, action, check, details) {
      if (expected && expected !== token) return null;
      if (check && probe === "idle")
        void checkProtection().catch(() => {
          probe = "indeterminate";
        });
      const session = navigator.mediaSession;
      const elements = [...document.querySelectorAll("audio,video")].filter(
        (e) => (e.currentSrc || e.srcObject || e.error) && !e.ended,
      );
      const media = elements.length === 1 ? elements[0] : null;
      const localVolume =
        media &&
        !media.error &&
        media.readyState >= 2 &&
        Number.isFinite(media.volume) &&
        media.volume >= 0 &&
        media.volume <= 1;
      const { element: preview, action: previewAction } = previewControl();
      const state =
        session?.playbackState === "playing" ||
        session?.playbackState === "paused"
          ? session.playbackState
          : media && !media.error && media.readyState >= 2
            ? media.paused
              ? "paused"
              : "playing"
            : previewAction === "pause"
              ? "playing"
              : "unknown";
      const toggle = button("control-button-playpause");
      const controls = {
        previous: button("control-button-skip-back"),
        play:
          previewAction === "play"
            ? preview
            : state === "paused"
              ? toggle
              : null,
        pause:
          previewAction === "pause"
            ? preview
            : state === "playing"
              ? toggle
              : null,
        next: button("control-button-skip-forward"),
      };
      if (action && typeof action === "object") {
        const percent = action.volumePercent;
        if (
          expected !== token ||
          !localVolume ||
          !Number.isInteger(percent) ||
          percent < 0 ||
          percent > 100
        )
          return null;
        try {
          media.volume = percent / 100;
        } catch {
          return null;
        }
        if (Math.round(media.volume * 100) !== percent) return null;
      } else if (action) {
        if (
          expected !== token ||
          !Object.hasOwn(controls, action) ||
          !controls[action]
        )
          return null;
        controls[action].click();
      }
      const metadata = details ? session?.metadata : null;
      const previewText = (selector) =>
        details && trackPreview
          ? visible(selector)?.textContent?.trim().slice(0, 256)
          : null;
      const code = media?.error?.code;
      return {
        token,
        state,
        probe,
        title:
          metadata?.title?.slice(0, 256) ||
          previewText('[data-testid="entity-title"]') ||
          null,
        artist:
          metadata?.artist?.slice(0, 256) ||
          previewText('[data-testid="subtitle"] a[href*="/artist/"]') ||
          null,
        actions: Object.keys(controls).filter((key) => controls[key]),
        volumePercent:
          details && localVolume ? Math.round(media.volume * 100) : null,
        issue:
          code === 2
            ? "network"
            : code === 3
              ? "decode"
              : code === 4
                ? "source"
                : typeof navigator.requestMediaKeySystemAccess !== "function"
                  ? "emeMissing"
                  : null,
      };
    },
  });
})();
