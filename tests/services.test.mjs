import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";
import { runInNewContext } from "node:vm";

const result = await build({
  entryPoints: ["src/ui/services.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "railUi",
  plugins: [
    {
      name: "native-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/api\// }, ({ path }) => ({
          path,
          namespace: "native-fixture",
        }));
        builder.onLoad(
          { filter: /.*/, namespace: "native-fixture" },
          ({ path }) => ({
            contents: path.endsWith("core")
              ? "export const invoke = (...args) => globalThis.nativeInvoke(...args)"
              : "export const listen = (...args) => globalThis.nativeListen(...args)",
            loader: "js",
          }),
        );
        builder.onLoad({ filter: /[\\/]theme[\\/]theme\.ts$/ }, () => ({
          contents: "export const bindShellTheme = async () => {}",
          loader: "js",
        }));
      },
    },
  ],
});

test("an empty workspace offers the normal Add service flow without a provider assumption", async () => {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  const settings = {
    onboardingCompleted: true,
    services: [],
    activeService: null,
    includeBetaUpdates: false,
  };
  const calls = [],
    events = new Map();
  const context = {
    window,
    document,
    nativeInvoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "get_settings") return settings;
    },
    nativeListen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
  };
  runInNewContext(result.outputFiles[0].text, context);
  await context.railUi.renderServices();
  assert.equal(document.querySelectorAll(".rail-services button").length, 0);
  assert.equal(
    document.querySelector(".workspace-empty h1").textContent,
    "No services configured.",
  );
  document.querySelector(".workspace-empty button").click();
  document.querySelector('[data-rail-key="add"]').click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    calls
      .filter((call) => call.command === "open_settings")
      .map((call) => call.args.section),
    ["services-add", "services-add"],
  );
  events.get("services-changed")({
    payload: {
      ...settings,
      services: [
        {
          id: "community",
          provider: "discord",
          name: "Community",
          enabled: true,
        },
      ],
      activeService: "community",
    },
  });
  assert.equal(document.querySelector(".workspace-empty"), null);
  assert.equal(document.querySelectorAll(".rail-services button").length, 1);
});

test("two Discord instances keep separate rail identities and configured-name tooltips", async () => {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  const settings = {
    activeService: "personal",
    services: [
      {
        id: "personal",
        provider: "discord",
        name: "Personal Discord",
        enabled: true,
      },
      {
        id: "work",
        provider: "discord",
        name: "GameDev Discord",
        enabled: true,
      },
      {
        id: "chatplus",
        provider: "synology-chatplus",
        name: "Home ChatPlus",
        enabled: true,
      },
    ],
  };
  const calls = [],
    events = new Map();
  const context = {
    window,
    document,
    nativeInvoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "get_settings") return settings;
    },
    nativeListen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
  };
  runInNewContext(result.outputFiles[0].text, context);
  await context.railUi.renderServices();
  const buttons = [...document.querySelectorAll(".rail-services button")];
  assert.equal(buttons.length, 3);
  assert.match(buttons[0].title, /^Personal Discord/);
  assert.match(buttons[1].title, /^GameDev Discord/);
  assert.equal(
    buttons[0].querySelector("img").src,
    buttons[1].querySelector("img").src,
  );
  for (const button of buttons.slice(0, 2))
    button.dispatchEvent(new window.Event("click"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    calls.filter((x) => x.command === "activate_service").map((x) => x.args.id),
    ["personal", "work"],
  );
  events.get("services-changed")({
    payload: { ...settings, activeService: "work" },
  });
  assert.equal(
    document
      .querySelector('[data-rail-key="personal"]')
      .getAttribute("aria-pressed"),
    "false",
  );
  assert.equal(
    document
      .querySelector('[data-rail-key="work"]')
      .getAttribute("aria-pressed"),
    "true",
  );
});

test("service rail filters disabled services, routes activation and keeps unread per service", async () => {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  const calls = [],
    events = new Map();
  const settings = {
    activeService: "a",
    services: [
      {
        id: "a",
        provider: "synology-chatplus",
        name: "ChatPlus",
        enabled: true,
      },
      {
        id: "b",
        provider: "slack",
        name: '<img src=x onerror="bad()">',
        enabled: true,
      },
      {
        id: "disabled",
        provider: "synology-chat",
        name: "Disabled",
        enabled: false,
      },
    ],
  };
  const context = {
    window,
    document,
    nativeInvoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "get_settings") return settings;
    },
    nativeListen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
  };
  let focused = null;
  Object.defineProperty(document, "activeElement", { get: () => focused });
  document.hasFocus = () => true;
  window.HTMLElement.prototype.focus = function () {
    focused = this;
  };
  runInNewContext(result.outputFiles[0].text, context);
  await context.railUi.renderServices();
  let buttons = [
    ...document.querySelectorAll(".rail-services button[data-service]"),
  ];
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
  assert.match(buttons[1].title, /Experimental/);
  assert.equal(
    document.querySelector('img[src="x"]'),
    null,
    "names are never markup",
  );
  assert.equal(document.querySelectorAll(".provider-icon").length, 2);
  assert.notEqual(
    buttons[0].querySelector("img").src,
    buttons[1].querySelector("img").src,
  );
  assert.match(buttons[1].title, /Slack/);
  assert.deepEqual(
    [...document.querySelectorAll(".rail-actions button")].map((x) => x.title),
    ["Quick Switch", "Notification Center", "Add service", "Settings"],
  );
  buttons[1].dispatchEvent(new window.Event("click"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.at(-1).command, "activate_service");
  assert.equal(calls.at(-1).args.id, "b");
  buttons[1].focus();
  events.get("service-unread")({
    payload: {
      revision: 1,
      services: { a: { hasUnread: true }, b: { hasUnread: false } },
      aggregate: { hasUnread: true },
    },
  });
  events.get("services-changed")({
    payload: { ...settings, activeService: "b" },
  });
  buttons = [
    ...document.querySelectorAll(".rail-services button[data-service]"),
  ];
  assert.ok(buttons[0].classList.contains("has-unread"));
  assert.match(buttons[0].getAttribute("aria-label"), /unread messages/);
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  assert.ok(!buttons[1].classList.contains("has-unread"));
  assert.equal(
    document.activeElement.dataset.railKey,
    "b",
    "unread and active-state rendering keep keyboard focus",
  );
});

async function contextFixture(mediaInvoke = () => undefined) {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main><p id="outside">Outside</p></body></html>',
  );
  const calls = [],
    events = new Map(),
    pending = [];
  const settings = {
    activeService: "first",
    services: [
      {
        id: "first",
        provider: "synology-chatplus",
        name: "First service",
        enabled: true,
      },
      {
        id: "second",
        provider: "discord",
        name: "Second service",
        enabled: true,
      },
    ],
  };
  let focused = null,
    railFocused = true,
    fail = false;
  Object.defineProperty(document, "activeElement", { get: () => focused });
  document.hasFocus = () => railFocused;
  window.HTMLElement.prototype.focus = function () {
    focused = this;
  };
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { right: 48, top: this.dataset.railKey === "second" ? 104 : 64 };
  };
  const context = {
    window,
    document,
    nativeInvoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "get_settings") return settings;
      if (command === "show_service_context_menu") {
        if (fail) throw new Error("Fixture failure");
        await new Promise((resolve) => pending.push(resolve));
      }
      if (command === "save_sidebar") {
        settings.sidebar = JSON.parse(JSON.stringify(args.sidebar));
        events.get("services-changed")({ payload: settings });
        return settings;
      }
      return mediaInvoke(command, args, events);
    },
    nativeListen: async (event, callback) => {
      events.set(event, callback);
      return () => {};
    },
  };
  runInNewContext(result.outputFiles[0].text, context);
  await context.railUi.renderServices();
  const dispatch = (element, type, props = {}) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, props);
    element.dispatchEvent(event);
    return event;
  };
  return {
    document,
    calls,
    events,
    settings,
    dispatch,
    button: (id) => document.querySelector(`[data-rail-key="${id}"]`),
    menus: () =>
      calls.filter((call) => call.command === "show_service_context_menu"),
    dismiss: (index = pending.length - 1) => pending[index](),
    moveFocusOutside: () => {
      railFocused = false;
      document.getElementById("outside").focus();
    },
    blurShell: () => {
      railFocused = false;
    },
    fail: () => {
      fail = true;
    },
    flush: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

async function switchingFixture() {
  const pending = [];
  const f = await contextFixture((command) => {
    if (command === "activate_service")
      return new Promise((resolve, reject) =>
        pending.push({ resolve, reject }),
      );
  });
  const activations = () =>
    f.calls
      .filter((c) => c.command === "activate_service")
      .map((c) => c.args.id);
  return { ...f, activations, pending };
}

test("a burst of rail and Quick Switch requests keeps only the last waiting selection", async () => {
  const f = await switchingFixture();
  for (let i = 0; i < 50; i++) f.button(i % 2 ? "first" : "second").click();
  assert.deepEqual(f.activations(), ["second"]);
  f.button("settings").click();
  assert.equal(f.calls.at(-1).command, "open_settings");
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "first"]);
  f.button("second").click();
  f.events.get("quick-switch")({});
  f.document.querySelector('[data-choice="service:first"]').click();
  f.pending[1].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "first"]);
  f.button("first").click();
  assert.deepEqual(
    f.activations(),
    ["second", "first", "first"],
    "a fresh click can refocus the active provider",
  );
  f.pending[2].resolve();
});

test("failed service switches release the pending selection and never revive removed profiles", async () => {
  const f = await switchingFixture();
  f.button("first").click();
  f.button("second").click();
  f.pending[0].reject(new Error("Service unavailable"));
  await f.flush();
  assert.deepEqual(f.activations(), ["first", "second"]);
  f.button("first").click();
  f.events.get("services-changed")({
    payload: {
      ...f.settings,
      services: [f.settings.services[1]],
      activeService: "second",
    },
  });
  f.events.get("services-changed")({ payload: f.settings });
  f.pending[1].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["first", "second"]);
  f.button("first").click();
  assert.deepEqual(f.activations(), ["first", "second", "first"]);
  f.pending[2].resolve();
});

test("a repeat click retries a failed activation and a replacement session cannot inherit a queued click", async () => {
  const f = await switchingFixture();
  f.button("second").click();
  f.button("second").click();
  f.pending[0].reject(new Error("Service unavailable"));
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "second"]);
  f.button("first").click();
  f.events.get("services-changed")({
    payload: {
      ...f.settings,
      services: [
        { ...f.settings.services[0], url: "https://replacement.test/" },
        f.settings.services[1],
      ],
    },
  });
  f.pending[1].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "second"]);
});

test("selection acknowledgements preserve a press in progress on Settings and other service icons", async () => {
  const f = await contextFixture();
  const settings = f.button("settings");
  const second = f.button("second");
  f.dispatch(settings, "pointerdown");
  f.events.get("services-changed")({
    payload: {
      ...f.settings,
      activeService: "second",
      serverUrl: "https://example.test/",
    },
  });
  assert.ok(settings.isConnected);
  assert.equal(f.button("second"), second);
  assert.equal(second.getAttribute("aria-pressed"), "true");
  assert.equal(f.button("first").getAttribute("aria-pressed"), "false");
  f.dispatch(settings, "pointerup");
  settings.click();
  assert.equal(f.calls.at(-1).command, "open_settings");
});

test("right-click suppresses only service icon menus and targets the clicked service without activating it", async () => {
  const f = await contextFixture();
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { first: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  const event = f.dispatch(
    f.button("second").querySelector("img"),
    "contextmenu",
    { clientX: 32, clientY: 125 },
  );
  assert.equal(event.defaultPrevented, true);
  assert.equal(f.menus()[0].args.id, "second");
  assert.equal(f.menus()[0].args.x, 32);
  assert.equal(f.menus()[0].args.y, 125);
  assert.equal(f.button("second").getAttribute("aria-haspopup"), "menu");
  assert.equal(f.button("first").getAttribute("aria-pressed"), "true");
  assert.ok(f.button("first").classList.contains("has-unread"));
  assert.equal(
    f.calls.filter((call) => call.command === "activate_service").length,
    0,
  );
  for (const element of [
    f.document.body,
    f.document.querySelector(".rail-brand"),
    f.document.querySelector(".rail-actions button"),
  ]) {
    assert.equal(
      f.dispatch(element, "contextmenu", { clientX: 20, clientY: 20 })
        .defaultPrevented,
      false,
    );
  }
  assert.equal(f.menus().length, 1);
  f.dismiss();
  await f.flush();
});

test("keyboard context menu uses the current icon rectangle, including a scrolled rail", async () => {
  const f = await contextFixture();
  const button = f.button("second");
  button.getBoundingClientRect = () => ({ right: 46, top: 21 });
  assert.equal(
    f.dispatch(button, "keydown", { key: "F10", shiftKey: true })
      .defaultPrevented,
    true,
  );
  assert.equal(f.menus()[0].args.id, "second");
  assert.equal(f.menus()[0].args.x, 46);
  assert.equal(f.menus()[0].args.y, 21, "uses visible rect, not scroll offset");
  f.dismiss();
  await f.flush();
  assert.equal(
    f.dispatch(button, "keydown", { key: "ContextMenu" }).defaultPrevented,
    true,
  );
  assert.equal(f.menus().length, 2);
  f.dismiss();
  await f.flush();
});

test("native-menu dismissal restores a replaced trigger but never steals outside focus", async () => {
  const f = await contextFixture();
  f.dispatch(f.button("first"), "contextmenu", { clientX: 25, clientY: 70 });
  // Native menu handles Escape/outside click; the rail must leave these events untouched.
  assert.equal(
    f.dispatch(f.button("first"), "keydown", { key: "Escape" })
      .defaultPrevented,
    false,
  );
  assert.equal(
    f.dispatch(f.document.getElementById("outside"), "click").defaultPrevented,
    false,
  );
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { first: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  f.dismiss();
  await f.flush();
  assert.equal(f.document.activeElement, f.button("first"));
  f.dispatch(f.button("second"), "contextmenu", { clientX: 25, clientY: 110 });
  f.moveFocusOutside();
  f.dismiss();
  await f.flush();
  assert.equal(f.document.activeElement.id, "outside");
});

test("right-click on another service supersedes context and stale completion cannot steal its focus", async () => {
  const f = await contextFixture();
  f.dispatch(f.button("first"), "contextmenu", { clientX: 25, clientY: 70 });
  f.dispatch(f.button("second"), "contextmenu", { clientX: 25, clientY: 110 });
  assert.deepEqual(
    f.menus().map((call) => call.args.id),
    ["first", "second"],
  );
  f.dismiss(0);
  await f.flush();
  assert.equal(f.document.activeElement, f.button("second"));
  f.dismiss(1);
  await f.flush();
});

test("unread refresh never steals focus from a provider while the shell retains a stale activeElement", async () => {
  const f = await contextFixture();
  const oldButton = f.button("first");
  oldButton.focus();
  f.blurShell();
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { first: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  assert.equal(
    f.document.activeElement,
    oldButton,
    "no focus() call is made by the inactive shell",
  );
  assert.equal(f.button("first"), oldButton);
  assert.ok(f.button("first").classList.contains("has-unread"));
});

test("a failed native popup reports an accessible error without changing active/unread state", async () => {
  const f = await contextFixture();
  f.fail();
  f.dispatch(f.button("second"), "contextmenu", { clientX: 25, clientY: 110 });
  await f.flush();
  assert.match(
    f.document.getElementById("rail-status").textContent,
    /Could not open the service menu/,
  );
  assert.equal(f.button("first").getAttribute("aria-pressed"), "true");
});

test("saved display-name changes refresh the rail immediately with stable icon, ID and unread state", async () => {
  const f = await contextFixture();
  const icon = f.button("first").querySelector("img").src;
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { first: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  const settings = structuredClone(f.settings);
  settings.services[0].name = "Renamed service";
  f.events.get("services-changed")({ payload: settings });
  assert.match(f.button("first").title, /^Renamed service/);
  assert.equal(f.button("first").querySelector("img").src, icon);
  assert.equal(f.button("first").getAttribute("aria-pressed"), "true");
  assert.ok(f.button("first").classList.contains("has-unread"));
});

test("sidebar follows native multi-service snapshots and cannot resurrect dots from older revisions after clearing", async () => {
  const f = await contextFixture();
  const emit = (revision, first, second) => {
    const payload = {
      revision,
      services: {
        first: { hasUnread: first },
        second: { hasUnread: second },
      },
      aggregate: { hasUnread: first || second },
    };
    f.events.get("service-unread")({ payload });
    for (const id of ["first", "second"])
      assert.equal(
        f.button(id).classList.contains("has-unread"),
        payload.services[id].hasUnread,
      );
    assert.equal(
      [...f.document.querySelectorAll(".rail-services button")].some((button) =>
        button.classList.contains("has-unread"),
      ),
      payload.aggregate.hasUnread,
      "sidebar and tray aggregate derive from the same native transition",
    );
    return payload;
  };
  const both = emit(1, true, true);
  emit(2, false, true);
  emit(3, false, false);
  f.events.get("service-unread")({ payload: both });
  assert.equal(f.button("first").classList.contains("has-unread"), false);
  assert.equal(f.button("second").classList.contains("has-unread"), false);
});

test("stale and current unread snapshots preserve the focused rail button", async () => {
  const f = await contextFixture();
  const emit = (revision, hasUnread) => {
    f.events.get("service-unread")({
      payload: {
        revision,
        services: { first: { hasUnread } },
        aggregate: { hasUnread },
      },
    });
  };
  emit(3, false);
  const rail = f.document.querySelector(".service-rail");
  const button = f.button("first");
  button.focus();
  for (let index = 0; index < 100; index += 1) emit(2, true);
  assert.equal(f.document.querySelector(".service-rail"), rail);
  assert.equal(f.button("first"), button);
  assert.equal(f.document.activeElement, button);
  assert.equal(button.classList.contains("has-unread"), false);
  emit(4, true);
  assert.equal(f.document.querySelector(".service-rail"), rail);
  assert.equal(f.button("first"), button);
  assert.equal(f.button("first").classList.contains("has-unread"), true);
  assert.equal(f.document.activeElement, f.button("first"));
});

test("startup applies the newest unread revision and prefers live events on ties", async () => {
  const snapshot = (revision, hasUnread) => ({
    revision,
    services: {
      first: { hasUnread },
      second: { hasUnread: true },
    },
    aggregate: { hasUnread: true },
  });
  for (const [event, reply] of [
    [snapshot(3, true), snapshot(4, false)],
    [snapshot(4, false), snapshot(3, true)],
    [snapshot(4, false), snapshot(4, true)],
  ]) {
    const f = await contextFixture((command, args, events) => {
      if (command !== "get_unread_state") return;
      events.get("service-unread")({ payload: event });
      return reply;
    });
    assert.ok(!f.button("first").querySelector(".rail-unread-marker"));
    assert.ok(f.button("second").querySelector(".rail-unread-marker"));
  }
});

test("the native unread snapshot IPC supplies the same initial per-service sidebar state", async () => {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  const settings = {
    activeService: "first",
    services: [
      {
        id: "first",
        provider: "synology-chatplus",
        name: "First",
        enabled: true,
      },
      { id: "second", provider: "discord", name: "Second", enabled: true },
    ],
  };
  const native = {
    revision: 7,
    services: { first: { hasUnread: false }, second: { hasUnread: true } },
    aggregate: { hasUnread: true },
  };
  const context = {
    window,
    document,
    nativeInvoke: async (command) => {
      if (command === "get_settings") return settings;
      if (command === "get_unread_state") return native;
    },
    nativeListen: async () => () => {},
  };
  runInNewContext(result.outputFiles[0].text, context);
  await context.railUi.renderServices();
  for (const id of ["first", "second"])
    assert.equal(
      document
        .querySelector(`[data-rail-key="${id}"]`)
        .classList.contains("has-unread"),
      native.services[id].hasUnread,
    );
  assert.equal(
    document.querySelectorAll(".rail-services .has-unread").length,
    1,
  );
});

test("saved order and per-instance colors drive boolean unread dots in the rail", async () => {
  const f = await contextFixture();
  const settings = structuredClone(f.settings);
  settings.services[0].notificationColor = "red";
  settings.services[1].notificationColor = "cyan";
  settings.services.reverse();
  f.events.get("services-changed")({ payload: settings });
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { first: { hasUnread: true }, second: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  assert.deepEqual(
    [...f.document.querySelectorAll(".rail-services button")].map(
      (button) => button.dataset.railKey,
    ),
    ["second", "first"],
  );
  assert.equal(
    f.button("first").style.getPropertyValue("--notification-color"),
    "#c73948",
  );
  assert.equal(
    f.button("second").style.getPropertyValue("--notification-color"),
    "#18a9bd",
  );
  assert.ok(f.button("first").classList.contains("has-unread"));
  assert.ok(f.button("second").classList.contains("has-unread"));
  f.events.get("service-unread")({
    payload: {
      revision: 2,
      services: {
        first: { hasUnread: true, totalUnreadCount: 120 },
        second: { hasUnread: true, totalUnreadCount: 7 },
      },
      aggregate: { hasUnread: true },
    },
  });
  assert.equal(
    f.button("first").querySelector(".rail-unread-count").textContent,
    "99+",
  );
  assert.equal(
    f.button("second").querySelector(".rail-unread-count").textContent,
    "7",
  );
  assert.equal(f.button("first").classList.contains("has-unread"), true);
  assert.match(f.button("first").getAttribute("aria-label"), /120/);
  settings.services[0].notificationColor = "historical-invalid";
  delete settings.services[1].notificationColor;
  f.events.get("services-changed")({ payload: settings });
  assert.equal(
    f.button("first").style.getPropertyValue("--notification-color"),
    "var(--accent)",
  );
  assert.equal(
    f.button("second").style.getPropertyValue("--notification-color"),
    "var(--accent)",
  );
});

test("the rail labels scoped WhatsApp counts and falls back to a dot on stale evidence", async () => {
  const f = await contextFixture();
  const button = f.button("first");
  function report(revision, attentionCount) {
    const service = {
      hasUnread: true,
      unreadScope: "notification-attention",
      attentionCount,
    };
    f.events.get("service-unread")({
      payload: {
        revision,
        services: { first: service },
        aggregate: { hasUnread: true },
      },
    });
  }
  report(1, 150);
  const marker = button.querySelector(".rail-unread-marker");
  assert.equal(marker.textContent, "99+");
  assert.match(
    button.getAttribute("aria-label"),
    /WhatsApp notification activity: 150/,
  );
  report(2, null);
  assert.equal(marker.textContent, "");
  assert.doesNotMatch(button.title, /150|unread messages/);
  assert.equal(button.querySelector(".rail-unread-count"), null);
});

test("a muted selected service keeps one marker until native read confirmation", async () => {
  const f = await contextFixture();
  const settings = structuredClone(f.settings);
  settings.services[0].notifications = false;
  f.events.get("services-changed")({ payload: settings });
  const button = f.button("first");
  button.focus();
  let revision = 0;
  const emit = (hasUnread, totalUnreadCount) =>
    f.events.get("service-unread")({
      payload: {
        revision: ++revision,
        services: { first: { hasUnread, totalUnreadCount } },
        aggregate: { hasUnread },
      },
    });
  emit(true, null);
  const marker = button.querySelector(".rail-unread-marker");
  assert.ok(button.classList.contains("notifications-muted"));
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.match(button.getAttribute("aria-label"), /notifications off/i);
  for (const count of [0, -1, 2.5, null]) {
    emit(true, count);
    assert.equal(marker.textContent, "");
    assert.equal(button.querySelector(".rail-unread-count"), null);
  }
  emit(true, 124);
  assert.equal(button.querySelector(".rail-unread-count"), marker);
  assert.equal(marker.textContent, "99+");
  assert.match(button.getAttribute("aria-label"), /124/);
  assert.equal(button.querySelectorAll(".rail-unread-marker").length, 1);
  emit(false, null);
  assert.equal(button.querySelector(".rail-unread-marker"), null);
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(f.document.activeElement, button);
  assert.doesNotMatch(button.getAttribute("aria-label"), /unread/i);
});

async function reorderFixture({ previewOverflow = 0 } = {}) {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  let current = {
    activeService: "first",
    theme: "dark",
    services: [
      { id: "first", provider: "discord", name: "First", enabled: true },
      { id: "hidden", provider: "discord", name: "Hidden", enabled: false },
      { id: "second", provider: "discord", name: "Second", enabled: true },
      { id: "third", provider: "discord", name: "Third", enabled: true },
    ],
  };
  const calls = [],
    events = new Map(),
    timers = new Map();
  let clock = 0,
    nextTimer = 0,
    fail = false,
    pending;
  window.setTimeout = (callback, delay) => {
    const id = ++nextTimer;
    timers.set(id, { callback, at: clock + delay });
    return id;
  };
  window.clearTimeout = (id) => timers.delete(id);
  const advance = (ms) => {
    const end = clock + ms;
    while (true) {
      const ready = [...timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!ready) break;
      clock = ready[1].at;
      timers.delete(ready[0]);
      ready[1].callback();
    }
    clock = end;
  };
  document.hasFocus = () => true;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("rail-services"))
      return { top: 60, bottom: 198, left: 5, right: 51 };
    const list = this.closest(".rail-services");
    const index = list ? [...list.children].indexOf(this) : 0;
    const top = 63 + index * 46 - (list?.scrollTop ?? 0);
    return { top, bottom: top + 40, left: 8, right: 48 };
  };
  Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", {
    get() {
      return (
        600 +
        (this.classList.contains("rail-services") &&
        this.querySelector(".rail-dragging")
          ? previewOverflow
          : 0)
      );
    },
    configurable: true,
  });
  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
    get: () => 138,
    configurable: true,
  });
  let focused;
  const captures = new Map();
  window.HTMLElement.prototype.setPointerCapture = function (id) {
    captures.set(id, this);
  };
  window.HTMLElement.prototype.hasPointerCapture = function (id) {
    return captures.get(id) === this;
  };
  window.HTMLElement.prototype.releasePointerCapture = function (id) {
    if (captures.get(id) === this) captures.delete(id);
  };
  Object.defineProperty(document, "activeElement", { get: () => focused });
  window.HTMLElement.prototype.focus = function () {
    focused = this;
  };
  const context = {
    window,
    document,
    nativeInvoke: async (command, args) => {
      calls.push({ command, args });
      if (command === "get_settings") return structuredClone(current);
      if (command === "reorder_services") {
        if (fail) throw new Error("Locked settings file");
        const remaining = args.ids.map((id) =>
          current.services.find((item) => item.id === id),
        );
        current.services = current.services.map((item) =>
          item.enabled ? remaining.shift() : item,
        );
        const result = structuredClone(current);
        if (pending)
          return new Promise((resolve) => {
            pending.resolve = () => resolve(result);
          });
        events.get("services-changed")({ payload: result });
        return result;
      }
    },
    nativeListen: async (name, callback) => {
      events.set(name, callback);
      return () => {};
    },
  };
  runInNewContext(result.outputFiles[0].text, context);
  await context.railUi.renderServices();
  const dispatch = (element, type, properties = {}) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(
      event,
      {
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: 26,
        clientY: 83,
      },
      properties,
    );
    element.dispatchEvent(event);
    return event;
  };
  return {
    window,
    document,
    events,
    calls,
    advance,
    dispatch,
    button: (id) => document.querySelector(`[data-rail-key="${id}"]`),
    order: () =>
      [...document.querySelectorAll(".rail-services button")].map(
        (button) => button.dataset.railKey,
      ),
    saved: () => current,
    emit: (settings) => {
      current = settings;
      events.get("services-changed")({ payload: settings });
    },
    fail: () => {
      fail = true;
    },
    defer: () => {
      pending = {};
    },
    resolve: () => pending.resolve(),
    flush: () => new Promise((resolve) => setImmediate(resolve)),
    reorderCalls: () =>
      calls.filter((call) => call.command === "reorder_services"),
    activationCalls: () =>
      calls.filter((call) => call.command === "activate_service"),
  };
}

test("dragging across an expanded filtered sidebar changes only visible slots", async () => {
  const f = await reorderFixture();
  const config = structuredClone(f.saved());
  config.sidebar = {
    expanded: true,
    width: 240,
    unreadOnly: false,
    workspace: "Work",
    collapsed: [],
    shortcut: "primary-k",
    entries: Object.fromEntries(
      ["first", "third"].map((id) => [
        id,
        { workspace: "Work", group: "", icon: "", pinned: false },
      ]),
    ),
  };
  f.emit(config);
  const list = f.document.querySelector(".rail-services");
  list.getBoundingClientRect = () => ({
    top: 60,
    bottom: 198,
    left: 5,
    right: 233,
  });
  f.dispatch(f.button("first"), "pointerdown", { clientX: 160 });
  f.advance(1000);
  f.dispatch(f.window, "pointermove", { clientX: 190, clientY: 190 });
  f.dispatch(f.window, "pointerup", { clientX: 190, clientY: 190 });
  await f.flush();
  assert.deepEqual(Array.from(f.reorderCalls()[0].args.ids), [
    "third",
    "second",
    "first",
  ]);
  assert.equal(f.activationCalls().length, 0);
});

test("rail quick clicks activate while hold/drop reorders enabled slots without activation", async () => {
  const f = await reorderFixture();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(999);
  assert.ok(!first.classList.contains("rail-dragging"));
  assert.equal(f.document.querySelector(".rail-drop-marker").hidden, true);
  f.dispatch(f.window, "pointerup");
  f.dispatch(first, "click");
  assert.equal(f.activationCalls().length, 1);
  f.dispatch(first, "pointerdown");
  f.advance(999);
  assert.ok(
    !first.classList.contains("rail-dragging"),
    "holding less than one second does not arm a drag",
  );
  f.advance(1);
  assert.ok(
    first.classList.contains("rail-dragging"),
    "reordering is ready at exactly 1000 ms",
  );
  const marker = f.document.querySelector(".rail-drop-marker");
  assert.equal(marker.getAttribute("aria-hidden"), "true");
  assert.equal(marker.hidden, false);
  f.dispatch(f.window, "pointermove", { clientY: 190 });
  assert.equal(f.button("third").dataset.dropAfter, "true");
  assert.equal(
    marker.style.top,
    "136px",
    "marker sits in the gap after the final target",
  );
  f.dispatch(f.window, "pointerup", { clientY: 190 });
  f.dispatch(first, "click");
  await f.flush();
  assert.deepEqual(
    [...f.reorderCalls()[0].args.ids],
    ["second", "third", "first"],
  );
  assert.deepEqual(f.order(), ["second", "third", "first"]);
  assert.deepEqual(
    f.saved().services.map((item) => item.id),
    ["second", "hidden", "third", "first"],
  );
  assert.equal(f.saved().activeService, "first");
  assert.equal(f.saved().theme, "dark");
  assert.equal(
    f.activationCalls().length,
    1,
    "drop's synthesized click is consumed",
  );
  assert.equal(f.document.querySelector(".rail-drop-marker").hidden, true);
});

test("unread arriving during a quick press leaves the native click target alive through release", async () => {
  const f = await reorderFixture();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(100);
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { second: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  f.dispatch(f.window, "pointerup");
  await Promise.resolve();
  assert.equal(
    f.button("first"),
    first,
    "microtasks must not replace native click target",
  );
  f.dispatch(first, "click");
  f.advance(0);
  await f.flush();
  assert.equal(f.activationCalls().length, 1);
  assert.equal(f.button("first"), first);
  assert.ok(f.button("second").classList.contains("has-unread"));
});

test("a primary mouse hold tolerates icon drift, previews its movement and reorders upward", async () => {
  const f = await reorderFixture();
  const third = f.button("third");
  f.dispatch(third, "pointerdown", { clientY: 175 });
  assert.equal(third.hasPointerCapture(1), true);
  f.advance(80);
  f.dispatch(f.window, "pointermove", { clientX: 28, clientY: 167 });
  f.advance(919);
  assert.equal(third.classList.contains("rail-dragging"), false);
  f.advance(1);
  assert.equal(third.classList.contains("rail-dragging"), true);
  assert.equal(third.hasPointerCapture(1), true);
  f.dispatch(f.window, "pointermove", { clientY: 65 });
  assert.ok(
    Number.parseFloat(third.style.getPropertyValue("--rail-drag-offset")) < 0,
    "the actual service icon follows upward movement",
  );
  f.dispatch(f.window, "pointerup", { clientY: 65 });
  f.dispatch(third, "click", { detail: 1 });
  await f.flush();
  assert.deepEqual(f.order(), ["third", "first", "second"]);
  assert.equal(third.hasPointerCapture(1), false);
  assert.equal(third.style.getPropertyValue("--rail-drag-offset"), "");
  assert.equal(f.activationCalls().length, 0);
});

test("moving the mouse and releasing before the hold deadline neither activates nor reorders", async () => {
  const f = await reorderFixture();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(80);
  f.dispatch(f.window, "pointermove", { clientY: 91 });
  f.dispatch(f.window, "pointerup", { clientY: 91 });
  f.dispatch(first, "click", { detail: 1 });
  f.advance(2100);
  await f.flush();
  assert.equal(f.activationCalls().length, 0);
  assert.equal(f.reorderCalls().length, 0);
  assert.equal(first.hasPointerCapture(1), false);
});

test("a released mouse button cannot arm a pending hold after a missed native pointerup", async () => {
  const f = await reorderFixture();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(80);
  f.dispatch(f.window, "pointermove", { buttons: 0 });
  f.advance(2100);
  f.dispatch(f.window, "pointerup", { clientY: 190 });
  f.dispatch(first, "click", { detail: 1 });
  assert.equal(first.classList.contains("rail-dragging"), false);
  assert.equal(first.hasPointerCapture(1), false);
  assert.equal(f.activationCalls().length, 0);
  assert.equal(f.reorderCalls().length, 0);
});

test("unread and nonstructural settings refreshes retain held rail nodes and apply latest state after drop", async () => {
  const f = await reorderFixture();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(1000);
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { second: { hasUnread: true, totalUnreadCount: 7 } },
      aggregate: { hasUnread: true },
    },
  });
  const changed = structuredClone(f.saved());
  changed.activeService = "second";
  changed.services[0].notifications = false;
  f.emit(changed);
  assert.equal(
    f.button("first"),
    first,
    "frequent refreshes cannot replace captured drag target",
  );
  f.dispatch(f.window, "pointermove", { clientY: 190 });
  f.dispatch(f.window, "pointerup", { clientY: 190 });
  f.dispatch(first, "click");
  await f.flush();
  assert.equal(f.button("second").getAttribute("aria-pressed"), "true");
  assert.equal(
    f.button("second").querySelector(".rail-unread-count").textContent,
    "7",
  );
  assert.equal(
    f.saved().services.find((item) => item.id === "first").notifications,
    false,
  );
  assert.equal(f.activationCalls().length, 0);
});

test("rail failures preserve original order and expose a status error", async () => {
  const f = await reorderFixture();
  f.fail();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(1000);
  f.dispatch(f.window, "pointermove", { clientY: 190 });
  f.dispatch(f.window, "pointerup", { clientY: 190 });
  f.dispatch(first, "click");
  await f.flush();
  assert.deepEqual(f.order(), ["first", "second", "third"]);
  assert.match(
    f.document.getElementById("rail-status").textContent,
    /Could not save the service order/,
  );
  assert.equal(f.activationCalls().length, 0);
});

test("rail cancels held gestures on Escape, pointer cancellation, blur, structural updates or native-view boundary", async () => {
  for (const reason of [
    "escape",
    "pointercancel",
    "blur",
    "outside",
    "structural",
    "released-button",
    "lost-capture",
  ]) {
    const f = await reorderFixture();
    const first = f.button("first");
    f.dispatch(first, "pointerdown");
    f.advance(1000);
    if (reason === "escape") f.dispatch(first, "keydown", { key: "Escape" });
    if (reason === "pointercancel") f.dispatch(f.window, "pointercancel");
    if (reason === "blur") f.dispatch(f.window, "blur");
    if (reason === "outside")
      f.dispatch(f.window, "pointermove", { clientX: 56, clientY: 190 });
    if (reason === "released-button")
      f.dispatch(f.window, "pointermove", { buttons: 0, clientY: 190 });
    if (reason === "lost-capture") f.dispatch(first, "lostpointercapture");
    if (reason === "structural") {
      const next = structuredClone(f.saved());
      next.services = next.services.filter((item) => item.id !== "third");
      f.emit(next);
    }
    f.dispatch(f.window, "pointerup", { clientY: 190 });
    f.dispatch(first, "click");
    f.advance(1000);
    await f.flush();
    assert.equal(f.reorderCalls().length, 0, reason);
    assert.equal(f.activationCalls().length, 0, reason);
    assert.equal(
      f.document.querySelectorAll(".rail-dragging").length,
      0,
      reason,
    );
  }
});

test("rail autoscroll continues at held edges and stays bounded", async () => {
  const f = await reorderFixture();
  const list = f.document.querySelector(".rail-services");
  f.dispatch(f.button("first"), "pointerdown");
  f.advance(1000);
  f.dispatch(f.window, "pointermove", { clientY: 195 });
  f.advance(2000);
  assert.equal(list.scrollTop, 462);
  assert.equal(
    list.querySelector(".rail-drop-marker").style.top,
    "136px",
    "marker uses scroll-content coordinates",
  );
  f.dispatch(f.window, "pointermove", { clientY: 61 });
  f.advance(3000);
  assert.equal(list.scrollTop, 0);
  f.dispatch(f.window, "pointercancel");
  assert.equal(list.querySelector(".rail-drop-marker").hidden, true);
});

test("drag preview overflow cannot grow the natural rail autoscroll limit", async () => {
  const f = await reorderFixture({ previewOverflow: 900 });
  const list = f.document.querySelector(".rail-services");
  f.dispatch(f.button("first"), "pointerdown");
  f.advance(1000);
  f.dispatch(f.window, "pointermove", { clientY: 195 });
  f.advance(10000);
  assert.equal(list.scrollTop, 462);
  f.advance(10000);
  assert.equal(list.scrollTop, 462, "a continued hold cannot extend the limit");
  f.dispatch(f.window, "pointercancel");
});

test("keyboard activation remains available after a cancelled hold without a synthesized pointer click", async () => {
  const f = await reorderFixture();
  const first = f.button("first");
  f.dispatch(first, "pointerdown");
  f.advance(1000);
  f.dispatch(f.window, "pointercancel");
  f.dispatch(first, "click", { detail: 0 });
  await f.flush();
  assert.equal(f.activationCalls().length, 1);
  assert.equal(f.reorderCalls().length, 0);
});

test("stale reorder replies cannot replace newer settings broadcasts; Alt+arrows retain keyboard focus", async () => {
  const f = await reorderFixture();
  f.defer();
  f.button("first").focus();
  f.dispatch(f.button("first"), "keydown", { key: "ArrowDown", altKey: true });
  const newer = structuredClone(f.saved());
  newer.activeService = "third";
  newer.services.find((item) => item.id === "first").name = "Latest name";
  f.emit(newer);
  f.resolve();
  await f.flush();
  assert.deepEqual(f.order(), ["second", "first", "third"]);
  assert.match(f.button("first").title, /^Latest name/);
  assert.equal(f.button("third").getAttribute("aria-pressed"), "true");
  assert.equal(f.document.activeElement, f.button("first"));
  assert.equal(f.activationCalls().length, 0);
});

test("late startup settings snapshot cannot undo a successful reorder reply", async () => {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  const settings = {
    activeService: "first",
    services: [
      { id: "first", provider: "discord", name: "First", enabled: true },
      { id: "second", provider: "discord", name: "Second", enabled: true },
    ],
  };
  let reads = 0,
    completeSnapshot;
  const context = {
    window,
    document,
    nativeInvoke: async (command) => {
      if (command === "get_settings") {
        if (++reads === 1) return settings;
        return new Promise((resolve) => {
          completeSnapshot = () => resolve(settings);
        });
      }
      if (command === "reorder_services")
        return { ...settings, services: [...settings.services].reverse() };
    },
    nativeListen: async () => () => {},
  };
  runInNewContext(result.outputFiles[0].text, context);
  const mounting = context.railUi.renderServices();
  await new Promise((resolve) => setImmediate(resolve));
  const event = new window.Event("keydown", {
    bubbles: true,
    cancelable: true,
  });
  Object.assign(event, { key: "ArrowDown", altKey: true });
  document.querySelector('[data-rail-key="first"]').dispatchEvent(event);
  await new Promise((resolve) => setImmediate(resolve));
  completeSnapshot();
  await mounting;
  assert.deepEqual(
    [...document.querySelectorAll(".rail-services button")].map(
      (button) => button.dataset.railKey,
    ),
    ["second", "first"],
  );
});

test("Discord sidebar presents guild mentions separately from messages and preserves the hovered button", async () => {
  const f = await contextFixture();
  const button = f.button("first");
  const emit = (revision, activityKind, mentionCount) =>
    f.events.get("service-unread")({
      payload: {
        revision,
        services: { first: { hasUnread: true, activityKind, mentionCount } },
        aggregate: { hasUnread: true },
      },
    });
  emit(1, "direct-mentions", 4);
  const marker = button.querySelector(".rail-unread-marker");
  assert.equal(marker.textContent, "4");
  assert.match(button.title, /Direct messages and mentions.*Guild mentions: 4/);
  assert.equal(button.classList.contains("has-direct-mentions"), true);
  emit(2, "muted", null);
  assert.equal(f.button("first"), button);
  assert.equal(marker.textContent, "");
  assert.equal(marker.dataset.activity, "muted");
  assert.equal(button.classList.contains("has-direct-mentions"), false);
  assert.doesNotMatch(button.title, /mentions/);
});

test("organization, resize, collapse and filters affect only the saved rail projection", async () => {
  const f = await contextFixture();
  f.button("expand").click();
  await f.flush();
  assert.equal(f.settings.sidebar.expanded, true);
  f.button("sidebar:organize").click();
  const form = f.document.querySelector(".sidebar-panel form");
  const [workspace, group, icon] = form.querySelectorAll("input[type=text]");
  workspace.value = "Development";
  group.value = "NAS";
  icon.value = "🟢";
  const width = form.querySelector("input[type=range]");
  width.value = "280";
  f.dispatch(width, "input");
  assert.match(
    f.document.getElementById("app").style.getPropertyValue("--sidebar-width"),
    /280px/,
  );
  f.dispatch(form, "submit");
  await f.flush();
  assert.equal(f.settings.sidebar.width, 280);
  assert.equal(
    f.button("first").querySelector(".rail-custom-icon").textContent,
    "🟢",
  );
  assert.equal(f.button("group:NAS").getAttribute("aria-expanded"), "true");
  f.button("group:NAS").click();
  await f.flush();
  assert.equal(f.button("first"), null);
  assert.equal(f.settings.activeService, "first");
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { first: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  f.button("filter").click();
  await f.flush();
  assert.equal(f.button("second"), null);
  f.button("group:NAS").click();
  await f.flush();
  assert.equal(f.button("first").classList.contains("has-unread"), true);
  assert.equal(
    f.calls.some((c) =>
      [
        "activate_service",
        "reload_active_service",
        "mark_service_read",
      ].includes(c.command),
    ),
    false,
  );
});

test("Quick Switch keyboard search reaches collapsed services, workspaces and actions without clearing unread", async () => {
  const f = await contextFixture();
  f.events.get("service-unread")({
    payload: {
      revision: 1,
      services: { second: { hasUnread: true } },
      aggregate: { hasUnread: true },
    },
  });
  f.events.get("quick-switch")({});
  const search = f.document.querySelector(".sidebar-panel input[type=search]");
  assert.equal(f.document.activeElement, search);
  const find = (text) => {
    search.value = text;
    f.dispatch(search, "input");
  };
  find("unread");
  assert(f.document.querySelector('[data-choice="service:second"]'));
  assert(f.document.querySelector('[data-choice="next"]'));
  find("https");
  assert.equal(f.document.querySelectorAll(".switch-results button").length, 0);
  find("Second service");
  f.dispatch(search, "keydown", { key: "Enter" });
  await f.flush();
  assert.equal(f.document.querySelector(".sidebar-panel"), null);
  assert.deepEqual(
    f.calls
      .filter((c) => c.command === "activate_service")
      .map((c) => c.args.id),
    ["second"],
  );
  assert.equal(f.button("second").classList.contains("has-unread"), true);
  for (const [key, command] of [
    ["reload", "reload_active_service"],
    ["center", "open_settings"],
    ["dnd", "toggle_do_not_disturb"],
  ]) {
    f.button("sidebar:quick").click();
    f.document.querySelector(`[data-choice="${key}"]`).click();
    await f.flush();
    assert.equal(f.calls.at(-1).command, command);
  }
  f.button("sidebar:quick").click();
  f.dispatch(f.document.activeElement, "keydown", { key: "Escape" });
  assert.equal(f.document.activeElement, f.button("sidebar:quick"));
});

test("arrow navigation and connection events leave selection and service nodes intact", async () => {
  const f = await contextFixture();
  f.button("first").focus();
  f.dispatch(f.button("first"), "keydown", { key: "ArrowDown" });
  const button = f.button("second");
  assert.equal(f.document.activeElement, button);
  f.events.get("service-connection-changed")({
    payload: { id: "second", connection: "error" },
  });
  assert.equal(f.button("second"), button);
  assert.match(button.title, /Error/);
  assert.equal(
    f.calls.filter((c) => c.command === "activate_service").length,
    0,
  );
});

test("Spotify stays dormant until configured and opens the isolated player before offering external playback", async () => {
  const f = await contextFixture();
  const render = (services, activeService) =>
    f.events.get("services-changed")({
      payload: { ...f.settings, services, activeService },
    });
  const music = {
    id: "music",
    name: "Studio",
    enabled: true,
    provider: "spotify",
  };
  assert.equal(f.document.querySelector(".spotify-compact"), null);
  assert.equal(f.events.has("spotify-playback-changed"), false);
  render([...f.settings.services, music], "music");
  await f.flush();
  assert.equal(
    f.calls.some(
      (c) =>
        (c.command === "get_spotify_playback" &&
          c.args.detail !== "transport") ||
        c.command.startsWith("open_spotify"),
    ),
    false,
  );
  assert.equal(
    f.document.querySelector(".spotify-landing h1").textContent,
    "Studio",
  );
  f.document.querySelector(".spotify-landing button").click();
  assert.equal(f.calls.at(-1).command, "activate_service");
  assert.equal(f.calls.at(-1).args.id, "music");
  f.document.querySelectorAll(".spotify-landing button")[1].click();
  assert.equal(f.calls.at(-1).command, "open_spotify_web_player");
  assert.equal(f.calls.at(-1).args.id, "music");
  f.document.querySelector(".spotify-compact").click();
  assert(f.document.querySelector("main.media-expanded .spotify-panel"));
  assert.equal(
    f.document.querySelectorAll(".spotify-transport button:not([hidden])")
      .length,
    0,
  );
  render([{ ...music, showMiniPlayer: false }], "music");
  assert.equal(f.document.querySelector(".spotify-compact"), null);
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  assert.ok(f.document.querySelector(".spotify-landing"));
  f.events.get("service-connection-changed")({
    payload: { id: "music", connection: "connected" },
  });
  assert.equal(f.document.querySelector(".spotify-landing"), null);
  render([], null);
  assert.equal(f.document.querySelector(".spotify-landing"), null);
});

test("the Spotify preview form routes pasted and current tracks to the selected service, including when its Mini Player is hidden", async () => {
  let rejectNavigation;
  const f = await contextFixture((command) => {
    if (command === "open_spotify_track" && rejectNavigation)
      return Promise.reject("invalidTrack");
  });
  const services = [
    { id: "music", provider: "spotify", name: "Music", enabled: true },
    {
      id: "second-music",
      provider: "spotify",
      name: "Studio",
      enabled: true,
      showMiniPlayer: false,
    },
  ];
  f.events.get("services-changed")({
    payload: { ...f.settings, services, activeService: "music" },
  });
  f.document.querySelector(".spotify-compact").click();
  const form = f.document.querySelector(".spotify-preview form");
  // LinkeDOM supplies DOM events but does not implement native form validation.
  form.reportValidity = () => true;
  const input = form.querySelector("input");
  const link = "https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl?si=share";
  input.value = link;
  f.dispatch(form, "submit");
  await f.flush();
  let requests = () =>
    f.calls
      .filter((c) => c.command === "open_spotify_track")
      .map((c) => ({ ...c.args }));
  assert.deepEqual(requests(), [
    { id: "music", trackUrl: link, destination: "preview" },
  ]);
  assert.equal(input.value, "");
  form.querySelector(".spotify-open-track").click();
  await f.flush();
  assert.deepEqual(requests().at(-1), {
    id: "music",
    trackUrl: null,
    destination: "fullTrack",
  });
  input.value = link;
  f.events.get("spotify-track-preview")({ payload: "second-music" });
  assert.equal(f.document.activeElement, input);
  assert.equal(input.value, "");
  assert.ok(f.document.querySelector(".spotify-panel.spotify-preview-only"));
  rejectNavigation = true;
  f.dispatch(form, "submit");
  await f.flush();
  assert.deepEqual(requests().at(-1), {
    id: "second-music",
    trackUrl: null,
    destination: "preview",
  });
  assert.match(
    form.querySelector('[role="status"]').textContent,
    /open\.spotify\.com/,
  );
  form.querySelector(".spotify-preview-close").click();
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  assert.ok(
    !f.calls.some(
      (c) =>
        c.command === "open_spotify_web_player" ||
        c.command === "open_spotify_app" ||
        (c.command === "get_spotify_playback" &&
          c.args.serviceId === "second-music" &&
          c.args.detail !== "transport"),
    ),
  );
});

test("Spotify sign-in guidance follows the active account document and remains visible with the Mini Player hidden", async () => {
  const pending = [];
  const f = await contextFixture((command) => {
    if (command === "spotify_sign_in_page")
      return new Promise((resolve) => pending.push(resolve));
  });
  const services = [
    ...f.settings.services,
    {
      id: "music",
      provider: "spotify",
      name: "Music",
      enabled: true,
      showMiniPlayer: false,
    },
  ];
  const select = (activeService) =>
    f.events.get("services-changed")({
      payload: { ...f.settings, services, activeService },
    });
  const notice = (id, method) =>
    f.events.get("spotify-sign-in")({ payload: [id, method] });
  select("music");
  assert.equal(pending.length, 1);
  notice("music", "email");
  assert.match(
    f.document.querySelector(".spotify-sign-in-help").textContent,
    /Spotify account email/,
  );
  notice("music", "google");
  notice("music", "email");
  pending.shift()(false);
  await f.flush();
  assert.match(
    f.document.querySelector(".spotify-sign-in-help").textContent,
    /Google sign-in requires a separate browser/,
  );
  select("first");
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  notice("music", "google");
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  select("music");
  pending.shift()(true);
  await f.flush();
  assert.match(
    f.document.querySelector(".spotify-sign-in-help").textContent,
    /Spotify account email/,
  );
  notice("music", "");
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  assert.ok(
    !f.calls.some(
      (c) =>
        c.command.startsWith("open_spotify") ||
        (c.command === "get_spotify_playback" && c.args.detail !== "transport"),
    ),
  );
});

test("Google guidance stays in the active TikTok workspace", async () => {
  const f = await contextFixture();
  const social = {
    id: "social",
    name: "TikTok",
    provider: "tiktok",
    enabled: true,
    tiktokExperimental: true,
    url: "https://www.tiktok.com/messages",
  };
  const select = (activeService) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        services: [...f.settings.services, social],
        activeService,
      },
    });
  const notify = () => f.events.get("tiktok-sign-in")({ payload: social.id });
  select("first");
  notify();
  assert.doesNotMatch(
    f.document.querySelector(".app-footer").textContent,
    /Google requires/,
  );
  select("social");
  notify();
  assert.match(
    f.document.querySelector(".app-footer").textContent,
    /Google requires/,
  );
  assert.equal(
    f.calls.some((c) => c.command === "open_settings"),
    false,
  );
});

test("switching a TikTok entry discards the previous document's connection status", async () => {
  const f = await contextFixture();
  const messages = {
    id: "social",
    name: "Messages",
    enabled: true,
    provider: "tiktok",
    url: "https://www.tiktok.com/messages",
    tiktokExperimental: true,
  };
  const update = (service) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        activeService: service.id,
        services: [service],
      },
    });
  update(messages);
  assert.ok(f.document.querySelector(".tiktok-landing"));
  f.events.get("service-connection-changed")({
    payload: { id: "social", connection: "connected" },
  });
  assert.equal(f.document.querySelector(".tiktok-landing"), null);
  update({ ...messages, url: "https://www.tiktok.com/" });
  assert.ok(f.document.querySelector(".tiktok-landing"));
  assert.equal(
    f.calls.some((c) => c.command === "activate_service"),
    false,
  );
});

test("the collapsed Spotify footer controls the embedded session from another chat without loading the player or reading track metadata", async () => {
  let state;
  let finishControl;
  let rejectControl;
  const f = await contextFixture((command, args) => {
    if (command === "get_spotify_playback") {
      assert.equal(args.detail, "transport");
      assert.equal(args.checkMedia, false);
      return state;
    }
    if (command === "control_spotify_playback")
      return new Promise((resolve, reject) => {
        finishControl = resolve;
        rejectControl = reject;
      });
  });
  const music = {
    id: "music",
    provider: "spotify",
    name: "Studio",
    enabled: true,
  };
  const desktop = { ...music, id: "desktop", controlSpotifyApp: true };
  const render = (sources) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        services: [...f.settings.services, ...sources],
        activeService: "first",
      },
    });
  render([desktop, music]);
  await f.flush();
  const notify = (id = "music") =>
    f.events.get("spotify-playback-changed")({ payload: id });
  const quick = f.document.querySelector(
    ".footer-actions .spotify-quick-control",
  );
  assert.equal(quick.hidden, true);
  const reads = () =>
    f.calls.filter((c) => c.command === "get_spotify_playback");
  assert.deepEqual(
    reads().map((c) => c.args.serviceId),
    ["desktop", "music"],
  );
  notify("desktop");
  await f.flush();
  assert.equal(reads().length, 3);
  state = {
    serviceId: "music",
    sessionId: "web/fixture",
    available: true,
    actions: ["play", "pause"],
    state: "playing",
  };
  notify();
  await f.flush();
  assert.equal(quick.textContent, "Pause");
  assert.equal(quick.hidden, false);
  assert.match(f.document.querySelector(".spotify-compact").title, /Playing/);
  assert.match(quick.getAttribute("aria-label"), /Pause.*Studio/);
  assert.equal(quick.title, quick.getAttribute("aria-label"));
  quick.focus();
  assert.equal(f.document.activeElement, quick);
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  quick.click();
  assert.equal(quick.disabled, true);
  quick.click();
  const controls = () =>
    f.calls.filter((c) => c.command === "control_spotify_playback");
  assert.deepEqual(
    controls().map((c) => ({ ...c.args })),
    [
      {
        serviceId: "music",
        sessionId: "web/fixture",
        action: "pause",
        detail: "transport",
      },
    ],
  );
  state = { ...state, state: "paused" };
  notify();
  finishControl();
  await f.flush();
  assert.equal(quick.textContent, "Play");
  assert.doesNotMatch(
    f.document.querySelector(".spotify-compact").title,
    /Playing/,
  );
  assert.equal(quick.disabled, false);
  quick.click();
  assert.equal(controls()[1].args.action, "play");
  state = { ...state, sessionId: "web/replacement", actions: ["pause"] };
  notify();
  await f.flush();
  rejectControl(new Error("previous session closed"));
  await f.flush();
  assert.equal(quick.textContent, "Pause");
  quick.click();
  assert.equal(controls()[2].args.sessionId, "web/replacement");
  finishControl();
  state = { ...state, actions: ["next"] };
  notify();
  await f.flush();
  assert.equal(quick.hidden, true);
  quick.click();
  assert.equal(controls().length, 3);
  assert.equal(
    f.calls.some(
      (c) =>
        c.command === "activate_service" ||
        c.command.startsWith("open_spotify"),
    ),
    false,
  );
  render([{ ...music, showMiniPlayer: false }]);
  await f.flush();
  assert.equal(f.document.querySelector(".spotify-quick-control"), null);
});

test("playing markers follow both Spotify accounts across selection, rail replacement and stale replies", async () => {
  const pending = new Map();
  const f = await contextFixture((command, args) => {
    if (command !== "get_spotify_playback") return;
    assert.equal(args.detail, "transport");
    return new Promise((resolve) => pending.set(args.serviceId, resolve));
  });
  const first = {
    id: "music-a",
    provider: "spotify",
    name: "A",
    enabled: true,
  };
  const other = { ...first, id: "music-b", name: "B", showMiniPlayer: false };
  const render = (accounts, activeService) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        services: [...f.settings.services, ...accounts],
        activeService,
      },
    });
  const row = (id) =>
    f.document.querySelector(`.rail-services [data-service="${id}"]`);
  const reply = (id, state) =>
    pending.get(id)({ serviceId: id, available: true, state, actions: [] });
  const notify = (id) =>
    f.events.get("spotify-playback-changed")({ payload: id });
  render([first, other], "first");
  await f.flush();
  reply(first.id, "paused");
  reply(other.id, "playing");
  await f.flush();
  assert.equal(row(first.id).classList.contains("rail-playing"), false);
  assert.match(row(other.id).getAttribute("aria-label"), /Playing/);
  render([first, { ...other, name: "B renamed" }], first.id);
  assert.equal(row(other.id).classList.contains("rail-playing"), true);
  assert.match(row(other.id).title, /B renamed.*Playing/);
  notify(first.id);
  notify(other.id);
  const stale = pending.get(other.id);
  reply(first.id, "playing");
  render([first], first.id);
  render([first, other], "first");
  await f.flush();
  reply(other.id, "paused");
  stale({ serviceId: other.id, available: true, state: "playing" });
  await f.flush();
  assert.equal(row(other.id).classList.contains("rail-playing"), false);
  assert.equal(row(first.id).classList.contains("rail-playing"), true);
  render([], "first");
  assert.equal(f.document.querySelector(".rail-playing"), null);
});

test("Mini Player volume targets the measured Web Player session and disappears without a local media source", async () => {
  let volumePercent = 75;
  const f = await contextFixture((command) => {
    if (command === "get_spotify_playback")
      return {
        serviceId: "music",
        sessionId: "web/measured",
        source: "web",
        available: true,
        actions: [],
        state: "playing",
        artists: [],
        volumePercent,
      };
  });
  f.events.get("services-changed")({
    payload: {
      ...f.settings,
      services: [
        ...f.settings.services,
        { id: "music", name: "Music", provider: "spotify", enabled: true },
      ],
      activeService: "first",
    },
  });
  f.document.querySelector(".spotify-compact").click();
  await f.flush();
  const input = f.document.querySelector('.spotify-panel input[type="range"]');
  assert.equal(input.parentElement.hidden, false);
  assert.equal(input.value, "75");
  input.value = "0";
  f.dispatch(input, "change");
  await f.flush();
  const { args } = f.calls.find(
    (c) => c.command === "control_spotify_playback",
  );
  assert.equal(args.serviceId, "music");
  assert.equal(args.sessionId, "web/measured");
  assert.equal(args.action.volumePercent, 0);
  volumePercent = null;
  f.events.get("spotify-playback-changed")({ payload: "music" });
  await f.flush();
  assert.equal(input.parentElement.hidden, true);
});

test("Mini Player routes supported commands to the bound session while a chat is active and drops stale metadata", async () => {
  const pending = [];
  const f = await contextFixture((command, args) => {
    if (command === "get_spotify_playback" && args.detail !== "transport")
      return new Promise((resolve) => pending.push(resolve));
  });
  const music = {
    id: "music",
    name: "Music",
    enabled: true,
    provider: "spotify",
    controlSpotifyApp: true,
  };
  const render = (services) =>
    f.events.get("services-changed")({
      payload: { ...f.settings, services, activeService: "first" },
    });
  render([...f.settings.services, music]);
  await f.flush();
  assert.equal(pending.length, 0);
  assert.equal(f.events.has("spotify-playback-changed"), true);
  const compact = f.document.querySelector(".spotify-compact");
  compact.click();
  await f.flush();
  assert.equal(pending.length, 1);
  const sample = {
    serviceId: "music",
    sessionId: "session-A",
    available: true,
    actions: ["pause"],
    state: "playing",
    title: "<b>Example</b>",
    artists: ["Artist"],
    positionMs: 61000,
    durationMs: 120000,
  };
  pending.shift()(sample);
  await f.flush();
  const panel = f.document.querySelector(".spotify-panel");
  assert.equal(panel.querySelector("strong").textContent, "<b>Example</b>");
  assert.equal(panel.querySelector("strong b"), null);
  assert.match(panel.textContent, /1:01 \/ 2:00/);
  const visible = [
    ...panel.querySelectorAll(".spotify-transport button:not([hidden])"),
  ];
  assert.deepEqual(
    visible.map((b) => b.textContent),
    ["Pause"],
  );
  visible[0].click();
  const call = f.calls.find((c) => c.command === "control_spotify_playback");
  assert.deepEqual(
    { ...call.args },
    { serviceId: "music", sessionId: "session-A", action: "pause" },
  );
  await f.flush();
  assert.equal(pending.length, 1);
  compact.click();
  pending.shift()(sample);
  await f.flush();
  assert.equal(f.document.querySelector(".spotify-panel"), null);
  assert.doesNotMatch(panel.textContent, /Example|1:01/);
  assert.equal(pending.length, 0);
  compact.click();
  await f.flush();
  assert.equal(pending.length, 1);
  render([...f.settings.services, { ...music, controlSpotifyApp: false }]);
  pending.shift()(sample);
  await f.flush();
  assert.doesNotMatch(panel.textContent, /Example|1:01/);
  assert.equal(
    panel.querySelectorAll(".spotify-transport button:not([hidden])").length,
    0,
  );
  // The new web binding starts a distinct sample; it cannot reuse desktop metadata.
  assert.equal(pending.length, 1);
  pending.shift()(null);
  await f.flush();
  render([...f.settings.services, music]);
  await f.flush();
  render([...f.settings.services, { ...music, id: "studio", name: "Studio" }]);
  await f.flush();
  pending.shift()(sample);
  await f.flush();
  assert.doesNotMatch(panel.textContent, /Example|1:01/);
  assert.equal(f.calls.at(-1).args.serviceId, "studio");
  pending.shift()({ ...sample, serviceId: "studio", title: "Current fixture" });
  await f.flush();
  assert.equal(panel.querySelector("strong").textContent, "Current fixture");
});

test("pointer held during a profile replacement cannot activate the replacement", async () => {
  const f = await reorderFixture();
  const config = structuredClone(f.saved());
  Object.assign(config.services[0], {
    provider: "synology-chatplus",
    url: "https://first.example/chat/",
  });
  f.emit(config);
  const old = f.button("first");
  f.dispatch(old, "pointerdown");
  const changed = structuredClone(config);
  changed.services[0].url = "https://replacement.example/chat/";
  f.emit(changed);
  f.dispatch(f.window, "pointerup");
  f.dispatch(old, "click", { detail: 1 });
  await f.flush();
  assert.equal(f.activationCalls().length, 0);
  f.button("first").click();
  assert.deepEqual(
    { ...f.activationCalls()[0].args },
    {
      id: "first",
      provider: "synology-chatplus",
      url: "https://replacement.example/chat/",
    },
  );
});

for (const provider of ["tiktok", "spotify"]) {
  test(
    "the most recent explicit " +
      provider +
      " request wins over a waiting rail request",
    async () => {
      const f = await switchingFixture();
      const media = {
        id: "media",
        enabled: true,
        name: "Media",
        provider,
        url:
          provider === "tiktok"
            ? "https://www.tiktok.com/messages"
            : "https://open.spotify.com/",
        ...(provider === "tiktok" ? { tiktokExperimental: true } : {}),
      };
      f.events.get("services-changed")({
        payload: {
          ...f.settings,
          services: [...f.settings.services, media],
          activeService: media.id,
        },
      });
      await f.flush();
      const open = f.document.querySelector("." + provider + "-landing button");
      assert.ok(open && open.isConnected && !open.disabled);
      f.button("second").click();
      f.button("first").click();
      open.click();
      assert.deepEqual(f.activations(), ["second"]);
      assert.equal(f.button("media").getAttribute("aria-busy"), "true");
      assert.equal(f.button("first").hasAttribute("aria-busy"), false);
      f.pending[0].resolve();
      await f.flush();
      assert.deepEqual(f.activations(), ["second", "media"]);
      const { id, url } = media;
      assert.deepEqual({ ...f.calls.at(-1).args }, { id, provider, url });
      f.pending[1].resolve();
      await f.flush();
      assert.equal(f.button("media").hasAttribute("aria-busy"), false);
    },
  );
}

async function miniPlayerSwitchingFixture() {
  const f = await switchingFixture();
  const accounts = ["music", "studio"].map((id) => ({
    id,
    name: id,
    enabled: true,
    provider: "spotify",
    url: "https://open.spotify.com/",
  }));
  const select = (activeService) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        services: [...f.settings.services, ...accounts],
        activeService,
      },
    });
  select("music");
  f.document.querySelector(".spotify-compact").click();
  await f.flush();
  const open = [...f.document.querySelectorAll(".spotify-panel button")].find(
    (button) => button.textContent === "Open Spotify Web Player",
  );
  assert.ok(open);
  return { f, open, accounts, select };
}

test("Mini Player ignores a press across account changes and queues a fresh click after the rail", async () => {
  const { f, open, accounts, select } = await miniPlayerSwitchingFixture();
  f.dispatch(open, "pointerdown");
  select("studio");
  await f.flush();
  assert.ok(open.isConnected);
  f.dispatch(open, "click", { detail: 1 });
  assert.deepEqual(f.activations(), []);

  f.button("second").click();
  f.button("first").click();
  open.click();
  assert.deepEqual(f.activations(), ["second"]);
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "studio"]);
  const { id, provider, url } = accounts[1];
  assert.deepEqual({ ...f.calls.at(-1).args }, { id, provider, url });
  f.pending[1].resolve();
  await f.flush();
});

test("an explicit native creation error after a selection update retries the repeated click", async () => {
  const f = await switchingFixture();
  f.button("second").click();
  f.button("second").click();
  f.events.get("service-connection-changed")({
    payload: { id: "second", connection: "error" },
  });
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "second" },
  });
  f.pending[0].reject(new Error("Could not switch service."));
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "second"]);
  f.pending[1].resolve();
  await f.flush();
});

test("successful service retry clears only the previous activation error", async () => {
  const f = await switchingFixture();
  const status = () => f.document.querySelector(".footer-status").textContent;
  f.events.get("notification-issue")({});
  const notice = status();
  assert.match(notice, /Notification issue/);
  f.button("second").click();
  f.pending[0].reject(new Error("fixture"));
  await f.flush();
  assert.equal(f.button("second").hasAttribute("aria-busy"), false);
  const error = status();
  assert.match(error, /Could not open service/);
  f.button("second").click();
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "second" },
  });
  f.events.get("connection-changed")({ payload: "connected" });
  f.pending[1].resolve();
  await f.flush();
  assert.equal(status(), notice);
});

test("Settings stays connected when a different workspace becomes active during pointerdown", async () => {
  const f = await contextFixture();
  const sidebar = {
    expanded: true,
    width: 240,
    unreadOnly: false,
    workspace: "Work",
    collapsed: [],
    shortcut: "primary-k",
    entries: {
      first: { workspace: "Work", pinned: false, icon: "", group: "" },
      second: { workspace: "Home", pinned: false, icon: "", group: "" },
    },
  };
  const emit = (id, workspace) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        activeService: id,
        sidebar: { ...sidebar, workspace },
      },
    });
  emit("first", "Work");
  const settings = f.button("settings");
  f.dispatch(settings, "pointerdown");
  emit("second", "Home");
  assert.ok(settings.isConnected, "Settings button was detached");
  f.dispatch(settings, "pointerup");
  settings.click();
  assert.equal(f.calls.at(-1).command, "open_settings");
});

test("Quick Switch does not replace the pressed result during a selection acknowledgement", async () => {
  const f = await contextFixture();
  f.events.get("quick-switch")({});
  const result = f.document.querySelector('[data-choice="service:first"]');
  f.dispatch(result, "pointerdown");
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "second" },
  });
  assert.ok(result.isConnected, "Quick Switch result was detached");
  f.dispatch(result, "pointerup");
  result.click();
  assert.equal(f.calls.at(-1).command, "activate_service");
  assert.equal(f.calls.at(-1).args.id, "first");
});

test("a held Quick Switch result never follows an account replacement with the same ID", async () => {
  const f = await contextFixture();
  f.events.get("quick-switch")({});
  const result = f.document.querySelector('[data-choice="service:first"]');
  f.dispatch(result, "pointerdown");
  const changed = structuredClone(f.settings);
  changed.services[0].url = "https://replacement.example/chat/";
  f.events.get("services-changed")({ payload: changed });
  f.dispatch(result, "pointerup");
  result.click();
  assert.ok(!f.calls.some((c) => c.command === "activate_service"));
});

test("cancelling a Quick Switch press restores the latest results without activating a service", async () => {
  const f = await contextFixture();
  f.events.get("quick-switch")({});
  const first = () => f.document.querySelector(".switch-results button");
  const result = first();
  f.dispatch(result, "pointerdown", { pointerId: 1 });
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "second" },
  });
  assert.equal(first(), result);
  f.dispatch(result, "pointercancel", { pointerId: 1 });
  assert.equal(first().dataset.choice, "service:second");
  assert.ok(!f.calls.some((c) => c.command === "activate_service"));
});

test("attachment completion supersedes a rejected activation in the footer", async () => {
  const f = await switchingFixture();
  const status = () => f.document.querySelector(".footer-status").textContent;
  f.button("second").click();
  f.pending[0].reject(new Error("fixture"));
  await f.flush();
  assert.match(status(), /Could not open service/);
  f.events.get("attachment-download")({
    payload: {
      serviceId: "first",
      state: "completed",
      path: "C:\\Downloads\\example.txt",
    },
  });
  assert.match(status(), /example\.txt/);
  f.button("second").click();
  f.pending[1].resolve();
  await f.flush();
  assert.match(status(), /example\.txt/);
});

test("removing a failed service clears its activation error", async () => {
  const f = await switchingFixture();
  const status = () => f.document.querySelector(".footer-status").textContent;
  f.button("second").click();
  f.pending[0].reject(new Error("fixture"));
  await f.flush();
  assert.match(status(), /Could not open service/);
  f.events.get("services-changed")({
    payload: {
      ...f.settings,
      activeService: "first",
      services: [f.settings.services[0]],
    },
  });
  f.events.get("connection-changed")({ payload: "connected" });
  assert.doesNotMatch(status(), /Could not open service/);
});

test("the activation error follows a rename but never transfers to a replacement session", async () => {
  const f = await switchingFixture();
  const status = () => f.document.querySelector(".footer-status").textContent;
  f.button("second").click();
  f.pending[0].reject(new Error("fixture"));
  await f.flush();
  const update = (patch) =>
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        services: [
          f.settings.services[0],
          { ...f.settings.services[1], ...patch },
        ],
      },
    });
  update({ name: "Renamed" });
  assert.match(status(), /Could not open service/);
  update({ url: "https://replacement.example/" });
  assert.doesNotMatch(status(), /Could not open service/);
  update({});
  assert.doesNotMatch(status(), /Could not open service/);
});

test("a repeated request survives a native switch back before the first reply", async () => {
  const f = await switchingFixture();
  f.button("second").click();
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "second" },
  });
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "first" },
  });
  f.button("second").click();
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "second"]);
  f.pending[1].resolve();
  await f.flush();
});

test("an older repeated click cannot undo a later native switch back", async () => {
  const f = await switchingFixture();
  f.button("second").click();
  f.button("second").click();
  for (const activeService of ["second", "first"]) {
    f.events.get("services-changed")({
      payload: { ...f.settings, activeService },
    });
  }
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second"]);
});

test("an unrelated sidebar update does not replay a successful selection", async () => {
  const f = await switchingFixture();
  f.button("second").click();
  f.events.get("services-changed")({
    payload: {
      ...f.settings,
      sidebar: {
        expanded: false,
        width: 320,
        unreadOnly: false,
        workspace: "",
        collapsed: [],
        entries: {},
        shortcut: "primary-k",
      },
    },
  });
  f.button("second").click();
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second"]);
});

test("a new activation after re-enabling a service is not folded into the older request", async () => {
  const f = await switchingFixture();
  f.button("second").click();
  const disabled = structuredClone(f.settings);
  disabled.services[1].enabled = false;
  f.events.get("services-changed")({ payload: disabled });
  f.events.get("services-changed")({ payload: f.settings });
  f.button("second").click();
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["second", "second"]);
  f.pending[1].resolve();
  await f.flush();
});

// Linkedom does not synthesize the native keyboard click on keyup.
function holdSpace(f, button) {
  button.focus();
  const key = { key: " ", code: "Space" };
  const down = f.dispatch(button, "keydown", key);
  return () => {
    if (!button.isConnected || f.document.activeElement !== button) return;
    const up = f.dispatch(button, "keyup", key);
    if (!down.defaultPrevented && !up.defaultPrevented)
      f.dispatch(button, "click", { detail: 0 });
  };
}

test("Quick Switch does not follow a replacement while Space is held", async () => {
  const f = await contextFixture();
  f.events.get("quick-switch")({});
  const result = f.document.querySelector('[data-choice="service:first"]');
  const release = holdSpace(f, result);
  const changed = structuredClone(f.settings);
  changed.services[0].url = "https://replacement.example/chat/";
  f.events.get("services-changed")({ payload: changed });

  release();
  assert.deepEqual(
    f.calls.filter((c) => c.command === "activate_service"),
    [],
  );
});

test("Mini Player does not follow a different account while Space is held", async () => {
  const { f, open, select } = await miniPlayerSwitchingFixture();
  const release = holdSpace(f, open);
  select("studio");
  await f.flush();
  f.dispatch(open, "keydown", { key: " ", code: "Space", repeat: true });
  release();
  assert.deepEqual(f.activations(), []);
  // A new keyboard click without a keydown can come from assistive software.
  f.dispatch(open, "click", { detail: 0 });
  assert.deepEqual(f.activations(), ["studio"]);
  f.pending[0].resolve();
  await f.flush();
});

test("holding Space in Quick Switch accepts a rename of the same session", async () => {
  const f = await switchingFixture();
  f.events.get("quick-switch")({});
  const result = f.document.querySelector('[data-choice="service:first"]');
  const release = holdSpace(f, result);
  const changed = structuredClone(f.settings);
  changed.services[0].name = "Renamed account";
  f.events.get("services-changed")({ payload: changed });
  release();
  assert.deepEqual(f.activations(), ["first"]);
  f.pending[0].resolve();
  await f.flush();
});

test("losing focus cancels a held Quick Switch key and restores the latest order", async () => {
  const f = await switchingFixture();
  f.events.get("quick-switch")({});
  const first = () => f.document.querySelector('[data-choice^="service:"]');
  const result = first();
  assert.equal(result.dataset.choice, "service:first");
  holdSpace(f, result);
  f.events.get("services-changed")({
    payload: { ...f.settings, activeService: "second" },
  });
  assert.equal(first(), result);
  f.dispatch(result, "blur");
  assert.equal(first().dataset.choice, "service:second");
  assert.deepEqual(f.activations(), []);
});

test("Mini Player accepts a fresh Space press on the same account exactly once", async () => {
  const { f, open } = await miniPlayerSwitchingFixture();
  const release = holdSpace(f, open);
  release();
  assert.deepEqual(f.activations(), ["music"]);
  f.pending[0].resolve();
  await f.flush();
  assert.deepEqual(f.activations(), ["music"]);
});

async function reloadFixture(surface) {
  const pending = [];
  const f = await contextFixture((command) => {
    if (command === "reload_active_service")
      return new Promise((resolve, reject) =>
        pending.push({ resolve, reject }),
      );
    if (command === "activate_service") throw new Error("failed to open");
  });
  const first = {
    ...f.settings.services[0],
    url: "https://nas.example/chat/",
  };
  // Only the ID distinguishes these sessions on the same server.
  const second = { ...first, id: "second", name: "Second service" };
  const update = (changes = {}, activeService = first.id) => {
    f.events.get("services-changed")({
      payload: {
        ...f.settings,
        services: [{ ...first, ...changes }, second],
        activeService,
      },
    });
    f.events.get("connection-changed")({ payload: "offline" });
  };
  update();
  if (surface === "Quick Switch") f.events.get("quick-switch")({});
  const reload = () =>
    f.document.querySelector(
      surface === "Quick Switch" ? '[data-choice="reload"]' : ".footer-reload",
    );
  assert.ok(reload() && !reload().hidden && !reload().disabled);
  const requests = () =>
    f.calls
      .filter(({ command }) => command === "reload_active_service")
      .map(({ args }) => args && { ...args });
  const status = () => f.document.querySelector(".footer-status").textContent;
  return { ...f, first, second, update, reload, requests, pending, status };
}

function holdReloadPointer(f, button) {
  const pointer = { pointerId: 7, button: 0 };
  f.dispatch(button, "pointerdown", pointer);
  return () => {
    f.dispatch(button, "pointerup", pointer);
    f.dispatch(button, "click", { ...pointer, detail: 1 });
  };
}

for (const surface of ["Quick Switch", "footer"]) {
  for (const [change, hold, changes, active] of [
    ["another active account", holdSpace, {}, "second"],
    ["a different server", holdReloadPointer, { url: "https://new.example/" }],
    ["a different provider", holdSpace, { provider: "synology-chat" }],
    ["a disabled account", holdReloadPointer, { enabled: false }],
    ["no active account", holdSpace, {}, null],
  ]) {
    test(`${surface} ignores a held reload after switching to ${change}`, async () => {
      const f = await reloadFixture(surface);
      const release = hold(f, f.reload());
      f.update(changes, active);
      release();
      await f.flush();
      assert.deepEqual(f.requests(), []);
    });
  }

  test(`${surface} reload keeps the same session through a rename`, async () => {
    const f = await reloadFixture(surface);
    const release = holdSpace(f, f.reload());
    f.update({ name: "Renamed" });
    release();
    await f.flush();
    const { id, provider, url } = f.first;
    assert.deepEqual(f.requests(), [{ id, provider, url }]);
  });

  test(`${surface} reload uses the new server for a fresh pointer click without a label change`, async () => {
    const f = await reloadFixture(surface);
    const { id, provider } = f.first;
    const url = "https://new.example/chat/";
    f.update({ url });
    const release = holdReloadPointer(f, f.reload());
    release();
    await f.flush();
    assert.deepEqual(f.requests(), [{ id, provider, url }]);
  });

  test(`${surface} reload uses the current session on a fresh direct click after cancellation`, async () => {
    const f = await reloadFixture(surface);
    const button = f.reload();
    f.dispatch(button, "pointerdown", { pointerId: 7 });
    f.update({}, f.second.id);
    f.dispatch(button, "pointercancel", { pointerId: 7 });
    assert.deepEqual(f.requests(), []);
    f.reload().click();
    await f.flush();
    const { id, provider, url } = f.second;
    assert.deepEqual(f.requests(), [{ id, provider, url }]);
  });

  test(`${surface} ignores a held reload when Spotify takes over the same ID`, async () => {
    const f = await reloadFixture(surface);
    const release = holdReloadPointer(f, f.reload());
    const spotify = { provider: "spotify", url: "https://open.spotify.com/" };
    f.update(spotify);
    release();
    await f.flush();
    assert.deepEqual(f.requests(), []);
    if (surface === "Quick Switch") {
      f.events.get("quick-switch")({});
      assert.equal(f.reload(), null);
    } else {
      assert.equal(f.reload().hidden, false);
      f.reload().click();
      await f.flush();
      assert.deepEqual(f.requests(), [{ id: f.first.id, ...spotify }]);
    }
  });
}

test("the footer ignores a reload after the connection recovers", async () => {
  const f = await reloadFixture("footer");
  const button = f.reload();
  const release = holdReloadPointer(f, button);
  f.events.get("connection-changed")({ payload: "connected" });
  assert.equal(button.hidden, true);
  release();
  button.click();
  await f.flush();
  assert.deepEqual(f.requests(), []);
});

test("returning to the same account cannot revive a previous reload error", async () => {
  const f = await reloadFixture("Quick Switch");
  f.reload().click();
  f.update({}, f.second.id);
  f.update();
  f.pending[0].reject(new Error("late rejection"));
  await f.flush();
  assert.doesNotMatch(f.status(), /Could not reload/);
});

test("a successful footer retry supersedes an older pending Quick Switch reload", async () => {
  const f = await reloadFixture("Quick Switch");
  f.reload().click();
  f.document.querySelector(".footer-reload").click();
  f.pending[1].resolve();
  await f.flush();
  f.pending[0].reject(new Error("late rejection"));
  await f.flush();
  assert.doesNotMatch(f.status(), /Could not reload/);
});

test("a reload failure follows a rename but clears on retry or session replacement", async () => {
  const f = await reloadFixture("footer");
  f.reload().click();
  f.update({ name: "Renamed" });
  f.pending[0].reject(new Error("failed"));
  await f.flush();
  assert.match(f.status(), /Could not reload/);
  f.reload().click();
  f.pending[1].resolve();
  await f.flush();
  assert.doesNotMatch(f.status(), /Could not reload/);
  f.reload().click();
  f.pending[2].reject(new Error("failed"));
  await f.flush();
  assert.match(f.status(), /Could not reload/);
  f.update({ url: "https://new.example/" });
  assert.doesNotMatch(f.status(), /Could not reload/);
});

test("a newer download notice takes precedence over a delayed reload error", async () => {
  const f = await reloadFixture("footer");
  f.reload().click();
  f.events.get("attachment-download")({
    payload: { serviceId: f.first.id, state: "completed", path: "example.txt" },
  });
  assert.match(f.status(), /example\.txt/);
  f.pending[0].reject(new Error("late rejection"));
  await f.flush();
  assert.match(f.status(), /example\.txt/);
});

test("connection recovery invalidates a delayed reload failure", async () => {
  const f = await reloadFixture("footer");
  f.reload().click();
  f.events.get("connection-changed")({ payload: "connected" });
  f.pending[0].reject(new Error("late rejection"));
  await f.flush();
  assert.doesNotMatch(f.status(), /Could not reload/);
});

test("recreating a missing view from the footer clears its activation error", async () => {
  const f = await reloadFixture("footer");
  f.button(f.second.id).click();
  f.update({}, f.second.id);
  f.events.get("connection-changed")({ payload: "error" });
  await f.flush();
  assert.match(f.status(), /Could not open service/);
  f.reload().click();
  f.events.get("connection-changed")({ payload: "connected" });
  f.pending[0].resolve();
  await f.flush();
  assert.equal(f.status(), "");
});

test("a fresh failure opening another account supersedes a reload failure", async () => {
  const f = await reloadFixture("footer");
  f.button(f.second.id).click();
  await f.flush();
  assert.match(f.status(), /Could not open service/);
  f.reload().click();
  f.pending[0].reject(new Error("failed"));
  await f.flush();
  assert.match(f.status(), /Could not reload/);
  f.button(f.second.id).click();
  await f.flush();
  assert.match(f.status(), /Could not open service/);
});
