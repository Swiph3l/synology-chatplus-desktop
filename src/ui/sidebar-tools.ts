import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import { providerIcon, railIcon } from "./rail-icons";
import {
  providers,
  type ProviderId,
  type ServiceConfig,
} from "../app/providers";
import {
  defaultSidebar,
  entryFor,
  nextUnread,
  workspaces,
  type Sidebar,
} from "../app/sidebar";
import type { Settings } from "../app/settings";
import type { UnreadSnapshot } from "../app/unread";

type Snapshot = {
  settings: Settings;
  unread: UnreadSnapshot;
  recent: string[];
};
type Save = (sidebar: Sidebar, expected?: Sidebar) => Promise<boolean>;

export function textButton(label: string, action: () => void) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", action);
  return element;
}

function option(
  select: HTMLSelectElement,
  value: string,
  text: string,
  selected: boolean,
) {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = text;
  item.selected = selected;
  select.append(item);
}
function field(title: string, control: HTMLElement) {
  const label = document.createElement("label");
  label.append(document.createTextNode(title), control);
  return label;
}
function panel(title: string, close: () => void) {
  const element = document.createElement("section");
  element.className = "sidebar-panel";
  element.setAttribute("aria-label", title);
  const heading = document.createElement("h2");
  heading.textContent = title;
  const dismiss = textButton("×", close);
  dismiss.className = "sidebar-dismiss";
  dismiss.setAttribute("aria-label", t("common.close"));
  dismiss.title = t("common.close");
  element.append(heading, dismiss);
  element.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });
  return element;
}

export function organizer(
  snapshot: () => Snapshot,
  save: Save,
  close: () => void,
  previewWidth: (pixels: number) => void,
) {
  const { settings } = snapshot();
  const sidebar = settings.sidebar ?? defaultSidebar;
  const element = panel(t("sidebar.organize"), close);
  const form = document.createElement("form");
  const service = document.createElement("select");
  const enabled = settings.services.filter((s) => s.enabled);
  for (const s of enabled)
    option(service, s.id, s.name, s.id === settings.activeService);
  const textInput = (max: number) => {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "service-control";
    input.maxLength = max * 2;
    return input;
  };
  const workspace = textInput(40),
    group = textInput(40),
    icon = textInput(4);
  const entries = { ...sidebar.entries };
  let editing = service.value;
  const capture = () => {
    if (!editing) return;
    const entry = {
      workspace: workspace.value.trim(),
      group: group.value.trim(),
      icon: icon.value.trim(),
      pinned: pin.checked,
    };
    if (entry.workspace || entry.group || entry.icon || entry.pinned)
      entries[editing] = entry;
    else delete entries[editing];
  };
  const pin = document.createElement("input");
  pin.type = "checkbox";
  const pick = () => {
    editing = service.value;
    const entry = entryFor({ ...sidebar, entries }, editing);
    workspace.value = entry.workspace;
    group.value = entry.group;
    icon.value = entry.icon;
    pin.checked = entry.pinned;
  };
  service.addEventListener("change", () => {
    capture();
    pick();
  });
  pick();
  const width = document.createElement("input");
  width.type = "range";
  width.min = "180";
  width.max = "360";
  width.step = "1";
  width.value = String(sidebar.width);
  width.addEventListener("input", () => previewWidth(Number(width.value)));
  const shortcut = document.createElement("select");
  const mac = /Mac/.test(window.navigator?.platform ?? "");
  const primary = mac ? "⌘" : "Ctrl+";
  for (const [key, name] of [
    ["primary-k", primary + "K"],
    ["primary-shift-k", primary + "Shift+K"],
    ["off", t("services.disabled")],
  ])
    option(shortcut, key, name, sidebar.shortcut === key);
  // Discord implements the same default chord. A free alternative and Off
  // reserve provider shortcuts without granting remote pages a native bridge.
  const conflict = document.createElement("small");
  conflict.textContent = t("sidebar.shortcutConflict");
  const warn = () => {
    conflict.hidden =
      shortcut.value !== "primary-k" ||
      !enabled.some((s) => s.provider === "discord");
  };
  shortcut.addEventListener("change", warn);
  warn();
  const pinLabel = document.createElement("label");
  pinLabel.className = "toggle";
  pinLabel.append(pin, document.createTextNode(t("sidebar.pinned")));
  if (enabled.length)
    form.append(
      field(t("common.services"), service),
      field(t("sidebar.workspace"), workspace),
      field(t("sidebar.group"), group),
      field(t("sidebar.icon"), icon),
      pinLabel,
    );
  form.append(
    field(t("sidebar.width"), width),
    field(t("sidebar.shortcut"), shortcut),
    conflict,
  );
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = t("common.save");
  form.append(submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    capture();
    const next = {
      ...sidebar,
      width: Number(width.value),
      shortcut: shortcut.value as Sidebar["shortcut"],
      entries,
    };
    if (await save(next, sidebar)) close();
    submit.disabled = false;
  });
  element.append(form);
  return {
    element,
    focus: () => (enabled.length ? service : width).focus(),
    refresh: () => {},
  };
}

export function quickSwitch(
  snapshot: () => Snapshot,
  save: Save,
  close: () => void,
  report: (message: string) => void,
  activate: (service: ServiceConfig) => Promise<void>,
) {
  const element = panel(t("sidebar.quick"), close);
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = t("sidebar.quickSearch");
  search.setAttribute("aria-label", t("sidebar.search"));
  search.className = "service-control";
  const list = document.createElement("div");
  list.className = "switch-results";
  const empty = document.createElement("p");
  empty.textContent = t("sidebar.noResults");
  const help = document.createElement("small");
  help.className = "switch-keys";
  help.textContent = t("sidebar.quickKeys");
  search.setAttribute("aria-describedby", "switch-keys");
  help.id = "switch-keys";
  element.append(search, list, empty, help);
  type Choice = {
    id: string;
    label: string;
    tags?: string;
    group?: string;
    provider?: ProviderId;
    glyph?: string;
    unread?: boolean;
    run: () => Promise<unknown>;
  };
  let rendered = "";
  let actions = new Map<string, Choice>();
  // A selection acknowledgement can reorder Recent between pointerdown and
  // click. Keep the current choices and their captured profiles until release.
  let pressed: PointerEvent | undefined;
  const release = (event: Event) => {
    const held = pressed;
    if (!held || ("pointerId" in event && event.pointerId !== held.pointerId))
      return;
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.removeEventListener("blur", release);
    const finish = () => {
      if (pressed !== held) return;
      pressed = undefined;
      if (element.isConnected) refresh();
    };
    if (event.type === "pointerup") window.setTimeout(finish, 0);
    else finish();
  };
  list.addEventListener("pointerdown", (event) => {
    if (event.button > 0 || event.isPrimary === false) return;
    pressed = event;
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", release);
  });
  const refresh = () => {
    if (pressed) return;
    const { settings, unread, recent } = snapshot();
    const sidebar = settings.sidebar ?? defaultSidebar;
    const enabled = settings.services.filter((s) => s.enabled);
    const ordered = [...enabled].sort((a, b) => {
      const recency = (id: string) =>
        recent.includes(id) ? recent.indexOf(id) : recent.length;
      return recency(a.id) - recency(b.id);
    });
    const choices: Choice[] = ordered.map((s) => ({
      id: "service:" + s.id,
      label: s.name,
      provider: s.provider,
      glyph: entryFor(sidebar, s.id).icon,
      unread: unread.services[s.id]?.hasUnread,
      group: recent.includes(s.id)
        ? t("sidebar.recent")
        : entryFor(sidebar, s.id).workspace || t("common.services"),
      tags: [
        unread.services[s.id]?.hasUnread ? t("rail.unread") : "",
        recent.includes(s.id) ? t("sidebar.recent") : "",
        entryFor(sidebar, s.id).workspace,
      ]
        .filter(Boolean)
        .join(" · "),
      run: () => activate(s),
    }));
    for (const ws of workspaces(enabled, sidebar))
      choices.push({
        id: "ws:" + ws,
        label: ws,
        group: t("sidebar.workspace"),
        tags: t("sidebar.workspace"),
        run: async () => {
          if (
            !(await save(
              { ...sidebar, expanded: true, workspace: ws },
              sidebar,
            ))
          )
            throw Error();
        },
      });
    const next = nextUnread(enabled, unread, settings.activeService);
    if (next)
      choices.push({
        id: "next",
        label: t("sidebar.nextUnread"),
        run: () => activate(next),
      });
    choices.push({
      id: "settings",
      label: t("common.settings"),
      run: () => invoke("open_settings", { section: "general" }),
    });
    if (
      enabled.some(
        (s) => s.id === settings.activeService && s.provider !== "spotify",
      )
    )
      choices.push({
        id: "reload",
        label: t("rail.reloadService"),
        run: () => invoke("reload_active_service"),
      });
    choices.push(
      {
        id: "dnd",
        label: t("center.dnd"),
        tags: t(
          settings.notificationPolicy?.doNotDisturb
            ? "common.enabled"
            : "services.disabled",
        ),
        run: () => invoke("toggle_do_not_disturb"),
      },
      {
        id: "center",
        label: t("center.title"),
        run: () => invoke("open_settings", { section: "notification-center" }),
      },
    );
    const token = search.value.trim().toLocaleLowerCase();
    const active = (document.activeElement as HTMLElement | null)?.dataset
      .choice;
    const filtered = choices.filter((choice) =>
      [
        choice.label,
        choice.tags,
        choice.provider && providers[choice.provider].name,
        choice.group,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase()
        .includes(token),
    );
    actions = new Map(filtered.map((choice) => [choice.id, choice]));
    // Repeated native snapshots often produce identical visible results.
    const signature = JSON.stringify(filtered);
    if (rendered === signature) return;
    rendered = signature;
    list.replaceChildren();
    let restored: HTMLButtonElement | undefined;
    const groups = new Map<string, HTMLElement>();
    for (const choice of filtered) {
      const title = choice.group ?? t("sidebar.commands");
      const key = (choice.provider ? "service:" : "action:") + title;
      let group = groups.get(key);
      if (!group) {
        group = document.createElement("section");
        const heading = document.createElement("h3");
        heading.textContent = title;
        group.append(heading);
        list.append(group);
        groups.set(key, group);
      }
      const button = textButton("", () => {
        const action = actions.get(choice.id);
        if (!action) return;
        close();
        void action.run().catch(() => report(t("sidebar.actionError")));
      });
      button.dataset.choice = choice.id;
      if (choice.glyph) {
        const glyph = document.createElement("span");
        glyph.setAttribute("aria-hidden", "true");
        glyph.className = "switch-glyph";
        glyph.textContent = choice.glyph;
        button.append(glyph);
      } else if (choice.provider) button.append(providerIcon(choice.provider));
      else if (choice.id.startsWith("ws:")) button.append(railIcon("organize"));
      const label = document.createElement("span");
      label.textContent = choice.label;
      button.append(label);
      if (choice.unread) {
        const dot = document.createElement("span");
        dot.className = "switch-unread";
        dot.setAttribute("aria-label", t("rail.unread"));
        button.append(dot);
      } else if (choice.id === "dnd") {
        const detail = document.createElement("small");
        detail.textContent = choice.tags ?? "";
        button.append(detail);
      }
      button.title = [choice.label, choice.tags].filter(Boolean).join(" · ");
      group.append(button);
      if (active === choice.id) restored = button;
    }
    empty.hidden = filtered.length > 0;
    if (active && document.hasFocus()) (restored ?? search).focus();
  };
  search.addEventListener("input", refresh);
  element.addEventListener("keydown", (event) => {
    const choices = [...list.querySelectorAll("button")];
    if (!choices.length || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const index = choices.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Enter" && event.target === search) {
      event.preventDefault();
      choices[0].click();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown"
          ? (index + 1) % choices.length
          : index <= 0
            ? choices.length - 1
            : index - 1;
      choices[next].focus();
    }
  });
  refresh();
  return { element, focus: () => search.focus(), refresh };
}
