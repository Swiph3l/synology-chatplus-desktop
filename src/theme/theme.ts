import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Theme } from "../app/settings";
export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}
export async function bindShellTheme() {
  await listen<Theme>("theme-changed", ({ payload }) => applyTheme(payload));
  let observed = false;
  const motion = (value: boolean) => {
    document.documentElement.dataset.reducedMotion = String(value);
  };
  const unlisten = await listen<boolean>("shell-motion", ({ payload }) => {
    observed = true;
    motion(payload);
  });
  void invoke<boolean>("get_reduced_motion")
    .then((value) => {
      if (!observed) motion(value);
    })
    .catch(() => {});
  const disposeMotion = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    window.removeEventListener("pagehide", disposeMotion);
    unlisten();
  };
  window.addEventListener("pagehide", disposeMotion);
  applyTheme(await invoke<Theme>("get_shell_theme"));
}
