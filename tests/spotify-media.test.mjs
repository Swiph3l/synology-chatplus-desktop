import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";

const script = await readFile(
  new URL("../src/theme/providers/spotify-media.js", import.meta.url),
  "utf8",
);
function fixture({
  origin = "https://open.spotify.com",
  frame = false,
  pathname = "/",
  eme,
  aac = "probably",
  bridge,
  observers = {},
} = {}) {
  const lifecycle = new Map();
  const window = {
    chrome: { webview: bridge },
    addEventListener: (key, fn) => lifecycle.set(key, fn),
    removeEventListener: (key) => lifecycle.delete(key),
  };
  window.top = frame ? {} : window;
  const navigator = {
    mediaSession: { playbackState: "none", metadata: null },
    requestMediaKeySystemAccess: eme,
  };
  const controls = new Map(),
    media = [];
  const destinations = [];
  const document = {
    createElement: () => ({ canPlayType: () => aac }),
    elementFromPoint: (x) => (x > 0 ? controls.get("hit") : null),
    querySelectorAll: (selector) =>
      selector === "audio,video"
        ? media
        : (controls.get(selector.match(/data-testid="([^"]+)"/)[1]) ?? []),
  };
  runInNewContext(script, {
    window,
    navigator,
    location: { origin, pathname, assign: (url) => destinations.push(url) },
    crypto: webcrypto,
    ...observers,
    document,
  });
  return {
    read: window.__chatplusSpotifyPlayer,
    navigator,
    controls,
    media,
    lifecycle,
    document,
    destinations,
  };
}

test("trusted Spotify catalog URI clicks stay in the current account and do not use an OS opener", () => {
  const { lifecycle, document, destinations } = fixture();
  const id = "11dFghVXANMlKmJXsNCbNl";
  function click(href, props = {}) {
    let consumed = false;
    const anchor = {
      localName: "a",
      ownerDocument: document,
      isConnected: true,
      getAttribute: (name) => (name === "href" ? href : null),
      hasAttribute: () => false,
      closest: () => null,
    };
    lifecycle.get("click")({
      isTrusted: true,
      cancelable: true,
      button: 0,
      composedPath: () => [anchor],
      preventDefault: () => {
        consumed = true;
      },
      stopImmediatePropagation() {},
      ...props,
    });
    return consumed;
  }
  for (const kind of ["track", "album", "playlist"]) {
    assert.equal(click(`spotify:${kind}:${id}`), true);
    assert.equal(destinations.at(-1), `https://open.spotify.com/${kind}/${id}`);
  }
  for (const href of [
    `spotify:track:${id}?state=x`,
    "spotify:local:unknown",
    "https://open.spotify.com/",
    "spotify:track:short",
  ]) {
    assert.equal(click(href), false);
  }
  for (const props of [
    { isTrusted: false },
    { button: 1 },
    { ctrlKey: true },
    { defaultPrevented: true },
  ])
    assert.equal(click(`spotify:track:${id}`, props), false);
  assert.equal(destinations.length, 3);
  assert.equal(fixture({ frame: true }).lifecycle.has("click"), false);
});

test("Spotify transport reads the current document and rechecks the action before dispatch", () => {
  const { read, controls, navigator } = fixture();
  let clicks = 0;
  const btn = {
    getAttribute: () => null,
    getClientRects: () => [1],
    click: () => clicks++,
  };
  controls.set("control-button-playpause", [btn]);
  const unknown = read(null, null, false, true);
  assert.equal(unknown.state, "unknown");
  assert.deepEqual([...unknown.actions], []);
  assert.equal(unknown.title, null);
  navigator.mediaSession.playbackState = "playing";
  navigator.mediaSession.metadata = { title: "Test", artist: "Example" };
  assert.equal(read(null, null, false, true).title, "Test");
  assert.equal(read(null, null, false, false).title, null);
  assert.equal(read(fixture().read().token, "pause"), null);
  assert.equal(read(unknown.token, "play"), null);
  read(unknown.token, "pause");
  assert.equal(clicks, 1);
  btn.disabled = true;
  assert.equal(read(unknown.token, "pause"), null);
  assert.equal(clicks, 1);
  assert.equal(
    fixture({ origin: "https://accounts.spotify.com" }).read,
    undefined,
  );
  assert.equal(fixture({ frame: true }).read, undefined);
});

test("Spotify checks ordinary media and DRM separately on demand and never requests a license", async () => {
  const calls = [];
  const { read, media } = fixture({
    eme: async (system, [config]) => {
      calls.push(system);
      assert.deepEqual([...config.sessionTypes], ["temporary"]);
      assert.equal(config.distinctiveIdentifier, "not-allowed");
      throw Object.assign(new Error(), { name: "NotSupportedError" });
    },
  });
  assert.equal(read().probe, "idle");
  assert.deepEqual(calls, []);
  assert.equal(read(null, null, true).probe, "pending");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(read(null, null, true).probe, "noTestedSystem");
  assert.deepEqual(calls, [
    "com.widevine.alpha",
    "com.microsoft.playready",
    "com.apple.fps",
  ]);
  assert.equal(fixture({ aac: "" }).read(null, null, true).probe, "aacMissing");
  assert.equal(fixture().read(null, null, true).probe, "emeMissing");
  const supported = fixture({ eme: async () => ({}) });
  supported.read(null, null, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supported.read().probe, "accepted");
  assert.equal(supported.read().state, "unknown");
  const denied = fixture({
    eme: async () => {
      throw Object.assign(new Error(), { name: "SecurityError" });
    },
  });
  denied.read(null, null, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(denied.read().probe, "indeterminate");
  for (const [code, category] of [
    [2, "network"],
    [3, "decode"],
    [4, "source"],
  ]) {
    media[0] = { currentSrc: "fixture", ended: false, error: { code } };
    assert.equal(read().issue, category);
  }
});

test("Web Player volume requires one ready local source and the same document, including zero", () => {
  const { read, media } = fixture();
  const player = { currentSrc: "fixture", readyState: 2, volume: 0.75 };
  media.push(player);
  const { token, volumePercent } = read(null, null, false, true);
  assert.equal(volumePercent, 75);
  assert.equal(read().volumePercent, null);
  const set = (percent, session = token) =>
    read(session, { volumePercent: percent }, false, true);
  assert.equal(set(0).volumePercent, 0);
  assert.equal(player.volume, 0);
  assert.equal(set(67).volumePercent, 67);
  for (const invalid of [-1, 120, 25.5, "12", null])
    assert.equal(set(invalid), null);
  assert.equal(set(42, fixture().read().token), null);
  media.push({ ...player });
  assert.equal(set(12), null);
  assert.equal(read(null, null, false, true).volumePercent, null);
  media.pop();
  Object.defineProperty(player, "volume", { get: () => 0.67, set() {} });
  assert.equal(set(12), null);
  player.readyState = 0;
  assert.equal(set(67), null);
  media[0] = { readyState: 0, currentSrc: "", error: { code: 4 } };
  assert.equal(read().issue, "source");
});

test("official track preview controls use the visible provider button and reject ambiguous labels", () => {
  const { read, controls } = fixture({
    pathname: "/embed/track/11dFghVXANMlKmJXsNCbNl",
  });
  let label = "Pauza",
    clicks = 0;
  const visible = {
    getClientRects: () => [1],
    checkVisibility: () => true,
    getAttribute: (k) => (k === "aria-label" ? label : null),
    click: () => clicks++,
  };
  controls.set("play-pause-button", [
    { ...visible, checkVisibility: () => false },
    visible,
  ]);
  const live = read();
  assert.equal(live.state, "playing");
  assert.deepEqual([...live.actions], ["pause"]);
  read(live.token, "pause");
  assert.equal(clicks, 1);
  label = "Odtwórz";
  visible.getBoundingClientRect = () => ({ x: 0, y: 0, width: 16, height: 16 });
  visible.contains = (hit) => hit === visible;
  controls.set("hit", visible);
  controls.set("play-pause-button", [
    {
      ...visible,
      getBoundingClientRect: () => ({ x: -300, y: 0, width: 16, height: 16 }),
    },
    visible,
  ]);
  assert.deepEqual([...read().actions], ["play"]);
  assert.equal(read(live.token, "pause"), null);
  for (const [localeLabel, action] of [
    ["Reproducir", "play"],
    ["Pausar", "pause"],
    ["播放", "play"],
    ["暫停", "pause"],
  ]) {
    label = localeLabel;
    assert.deepEqual([...read().actions], [action]);
  }
  label = "unrecognized";
  assert.deepEqual([...read().actions], []);
});

test("late preview controls send a bounded invalidation only when the actual action changes", () => {
  const messages = [];
  let mutated,
    resized,
    watching = false;
  const observers = {
    MutationObserver: class {
      constructor(notify) {
        mutated = notify;
      }
      observe() {
        watching = true;
      }
      disconnect() {
        watching = false;
      }
    },
    ResizeObserver: class {
      constructor(notify) {
        resized = notify;
      }
      observe() {}
      disconnect() {}
    },
  };
  const bridge = { postMessage: (packet) => messages.push(packet) };
  const { controls, lifecycle } = fixture({
    pathname: "/embed/track/11dFghVXANMlKmJXsNCbNl",
    bridge,
    observers,
  });
  assert.equal(watching, true);
  assert.deepEqual(messages, []);
  let label = "Odtwórz",
    width = 0;
  const btn = {
    nodeType: 1,
    matches: () => true,
    getAttribute: (key) => (key === "aria-label" ? label : null),
    getClientRects: () => (width > 0 ? [1] : []),
  };
  controls.set("play-pause-button", [btn]);
  mutated([{ type: "childList", addedNodes: [btn], removedNodes: [] }]);
  assert.equal(messages.length, 0);
  width = 48;
  resized();
  resized();
  assert.deepEqual(messages, ["chatplus-spotify-preview-transport"]);
  label = "Pauza";
  mutated([{ type: "attributes", target: btn }]);
  assert.equal(messages.length, 2);
  controls.clear();
  mutated([{ type: "childList", addedNodes: [], removedNodes: [btn] }]);
  assert.equal(messages.length, 3);
  lifecycle.get("pagehide")();
  assert.equal(watching, false);
  assert.equal(lifecycle.has("resize"), false);
  lifecycle.get("pageshow")({ persisted: true });
  assert.equal(watching, true);
  watching = false;
  fixture({ pathname: "/track/11dFghVXANMlKmJXsNCbNl", bridge, observers });
  assert.equal(watching, false);
});
