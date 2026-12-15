import { t, type TranslationKey } from "../i18n";

const sections = [
  [
    "general",
    "common.general",
    '<path d="M4 6h16M4 12h16M4 18h16"/><path d="M9 3v6m6 0v6m-7 0v6"/>',
  ],
  [
    "appearance",
    "settings.appearance",
    '<circle cx="12" cy="12" r="8"/><path d="M12 4v16"/>',
  ],
  [
    "services",
    "common.services",
    '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M6 7.5h2m-2 10h2"/>',
  ],
  [
    "notifications",
    "common.notifications",
    '<path d="M5 11a7 7 0 0 1 14 0c0 3 1 4.5 2 6H3c1-1.5 2-3 2-6Z"/><path d="M9 20a3 3 0 0 0 6 0"/>',
  ],
  [
    "unread",
    "notifications.unread",
    '<path d="M19 11v7H8l-5 3V5h10"/><circle cx="18" cy="6" r="3"/>',
  ],
  [
    "performance",
    "perf.title",
    '<path d="M3 17a9 9 0 1 1 18 0"/><path d="m12 15 5-6M5 17h14"/>',
  ],
  [
    "privacy",
    "prefs.privacy",
    '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  ],
  [
    "diagnostics",
    "prefs.diagnostics",
    '<rect x="2" y="4" width="20" height="15" rx="2"/><path d="M4 12h4l2-5 3 9 2-4h5"/>',
  ],
  [
    "updates",
    "common.updates",
    '<path d="M5 8a8 8 0 0 1 14-1l1 2M4 15a8 8 0 0 0 14 2"/><path d="M20 4v5h-5M4 20v-5h5"/>',
  ],
  [
    "changelog",
    "common.changelog",
    '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8m-8 4h8m-8 4h5"/>',
  ],
  [
    "about",
    "common.about",
    '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  ],
] as const satisfies readonly (readonly [string, TranslationKey, string])[];

// Only index explicit destinations. Other buttons may contain notice text or
// destructive actions, and a service card's full text includes its server URL.
const searchActions = [
  "#add-service",
  ".service-edit-button",
  "#notification-center-title",
  "#test-notification",
  "#configuration-backup [data-export]",
  "#configuration-backup [data-file]",
  "#settings-support [data-report]",
].join(",");

function searchableAction(target: HTMLElement) {
  return (
    !target.matches(":disabled") &&
    !target.closest(
      'dialog, [hidden]:not([data-panel]), [inert], [aria-disabled="true"]',
    )
  );
}

export function navigationMarkup() {
  const search = t("prefs.search");
  return `<aside class="prefs-navigation"><header class="page-header"><img class="brand" src="/chatplus.png" alt="" width="26" height="26"><h1>${t("common.settings")}</h1></header>
    <input type="search" class="prefs-search" id="prefs-search" aria-label="${search}" placeholder="${search}" autocomplete="off">
    <select class="prefs-picker" aria-label="${t("settings.categories")}">${sections.map(([key, label]) => `<option value="${key}">${t(label)}</option>`).join("")}</select>
    <div id="prefs-results" hidden></div>
    <nav class="settings-tabs" role="tablist" aria-orientation="vertical" aria-label="${t("settings.categories")}">${sections.map(([key, label, icon], i) => `<button type="button" id="tab-${key}" role="tab" data-tab="${key}" aria-controls="panel-${key}" aria-selected="${i === 0}" aria-pressed="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span>${t(label)}</span></button>`).join("")}</nav></aside>`;
}

export function bindSettingsSearch(app: HTMLElement) {
  const input = app.querySelector<HTMLInputElement>("#prefs-search")!;
  const results = app.querySelector<HTMLElement>("#prefs-results")!;
  const picker = app.querySelector<HTMLSelectElement>(".prefs-picker")!;
  const open = (key: string) =>
    app.querySelector<HTMLButtonElement>(`[data-tab="${key}"]`)?.click();
  picker.addEventListener("change", () => open(picker.value));
  const clear = () => {
    input.value = "";
    results.hidden = true;
    results.replaceChildren();
  };
  input.addEventListener("input", () => {
    const needle = input.value.trim().toLocaleLowerCase();
    results.replaceChildren();
    results.hidden = !needle;
    if (!needle) return;
    const add = (name: string, key: string, focus: () => void) => {
      if (!name.toLocaleLowerCase().includes(needle)) return;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      button.addEventListener("click", () => {
        clear();
        open(key);
        focus();
      });
      results.append(button);
    };
    for (const [key, label] of sections) {
      const panel = app.querySelector<HTMLElement>(`[data-panel="${key}"]`)!;
      const focusPanel = () => {
        panel.tabIndex = -1;
        panel.focus();
      };
      add(t(label), key, focusPanel);
      for (const action of panel.querySelectorAll<HTMLElement>(searchActions)) {
        if (!searchableAction(action)) continue;
        const name =
          action.id === "add-service"
            ? t("services.add")
            : (action.getAttribute("aria-label") ??
              (action.closest("label") ?? action).textContent?.trim());
        if (!name) continue;
        add(name, key, () => {
          // Settings can change while a result is highlighted.
          if (!panel.contains(action) || !searchableAction(action)) {
            focusPanel();
            return;
          }
          action.focus();
          action.scrollIntoView({ block: "nearest" });
        });
      }
      for (const row of panel.querySelectorAll<HTMLLabelElement>("label")) {
        const targetId = row.getAttribute("for");
        const ctl = targetId
          ? document.getElementById(targetId)
          : row.querySelector<HTMLElement>("input,select");
        if (
          !ctl?.id ||
          ctl.closest("[hidden]:not([data-panel])") ||
          ctl.closest("dialog")
        )
          continue;
        add(row.textContent?.trim() ?? "", key, () => {
          for (
            let details = ctl.closest("details");
            details;
            details = details.parentElement?.closest("details") ?? null
          ) {
            details.open = true;
          }
          const target = ctl.matches(":disabled") ? row : ctl;
          if (target === row) row.tabIndex = -1;
          target.focus();
          target.scrollIntoView({ block: "nearest" });
        });
      }
    }
    if (!results.childElementCount)
      results.textContent = t("sidebar.noResults");
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      clear();
    }
    if (event.key === "ArrowDown" || event.key === "Enter") {
      event.preventDefault();
      const button = results.querySelector("button");
      if (event.key === "Enter") button?.click();
      else button?.focus();
    }
  });
  results.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      clear();
      input.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const buttons = [...results.querySelectorAll("button")];
      const index = buttons.findIndex(
        (button) => button === document.activeElement,
      );
      if (event.key === "ArrowDown") buttons[index + 1]?.focus();
      else (buttons[index - 1] ?? input).focus();
    }
  });
  return {
    select(key: string) {
      picker.value = key;
      clear();
    },
  };
}
