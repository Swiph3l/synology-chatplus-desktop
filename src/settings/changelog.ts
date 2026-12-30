import changelog from "../../CHANGELOG.md?raw";
import { t } from "../i18n";
import { parseReleaseNotes, renderReleaseNotes } from "../ui/release-notes";

export interface ReleaseNotes {
  version: string;
  detail: string;
  sections: ReturnType<typeof parseReleaseNotes>;
}
export function parseChangelog(markdown: string): ReleaseNotes[] {
  const versions = [
    ...markdown.matchAll(/^##[ \t]+(\d+\.\d+\.\d+(?:-[\w.-]+)?)(.*)$/gm),
  ];
  return versions.map(([header, version, detail], index) => ({
    version,
    detail: detail.trim().replace(/^[—-]\s*/, ""),
    sections: parseReleaseNotes(
      markdown
        .slice(
          versions[index].index + header.length,
          versions[index + 1]?.index,
        )
        .trim(),
    ),
  }));
}
export function renderChangelog(container: HTMLElement, source = changelog) {
  container.replaceChildren();
  const intro = document.createElement("p");
  intro.className = "subtitle";
  intro.textContent = t("changelog.intro");
  container.append(intro);
  for (const release of parseChangelog(source)) {
    const article = document.createElement("article");
    article.className = "changelog-release";
    const header = document.createElement("header");
    const title = document.createElement("h2");
    title.textContent = `Chat+ ${release.version}`;
    header.append(title);
    if (release.detail) {
      const detail = document.createElement("small");
      detail.textContent =
        release.detail === "prepared, not published"
          ? t("changelog.prepared")
          : release.detail;
      header.append(detail);
    }
    const notes = document.createElement("div");
    notes.className = "release-notes";
    renderReleaseNotes(notes, release.sections, "h3");
    article.append(header, notes);
    container.append(article);
  }
}
