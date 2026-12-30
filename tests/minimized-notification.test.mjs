import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";
import { runInNewContext } from "node:vm";
import { bridgeMessages } from "./helpers/bridge-messages.mjs";

const built = await build({
  entryPoints: ["src/theme/unread.ts"],
  bundle: true,
  write: false,
  format: "iife",
});

const guild = "111111111111111111";
const channel = "333333333333333333";
const previousMessage = "555555555555555555";
const newMessage = "666666666666666666";
const providers = [
  ["Synology ChatPlus", "synology-chatplus", "chatplus-dom"],
  ["Synology Chat", "synology-chat", "synology-chat-dom"],
  ["Discord", "discord", "discord-dom"],
];

function fixture(provider, webkit = false) {
  const markup = {
    "synology-chatplus": `<main id="chat-main-app"><header><button id="sidebar-tab-item-a"></button></header>
      <section class="message-viewer-scrollbar" id="user-a"><article>Earlier message</article></section><textarea data-testid="message-create-box-text-area"></textarea></main>`,
    "synology-chat": `<main class="syno-chat"><aside class="channel-list-main">
      <div class="channel-list-container"><div class="channel-list-group"><i class="unread number-0"></i></div><div class="channel-list-view"><div class="channel-list-item"><span>User A</span><i class="unread number-0"></i></div></div></div>
      <div class="channel-list-container"><div class="channel-list-group"><i class="unread number-0"></i></div><div class="channel-list-view"></div></div>
      </aside><section class="chat-center-content-panel"><section class="msg-panel"><header class="chat-msg-top-toolbar"><button class="new-message-btn" style="display:none"></button></header>
      <div class="chat-msgview" id="user-a"><div class="mcontentwrapper"><div class="contentwrapper"><div class="msg-wrap" data-post-id="1">Earlier message</div></div></div></div></section><div class="chat-input-aria-main"><div class="msg-inputarea-textarea" contenteditable="true"></div></div></section></main>`,
    discord: `<div data-list-id="guildsnav" role="tree"><div id="guild-list-unread-dms" role="group"></div><div role="group" id="root-guilds">
      <div class="listItem__current"><div class="wrapper__current" aria-hidden="true"><span class="item__current"></span></div><div data-dnd-name="Guild"><a data-list-item-id="guildsnav___${guild}" aria-setsize="1" aria-posinset="1" aria-label="Guild"></a></div></div></div></div>
      <ul data-list-id="private-channels-generated"><li class="channel__current" aria-setsize="2" aria-posinset="1"><a href="/channels/@me">Friends</a></li><li class="channel__current dm__current" aria-setsize="2" aria-posinset="2"><div class="interactive__current"><a href="/channels/@me/${channel}">User A</a></div></li></ul>
      <div class="chatContent_current"><div class="messagesWrapper__current"><div class="scroller__current" id="user-a"><ol data-list-id="chat-messages"><li id="chat-messages-${channel}-${previousMessage}"><div>Earlier message</div></li></ol></div></div><div class="channelTextArea_current"><div role="textbox" contenteditable="true"></div></div></div>`,
  };
  const { document, window: dom } = parseHTML(
    `<html><body class="eos-scope">${markup[provider]}</body></html>`,
  );
  const bridge = bridgeMessages();
  const { messages, diagnostics } = bridge;
  const tasks = [];
  const observers = [];
  const listeners = new Map();
  class MutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  const host = {
    __chatplusProvider: provider,
    location: {
      href: `https://provider.example/channels/${provider === "discord" ? "@me" : guild}/${channel}#channels/42`,
      pathname: `/channels/${provider === "discord" ? "@me" : guild}/${channel}`,
      hash: "#channels/42",
    },
    Event: dom.Event,
    MutationObserver,
    getComputedStyle: (node) => ({
      display: node.style.display || "block",
      visibility: node.style.visibility || "visible",
      overflowY: node.style.overflowY || "",
    }),
    chrome: {
      webview: { postMessage: bridge.postMessage },
    },
    addEventListener(type, callback, capture = false) {
      const entries = listeners.get(type) ?? [];
      entries.push({ callback, capture });
      listeners.set(type, entries);
    },
    removeEventListener(type, callback) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter(
          (entry) => entry.callback !== callback,
        ),
      );
    },
    dispatchEvent(event) {
      let stopped = false;
      event.stopImmediatePropagation = () => {
        stopped = true;
      };
      for (const capture of [true, false])
        for (const entry of listeners.get(event.type) ?? [])
          if (entry.capture === capture && !stopped) entry.callback(event);
      return true;
    },
  };
  host.top = host;
  if (webkit) {
    host.__chatplusWebkitBridge = host.chrome.webview;
    delete host.chrome;
  }
  const rawHasFocus = () => true;
  Object.defineProperties(document, {
    defaultView: { value: host },
    hasFocus: { configurable: true, writable: true, value: rawHasFocus },
    hidden: { configurable: true, get: () => false },
    visibilityState: { configurable: true, get: () => "visible" },
  });
  const bounds = {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 400,
    bottom: 200,
    width: 400,
    height: 200,
  };
  const geometry = () => {
    for (const node of document.querySelectorAll("*"))
      node.getBoundingClientRect = () => bounds;
  };
  geometry();
  const pane = document.getElementById("user-a");
  pane.style.overflowY = "auto";
  Object.assign(pane, {
    clientHeight: 200,
    offsetHeight: 200,
    scrollHeight: 600,
    scrollTop: 400,
  });
  document.elementFromPoint = () =>
    provider === "discord"
      ? (pane.querySelector('[data-list-id="chat-messages"]')
          ?.lastElementChild ?? pane)
      : pane;
  class Clock extends Date {}
  runInNewContext(built.outputFiles[0].text, {
    Date: Clock,
    document,
    window: host,
    Event: dom.Event,
    KeyboardEvent: class {},
    queueMicrotask: (callback) => tasks.push(callback),
  });
  const flush = () => {
    while (tasks.length) tasks.shift()();
  };
  const changed = (target = pane) => {
    geometry();
    for (const observer of observers)
      observer.callback([
        { target, type: "childList", addedNodes: [], removedNodes: [] },
      ]);
    flush();
  };
  const gesture = (target = pane, type = "click", trusted = true) => {
    const event = new dom.Event(type, { bubbles: true });
    Object.defineProperty(event, "isTrusted", { value: trusted });
    target.dispatchEvent(event);
    flush();
  };
  const badges = (unread) => {
    if (provider === "synology-chatplus") {
      document.querySelector('[data-testid="tab-item-indicator"]')?.remove();
      if (unread) {
        const badge = document.createElement("span");
        badge.dataset.testid = "tab-item-indicator";
        document.querySelector("#sidebar-tab-item-a").append(badge);
      }
    } else if (provider === "synology-chat") {
      document
        .querySelector(".channel-list-item")
        .classList.toggle("highlight", unread);
    } else {
      document
        .querySelector("#guild-list-unread-dms .numberBadge__current")
        ?.remove();
      if (unread)
        document
          .getElementById("guild-list-unread-dms")
          .insertAdjacentHTML(
            "beforeend",
            '<span class="numberBadge__current">1</span>',
          );
    }
    changed();
  };
  const arrival = () => {
    const message = document.createElement(
      provider === "discord" ? "li" : "article",
    );
    message.textContent = "New message from User A";
    if (provider === "discord")
      message.id = `chat-messages-${channel}-${newMessage}`;
    if (provider === "synology-chat") {
      message.className = "msg-wrap";
      message.dataset.postId = "2";
    }
    (
      document.querySelector(
        '[data-list-id="chat-messages"], .contentwrapper',
      ) ?? pane
    ).append(message);
    badges(true);
  };
  flush();
  return {
    Clock,
    document,
    host,
    pane,
    composer: document.querySelector(
      '[data-testid="message-create-box-text-area"], .msg-inputarea-textarea, [role="textbox"]',
    ),
    messages,
    diagnostics,
    rawHasFocus,
    changed,
    flush,
    gesture,
    badges,
    arrival,
  };
}

function chatPlusView(webkit = false) {
  const f = fixture("synology-chatplus", webkit);
  const { document, host, pane, changed } = f;
  document.querySelector("header").innerHTML = ["chat_fill", "teams"]
    .map(
      (name) =>
        `<div><span><button><div class="flex flex-row"><i class="v-icon icn_functionbar_${name}"></i></div></button></span></div>`,
    )
    .join("");
  const [chats, teams] = document.querySelectorAll("button");
  pane.innerHTML =
    '<div class="v-scrollbar-view"><div class="v-scrollbar-inner"><div id="post-42">Message</div></div></div>';
  const scroll = pane.firstElementChild;
  scroll.style.overflowY = "auto";
  Object.assign(scroll, {
    clientHeight: 200,
    scrollHeight: 600,
    scrollTop: 400,
  });
  document.elementFromPoint = () => document.getElementById("post-42");
  const badge = (button, unread) => {
    button.querySelector(".bg-signal-error")?.remove();
    if (unread)
      button.insertAdjacentHTML(
        "afterbegin",
        '<div class="absolute bg-signal-error border-radius-full"></div>',
      );
    changed(button);
  };
  host.__chatplusSetForeground(true, 1, 1);
  changed();
  return { ...f, chats, teams, scroll, badge };
}

function queuedRead(count = 1) {
  const f = chatPlusView(true);
  f.host.__chatplusAcceptRead([1], 1);
  f.flush();
  for (let id = 1; id <= count; id++)
    f.host.__chatplusWebkitQueued("session:" + id);
  f.badge(f.chats, true);
  f.badge(f.chats, false);
  assert.equal(f.messages.at(-1).acknowledgement, null);
  return f;
}

for (const queryFirst of [true, false]) {
  test(`WebKit resumes a rapid ChatPlus read after the matching arrival (query first: ${queryFirst})`, () => {
    const f = queuedRead();
    const query = () =>
      f.host.__chatplusIsViewingNotification({ tag: "", arrival: 7 });
    if (queryFirst) query();
    f.host.__chatplusSetForeground(true, 2, 7);
    if (!queryFirst) query();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.host.__chatplusCompleteArrival(7, "session:1");
    f.flush();
    const proof = f.messages.at(-1);
    assert.equal(proof.acknowledgement, 2);
    assert.equal(proof.readScope, "provider-zero");
    assert.deepEqual(proof.readArrivals, [7]);
  });
}

test("WebKit accepts an intermediate projection already seen by a query in a burst", () => {
  const f = chatPlusView(true);
  f.host.__chatplusAcceptRead([1], 1);
  f.host.__chatplusWebkitQueued("session:1");
  f.host.__chatplusIsViewingNotification({ tag: "", arrival: 2 });
  f.host.__chatplusWebkitQueued("session:2");
  f.badge(f.chats, true);
  f.badge(f.chats, false);
  f.host.__chatplusSetForeground(true, 2, 2);
  f.host.__chatplusCompleteArrival(2, "session:1");
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.host.__chatplusSetForeground(true, 3, 4);
  f.host.__chatplusIsViewingNotification({ tag: "", arrival: 4 });
  f.host.__chatplusCompleteArrival(4, "session:2");
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 3);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2, 4]);
});

test("a covered ChatPlus post cannot resurrect a composer gesture on an unrelated mutation", () => {
  const f = chatPlusView();
  f.badge(f.chats, true);
  f.gesture(f.composer, "input");
  const hit = f.document.elementFromPoint;
  f.document.elementFromPoint = () => f.chats;
  f.badge(f.chats, false);
  f.changed(f.chats);
  f.document.elementFromPoint = hit;
  f.changed(f.teams);
  assert.ok(f.messages.every((message) => message.acknowledgement === null));
  f.gesture(f.composer, "input");
  assert.equal(f.messages.at(-1).acknowledgement, 1);
});

test("WebKit waits for the last notification of a foreground burst", () => {
  const f = queuedRead(2);
  f.host.__chatplusSetForeground(true, 2, 2);
  f.host.__chatplusCompleteArrival(2, "session:1");
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.host.__chatplusSetForeground(true, 3, 5);
  f.host.__chatplusCompleteArrival(5, "session:2");
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 3);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2, 5]);
});

for (const burst of [false, true]) {
  test(`composer input preserves the queued ChatPlus read with older arrivals (burst: ${burst})`, () => {
    const f = chatPlusView(true);
    f.host.__chatplusWebkitQueued("session:1");
    if (burst) f.host.__chatplusWebkitQueued("session:2");
    f.badge(f.chats, true);
    f.badge(f.chats, false);
    if (burst) {
      f.host.__chatplusSetForeground(true, 2, 2);
      f.host.__chatplusCompleteArrival(2, "session:1");
      f.flush();
    }
    f.gesture(f.composer, "input");
    assert.equal(f.messages.at(-1).acknowledgement, null);
    const generation = burst ? 3 : 2;
    f.host.__chatplusSetForeground(true, generation, 7);
    f.host.__chatplusIsViewingNotification({ tag: "", arrival: 7 });
    f.host.__chatplusCompleteArrival(7, burst ? "session:2" : "session:1");
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, generation);
    assert.deepEqual(
      f.messages.at(-1).readArrivals,
      burst ? [1, 2, 7] : [1, 7],
    );
  });
}

test("WebKit can observe a new read on the route that interrupted notification delivery", () => {
  const f = chatPlusView(true);
  f.badge(f.chats, true);
  f.host.__chatplusWebkitQueued("session:1");
  f.flush();
  f.host.__chatplusSetForeground(true, 2, 2);
  f.flush();
  f.host.location.href += "/other";
  f.host.__chatplusCompleteArrival(2);
  f.flush();
  assert.ok(f.messages.every((message) => message.acknowledgement === null));
  f.badge(f.chats, false);
  assert.equal(f.messages.at(-1).acknowledgement, 2);
});

for (const reason of [
  "different session",
  "missing receipt",
  "expired receipt",
  "newer notification",
  "focus loss",
  "content change",
  "covered post",
  "generation gap",
  "route change",
  "earlier token",
]) {
  test(`WebKit cannot reuse a rapid ChatPlus read after ${reason}`, () => {
    const f = queuedRead();
    if (reason === "newer notification")
      f.host.__chatplusWebkitQueued("session:2");
    if (reason === "focus loss") {
      f.host.dispatchEvent(new f.host.Event("blur"));
      f.host.dispatchEvent(new f.host.Event("focus"));
    }
    if (reason === "content change") f.changed(f.pane);
    if (reason === "covered post") f.document.elementFromPoint = () => f.chats;
    if (reason === "route change") f.host.location.href += "/other";
    f.host.__chatplusSetForeground(
      true,
      reason === "generation gap" ? 4 : 2,
      7,
    );
    f.flush();
    if (reason === "expired receipt") f.Clock.now = () => Date.now() + 2_001;
    const key =
      reason === "different session"
        ? "other:1"
        : reason === "missing receipt"
          ? undefined
          : "session:1";
    f.host.__chatplusCompleteArrival(reason === "earlier token" ? 1 : 7, key);
    f.flush();
    if (reason === "newer notification") {
      f.host.__chatplusSetForeground(true, 3, 8);
      f.host.__chatplusCompleteArrival(8, "session:2");
      f.flush();
    }
    assert.ok(f.messages.every((message) => message.acknowledgement === null));
  });
}

test("ChatPlus samples navigation once per report and rechecks zero before acknowledgement", () => {
  const f = chatPlusView();
  const style = f.host.getComputedStyle;
  let checks = 0;
  f.host.getComputedStyle = (node) => {
    if (node === f.chats) checks++;
    return style(node);
  };
  f.changed(f.teams);
  assert.equal(checks, 1);
  checks = 0;
  f.badge(f.chats, true);
  assert.equal(checks, 1);
  checks = 0;
  f.badge(f.chats, false);
  assert.equal(checks, 2);
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  checks = 0;
  f.host.__chatplusCompleteArrival(1);
  f.flush();
  assert.ok(checks >= 2 && checks <= 5, "completion revalidates the read");
  assert.equal(f.messages.at(-1).acknowledgement, 1);
});

test("ChatPlus rejects a read if Teams becomes unread during the newest-post check", () => {
  const f = chatPlusView();
  f.badge(f.chats, true);
  const hit = f.document.elementFromPoint;
  f.document.elementFromPoint = () => {
    f.teams.insertAdjacentHTML(
      "afterbegin",
      '<div class="absolute bg-signal-error border-radius-full"></div>',
    );
    return hit();
  };
  f.badge(f.chats, false);
  f.changed(f.teams);
  assert.equal(f.messages.at(-1).hasUnread, true);
  assert.ok(f.messages.every((message) => message.acknowledgement === null));
});

test("ChatPlus confirms the last foreground read at the visible newest post without an extra click", () => {
  const f = chatPlusView();
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "an initial zero proves nothing",
  );
  f.badge(f.chats, true);
  f.badge(f.teams, true);
  f.badge(f.chats, false);
  assert.equal(f.messages.at(-1).hasUnread, true);
  assert.equal(f.messages.at(-1).acknowledgement, null);
  // The provider transfers focus into the editor as it opens a conversation.
  f.host.dispatchEvent({ type: "focus", target: f.composer });
  f.badge(f.teams, false);
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  assert.equal(f.messages.at(-1).acknowledgement, 1);
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  assert.ok(!JSON.stringify(f.messages).includes("post-42"));
  const first = f.messages.length;
  f.host.__chatplusCompleteArrival(1);
  f.flush();
  assert.equal(f.messages.length, first + 1);
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  f.host.__chatplusAcceptRead([1], 1);
  f.flush();
  const accepted = f.messages.length;
  f.host.__chatplusCompleteArrival(1);
  f.changed(f.teams);
  assert.equal(f.messages.length, accepted);
  f.host.__chatplusSetForeground(true, 2, 2);
  f.badge(f.chats, true);
  f.badge(f.chats, false);
  assert.equal(f.messages.at(-1).acknowledgement, 2);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
});

test("the last ChatPlus tab may update after the aggregate, but tab removal alone cannot arm a read", () => {
  for (const marked of [false, true]) {
    const f = chatPlusView();
    f.chats.parentElement.parentElement.insertAdjacentHTML(
      "afterend",
      '<button id="sidebar-tab-item-all"><span data-testid="tab-item-indicator"></span></button>',
    );
    if (marked) f.badge(f.chats, true);
    f.badge(f.chats, false);
    assert.equal(f.messages.at(-1).hasUnread, true);
    f.document.querySelector('[data-testid="tab-item-indicator"]').remove();
    f.changed(f.chats);
    assert.equal(f.messages.at(-1).acknowledgement, marked ? 1 : null);
  }
});

test("a covered post invalidates a pending ChatPlus read even if the overlay closes before completion", () => {
  const f = chatPlusView();
  f.badge(f.chats, true);
  f.badge(f.chats, false);
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  const hit = f.document.elementFromPoint;
  f.document.elementFromPoint = () => f.composer;
  f.changed(f.chats);
  f.document.elementFromPoint = hit;
  f.changed(f.chats);
  const before = f.messages.length;
  f.host.__chatplusCompleteArrival(1);
  f.flush();
  assert.equal(f.messages.length, before);
});

for (const [reason, interrupt] of [
  ["background", (f) => f.host.__chatplusSetForeground(false, 2, 1)],
  [
    "window blur",
    (f) => f.host.dispatchEvent({ type: "blur", target: f.host }),
  ],
  ["arrival", (f) => f.host.__chatplusSetForeground(true, 2, 2)],
  [
    "early query",
    (f) => f.host.__chatplusIsViewingNotification({ tag: "", arrival: 2 }),
  ],
  [
    "history",
    (f) => {
      f.scroll.scrollTop = 320;
    },
  ],
  [
    "covered post",
    (f) => {
      f.document.elementFromPoint = () => f.composer;
    },
  ],
  ["missing post", (f) => f.document.getElementById("post-42").remove()],
  ["inactive pane", (f) => f.pane.setAttribute("aria-busy", "true")],
  [
    "loading messages",
    (f) => {
      const wrapper = f.document.createElement("section");
      f.pane.before(wrapper);
      wrapper.innerHTML =
        '<div class="v-spin-wrapper"><div class="v-spin-wrapper-masking"></div></div>';
      wrapper.firstElementChild.append(f.pane);
    },
  ],
  ["remounted navigation", (f) => f.teams.replaceWith(f.teams.cloneNode(true))],
  ["partial navigation", (f) => f.teams.remove()],
  [
    "unknown interval",
    (f) => {
      f.teams.hidden = true;
      f.changed(f.teams);
      f.teams.hidden = false;
    },
  ],
]) {
  test(`ChatPlus rejects an automatic read across ${reason}`, () => {
    const f = chatPlusView();
    f.badge(f.chats, true);
    interrupt(f);
    f.badge(f.chats, false);
    f.host.__chatplusSetForeground(true, 3, 2);
    f.flush();
    assert.ok(f.messages.every((message) => message.acknowledgement === null));
  });
}

test("moving focus to the composer preserves an in-flight read but leaving the window revokes it", () => {
  const f = fixture("synology-chat");
  f.host.__chatplusSetForeground(true, 1, 1);
  f.gesture();
  f.host.dispatchEvent({ type: "blur", target: f.pane });
  f.host.dispatchEvent({ type: "focus", target: f.composer });
  f.flush();
  f.host.__chatplusCompleteArrival(1);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 1);
  f.host.dispatchEvent({ type: "blur", target: f.host });
  f.flush();
  const count = f.messages.length;
  f.host.__chatplusCompleteArrival(1);
  f.flush();
  assert.equal(f.messages.length, count);
});

for (const provider of ["synology-chat", "synology-chatplus"]) {
  test(`${provider}: search focus cancels a pending gesture before native completion`, () => {
    const f = fixture(provider);
    const search = f.document.createElement("input");
    f.document.body.append(search);
    f.host.__chatplusSetForeground(true, 1, 1);
    f.gesture(f.composer, "input");
    assert.equal(f.messages.at(-1).readScope, "provider-zero");
    f.host.dispatchEvent({ type: "focus", target: search });
    f.flush();
    const before = f.messages.length;
    f.host.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(f.messages.length, before);
  });
}

test("a sidebar press revokes a Synology Chat gesture before a delayed zero", () => {
  const f = fixture("synology-chat");
  const row = f.document.querySelector(".channel-list-item");
  f.host.__chatplusSetForeground(true, 1, 1);
  f.badges(true);
  f.gesture(f.composer, "input");
  f.gesture(row, "pointerdown");
  row.classList.remove("highlight");
  f.changed(row);
  assert.equal(f.messages.at(-1).acknowledgement, null);
});

test("ChatPlus sidebar navigation preserves the independent visible read transition", () => {
  const f = chatPlusView();
  f.badge(f.chats, true);
  f.gesture(f.composer, "input");
  f.gesture(f.chats, "pointerdown");
  f.host.dispatchEvent({ type: "focus", target: f.chats });
  f.badge(f.chats, false);
  assert.equal(f.messages.at(-1).reason, "provider-view-read-proof");
});

test("Discord search focus cannot widen a current DM read to all DMs", () => {
  const f = fixture("discord");
  const search = f.document.createElement("input");
  f.document.body.append(search);
  const dm = f.document.querySelector(".dm__current");
  dm.insertAdjacentHTML(
    "beforeend",
    '<span class="unreadPill__current"></span>',
  );
  f.host.__chatplusSetForeground(true, 1, 1);
  f.changed(dm);
  f.gesture(f.composer, "input");
  f.host.dispatchEvent({
    type: "focus",
    target: search,
    composedPath: () => [search],
  });
  dm.querySelector(".unreadPill__current").remove();
  f.changed(dm);
  assert.equal(f.messages.at(-1).readScope, "conversation-read");
});

// Swiph3l: Exercise the production bootstrap and real adapters together; changing only a fake adapter's source string cannot catch a provider missing its upstream visibility projection.
for (const [name, provider, source] of providers) {
  for (const mode of [
    "selected conversation receives a message while ChatPlus is minimized",
    "another service is selected while ChatPlus is minimized",
    "another service is selected while ChatPlus is foregrounded",
  ]) {
    test(`${name}: ${mode}`, () => {
      const f = fixture(provider);
      f.host.__chatplusSetForeground(true, 1, 0);
      f.flush();
      f.gesture();
      assert.equal(
        f.messages.at(-1).acknowledgement,
        1,
        "User A is a proven latest conversation before minimize/service switch",
      );
      const samePane = f.pane;
      f.host.__chatplusSetForeground(false, 2, 0);
      f.flush();
      assert.equal(
        f.rawHasFocus(),
        true,
        "the child WebView stays logically focused",
      );
      assert.equal(
        f.document.hasFocus() && !f.document.hidden,
        false,
        "provider public APIs must not report effective foreground",
      );
      const start = f.messages.length;
      f.host.__chatplusSetForeground(false, 2, 1);
      f.arrival();
      assert.equal(
        f.document.getElementById("user-a"),
        samePane,
        "conversation never changes",
      );
      assert.equal(f.messages.at(-1).source, source);
      assert.equal(
        f.messages.at(-1).hasUnread,
        true,
        "new message reports provider unread",
      );
      assert.equal(
        f.host.__chatplusIsViewingNotification({
          tag: newMessage,
          title: "User A",
          arrival: 1,
        }),
        false,
        "active conversation cannot suppress native delivery while host is inactive",
      );
      f.badges(false);
      f.gesture();
      f.host.__chatplusSetForeground(true, 1, 0);
      f.flush();
      assert.ok(
        f.messages
          .slice(start)
          .every((message) => message.acknowledgement === null),
        "badge removal, queued input and stale focus cannot clear native cached unread",
      );
      f.host.__chatplusSetForeground(true, 3, 1);
      f.flush();
      assert.equal(
        f.messages.at(-1).acknowledgement,
        provider === "discord" ? 3 : null,
        "Discord verifies its latest visible read DM; other providers still require input",
      );
      f.gesture();
      assert.equal(f.messages.at(-1).acknowledgement, 3);
      assert.equal(f.messages.at(-1).readScope, "provider-zero");
      assert.deepEqual(
        f.messages.at(-1).readArrivals,
        provider === "discord" ? [] : [1],
        "trusted foreground input proves the provider's read scope; raw Discord events are not DM tokens",
      );
    });
  }
}

for (const [name, provider] of providers) {
  for (const input of ["keydown", "beforeinput", "input"]) {
    test(`${name}: foreground composer ${input} acknowledges a restored conversation without a notification tag`, () => {
      const f = fixture(provider);
      f.host.__chatplusSetForeground(false, 1, 1);
      f.arrival();
      f.host.__chatplusIsViewingNotification({ tag: "", arrival: 1 });
      f.badges(false);
      f.host.__chatplusSetForeground(true, 2, 1);
      f.flush();
      assert.equal(
        f.messages.at(-1).acknowledgement,
        provider === "discord" ? 2 : null,
      );
      f.gesture(f.composer, input, false);
      assert.equal(
        f.messages.at(-1).acknowledgement,
        provider === "discord" ? 2 : null,
      );
      f.gesture(f.composer, input);
      assert.equal(f.messages.at(-1).acknowledgement, 2);
      assert.equal(f.messages.at(-1).readScope, "provider-zero");
      assert.deepEqual(
        f.messages.at(-1).readArrivals,
        provider === "discord" ? [] : [1],
      );
    });
  }

  test(`${name}: sidebar/header activity supplies no additional read evidence`, () => {
    const f = fixture(provider);
    f.host.__chatplusSetForeground(false, 1, 1);
    f.arrival();
    f.badges(false);
    f.host.__chatplusSetForeground(true, 2, 1);
    f.flush();
    const sidebar = f.document.querySelector(
      '#sidebar-tab-item-a, .channel-list-item, [data-list-item-id^="guildsnav___"]',
    );
    const beforeSidebar = f.messages.length;
    f.gesture(sidebar);
    assert.equal(f.messages.length, beforeSidebar);
    assert.equal(
      f.messages.at(-1).acknowledgement,
      provider === "discord" ? 2 : null,
    );
    f.gesture(f.composer);
    assert.equal(f.messages.at(-1).acknowledgement, 2);
  });

  test(`${name}: an unrelated unread conversation prevents a provider-wide zero proof`, () => {
    const f = fixture(provider);
    f.host.__chatplusSetForeground(false, 1, 1);
    f.arrival();
    f.host.__chatplusIsViewingNotification({ tag: "unmapped", arrival: 1 });
    f.host.__chatplusSetForeground(true, 2, 1);
    f.flush();
    f.gesture(f.composer, "input");
    assert.equal(f.messages.at(-1).hasUnread, true);
    assert.equal(
      f.messages.at(-1).readScope,
      provider === "discord" ? "conversation-read" : undefined,
    );
    assert.equal(
      f.messages.at(-1).acknowledgement,
      provider === "discord" ? 2 : null,
    );
    if (provider === "discord")
      assert.equal(f.messages.at(-1).unattributedUnread, true);
  });

  test(`${name}: native completion ${provider === "discord" ? "cannot replay a DM proof without retained browser tokens" : "retries a trusted restored composer read that beat its notification query"}`, () => {
    const f = fixture(provider);
    f.host.__chatplusSetForeground(false, 1, 1);
    f.arrival();
    f.badges(false);
    f.host.__chatplusSetForeground(true, 2, 1);
    f.flush();
    f.gesture(f.composer, "input");
    assert.equal(f.messages.at(-1).readScope, "provider-zero");
    const beforeComplete = f.messages.length;
    f.host.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(
      f.messages.length,
      beforeComplete + (provider === "discord" ? 0 : 1),
    );
    assert.equal(f.messages.at(-1).acknowledgement, 2);
    assert.deepEqual(
      f.messages.at(-1).readArrivals,
      provider === "discord" ? [] : [1],
    );
  });
}
