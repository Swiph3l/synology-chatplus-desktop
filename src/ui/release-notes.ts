import { t } from "../i18n";

// The updater receives the body of the same CHANGELOG.md entry, without
// the version line. Keep its format deliberately smaller than general Markdown.
interface NoteSection {
  heading: string;
  kind: "ul" | "ol" | "p";
  items: string[];
}

export function parseReleaseNotes(source: string): NoteSection[] {
  // Older manifests also carry plain text with intentional line breaks.
  if (!source.trim()) return [];
  if (!/^[ \t]*(?:#{1,6}|[-+*]|\d{1,9}[.)])[ \t]+/m.test(source))
    return [{ heading: "", kind: "p", items: [source] }];
  const sections: NoteSection[] = [];
  let current: NoteSection | undefined;
  let separated = false;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      separated = true;
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      current = { heading: heading[1], kind: "p", items: [] };
      sections.push(current);
      continue;
    }
    const bullet = /^(?:[-+*]|(\d{1,9})[.)])\s+(.+)$/.exec(line);
    if (!bullet && !separated && current?.items.length) {
      current.items[current.items.length - 1] += " " + line;
      continue;
    }
    const kind = !bullet ? "p" : bullet[1] ? "ol" : "ul";
    if (!current || (current.kind !== kind && current.items.length)) {
      current = { heading: "", kind, items: [] };
      sections.push(current);
    }
    current.kind = kind;
    current.items.push(bullet?.[2] ?? line);
    separated = false;
  }
  return sections;
}

function sectionTitle(heading: string) {
  switch (heading) {
    case "Added":
      return t("changelog.features");
    case "Changed":
    case "Improved":
      return t("changelog.improvements");
    case "Fixed":
    case "Fixes":
      return t("changelog.fixes");
    default:
      return heading;
  }
}

// Metadata is untrusted. Construct only local text and formatting nodes.
// References show the label and a tooltip, never an href or a remote image.
function appendInline(parent: HTMLElement, text: string) {
  const tokens =
    /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\[\]\n]+)\]\(((?:https?:\/\/|docs\/)[^\s()]+)\)/g;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    const [token, code, strong, emphasis, reference, destination] = match;
    parent.append(text.slice(offset, match.index));
    const node = document.createElement(
      code ? "code" : strong ? "strong" : emphasis ? "em" : "span",
    );
    node.textContent = code ?? strong ?? emphasis ?? reference;
    if (destination) node.title = destination;
    parent.append(node);
    offset = match.index + token.length;
  }
  parent.append(text.slice(offset));
}

export function renderReleaseNotes(
  container: HTMLElement,
  sections: NoteSection[],
  level: "h3" | "h4",
) {
  const fragment = document.createDocumentFragment();
  for (const { heading, kind, items } of sections) {
    if (heading) {
      const title = document.createElement(level);
      appendInline(title, sectionTitle(heading));
      fragment.append(title);
    }
    if (!items.length) continue;
    const list = kind === "p" ? null : document.createElement(kind);
    for (const item of items) {
      const entry = document.createElement(list ? "li" : "p");
      appendInline(entry, item);
      (list ?? fragment).append(entry);
    }
    if (list) fragment.append(list);
  }
  container.replaceChildren(fragment);
}
