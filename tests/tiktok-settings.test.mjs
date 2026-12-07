import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { build } from "esbuild";
import {
  servicesDom,
  dispatch,
  setServiceField,
  applyServiceDialog,
} from "./helpers/services-dom.mjs";

async function bundle(entry, globalName) {
  const result = await build({
    entryPoints: [entry],
    globalName,
    bundle: true,
    write: false,
    format: "iife",
  });
  return result.outputFiles[0].text;
}
const [editorCode, landingCode] = await Promise.all([
  bundle("src/settings/services.ts", "editor"),
  bundle("src/ui/tiktok-landing.ts", "landing"),
]);
const messages = "https://www.tiktok.com/messages";
const feed = "https://www.tiktok.com/";
function fixture() {
  const { window, document } = parseHTML(
    '<html><body><main></main><button id="add-service"></button></body></html>',
  );
  const dom = servicesDom(window, document);
  const context = {
    window,
    document,
    URL,
    structuredClone,
    AbortController,
    crypto: { randomUUID: () => "fixture", getRandomValues: (v) => v.fill(1) },
    ...dom,
  };
  const main = document.querySelector("main");
  return { window, document, context, main };
}
function service(id, url) {
  return {
    id,
    name: id,
    url,
    provider: "tiktok",
    enabled: true,
    notifications: false,
    tiktokExperimental: true,
  };
}

test("TikTok creation requires an explicit opt-in and saves Messages on demand", () => {
  const f = fixture();
  runInNewContext(editorCode, f.context);
  const services = [];
  const editor = f.context.editor.serviceEditor(f.main, services, () => {});
  editor.add("tiktok");
  const field = (name) => f.document.getElementById("service-dialog-" + name);
  assert.equal(field("tiktokExperimental").checked, false);
  assert.equal(field("notifications").disabled, true);
  assert.equal(field("pauseBackgroundVideo").checked, true);
  applyServiceDialog(f);
  const draft = services[0];
  assert.equal(draft.enabled, false);
  assert.equal(draft.url, messages);
  assert.equal(draft.loadOnDemand, true);
  assert.equal(draft.pauseBackgroundVideo, true);
  assert.equal(draft.notifications, false);
});

test("TikTok saves mode and background pause per account", () => {
  const f = fixture();
  const accounts = [service("one", messages), service("two", messages)];
  runInNewContext(editorCode, f.context);
  const editor = f.context.editor.serviceEditor(f.main, accounts, () => {});
  editor.edit("two");
  const mode = f.document.getElementById("service-dialog-tiktok-mode");
  assert.equal(mode.options.length, 2);
  mode.options[1].selected = true;
  dispatch(f.window, mode, "change");
  setServiceField(f, "pauseBackgroundVideo", false);
  applyServiceDialog(f);
  assert.deepEqual(accounts[0], service("one", messages));
  assert.equal(accounts[1].url, feed);
  assert.equal(accounts[1].pauseBackgroundVideo, false);
  assert.equal(accounts[1].loadOnDemand, true);
  editor.edit("two");
  assert.equal(
    f.document.getElementById("service-dialog-pauseBackgroundVideo").checked,
    false,
  );
  setServiceField(f, "tiktokExperimental", false);
  applyServiceDialog(f);
  assert.equal(accounts[1].enabled, false);
});

test("TikTok landing opens only the selected account after a user click", async () => {
  const f = fixture();
  const calls = [];
  f.window.__TAURI_INTERNALS__ = {
    invoke: async (name, args) => calls.push([name, args.id]),
  };
  runInNewContext(landingCode, f.context);
  const render = (s) =>
    f.context.landing.renderTikTokLanding(f.main, s, assert.fail);
  render(service("one", messages));
  const old = f.main.querySelector("button");
  render(service("two", feed));
  const open = f.main.querySelector("button");
  assert.match(f.main.querySelector("p").textContent, /Full TikTok/i);
  assert.deepEqual(calls, []);
  old.click();
  open.click();
  open.click();
  await Promise.resolve();
  assert.deepEqual(calls, [["activate_service", "two"]]);
  render(undefined);
  assert.equal(f.main.querySelector("button"), null);
});
