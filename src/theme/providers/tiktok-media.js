// Installed only in an explicitly enabled TikTok service's own top document.
(() => {
  if (
    window.top !== window ||
    location.origin !== "https://www.tiktok.com" ||
    window.__chatplusTikTokPlayback
  )
    return;
  let enabled = false;
  let hidden = false;
  let awaitingInteraction = false;
  let generation = -1;
  const pause = (video) => {
    if (!video.paused && !video.ended) video.pause();
  };
  const pauseHidden = () => {
    if (!enabled || !(hidden || document.hidden)) return;
    for (const video of document.querySelectorAll("video")) {
      if (!video.ended) awaitingInteraction = true;
      pause(video);
    }
  };
  const started = (event) => {
    if (!enabled || !(event.target instanceof HTMLVideoElement)) return;
    if (hidden || document.hidden) awaitingInteraction = true;
    if (awaitingInteraction) pause(event.target);
  };
  // TikTok can call play() itself when WebView2 restores its controller.
  // An actual interaction in the visible site lets the user play or scroll on.
  const interacted = (event) => {
    if (event.isTrusted && !hidden && !document.hidden)
      awaitingInteraction = false;
  };
  const observe = (on) => {
    const method = on ? "addEventListener" : "removeEventListener";
    document[method]("play", started, true);
    document[method]("visibilitychange", pauseHidden);
    for (const type of ["pointerdown", "keydown", "wheel"])
      document[method](type, interacted, { capture: true, passive: true });
  };
  window.__chatplusTikTokPlayback = (allow, background, revision) => {
    if (
      typeof allow !== "boolean" ||
      typeof background !== "boolean" ||
      !Number.isSafeInteger(revision) ||
      revision < generation
    )
      return;
    generation = revision;
    if (allow === enabled && background === hidden) return;
    if (enabled !== allow) {
      observe(allow);
      awaitingInteraction = false;
    }
    enabled = allow;
    hidden = background;
    pauseHidden();
  };
  const leave = (event) => {
    if (!event.isTrusted || event.persisted) return;
    observe(false);
    window.removeEventListener("pagehide", leave);
    delete window.__chatplusTikTokPlayback;
  };
  window.addEventListener("pagehide", leave);
})();
