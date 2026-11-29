import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { parseHTML } from "linkedom";
import { bridgeMessages } from "./helpers/bridge-messages.mjs";

async function load(path) {
  const { outputFiles } = await build({
    entryPoints: [path],
    bundle: true,
    write: false,
    format: "esm",
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
  );
}
const [{ createMessengerAdapter }, { installUnreadAdapter }, html] =
  await Promise.all([
    load("src/theme/providers/messenger.ts"),
    load("src/theme/provider-unread.ts"),
    readFile(
      new URL("./fixtures/messenger-inbox.html", import.meta.url),
      "utf8",
    ),
  ]);

function inbox(visibility = "visible") {
  const { document } = parseHTML(html);
  const events = new EventTarget();
  const observers = [];
  const operations = { documentQueries: 0, geometry: 0 };
  const bridge = bridgeMessages();
  const view = {
    location: new URL("https://www.facebook.com/messages/"),
    navigator: { onLine: true },
    MutationObserver: class {
      targets = new Map();
      constructor(notify) {
        this.notify = notify;
        observers.push(this);
      }
      observe(target, options) {
        this.targets.set(target, options);
      }
      disconnect() {
        this.targets.clear();
      }
    },
    getComputedStyle(element) {
      return {
        display: element.style?.display || "block",
        visibility: element.style?.visibility || "visible",
      };
    },
    chrome: { webview: { postMessage: bridge.postMessage } },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  Object.defineProperty(document, "defaultView", { value: view });
  Object.defineProperty(document, "visibilityState", { value: visibility });
  Object.defineProperty(document, "cookie", {
    get() {
      throw new Error("private session data");
    },
  });
  Object.defineProperty(document, "title", {
    get() {
      throw new Error("Facebook-wide title");
    },
  });
  document.hasFocus = () => true;
  for (const element of document.querySelectorAll("*"))
    element.getBoundingClientRect = () => {
      operations.geometry++;
      return { width: 10, height: 10 };
    };
  const query = document.querySelector.bind(document);
  document.querySelector = (...args) => {
    operations.documentQueries++;
    return query(...args);
  };
  const adapter = createMessengerAdapter(document);
  return { document, view, adapter, events, observers, operations, ...bridge };
}
const flush = () => new Promise((resolve) => queueMicrotask(resolve));

test("Messenger reports binary activity only for a visible, explicitly marked inbox thread", () => {
  const { document, adapter, view } = inbox();
  const group = document.querySelector("#group");
  const status = group.querySelector('[role="status"]');
  const muted = document.querySelector("#muted");
  assert.deepEqual(adapter.snapshot(), {
    hasUnread: true,
    count: null,
    conversations: [],
    currentConversation: null,
  });
  for (const url of [
    "https://www.facebook.com/login.php",
    "https://www.facebook.com/",
    "https://www.facebook.com/messages-other",
    "https://accounts.google.com/messages",
    "https://www.facebook.com:8443/messages/",
  ]) {
    view.location = new URL(url);
    assert.equal(adapter.snapshot().hasUnread, null, url);
  }
  view.location = new URL("https://www.facebook.com/messages/e2ee/t/42/");
  status.setAttribute("aria-label", "Unsupported label");
  assert.equal(
    adapter.snapshot().hasUnread,
    null,
    "muted chat, account badge and mark-unread action cannot qualify",
  );
  muted.querySelector('[aria-label="Notifications muted"]').remove();
  assert.equal(adapter.snapshot().hasUnread, true);
  muted.setAttribute("hidden", "");
  assert.equal(adapter.snapshot().hasUnread, null);
  status.setAttribute("aria-label", "Unread");
  group.querySelector("a").setAttribute("href", "/watch/");
  assert.equal(adapter.snapshot().hasUnread, null);
  group.setAttribute("data-testid", "unknown-markup");
  group.querySelector("a").setAttribute("href", "/messages/t/42/");
  assert.equal(adapter.snapshot().hasUnread, null);
  assert.equal(adapter.providerUnreadZero(), false);
});

test("bursts, other-device row changes, list replacement and reconnect share one instance-scoped unread stream", async () => {
  const a = inbox(),
    b = inbox();
  b.document.querySelector("#group").remove();
  const dispose = installUnreadAdapter(a.adapter, a.document, a.view);
  const disposeB = installUnreadAdapter(b.adapter, b.document, b.view);
  await flush();
  assert.deepEqual(
    a.messages.map((x) => x.hasUnread),
    [true],
  );
  assert.deepEqual(
    b.messages.map((x) => x.hasUnread),
    [null],
  );
  const [observer] = a.observers;
  const grid = a.document.querySelector('[role="grid"]');
  assert.deepEqual(
    [...observer.targets]
      .filter(([, opts]) => opts.subtree)
      .map(([element]) => element),
    [grid],
  );
  const status = a.document.querySelector('#group [role="status"]');
  for (let i = 0; i < 20; i++)
    observer.notify([
      { type: "attributes", attributeName: "aria-label", target: status },
    ]);
  await flush();
  assert.equal(
    a.messages.length,
    1,
    "identical observations produce no duplicate unread packets or toasts",
  );
  status.removeAttribute("aria-label");
  observer.notify([
    { type: "attributes", attributeName: "aria-label", target: status },
  ]);
  await flush();
  assert.equal(a.messages.at(-1).hasUnread, null);
  assert.equal(a.messages.at(-1).acknowledgement, null);
  const replacement = grid.cloneNode(true);
  grid.replaceWith(replacement);
  a.events.dispatchEvent(new Event("pageshow"));
  assert.ok(observer.targets.has(replacement));
  assert.ok(!observer.targets.has(grid));
  const restored = replacement.querySelector('#group [role="status"]');
  restored.getBoundingClientRect = () => ({ width: 10, height: 10 });
  restored.setAttribute("aria-label", "Unread");
  a.events.dispatchEvent(new Event("online"));
  await flush();
  assert.deepEqual(
    a.messages.map((x) => x.hasUnread),
    [true, null, true],
  );
  assert.deepEqual(
    b.messages.map((x) => x.hasUnread),
    [null],
  );
  a.view.location = new URL("https://www.facebook.com/login.php");
  a.events.dispatchEvent(new Event("popstate"));
  await flush();
  assert.equal(a.messages.at(-1).hasUnread, null);
  assert.equal(observer.targets.size, 0);
  const before = a.messages.length;
  dispose();
  disposeB();
  observer.notify([{ target: replacement }]);
  a.events.dispatchEvent(new Event("pageshow"));
  await flush();
  assert.equal(a.messages.length, before);
});

test("focused presentation keeps account, dialog and provider controls available", () => {
  const a = inbox();
  const stop = a.adapter.observe(() => {});
  const style = a.document.querySelector("head style");
  const hiddenLinks = () =>
    [...a.document.querySelectorAll(style.textContent.split("{")[0])].map((a) =>
      a.getAttribute("href"),
    );
  const navigation = a.document.querySelector("header nav");
  for (const href of [
    "/marketplace/",
    "/gaming/",
    "/groups/",
    "/messages/marketplace/t/42",
    "/watch/42",
    "/checkpoint/",
  ]) {
    const link = a.document.createElement("a");
    link.setAttribute("href", href);
    navigation.append(link);
  }
  assert.deepEqual(hiddenLinks(), [
    "/watch/",
    "/marketplace/",
    "/gaming/",
    "/groups/",
  ]);
  const dialog = a.document.createElement("section");
  dialog.setAttribute("role", "dialog");
  a.document.body.append(dialog);
  assert.deepEqual(hiddenLinks(), []);
  stop();
  assert.equal(a.document.querySelector("head style"), null);
});

test("offline cached rows, malformed routes and credentials never qualify as current evidence", async () => {
  const a = inbox();
  const link = a.document.querySelector("#group a");
  for (const href of [
    "/t/42/",
    "https://www.facebook.com/messages/t/42/?ref=test",
    "/messages/requests/t/42",
    "/messages/marketplace/t/42",
  ]) {
    link.setAttribute("href", href);
    assert.equal(a.adapter.snapshot().hasUnread, true, href);
  }
  for (const href of [
    "https://other.invalid/messages/t/42",
    "https://info@www.facebook.com/messages/t/42",
    "/t/42/extra",
    "/messages/t/nope",
  ]) {
    link.setAttribute("href", href);
    assert.equal(a.adapter.snapshot().hasUnread, null, href);
  }
  link.setAttribute("href", "/t/42");
  a.view.location = new URL("https://www.facebook.com/t/42");
  const stop = installUnreadAdapter(a.adapter, a.document, a.view);
  await flush();
  a.view.navigator.onLine = false;
  a.events.dispatchEvent(new Event("offline"));
  await flush();
  assert.deepEqual(
    a.messages.map((x) => x.hasUnread),
    [true, null],
  );
  assert.equal(a.observers[0].targets.size, 0);
  a.view.navigator.onLine = true;
  a.events.dispatchEvent(new Event("online"));
  await flush();
  assert.deepEqual(
    a.messages.map((x) => x.hasUnread),
    [true, null, true],
  );
  stop();
});

test("legacy History navigation discovers a late hidden Messages grid without rescanning for unrelated mutations", async () => {
  const a = inbox("hidden");
  const grid = a.document.querySelector('[role="grid"]');
  grid.remove();
  a.view.location = new URL("https://www.facebook.com/login.php");
  const navigate = function (state, title, url) {
    assert.equal(this, a.view.history);
    a.view.location = new URL(url, a.view.location);
  };
  const initialHistory = { pushState: navigate, replaceState: navigate };
  a.view.history = Object.create(initialHistory);
  const stop = installUnreadAdapter(a.adapter, a.document, a.view);
  assert.equal(a.observers[0].targets.size, 0);
  a.view.history.replaceState({}, "", "/messages");
  await flush();
  assert.ok(a.observers[0].targets.has(a.document));
  const container = a.document.querySelector("main");
  const before = { ...a.operations };
  for (let i = 0; i < 100; i++) {
    const branch = a.document.createElement("div");
    branch.innerHTML = '<div role="grid"><span role="status"></span></div>';
    container.append(branch);
    a.observers[0].notify([
      {
        type: "childList",
        addedNodes: [branch],
        removedNodes: [],
        target: container,
      },
    ]);
    await flush();
  }
  assert.deepEqual(a.operations, before);
  assert.deepEqual(
    a.messages.map((x) => x.hasUnread),
    [null],
  );
  a.document.querySelector("aside").append(grid);
  a.observers[0].notify([{ type: "childList", addedNodes: [grid] }]);
  await flush();
  assert.ok(a.observers[0].targets.has(grid));
  assert.deepEqual(
    a.messages.map((x) => x.hasUnread),
    [null, true],
  );
  const unmarked = a.document.createElement("div");
  unmarked.setAttribute("data-testid", "mwthreadlist-item");
  grid.append(unmarked);
  const bound = { ...a.operations };
  for (let i = 0; i < 100; i++) {
    const span = a.document.createElement("span");
    unmarked.append(span);
    a.observers[0].notify([
      {
        type: "childList",
        addedNodes: [span],
        removedNodes: [],
        target: unmarked,
      },
    ]);
    await flush();
  }
  assert.deepEqual(a.operations, bound);
  assert.equal(a.messages.length, 2);
  a.view.history.pushState(null, "", "/login.php");
  await flush();
  assert.equal(a.observers[0].targets.size, 0);
  stop();
  assert.equal(Object.hasOwn(a.view.history, "pushState"), false);
  assert.equal(Object.hasOwn(a.view.history, "replaceState"), false);
});
