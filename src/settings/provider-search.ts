import { t } from "../i18n";
import { providerCategory, type ProviderId } from "../app/providers";

// Match only public catalog names. Each result keeps its original radio/button
// and handler so keyboard selection and the isolated service draft stay intact.
export function providerSearch(choices: HTMLElement) {
  const box = document.createElement("div");
  box.className = "provider-search";
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = t("services.findProvider");
  input.setAttribute("aria-label", input.placeholder);
  const empty = document.createElement("small");
  empty.textContent = t("sidebar.noResults");
  empty.setAttribute("role", "status");
  empty.hidden = true;
  box.append(input, empty);
  const groups = new Map<HTMLElement, HTMLElement[]>();
  const rows = () => [
    ...choices.querySelectorAll<HTMLElement>("[data-search]"),
  ];
  const group = () => {
    const items = rows();
    for (const category of ["communication", "media", "custom"] as const) {
      const members = items.filter(
        (row) =>
          providerCategory(row.dataset.provider as ProviderId) === category,
      );
      if (!members.length) continue;
      const heading = document.createElement("h3");
      heading.className = "provider-category";
      heading.textContent = t(`catalog.${category}`);
      groups.set(heading, members);
      choices.append(heading, ...members);
      for (const row of members)
        row.dataset.search += " " + heading.textContent;
    }
  };
  input.addEventListener("input", () => {
    const query = input.value.trim().toLocaleLowerCase();
    let count = 0;
    for (const row of rows()) {
      row.hidden = !(row.dataset.search ?? "")
        .toLocaleLowerCase()
        .includes(query);
      if (!row.hidden) count++;
    }
    empty.hidden = count > 0;
    for (const [heading, members] of groups)
      heading.hidden = members.every((row) => row.hidden);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const row = rows().find((item) => !item.hidden);
    const control = row?.matches("button")
      ? (row as HTMLButtonElement)
      : row?.querySelector("input");
    control?.focus();
    if (event.key === "Enter") control?.click();
  });
  return { box, input, group };
}
