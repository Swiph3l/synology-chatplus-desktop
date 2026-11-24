import type { ServiceConfig } from "./providers";
import type { UnreadSnapshot } from "./unread";

export interface SidebarEntry {
  workspace: string;
  group: string;
  icon: string;
  pinned: boolean;
}

export interface Sidebar {
  expanded: boolean;
  width: number;
  unreadOnly: boolean;
  workspace: string;
  collapsed: string[];
  entries: Record<string, SidebarEntry>;
  shortcut: "primary-k" | "primary-shift-k" | "off";
}

export const defaultSidebar: Sidebar = {
  expanded: false,
  width: 240,
  unreadOnly: false,
  workspace: "",
  collapsed: [],
  entries: {},
  shortcut: "primary-k",
};
export const defaultEntry: SidebarEntry = {
  workspace: "",
  group: "",
  icon: "",
  pinned: false,
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function label(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    [...value].length <= limit &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}
export function isSidebar(
  value: unknown,
  ids: ReadonlySet<string>,
): value is Sidebar {
  return (
    record(value) &&
    Object.keys(value).every((key) => Object.hasOwn(defaultSidebar, key)) &&
    typeof value.expanded === "boolean" &&
    typeof value.unreadOnly === "boolean" &&
    typeof value.width === "number" &&
    Number.isInteger(value.width) &&
    value.width >= 180 &&
    value.width <= 360 &&
    label(value.workspace, 40) &&
    ["primary-k", "primary-shift-k", "off"].some((k) => k === value.shortcut) &&
    Array.isArray(value.collapsed) &&
    value.collapsed.length <= 12 &&
    new Set(value.collapsed).size === value.collapsed.length &&
    value.collapsed.every((group) => label(group, 40) && group !== "") &&
    record(value.entries) &&
    Object.keys(value.entries).length <= 12 &&
    Object.entries(value.entries).every(
      ([id, entry]) =>
        ids.has(id) &&
        record(entry) &&
        Object.keys(entry).every((key) => Object.hasOwn(defaultEntry, key)) &&
        label(entry.workspace, 40) &&
        label(entry.group, 40) &&
        label(entry.icon, 4) &&
        typeof entry.pinned === "boolean",
    )
  );
}

export function entryFor(sidebar: Sidebar, id: string): SidebarEntry {
  return Object.hasOwn(sidebar.entries, id)
    ? sidebar.entries[id]
    : defaultEntry;
}

export function workspaces(services: ServiceConfig[], sidebar: Sidebar) {
  return [
    ...new Set(
      services
        .filter((s) => s.enabled)
        .map((s) => entryFor(sidebar, s.id).workspace)
        .filter(Boolean),
    ),
  ].sort();
}

export function serviceBuckets(
  services: ServiceConfig[],
  sidebar: Sidebar,
  unread: UnreadSnapshot,
) {
  const pinned: ServiceConfig[] = [];
  const ungrouped: ServiceConfig[] = [];
  const groups = new Map<string, ServiceConfig[]>();
  for (const service of services) {
    const entry = entryFor(sidebar, service.id);
    if (
      !service.enabled ||
      (sidebar.workspace && entry.workspace !== sidebar.workspace) ||
      (sidebar.unreadOnly && !unread.services[service.id]?.hasUnread)
    )
      continue;
    if (entry.pinned) pinned.push(service);
    else if (!entry.group) ungrouped.push(service);
    else {
      if (!groups.has(entry.group)) groups.set(entry.group, []);
      groups.get(entry.group)!.push(service);
    }
  }
  return { pinned, ungrouped, groups };
}

// Only replace slots occupied by the reordered bucket. Hidden services, pins
// and other groups retain their relative order in the native enabled list.
export function mergeOrder(services: ServiceConfig[], ordered: string[]) {
  const moved = new Set(ordered);
  let index = 0;
  return services
    .filter((s) => s.enabled)
    .map((service) => (moved.has(service.id) ? ordered[index++] : service.id));
}

export function nextUnread(
  services: ServiceConfig[],
  unread: UnreadSnapshot,
  active: string | null,
) {
  const enabled = services.filter((s) => s.enabled);
  const start = enabled.findIndex((s) => s.id === active);
  for (let offset = 1; offset <= enabled.length; offset++) {
    const service = enabled[(start + offset) % enabled.length];
    if (unread.services[service.id]?.hasUnread) return service;
  }
}

/** Number of services with observed activity in each workspace. */
export function workspaceUnread(
  services: ServiceConfig[],
  prefs: Sidebar,
  unread: UnreadSnapshot,
) {
  const counts = new Map<string, number>();
  for (const service of services) {
    if (!service.enabled || !unread.services[service.id]?.hasUnread) continue;
    const workspace = entryFor(prefs, service.id).workspace;
    counts.set("", (counts.get("") ?? 0) + 1);
    if (workspace) counts.set(workspace, (counts.get(workspace) ?? 0) + 1);
  }
  return counts;
}
