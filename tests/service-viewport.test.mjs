import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/ui/service-viewport.ts"],
  bundle: true,
  format: "iife",
  globalName: "layout",
  write: false,
  plugins: [
    {
      name: "local-ipc",
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: "core",
          namespace: "mock",
        }));
        builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents:
            "export const invoke = (...args) => globalThis.send(...args)",
        }));
      },
    },
  ],
});

function fixture() {
  const shell = { width: 1280, height: 680 };
  const chrome = { left: 56, top: 0, right: 0, bottom: 30 };
  const rect = (left, top, right, bottom) => ({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  });
  let resize,
    hide,
    disconnects = 0;
  const requests = [];
  const context = {
    ResizeObserver: class {
      constructor(notify) {
        resize = notify;
      }
      observe() {}
      disconnect() {
        disconnects++;
      }
    },
    window: {
      addEventListener(event, callback) {
        assert.equal(event, "pagehide");
        hide = callback;
      },
    },
    send(command, { insets }) {
      assert.equal(command, "sync_service_viewport");
      const request = Promise.withResolvers();
      requests.push({ ...request, insets: { ...insets } });
      return request.promise;
    },
  };
  runInNewContext(bundle.outputFiles[0].text, context);
  context.layout.observeServiceViewport(
    { getBoundingClientRect: () => rect(0, 0, shell.width, shell.height) },
    {
      getBoundingClientRect: () =>
        rect(
          chrome.left,
          chrome.top,
          shell.width - chrome.right,
          shell.height - chrome.bottom,
        ),
    },
  );
  return {
    shell,
    chrome,
    resize,
    requests,
    hide,
    disconnects: () => disconnects,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("startup and maximize use live client dimensions and send only chrome changes", async () => {
  const { shell, chrome, resize, requests } = fixture();
  resize();
  shell.width = 1920;
  shell.height = 1080;
  resize();
  requests[0].resolve();
  await settle();
  assert.deepEqual(
    requests.map((r) => r.insets),
    [chrome],
  );
  // Several rail, footer and panel changes while IPC is in flight.
  chrome.left = 100;
  resize();
  chrome.left = 180;
  resize();
  chrome.bottom = 0;
  chrome.right = 300;
  resize();
  assert.equal(requests.length, 2);
  requests[1].resolve();
  await settle();
  assert.deepEqual(requests[2].insets, chrome);
  requests[2].resolve();
  await settle();
  resize();
  assert.equal(requests.length, 3);
});

test("minimize, restore, failed IPC and page disposal", async () => {
  const { shell, chrome, resize, requests, hide, disconnects } = fixture();
  shell.height = 0;
  resize();
  assert.equal(requests.length, 0);
  shell.height = 700;
  resize();
  requests[0].reject(new Error("restoring"));
  await settle();
  resize();
  assert.equal(requests.length, 2);
  hide({ persisted: true });
  assert.equal(disconnects(), 0);
  chrome.bottom = 10;
  resize();
  hide({ persisted: false });
  requests[1].resolve();
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(disconnects(), 1);
});
