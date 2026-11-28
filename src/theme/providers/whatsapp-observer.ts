const roots = "head > title, #pane-side, #main";
const readiness =
  '[role="grid"], [role="list"], [role="row"], [role="listitem"], [data-id][data-testid^="conv-msg-"]';
const visibility = ["hidden", "aria-hidden", "aria-busy", "class", "style"];

function containsMatch(node: Node, selector: string): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return (
    element.matches(selector) ||
    (element.childElementCount > 0 && element.querySelector(selector) !== null)
  );
}

export function observeWhatsAppAttention(
  document: Document,
  changed: () => void,
  diagnostics: boolean,
) {
  const view = document.defaultView;
  const Observer = view?.MutationObserver;
  let bound = new Set<Element>();
  const scoped =
    Observer &&
    new Observer((records) => {
      if (
        records.some((record) => {
          if (
            diagnostics ||
            record.type === "characterData" ||
            record.target.nodeName.toLowerCase() === "title"
          )
            return true;
          if (record.type === "attributes")
            return (
              !visibility.includes(record.attributeName ?? "") ||
              containsMatch(record.target, readiness)
            );
          return [...record.addedNodes, ...record.removedNodes].some((node) =>
            containsMatch(node, readiness),
          );
        })
      )
        changed();
    });
  function bind() {
    scoped?.disconnect();
    bound = new Set(document.querySelectorAll(roots));
    for (const root of bound) {
      if (root.localName === "title") {
        scoped?.observe(root, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        continue;
      }
      scoped?.observe(root, {
        childList: true,
        subtree: true,
        attributeFilter: [
          "role",
          "data-testid",
          "data-id",
          ...visibility,
          ...(diagnostics
            ? ["aria-selected", "aria-current", "data-icon"]
            : []),
        ],
      });
      for (
        let ancestor = root.parentElement;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        if (!bound.has(ancestor))
          scoped?.observe(ancestor, {
            attributeFilter: [...visibility, "lang"],
          });
      }
    }
  }
  // Only mounting, replacement or a changed pane ID requires rebinding. A
  // title text replacement, a draft edit or a list preview cannot remount a pane.
  const discovery =
    Observer &&
    new Observer((records) => {
      if (
        !records.some((record) => {
          if (record.type === "attributes") {
            const element = record.target as Element;
            return bound.has(element) || element.matches(roots);
          }
          return (
            [...record.addedNodes].some((node) => containsMatch(node, roots)) ||
            [...record.removedNodes].some(
              (node) =>
                node.nodeType === 1 &&
                [...bound].some((root) => node.contains(root)),
            )
          );
        })
      )
        return;
      bind();
      changed();
    });
  if (Observer) {
    discovery?.observe(document, {
      childList: true,
      subtree: true,
      attributeFilter: ["id"],
    });
    bind();
  }
  document.addEventListener("DOMContentLoaded", changed, { once: true });
  for (const event of ["online", "offline", "pageshow", "resize"])
    view?.addEventListener(event, changed);
  return () => {
    discovery?.disconnect();
    scoped?.disconnect();
    bound.clear();
    document.removeEventListener("DOMContentLoaded", changed);
    for (const event of ["online", "offline", "pageshow", "resize"])
      view?.removeEventListener(event, changed);
  };
}
