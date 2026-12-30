import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { bridgeMessages } from "./helpers/bridge-messages.mjs";

const result = await build({
  entryPoints: ["src/theme/provider-unread.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "unreadUi",
});

function fixture({
  marker = true,
  present = true,
  source = "chatplus-dom",
  providerZero = false,
} = {}) {
  const bridge = bridgeMessages();
  const { messages, diagnostics, allMessages } = bridge;
  const tasks = [],
    listeners = new Map();
  let focused = true;
  let changed;
  let conversation = "conversation-a";
  let latest = true;
  let contentRevision = 0;
  let aggregateUnknown = false;
  const calls = { snapshot: 0, readContext: 0, contentContext: 0 };
  const window = {
    chrome: {
      webview: { postMessage: bridge.postMessage },
    },
  };
  window.top = window;
  const document = {
    title: "(5) ChatPlus",
    visibilityState: "visible",
    hasFocus: () => focused,
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: (type) => listeners.delete(type),
  };
  class KeyboardEvent {
    constructor(key, isTrusted, inConversation) {
      this.key = key;
      this.isTrusted = isTrusted;
      this.inConversation = inConversation;
    }
  }
  const context = {
    window,
    document,
    KeyboardEvent,
    queueMicrotask: (callback) => tasks.push(callback),
  };
  runInNewContext(result.outputFiles[0].text, context);
  const stop = context.unreadUi.installUnreadAdapter(
    {
      source,
      snapshot: () => {
        calls.snapshot += 1;
        return {
          hasUnread: present && !aggregateUnknown ? marker : null,
          count: null,
        };
      },
      providerUnreadZero: () =>
        providerZero && present && !aggregateUnknown && marker === false,
      observe(callback) {
        changed = callback;
        return () => {};
      },
      readContext: () => {
        calls.readContext += 1;
        return present && latest ? conversation : null;
      },
      contentContext: () => {
        calls.contentContext += 1;
        return present ? `${conversation}:${contentRevision}` : null;
      },
      interactionContext: (event) =>
        event.inConversation ? conversation : null,
      isViewingNotification: (notification) =>
        present &&
        latest &&
        notification.tag === conversation &&
        (notification.revision === undefined ||
          notification.revision === contentRevision),
    },
    document,
    window,
  );
  const flush = () => {
    while (tasks.length) tasks.shift()();
  };
  flush();
  return {
    messages,
    diagnostics,
    allMessages,
    document,
    window,
    stop,
    flush,
    calls,
    resetCalls() {
      for (const key of Object.keys(calls)) calls[key] = 0;
    },
    badges(value) {
      marker = value;
      changed();
    },
    tabs(value) {
      present = value;
      changed();
    },
    focus(value) {
      focused = value;
    },
    foreground(value, generation = 1, incoming = 0) {
      window.__chatplusSetForeground(value, generation, incoming);
    },
    conversation(value, atLatest = true) {
      conversation = value;
      latest = atLatest;
      changed();
    },
    renderMessage(revision = contentRevision + 1) {
      contentRevision = revision;
      changed();
    },
    aggregateUnavailable(value = true) {
      aggregateUnknown = value;
      changed();
    },
    gesture({
      type = "click",
      trusted = true,
      key = "Enter",
      inConversation = true,
    } = {}) {
      listeners.get(type)(
        type === "keydown"
          ? new KeyboardEvent(key, trusted, inConversation)
          : { isTrusted: trusted, inConversation },
      );
    },
  };
}

for (const foreground of [false, true]) {
  test(`badge observations skip message-content scans without read intent (foreground=${foreground})`, () => {
    const f = fixture();
    f.foreground(foreground);
    f.flush();
    f.resetCalls();
    for (let index = 0; index < 100; index += 1) {
      f.badges(index % 2 === 0);
      f.flush();
      assert.equal(f.messages.at(-1).hasUnread, index % 2 === 0);
      assert.equal(f.messages.at(-1).acknowledgement, null);
    }
    assert.deepEqual(f.calls, {
      snapshot: 100,
      readContext: foreground ? 100 : 0,
      contentContext: 0,
    });
  });
}

test("background ChatPlus keeps badges and refreshes the pane on return without acknowledging a read", () => {
  const f = fixture();
  f.foreground(true);
  f.flush();
  assert.equal(f.messages.at(-1).currentConversation, "conversation-a");
  f.foreground(false, 2);
  f.flush();
  f.resetCalls();
  f.conversation("conversation-b");
  f.badges(false);
  f.flush();
  assert.equal(f.calls.readContext, 0);
  assert.equal(f.messages.at(-1).currentConversation, null);
  assert.equal(f.messages.at(-1).hasUnread, false);
  f.foreground(true, 3);
  f.flush();
  assert.equal(f.messages.at(-1).currentConversation, "conversation-b");
  assert.ok(f.messages.every((message) => message.acknowledgement === null));
});

test("a consumed gesture keeps pending content checks until a changed pane revokes its proof", () => {
  const f = fixture({ marker: false, providerZero: true });
  f.foreground(true, 1, 1);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 1);
  f.resetCalls();
  f.renderMessage();
  f.flush();
  assert.equal(f.calls.contentContext, 1);
  assert.equal(f.messages.at(-1).acknowledgement, null);
  const beforeComplete = f.messages.length;
  f.window.__chatplusCompleteArrival(1);
  f.flush();
  assert.equal(f.messages.length, beforeComplete);
  f.resetCalls();
  f.renderMessage();
  f.flush();
  assert.equal(f.calls.contentContext, 0);
});

for (const source of ["chatplus-dom", "synology-chat-dom", "discord-dom"]) {
  test(`${source}: a fresh gesture in the old pane cannot acknowledge an unrendered native arrival`, () => {
    const f = fixture({ marker: false, source });
    f.foreground(true, 1, 1);
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.renderMessage();
    f.flush();
    assert.equal(
      f.messages.at(-1).acknowledgement,
      null,
      "a gesture before the new message rendered is no read proof",
    );
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.window.__chatplusIsViewingNotification({
      tag: "conversation-a",
      arrival: 1,
    });
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 1);
  });

  test(`${source}: background arrivals retain their content barrier through restore and stale projections`, () => {
    const f = fixture({ marker: false, source });
    f.foreground(false, 1, 2);
    f.window.__chatplusIsViewingNotification({
      tag: "conversation-a",
      arrival: 2,
      revision: 1,
    });
    f.flush();
    f.foreground(true, 2, 2);
    f.foreground(true, 2, 1);
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.renderMessage();
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 2);
  });

  test(`${source}: exact event-view proof releases only that arrival's read barrier`, () => {
    const f = fixture({ marker: false, source });
    f.foreground(true, 3, 4);
    assert.equal(
      f.window.__chatplusIsViewingNotification({
        tag: "conversation-a",
        arrival: 3,
      }),
      true,
    );
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 3);
    assert.deepEqual(f.messages.at(-1).readArrivals, [3]);
    assert.equal(
      f.window.__chatplusIsViewingNotification({
        tag: "conversation-a",
        arrival: 4,
      }),
      true,
    );
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 3);
    assert.deepEqual(f.messages.at(-1).readArrivals, [4, 3]);
  });
}

test("positive sidebar evidence alone cannot read an unseen arrival in the old content", () => {
  const f = fixture({ marker: true });
  f.foreground(true, 1, 1);
  f.gesture();
  f.badges(false);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.renderMessage();
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 1);
});

test("unrelated old-pane content changes never release an unknown native event", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "unrendered-message",
    arrival: 1,
  });
  f.renderMessage();
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  assert.deepEqual(f.messages.at(-1).readArrivals, []);
});

test("rendering only an older message cannot prove a newer completed native arrival", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
    revision: 1,
  });
  f.foreground(true, 2, 2);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 2,
    revision: 2,
  });
  f.renderMessage();
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  f.window.__chatplusAcceptRead([1]);
  f.renderMessage();
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 2);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
});

test("arrival history saturation keeps unread rather than evicting unknown events", () => {
  const f = fixture({ marker: false });
  for (let arrival = 1; arrival <= 257; arrival += 1)
    f.foreground(true, arrival, arrival);
  for (let arrival = 1; arrival <= 257; arrival += 1)
    f.window.__chatplusIsViewingNotification({
      tag: "conversation-a",
      arrival,
    });
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
});

test("a readonly query with stale renderer visibility cannot mint a lasting read proof", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1, 1);
  assert.equal(
    f.window.__chatplusIsViewingNotification({
      tag: "conversation-a",
      arrival: 1,
    }),
    true,
  );
  f.conversation("conversation-b");
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  assert.deepEqual(f.messages.at(-1).readArrivals, []);
});

test("a rejected native read cannot reuse old proofs in another conversation", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  // Native deliberately sends no acceptance: its foreground revalidation rejected this proposal.
  f.conversation("conversation-b");
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  assert.deepEqual(f.messages.at(-1).readArrivals, []);
});

test("native confirmation retires only accepted read events before reading another conversation", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.foreground(true, 2, 2);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-b",
    arrival: 2,
  });
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  f.window.__chatplusAcceptRead([1]);
  f.conversation("conversation-b");
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
});

test("reading one exact event progresses while another conversation keeps provider badges positive", () => {
  const f = fixture({ marker: true });
  f.foreground(true, 1, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.foreground(true, 2, 2);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-b",
    arrival: 2,
  });
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).hasUnread, true);
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  f.window.__chatplusAcceptRead([1]);
  f.conversation("conversation-b");
  f.badges(false);
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
});

test("exact event proofs progress through unknown aggregate UI without proposing a provider zero", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.aggregateUnavailable();
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  assert.equal(f.messages.at(-1).proofOnly, true);
  assert.equal(f.messages.at(-1).reason, "native-read-proof");
});

test("unread diagnostics remain observable without becoming unread state transitions", () => {
  const f = fixture();
  assert.equal(f.messages.length, 1);
  assert.deepEqual(
    f.diagnostics.map(({ event, source }) => ({ event, source })),
    [
      { event: "detected", source: "chatplus-dom" },
      { event: "normalized", source: "chatplus-dom" },
    ],
  );
  assert.ok(
    f.diagnostics.every((message) => message.chatplusUnreadDiagnostic === 1),
  );
  assert.ok(f.messages.every((message) => message.chatplusUnread === 1));
  f.badges(true);
  f.flush();
  assert.equal(f.messages.length, 1, "unchanged observations stay coalesced");
  assert.ok(
    f.diagnostics.some((message) => message.event === "duplicate-suppressed"),
    "production duplicate telemetry remains captured separately",
  );
  const notification = { type: "notification", tag: "message-arrival" };
  f.window.chrome.webview.postMessage(JSON.stringify(notification));
  assert.deepEqual(
    f.messages.at(-1),
    notification,
    "non-diagnostic bridge messages are retained",
  );
  assert.equal(f.allMessages.length, f.messages.length + f.diagnostics.length);
});

test("initial sidebar unread is observed and unchanged/missing provider state cannot invent a clear", () => {
  const f = fixture();
  assert.deepEqual(f.messages, [
    {
      chatplusUnread: 1,
      source: "chatplus-dom",
      hasUnread: true,
      count: null,
      reason: "badge-present",
      acknowledgement: null,
      readArrivals: [],
      providerRevision: 1,
      certainty: "known-unread",
      currentConversation: null,
    },
  ]);
  f.badges(true);
  f.badges(true);
  f.flush();
  assert.equal(f.messages.length, 1, "unchanged observations are coalesced");
  f.tabs(false);
  f.flush();
  assert.equal(f.messages.length, 2);
  assert.equal(
    f.messages.at(-1).hasUnread,
    null,
    "missing sidebar is unknown, even with a flashing unread title",
  );
  assert.equal(f.messages.at(-1).certainty, "unknown");
  assert.equal(f.messages.at(-1).acknowledgement, null);
});

test("selected provider removing badges while minimized/backgrounded has no read acknowledgement", () => {
  const f = fixture();
  f.foreground(false, 2);
  f.badges(false);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).hasUnread, false);
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "WebView focus and selection cannot acknowledge a read",
  );
  assert.equal(f.messages.at(-1).reason, "provider-empty");
});

test("foreground/service activation alone cannot acknowledge cached unread; trusted provider input and empty badges can", () => {
  const f = fixture();
  f.badges(false);
  f.foreground(true, 7);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.gesture({ trusted: false });
  f.flush();
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "synthetic provider input is not user activity",
  );
  f.gesture({ type: "keydown", key: "Tab" });
  f.flush();
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "tabbing through controls does not read messages",
  );
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 7);
  assert.equal(f.messages.at(-1).reason, "user-read-acknowledgement");
});

test("real foreground interaction allows provider read evidence without an arbitrary clear timer", () => {
  const f = fixture();
  f.foreground(true, 3);
  f.gesture({ type: "keydown" });
  f.flush();
  assert.equal(
    f.messages.at(-1).hasUnread,
    true,
    "a gesture alone never clears provider unread",
  );
  f.badges(false);
  f.flush();
  assert.equal(f.messages.at(-1).hasUnread, false);
  assert.equal(f.messages.at(-1).acknowledgement, 3);
  f.badges(true);
  f.flush();
  f.badges(false);
  f.flush();
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "a consumed gesture cannot acknowledge a later unread transition",
  );
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 3);
});

test("a trusted click before a later message cannot clear that message without new read input", () => {
  const f = fixture({ marker: false });
  f.foreground(true, 1);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 1);
  f.badges(true);
  f.flush();
  f.badges(false);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.foreground(true, 2);
  f.flush();
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "a new native incoming generation invalidates earlier provider input",
  );
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 2);
});

test("native visibility changes invalidate pending input acknowledgements before their microtask runs", () => {
  const f = fixture();
  f.foreground(true, 1);
  f.gesture();
  f.badges(false);
  f.foreground(false, 2);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.foreground(true, 3);
  f.flush();
  assert.equal(
    f.messages.at(-1).acknowledgement,
    null,
    "restore/notification activation is not a provider gesture",
  );
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 3);
});

test("a new native message invalidates a queued gesture without requiring a focus transition", () => {
  const f = fixture();
  f.foreground(true, 1);
  f.gesture();
  f.badges(false);
  f.foreground(true, 2);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 2);
});

test("an older native visibility snapshot cannot overwrite the current generation", () => {
  const f = fixture();
  f.foreground(true, 2);
  f.foreground(false, 1);
  f.badges(false);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 2);
});

test("provider document focus or visibility alone cannot authorize a read acknowledgement", () => {
  for (const visibility of ["hidden", "visible"]) {
    const f = fixture();
    f.foreground(true);
    f.document.visibilityState = visibility;
    if (visibility === "visible") f.focus(false);
    f.badges(false);
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
  }
});

test("flashing document title cannot create unread when sidebar is unavailable", () => {
  const f = fixture({ present: false });
  f.flush();
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].hasUnread, null);
  assert.equal(f.messages[0].certainty, "unknown");
  assert.equal(f.messages[0].acknowledgement, null);
});

test("explicit Discord current acknowledgement retires only the visible channel's exact arrivals", () => {
  const f = fixture({
    source: "discord-dom",
    providerZero: true,
    marker: false,
  });
  f.foreground(true, 4, 2);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-b",
    arrival: 2,
  });
  f.flush();
  // A native rail menu owns keyboard focus; selected native foreground remains.
  f.focus(false);
  assert.equal(f.window.__chatplusMarkCurrentRead(), true);
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  assert.equal(
    f.messages.at(-1).readScope,
    undefined,
    "explicit current never expands to provider-zero",
  );
  assert.equal(f.messages.at(-1).reason, "explicit-current-local");
  f.window.__chatplusAcceptRead([1]);
  assert.equal(
    f.window.__chatplusMarkCurrentRead(),
    false,
    "unrelated channel is retained",
  );
  f.conversation("conversation-b");
  assert.equal(f.window.__chatplusMarkCurrentRead(), true);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
});

test("explicit current cannot acknowledge an inactive/hidden/history/unsupported service", () => {
  for (const source of [
    "discord-dom",
    "whatsapp-dom",
    "chatplus-dom",
    "synology-chat-dom",
  ]) {
    const f = fixture({ source });
    f.foreground(false, 2, 1);
    f.window.__chatplusIsViewingNotification({
      tag: "conversation-a",
      arrival: 1,
    });
    assert.equal(f.window.__chatplusMarkCurrentRead(), false);
    f.foreground(true, 3, 1);
    f.conversation("conversation-a", false);
    assert.equal(f.window.__chatplusMarkCurrentRead(), false);
    f.conversation("conversation-a", true);
    f.document.visibilityState = "hidden";
    assert.equal(f.window.__chatplusMarkCurrentRead(), false);
    f.document.visibilityState = "visible";
    assert.equal(
      f.window.__chatplusMarkCurrentRead(),
      source === "discord-dom",
    );
  }
});

test("explicit current reports a failed bridge send and retains exact arrivals for retry", () => {
  const f = fixture({ source: "discord-dom" });
  f.foreground(true, 3, 1);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  f.flush();
  const send = f.window.chrome.webview.postMessage;
  f.window.chrome.webview.postMessage = () => {
    throw new Error("revoked native bridge");
  };
  assert.equal(f.window.__chatplusMarkCurrentRead(), false);
  f.window.chrome.webview.postMessage = send;
  assert.equal(f.window.__chatplusMarkCurrentRead(), true);
  assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
});

test("explicit local all retires only arrivals through its native boundary and does not mix instances", () => {
  const first = fixture({ source: "discord-dom", marker: false });
  const second = fixture({ source: "discord-dom", marker: false });
  for (const f of [first, second]) {
    f.foreground(true, 3, 2);
    for (const arrival of [1, 2])
      f.window.__chatplusIsViewingNotification({
        tag: "conversation-a",
        arrival,
      });
  }
  first.window.__chatplusAcknowledgeAllLocal(1);
  assert.equal(first.window.__chatplusMarkCurrentRead(), true);
  assert.deepEqual(first.messages.at(-1).readArrivals, [2]);
  assert.equal(second.window.__chatplusMarkCurrentRead(), true);
  assert.deepEqual([...second.messages.at(-1).readArrivals].sort(), [1, 2]);
  first.window.__chatplusAcknowledgeAllLocal(2);
  first.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 1,
  });
  first.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 2,
  });
  assert.equal(first.window.__chatplusMarkCurrentRead(), false);
  first.window.__chatplusSetForeground(true, 4, 3);
  first.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 3,
  });
  assert.equal(first.window.__chatplusMarkCurrentRead(), true);
  assert.deepEqual(first.messages.at(-1).readArrivals, [3]);
});

for (const source of ["chatplus-dom", "synology-chat-dom", "discord-dom"]) {
  test(`${source}: logically focused selected provider cannot acknowledge while host is minimized or backgrounded`, () => {
    const f = fixture({ source });
    f.foreground(false, 8);
    f.badges(false);
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).source, source);
    assert.equal(f.messages.at(-1).acknowledgement, null);
    assert.equal(
      f.window.__chatplusIsViewingNotification({ tag: "conversation-a" }),
      false,
    );
  });
  test(`${source}: read acknowledgement belongs to the interacted conversation at its latest messages`, () => {
    const f = fixture({ source });
    f.foreground(true, 9);
    f.gesture();
    f.conversation("conversation-b");
    f.badges(false);
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.gesture({ inConversation: false });
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.conversation("conversation-b", false);
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.conversation("conversation-b", true);
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 9);
  });
  test(`${source}: suppression needs matching conversation evidence and real host foreground`, () => {
    const f = fixture({ source });
    f.foreground(true, 10);
    f.flush();
    const viewed = f.window.__chatplusIsViewingNotification;
    assert.equal(viewed({ tag: "conversation-a" }), true);
    assert.equal(viewed({ tag: "conversation-b" }), false);
    f.conversation("conversation-a", false);
    assert.equal(viewed({ tag: "conversation-a" }), false);
    f.conversation("conversation-a", true);
    f.tabs(false);
    assert.equal(viewed({ tag: "conversation-a" }), false);
    f.tabs(true);
    f.foreground(false, 11);
    assert.equal(viewed({ tag: "conversation-a" }), false);
  });
}

test("unmount removes provider listeners and native script hooks", () => {
  const f = fixture();
  f.badges(false);
  const count = f.messages.length;
  f.stop();
  f.flush();
  assert.equal(f.messages.length, count);
  assert.equal(f.window.__chatplusSetForeground, undefined);
  assert.equal(f.window.__chatplusIsViewingNotification, undefined);
});

test("trusted scrolling can acknowledge reaching latest messages but not an older viewport", () => {
  const f = fixture();
  f.foreground(true, 12);
  f.conversation("conversation-a", false);
  f.gesture({ type: "wheel" });
  f.badges(false);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.conversation("conversation-a", true);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 12);
});

for (const source of ["chatplus-dom", "synology-chat-dom", "discord-dom"]) {
  test(`${source}: provider zero plus new trusted conversation input releases unmapped completed arrivals`, () => {
    const f = fixture({ marker: false, source, providerZero: true });
    f.foreground(false, 1, 1);
    f.window.__chatplusIsViewingNotification({ tag: "", arrival: 1 });
    f.flush();
    f.foreground(true, 2, 1);
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.gesture({ trusted: false, type: "input" });
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    // Swiph3l: Providers may finish rendering before the native query; requiring
    // a later content mutation would recreate the sticky unread after typing.
    f.gesture({ type: "input" });
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 2);
    assert.equal(f.messages.at(-1).readScope, "provider-zero");
    assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
  });
}

test("provider zero cannot reuse input across content, conversation, visibility or arrival changes", () => {
  for (const change of [
    (f) => f.renderMessage(),
    (f) => f.conversation("conversation-b"),
    (f) => f.foreground(false, 2, 1),
    (f) => f.foreground(true, 2, 2),
    (f) => f.window.__chatplusIsViewingNotification({ tag: "", arrival: 2 }),
  ]) {
    const f = fixture({ marker: false, providerZero: true });
    f.foreground(true, 1, 1);
    f.gesture();
    change(f);
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    assert.equal(f.messages.at(-1).readScope, undefined);
  }
});

test("provider zero can recover saturated arrival history only through new trusted foreground read evidence", () => {
  const f = fixture({ marker: false, providerZero: true });
  for (let arrival = 1; arrival <= 257; arrival += 1)
    f.foreground(false, arrival, arrival);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.foreground(true, 258, 257);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, null);
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  assert.equal(f.messages.at(-1).readArrivals.length, 256);
  f.window.__chatplusAcceptRead(f.messages.at(-1).readArrivals, 257);
  f.window.__chatplusAcceptRead([257], 257);
  f.foreground(true, 259, 258);
  f.window.__chatplusIsViewingNotification({
    tag: "conversation-a",
    arrival: 258,
  });
  f.badges(true);
  f.flush();
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [258]);
  assert.equal(f.messages.at(-1).readScope, undefined);
});

for (const aggregate of ["positive", "unknown", "empty"]) {
  function exactReadFixture() {
    const f = fixture({
      marker: aggregate === "positive",
      source: "discord-dom",
    });
    f.foreground(true, 7, 1);
    f.window.__chatplusIsViewingNotification({
      tag: "conversation-a",
      arrival: 1,
    });
    if (aggregate === "unknown") f.aggregateUnavailable();
    f.gesture();
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, 7);
    assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
    assert.equal(f.messages.at(-1).readScope, undefined);
    return f;
  }

  test(`native completion retries an exact ${aggregate} proof without another gesture and retires accepted evidence`, () => {
    const f = exactReadFixture();
    const beforeComplete = f.messages.length;
    // Native withheld acceptance while the arrival's viewing query was pending.
    f.window.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(f.messages.length, beforeComplete + 1);
    assert.equal(f.messages.at(-1).acknowledgement, 7);
    assert.deepEqual(f.messages.at(-1).readArrivals, [1]);
    assert.equal(f.messages.at(-1).hasUnread, aggregate === "positive");
    assert.equal(
      f.messages.at(-1).proofOnly,
      aggregate === "unknown" || undefined,
    );
    assert.equal(f.messages.at(-1).readScope, undefined);
    f.window.__chatplusAcceptRead([1]);
    f.flush();
    const accepted = f.messages.length;
    f.window.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(f.messages.length, accepted);
  });

  for (const [name, change] of [
    ["content replacement", (f) => f.renderMessage()],
    ["navigation", (f) => f.conversation("conversation-b")],
    ["browser blur", (f) => f.focus(false)],
    ["native foreground loss", (f) => f.foreground(false, 8, 1)],
    ["generation change", (f) => f.foreground(true, 8, 1)],
    ["new arrival", (f) => f.foreground(true, 7, 2)],
    [
      "early new arrival query",
      (f) =>
        f.window.__chatplusIsViewingNotification({
          tag: "conversation-a",
          arrival: 2,
        }),
    ],
  ]) {
    test(`an exact ${aggregate} retry cannot survive ${name}`, () => {
      const f = exactReadFixture();
      change(f);
      f.flush();
      const beforeComplete = f.messages.length;
      f.window.__chatplusCompleteArrival(1);
      f.flush();
      assert.equal(f.messages.length, beforeComplete);
    });
  }

  for (const [name, leave, restore] of [
    [
      "navigation",
      (f) => f.conversation("conversation-b"),
      (f) => f.conversation("conversation-a"),
    ],
    ["content", (f) => f.renderMessage(), (f) => f.renderMessage(0)],
    [
      "latest viewport",
      (f) => f.conversation("conversation-a", false),
      (f) => f.conversation("conversation-a", true),
    ],
    ["mounted content", (f) => f.tabs(false), (f) => f.tabs(true)],
  ]) {
    test(`an exact ${aggregate} retry cannot revive when ${name} returns after an observed change`, () => {
      const f = exactReadFixture();
      leave(f);
      f.flush();
      restore(f);
      f.flush();
      const beforeComplete = f.messages.length;
      f.window.__chatplusCompleteArrival(1);
      f.flush();
      assert.equal(f.messages.length, beforeComplete);
    });
  }
}

test("exact completion retries only pending visible arrivals while another conversation remains unread", () => {
  const f = fixture({ marker: true, source: "discord-dom" });
  f.foreground(true, 9, 3);
  for (const arrival of [1, 2, 3])
    f.window.__chatplusIsViewingNotification({
      tag: arrival === 3 ? "conversation-b" : "conversation-a",
      arrival,
    });
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [1, 2]);
  f.window.__chatplusAcceptRead([1]);
  f.flush();
  f.window.__chatplusCompleteArrival(2);
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 9);
  assert.equal(f.messages.at(-1).hasUnread, true);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
  assert.equal(f.messages.at(-1).readScope, undefined);
  f.window.__chatplusAcceptRead([2]);
  f.flush();
  f.conversation("conversation-b");
  f.gesture();
  f.flush();
  assert.equal(f.messages.at(-1).acknowledgement, 9);
  assert.deepEqual(f.messages.at(-1).readArrivals, [3]);
});

test("native completion retries a still-current trusted zero after a pending arrival without another user gesture", () => {
  const f = fixture({ marker: false, providerZero: true });
  f.foreground(true, 1, 2);
  f.window.__chatplusIsViewingNotification({ tag: "", arrival: 1 });
  f.gesture({ type: "input" });
  f.flush();
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  assert.deepEqual(f.messages.at(-1).readArrivals, [2, 1]);
  // Native accepts only the completed first event; the second still has a query.
  f.window.__chatplusAcceptRead([1]);
  f.flush();
  const beforeComplete = f.messages.length;
  f.window.__chatplusCompleteArrival(2);
  f.flush();
  assert.equal(f.messages.length, beforeComplete + 1);
  assert.equal(f.messages.at(-1).acknowledgement, 1);
  assert.deepEqual(f.messages.at(-1).readArrivals, [2]);
  f.window.__chatplusAcceptRead([2], 2);
  f.flush();
  const accepted = f.messages.length;
  f.window.__chatplusCompleteArrival(2);
  f.flush();
  assert.equal(f.messages.length, accepted, "accepted reads cannot be retried");
});

test("a replacement document retries provider zero for older queries it never retained", () => {
  const f = fixture({ marker: false, providerZero: true });
  // Only the latest arrival is projected into the replacement document.
  f.foreground(true, 7, 3);
  f.gesture();
  f.flush();
  assert.deepEqual(f.messages.at(-1).readArrivals, [3]);
  for (const [accepted, completed] of [
    [3, 2],
    [2, 1],
  ]) {
    f.window.__chatplusAcceptRead([accepted], null);
    f.flush();
    const before = f.messages.length;
    f.window.__chatplusCompleteArrival(completed);
    f.flush();
    assert.equal(f.messages.length, before + 1);
    assert.equal(f.messages.at(-1).acknowledgement, 7);
    assert.equal(f.messages.at(-1).readScope, "provider-zero");
    assert.deepEqual(f.messages.at(-1).readArrivals, []);
  }
  f.window.__chatplusAcceptRead([1, 3], 3);
  f.flush();
  const done = f.messages.length;
  f.window.__chatplusCompleteArrival(1);
  f.flush();
  assert.equal(f.messages.length, done);
});

test("partial native acceptance cannot revive an invalidated provider zero", () => {
  for (const change of [
    (f) => f.badges(true),
    (f) => f.aggregateUnavailable(),
    (f) => f.foreground(true, 8, 3),
    (f) => f.renderMessage(),
  ]) {
    const f = fixture({ marker: false, providerZero: true });
    f.foreground(true, 7, 2);
    f.gesture();
    f.flush();
    f.window.__chatplusAcceptRead([2], null);
    change(f);
    f.flush();
    f.aggregateUnavailable(false);
    f.badges(false);
    f.flush();
    const before = f.messages.length;
    f.window.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(f.messages.length, before);
  }
});

test("native completion cannot invent a gesture or revive a read after context, visibility or arrival changes", () => {
  for (const change of [
    (f) => f.renderMessage(),
    (f) => f.conversation("conversation-b"),
    (f) => f.foreground(false, 2, 1),
    (f) => f.foreground(true, 2, 2),
  ]) {
    const f = fixture({ marker: false, providerZero: true });
    f.foreground(true, 1, 1);
    f.flush();
    f.window.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(f.messages.at(-1).acknowledgement, null);
    f.gesture();
    f.flush();
    change(f);
    f.flush();
    const beforeComplete = f.messages.length;
    f.window.__chatplusCompleteArrival(1);
    f.flush();
    assert.equal(f.messages.length, beforeComplete);
  }
});

test("a saturated retained history preserves the read candidate until the dropped newest pending arrival completes", () => {
  const f = fixture({ marker: false, providerZero: true });
  for (let arrival = 1; arrival <= 257; arrival += 1)
    f.foreground(false, arrival, arrival);
  f.foreground(true, 258, 257);
  f.gesture({ type: "input" });
  f.flush();
  const completed = f.messages.at(-1).readArrivals;
  assert.equal(completed.length, 256);
  f.window.__chatplusAcceptRead(completed);
  f.flush();
  const beforeComplete = f.messages.length;
  f.window.__chatplusCompleteArrival(257);
  f.flush();
  assert.equal(f.messages.length, beforeComplete + 1);
  assert.equal(f.messages.at(-1).readScope, "provider-zero");
  f.window.__chatplusAcceptRead([257], 257);
  f.flush();
  const accepted = f.messages.length;
  f.window.__chatplusCompleteArrival(257);
  f.flush();
  assert.equal(f.messages.length, accepted);
});
