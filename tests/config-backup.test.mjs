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

function exportFixture() {
  const { window, document } = parseHTML("<body><fieldset></fieldset></body>");
  const host = document.querySelector("fieldset");
  const pending = [];
  const revoked = [];
  let created = 0;
  const ctx = {
    window,
    document,
    Blob,
    URL: {
      createObjectURL: () => "blob:export-" + ++created,
      revokeObjectURL: (url) => revoked.push(url),
    },
    invoke(command) {
      assert.equal(command, "export_configuration");
      const request = Promise.withResolvers();
      pending.push(request);
      return request.promise;
    },
  };
  runInNewContext(bundle.outputFiles[0].text, ctx);
  ctx.backup.mountBackup(
    host,
    () => true,
    () => {},
    () => {},
  );
  return {
    window,
    revoked,
    link: host.querySelector("[data-download]"),
    status: host.querySelector('[role="status"]'),
    start() {
      host.querySelector("[data-export]").click();
      return pending.at(-1);
    },
  };
}

test("a failed new export cannot offer the previous configuration", async () => {
  const f = exportFixture();
  f.start().resolve({ version: 2 });
  await settle();
  assert.equal(f.link.hidden, false);
  const previous = f.link.href;
  const retry = f.start();
  assert.equal(f.link.hidden, true);
  assert.equal(f.link.hasAttribute("href"), false);
  assert.deepEqual(f.revoked, [previous]);
  retry.reject(new Error("Export failed"));
  await settle();
  assert.ok(f.status.textContent);
  assert.equal(f.link.hidden, true);
});

test("only the latest export may create a download or update status before pagehide", async () => {
  const f = exportFixture();
  const older = f.start();
  const unsuccessful = f.start();
  f.start().resolve({ version: 2 });
  await settle();
  const current = f.link.href;
  assert.ok(current);
  older.resolve({ version: 1 });
  unsuccessful.reject(new Error("Old error"));
  await settle();
  assert.equal(f.link.href, current);
  assert.equal(f.status.textContent, "");
  const pending = f.start();
  f.window.dispatchEvent(new f.window.Event("pagehide"));
  pending.resolve({ version: 2 });
  await settle();
  assert.deepEqual(f.revoked, [current]);
  assert.equal(f.link.hidden, true);
  assert.equal(f.link.hasAttribute("href"), false);
});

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
