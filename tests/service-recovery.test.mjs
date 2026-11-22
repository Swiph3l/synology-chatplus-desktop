import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const script = await build({
  entryPoints: ["src/ui/service-recovery.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "monitor",
  plugins: [
    {
      name: "local-command",
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: "core",
          namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            "export const invoke = async command => globalThis.calls.push(command)",
        }));
      },
    },
  ],
});

test("the shell signals one network return per offline period and releases its listeners", () => {
  for (const initiallyOnline of [true, false]) {
    const window = new EventTarget();
    window.navigator = { onLine: initiallyOnline };
    const calls = [];
    const context = { calls, window };
    runInNewContext(script.outputFiles[0].text, context);
    context.monitor.observeNetworkRecovery();
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    assert.deepEqual(calls, initiallyOnline ? [] : ["network_restored"]);
    calls.length = 0;
    window.dispatchEvent(
      Object.assign(new Event("pagehide"), { persisted: true }),
    );
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    assert.deepEqual(calls, ["network_restored"]);
  }
});
