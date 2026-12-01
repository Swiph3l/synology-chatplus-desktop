import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentLanguage, t, type TranslationKey } from "../i18n";
import {
  defaultPerformance,
  type PerformancePreferences,
  type PerformanceSnapshot,
  type Profile,
} from "../app/performance";
import type { ServiceConfig } from "../app/providers";
import type { ResourceSnapshot } from "../app/problem-report";
import { providerIcon } from "../ui/rail-icons";
import { windowsMemoryCounters } from "../ui/resource-usage";

const profiles: Profile[] = ["performance", "balanced", "eco", "custom"];
const flags = [
  ["smartStartup", "perf.smart"],
  ["reducedMotion", "perf.motion"],
  ["batteryAware", "perf.battery"],
  ["optimizeBackground", "perf.optimize"],
] as const;
const policyNames = {
  inherit: "perf.inherit",
  "always-active": "perf.always",
  optimized: "perf.optimized",
  demand: "services.onDemand",
} as const;
const states = {
  foreground: "perf.foreground",
  background: "perf.background",
  optimized: "perf.optimizedState",
  "not-initialized": "perf.waiting",
  recovering: "perf.recovering",
  unavailable: "common.unavailable",
  unknown: "common.unknown",
} as const;

export function mountPerformance(
  root: HTMLElement,
  getPrefs: () => PerformancePreferences,
  setPrefs: (v: PerformancePreferences) => void,
  getServices: () => ServiceConfig[],
  changed: () => void,
  locked: () => boolean,
) {
  const panel = root.closest<HTMLElement>("[data-panel]")!;
  root.innerHTML = `<dl class="perf-overview">${["memory", "cpu", "services", "profile"].map((id, i) => `<div><dt>${t((["perf.memory", "perf.cpu", "resources.services", "perf.profile"] as const)[i])}</dt><dd data-metric="${id}">—</dd></div>`).join("")}</dl>
    <details class="resource-details" data-memory-breakdown open hidden><summary>${t("perf.memoryBreakdown")}</summary>
      <dl class="resource-values">${windowsMemoryCounters.map(([label, key]) => `<dt>${t(label)}</dt><dd data-metric="${key}">—</dd>`).join("")}</dl>
      <p class="support-help">${t("resources.windowsMemoryScope")}</p></details>
    <p class="perf-sample"><button type="button" class="secondary" data-measure>${t("resources.refresh")}</button><span data-feedback role="status"></span></p>
    <fieldset class="perf-profiles"><legend>${t("perf.profile")}</legend>${profiles.map((p) => `<label class="perf-choice"><input type="radio" name="performance-profile" value="${p}"><span><strong>${t(`perf.${p}`)}</strong><small>${t(`perf.${p}Help`)}</small></span></label>`).join("")}</fieldset>
    <fieldset><legend>${t("perf.policies")}</legend><p class="prefs-help">${t("perf.demandMemoryHelp", { policy: t("services.onDemand") })}</p><div class="perf-services"></div></fieldset>
    <details class="perf-advanced"><summary>${t("perf.advanced")}</summary>${flags.map(([key, label]) => `<label class="toggle"><input type="checkbox" id="perf-${key}" data-flag="${key}">${t(label)}</label>`).join("")}
      <p class="prefs-help" data-limit></p><button type="button" class="secondary" data-reset>${t("perf.reset")}</button></details>`;
  const feedback = root.querySelector<HTMLElement>("[data-feedback]")!;
  const measureButton =
    root.querySelector<HTMLButtonElement>("[data-measure]")!;
  const list = root.querySelector<HTMLElement>(".perf-services")!;
  const breakdown = root.querySelector<HTMLDetailsElement>(
    "[data-memory-breakdown]",
  )!;
  let state: PerformanceSnapshot | undefined;
  let visible = false,
    generation = 0,
    stateRequest = 0,
    sampling = false;
  const metric = (id: string, value: string, label?: TranslationKey) => {
    const field = root.querySelector<HTMLElement>(`[data-metric="${id}"]`)!;
    field.textContent = value;
    if (label) field.previousElementSibling!.textContent = t(label);
  };
  const selectProfile = (key: Profile) => t(`perf.${key}`);
  const clearSample = () => {
    breakdown.hidden = true;
    for (const [, key] of windowsMemoryCounters) metric(key, "—");
    metric("memory", "—", "perf.memory");
    metric("cpu", "—", "perf.cpu");
    metric("services", "—");
  };
  const disabled = () => locked() || !state;
  function draw() {
    if (!visible) return;
    const prefs = getPrefs();
    for (const input of root.querySelectorAll<HTMLInputElement>(
      "[name=performance-profile]",
    )) {
      input.checked = prefs.profile === input.value;
      input.disabled = disabled();
    }
    for (const [key] of flags) {
      const input = root.querySelector<HTMLInputElement>(
        `[data-flag="${key}"]`,
      )!;
      input.checked = prefs[key];
      input.disabled =
        disabled() ||
        (key === "batteryAware" &&
          (!state?.batteryAware || prefs.profile !== "balanced")) ||
        (key === "optimizeBackground" &&
          (!state?.memoryTargets || prefs.profile !== "custom"));
    }
    root.querySelector<HTMLButtonElement>("[data-reset]")!.disabled =
      disabled();
    root.querySelector<HTMLElement>("[data-limit]")!.textContent = [
      !state?.memoryTargets && t("perf.noMemory"),
      !state?.batteryAware && t("perf.noBattery"),
      t("perf.noSuspend"),
    ]
      .filter(Boolean)
      .join(" ");
    metric(
      "profile",
      state ? selectProfile(state.effectiveProfile) : t("common.unavailable"),
    );
    const focused = (document.activeElement as HTMLElement | null)?.dataset
      .performanceService;
    list.replaceChildren();
    const services = getServices();
    if (!services.length) {
      const empty = document.createElement("p");
      empty.textContent = t("onboarding.empty");
      list.append(empty);
    }
    for (const service of services) {
      const row = document.createElement("div");
      row.className = "perf-service";
      const icon = providerIcon(service.provider);
      const info = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = service.name;
      const status = document.createElement("small");
      status.textContent = t(
        states[state?.services[service.id] ?? "unknown"] ?? "common.unknown",
      );
      info.append(name, status);
      if (service.provider === "spotify" || service.provider === "tiktok") {
        status.textContent += " · " + t("services.onDemand");
        row.append(icon, info);
        list.append(row);
        continue;
      }
      const select = document.createElement("select");
      select.dataset.performanceService = service.id;
      select.setAttribute(
        "aria-label",
        t("perf.policyFor", { name: service.name }),
      );
      const current = service.loadOnDemand
        ? "demand"
        : (service.backgroundPolicy ?? "inherit");
      for (const [key, label] of Object.entries(policyNames)) {
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = t(label);
        opt.disabled = !state?.memoryTargets && key === "optimized";
        opt.selected = key === current;
        select.append(opt);
      }
      select.disabled = disabled() || !service.enabled;
      select.addEventListener("change", () => {
        if (locked()) {
          draw();
          return;
        }
        if (
          select.value === "demand" &&
          !service.loadOnDemand &&
          !window.confirm(t("perf.confirmDemand", { name: service.name }))
        ) {
          select.value = current;
          return;
        }
        service.loadOnDemand = select.value === "demand";
        if (!service.loadOnDemand)
          service.backgroundPolicy =
            select.value as ServiceConfig["backgroundPolicy"];
        changed();
        draw();
      });
      row.append(icon, info, select);
      list.append(row);
      if (focused === service.id && document.hasFocus())
        select.focus({ preventScroll: true });
    }
  }
  const refreshState = async () => {
    const request = ++stateRequest;
    if (!visible || document.hidden) return;
    try {
      const native = await invoke<PerformanceSnapshot>("get_performance_state");
      if (request === stateRequest && visible) state = native;
    } catch {
      if (request === stateRequest && visible) state = undefined;
    }
    if (request === stateRequest && visible) draw();
  };
  const measure = async () => {
    if (!visible || document.hidden || sampling) return;
    const ticket = generation;
    sampling = true;
    measureButton.disabled = true;
    feedback.textContent = t("perf.measuring");
    try {
      const v = await invoke<ResourceSnapshot>("sample_resources");
      if (ticket !== generation || !visible) return;
      const fmt = new Intl.NumberFormat(currentLanguage(), {
        maximumFractionDigits: 1,
      });
      const number = (n: number | null | undefined, div = 1, suffix = "") =>
        n == null ? t("common.unavailable") : fmt.format(n / div) + suffix;
      const notes: string[] = [];
      let memory = v.groupPrivateResidentBytes;
      let memoryLabel: TranslationKey = "perf.memory";
      if (memory != null) {
        notes.push(t("perf.privateResident"));
      } else if (v.mainPrivateResidentBytes != null) {
        memory = v.mainPrivateResidentBytes;
        memoryLabel = "resources.mainPrivateMemory";
      } else if (v.mainResidentBytes != null) {
        memory = v.mainResidentBytes;
        memoryLabel = "resources.mainMemory";
        notes.push(t("resources.residentMemoryScope"));
      }
      metric("memory", number(memory, 1024 ** 2, " MiB"), memoryLabel);
      breakdown.hidden = v.os !== "windows";
      if (!breakdown.hidden) {
        for (const [, key] of windowsMemoryCounters)
          metric(key, number(v[key], 1024 ** 2, " MiB"));
      }
      const mainCpu = v.groupCpuPercent == null && v.mainCpuPercent != null;
      const cpu = v.groupCpuPercent ?? v.mainCpuPercent;
      const percent = new Intl.NumberFormat(currentLanguage(), {
        style: "percent",
        maximumFractionDigits: 1,
      });
      metric(
        "cpu",
        cpu == null ? t("common.unavailable") : percent.format(cpu / 100),
        mainCpu ? "resources.mainCpu" : "perf.cpu",
      );
      if (cpu != null)
        notes.push(t(mainCpu ? "resources.scope" : "perf.cpuInterval"));
      metric("services", number(v.activeServices));
      feedback.textContent = notes.join(" ") || t("perf.partial");
    } catch {
      if (ticket === generation) {
        clearSample();
        feedback.textContent = t("about.infoError");
      }
    } finally {
      if (ticket === generation) {
        sampling = false;
        measureButton.disabled = false;
      }
    }
  };
  const update = (v: PerformancePreferences) => {
    if (!disabled()) {
      setPrefs(v);
      changed();
    }
    draw();
  };
  for (const input of root.querySelectorAll<HTMLInputElement>(
    "[name=performance-profile]",
  ))
    input.addEventListener("change", () => {
      if (input.checked)
        update({ ...getPrefs(), profile: input.value as Profile });
    });
  for (const [key] of flags) {
    const input = root.querySelector<HTMLInputElement>(`[data-flag="${key}"]`)!;
    input.addEventListener("change", () =>
      update({ ...getPrefs(), [key]: input.checked }),
    );
  }
  root
    .querySelector("[data-reset]")!
    .addEventListener("click", () => update({ ...defaultPerformance }));
  measureButton.addEventListener("click", () => void measure());
  function hide() {
    visible = false;
    ++generation;
    ++stateRequest;
    sampling = false;
    measureButton.disabled = false;
    feedback.textContent = "";
    clearSample();
    metric("profile", "—");
  }
  function show() {
    if (visible || document.hidden) return;
    visible = true;
    state = undefined;
    draw();
    void refreshState();
    void measure();
  }
  const visibility = () => {
    if (document.hidden) hide();
    else if (!panel.hidden) show();
  };
  document.addEventListener("visibilitychange", visibility);
  const unlisten = listen("performance-changed", () => {
    if (visible) void refreshState();
  });
  const disposePanel = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    hide();
    window.removeEventListener("pagehide", disposePanel);
    document.removeEventListener("visibilitychange", visibility);
    void unlisten.then((dispose) => dispose());
  };
  window.addEventListener("pagehide", disposePanel);
  return { show, hide, draw };
}
