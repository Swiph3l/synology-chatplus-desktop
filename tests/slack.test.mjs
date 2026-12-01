import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";

const { outputFiles } = await build({
  entryPoints: ["src/theme/providers/slack.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { createSlackAdapter } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

test("Slack reports visible unmuted client sidebar activity without deriving counts or read acknowledgements", () => {
  const { document } = parseHTML(
    '<html><body><aside class="p-channel_sidebar"><div id="dm" class="p-channel_sidebar__channel--unread"><span class="p-channel_sidebar__badge">4</span></div></aside><main class="p-channel_sidebar__channel--unread"></main></body></html>',
  );
  const view = {
    location: new URL("https://app.slack.com/client/example"),
    navigator: { onLine: true },
    getComputedStyle: () => ({}),
  };
  Object.defineProperty(document, "defaultView", { value: view });
  const dm = document.getElementById("dm");
  dm.getBoundingClientRect = () => ({ width: 100, height: 24 });
  const adapter = createSlackAdapter(document);
  const unread = { hasUnread: true, count: null };
  const unknown = { hasUnread: null, count: null };
  assert.deepEqual(adapter.snapshot(), unread);
  dm.classList.add("p-channel_sidebar__channel--muted");
  assert.deepEqual(adapter.snapshot(), unknown);
  dm.classList.remove("p-channel_sidebar__channel--muted");
  dm.parentElement.hidden = true;
  assert.deepEqual(adapter.snapshot(), unknown);
  dm.parentElement.hidden = false;
  for (const url of [
    "https://app.slack.com/signin",
    "https://team.slack.com/client/example",
    "https://app.slack.com.example/client/example",
  ]) {
    view.location = new URL(url);
    assert.deepEqual(adapter.snapshot(), unknown);
  }
  view.location = new URL("https://app.slack.com/client/example");
  view.navigator.onLine = false;
  assert.deepEqual(adapter.snapshot(), unknown);
  view.navigator.onLine = true;
  dm.remove();
  assert.deepEqual(adapter.snapshot(), unknown);
  assert.equal(adapter.readContext(), null);
  assert.equal(adapter.isViewingNotification({ tag: "sample" }), false);
});

test("Slack detaches sidebar observation on route exit and disposal", () => {
  const { document } = parseHTML(
    '<html><body><aside class="p-channel_sidebar"></aside><main></main></body></html>',
  );
  const events = new EventTarget();
  let callback;
  const targets = new Set();
  const view = {
    location: new URL("https://app.slack.com/client/example"),
    MutationObserver: class {
      constructor(fn) {
        callback = fn;
      }
      observe(node) {
        targets.add(node);
      }
      disconnect() {
        targets.clear();
      }
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  Object.defineProperty(document, "defaultView", { value: view });
  let changes = 0;
  const stop = createSlackAdapter(document).observe(() => changes++);
  assert.equal(targets.has(document.querySelector("aside")), true);
  assert.equal(targets.has(document.querySelector("main")), false);
  view.location = new URL("https://app.slack.com/workspace-signin");
  events.dispatchEvent(new Event("popstate"));
  assert.equal(targets.size, 0);
  stop();
  const baseline = changes;
  callback([]);
  events.dispatchEvent(new Event("pageshow"));
  assert.equal(changes, baseline);
});
