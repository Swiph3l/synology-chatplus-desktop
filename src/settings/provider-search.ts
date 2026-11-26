import { t } from "../i18n";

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
  input.addEventListener("input", () => {
    const query = input.value.trim().toLocaleLowerCase();
    let count = 0;
    for (const item of choices.children) {
      const row = item as HTMLElement;
      row.hidden = !(row.dataset.search ?? "")
        .toLocaleLowerCase()
        .includes(query);
      if (!row.hidden) count++;
    }
    empty.hidden = count > 0;
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const row = [...choices.children].find(
      (item) => !(item as HTMLElement).hidden,
    );
    const control = row?.matches("button")
      ? (row as HTMLButtonElement)
      : row?.querySelector("input");
    control?.focus();
    if (event.key === "Enter") control?.click();
  });
  return { box, input };
}
