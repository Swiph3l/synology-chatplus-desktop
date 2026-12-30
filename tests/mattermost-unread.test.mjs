import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { bridgeMessages } from "./helpers/bridge-messages.mjs";

const built = await build({
  stdin: {
    contents: `export { createMattermostAdapter } from "./src/theme/providers/mattermost";
      export { installUnreadAdapter } from "./src/theme/provider-unread";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "iife",
  globalName: "mattermostUnread",
});

const post = "a".repeat(26);
const nextPost = "b".repeat(26);
const navigation = await readFile(
  new URL("./fixtures/mattermost-navigation.html", import.meta.url),
  "utf8",
);
const settle = () => new Promise(setImmediate);

function fixtureClock() {
  let now = 0;
  let serial = 0;
  const timers = new Map();
  return {
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    setTimeout(callback, delay) {
      const id = ++serial;
      timers.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pause(ms) {
      now += ms;
    },
    async advance(ms) {
      // A verifier Promise schedules the retry in its continuation. Flush that
      // work before advancing timers, regardless of the host runner's load.
      await settle();
      const until = now + ms;
      for (;;) {
        const next = [...timers]
          .filter(([, timer]) => timer.at <= until)
          .sort(
            ([firstId, first], [secondId, second]) =>
              first.at - second.at || firstId - secondId,
          )[0];
        if (!next) break;
        const [id, timer] = next;
        now = Math.max(now, timer.at);
        timers.delete(id);
        timer.callback();
        await settle();
      }
      now = until;
      await settle();
    },
  };
}

function fixture({
  configured = "https://chat.example.test/mm/",
  path = "/mm/team/channels/town-square",
  timeout = 1000,
  sidebar = false,
} = {}) {
  const clock = fixtureClock();
  const { document, window: dom } = parseHTML(`<html><body>
    ${sidebar ? navigation : ""}
    <header><button id="header">Channel header</button></header>
    <div id="postListContent"><div id="postListScrollContainer">
      <div data-testid="postView" id="post_${post}"><div id="message-body">Example message</div></div>
    </div></div>
    <form id="create_post"><textarea id="post_textbox"></textarea></form>
    <button id="overlay">Overlay</button>
  </body></html>`);
  let focused = true;
  let visibility = "visible";
  let covered = false;
  const calls = [];
  const fetchCalls = [];
  const observers = new Set();
  class MutationObserver {
    constructor(callback) {
      this.queued = [];
      this.native = new dom.MutationObserver((records) =>
        callback(records, this),
      );
      observers.add(this);
    }
    observe(...args) {
      this.native.observe(...args);
    }
    takeRecords() {
      return [...this.native.takeRecords(), ...this.queued.splice(0)];
    }
    disconnect() {
      this.native.disconnect();
      this.queued.length = 0;
      observers.delete(this);
    }
  }
  const host = Object.assign(new EventTarget(), {
    __chatplusServiceBase: configured,
    navigator: { onLine: true },
    location: {
      origin: "https://chat.example.test",
      pathname: path,
      href: `https://chat.example.test${path}`,
    },
    MutationObserver,
    getComputedStyle: (node) => ({
      display: node.style.display || "block",
      visibility: node.style.visibility || "visible",
    }),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    fetch: async (...args) => {
      fetchCalls.push(args);
      throw new Error("The injected verifier must own all transport.");
    },
  });
  Object.defineProperties(document, {
    defaultView: { value: host },
    hasFocus: { value: () => focused },
    visibilityState: { get: () => visibility },
  });
  const bounds = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 400,
    bottom: 300,
    width: 400,
    height: 300,
  };
  dom.HTMLElement.prototype.getBoundingClientRect = () => bounds;
  document.elementFromPoint = () =>
    document.getElementById(covered ? "overlay" : "message-body");
  const bridge = bridgeMessages();
  host.chrome = { webview: { postMessage: bridge.postMessage } };
  const context = {
    crypto: { randomUUID },
    URL,
    Date: clock.Date,
    AbortController,
    Event: dom.Event,
    KeyboardEvent: class {},
    queueMicrotask,
  };
  runInNewContext(built.outputFiles[0].text, context);
  const adapter = context.mattermostUnread.createMattermostAdapter(document, {
    verifyReadZero(options) {
      let resolve, reject;
      const result = new Promise((done, fail) => {
        resolve = done;
        reject = fail;
      });
      // Swiph3l: Deliberately ignore abort in the stub: stale successful replies
      // must be rejected by the real adapter even when transport cannot cancel.
      calls.push({ ...options, resolve, reject });
      return result;
    },
    retryDelayMs: 1,
    requestTimeoutMs: timeout,
  });
  const stop = context.mattermostUnread.installUnreadAdapter(
    adapter,
    document,
    host,
  );
  return {
    document,
    host,
    adapter,
    calls,
    fetchCalls,
    messages: bridge.messages,
    diagnostics: bridge.diagnostics,
    advance: clock.advance,
    pause: clock.pause,
    recordMutation(record) {
      for (const observer of observers) observer.queued.push(record);
    },
    foreground(value = true, generation = 7, incoming = 1) {
      host.__chatplusSetForeground(value, generation, incoming);
    },
    gesture(id = "message-body", { trusted = true, type = "click" } = {}) {
      const event = new dom.Event(type, { bubbles: true });
      Object.defineProperty(event, "isTrusted", { value: trusted });
      document.getElementById(id).dispatchEvent(event);
    },
    focus(value) {
      focused = value;
      host.dispatchEvent(new Event(value ? "focus" : "blur"));
    },
    visibility(value) {
      visibility = value;
      document.dispatchEvent(new dom.Event("visibilitychange"));
    },
    cover(value = true) {
      covered = value;
      document.dispatchEvent(new dom.Event("scroll"));
    },
    route(value) {
      host.location.pathname = value;
      host.location.href = `https://chat.example.test${value}`;
      host.dispatchEvent(new Event("popstate"));
    },
    stop,
    async dispose() {
      stop();
      for (const call of calls) call.resolve(null);
      await settle();
    },
  };
}

function assertNoRead(f) {
  assert.equal(f.adapter.snapshot().hasUnread, null);
  assert.equal(f.adapter.providerUnreadZero(), false);
  assert.ok(f.messages.every((event) => event.acknowledgement === null));
  assert.ok(f.messages.every((event) => event.readScope !== "provider-zero"));
}

for (const [target, type] of [
  ["message-body", "click"],
  ["post_textbox", "input"],
]) {
  test(`Mattermost ${target}: trusted input and server zero acknowledge only the current native generation`, async (t) => {
    const f = fixture();
    t.after(() => f.dispose());
    f.foreground();
    await settle();
    assertNoRead(f);
    f.gesture(target, { type });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].base.href, "https://chat.example.test/mm/");
    assert.equal(f.calls[0].signal.aborted, false);
    assert.equal(typeof f.calls[0].fetch, "function");
    assert.equal(
      f.fetchCalls.length,
      0,
      "the adapter delegates read-only transport",
    );
    await settle();
    assertNoRead(f);
    f.calls[0].resolve(true);
    await settle();
    const read = f.messages.at(-1);
    assert.equal(read.source, "mattermost-dom");
    assert.equal(read.hasUnread, false);
    assert.equal(read.acknowledgement, 7);
    assert.equal(read.readScope, "provider-zero");
    assert.deepEqual(read.readArrivals, [1]);
    assert.equal(
      f.adapter.isViewingNotification({ tag: "legacy message text" }),
      false,
    );
  });
}

test("Mattermost focus, header, synthetic input and initial pre-arrival input never start metadata requests", async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  f.foreground(true, 7, 0);
  await settle();
  f.gesture();
  f.gesture("post_textbox", { type: "input" });
  assert.equal(
    f.calls.length,
    0,
    "no initial notification means no metadata polling",
  );
  f.foreground(true, 8, 1);
  f.focus(false);
  f.focus(true);
  f.gesture("header");
  f.gesture("message-body", { trusted: false });
  f.gesture("post_textbox", { trusted: false, type: "input" });
  await f.advance(5);
  assert.equal(f.calls.length, 0);
  assertNoRead(f);
});

test("Mattermost duplicate input shares one pending query and failed/unknown metadata never becomes zero", async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  f.foreground();
  f.gesture();
  f.gesture("post_textbox", { type: "input" });
  assert.equal(f.calls.length, 1);
  f.calls[0].resolve(null);
  await f.advance(1);
  assert.equal(
    f.calls.length,
    2,
    "only one bounded retry belongs to the original gesture",
  );
  assertNoRead(f);
  f.calls[1].reject(new Error("metadata unavailable"));
  await settle();
  assertNoRead(f);
});

test("Mattermost request timeout cannot turn a late successful reply into a read", async (t) => {
  const f = fixture({ timeout: 5 });
  t.after(() => f.dispose());
  f.foreground();
  f.gesture();
  await f.advance(4);
  assert.equal(f.calls[0].signal.aborted, false);
  await f.advance(1);
  assert.equal(f.calls[0].signal.aborted, true);
  assertNoRead(f);
  f.calls[0].resolve(true);
  await settle();
  assertNoRead(f);
});

test("Mattermost server zero cannot be reused for a newer arrival without fresh input and metadata", async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  f.foreground();
  f.gesture();
  f.calls[0].resolve(true);
  await settle();
  assert.equal(f.messages.at(-1).acknowledgement, 7);
  f.host.__chatplusAcceptRead([1], 1);
  await settle();
  const previous = f.messages.length;
  f.foreground(true, 8, 2);
  await settle();
  assert.equal(f.adapter.snapshot().hasUnread, null);
  assert.equal(f.adapter.providerUnreadZero(), false);
  assert.equal(
    f.calls.length,
    1,
    "a new arrival itself cannot start metadata polling",
  );
  assert.ok(
    f.messages.slice(previous).every((event) => event.acknowledgement === null),
  );
  f.gesture();
  assert.equal(f.calls.length, 2);
  f.calls[1].resolve(true);
  await settle();
  assert.equal(f.messages.at(-1).acknowledgement, 8);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
});

test("Mattermost full native read stops further metadata requests until a new arrival", async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  f.foreground();
  f.gesture();
  f.calls[0].resolve(true);
  await settle();
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  f.host.__chatplusAcceptRead([1], 1);
  await settle();
  assert.equal(
    f.adapter.snapshot().hasUnread,
    null,
    "native acceptance consumes the zero receipt",
  );
  const previous = f.messages.length;
  f.gesture();
  f.gesture("post_textbox", { type: "input" });
  await f.advance(5);
  assert.equal(
    f.calls.length,
    1,
    "read-through input cannot poll the server again",
  );
  assert.ok(
    f.messages.slice(previous).every((event) => event.acknowledgement === null),
  );
});

test("Mattermost partial out-of-order acceptance preserves the earlier pending read", async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  f.foreground(true, 7, 1);
  f.foreground(true, 8, 2);
  f.gesture();
  f.calls[0].resolve(true);
  await settle();
  assert.deepEqual(f.messages.at(-1).readArrivals, [1, 2]);
  f.host.__chatplusAcceptRead([2]);
  await settle();
  assert.equal(f.adapter.providerUnreadZero(), true);
  f.gesture();
  await settle();
  assert.equal(
    f.calls.length,
    1,
    "fresh input within the receipt TTL shares its bounded query",
  );
  f.host.__chatplusCompleteArrival(1);
  await settle();
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  f.host.__chatplusAcceptRead([1], 2);
  await settle();
  assert.equal(f.adapter.providerUnreadZero(), false);
  f.gesture();
  assert.equal(
    f.calls.length,
    1,
    "only native's full boundary stops further queries",
  );
});

test("Mattermost read diagnostics contain only fixed outcomes and generation", async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  f.foreground();
  f.gesture();
  f.calls[0].resolve(null);
  // Model a loaded CI runner pausing before the verifier's continuation creates
  // its retry. Wall-clock sleeps can resume the test before that retry exists.
  f.pause(25);
  await f.advance(0);
  assert.equal(f.calls.length, 1, "retry waits for its own timer");
  await f.advance(1);
  assert.equal(f.calls.length, 2, "retry is ready before resolving its reply");
  f.calls[1].resolve(true);
  await settle();
  assert.deepEqual(
    f.diagnostics.filter((row) => row.event === "read-state-checked"),
    [
      {
        chatplusUnreadDiagnostic: 1,
        source: "mattermost-dom",
        event: "read-state-checked",
        reason: "unverified-zero",
        generation: 7,
      },
      {
        chatplusUnreadDiagnostic: 1,
        source: "mattermost-dom",
        event: "read-state-checked",
        reason: "verified-zero",
        generation: 7,
      },
    ],
  );
});

for (const [name, invalidate] of [
  ["blur", (f) => f.focus(false)],
  ["hidden document", (f) => f.visibility("hidden")],
  ["native generation", (f) => f.foreground(true, 8, 1)],
  ["new arrival", (f) => f.foreground(true, 7, 2)],
  [
    "route ABA",
    (f) => {
      f.route("/mm/team/channels/other");
      f.route("/mm/team/channels/town-square");
    },
  ],
  ["overlay", (f) => f.cover()],
  ["unmount", (f) => f.document.getElementById("postListContent").remove()],
  [
    "new rendered post",
    (f) =>
      (f.document.querySelector('[data-testid="postView"]').id =
        `post_${nextPost}`),
  ],
  [
    "same-post content edit",
    (f) => {
      const target = f.document.getElementById("message-body");
      const removedNodes = [...target.childNodes];
      target.textContent = "Edited message";
      // Swiph3l: Linkedom attributes this childList to Document. Queue the
      // browser-specified parent record only for takeRecords(), preserving the
      // observer-lag race: the async receipt must drain pending DOM changes.
      f.recordMutation({
        type: "childList",
        target,
        addedNodes: [...target.childNodes],
        removedNodes,
      });
    },
  ],
  [
    "pane detach/reinsert ABA",
    (f) => {
      const root = f.document.getElementById("postListContent");
      const parent = root.parentElement;
      root.remove();
      parent.append(root);
    },
  ],
]) {
  test(`Mattermost discards pending server zero after ${name}`, async (t) => {
    const f = fixture();
    t.after(() => f.dispose());
    f.foreground();
    f.gesture();
    assert.equal(f.calls.length, 1);
    invalidate(f);
    // The verification result may arrive before MutationObserver delivery.
    f.calls[0].resolve(true);
    await settle();
    assertNoRead(f);
    assert.equal(
      f.calls.length,
      1,
      "invalidated replies cannot schedule background retries",
    );
  });
}

for (const [name, options, breakScope] of [
  ["origin mismatch", { configured: "https://other.example.test/mm/" }],
  [
    "configured URL credentials",
    { configured: "https://user@chat.example.test/mm/" },
  ],
  [
    "configured URL query",
    { configured: "https://chat.example.test/mm/?token=example" },
  ],
  [
    "outside configured subpath",
    { path: "/another/team/channels/town-square" },
  ],
  ["unknown provider route", { path: "/mm/team/settings" }],
  [
    "missing post identity",
    {},
    (f) =>
      f.document
        .querySelector('[data-testid="postView"]')
        .removeAttribute("id"),
  ],
  [
    "duplicate post list",
    {},
    (f) =>
      f.document
        .getElementById("postListScrollContainer")
        .insertAdjacentHTML("beforeend", '<div id="postListContent"></div>'),
  ],
]) {
  test(`Mattermost ${name} cannot start a read request`, async (t) => {
    const f = fixture(options);
    t.after(() => f.dispose());
    breakScope?.(f);
    f.foreground();
    f.gesture();
    await settle();
    assert.equal(f.calls.length, 0);
    assertNoRead(f);
  });
}

test("Mattermost disposal aborts an in-flight query and ignores its later success", async () => {
  const f = fixture();
  f.foreground();
  f.gesture();
  await settle();
  const before = f.messages.length;
  f.stop();
  assert.equal(f.calls[0].signal.aborted, true);
  f.calls[0].resolve(true);
  await settle();
  assert.equal(f.messages.length, before);
  assert.equal(f.adapter.snapshot().hasUnread, null);
  assert.equal(f.host.__chatplusSetForeground, undefined);
});

test("Mattermost deduplicates positive DM, group, mention, channel, team and followed-thread evidence without counting intersecting badges", async (t) => {
  const f = fixture({ sidebar: true });
  t.after(() => f.dispose());
  const row = f.document.querySelector("#sidebarItem_direct");
  row.classList.add("unread-title");
  await settle();
  assert.equal(f.messages.at(-1).hasUnread, true);
  assert.equal(f.messages.at(-1).count, null);
  const messages = f.messages.length;
  f.document.querySelector("#sidebarItem_group").classList.add("unread-title");
  f.document
    .querySelector("#sidebarItem_town-square")
    .classList.add("unread-title");
  for (let n = 0; n < 100; n++) row.className = "SidebarLink unread-title";
  await settle();
  assert.equal(f.messages.length, messages);
  assert.equal(f.calls.length, 0);
  row.className = "SidebarLink muted unread-title";
  f.document
    .querySelector("#sidebarItem_group")
    .classList.remove("unread-title");
  f.document
    .querySelector("#sidebarItem_town-square")
    .classList.remove("unread-title");
  assert.equal(f.adapter.snapshot().hasUnread, null);
  row.insertAdjacentHTML(
    "beforeend",
    '<span id="unreadMentions" class="badge"><span class="unreadMentions">2</span></span>',
  );
  assert.equal(f.adapter.snapshot().hasUnread, true);
  row.firstElementChild.remove();
  f.document.querySelector("#sidebar-threads-button").classList.add("unread");
  f.document
    .querySelector("#sidebarItem_threads")
    .classList.add("unread-title");
  assert.equal(f.adapter.snapshot().hasUnread, true);
  f.document
    .querySelector("#sidebarItem_threads")
    .classList.remove("unread-title");
  f.document
    .querySelector(".team-btn")
    .insertAdjacentHTML(
      "beforeend",
      '<span data-testid="team-badge-aaaaaaaaaaaaaaaaaaaaaaaaaa" class="unread-badge"></span>',
    );
  assert.equal(f.adapter.snapshot().hasUnread, true);
  f.route("/mm/login");
  assert.equal(f.adapter.snapshot().hasUnread, null);
});

async function interruptedSidebar(t, attribute, ancestor = false) {
  const f = fixture({ sidebar: true });
  t.after(() => f.dispose());
  f.foreground(false, 1, 0);
  const sidebar = f.document.getElementById("sidebar-left");
  const row = f.document.getElementById("sidebarItem_direct");
  row.classList.add("unread-title");
  await settle();
  assert.equal(f.messages.at(-1).hasUnread, true);
  const mask = ancestor ? sidebar.parentElement : sidebar;
  mask.setAttribute(attribute, "true");
  await settle();
  row.classList.remove("unread-title");
  await settle();
  assert.equal(f.calls.length, 0);
  return { f, sidebar, mask };
}

test("Mattermost notices an ancestor revealing the same sidebar without a new row mutation", async (t) => {
  const { f, mask } = await interruptedSidebar(t, "aria-busy", true);
  mask.removeAttribute("aria-busy");
  await settle();
  assert.equal(f.calls.length, 1);
  assertNoRead(f);
  f.calls[0].resolve(true);
  await settle();
  assert.equal(f.messages.at(-1).readScope, "server-zero");
  mask.setAttribute("aria-hidden", "true");
  await settle();
  mask.removeAttribute("aria-hidden");
  await f.advance(30_001);
  assert.equal(f.calls.length, 1, "a completed check cannot resume");
  assert.equal(f.host.__chatplusUnreadObservationEpoch, null);
});

async function interruptCheck(t) {
  const { f, sidebar } = await interruptedSidebar(t, "aria-busy");
  sidebar.removeAttribute("aria-busy");
  await settle();
  assert.equal(f.calls.length, 1);
  sidebar.hidden = true;
  await settle();
  assert.equal(f.calls[0].signal.aborted, true);
  sidebar.hidden = false;
  await settle();
  f.calls[0].resolve(true);
  await f.advance(29_999);
  assert.equal(f.calls.length, 1, "the original cooldown is preserved");
  assertNoRead(f);
  return { f, sidebar };
}

test("Mattermost rechecks a read interrupted while verifying the empty sidebar", async (t) => {
  const { f } = await interruptCheck(t);
  await f.advance(1);
  assert.equal(f.calls.length, 2);
  assertNoRead(f);
  f.calls[1].resolve(true);
  await settle();
  assert.equal(f.messages.at(-1).readScope, "server-zero");
  assert.equal(f.messages.at(-1).readThrough, 0);
});

test("Mattermost keeps the cooldown when a sidebar check is interrupted before it starts", async (t) => {
  const f = fixture({ sidebar: true });
  t.after(() => f.dispose());
  f.foreground(false, 1, 4);
  f.host.dispatchEvent(new Event("online"));
  f.calls[0].resolve(null);
  await settle();
  const row = f.document.getElementById("sidebarItem_direct");
  row.classList.add("unread-title");
  await settle();
  row.classList.remove("unread-title");
  await settle();
  const sidebar = f.document.getElementById("sidebar-left");
  sidebar.hidden = true;
  await settle();
  sidebar.hidden = false;
  await f.advance(29_999);
  assert.equal(f.calls.length, 1);
  await f.advance(1);
  assert.equal(f.calls.length, 2);
  f.calls[1].resolve(true);
  await settle();
  assert.equal(f.messages.at(-1).readThrough, 4);
});

test("Mattermost allows just one retry for an interrupted sidebar check", async (t) => {
  const { f, sidebar } = await interruptCheck(t);
  await f.advance(1);
  assert.equal(f.calls.length, 2);
  sidebar.hidden = true;
  await settle();
  sidebar.hidden = false;
  f.calls[1].resolve(true);
  await f.advance(30_001);
  assert.equal(f.calls[1].signal.aborted, true);
  assert.equal(f.calls.length, 2);
  assertNoRead(f);
});

for (const stage of ["waiting", "in flight"]) {
  test(`Mattermost cancels the retry while ${stage} even if the same channel returns`, async (t) => {
    const { f } = await interruptCheck(t);
    if (stage === "in flight") await f.advance(1);
    f.route("/mm/team/channels/other");
    f.route("/mm/team/channels/town-square");
    f.calls[1]?.resolve(true);
    await f.advance(30_001);
    assert.equal(f.calls.length, stage === "waiting" ? 1 : 2);
    assertNoRead(f);
  });
}

for (const attribute of ["aria-busy", "hidden"]) {
  test(`Mattermost verifies a DOM-only read after the same sidebar recovers from ${attribute}`, async (t) => {
    const { f, sidebar } = await interruptedSidebar(t, attribute);
    sidebar.removeAttribute(attribute);
    await settle();
    assert.equal(f.calls.length, 1);
    assertNoRead(f);
    f.calls[0].resolve(true);
    await settle();
    const proof = f.messages.at(-1);
    assert.equal(proof.readScope, "server-zero");
    assert.equal(proof.readThrough, 0);
    assert.equal(
      proof.observationEpoch,
      f.host.__chatplusUnreadObservationEpoch,
    );
    sidebar.setAttribute(attribute, "true");
    await settle();
    sidebar.removeAttribute(attribute);
    await settle();
    assert.equal(f.host.__chatplusUnreadObservationEpoch, null);
    await f.advance(30_001);
    assert.equal(f.calls.length, 1, "an empty sidebar is not a new transition");
  });
}

for (const boundary of [
  "logout",
  "channel change",
  "sidebar replacement",
  "new arrival",
]) {
  test(`Mattermost drops an interrupted unread transition on ${boundary}`, async (t) => {
    const { f, sidebar } = await interruptedSidebar(t, "aria-busy");
    if (boundary === "sidebar replacement") {
      sidebar.replaceWith(sidebar.cloneNode(true));
    } else if (boundary === "new arrival") {
      f.foreground(false, 2, 1);
    } else {
      f.route(boundary === "logout" ? "/mm/login" : "/mm/team/channels/other");
      f.route("/mm/team/channels/town-square");
    }
    await settle();
    f.document.getElementById("sidebar-left").removeAttribute("aria-busy");
    await f.advance(30_001);
    assert.equal(f.calls.length, 0);
    assertNoRead(f);
  });
}

test("Mattermost remote read transition checks metadata once in background and binds the live receipt to the native arrival", async (t) => {
  const f = fixture({ sidebar: true });
  t.after(() => f.dispose());
  f.foreground(false, 1, 4);
  const row = f.document.querySelector("#sidebarItem_direct");
  row.classList.add("unread-title");
  await settle();
  row.classList.remove("unread-title");
  await settle();
  assert.equal(f.calls.length, 1);
  f.host.dispatchEvent(new Event("online"));
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.messages.some((p) => p.readScope === "server-zero"),
    false,
  );
  f.calls[0].resolve(true);
  await settle();
  const proof = f.messages.find((p) => p.readScope === "server-zero");
  assert.equal(proof.readThrough, 4);
  assert.equal(proof.observationEpoch, f.host.__chatplusUnreadObservationEpoch);
  assert.equal(proof.acknowledgement, undefined);
  assert.equal(proof.hasUnread, false);
  assert.equal(f.adapter.providerUnreadZero(), false);
  row.classList.add("unread-title");
  assert.equal(f.host.__chatplusUnreadObservationEpoch, null);
  f.foreground(false, 1, 5);
  assert.equal(f.host.__chatplusUnreadObservationEpoch, null);
});

for (const [label, change] of [
  [
    "offline retained document",
    (f) => {
      f.host.navigator.onLine = false;
      f.host.dispatchEvent(new Event("offline"));
    },
  ],
  ["next arrival", (f) => f.foreground(false, 2, 6)],
  ["logout", (f) => f.route("/mm/login")],
  [
    "sidebar remount",
    (f) => f.document.getElementById("sidebar-left").remove(),
  ],
  [
    "new unread",
    (f) =>
      f.document
        .querySelector("#sidebarItem_group")
        .classList.add("unread-title"),
  ],
]) {
  test(`Mattermost ${label} revokes remote reconciliation while a server reply is in flight`, async (t) => {
    const f = fixture({ sidebar: true });
    t.after(() => f.dispose());
    f.foreground(false, 2, 5);
    f.host.dispatchEvent(new Event("online"));
    assert.equal(f.calls.length, 1);
    change(f);
    f.calls[0].resolve(true);
    await settle();
    assert.equal(
      f.messages.some((p) => p.readScope === "server-zero"),
      false,
    );
  });
}

test("Mattermost selected-channel action uses only the matching public provider menu, never asserts acknowledgement", async (t) => {
  const f = fixture({ sidebar: true });
  t.after(() => f.dispose());
  const row = f.document.querySelector("#sidebarItem_town-square");
  row.classList.add("unread-title");
  const button = row.querySelector("button");
  let opened = 0;
  button.addEventListener("click", () => {
    opened++;
    button.setAttribute("aria-expanded", "true");
  });
  let marked = 0;
  const menu = () => {
    f.document.body.insertAdjacentHTML(
      "beforeend",
      `<ul role="menu" id="${button.getAttribute("aria-controls")}"><li role="menuitem" id="markAsRead-${"c".repeat(26)}"></li></ul>`,
    );
    f.document
      .querySelector('li[role="menuitem"]')
      .addEventListener("click", () => {
        marked++;
      });
  };
  const step = f.host.__chatplusCurrentChannelReadStep;
  assert.equal(step("12", true), "unavailable");
  f.foreground();
  assert.equal(step("12", false), "unavailable");
  row.parentElement.classList.remove("active");
  row.classList.add("selected");
  assert.equal(
    step("12", true),
    "unavailable",
    "drag multi-selection does not select the active conversation",
  );
  row.classList.remove("selected");
  row.parentElement.classList.add("active");
  assert.equal(step("12", true), "waiting");
  assert.equal(opened, 1);
  menu();
  assert.equal(step("13", false), "unavailable");
  assert.equal(step("12", false), "submitted");
  assert.equal(marked, 1);
  assert.equal(step("12", false), "unavailable");
  assert.equal(
    f.messages.some((p) => p.acknowledgement != null),
    false,
  );
  f.route("/mm/team/channels/other");
  assert.equal(step("15", true), "unavailable");
  f.route("/mm/team/channels/town-square");
  f.document.querySelector('li[role="menuitem"]').id =
    `markAsUnread-${"c".repeat(26)}`;
  assert.equal(step("16", true), "unavailable");
  assert.equal(marked, 1);
});
