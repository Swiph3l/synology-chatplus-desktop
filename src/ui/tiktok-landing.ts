import { invoke } from "@tauri-apps/api/core";
import type { ServiceConfig } from "../app/providers";
import { t } from "../i18n";

export function renderTikTokLanding(
  app: HTMLElement,
  service: ServiceConfig | undefined,
  report: (text: string) => void,
) {
  let section = app.querySelector<HTMLElement>(".tiktok-landing");
  if (
    service?.provider !== "tiktok" ||
    !service.enabled ||
    !service.tiktokExperimental
  ) {
    section?.remove();
    return;
  }
  if (
    !section ||
    section.dataset.service !== service.id ||
    section.dataset.entry !== service.url
  ) {
    section?.remove();
    section = document.createElement("section");
    section.className = "workspace-empty tiktok-landing";
    section.dataset.service = service.id;
    section.dataset.entry = service.url;
    const heading = document.createElement("h1");
    const mode = document.createElement("p");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "primary";
    open.addEventListener("click", async () => {
      if (open.disabled || !open.isConnected) return;
      open.disabled = true;
      try {
        await invoke("activate_service", { id: service.id });
      } catch {
        if (open.isConnected) report(t("rail.openError"));
      } finally {
        open.disabled = false;
      }
    });
    section.append(heading, mode, open);
    app.append(section);
  }
  section.querySelector("h1")!.textContent = service.name;
  section.querySelector("p")!.textContent = t(
    service.url === "https://www.tiktok.com/"
      ? "services.tiktokFull"
      : "services.tiktokMessages",
  );
  section.querySelector("button")!.textContent = t("menu.open");
}
