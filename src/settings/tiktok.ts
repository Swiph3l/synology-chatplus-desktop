import type { ServiceConfig } from "../app/providers";
import { t } from "../i18n";

const messages = "https://www.tiktok.com/messages";
const full = "https://www.tiktok.com/";

export function tiktokEntry(value: string) {
  if ([messages, messages + "/", ""].includes(value)) return messages;
  if (value === full) return full;
  throw new Error(t("services.urlInvalid"));
}

export function tiktokSettings(draft: ServiceConfig) {
  const section = document.createElement("div");
  section.hidden = true;
  let update: (() => void) | undefined;
  function mount() {
    const field = document.createElement("div");
    field.className = "service-field";
    const title = document.createElement("label");
    const mode = document.createElement("select");
    mode.className = "service-control";
    mode.id = "service-dialog-tiktok-mode";
    title.htmlFor = mode.id;
    title.textContent = t("services.tiktokMode");
    field.append(title, mode);
    for (const [value, key] of [
      [messages, "services.tiktokMessages"],
      [full, "services.tiktokFull"],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = t(key);
      mode.append(option);
    }
    mode.addEventListener("change", () => {
      draft.url = tiktokEntry(mode.value);
    });
    const options = document.createElement("div");
    options.className = "service-dialog-options";
    const checkbox = (id: string, text: string) => {
      const label = document.createElement("label");
      label.className = "toggle";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = "service-dialog-" + id;
      label.htmlFor = input.id;
      label.append(input, text);
      options.append(label);
      return input;
    };
    const optedIn = checkbox(
      "tiktokExperimental",
      t("services.tiktokExperimental"),
    );
    optedIn.addEventListener("change", () => {
      draft.tiktokExperimental = optedIn.checked;
      draft.enabled = optedIn.checked;
    });
    const pause = checkbox("pauseBackgroundVideo", t("services.tiktokPause"));
    pause.addEventListener("change", () => {
      draft.pauseBackgroundVideo = pause.checked;
    });
    section.append(field, options);
    return () => {
      for (const option of mode.options)
        option.selected = option.value === tiktokEntry(draft.url);
      optedIn.checked = draft.tiktokExperimental === true && draft.enabled;
      pause.checked = draft.pauseBackgroundVideo !== false;
    };
  }
  return {
    section,
    refresh() {
      section.hidden = draft.provider !== "tiktok";
      if (!section.hidden) {
        update ??= mount();
        update();
      }
    },
  };
}
