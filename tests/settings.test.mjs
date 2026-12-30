import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import {
  servicesDom,
  dispatch,
  setServiceField,
  applyServiceDialog,
  chooseProvider,
} from "./helpers/services-dom.mjs";

const result = await build({
  stdin: {
    contents:
      'export { renderSettings } from "./src/settings/settings.ts"; export { renderAbout } from "./src/ui/about.ts"; export { languageNames, resources } from "./src/i18n/index.ts"; export { providers } from "./src/app/providers.ts";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "iife",
  globalName: "settingsUi",
  loader: { ".md": "text" },
  plugins: [
    {
      name: "desktop-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/api\// }, ({ path }) => ({
          path,
          namespace: "desktop-fixture",
        }));
        builder.onLoad(
          { filter: /.*/, namespace: "desktop-fixture" },
          ({ path }) => ({
            contents: path.endsWith("core")
              ? "export const invoke = (...args) => globalThis.nativeInvoke(...args)"
              : "export const listen = (...args) => globalThis.nativeListen(...args)",
            loader: "js",
          }),
        );
        builder.onLoad({ filter: /[\\/]theme[\\/]theme\.ts$/ }, () => ({
          contents:
            "export const applyTheme = () => {}; export const bindShellTheme = async () => {}",
          loader: "js",
        }));
      },
    },
  ],
});

test("Notification Center groups by account, filters locally and routes only opaque notice IDs", async () => {
  const service = {
    provider: "synology-chat",
    name: "Work",
    url: "https://nas.example/chat/",
    enabled: true,
    notifications: true,
  };
  const f = await fixture({
    settings: {
      services: [
        { ...service, id: "alpha" },
        { ...service, id: "beta", name: "Home" },
      ],
    },
    centerNotices: [
      { id: 3, serviceId: "beta", time: 3000, read: false },
      { id: 2, serviceId: "alpha", time: 2000, read: true },
      { id: 1, serviceId: "alpha", time: 1000, read: false },
    ],
  });
  assert.ok(!f.calls.some((c) => c.command === "get_notification_center"));
  f.listeners.get("settings-section-requested")({
    payload: "notification-center",
  });
  await f.flush();
  const controls = f.document.getElementById("center-controls");
  const title = f.document.getElementById(
    controls.getAttribute("aria-labelledby"),
  );
  assert.equal(title.tagName, "SUMMARY");
  assert.equal(title.textContent, "Notification Center");
  assert.equal(controls.querySelector("legend"), null);
  const history = f.document.getElementById("center-history");
  assert.deepEqual(
    [...history.querySelectorAll("h3")].map((node) => node.textContent),
    ["Synology Chat · Home", "Synology Chat · Work"],
  );
  const firstRow = history.querySelector('[data-notice-action="1-open"]');
  firstRow.focus();
  f.listeners.get("notification-center-changed")();
  await f.flush();
  assert.equal(
    history.querySelector('[data-notice-action="1-open"]'),
    firstRow,
  );
  assert.equal(f.document.activeElement, firstRow);
  const selected = f.document.getElementById("center-service");
  selected.value = "alpha";
  dispatch(f.window, selected, "change");
  const unread = f.document.getElementById("center-unread");
  unread.checked = true;
  dispatch(f.window, unread, "change");
  assert.equal(history.querySelectorAll("li").length, 1);
  history.querySelector('[data-notice-action="1-open"]').click();
  await f.flush();
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        f.calls.find((c) => c.command === "open_local_notice").args,
      ),
    ),
    { id: 1 },
  );
  history.querySelector('[data-notice-action="1-read"]').click();
  await f.flush();
  assert.equal(history.textContent, "No matching notices.");
  selected.value = "beta";
  dispatch(f.window, selected, "change");
  history.querySelector('[data-notice-action="3-dismiss"]').click();
  await f.flush();
  assert.equal(history.textContent, "No matching notices.");
  assert.ok(
    !f.calls.some(
      (c) => c.command === "save_settings" || c.command.includes("acknowledge"),
    ),
  );
});

test("Notification Center expires the selected mute without focus and rechecks the deadline on click", async () => {
  let now = 1_800_000_000_000;
  const pending = new Map();
  const f = await fixture({
    settings: {
      notificationPolicy: {
        doNotDisturb: false,
        quietHours: null,
        services: {
          chatplus: { muteUntil: now + 5000, sound: true, preview: null },
        },
      },
    },
    clock: {
      Date: class extends Date {
        static now() {
          return now;
        }
      },
      setTimeout(fn, delay) {
        pending.set(fn, delay);
        return fn;
      },
      clearTimeout(fn) {
        pending.delete(fn);
      },
    },
  });
  f.listeners.get("settings-section-requested")({
    payload: "notification-center",
  });
  await f.flush();
  const field = (name) => f.document.getElementById("center-" + name);
  const select = (value) => {
    field("service").value = value;
    dispatch(f.window, field("service"), "change");
  };
  const expiry = () => [...pending].find(([, delay]) => delay === 5000)?.[0];
  select("chatplus");
  assert.equal(field("mute").dataset.muted, "true");
  assert.ok(field("until").textContent);
  assert.ok(expiry());
  select("");
  assert.equal(expiry(), undefined);
  select("chatplus");
  now += 5000;
  expiry()();
  assert.equal(field("mute").dataset.muted, "false");
  assert.equal(field("until").textContent, "");
  assert.equal(expiry(), undefined);
  // A sleeping WebView can deliver the click before the timer callback.
  now -= 5000;
  select("chatplus");
  assert.ok(expiry());
  now += 5000;
  field("mute").click();
  await f.flush();
  const request = f.calls.find(
    (c) => c.command === "change_notification_policy",
  );
  assert.equal(request.args.change.muted, true);
  assert.equal(request.args.change.id, "chatplus");
  assert.equal(expiry(), undefined);
});

test("a burst of notifications needs one snapshot for the open center", async () => {
  const f = await fixture();
  f.listeners.get("settings-section-requested")({
    payload: "notification-center",
  });
  await f.flush();
  const reads = () =>
    f.calls.filter((c) => c.command === "get_notification_center").length;
  const before = reads();
  for (let i = 0; i < 100; ++i)
    f.listeners.get("notification-center-changed")();
  await f.flush();
  assert.equal(reads() - before, 1);
});

test("clearing a displayed conversation excludes other accounts, read rows and new events", async () => {
  const service = {
    provider: "discord",
    name: "Home",
    url: "https://discord.com/app/",
    enabled: true,
    notifications: true,
  };
  const f = await fixture({
    settings: {
      services: [
        { ...service, id: "home" },
        { ...service, id: "work", name: "Work" },
        {
          ...service,
          id: "nas",
          provider: "synology-chat",
          name: "NAS",
          url: "https://nas.example/",
        },
      ],
    },
    centerNotices: [
      { id: 5, serviceId: "nas", time: 5000, read: false },
      { id: 4, serviceId: "work", time: 4000, read: false },
      { id: 3, serviceId: "home", time: 3000, read: true },
      {
        id: 2,
        serviceId: "home",
        time: 2000,
        read: false,
        conversationGroup: 1,
      },
      {
        id: 1,
        serviceId: "home",
        time: 1000,
        read: false,
        conversationGroup: 1,
      },
    ],
  });
  f.listeners.get("settings-section-requested")({
    payload: "notification-center",
  });
  await f.flush();
  const byId = (id) => f.document.getElementById("center-" + id);
  byId("provider").value = "discord";
  dispatch(f.window, byId("provider"), "change");
  assert.equal(byId("service").querySelector('[value="nas"]'), null);
  assert.equal(byId("history").querySelectorAll("h3").length, 2);
  byId("service").value = "home";
  dispatch(f.window, byId("service"), "change");
  byId("unread").checked = true;
  dispatch(f.window, byId("unread"), "change");
  assert.equal(
    byId("history").querySelectorAll(".center-conversation li").length,
    2,
  );
  byId("clear").focus();
  byId("clear").click();
  // Browsers move focus to the document when the pending operation disables
  // the fieldset. LinkeDOM leaves the prior activeElement in place.
  f.document.body.focus();
  await f.flush();
  assert.deepEqual(
    Array.from(
      f.calls.find((c) => c.command === "dismiss_local_notices").args.ids,
    ),
    [2, 1],
  );
  assert.equal(byId("history").textContent, "No matching notices.");
  assert.equal(byId("clear").disabled, true);
  assert.equal(f.document.activeElement, byId("service"));
});

async function fixture(options = {}) {
  const { window, document } = parseHTML(
    '<html><body><main id="app"></main></body></html>',
  );
  const dom = servicesDom(window, document);
  // LinkeDOM implements select reading but not browser value assignment.
  Object.defineProperty(window.HTMLSelectElement.prototype, "value", {
    configurable: true,
    get() {
      return (
        this.querySelector("option[selected]")?.getAttribute("value") ??
        this.firstElementChild?.getAttribute("value") ??
        ""
      );
    },
    set(value) {
      for (const option of this.querySelectorAll("option"))
        option.toggleAttribute(
          "selected",
          option.getAttribute("value") === value,
        );
    },
  });
  const settings = {
    onboardingCompleted: true,
    serverUrl: "https://example.com/chat/",
    serviceSchema: 1,
    activeService: "chatplus",
    services: [
      {
        id: "chatplus",
        provider: "synology-chatplus",
        name: "ChatPlus",
        url: "https://example.com/chat/",
        enabled: true,
        notifications: true,
      },
    ],
    theme: "system",
    language: "en",
    autostart: false,
    minimizeToTray: true,
    closeToTray: true,
    externalLinks: true,
    automaticUpdates: false,
    includeBetaUpdates: false,
    desktopNotifications: false,
    notificationPreview: "sender",
    notificationCooldown: 60,
    notificationSound: true,
    unreadTitle: true,
    unreadTray: true,
    ...options.settings,
  };
  let settingsTarget = options.target ?? null;
  let focused = null,
    scrolled = null,
    selected = null;
  Object.defineProperty(document, "activeElement", {
    configurable: true,
    get: () => focused,
  });
  document.hasFocus = () => true;
  window.HTMLElement.prototype.focus = function () {
    focused = this;
  };
  window.HTMLElement.prototype.scrollIntoView = function () {
    scrolled = this.id;
  };
  window.HTMLInputElement.prototype.select = function () {
    selected = this.id;
  };
  const create = document.createElement.bind(document);
  document.createElement = (tag) => {
    const element = create(tag);
    if (tag === "dialog") {
      element.showModal = () => element.setAttribute("open", "");
      element.close = () => element.removeAttribute("open");
    }
    return element;
  };
  const calls = [],
    listeners = new Map();
  let centerNotices = structuredClone(options.centerNotices ?? []);
  let updateState = {
    configured: true,
    includeBetaUpdates: settings.includeBetaUpdates,
    phase: "idle",
    currentVersion: "0.5.0-beta.3",
    latestVersion: null,
    notes: "",
    downloaded: 0,
    total: null,
    message: "",
    messageCode: "",
    lastSuccessfulCheck: null,
    ...options.updateState,
  };
  const deferred = new Map();
  let failSave = false;
  let failRemove = false;
  let failRemoveAfterSave = false;
  const context = {
    window,
    document,
    navigator: { userAgent: "Windows" },
    Audio: options.Audio,
    structuredClone,
    URL,
    URLSearchParams,
    ...(options.search === undefined
      ? {}
      : { location: { search: options.search } }),
    crypto: globalThis.crypto,
    AbortController,
    ...dom,
    setTimeout: () => 1,
    clearTimeout() {},
    ...options.clock,
    nativeListen: async (event, callback) => {
      listeners.set(event, callback);
      return () => {
        if (listeners.get(event) === callback) listeners.delete(event);
      };
    },
    nativeInvoke: async (command, args) => {
      // Native IPC captures a request before asynchronous work starts.
      args = structuredClone(args);
      calls.push({ command, args });
      if (command === "get_notification_sound")
        return options.customSound ?? null;
      if (command === "set_notification_sound") {
        if (options.soundFailure) throw new Error("Cannot replace sound");
        return !args.reset;
      }
      if (command === "get_settings") return structuredClone(settings);
      if (command === "get_performance_state") {
        await deferred.get(command)?.promise;
        return structuredClone({
          effectiveProfile: settings.performance?.profile ?? "balanced",
          services: { chatplus: "foreground" },
          memoryTargets: false,
          batteryAware: false,
          ...options.performanceState,
        });
      }
      if (command === "get_notification_center")
        return structuredClone(centerNotices);
      if (command === "change_notification_policy")
        return structuredClone(settings.notificationPolicy);
      if (command === "dismiss_local_notices") {
        centerNotices = centerNotices.filter((n) => !args.ids.includes(n.id));
        return;
      }
      if (command === "update_local_notice") {
        if (args.action === "dismiss")
          centerNotices = centerNotices.filter((n) => n.id !== args.id);
        else centerNotices.find((n) => n.id === args.id).read = true;
      }
      if (command === "sample_resources") {
        await deferred.get(command)?.promise;
        return {
          version: "1.0.4",
          os: "windows",
          uptimeSeconds: 1,
          mainResidentBytes: null,
          mainPrivateResidentBytes: 1048576,
          appWebviewPrivateResidentBytes: null,
          serviceWebviewPrivateResidentBytes: null,
          sharedWebviewPrivateResidentBytes: null,
          mainCpuPercent: null,
          activeServices: 2,
          webviewProcesses: null,
          webviewVersion: "QA runtime",
          ...options.resources,
        };
      }
      if (command === "get_validation_fixture_service_ids")
        return structuredClone(options.fixtureServiceIds ?? []);
      if (command === "get_status") return null;
      if (command === "take_service_settings_target") {
        const target = settingsTarget;
        settingsTarget = null;
        return target;
      }
      if (command === "get_notification_permission") {
        const response = {
          state: "enabled",
          granted: true,
          webviewState: "granted",
          message: "Fixture",
          ...options.permission,
        };
        await deferred.get(command)?.promise;
        return response;
      }
      if (command === "request_notification_permission") {
        if (options.permissionError) throw options.permissionError;
        const response = {
          state: "enabled",
          granted: true,
          webviewState: "granted",
          message: "Fixture",
          ...options.permission,
        };
        await deferred.get(command)?.promise;
        return response;
      }
      if (command === "get_update_state") {
        await options.beforeUpdateReady?.({ document, window, listeners });
        return structuredClone(updateState);
      }
      if (command === "complete_onboarding") {
        settings.onboardingCompleted = true;
        return structuredClone(settings);
      }
      if (command === "save_settings") {
        await deferred.get(command)?.promise;
        if (failSave) throw "Could not save settings.";
        Object.assign(settings, structuredClone(args.settings));
        updateState = {
          ...updateState,
          includeBetaUpdates: settings.includeBetaUpdates,
        };
        listeners.get("update-state")?.({
          payload: structuredClone(updateState),
        });
        if (
          !settings.services.some(
            (service) =>
              service.enabled && service.id === settings.activeService,
          )
        )
          settings.activeService =
            settings.services.find((service) => service.enabled)?.id ?? null;
        settings.serverUrl =
          settings.services.find(
            (service) => service.id === settings.activeService,
          )?.url ?? "";
        listeners.get("settings-changed")?.({
          payload: structuredClone(settings),
        });
        if (failRemoveAfterSave)
          throw "Settings saved. Restart to apply service changes.";
      }
      if (command === "remove_service") {
        await deferred.get(command)?.promise;
        if (failRemove) throw "Could not remove service.";
        settings.services = settings.services.filter(
          (service) => service.id !== args.id,
        );
        settings.activeService = settings.services[0]?.id ?? null;
        settings.serverUrl = settings.services[0]?.url ?? "";
        listeners.get("settings-changed")?.({
          payload: structuredClone(settings),
        });
        if (failRemoveAfterSave)
          throw "Settings saved. Restart to apply service changes.";
      }
    },
  };
  runInNewContext(result.outputFiles[0].text, context);
  if (options.page === "about") await context.settingsUi.renderAbout();
  else await context.settingsUi.renderSettings();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    window,
    document,
    calls,
    flush,
    settings,
    listeners,
    languageNames: context.settingsUi.languageNames,
    resources: context.settingsUi.resources,
    providers: context.settingsUi.providers,
    recoverSave: () => {
      failSave = false;
    },
    defer: (command) => {
      let resolve;
      const promise = new Promise((done) => {
        resolve = done;
      });
      deferred.set(command, { promise });
      return () => {
        deferred.delete(command);
        resolve();
      };
    },
    scrolled: () => scrolled,
    selected: () => selected,
    target: (value) => {
      settingsTarget = value;
    },
    fail: () => {
      failSave = true;
    },
    failRemoval: () => {
      failRemove = true;
    },
    failRemovalAfterSave: () => {
      failRemoveAfterSave = true;
    },
  };
}

function freshSettings(overrides = {}) {
  return {
    onboardingCompleted: false,
    serverUrl: "",
    services: [],
    activeService: null,
    serviceSchema: 1,
    ...overrides,
  };
}

test("Performance reflects native capabilities and saves the confirmed startup policy", async () => {
  const f = await fixture();
  const q = (selector) => f.document.querySelector(selector);
  q("#tab-performance").click();
  await f.flush();
  assert.equal(q('[data-metric="profile"]').textContent, "Balanced");
  assert.equal(q(".perf-service small").textContent, "Foreground");
  assert.equal(q('[data-metric="memory"]').textContent, "1 MiB");
  assert.equal(
    q('[data-metric="memory"]').previousElementSibling.textContent,
    "Main process private RAM",
  );
  assert.equal(q('[data-flag="batteryAware"]').disabled, true);
  const service = () => q('[data-performance-service="chatplus"]');
  assert.equal(service().querySelector('[value="optimized"]').disabled, true);
  const profile = q('[name="performance-profile"][value="custom"]');
  profile.checked = true;
  dispatch(f.window, profile, "change");
  assert.equal(q('[data-flag="optimizeBackground"]').disabled, true);
  assert.equal(q('[data-metric="profile"]').textContent, "Balanced");
  for (const accept of [false, true]) {
    f.window.confirm = () => accept;
    service().value = "demand";
    dispatch(f.window, service(), "change");
    assert.equal(service().value, accept ? "demand" : "inherit");
  }
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.performance.profile, "custom");
  assert.equal(f.settings.services[0].loadOnDemand, true);
  assert.equal(f.settings.services[0].notifications, true);
});

test("Performance labels each measured scope and interval, including main-only and missing counters", async () => {
  const resources = {
    os: "linux",
    mainResidentBytes: 32 * 1024 ** 2,
    mainPrivateResidentBytes: null,
    mainCpuPercent: 0,
    groupCpuPercent: null,
    groupPrivateResidentBytes: null,
  };
  const f = await fixture({ resources });
  const q = (selector) => f.document.querySelector(selector);
  const value = (key) => {
    const node = q(`[data-metric="${key}"]`);
    return [node.previousElementSibling.textContent, node.textContent];
  };
  q("#tab-performance").click();
  await f.flush();
  assert.deepEqual(value("memory"), ["Main process memory", "32 MiB"]);
  const breakdown = q("[data-memory-breakdown]");
  assert.equal(breakdown.hidden, true);
  assert.deepEqual(value("cpu"), ["Main process CPU", "0%"]);
  assert.match(q("[data-feedback]").textContent, /since startup/);

  Object.assign(resources, {
    os: "windows",
    groupPrivateResidentBytes: 80 * 1024 ** 2,
    mainPrivateResidentBytes: 8 * 1024 ** 2,
    appWebviewPrivateResidentBytes: 12 * 1024 ** 2,
    serviceWebviewPrivateResidentBytes: 40 * 1024 ** 2,
    sharedWebviewPrivateResidentBytes: 20 * 1024 ** 2,
  });
  q("[data-measure]").click();
  await f.flush();
  assert.deepEqual(value("memory"), ["App memory", "80 MiB"]);
  assert.equal(breakdown.hidden, false);
  assert.equal(breakdown.hasAttribute("open"), true);
  assert.deepEqual(
    [...breakdown.querySelectorAll("dd")].map((row) => row.textContent),
    ["8 MiB", "12 MiB", "40 MiB", "20 MiB"],
  );
  assert.deepEqual(value("cpu"), ["Main process CPU", "0%"]);
  resources.groupCpuPercent = 120.5;
  q("[data-measure]").click();
  await f.flush();
  assert.deepEqual(value("cpu"), ["App CPU", "120.5%"]);
  assert.match(q("[data-feedback]").textContent, /between measurements/);
  assert.doesNotMatch(q("[data-feedback]").textContent, /since startup/);

  Object.assign(resources, {
    groupPrivateResidentBytes: null,
    appWebviewPrivateResidentBytes: 0,
    sharedWebviewPrivateResidentBytes: null,
  });
  q("[data-measure]").click();
  await f.flush();
  assert.deepEqual(value("memory"), ["Main process private RAM", "8 MiB"]);
  assert.deepEqual(value("cpu"), ["App CPU", "120.5%"]);
  assert.deepEqual(
    [...breakdown.querySelectorAll("dd")].map((row) => row.textContent),
    ["8 MiB", "0 MiB", "40 MiB", "Unavailable"],
  );

  Object.assign(resources, {
    groupCpuPercent: null,
    mainCpuPercent: null,
    mainPrivateResidentBytes: null,
    groupPrivateResidentBytes: null,
    mainResidentBytes: null,
  });
  q("[data-measure]").click();
  await f.flush();
  assert.deepEqual(value("memory"), ["App memory", "Unavailable"]);
  assert.deepEqual(value("cpu"), ["App CPU", "Unavailable"]);
});

test("Performance ignores a late sample after leaving and releases the native listener on close", async () => {
  const f = await fixture({
    resources: { groupPrivateResidentBytes: 16 * 1024 ** 2 },
  });
  const q = (selector) => f.document.querySelector(selector);
  const finish = f.defer("sample_resources");
  q("#tab-performance").click();
  q("#tab-general").click();
  const requests = f.calls.length;
  f.listeners.get("performance-changed")();
  finish();
  await f.flush();
  assert.equal(f.calls.length, requests);
  assert.equal(q('[data-metric="memory"]').textContent, "—");
  assert.equal(q("[data-memory-breakdown]").hidden, true);
  q("#tab-performance").click();
  await f.flush();
  assert.equal(q('[data-metric="memory"]').textContent, "16 MiB");
  const cached = new f.window.Event("pagehide");
  cached.persisted = true;
  f.window.dispatchEvent(cached);
  assert.equal(f.listeners.has("performance-changed"), true);
  f.window.dispatchEvent(new f.window.Event("pagehide"));
  await f.flush();
  assert.equal(f.listeners.has("performance-changed"), false);
});

test("resource measurements need a click in Diagnostics, Settings About and standalone About", async () => {
  for (const page of ["settings", "about"]) {
    const f = await fixture({ page });
    const samples = () =>
      f.calls.filter(({ command }) => command === "sample_resources").length;
    const sections = page === "settings" ? ["diagnostics", "about"] : ["about"];
    assert.equal(samples(), 0);
    for (const section of sections) {
      if (page === "settings")
        f.document.querySelector(`[data-tab="${section}"]`).click();
      const parent =
        page === "settings"
          ? f.document.querySelector(`[data-panel="${section}"]`)
          : f.document.body;
      const details = parent.querySelector(".resource-details");
      const measure = details.querySelector("[data-refresh]");
      const values = details.querySelector("dl");
      const before = samples();
      assert.ok(parent.querySelector("[data-report]"));
      assert.equal(measure.textContent, "Measure resource usage");
      details.open = true;
      details.dispatchEvent(new f.window.Event("toggle"));
      assert.equal(samples(), before);
      const finish = f.defer("sample_resources");
      measure.click();
      measure.click();
      assert.equal(samples(), before + 1);
      if (page === "settings") {
        f.document.querySelector('[data-tab="services"]').click();
        assert.equal(details.open, false);
        details.open = true;
        measure.click();
        assert.equal(samples(), before + 1, "hidden tab cannot start a sample");
        details.open = false;
        f.document.querySelector(`[data-tab="${section}"]`).click();
      } else {
        f.window.dispatchEvent(new f.window.Event("pagehide"));
        assert.equal(details.open, false);
      }
      details.open = true;
      details.dispatchEvent(new f.window.Event("toggle"));
      finish();
      await f.flush();
      assert.equal(
        values.textContent,
        "",
        "old IPC cannot populate the reopened view",
      );
      assert.equal(samples(), before + 1);
      measure.click();
      await f.flush();
      assert.match(values.textContent, /1 MiB/);
      assert.equal(samples(), before + 2);
    }
  }
});

test("Retro saves through the existing preferences without changing service identities", async () => {
  const f = await fixture();
  const services = structuredClone(f.settings.services);
  const theme = f.document.getElementById("theme");
  theme.value = "retro";
  dispatch(f.window, theme, "change");
  assert.equal(f.document.getElementById("retro-options").hidden, false);
  dispatch(f.window, f.document.getElementById("settings"), "submit");
  await f.flush();
  assert.equal(f.settings.theme, "retro");
  assert.deepEqual(
    f.settings.services,
    services.map((service) => ({ notificationColor: "auto", ...service })),
  );
  const reopened = await fixture({ settings: structuredClone(f.settings) });
  assert.equal(reopened.document.getElementById("theme").value, "retro");
  assert.equal(reopened.document.getElementById("retro-options").hidden, false);
});

test("Retro preview is explicit and respects draft mute and theme changes", async () => {
  const heard = [];
  const f = await fixture({
    settings: { theme: "retro", notificationSound: false },
    Audio: class {
      constructor(url) {
        this.url = url;
        heard.push(this);
      }
      addEventListener() {}
      async play() {
        this.played = true;
      }
      pause() {
        this.paused = true;
      }
    },
  });
  const preview = f.document.getElementById("preview-retro-sound");
  const mute = f.document.getElementById("notification-sound");
  assert.equal(preview.disabled, true);
  preview.click();
  await f.flush();
  assert.equal(heard.length, 0);
  mute.checked = true;
  dispatch(f.window, mute, "change");
  assert.equal(preview.disabled, false);
  preview.click();
  await f.flush();
  assert.equal(heard.length, 1);
  assert.equal(heard[0].url, "/sounds/retro-prompt.wav");
  assert.equal(heard[0].played, true);
  mute.checked = false;
  dispatch(f.window, mute, "change");
  assert.equal(heard[0].paused, true);
  const theme = f.document.getElementById("theme");
  theme.value = "light";
  dispatch(f.window, theme, "change");
  assert.equal(f.document.getElementById("retro-options").hidden, true);
  assert.equal(
    f.calls.filter(({ command }) => command === "save_settings").length,
    0,
  );
});

test("restarting a pending Retro preview does not report its deliberate cancellation as failure", async () => {
  const heard = [];
  const f = await fixture({
    settings: { theme: "retro", notificationSound: true },
    Audio: class {
      constructor() {
        heard.push(this);
      }
      addEventListener() {}
      play() {
        if (heard.length > 1) return Promise.resolve();
        return new Promise((_, reject) => {
          this.reject = reject;
        });
      }
      pause() {
        this.reject?.(new Error("play aborted by pause"));
      }
    },
  });
  const preview = f.document.getElementById("preview-retro-sound");
  preview.click();
  preview.click();
  await f.flush();
  assert.equal(heard.length, 2);
  assert.equal(f.document.getElementById("retro-sound-status").textContent, "");
});

test("native permission remains authoritative when the browser shim reports denied", async () => {
  const f = await fixture({
    settings: { desktopNotifications: true },
    permission: { state: "enabled", granted: true, webviewState: "denied" },
  });
  f.document.getElementById("enable-notifications").click();
  await f.flush();
  assert.equal(
    f.document.getElementById("desktop-notifications").checked,
    true,
  );
  f.document.getElementById("save").click();
  await f.flush();
  assert.equal(f.settings.desktopNotifications, true);
});

for (const webviewState of ["denied", "default", "unavailable"]) {
  test(`native permission alone cannot announce browser enablement when ${webviewState}`, async () => {
    const f = await fixture({
      permission: { state: "enabled", granted: true, webviewState },
    });
    f.document.getElementById("enable-notifications").click();
    await f.flush();
    assert.equal(
      f.document.getElementById("status").textContent,
      "Could not enable notifications.",
    );
    assert.equal(
      f.document.getElementById("desktop-notifications").checked,
      true,
      "the explicit native opt-in remains a draft preference",
    );
    assert.equal(
      f.document.getElementById("enable-notifications").hidden,
      false,
    );
  });
}

test("a failed provider grant remains visible and refreshes browser permission without changing saved intent", async () => {
  const f = await fixture({
    settings: { desktopNotifications: true },
    permission: { state: "enabled", granted: true, webviewState: "denied" },
    permissionError:
      "Could not enable provider notifications. Reload this service and retry.",
  });
  await f.flush();
  const before = f.calls.filter(
    (call) => call.command === "get_notification_permission",
  ).length;
  f.document.getElementById("enable-notifications").click();
  await f.flush();
  assert.equal(
    f.document.getElementById("status").textContent,
    "Could not enable provider notifications. Reload this service and retry.",
  );
  assert.equal(
    f.document.getElementById("desktop-notifications").checked,
    true,
  );
  assert.equal(f.document.getElementById("enable-notifications").hidden, false);
  assert.equal(
    f.calls.filter((call) => call.command === "get_notification_permission")
      .length,
    before + 1,
  );
});

test("notification probes capture the selected service and discard an older response", async () => {
  const permission = { webviewState: "denied" };
  const f = await fixture({
    permission,
    settings: { services: twoServices(), activeService: "first" },
  });
  await f.flush();
  const finishOld = f.defer("get_notification_permission");
  f.document.getElementById("tab-notifications").click();
  const finishNew = f.defer("get_notification_permission");
  permission.webviewState = "granted";
  f.settings.activeService = "second";
  f.listeners.get("settings-changed")({ payload: structuredClone(f.settings) });
  await f.flush();
  const probes = f.calls.filter(
    (call) => call.command === "get_notification_permission",
  );
  assert.equal(probes.at(-2).args.serviceId, "first");
  assert.equal(probes.at(-1).args.serviceId, "second");
  const checking = f.document.getElementById(
    "notification-permission",
  ).textContent;
  finishOld();
  await f.flush();
  assert.equal(
    f.document.getElementById("notification-permission").textContent,
    checking,
  );
  finishNew();
  await f.flush();
  assert.equal(f.document.getElementById("enable-notifications").hidden, true);
});

test("an older permission refresh cannot overwrite a newer result for the same service", async () => {
  const permission = { webviewState: "denied" };
  const f = await fixture({ permission });
  await f.flush();
  const finishOld = f.defer("get_notification_permission");
  f.document.getElementById("tab-notifications").click();
  const finishNew = f.defer("get_notification_permission");
  permission.webviewState = "granted";
  f.document.getElementById("tab-notifications").click();
  finishNew();
  await f.flush();
  const latest = f.document.getElementById(
    "notification-permission",
  ).textContent;
  finishOld();
  await f.flush();
  assert.equal(
    f.document.getElementById("notification-permission").textContent,
    latest,
  );
  assert.equal(f.document.getElementById("enable-notifications").hidden, true);
});

test("a permission request for a replaced selection cannot opt in or update its successor", async () => {
  const permission = { webviewState: "denied" };
  const f = await fixture({
    permission,
    settings: { services: twoServices(), activeService: "first" },
  });
  await f.flush();
  const finish = f.defer("request_notification_permission");
  permission.webviewState = "granted";
  f.document.getElementById("enable-notifications").click();
  assert.equal(
    f.calls.find((call) => call.command === "request_notification_permission")
      .args.serviceId,
    "first",
  );
  permission.webviewState = "denied";
  f.settings.activeService = "second";
  f.listeners.get("settings-changed")({ payload: structuredClone(f.settings) });
  await f.flush();
  const latest = f.document.getElementById(
    "notification-permission",
  ).textContent;
  finish();
  await f.flush();
  assert.equal(
    f.document.getElementById("desktop-notifications").checked,
    false,
  );
  assert.equal(
    f.document.getElementById("notification-permission").textContent,
    latest,
  );
  assert.equal(f.document.getElementById("enable-notifications").hidden, false);
});

test("passive same-service permission refreshes preserve a pending explicit opt-in", async () => {
  const permission = { webviewState: "denied" };
  const f = await fixture({ permission });
  await f.flush();
  const finish = f.defer("request_notification_permission");
  permission.webviewState = "granted";
  f.document.getElementById("enable-notifications").click();
  const queries = f.calls.filter(
    (call) => call.command === "get_notification_permission",
  ).length;
  f.document.getElementById("tab-notifications").click();
  f.window.dispatchEvent(new f.window.Event("focus"));
  await f.flush();
  assert.equal(
    f.calls.filter((call) => call.command === "get_notification_permission")
      .length,
    queries,
  );
  finish();
  await f.flush();
  assert.equal(
    f.document.getElementById("desktop-notifications").checked,
    true,
  );
  assert.equal(f.document.getElementById("enable-notifications").hidden, true);
});

for (const failure of ["native-blocked", "request-error"]) {
  test(`notification ${failure} preserves the saved user preference`, async () => {
    const f = await fixture({
      settings: { desktopNotifications: true },
      permission: { state: "blocked", granted: false, webviewState: "denied" },
      ...(failure === "request-error"
        ? { permissionError: "Native unavailable" }
        : {}),
    });
    f.document.getElementById("enable-notifications").click();
    await f.flush();
    assert.equal(
      f.document.getElementById("desktop-notifications").checked,
      true,
    );
    f.document.getElementById("save").click();
    await f.flush();
    assert.equal(f.settings.desktopNotifications, true);
  });
}

function pickOnboardingProvider(fixture, provider) {
  fixture.document
    .querySelector(`.onboarding-provider[data-provider="${provider}"]`)
    .click();
}

test("fresh onboarding lists the actual registry with truthful support and no preselected provider", async () => {
  const f = await fixture({ settings: freshSettings() });
  const cards = [...f.document.querySelectorAll(".onboarding-provider")];
  assert.deepEqual(
    cards
      .filter((card) => !f.providers[card.dataset.provider].experimental)
      .map((card) => card.dataset.provider),
    ["synology-chatplus", "synology-chat"],
  );
  assert.deepEqual(
    cards.map((card) => card.dataset.provider).sort(),
    Object.keys(f.providers).sort(),
  );
  assert.deepEqual(
    [...f.document.querySelectorAll(".provider-category")].map(
      (h) => h.textContent,
    ),
    ["Communication", "Media and social", "Custom services"],
  );
  assert.equal(
    f.document.querySelector(".onboarding-provider[aria-pressed=true]"),
    null,
  );
  assert.equal(f.document.querySelector("dialog"), null);
  assert.equal(f.document.getElementById("server"), null);
  for (const card of cards) {
    const provider = f.providers[card.dataset.provider];
    assert.equal(card.querySelector("strong").textContent, provider.name);
    assert.ok(card.querySelector(".provider-icon"));
    assert.equal(
      card.querySelector(".onboarding-support").textContent,
      provider.experimental ? "Experimental" : "Supported",
    );
    assert.ok(card.querySelector("small").textContent);
  }
  assert.equal(
    f.calls.some((call) => call.command === "save_settings"),
    false,
  );
});

test("choosing ChatPlus reuses the shared validation and persists a fresh isolated service identity", async () => {
  const f = await fixture({
    settings: freshSettings({ includeBetaUpdates: true }),
  });
  pickOnboardingProvider(f, "synology-chatplus");
  assert.equal(
    f.document.getElementById("service-dialog-provider-synology-chatplus")
      .checked,
    true,
  );
  setServiceField(f, "url", "invalid");
  applyServiceDialog(f);
  assert.equal(
    f.calls.some((call) => call.command === "save_settings"),
    false,
  );
  assert.ok(f.document.querySelector("dialog[open]"));
  setServiceField(f, "name", "Home ChatPlus");
  setServiceField(f, "url", "https://chat.example/chat");
  applyServiceDialog(f);
  await f.flush();
  const saved = f.calls.find((call) => call.command === "save_settings").args
    .settings;
  assert.equal(saved.services.length, 1);
  assert.match(saved.services[0].id, /^service-/);
  assert.notEqual(saved.services[0].id, "chatplus");
  assert.equal(saved.services[0].provider, "synology-chatplus");
  assert.equal(saved.services[0].name, "Home ChatPlus");
  assert.equal(saved.services[0].url, "https://chat.example/chat/");
  assert.equal(saved.activeService, saved.services[0].id);
  assert.equal(saved.serverUrl, saved.services[0].url);
  assert.equal(saved.includeBetaUpdates, true);
  assert.equal(saved.onboardingCompleted, false);
  assert.equal(f.document.getElementById("onboarding-picker").hidden, true);
  assert.equal(
    f.document.getElementById("onboarding-continue").disabled,
    false,
  );
  assert.equal(f.document.getElementById("add-service").hidden, false);
});

test("a non-primary provider opens its own shared form without creating a Synology service", async () => {
  const f = await fixture({ settings: freshSettings() });
  pickOnboardingProvider(f, "discord");
  assert.equal(
    f.document.getElementById("service-dialog-provider-discord").checked,
    true,
  );
  assert.equal(
    f.document.getElementById("service-dialog-url").closest(".service-field")
      .hidden,
    true,
  );
  setServiceField(f, "name", "Community");
  applyServiceDialog(f);
  await f.flush();
  assert.equal(f.settings.services.length, 1);
  assert.equal(f.settings.services[0].provider, "discord");
  assert.equal(f.settings.services[0].url, f.providers.discord.defaultUrl);
  assert.equal(f.settings.services[0].name, "Community");
});

test("onboarding saves two different providers before Continue and preserves separate IDs", async () => {
  const f = await fixture({ settings: freshSettings() });
  pickOnboardingProvider(f, "discord");
  applyServiceDialog(f);
  await f.flush();
  const firstId = f.settings.services[0].id;
  f.document.getElementById("add-service").click();
  assert.equal(
    f.document.querySelector(".onboarding-provider[aria-pressed=true]"),
    null,
  );
  pickOnboardingProvider(f, "mattermost");
  setServiceField(f, "url", "https://team.example/");
  setServiceField(f, "name", "Team");
  applyServiceDialog(f);
  await f.flush();
  assert.deepEqual(
    f.settings.services.map((service) => service.provider),
    ["discord", "mattermost"],
  );
  assert.equal(f.settings.services[0].id, firstId);
  assert.notEqual(f.settings.services[1].id, firstId);
  assert.equal(f.settings.services[1].notifications, true);
  assert.equal(
    f.calls.some((call) => call.command === "complete_onboarding"),
    false,
  );
  f.document.getElementById("onboarding-continue").click();
  await f.flush();
  assert.equal(f.settings.onboardingCompleted, true);
  assert.equal(f.calls.at(-1).command, "complete_onboarding");
});

test("Skip persists completion without inventing a service and does not repeat on reopen", async () => {
  const f = await fixture({ settings: freshSettings() });
  f.document.getElementById("onboarding-skip").click();
  await f.flush();
  assert.equal(f.settings.onboardingCompleted, true);
  assert.equal(f.settings.services.length, 0);
  assert.equal(
    f.calls.some((call) => call.command === "save_settings"),
    false,
  );
  const reopened = await fixture({ settings: f.settings });
  assert.equal(reopened.document.querySelector(".onboarding-providers"), null);
  assert.ok(reopened.document.getElementById("tab-services"));
});

test("existing and legacy empty profiles bypass onboarding and use the normal Add route", async () => {
  for (const settings of [
    {},
    { onboardingCompleted: undefined },
    {
      onboardingCompleted: true,
      services: [],
      activeService: null,
      serverUrl: "",
    },
  ]) {
    const f = await fixture({ settings });
    assert.equal(f.document.querySelector(".onboarding-providers"), null);
    assert.ok(f.document.getElementById("tab-services"));
  }
  const f = await fixture({
    settings: { ...freshSettings(), onboardingCompleted: true },
    search: "?section=services&action=add",
  });
  assert.ok(f.document.querySelector(".service-dialog[open]"));
  assert.equal(
    f.document.getElementById("tab-services").getAttribute("aria-selected"),
    "true",
  );
});

test("onboarding Cancel does not save and a failed Add retains one draft for retry", async () => {
  const f = await fixture({ settings: freshSettings() });
  pickOnboardingProvider(f, "discord");
  f.document.querySelector(".service-dialog-footer .secondary").click();
  assert.equal(
    f.calls.some((call) => call.command === "save_settings"),
    false,
  );
  pickOnboardingProvider(f, "discord");
  f.fail();
  applyServiceDialog(f);
  await f.flush();
  assert.equal(f.settings.services.length, 0);
  assert.match(
    f.document.getElementById("onboarding-status").textContent,
    /Could not save/,
  );
  assert.equal(f.document.getElementById("onboarding-continue").disabled, true);
  assert.equal(f.document.getElementById("onboarding-retry").hidden, false);
  const id = f.calls.find((call) => call.command === "save_settings").args
    .settings.services[0].id;
  f.recoverSave();
  f.document.getElementById("onboarding-retry").click();
  await f.flush();
  assert.equal(f.settings.services.length, 1);
  assert.equal(f.settings.services[0].id, id);
  assert.equal(
    f.document.getElementById("onboarding-continue").disabled,
    false,
  );
});

test("onboarding waits for persistence and cannot complete behind an open dialog", async () => {
  const f = await fixture({ settings: freshSettings() });
  pickOnboardingProvider(f, "discord");
  f.document.getElementById("onboarding-skip").click();
  await f.flush();
  assert.equal(
    f.calls.some((call) => call.command === "complete_onboarding"),
    false,
  );
  const finishSave = f.defer("save_settings");
  applyServiceDialog(f);
  await f.flush();
  assert.equal(f.document.getElementById("onboarding-continue").disabled, true);
  assert.equal(f.document.getElementById("add-service").disabled, true);
  f.document.getElementById("onboarding-continue").click();
  await f.flush();
  assert.equal(
    f.calls.some((call) => call.command === "complete_onboarding"),
    false,
  );
  finishSave();
  await f.flush();
  assert.equal(f.settings.services.length, 1);
  assert.equal(
    f.document.getElementById("onboarding-continue").disabled,
    false,
  );
});

test("onboarding accepts a committed save warning and Continue keeps one persisted identity", async () => {
  const f = await fixture({ settings: freshSettings() });
  f.failRemovalAfterSave();
  pickOnboardingProvider(f, "discord");
  applyServiceDialog(f);
  await f.flush();
  assert.equal(f.settings.services.length, 1);
  const id = f.settings.services[0].id;
  assert.equal(f.document.getElementById("onboarding-retry").hidden, true);
  assert.equal(
    f.document.getElementById("onboarding-continue").disabled,
    false,
  );
  assert.equal(f.document.getElementById("onboarding-picker").hidden, true);
  assert.match(
    f.document.getElementById("onboarding-status").textContent,
    /saved/i,
  );
  f.document.getElementById("onboarding-continue").click();
  await f.flush();
  assert.equal(f.settings.onboardingCompleted, true);
  assert.deepEqual(
    f.settings.services.map((service) => service.id),
    [id],
  );
  assert.equal(
    f.calls.filter((call) => call.command === "save_settings").length,
    1,
  );
  assert.equal(f.calls.at(-1).command, "complete_onboarding");
});

test("a persisted service ID cannot acknowledge an onboarding edit that was not saved", async () => {
  const f = await fixture({ settings: freshSettings() });
  pickOnboardingProvider(f, "discord");
  applyServiceDialog(f);
  await f.flush();
  const persisted = structuredClone(f.settings.services[0]);
  f.document
    .getElementById(`service-${persisted.id}-settings`)
    .querySelector('[data-action="edit"]')
    .click();
  setServiceField(f, "name", "Unsaved edit");
  f.fail();
  applyServiceDialog(f);
  await f.flush();
  assert.deepEqual(f.settings.services[0], persisted);
  assert.equal(
    f.document.querySelector(".service-card-name").textContent,
    "Unsaved edit",
  );
  assert.equal(f.document.getElementById("onboarding-retry").hidden, false);
  assert.equal(f.document.getElementById("onboarding-continue").disabled, true);
  assert.match(
    f.document.getElementById("onboarding-status").textContent,
    /Could not save/,
  );
});

test("the existing Settings Add request preserves drafts and refuses a second dialog", async () => {
  const f = await fixture();
  f.document.getElementById("theme").value = "dark";
  f.listeners.get("settings-add-service-requested")();
  const dialog = f.document.querySelector(".service-dialog[open]");
  assert.ok(dialog);
  assert.equal(f.document.getElementById("theme").value, "dark");
  f.listeners.get("settings-add-service-requested")();
  assert.equal(f.document.querySelectorAll(".service-dialog[open]").length, 1);
  assert.equal(f.document.querySelector(".service-dialog[open]"), dialog);
  assert.equal(
    f.calls.some((call) => call.command === "save_settings"),
    false,
  );
});

test("the report shortcut opens a local draft once on startup or when Settings is already open", async () => {
  const f = await fixture({ search: "?section=report" });
  const openReport = () => f.document.querySelector(".report-dialog[open]");
  const draft = openReport();
  assert.ok(draft);
  draft.querySelector("#problem-description").value = "Example problem";
  f.listeners.get("settings-section-requested")({ payload: "report" });
  assert.equal(openReport(), draft);
  assert.equal(f.document.querySelectorAll(".report-dialog").length, 1);
  assert.equal(
    draft.querySelector("#problem-description").value,
    "Example problem",
  );
  draft.close();
  f.listeners.get("settings-section-requested")({ payload: "report" });
  assert.ok(openReport());
  assert.notEqual(openReport(), draft);
  assert.equal(
    f.calls.some((call) => call.command === "sample_resources"),
    false,
  );
  assert.equal(
    f.calls.some((call) => call.command === "open_project_link"),
    false,
  );
});

test("the bundled changelog renders only on first selection and survives section changes", async () => {
  const f = await fixture();
  const history = f.document.getElementById("changelog-content");
  assert.equal(history.firstChild, null);
  f.listeners.get("settings-section-requested")({ payload: "changelog" });
  const first = history.querySelector("article");
  assert.ok(first?.querySelector("h2"));
  assert.ok(history.querySelector("strong"));
  f.document.getElementById("tab-appearance").click();
  f.document.getElementById("tab-changelog").click();
  assert.equal(history.querySelector("article"), first);
});

test("desktop Settings sections support keyboard navigation outside the scrolling content", async () => {
  const f = await fixture();
  const tabs = [...f.document.querySelectorAll('[role="tab"]')];
  assert.deepEqual(
    tabs.map((tab) => tab.dataset.tab),
    [
      "general",
      "appearance",
      "services",
      "notifications",
      "unread",
      "performance",
      "privacy",
      "diagnostics",
      "updates",
      "changelog",
      "about",
    ],
  );
  assert.ok(!f.document.querySelector(".settings-content").contains(tabs[0]));
  const arrow = new f.window.Event("keydown", { cancelable: true });
  arrow.key = "ArrowDown";
  tabs[0].dispatchEvent(arrow);
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(f.document.activeElement, tabs[1]);
  assert.equal(f.document.getElementById("panel-general").hidden, true);
  f.document.getElementById("theme").value = "dark";
  f.listeners.get("settings-section-requested")({ payload: "about" });
  assert.equal(
    f.document.getElementById("tab-about").getAttribute("aria-selected"),
    "true",
  );
  assert.equal(f.document.getElementById("theme").value, "dark");
  assert.equal(f.document.querySelector(".server-section").hidden, true);
});

function searchSettings(f, text) {
  const search = f.document.getElementById("prefs-search");
  search.focus();
  search.value = text;
  dispatch(f.window, search, "input");
  return [...f.document.querySelectorAll("#prefs-results button")];
}

test("settings search navigates account names with the keyboard without opening an editor", async () => {
  const f = await fixture();
  const search = f.document.getElementById("prefs-search");
  const key = (key) =>
    dispatch(f.window, f.document.activeElement, "keydown", { key });
  const changed = structuredClone(f.settings);
  changed.services[0].name = "Studio <a>";
  changed.services.push({
    ...changed.services[0],
    id: "other",
    name: "Studio B",
  });
  f.listeners.get("settings-changed")({ payload: changed });
  assert.equal(searchSettings(f, "example.com").length, 0);
  const results = searchSettings(f, "STUDIO");
  assert.deepEqual(
    results.map((result) => result.textContent),
    ["Edit Studio <a>", "Edit Studio B"],
  );
  assert.equal(results[0].childElementCount, 0);
  key("ArrowDown");
  assert.equal(f.document.activeElement, results[0]);
  key("ArrowDown");
  assert.equal(f.document.activeElement, results[1]);
  key("ArrowUp");
  assert.equal(f.document.activeElement, results[0]);
  key("Escape");
  assert.equal(f.document.activeElement, search);
  assert.equal(search.value, "");
  searchSettings(f, "Studio B");
  key("Enter");
  assert.equal(
    f.document.activeElement,
    f.document.getElementById("service-other-edit"),
  );
  assert.equal(f.document.querySelector(".prefs-picker").value, "services");
  assert.equal(f.document.querySelector("dialog[open]"), null);
});

test("settings search focuses localized actions without executing them", async () => {
  const f = await fixture({ settings: { language: "pl" } });
  const clicked = [];
  for (const [label, selector] of [
    ["services.add", "#add-service"],
    ["report.title", "#settings-support [data-report]"],
    ["backup.export", "#configuration-backup [data-export]"],
    ["backup.import", "#configuration-backup [data-file]"],
    ["center.title", "#notification-center-title"],
  ]) {
    const target = f.document.querySelector(selector);
    target.addEventListener("click", () => clicked.push(label));
    const text = f.resources.pl[label];
    const result = searchSettings(f, text).find(
      (button) => button.textContent === text,
    );
    assert.ok(result, label);
    result.click();
    assert.equal(target.closest("[data-panel]").hidden, false);
    assert.equal(f.document.activeElement, target);
  }
  assert.deepEqual(clicked, []);
  assert.equal(f.document.querySelector("dialog[open]"), null);
  assert.ok(!f.calls.some(({ command }) => command === "export_configuration"));
});

test("settings search skips unavailable actions and handles stale results", async () => {
  const f = await fixture();
  const target = f.document.getElementById("add-service");
  const panel = f.document.getElementById("panel-services");
  for (const attribute of ["disabled", "hidden"]) {
    const [result] = searchSettings(f, "Add service");
    target.setAttribute(attribute, "");
    result.click();
    assert.equal(f.document.activeElement, panel);
    assert.equal(searchSettings(f, "Add service").length, 0);
    target.removeAttribute(attribute);
  }
  const [account] = searchSettings(f, "Edit ChatPlus");
  const changed = structuredClone(f.settings);
  changed.services[0].name = "Office";
  f.listeners.get("settings-changed")({ payload: changed });
  account.click();
  assert.equal(f.document.activeElement, panel);
  assert.equal(searchSettings(f, "Edit ChatPlus").length, 0);
  assert.equal(searchSettings(f, "Edit Office").length, 1);
});

test("settings search reveals nested notification controls and keeps the current draft", async () => {
  const f = await fixture();
  f.listeners.get("settings-section-requested")({
    payload: "notification-center",
  });
  await f.flush();
  const start = f.document.getElementById("center-start");
  const hours = start.closest("details");
  const center = f.document.getElementById("notification-center");
  center.open = false;
  f.document.getElementById("tab-appearance").click();
  f.document.getElementById("theme").value = "dark";
  const search = f.document.getElementById("prefs-search");
  search.value = start.closest("label").textContent.trim();
  dispatch(f.window, search, "input");
  const match = [...f.document.querySelectorAll("#prefs-results button")].find(
    (button) => button.textContent === search.value,
  );
  assert.ok(match);
  match.click();
  assert.equal(f.document.getElementById("panel-notifications").hidden, false);
  assert.equal(center.open, true);
  assert.equal(hours.open, true);
  assert.equal(f.document.activeElement, start);
  assert.equal(f.document.getElementById("theme").value, "dark");
});

test("custom sounds import only local bytes, preserve the last choice on failure and restore the default", async () => {
  const options = { customSound: false };
  const f = await fixture(options);
  const panel = f.document.getElementById("custom-notification-sound");
  assert.equal(panel.hidden, true);
  f.document.getElementById("tab-notifications").click();
  await f.flush();
  const input = panel.querySelector("input");
  const reset = panel.querySelector("button");
  const status = panel.querySelector("[role=status]");
  assert.equal(panel.hidden, false);
  assert.equal(reset.hidden, true);
  let choice;
  Object.defineProperty(input, "files", {
    get: () => (choice ? [choice] : []),
  });
  const choose = async (file) => {
    choice = file;
    dispatch(f.window, input, "change");
    await f.flush();
  };
  await choose({
    size: 1048577,
    arrayBuffer() {
      throw new Error("unexpected read");
    },
  });
  assert.equal(
    f.calls.some((c) => c.command === "set_notification_sound"),
    false,
  );
  const bytes = new Uint8Array(64).fill(3);
  const local = {
    size: bytes.length,
    name: "private-name.wav",
    arrayBuffer: async () => bytes.buffer,
  };
  await choose(local);
  const sent = f.calls.find((c) => c.command === "set_notification_sound").args;
  assert.deepEqual([...sent], [...bytes]);
  assert.equal(reset.hidden, false);
  options.soundFailure = true;
  await choose(local);
  assert.match(status.textContent, /previous choice/i);
  assert.equal(reset.hidden, false);
  options.soundFailure = false;
  reset.click();
  await f.flush();
  assert.equal(reset.hidden, true);
  assert.equal(
    f.calls.some((c) => c.command === "save_settings"),
    false,
  );
});

test("unavailable custom sound support leaves file controls absent", async () => {
  const f = await fixture();
  f.document.getElementById("tab-notifications").click();
  await f.flush();
  assert.equal(f.document.getElementById("sound-file"), null);
});

test("external Updates requests focus the named update summary and preserve unsaved settings", async () => {
  const f = await fixture();
  f.document.getElementById("theme").value = "dark";
  f.listeners.get("settings-section-requested")({ payload: "updates" });
  const summary = f.document.getElementById("update-summary");
  assert.equal(f.document.getElementById("panel-updates").hidden, false);
  assert.equal(f.document.activeElement, summary);
  assert.equal(summary.tabIndex, -1);
  assert.equal(summary.getAttribute("role"), "region");
  assert.equal(summary.getAttribute("aria-labelledby"), "update-heading");
  assert.ok(f.document.getElementById("update-heading").textContent);
  assert.equal(f.scrolled(), "update-summary");
  assert.equal(f.document.getElementById("theme").value, "dark");

  const updatesTab = f.document.getElementById("tab-updates");
  updatesTab.focus();
  const arrow = new f.window.Event("keydown", { cancelable: true });
  arrow.key = "ArrowLeft";
  updatesTab.dispatchEvent(arrow);
  assert.equal(
    f.document.activeElement,
    f.document.getElementById("tab-diagnostics"),
  );
});

test("the initial Updates route waits for the update summary to finish mounting", async () => {
  let mounting = false;
  const f = await fixture({
    search: "?section=updates",
    beforeUpdateReady: ({ document }) => {
      mounting = true;
      assert.equal(document.getElementById("panel-updates").hidden, false);
      assert.equal(document.activeElement, null);
    },
  });
  assert.equal(mounting, true);
  assert.equal(
    f.document.activeElement,
    f.document.getElementById("update-summary"),
  );
  assert.equal(f.scrolled(), "update-summary");
});

test("an Updates event during mounting also waits for the ready summary", async () => {
  const f = await fixture({
    beforeUpdateReady: ({ document, listeners }) => {
      listeners.get("settings-section-requested")({ payload: "updates" });
      assert.equal(document.getElementById("panel-updates").hidden, false);
      assert.equal(document.activeElement, null);
    },
  });
  assert.equal(
    f.document.activeElement,
    f.document.getElementById("update-summary"),
  );
});

test("pending Updates focus yields to navigation, control interaction, and open dialogs", async () => {
  for (const interaction of [
    "navigate",
    "pointerdown",
    "keydown",
    "focusin",
    "blur",
    "dialog",
  ]) {
    const f = await fixture({
      search: "?section=updates",
      beforeUpdateReady: ({ document, window }) => {
        const preference = document.getElementById("include-beta-updates");
        if (interaction === "navigate") {
          document.getElementById("tab-general").click();
          document.getElementById("server").focus();
        } else if (interaction === "dialog") {
          const dialog = document.createElement("dialog");
          document.body.append(dialog);
          dialog.showModal();
          dialog.focus();
        } else if (interaction === "blur") {
          window.dispatchEvent(new window.Event("blur"));
          preference.focus();
        } else {
          preference.dispatchEvent(
            new window.Event(interaction, { bubbles: true }),
          );
          preference.focus();
        }
      },
    });
    assert.notEqual(
      f.document.activeElement,
      f.document.getElementById("update-summary"),
      interaction,
    );
    assert.equal(f.scrolled(), null, interaction);
  }
});

test("an external Updates request preserves an already open modal's focus", async () => {
  const f = await fixture();
  f.document.getElementById("add-service").click();
  const dialog = f.document.querySelector("dialog[open]");
  assert.ok(dialog);
  const previous = f.document.activeElement;
  assert.ok(dialog.contains(previous));
  f.listeners.get("settings-section-requested")({ payload: "updates" });
  assert.equal(f.document.activeElement, previous);
  assert.equal(f.scrolled(), null);
});

test("ordinary Settings Save preserves authorized fixture notification preferences", async () => {
  const mm = {
    id: "fixture-mm",
    provider: "mattermost",
    name: "Synthetic Mattermost",
    url: "http://127.0.0.1:17830/mm/",
    enabled: true,
    notifications: true,
    notificationColor: "#123456",
  };
  const f = await fixture({
    settings: { services: [mm], activeService: mm.id },
    fixtureServiceIds: [mm.id],
  });
  f.document.getElementById("theme").value = "dark";
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].notifications, true);
  openEdit(f, mm.id);
  setServiceField(f, "name", "Renamed fixture");
  setServiceField(f, "notifications", false);
  applyServiceDialog(f);
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].name, "Renamed fixture");
  assert.equal(f.settings.services[0].notifications, false);
  f.document.getElementById("theme").value = "light";
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].notifications, false);
});

test("Mattermost notifications are available without fixture metadata and preserve saved mute until explicitly enabled", async () => {
  for (const [url, fixtureServiceIds] of [
    ["https://mattermost.example.com/", ["mm"]],
    ["http://127.0.0.1:17830/mm/", []],
  ]) {
    const mm = {
      id: "mm",
      provider: "mattermost",
      name: "Mattermost",
      url,
      enabled: true,
      notifications: false,
    };
    const f = await fixture({
      settings: { services: [mm], activeService: mm.id },
      fixtureServiceIds,
    });
    openEdit(f, mm.id);
    assert.equal(
      f.document.getElementById("service-dialog-notifications").disabled,
      false,
    );
    f.document.querySelector(".service-dialog-footer .secondary").click();
    f.document.getElementById("theme").value = "dark";
    submitSettings(f);
    await f.flush();
    assert.equal(f.settings.services[0].notifications, false);
    openEdit(f, mm.id);
    setServiceField(f, "notifications", true);
    applyServiceDialog(f);
    submitSettings(f);
    await f.flush();
    assert.equal(f.settings.services[0].notifications, true);
  }
});

test("fixture metadata refresh cannot override an existing Mattermost mute preference", async () => {
  const mm = {
    id: "mm",
    provider: "mattermost",
    name: "Synthetic Mattermost",
    url: "http://127.0.0.1:17830/mm/",
    enabled: true,
    notifications: false,
  };
  const fixtureServiceIds = [];
  const f = await fixture({
    settings: { services: [mm], activeService: mm.id },
    fixtureServiceIds,
  });
  openEdit(f, mm.id);
  const toggle = f.document.getElementById("service-dialog-notifications");
  assert.equal(toggle.disabled, false);
  fixtureServiceIds.push(mm.id);
  f.listeners.get("settings-changed")({ payload: structuredClone(f.settings) });
  await f.flush();
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.checked, false);
  setServiceField(f, "notifications", true);
  applyServiceDialog(f);
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].notifications, true);
});

test("language selector exposes all nine supported native names without flags", async () => {
  const f = await fixture();
  const names = Object.entries(f.languageNames);
  assert.deepEqual(names, [
    ["en", "English"],
    ["pl", "Polski"],
    ["es", "Español"],
    ["de", "Deutsch"],
    ["fr", "Français"],
    ["ja", "日本語"],
    ["zh-TW", "繁體中文"],
    ["pt-BR", "Português (Brasil)"],
    ["it", "Italiano"],
  ]);
  assert.deepEqual(
    [...f.document.querySelectorAll("#language option")].map((option) => [
      option.value,
      option.textContent,
    ]),
    names,
  );
  assert.equal(
    f.document.getElementById("language").getAttribute("aria-describedby"),
    "language-help",
  );
});

test("each supported language saves, reopens localized Settings and preserves other preferences", async () => {
  const supported = Object.keys((await fixture()).languageNames);
  for (const language of supported) {
    const f = await fixture({
      settings: {
        language: language === "en" ? "pl" : "en",
        theme: "dark",
        includeBetaUpdates: true,
      },
    });
    assert.equal(f.document.getElementById("save").disabled, true);
    const selector = f.document.getElementById("language");
    selector.value = language;
    dispatch(f.window, selector, "change");
    assert.equal(f.document.getElementById("save").disabled, false);
    submitSettings(f);
    await f.flush();
    assert.equal(f.settings.language, language);
    assert.equal(f.document.getElementById("save").disabled, true);
    const reopened = await fixture({ settings: structuredClone(f.settings) });
    assert.equal(reopened.document.documentElement.lang, language);
    assert.equal(reopened.document.getElementById("language").value, language);
    assert.equal(
      reopened.document.querySelector("h1").textContent,
      reopened.resources[language]["common.settings"],
    );
    assert.equal(reopened.document.getElementById("theme").value, "dark");
    assert.equal(
      reopened.document.getElementById("include-beta-updates").checked,
      true,
    );
    assert.equal(reopened.document.getElementById("save").disabled, true);
  }
});

test("Spanish localizes Settings sections and service confirmations and persists language", async () => {
  const f = await fixture({ settings: { language: "es" } });
  assert.equal(f.document.querySelector("h1").textContent, "Configuración");
  assert.equal(
    f.document.getElementById("tab-notifications").textContent,
    "Notificaciones",
  );
  assert.equal(
    f.document.getElementById("tab-changelog").textContent,
    "Historial de cambios",
  );
  assert.equal(f.document.getElementById("tab-about").textContent, "Acerca de");
  assert.equal(f.document.getElementById("language").value, "es");
  assert.equal(
    f.document
      .getElementById("service-chatplus-remove")
      .getAttribute("aria-label"),
    "Eliminar ChatPlus",
  );
  f.document.getElementById("service-chatplus-remove").click();
  await f.flush();
  assert.equal(
    f.document.querySelector("dialog h2").textContent,
    "¿Eliminar el servicio?",
  );
  f.document.querySelector("dialog .secondary:not(.danger)").click();
  await f.flush();
  f.document.getElementById("theme").value = "dark";
  f.document
    .querySelector("form")
    .dispatchEvent(new f.window.Event("submit", { cancelable: true }));
  await f.flush();
  assert.equal(
    f.calls.find((call) => call.command === "save_settings").args.settings
      .language,
    "es",
  );
  assert.match(
    f.document.getElementById("save-feedback").textContent,
    /Configuración guardada/,
  );
});

test("Save persists edited preferences, confirms inline, and Close is separate", async () => {
  const f = await fixture();
  f.document.getElementById("theme").value = "dark";
  f.document.getElementById("include-beta-updates").checked = true;
  f.document
    .querySelector("form")
    .dispatchEvent(new f.window.Event("submit", { cancelable: true }));
  await f.flush();
  const saved = f.calls.find((call) => call.command === "save_settings").args
    .settings;
  assert.equal(saved.theme, "dark");
  assert.equal(saved.includeBetaUpdates, true);
  assert.equal("updateChannel" in saved, false);
  assert.equal(saved.services[0].id, "chatplus");
  assert.equal(saved.services[0].notificationColor, "auto");
  assert.match(
    f.document.getElementById("save-feedback").textContent,
    /Settings saved/,
  );
  assert.ok(f.document.querySelector("form"));
  assert.equal(
    f.calls.filter((call) =>
      /close|notification.*send|send_test/.test(call.command),
    ).length,
    0,
  );
  f.document
    .getElementById("close-settings")
    .dispatchEvent(new f.window.Event("click"));
  await f.flush();
  assert.equal(f.calls.at(-1).command, "close_settings");
});

test("the footer announces saved feedback in one live status and returns to unsaved state on editing", async () => {
  const f = await fixture();
  const status = f.document.querySelector(".settings-save-state");
  const draft = f.document.getElementById("draft-status");
  const feedback = f.document.getElementById("save-feedback");
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(status.querySelectorAll("[aria-live]").length, 0);
  f.document.getElementById("theme").value = "dark";
  submitSettings(f);
  await f.flush();
  assert.equal(draft.hidden, true);
  assert.equal(feedback.hidden, false);
  assert.ok(feedback.textContent);
  assert.ok(f.document.querySelector(".form-footer").contains(feedback));
  const checkbox = f.document.getElementById("include-beta-updates");
  checkbox.checked = true;
  dispatch(f.window, checkbox, "change");
  assert.equal(feedback.hidden, true);
  assert.equal(draft.hidden, false);
  assert.equal(draft.classList.contains("has-unsaved"), true);
});

test("beta checkbox saves and reopens independently from its unsaved draft and installed release type", async () => {
  const f = await fixture();
  const preference = f.document.getElementById("include-beta-updates");
  const helper = f.document.getElementById("update-preference-help");
  const draft = f.document.getElementById("update-preference-draft");
  assert.equal(preference.type, "checkbox");
  assert.equal(preference.checked, false);
  assert.match(preference.closest("label").textContent, /Include beta updates/);
  assert.ok(
    f.document.getElementById(preference.getAttribute("aria-describedby"))
      .textContent,
  );
  assert.equal(f.document.getElementById("update-channel"), null);
  assert.equal(f.document.getElementById("update-saved-channel"), null);
  assert.equal(
    f.document.getElementById("update-release-type").textContent,
    "Beta / Pre-release",
  );
  assert.equal(helper.textContent, "Only stable releases will be checked.");
  assert.equal(draft.hidden, true);
  preference.checked = true;
  dispatch(f.window, preference, "change");
  assert.equal(draft.hidden, false);
  assert.equal(helper.textContent, "Only stable releases will be checked.");
  assert.equal(f.settings.includeBetaUpdates, false);
  assert.equal(f.document.getElementById("save").disabled, false);
  assert.equal(
    f.calls.some((call) => call.command === "check_for_updates"),
    false,
  );
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.includeBetaUpdates, true);
  assert.equal(helper.textContent, "Stable and beta releases will be checked.");
  assert.equal(draft.hidden, true);
  const reopened = await fixture({ settings: structuredClone(f.settings) });
  assert.equal(
    reopened.document.getElementById("include-beta-updates").checked,
    true,
  );
  assert.equal(
    reopened.document.getElementById("update-preference-help").textContent,
    "Stable and beta releases will be checked.",
  );
});

test("failed Save keeps edits visible and does not announce success", async () => {
  const f = await fixture();
  f.fail();
  f.document.getElementById("theme").value = "dark";
  f.document
    .querySelector("form")
    .dispatchEvent(new f.window.Event("submit", { cancelable: true }));
  await f.flush();
  assert.match(
    f.document.getElementById("status").textContent,
    /Could not save/,
  );
  assert.equal(f.document.getElementById("save-feedback").textContent, "");
  assert.equal(f.document.getElementById("theme").value, "dark");
  assert.equal(f.document.getElementById("save").disabled, false);
});

test("Save restores focus to Close after success and Save after failure", async () => {
  for (const failure of [false, true]) {
    const f = await fixture();
    const save = f.document.getElementById("save");
    let restored = false;
    const focusSave = save.focus.bind(save);
    save.focus = () => {
      focusSave();
      restored = true;
    };
    save.focus();
    restored = false;
    if (failure) f.fail();
    f.document.getElementById("theme").value = "dark";
    f.document
      .querySelector("form")
      .dispatchEvent(new f.window.Event("submit", { cancelable: true }));
    f.document.body.focus();
    await f.flush();
    assert.equal(restored, failure);
    assert.equal(
      f.document.activeElement.id,
      failure ? "save" : "close-settings",
    );
    assert.equal(save.disabled, !failure);
  }
});

function submitSettings(f) {
  dispatch(f.window, f.document.getElementById("settings"), "submit");
}
function openEdit(f, id = "chatplus") {
  f.document.getElementById(`service-${id}-edit`).click();
}
function twoServices(provider = "discord") {
  return ["first", "second"].map((id) => ({
    id,
    provider,
    name: id,
    url:
      provider === "discord"
        ? "https://discord.com/app/"
        : `https://example.com/${id}/`,
    enabled: true,
    notifications: true,
    notificationColor: id === "first" ? "blue" : "amber",
  }));
}

test("service menu destinations reuse Settings and open the selected modal field", async () => {
  for (const field of ["name", "notifications", "settings"]) {
    const f = await fixture({ target: { id: "chatplus", field } });
    assert.equal(
      f.document
        .querySelector('[data-tab="services"]')
        .getAttribute("aria-selected"),
      "true",
    );
    assert.equal(f.scrolled(), "service-chatplus-settings");
    assert.equal(
      f.document.activeElement.id,
      field === "notifications"
        ? "service-dialog-notifications"
        : "service-dialog-name",
    );
    assert.ok(f.document.querySelector("dialog[open]"));
    assert.equal(
      f.calls.filter((call) => call.command === "save_settings").length,
      0,
    );
  }
});

test("Settings retargeting preserves the active dialog and reports missing targets", async () => {
  const f = await fixture();
  openEdit(f);
  setServiceField(f, "name", "Unsaved name");
  f.target({ id: "chatplus", field: "name" });
  f.listeners.get("service-settings-requested")();
  await f.flush();
  assert.equal(
    f.document.getElementById("service-dialog-name").value,
    "Unsaved name",
  );
  f.target({ id: "removed", field: "name" });
  f.listeners.get("service-settings-requested")();
  await f.flush();
  assert.match(
    f.document.getElementById("status").textContent,
    /not available in your current draft/,
  );
});

test("context-menu mute updates clean services while explicit draft notification edits survive", async () => {
  for (const edited of [false, true]) {
    const f = await fixture();
    if (edited) {
      openEdit(f);
      setServiceField(f, "notifications", false);
      applyServiceDialog(f);
    }
    const changed = structuredClone(f.settings);
    changed.services[0].notifications = false;
    f.listeners.get("settings-changed")({ payload: changed });
    const unmuted = structuredClone(changed);
    unmuted.services[0].notifications = true;
    f.listeners.get("settings-changed")({ payload: unmuted });
    openEdit(f);
    assert.equal(
      f.document.getElementById("service-dialog-notifications").checked,
      !edited,
    );
    f.document.querySelector(".service-dialog-footer .secondary").click();
    // A retained explicit edit conflicts with a newer external unmute; Save is blocked.
    if (edited) assert.equal(f.document.getElementById("save").disabled, true);
    else
      assert.equal(
        f.document
          .getElementById("draft-status")
          .classList.contains("has-unsaved"),
        false,
      );
  }
});

test("modal Apply changes only the Settings draft; Save persists stable service identity", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  openEdit(f, "first");
  setServiceField(f, "name", "Personal Discord");
  applyServiceDialog(f);
  assert.equal(f.settings.services[0].name, "first");
  assert.equal(
    f.calls.filter((call) => call.command === "save_settings").length,
    0,
  );
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].id, "first");
  assert.equal(f.settings.services[0].provider, "discord");
  assert.equal(f.settings.services[0].name, "Personal Discord");
  assert.equal(f.settings.services[1].id, "second");
  assert.equal(f.settings.services[1].name, "second");
});

test("Services Remove confirms and edits only the draft until Settings Save", async () => {
  const f = await fixture();
  const remove = f.document.getElementById("service-chatplus-remove");
  remove.focus();
  remove.click();
  f.document.querySelector("dialog .secondary:not(.danger)").click();
  await f.flush();
  assert.ok(f.document.getElementById("service-chatplus-settings"));
  assert.equal(f.document.activeElement, remove);
  remove.click();
  f.document.querySelector("dialog .danger").click();
  await f.flush();
  assert.equal(f.document.getElementById("service-chatplus-settings"), null);
  assert.equal(
    f.settings.services.length,
    1,
    "persisted settings still contain the service",
  );
  assert.equal(
    f.calls.filter(
      (call) =>
        call.command === "remove_service" || call.command === "save_settings",
    ).length,
    0,
  );
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services.length, 0);
  assert.equal(f.settings.activeService, null);
});

test("menu Remove uses draft confirmation and cancellation leaves persisted settings untouched", async () => {
  const f = await fixture();
  f.target({ id: "chatplus", field: "remove" });
  f.listeners.get("service-settings-requested")();
  await f.flush();
  assert.match(f.document.querySelector("dialog").textContent, /ChatPlus/);
  f.document.querySelector("dialog .secondary:not(.danger)").click();
  await f.flush();
  assert.ok(f.document.getElementById("service-chatplus-settings"));
  assert.equal(f.settings.services.length, 1);
  assert.equal(
    f.calls.filter(
      (call) =>
        call.command === "remove_service" || call.command === "save_settings",
    ).length,
    0,
  );
});

test("Add Apply and Remove remain local until Save and do not use immediate-removal IPC", async () => {
  const f = await fixture();
  f.document.getElementById("add-service").click();
  chooseProvider(f, "discord");
  setServiceField(f, "name", "Temporary Discord");
  applyServiceDialog(f);
  const rows = [...f.document.querySelectorAll(".service-card")];
  assert.equal(rows.length, 2);
  rows[1].querySelector('[data-action="remove"]').click();
  f.document.querySelector("dialog .danger").click();
  await f.flush();
  assert.equal(f.document.querySelectorAll(".service-card").length, 1);
  assert.equal(
    f.calls.filter(
      (call) =>
        call.command === "remove_service" || call.command === "save_settings",
    ).length,
    0,
  );
  assert.equal(
    f.document.getElementById("draft-status").classList.contains("has-unsaved"),
    false,
  );
});

test("Remove preserves another same-provider instance's unsaved edits", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  openEdit(f, "first");
  setServiceField(f, "name", "Unsaved Personal");
  applyServiceDialog(f);
  f.document.getElementById("service-second-remove").click();
  f.document.querySelector("dialog .danger").click();
  await f.flush();
  assert.equal(
    f.document.querySelector(".service-card-name").textContent,
    "Unsaved Personal",
  );
  assert.equal(f.settings.services[0].name, "first");
  assert.equal(f.settings.services.length, 2);
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services.length, 1);
  assert.equal(f.settings.services[0].id, "first");
  assert.equal(f.settings.services[0].name, "Unsaved Personal");
});

test("Settings Save cannot overlap an editor or removal confirmation", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  f.document.getElementById("theme").value = "dark";
  openEdit(f, "first");
  submitSettings(f);
  await f.flush();
  assert.equal(
    f.calls.filter((call) => call.command === "save_settings").length,
    0,
  );
  f.document.querySelector(".service-dialog-footer .secondary").click();
  f.document.getElementById("service-second-remove").click();
  submitSettings(f);
  await f.flush();
  assert.equal(
    f.calls.filter((call) => call.command === "save_settings").length,
    0,
  );
  f.document.querySelector("dialog .danger").click();
  await f.flush();
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services.length, 1);
  assert.equal(f.settings.theme, "dark");
});

test("pending Save locks preferences and card actions and restores disabled controls", async () => {
  const f = await fixture();
  const finishSave = f.defer("save_settings");
  f.document.getElementById("language").value = "es";
  f.document.getElementById("unread-tray").disabled = true;
  submitSettings(f);
  await f.flush();
  for (const id of [
    "language",
    "theme",
    "service-chatplus-edit",
    "service-chatplus-remove",
    "add-service",
  ])
    assert.equal(f.document.getElementById(id).disabled, true);
  finishSave();
  await f.flush();
  assert.equal(f.document.getElementById("language").disabled, false);
  assert.equal(
    f.document.getElementById("service-chatplus-edit").disabled,
    false,
  );
  assert.equal(f.document.getElementById("unread-tray").disabled, true);
  assert.equal(f.settings.language, "es");
});

test("pending Save blocks repeated submission and menu removal", async () => {
  const f = await fixture();
  const finishSave = f.defer("save_settings");
  f.document.getElementById("theme").value = "dark";
  submitSettings(f);
  await f.flush();
  submitSettings(f);
  f.target({ id: "chatplus", field: "remove" });
  f.listeners.get("service-settings-requested")();
  await f.flush();
  assert.equal(f.document.querySelector("dialog"), null);
  assert.equal(
    f.calls.filter((call) => call.command === "save_settings").length,
    1,
  );
  finishSave();
  await f.flush();
  assert.equal(
    f.document.getElementById("service-chatplus-remove").disabled,
    false,
  );
});

test("saved ordering, colors and duplicate provider IDs reload from one service array", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  f.document
    .getElementById("service-second-settings")
    .querySelector('[data-action="up"]')
    .click();
  submitSettings(f);
  await f.flush();
  const serialized = JSON.parse(JSON.stringify(f.settings));
  assert.deepEqual(
    serialized.services.map((service) => [
      service.id,
      service.notificationColor,
    ]),
    [
      ["second", "amber"],
      ["first", "blue"],
    ],
  );
  const reopened = await fixture({ settings: serialized });
  assert.deepEqual(
    [...reopened.document.querySelectorAll(".service-card")].map(
      (card) => card.dataset.serviceId,
    ),
    ["second", "first"],
  );
  assert.equal(
    reopened.document
      .getElementById("draft-status")
      .classList.contains("has-unsaved"),
    false,
  );
});

test("custom RGB colors persist through Settings Save and reopen independently for duplicate providers", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  openEdit(f, "first");
  setServiceField(f, "color-hex", "#aB12Ef");
  applyServiceDialog(f);
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].notificationColor, "#ab12ef");
  assert.equal(f.settings.services[1].notificationColor, "amber");
  const reopened = await fixture({
    settings: JSON.parse(JSON.stringify(f.settings)),
  });
  openEdit(reopened, "first");
  assert.equal(
    reopened.document.getElementById("service-dialog-color-hex").value,
    "#ab12ef",
  );
  assert.equal(
    reopened.document.getElementById("service-dialog-color-r").value,
    "171",
  );
  assert.equal(
    reopened.document.getElementById("service-dialog-color-g").value,
    "18",
  );
  assert.equal(
    reopened.document.getElementById("service-dialog-color-b").value,
    "239",
  );
});

async function assertSettingsDragSurvivesRailChange(updateRail) {
  const services = twoServices("synology-chatplus");
  const f = await fixture({
    settings: {
      services,
      activeService: "first",
      serverUrl: services[0].url,
      sidebar: { width: 240, workspace: "Work" },
    },
  });
  openEdit(f, "first");
  setServiceField(f, "name", "Work draft");
  applyServiceDialog(f);
  const card = f.document.getElementById("service-first-settings");
  const handle = card.querySelector('[data-action="drag"]');
  const pointer = { button: 0, pointerId: 7, clientX: 30, clientY: 20 };
  handle.focus();
  dispatch(f.window, handle, "pointerdown", pointer);
  dispatch(f.window, f.document, "pointermove", { ...pointer, clientY: 240 });
  assert.ok(card.classList.contains("is-dragging"));
  const selection = structuredClone(f.settings);
  updateRail(selection);
  f.listeners.get("settings-changed")({ payload: selection });
  await f.flush();
  assert.ok(handle.isConnected && handle.hasPointerCapture(7));
  assert.equal(f.document.activeElement, handle);
  assert.equal(f.document.getElementById("server").value, selection.serverUrl);
  assert.ok(card.classList.contains("is-dragging"));
  dispatch(f.window, f.document, "pointerup", pointer);
  submitSettings(f);
  await f.flush();
  const saved = f.calls.find((c) => c.command === "save_settings").args
    .settings;
  assert.deepEqual(
    saved.services.map((s) => s.id),
    ["second", "first"],
  );
  assert.equal(saved.services[1].name, "Work draft");
  assert.equal(saved.activeService, selection.activeService);
  assert.deepEqual(saved.sidebar, selection.sidebar);
}

test("switching workspaces keeps a Settings drag, focus and unsaved edits alive", async () => {
  await assertSettingsDragSurvivesRailChange((selection) => {
    selection.activeService = "second";
    selection.serverUrl = selection.services[1].url;
    selection.sidebar.workspace = "Home";
  });
});

test("resizing the sidebar preserves the Settings drag, focus and unsaved edits", async () => {
  await assertSettingsDragSurvivesRailChange((selection) => {
    selection.sidebar.width = 320;
  });
});

test("a service change accompanying a selection still updates the Settings cards", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  const changed = structuredClone(f.settings);
  changed.activeService = "second";
  changed.services[1].name = "Updated account";
  f.listeners.get("settings-changed")({ payload: changed });
  assert.equal(
    f.document.querySelector("#service-second-settings .service-card-name")
      .textContent,
    "Updated account",
  );
});

test("a switch with a concurrent Spotify preference change preserves an unrelated draft", async () => {
  const services = twoServices();
  Object.assign(services[1], {
    provider: "spotify",
    url: "https://open.spotify.com/",
    showMiniPlayer: true,
    controlSpotifyApp: false,
    notifications: false,
  });
  const f = await fixture({ settings: { services, activeService: "first" } });
  openEdit(f, "first");
  setServiceField(f, "name", "Pending edit");
  applyServiceDialog(f);
  const updated = structuredClone(f.settings);
  updated.activeService = "second";
  updated.serverUrl = services[1].url;
  updated.services[1].showMiniPlayer = false;
  updated.services[1].controlSpotifyApp = true;
  f.listeners.get("settings-changed")({ payload: updated });
  submitSettings(f);
  await f.flush();
  const saved = f.calls.find((c) => c.command === "save_settings").args
    .settings;
  assert.equal(saved.activeService, "second");
  assert.equal(saved.services[0].name, "Pending edit");
  assert.equal(saved.services[1].showMiniPlayer, false);
  assert.equal(saved.services[1].controlSpotifyApp, true);
});

test("external rail ordering merges into dirty name and RGB fields when Settings order is untouched", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  openEdit(f, "first");
  setServiceField(f, "name", "Personal Discord");
  setServiceField(f, "color-hex", "#abcdef");
  applyServiceDialog(f);
  const external = structuredClone(f.settings);
  external.services.reverse();
  f.listeners.get("settings-changed")({ payload: external });
  assert.deepEqual(
    [...f.document.querySelectorAll(".service-card")].map(
      (card) => card.dataset.serviceId,
    ),
    ["second", "first"],
  );
  assert.equal(
    f.document
      .getElementById("service-first-settings")
      .querySelector(".service-card-name").textContent,
    "Personal Discord",
  );
  submitSettings(f);
  await f.flush();
  const saved = f.calls.find((call) => call.command === "save_settings").args
    .settings;
  assert.deepEqual(
    saved.services.map((service) => service.id),
    ["second", "first"],
  );
  assert.equal(saved.services[1].name, "Personal Discord");
  assert.equal(saved.services[1].notificationColor, "#abcdef");
  assert.equal(saved.services[0].notificationColor, "amber");
});

test("external rail ordering preserves an explicit Settings reorder and dirty RGB value", async () => {
  const services = twoServices();
  services.push({
    ...services[0],
    id: "third",
    name: "third",
    notificationColor: "#123456",
  });
  const f = await fixture({ settings: { services, activeService: "first" } });
  openEdit(f, "first");
  setServiceField(f, "color-hex", "#987654");
  applyServiceDialog(f);
  f.document
    .getElementById("service-third-settings")
    .querySelector('[data-action="up"]')
    .click();
  const external = structuredClone(f.settings);
  external.services.reverse();
  f.listeners.get("settings-changed")({ payload: external });
  assert.deepEqual(
    [...f.document.querySelectorAll(".service-card")].map(
      (card) => card.dataset.serviceId,
    ),
    ["first", "third", "second"],
  );
  submitSettings(f);
  await f.flush();
  const saved = f.calls.find((call) => call.command === "save_settings").args
    .settings;
  assert.deepEqual(
    saved.services.map((service) => service.id),
    ["first", "third", "second"],
  );
  assert.equal(saved.services[0].notificationColor, "#987654");
  assert.equal(saved.services[1].notificationColor, "#123456");
});

test("failed save keeps the applied Services draft and valid persisted settings available", async () => {
  const f = await fixture();
  const before = JSON.stringify(f.settings);
  openEdit(f);
  setServiceField(f, "name", "Recoverable draft");
  f.document.querySelector('.service-color-swatch[aria-label="Green"]').click();
  applyServiceDialog(f);
  f.fail();
  submitSettings(f);
  await f.flush();
  assert.equal(JSON.stringify(f.settings), before);
  assert.equal(
    f.document.querySelector(".service-card-name").textContent,
    "Recoverable draft",
  );
  assert.match(
    f.document.getElementById("status").textContent,
    /Could not save/,
  );
  assert.equal(f.document.getElementById("save").disabled, false);
  assert.equal(
    f.document.getElementById("draft-status").classList.contains("has-unsaved"),
    true,
  );
});

test("Close discards applied removal, ordering and colors without writing", async () => {
  const f = await fixture({
    settings: { services: twoServices(), activeService: "first" },
  });
  const before = JSON.stringify(f.settings);
  openEdit(f, "second");
  f.document.querySelector('.service-color-swatch[aria-label="Red"]').click();
  applyServiceDialog(f);
  f.document
    .getElementById("service-second-settings")
    .querySelector('[data-action="up"]')
    .click();
  f.document.getElementById("service-first-remove").click();
  f.document.querySelector("dialog .danger").click();
  await f.flush();
  f.document.getElementById("close-settings").click();
  await f.flush();
  assert.equal(JSON.stringify(f.settings), before);
  assert.equal(
    f.calls.filter((call) => call.command === "save_settings").length,
    0,
  );
  assert.equal(f.calls.at(-1).command, "close_settings");
});

test("a native reconciliation failure after Save retains the committed removal", async () => {
  const f = await fixture();
  f.failRemovalAfterSave();
  f.document.getElementById("service-chatplus-remove").click();
  f.document.querySelector("dialog .danger").click();
  await f.flush();
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services.length, 0);
  assert.equal(f.document.getElementById("service-chatplus-settings"), null);
  assert.match(
    f.document.getElementById("status").textContent,
    /Restart to apply service changes/,
  );
});

test("changing only the Discord indicator enables Settings Save for the selected instance", async () => {
  const f = await fixture({
    settings: {
      services: twoServices(),
      activeService: "first",
      serverUrl: "https://discord.com/app/",
    },
  });
  openEdit(f, "second");
  const select = f.document.getElementById("service-dialog-discord-indicator");
  select.value = "direct-messages-and-mentions";
  dispatch(f.window, select, "change");
  applyServiceDialog(f);
  assert.equal(f.document.getElementById("save").disabled, false);
  submitSettings(f);
  await f.flush();
  assert.equal(f.settings.services[0].discordIndicator, undefined);
  assert.equal(
    f.settings.services[1].discordIndicator,
    "direct-messages-and-mentions",
  );
  assert.equal(f.settings.services[1].notifications, true);
});
