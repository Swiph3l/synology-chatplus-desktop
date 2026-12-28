import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { contrast } from "./helpers/contrast.mjs";

const shell = await readFile("src/ui/shell.css", "utf8");
const settings = await readFile("src/settings/settings.css", "utf8");

test("shell inputs use legible placeholders and field borders in Light, Dark and System", () => {
  assert.match(
    shell,
    /:is\(input, textarea\)::placeholder\s*\{[^}]*color:\s*var\(--muted\);[^}]*opacity:\s*1;/,
  );
  assert.match(shell, /\.service-control\s*\{[^}]*var\(--field-border\)/);
  for (const selector of [
    ".prefs-navigation .prefs-search",
    ".provider-search input",
    ".report-dialog textarea",
  ]) {
    const rule = settings.split(selector + " {")[1]?.split("}")[0];
    assert.match(rule, /border:[^;]*var\(--field-border\)/, selector);
  }
  for (const selector of [
    ":root",
    ':root[data-theme="dark"]',
    ':root:not([data-theme="light"])',
  ]) {
    const rule = shell.split(selector + " {")[1].split("}")[0];
    const palette = Object.fromEntries(
      [...rule.matchAll(/--([\w-]+):\s*(#[\da-f]+);/gi)].map(
        ([, name, color]) => [name, color],
      ),
    );
    for (const surface of ["canvas", "surface", "surface-subtle", "sidebar"]) {
      assert.ok(
        contrast(palette.muted, palette[surface]) >= 4.5,
        selector + " placeholder on " + surface,
      );
      assert.ok(
        contrast(palette["field-border"], palette[surface]) >= 3,
        selector + " border on " + surface,
      );
      assert.ok(
        contrast(palette.focus, palette[surface]) >= 3,
        selector + " focus on " + surface,
      );
    }
  }
});
