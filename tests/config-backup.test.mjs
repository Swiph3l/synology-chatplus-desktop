import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";
import { runInNewContext } from "node:vm";

const bundle = await build({
  entryPoints: ["src/settings/backup.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "backup",
  plugins: [
    {
      name: "local IPC",
      setup(build) {
        build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: "fixture",
          namespace: "mock",
        }));
        build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export const invoke = globalThis.invoke",
        }));
      },
    },
  ],
});
const settle = () => new Promise((resolve) => setImmediate(resolve));
test("backup preview is inert, escapes labels and requires a separate import on a clean draft", async () => {
  const { window, document } = parseHTML("<body><fieldset></fieldset></body>");
  const host = document.querySelector("fieldset");
  const calls = [];
  let available = false,
    reloads = 0;
  const locks = [];
  const preview = {
    expected: { version: 1 },
    accounts: [
      { name: "<img src=x>", url: "https://nas.internal/", reuse: false },
    ],
    removed: ["Old account"],
  };
  const ctx = {
    window,
    document,
    invoke: async (command, args) => {
      calls.push({ command, args });
      return preview;
    },
  };
  runInNewContext(bundle.outputFiles[0].text, ctx);
  ctx.backup.mountBackup(
    host,
    () => available,
    (pending) => locks.push(pending),
    () => reloads++,
  );
  const input = host.querySelector("input");
  const text = JSON.stringify({ configuration: { theme: "dark" } });
  input.files = [{ size: text.length, text: async () => text }];
  input.dispatchEvent(new window.Event("change"));
  await settle();
  assert.deepEqual(
    calls.map((c) => c.command),
    ["preview_configuration"],
  );
  assert.equal(host.querySelectorAll("img").length, 0);
  assert.match(host.querySelector("ul").textContent, /Old account/);
  const apply = host.querySelector("[data-apply]");
  apply.click();
  await settle();
  assert.equal(calls.length, 1);
  available = true;
  apply.click();
  await settle();
  assert.equal(calls[1].command, "import_configuration");
  assert.equal(calls[1].args.text, text);
  assert.equal(calls[1].args.expected, preview.expected);
  assert.deepEqual(locks, [true, false]);
  assert.equal(reloads, 1);
  input.files = [
    {
      size: 262145,
      text: () => {
        throw Error("oversized file was read");
      },
    },
  ];
  input.dispatchEvent(new window.Event("change"));
  await settle();
  assert.equal(calls.length, 2);
  assert.match(host.querySelector('[role="status"]').textContent, /Invalid/);
});
