import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { parseHTML } from "linkedom";
import { runInNewContext } from "node:vm";
const result = await build({
  entryPoints: ["src/settings/changelog.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "changelog",
  loader: { ".md": "text" },
});
const { document } = parseHTML(
  '<html><body><div id="notes"></div></body></html>',
);
const context = { document };
runInNewContext(result.outputFiles[0].text, context);
test("bundled release parsing retains version/date, categories and multiline entries", () => {
  const releases = context.changelog.parseChangelog(
    "# Changelog\n## 0.5.0-beta.4 — 2026-10-04\n### Added\n- New feature\n  continued.\n### Changed\n- Improved navigation.\n### Fixed\n- Read acknowledgement.",
  );
  assert.equal(releases[0].version, "0.5.0-beta.4");
  assert.equal(releases[0].detail, "2026-10-04");
  assert.equal(releases[0].sections[0].items[0], "New feature continued.");
  assert.equal(releases[0].sections[2].heading, "Fixed");
});
test("release notes render as safe text and use the repository source without network", () => {
  const container = document.getElementById("notes");
  context.changelog.renderChangelog(
    container,
    '## 0.5.0\n### Added\n- <img src=x onerror="alert(1)">',
  );
  assert.equal(container.querySelector("img"), null);
  assert.match(container.textContent, /<img/);
  context.changelog.renderChangelog(container);
  assert.match(container.textContent, /0\.5\.0-beta\.3/);
  assert.ok(container.querySelectorAll("article").length > 1);
});

test("the shipped history keeps custom section titles, formatting, prose and references", () => {
  const container = document.getElementById("notes");
  context.changelog.renderChangelog(container);
  const release = (version) =>
    [...container.querySelectorAll("article")].find(
      (article) =>
        article.querySelector("h2").textContent === "Chat+ " + version,
    );
  const latest = release("1.3.0");
  assert.equal(latest.querySelector("h3").textContent, "Links and attachments");
  assert.equal(latest.querySelector("strong").textContent, "Copy link");
  assert.equal(latest.querySelector("code").textContent, "open.spotify.com/…");
  assert.doesNotMatch(latest.textContent, /\*\*|`/);
  assert.equal(release("1.2.1").querySelector("h3").textContent, "Bug Fixes");
  assert.match(release("1.0.4").textContent, /Chat\+ has a new icon/);
  const alpha = release("1.1.0-alpha.3");
  assert.match(alpha.textContent, /Spotify remains experimental/);
  assert.equal(
    alpha.querySelector('span[title*="PROVIDER_COMPATIBILITY"]').textContent,
    "provider compatibility matrix",
  );
  assert.equal(container.querySelector("a, img, script"), null);
});

test("prose before and after a list remains in release order across CRLF versions", () => {
  const container = document.getElementById("notes");
  context.changelog.renderChangelog(
    container,
    "## 2.0.0-beta.1 — today\r\nIntro.\r\n\r\n### Improved\r\n- One\r\n  continued.\r\n\r\nAfter.\r\n\r\n## 1.0.0\r\nOlder.",
  );
  assert.equal(container.querySelectorAll("article").length, 2);
  assert.deepEqual(
    [...container.querySelectorAll("article :is(h2, small, h3, li, p)")].map(
      (node) => node.textContent,
    ),
    [
      "Chat+ 2.0.0-beta.1",
      "today",
      "Intro.",
      "Improvements",
      "One continued.",
      "After.",
      "Chat+ 1.0.0",
      "Older.",
    ],
  );
});
