/** Live Windows acceptance. Run in the configured native build shell:
 * python tests/windows-spotify-audio.py --run <fresh-evidence-directory>
 * Requires Python with pycaw and psutil, a working Windows audio endpoint, and Spotify network access.
 * All track navigation and transport use clicks on the application or provider's visible UI.
 */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { connectProfilePage } from "./helpers/webview2-test-page.mjs";

const trackId = "11dFghVXANMlKmJXsNCbNl";
const measureTree = process.env.CHATPLUS_SPOTIFY_MEASURE_TREE === "1";
const sharedTrack = `https://open.spotify.com/track/${trackId}`;
const evidence = path.resolve(process.argv[2] || "");
assert(
  process.platform === "win32" && process.argv[2],
  "Supply a fresh evidence directory on Windows",
);
// Both the benchmark and its secondary-launch restore inherit the hidden worker desktop.
assert.equal(
  execFileSync(
    "python",
    ["-B", "tests/windows-spotify-audio.py", "--verify-desktop"],
    { encoding: "utf8" },
  ).trim(),
  "true",
);
await fs.mkdir(evidence);
const id = "io.github.swiph3l.chatplus-desktop.uitest-spotify-" + randomUUID();
const profile = path.join(process.env.APPDATA, id);
const cache = path.join(process.env.LOCALAPPDATA, id);
const config = path.join(evidence, "identity.json");
const binary = path.join(evidence, "spotify-qa.exe");
let ownProfile = false;
await fs.writeFile(config, JSON.stringify({ identifier: id }));
const result = {
  os: os.release(),
  revision: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  privateDesktopConfirmed: true,
  threshold: 0.0001,
  track: sharedTrack,
  profiles: {},
};

async function until(test, message, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await Promise.resolve()
      .then(test)
      .catch((error) => {
        if (error.message === "Test page evaluation failed") return false;
        throw error;
      });
    if (value) return value;
    await delay(120);
  }
  throw Error(message);
}

function hitPoint(page, selector, text) {
  return page.evaluate(`(() => {
    for (const e of document.querySelectorAll(${JSON.stringify(selector)})) {
      if (e.disabled || e.hidden || (${JSON.stringify(text || "")} && e.textContent.trim() !== ${JSON.stringify(text || "")})) continue;
      e.scrollIntoView({block:"nearest"});
      const r=e.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
      if(r.width && r.height && e.contains(document.elementFromPoint(x,y))) return {x,y};
    }
    return null;
  })()`);
}

async function click(page, selector, text) {
  const pos = await until(
    async () => {
      const first = await hitPoint(page, selector, text);
      if (!first) return false;
      await delay(90);
      const second = await hitPoint(page, selector, text);
      return (
        second &&
        Math.abs(first.x - second.x) < 1 &&
        Math.abs(first.y - second.y) < 1 &&
        second
      );
    },
    `Missing visible ${selector} ${text || ""}`,
  );
  await page.call("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...pos,
    buttons: 0,
  });
  for (const type of ["mousePressed", "mouseReleased"])
    await page.call("Input.dispatchMouseEvent", {
      type,
      ...pos,
      button: "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: 1,
    });
}

function observer(pid, folder) {
  const child = spawn(
    "python",
    [
      "-B",
      "tests/windows-spotify-audio.py",
      String(pid),
      path.join(folder, "EBWebView"),
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] },
  );
  const reader = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  return {
    async ask(action, args = {}) {
      child.stdin.write(JSON.stringify({ action, ...args }) + "\n");
      const { value, done } = await reader.next();
      assert(!done, "Audio helper exited early");
      const reply = JSON.parse(value);
      if (reply.error) throw Error(reply.error);
      return reply.value;
    },
    close() {
      child.stdin.end();
    },
  };
}

const server = createServer((_, response) =>
  response.end(
    "<!doctype html><title>Synology fixture</title><p>Synology fixture</p>",
  ),
);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const services = [
  {
    id: "qa-nas",
    provider: "synology-chatplus",
    name: "QA Synology",
    url: `http://127.0.0.1:${server.address().port}/`,
    enabled: true,
  },
  {
    id: "qa-spotify",
    provider: "spotify",
    name: "QA Spotify",
    url: "https://open.spotify.com/",
    showMiniPlayer: true,
    enabled: true,
  },
  {
    id: "qa-discord",
    provider: "discord",
    name: "QA Discord",
    url: "https://discord.com/app",
    enabled: true,
    loadOnDemand: true,
  },
];

async function exercise(policy, index) {
  const record = (result.profiles[policy] = { audio: {} });
  await fs.writeFile(
    path.join(profile, "settings.json"),
    JSON.stringify({
      settings: {
        services,
        activeService: "qa-nas",
        serviceSchema: 1,
        onboardingCompleted: true,
        automaticUpdates: false,
        closeToTray: true,
        minimizeToTray: false,
        language: "en",
        performance: { profile: policy, batteryAware: false },
      },
    }),
  );
  const child = spawn(binary, [], {
    windowsHide: false,
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=0",
    },
  });
  const stopped = new Promise((resolve) => child.once("exit", resolve));
  const folder = path.join(cache, "services", "qa-spotify");
  const meter = observer(child.pid, folder);
  const pages = [];
  try {
    const shell = await connectProfilePage(cache, "tauri.localhost");
    pages.push(shell);
    result.webview2 = (await shell.call("Browser.getVersion")).product;
    record.confirmedProfile = await until(
      () =>
        shell.evaluate(
          'document.querySelector(".rail-services button") && window.__TAURI_INTERNALS__.invoke("get_settings").then(s => s.performance.profile)',
        ),
      "The local rail did not initialize",
    );
    assert.equal(record.confirmedProfile, policy);
    await until(async () => {
      const state = await meter.ask("window");
      return state.visible && !state.minimized;
    }, "The private native workspace was not presented");
    const select = async (id) => {
      const selector = `.rail-services button[data-service="${id}"]`;
      await until(async () => {
        if (
          await shell.evaluate(
            `document.querySelector(${JSON.stringify(selector)})?.getAttribute("aria-pressed") === "true"`,
          )
        )
          return true;
        await click(shell, selector);
        await delay(350);
        return false;
      }, "Rail did not switch to " + id);
    };
    await select("qa-discord");
    await select("qa-spotify");
    const spotify = await connectProfilePage(folder, "open.spotify.com");
    pages.push(spotify);
    if (index === 0) {
      record.normalSignedOutHomepage = await until(async () => {
        const s = await spotify.evaluate(
          `({route:location.pathname,logIn:!!document.querySelector('[data-testid=login-button],a[href*=login]')})`,
        );
        return s.logIn && s;
      }, "Fresh Web Player did not show signed-out controls");
      const button = '[data-testid="play-button"]:not([disabled])';
      record.normalSignedOutHomepage.playButton = !!(await until(
        () => hitPoint(spotify, button),
        "No public homepage Play control",
        6000,
      ).catch(() => false));
      if (record.normalSignedOutHomepage.playButton) {
        await meter.ask("stage", { name: "signed-out-home" });
        await click(spotify, button);
        await delay(2200);
        record.normalSignedOutHomepage.output = await meter.ask("read", {
          name: "signed-out-home",
        });
        record.normalSignedOutHomepage.activeMedia = await spotify.evaluate(
          "Array.from(document.querySelectorAll('audio,video')).some(e=>!e.paused&&e.currentTime>0)",
        );
      }
    }
    const showTrackForm = async () => {
      await until(async () => {
        if (
          await shell.evaluate(
            "document.querySelector('.spotify-compact')?.getAttribute('aria-expanded')==='true'",
          )
        )
          return true;
        await click(shell, ".spotify-compact");
        return false;
      }, "Mini Player did not expand");
      await until(async () => {
        if (
          await shell.evaluate(
            "document.querySelector('.spotify-preview')?.open === true",
          )
        )
          return true;
        await click(shell, ".spotify-preview summary");
        return false;
      }, "Track input did not expand");
    };
    await showTrackForm();
    await click(shell, ".spotify-track-url");
    await shell.call("Input.insertText", { text: sharedTrack });
    await click(shell, ".spotify-open-preview");
    await until(
      () =>
        spotify.evaluate(
          `location.origin==="https://open.spotify.com" && location.pathname===${JSON.stringify("/embed/track/" + trackId)}`,
        ),
      "Normal Preview button did not open the official track",
    );
    record.openedUsingUI = true;
    const token = await until(
      () =>
        spotify.evaluate("window.__chatplusSpotifyPlayer?.()?.token || null"),
      "Missing preview document observer",
    );
    const transport = (action) =>
      click(shell, ".spotify-transport button", action);
    const stage = async (name, action, duration = 1250) => {
      if (action) {
        const transition = "to-" + name;
        await meter.ask("stage", { name: transition });
        await action();
        record.transitions ??= {};
        record.transitions[name] = await meter.ask("read", {
          name: transition,
        });
      }
      await meter.ask("stage", { name });
      await delay(duration);
      record.audio[name] = await meter.ask("read", { name });
    };
    const windowState = async (action, check) => {
      if (action) await meter.ask("window", { state: action });
      return until(
        async () => {
          const s = await meter.ask("window");
          return check(s) && s;
        },
        "Missing window state " + action,
        7000,
      );
    };
    await transport("Play");
    await meter.ask("stage", { name: "warmup" });
    await until(
      async () => (await meter.ask("read", { name: "warmup" })).audible > 0,
      "No Spotify-scoped Windows audio after Play",
      10000,
    );
    if (measureTree) {
      await meter.ask("stage", { name: "process-tree" });
      const sampler = spawn(
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          "scripts/profile-process-tree.ps1",
          "-RootProcessId",
          String(child.pid),
          "-OutputDirectory",
          path.join(evidence, "spotify-preview"),
          "-DurationSeconds",
          "12",
          "-SampleIntervalSeconds",
          "2",
          "-Scenario",
          "multi-service",
          "-WindowState",
          "foreground",
          "-ServiceCount",
          String(services.length),
          "-AccountCount",
          "0",
          "-PerformanceProfile",
          policy,
        ],
        { windowsHide: true, stdio: "ignore" },
      );
      assert.equal(
        await new Promise((resolve, reject) => {
          sampler.once("error", reject);
          sampler.once("exit", resolve);
        }),
        0,
        "Process sampler failed",
      );
      record.measuredOutput = await meter.ask("read", { name: "process-tree" });
      assert(
        record.measuredOutput.samples >= 3 &&
          record.measuredOutput.audible === record.measuredOutput.samples,
        "Preview output did not persist for the process-tree capture",
      );
      record.runtime = await spotify.evaluate(`(async () => {
        const audio = document.createElement('audio');
        const contentType = 'audio/mp4; codecs="mp4a.40.2"';
        const result = {aac:audio.canPlayType(contentType), eme:typeof navigator.requestMediaKeySystemAccess === 'function',
          mediaSession:!!navigator.mediaSession, volumeAvailable:window.__chatplusSpotifyPlayer(null,null,false,true).volumePercent != null, keys:{}};
        if (result.eme) for (const [system,init] of [['com.widevine.alpha','cenc'],['com.microsoft.playready','cenc'],['com.apple.fps','sinf']]) {
          try {
            await navigator.requestMediaKeySystemAccess(system,[{initDataTypes:[init],audioCapabilities:[{contentType}],
              distinctiveIdentifier:'not-allowed',persistentState:'not-allowed',sessionTypes:['temporary']}]);
            result.keys[system]='accepted';
          } catch(error) {
            result.keys[system]=error.name==='NotSupportedError'?'unsupported':'indeterminate';
          }
        }
        return result;
      })()`);
      return;
    }
    const railPlaying = () =>
      shell.evaluate(
        'document.querySelector(".rail-services button[data-service=qa-spotify]")?.classList.contains("rail-playing")',
      );
    record.rail = {};
    await stage("foreground");
    record.rail.foreground = await until(
      railPlaying,
      "Playing rail indicator missing",
    );
    await transport("Pause");
    await delay(550);
    await stage("paused");
    await until(
      async () => (await railPlaying()) === false,
      "Paused rail indicator stayed on",
    );
    record.rail.paused = false;
    await transport("Play");
    await meter.ask("stage", { name: "resume" });
    await until(
      async () => (await meter.ask("read", { name: "resume" })).audible > 0,
      "No output after Resume",
      6000,
    );
    await stage("synology", () => select("qa-nas"));
    record.rail.background = await until(
      railPlaying,
      "Background rail indicator missing",
    );
    await stage("discord", () => select("qa-discord"));
    await stage("minimized", () =>
      windowState("minimize", (s) => s.visible && s.minimized),
    );
    await stage("restored", () =>
      windowState("restore", (s) => s.visible && !s.minimized),
    );
    await stage("tray", () => windowState("tray", (s) => !s.visible));
    await stage("tray-restored", async () => {
      const next = spawn(binary, [], { windowsHide: false, stdio: "ignore" });
      await new Promise((resolve, reject) => {
        next.once("error", reject);
        next.once("exit", resolve);
      });
      await windowState(null, (s) => s.visible && !s.minimized);
    });
    await stage("spotify-return", () => select("qa-spotify"));
    record.sameDocument =
      (await spotify.evaluate("window.__chatplusSpotifyPlayer?.()?.token")) ===
      token;
    assert(record.sameDocument, "Preview document was replaced");
    for (const [name, data] of Object.entries(record.audio)) {
      assert(
        data.samples >= 3 && data.detected === data.samples,
        `Missing scoped measurement: ${policy}/${name}`,
      );
      if (name === "paused")
        assert.equal(data.audible, 0, "Output continued while paused");
      else
        assert(
          data.audible >= data.samples * 0.8 && data.maxIntervalMs < 900,
          `Insufficient continuous output: ${policy}/${name}`,
        );
    }
    if (index === 0) {
      await showTrackForm();
      await click(shell, ".spotify-open-track");
      await until(async () => {
        const route = await spotify.evaluate(
          "location.pathname.replace(/^\\/intl-[a-z-]+(?=\\/)/i, '')",
        );
        return route === "/track/" + trackId;
      }, "Full track button did not return to the ordinary Spotify track page");
      const button = '[data-testid="play-button"]:not([disabled])';
      const clicked = !!(await until(
        () => hitPoint(spotify, button),
        "No signed-out track Play",
        6000,
      ).catch(() => false));
      record.signedOutFullTrack = { reachedViaUI: true, playButton: clicked };
      if (clicked) {
        await delay(800);
        await meter.ask("stage", { name: "full-track-before" });
        await delay(900);
        record.signedOutFullTrack.beforeClick = await meter.ask("read", {
          name: "full-track-before",
        });
        await meter.ask("stage", { name: "full-track-click" });
        await click(spotify, button);
        await delay(2500);
        record.signedOutFullTrack.afterClick = await meter.ask("read", {
          name: "full-track-click",
        });
        record.signedOutFullTrack.activeMedia = await spotify.evaluate(
          "Array.from(document.querySelectorAll('audio,video')).some(e=>!e.paused&&e.currentTime>0)",
        );
      }
    }
  } finally {
    meter.close();
    for (const page of pages) page.close();
    child.kill();
    await stopped;
    await fs.writeFile(
      path.join(evidence, "playback.json"),
      JSON.stringify(result, null, 2),
    );
  }
}

try {
  const log = await fs.open(path.join(evidence, "build.log"), "w");
  try {
    const build = spawn(
      process.execPath,
      ["scripts/tauri.mjs", "build", "--no-bundle", "--config", config],
      { stdio: ["ignore", log.fd, log.fd], windowsHide: true },
    );
    assert.equal(
      await new Promise((resolve) => build.once("exit", resolve)),
      0,
      "QA build failed (see build.log)",
    );
  } finally {
    await log.close();
  }
  await fs.copyFile(
    path.resolve(
      process.env.CARGO_TARGET_DIR || "src-tauri/target",
      "release/chatplus-desktop.exe",
    ),
    binary,
  );
  const image = await fs.readFile(binary);
  assert(
    image.includes(Buffer.from(id)),
    "Unexpected executable profile identity",
  );
  result.sha256 = createHash("sha256").update(image).digest("hex");
  assert(
    !(await fs.stat(cache).catch(() => undefined)),
    "Test profile cache already exists",
  );
  await fs.mkdir(profile);
  ownProfile = true;
  const profiles = measureTree
    ? ["balanced"]
    : ["performance", "balanced", "eco", "custom"];
  for (const [i, policy] of profiles.entries()) {
    await exercise(policy, i);
    console.log(
      `${policy}: ${measureTree ? "preview process-tree sample" : "foreground, background, minimize and tray"} completed`,
    );
  }
} catch (error) {
  result.error = error.message;
  throw error;
} finally {
  await fs.writeFile(
    path.join(evidence, "playback.json"),
    JSON.stringify(result, null, 2),
  );
  server.close();
  for (const root of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    const owned = path.resolve(root, id);
    if (
      ownProfile &&
      path.dirname(owned) === path.resolve(root) &&
      path.basename(owned) === id
    )
      await fs.rm(owned, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 400,
      });
  }
}
