import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { contrast } from "./helpers/contrast.mjs";

const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
  .filter(Boolean)
  .map((root) => join(root, "Microsoft/Edge/Application/msedge.exe"))
  .find(existsSync);

test(
  "Edge resolves select focus, validation and adjacent calendar dates after late component styles",
  {
    skip: edge ? false : "Requires a local Microsoft Edge installation",
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "chatplus-theme-"));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
    const file = join(dir, "contrast.html");
    const dark = await readFile("src/theme/dark.css", "utf8");
    // Synthetic component defaults load last. The date's opacity applies to
    // its entire subtree, independently of the resolved foreground token.
    await writeFile(
      file,
      `<!doctype html><html data-chatplus-theme="dark">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
    <style>${dark}</style>
    <style>
      .v-select2-wrapper { border: 1px solid #fff; }
      .v-dt-dropdown {
        --v-date-picker-dropdown-opacity__date-cell--other-month: .4;
        --v-date-picker-dropdown-border__date-cell--selected: 1px solid transparent;
        background: var(--v-menu-bkg-color);
      }
      .other-month { opacity: var(--v-date-picker-dropdown-opacity__date-cell--other-month); }
      .selected {
        color: var(--eos-fg-theme);
        background: var(--eos-bg-fill-theme-light);
        border: var(--v-date-picker-dropdown-border__date-cell--selected);
      }
    </style>
    <body class="eos-scope">
      <div id="field"><div class="v-select2-wrapper"><input></div></div>
      <div class="v-menu v-dt-dropdown">
        <span class="v-dt-date other-month">30</span>
        <span class="v-dt-date other-month selected">31</span>
      </div>
      <script>
        const select = document.querySelector(".v-select2-wrapper");
        function style(node) {
          const css = getComputedStyle(node);
          return { bg: css.backgroundColor, fg: css.color, opacity: css.opacity,
            border: css.borderTopColor, outline: css.outlineStyle };
        }
        const idle = style(select);
        select.firstElementChild.focus();
        const focus = style(select);
        select.parentElement.className = "has-error";
        const invalid = style(select);
        const dates = [...document.querySelectorAll(".v-dt-date")].map(style);
        const menu = style(document.querySelector(".v-menu"));
        document.body.textContent = JSON.stringify({idle, focus, invalid, dates, menu});
      </script>
    </body></html>`,
    );
    const html = execFileSync(
      edge,
      [
        "--headless",
        "--no-first-run",
        "--disable-background-networking",
        "--user-data-dir=" + join(dir, "profile"),
        "--dump-dom",
        pathToFileURL(file).href,
      ],
      { encoding: "utf8", windowsHide: true, timeout: 30000 },
    );
    const output = html.match(/<body class="eos-scope">([^<]+)<\/body>/);
    assert.ok(output, "Edge did not return the computed styles");
    const { idle, focus, invalid, dates, menu } = JSON.parse(output[1]);
    assert.equal(new Set([idle.border, focus.border, invalid.border]).size, 3);
    for (const state of [idle, focus, invalid])
      assert.ok(contrast(state.border, state.bg) >= 3, state.border);
    assert.notEqual(invalid.outline, "none");
    const [other, selected] = dates;
    assert.equal(other.opacity, "1");
    assert.equal(selected.opacity, "1");
    assert.notEqual(other.fg, menu.fg);
    assert.ok(contrast(other.fg, menu.bg) >= 4.5);
    assert.ok(contrast(selected.fg, selected.bg) >= 4.5);
    assert.ok(contrast(selected.border, selected.bg) >= 3);
  },
);
