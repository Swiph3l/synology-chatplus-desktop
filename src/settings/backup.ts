import { invoke } from "@tauri-apps/api/core";
import { localizeError, t } from "../i18n";

interface Preview {
  expected: unknown;
  accounts: { name: string; url: string; reuse: boolean }[];
  removed: string[];
}

export function mountBackup(
  host: HTMLElement,
  available: () => boolean,
  lock: (pending: boolean) => void,
  reloaded: () => void,
) {
  host.innerHTML = `<legend>${t("backup.title")}</legend>
    <p>${t("backup.privacy")}</p>
    <button type="button" class="secondary" data-export>${t("backup.export")}</button>
    <a data-download hidden download="chatplus-settings-v2.json">${t("backup.download")}</a>
    <label>${t("backup.import")}<input type="file" accept=".json,application/json" data-file></label>
    <div data-preview hidden><p>${t("backup.replace")}</p><ul></ul>
    <details><summary>${t("backup.inspect")}</summary><pre></pre></details>
    <button type="button" data-apply>${t("backup.apply")}</button></div><p role="status" aria-live="polite"></p>`;
  const input = host.querySelector<HTMLInputElement>("[data-file]")!;
  const link = host.querySelector<HTMLAnchorElement>("[data-download]")!;
  const preview = host.querySelector<HTMLElement>("[data-preview]")!;
  const status = host.querySelector<HTMLElement>('[role="status"]')!;
  const apply = host.querySelector<HTMLButtonElement>("[data-apply]")!;
  let selected: { text: string; expected: unknown } | undefined;
  let revision = 0;
  let exportRevision = 0;
  let download: string | undefined;
  const revoke = () => {
    link.hidden = true;
    link.removeAttribute("href");
    if (download) URL.revokeObjectURL(download);
    download = undefined;
  };
  window.addEventListener("pagehide", () => {
    ++exportRevision;
    revoke();
  });

  host.querySelector("[data-export]")!.addEventListener("click", async () => {
    const request = ++exportRevision;
    revoke();
    status.textContent = "";
    try {
      const file = await invoke("export_configuration");
      if (request !== exportRevision) return;
      const blob = new Blob([JSON.stringify(file, null, 2)], {
        type: "application/json",
      });
      link.href = download = URL.createObjectURL(blob);
      link.hidden = false;
      link.focus();
    } catch (error) {
      if (request === exportRevision) status.textContent = localizeError(error);
    }
  });

  input.addEventListener("change", async () => {
    const request = ++revision;
    const file = input.files?.[0];
    selected = undefined;
    preview.hidden = true;
    status.textContent = "";
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new Error(t("backup.invalid"));
      const text = await file.text();
      const result = await invoke<Preview>("preview_configuration", { text });
      if (request !== revision) return;
      const list = preview.querySelector("ul")!;
      list.replaceChildren();
      for (const account of result.accounts) {
        const row = document.createElement("li");
        row.textContent = `${account.name} · ${account.url} · ${t(account.reuse ? "backup.keep" : "backup.fresh")}`;
        list.append(row);
      }
      for (const name of result.removed) {
        const row = document.createElement("li");
        row.textContent = `${name} · ${t("backup.remove")}`;
        list.append(row);
      }
      preview.querySelector("pre")!.textContent = JSON.stringify(
        JSON.parse(text).configuration,
        null,
        2,
      );
      selected = { text, expected: result.expected };
      preview.hidden = false;
      apply.focus();
    } catch (error) {
      if (request === revision)
        status.textContent = localizeError(error, "backup.invalid");
    }
  });

  apply.addEventListener("click", async () => {
    if (!selected || apply.disabled) return;
    if (!available()) {
      status.textContent = t("backup.saveFirst");
      return;
    }
    const payload = selected;
    lock(true);
    apply.disabled = true;
    input.disabled = true;
    try {
      await invoke("import_configuration", payload);
      reloaded();
    } catch (error) {
      status.textContent = localizeError(error);
    } finally {
      selected = undefined;
      preview.hidden = true;
      input.value = "";
      lock(false);
      input.disabled = false;
      apply.disabled = false;
    }
  });
}
