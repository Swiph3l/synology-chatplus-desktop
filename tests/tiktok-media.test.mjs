import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const script = await readFile(
  new URL("../src/theme/providers/tiktok-media.js", import.meta.url),
  "utf8",
);
function fixture(origin = "https://www.tiktok.com", frame = false) {
  const listeners = new Map(),
    windowEvents = new Map(),
    videos = [];
  let queries = 0;
  const document = {
    hidden: false,
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
    querySelectorAll(selector) {
      queries++;
      assert.equal(selector, "video");
      return videos;
    },
  };
  class Video {
    paused = false;
    ended = false;
    pauses = 0;
    pause() {
      this.pauses++;
      this.paused = true;
    }
    play() {
      throw new Error("Chat+ must never start a video");
    }
  }
  const window = {
    addEventListener(name, fn) {
      windowEvents.set(name, fn);
    },
    removeEventListener(name) {
      windowEvents.delete(name);
    },
  };
  window.top = frame ? {} : window;
  const boot = () =>
    runInNewContext(script, {
      window,
      location: { origin },
      document,
      HTMLVideoElement: Video,
    });
  boot();
  return {
    window,
    boot,
    document,
    videos,
    Video,
    listeners,
    windowEvents,
    queries: () => queries,
  };
}

test("TikTok pause follows per-instance preferences and generations and never resumes video", () => {
  const a = fixture(),
    b = fixture();
  const playing = new a.Video(),
    ended = new a.Video();
  ended.ended = true;
  a.videos.push(playing, ended);
  b.videos.push(new b.Video());
  const apply = a.window.__chatplusTikTokPlayback;
  a.boot();
  assert.equal(apply, a.window.__chatplusTikTokPlayback);
  apply(false, true, 1);
  assert.equal(a.queries(), 0);
  assert.equal(a.listeners.size, 0);
  apply(true, false, 2);
  apply(true, true, 3);
  apply(true, true, 4);
  assert.equal(playing.pauses, 1);
  assert.equal(ended.pauses, 0);
  assert.equal(a.queries(), 1);
  assert.equal(b.queries(), 0);
  apply(false, false, 2);
  const started = new a.Video();
  a.listeners.get("play")({ target: started });
  assert.equal(started.pauses, 1);
  apply(true, false, 5);
  assert.equal(playing.paused, true);
  const resumedBySite = new a.Video();
  a.listeners.get("pointerdown")({ isTrusted: false });
  a.listeners.get("play")({ target: resumedBySite });
  assert.equal(resumedBySite.paused, true);
  assert.equal(a.queries(), 1);
  a.listeners.get("pointerdown")({ isTrusted: true });
  const userVideo = new a.Video();
  a.listeners.get("play")({ target: userVideo });
  assert.equal(userVideo.paused, false);
  a.document.hidden = true;
  a.videos.push(userVideo);
  a.listeners.get("visibilitychange")();
  assert.equal(userVideo.pauses, 1);
  apply(false, true, 6);
  assert.equal(a.listeners.size, 0);
  a.windowEvents.get("pagehide")({ isTrusted: true, persisted: false });
  assert.equal(a.window.__chatplusTikTokPlayback, undefined);
  assert.equal(a.windowEvents.size, 0);
});

test("first visible TikTok playback stays available; hidden playback attempts never reopen it", () => {
  const f = fixture();
  const apply = f.window.__chatplusTikTokPlayback;
  apply(true, false, 1);
  const first = new f.Video();
  f.listeners.get("play")({ target: first });
  assert.equal(first.paused, false);
  f.videos.push(first);
  apply(true, true, 2);
  f.listeners.get("keydown")({ isTrusted: true });
  apply(true, false, 3);
  for (let n = 0; n < 100; n++) {
    first.paused = false;
    f.listeners.get("play")({ target: first });
    assert.equal(first.paused, true);
  }
  assert.equal(f.queries(), 1);
  f.listeners.get("wheel")({ isTrusted: true });
  first.paused = false;
  f.listeners.get("play")({ target: first });
  assert.equal(first.paused, false);
});

test("login handoffs and embedded documents receive no TikTok hook", () => {
  for (const [origin, frame] of [
    ["https://accounts.google.com", false],
    ["https://www.tiktok.com.invalid", false],
    ["https://www.tiktok.com", true],
  ]) {
    const f = fixture(origin, frame);
    assert.equal(f.window.__chatplusTikTokPlayback, undefined);
    assert.equal(f.windowEvents.size, 0);
    assert.equal(f.queries(), 0);
  }
});
