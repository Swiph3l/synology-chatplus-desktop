import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";

const result = await build({
  entryPoints: ["src/app/sidebar.ts"],
  bundle: true,
  format: "iife",
  write: false,
  globalName: "model",
});
const context = {};
runInNewContext(result.outputFiles[0].text, context);
const {
  defaultSidebar,
  defaultEntry,
  isSidebar,
  mergeOrder,
  serviceBuckets,
  nextUnread,
  workspaceUnread,
} = context.model;
const ids = new Set(["a", "b", "c", "d"]);
const services = [...ids].map((id) => ({ id, enabled: id !== "d" }));
const unread = {
  services: {
    a: { hasUnread: true },
    c: { hasUnread: true },
    d: { hasUnread: true },
  },
};

test("backup schema bounds names, shortcuts, unknown fields, width, icons, membership and collapsed groups", () => {
  const sidebar = {
    ...defaultSidebar,
    entries: {
      a: { ...defaultEntry, pinned: true, workspace: "NAS", icon: "🏠" },
    },
  };
  assert(isSidebar(sidebar, ids));
  for (const changes of [
    { width: 179 },
    { width: 361 },
    { expanded: 1 },
    { workspace: "x".repeat(41) },
    { entries: { z: defaultEntry } },
    { entries: { a: { ...defaultEntry, icon: "a".repeat(5) } } },
    { shortcut: "Ctrl+R" },
    { collapsed: ["NAS", "NAS"] },
    { expanded: false, cookies: "private" },
    { entries: { a: { ...defaultEntry, token: "hidden" } } },
  ]) {
    assert.equal(isSidebar({ ...sidebar, ...changes }, ids), false);
  }
});
test("visible bucket order preserves hidden slots; next unread wraps past disabled services", () => {
  const sidebar = {
    ...defaultSidebar,
    entries: {
      a: { ...defaultEntry, workspace: "Work", group: "Team" },
      b: { ...defaultEntry, workspace: "Personal" },
      c: { ...defaultEntry, workspace: "Work", pinned: true },
    },
    workspace: "Work",
    unreadOnly: true,
  };
  const buckets = serviceBuckets(services, sidebar, unread);
  assert.deepEqual(
    Array.from(buckets.pinned, (s) => s.id),
    ["c"],
  );
  assert.deepEqual(
    Array.from(buckets.groups.get("Team"), (s) => s.id),
    ["a"],
  );
  assert.deepEqual(Array.from(mergeOrder(services, ["c", "a"])), [
    "c",
    "b",
    "a",
  ]);
  assert.equal(nextUnread(services, unread, "a").id, "c");
  assert.equal(nextUnread(services, unread, "c").id, "a");
  assert.equal(nextUnread(services, { services: {} }, "a"), undefined);
});

test("workspace indicators count only enabled services with observed unread activity", () => {
  const sidebar = {
    ...defaultSidebar,
    entries: {
      a: { ...defaultEntry, workspace: "NAS" },
      c: { ...defaultEntry, workspace: "NAS" },
    },
  };
  const observations = {
    services: {
      ...unread.services,
      b: { certainty: "unknown" },
      a: { hasUnread: true, totalUnreadCount: 8 },
    },
  };
  const counts = workspaceUnread(services, sidebar, observations);
  assert.equal(counts.size, 2);
  assert.equal(counts.get(""), 2);
  assert.equal(counts.get("NAS"), 2);
});
