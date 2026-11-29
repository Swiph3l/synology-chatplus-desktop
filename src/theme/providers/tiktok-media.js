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
  let generation = -1;
  const pause = (video) => {
    if (!video.paused && !video.ended) video.pause();
  };
  const pauseHidden = () => {
    if (enabled && (hidden || document.hidden))
      for (const video of document.querySelectorAll("video")) pause(video);
  };
  const started = (event) => {
    if (
      enabled &&
      (hidden || document.hidden) &&
      event.target instanceof HTMLVideoElement
    )
      pause(event.target);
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
      if (allow) {
        document.addEventListener("play", started, true);
        document.addEventListener("visibilitychange", pauseHidden);
      } else {
        document.removeEventListener("play", started, true);
        document.removeEventListener("visibilitychange", pauseHidden);
      }
    }
    enabled = allow;
    hidden = background;
    pauseHidden();
  };
  const leave = (event) => {
    if (!event.isTrusted || event.persisted) return;
    document.removeEventListener("play", started, true);
    document.removeEventListener("visibilitychange", pauseHidden);
    window.removeEventListener("pagehide", leave);
    delete window.__chatplusTikTokPlayback;
  };
  window.addEventListener("pagehide", leave);
})();
