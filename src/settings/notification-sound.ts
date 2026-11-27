import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";

const maxBytes = 1024 * 1024;

export function mountNotificationSound(root: HTMLElement) {
  let mounted = false;
  return async () => {
    if (mounted) return;
    mounted = true;
    const installed = await invoke<boolean | null>(
      "get_notification_sound",
    ).catch(() => null);
    if (typeof installed !== "boolean") {
      mounted = false;
      return;
    }

    root.innerHTML = `<label for="sound-file">${t("notifications.customSound")}</label>
      <small id="sound-format">${t("notifications.soundFormat")}</small>
      <input id="sound-file" type="file" accept=".wav,audio/wav" aria-describedby="sound-format">
      <button type="button" class="secondary" data-reset>${t("notifications.defaultSound")}</button>
      <small data-state role="status"></small>`;
    root.hidden = false;
    const file = root.querySelector<HTMLInputElement>("input")!;
    const reset = root.querySelector<HTMLButtonElement>("[data-reset]")!;
    const status = root.querySelector<HTMLElement>("[data-state]")!;
    const show = (custom: boolean) => {
      reset.hidden = !custom;
      status.textContent = t(
        custom
          ? "notifications.soundCustomActive"
          : "notifications.soundDefaultActive",
      );
    };
    show(installed);
    const change = async (selected?: File) => {
      if (file.disabled) return;
      file.disabled = reset.disabled = true;
      try {
        if (selected && (selected.size < 44 || selected.size > maxBytes))
          throw new Error();
        const args = selected
          ? new Uint8Array(await selected.arrayBuffer())
          : { reset: true };
        show(await invoke<boolean>("set_notification_sound", args));
      } catch {
        status.textContent = t("notifications.soundFileError");
      } finally {
        file.value = "";
        file.disabled = reset.disabled = false;
      }
    };
    file.addEventListener("change", () => {
      const selected = file.files?.[0];
      if (selected) void change(selected);
    });
    reset.addEventListener("click", () => void change());
  };
}
