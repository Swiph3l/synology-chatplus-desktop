// Live signed-out smoke. The Python runner supplies a new isolated profile.
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectPage } from "./helpers/webview2-test-page.mjs";

const [profile, pid, output] = process.argv.slice(2);
const sessions = [];
async function until(check, label, timeout = 25000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  throw new Error(label);
}
async function connect(dir, hostname, queryKey) {
  const port = await until(async () => {
    try {
      return (
        await readFile(
          path.join(dir, "EBWebView", "DevToolsActivePort"),
          "utf8",
        )
      ).split(/\r?\n/)[0];
    } catch {
      return null;
    }
  }, "No debug endpoint for " + hostname);
  const page = await connectPage(port, hostname, queryKey);
  sessions.push(page);
  return page;
}
async function sample(scenario) {
  await new Promise((resolve, reject) => {
    const sampler = spawn(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "scripts/profile-process-tree.ps1",
        "-RootProcessId",
        pid,
        "-OutputDirectory",
        path.join(output, scenario),
        "-DurationSeconds",
        "12",
        "-SampleIntervalSeconds",
        "2",
        "-Scenario",
        "single-account",
        "-WindowState",
        "foreground",
        "-ServiceCount",
        "3",
        "-AccountCount",
        "0",
      ],
      { stdio: "ignore" },
    );
    sampler.once("error", reject);
    sampler.once("exit", (value) =>
      value === 0 ? resolve() : reject(new Error("Sampler failed")),
    );
  });
}
const result = {};
const video =
  "(()=>{const v=document.querySelector('video');return v ? {paused:v.paused,time:v.currentTime,ready:v.readyState}:null})()";
try {
  const shell = await connect(profile, "tauri.localhost");
  const { result: shellDocument } = await shell.call("Runtime.evaluate", {
    expression: "document",
  });
  const click = async (selector) =>
    until(async () => {
      const reply = await shell.call("Runtime.callFunctionOn", {
        objectId: shellDocument.objectId,
        functionDeclaration: `function(selector) {
            const button = this.querySelector(selector);
            if (!button) return false;
            button.click();
            return true;
          }`,
        arguments: [{ value: selector }],
        returnByValue: true,
      });
      return reply.result.value;
    }, "Missing fixture control");
  await click(".tiktok-landing[data-service=fixture-tiktok] button");
  const site = await connect(
    path.join(profile, "services", "fixture-tiktok"),
    "www.tiktok.com",
  );
  const playing = await until(async () => {
    const v = await site.evaluate(video);
    return v && !v.paused && v.ready >= 3 && v.time > 0 && v;
  }, "Public signed-out video did not start");
  await sample("tiktok-playing");
  const played = await site.evaluate(video);
  if (played.paused || played.time === playing.time)
    throw new Error("Playback did not advance");
  result.playing = [playing, played];
  await click(".service-rail button[data-service=fixture-spotify]");
  const paused = await until(async () => {
    const v = await site.evaluate(video);
    return v?.paused && v;
  }, "Hidden TikTok did not pause");
  await sample("tiktok-hidden");
  const hidden = await site.evaluate(video);
  if (!hidden.paused || Math.abs(hidden.time - paused.time) > 0.1)
    throw new Error("Hidden video advanced");
  result.hidden = [paused, hidden];
  await click(".service-rail button[data-service=fixture-tiktok]");
  await delay(750);
  result.returned = await site.evaluate(video);
  if (!result.returned?.paused) throw new Error("Video restarted on return");
  await writeFile(
    path.join(output, "playback.json"),
    JSON.stringify(result, null, 2),
  );

  await click(".service-rail button[data-service=fixture-nas]");
  const fixture = await connect(
    path.join(profile, "services", "fixture-nas"),
    "127.0.0.1",
  );
  await click(".service-rail button[data-service=fixture-spotify]");
  let permission = await fixture.evaluate("Notification.permission");
  if (permission === "default")
    permission = await fixture.evaluate("Notification.requestPermission()");
  if (permission !== "granted") {
    result.notification = { permission };
  } else {
    // The Settings window owns its public native submission status command.
    // The test service uses the same public Web Notification API as a site.
    await click(".service-rail button[data-rail-key=settings]");
    const settings = await connect(profile, "tauri.localhost", "section");
    const readPermission =
      "window.__TAURI_INTERNALS__.invoke('get_notification_permission',{serviceId:null}).then(p=>p.lastSendSucceeded ?? null)";
    const previous = await settings.evaluate(readPermission);
    const start = performance.now();
    await fixture.evaluate(
      "void new Notification('Chat+ synthetic fixture',{body:'Timing check',tag:'provider-bench',silent:true})",
    );
    const observedMs = async (check) =>
      until(check, "No fixture event", 5000)
        .then(() => Math.round(performance.now() - start))
        .catch(() => null);
    const [projectionMs, submissionMs] = await Promise.all([
      observedMs(() =>
        shell.evaluate(
          "!!document.querySelector('[data-service=fixture-nas] .rail-unread-marker')",
        ),
      ),
      previous === null
        ? observedMs(() => settings.evaluate(readPermission))
        : null,
    ]);
    result.notification = {
      permission,
      projectionMs,
      submissionMs,
    };
  }
  await writeFile(
    path.join(output, "playback.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
} finally {
  for (const page of sessions) page.close();
}
