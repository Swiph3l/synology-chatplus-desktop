import { invoke } from "@tauri-apps/api/core";

type Insets = { left: number; top: number; right: number; bottom: number };

// The grid stays mounted when the rail rerenders. Only chrome changes cross
// IPC. Native resize events already supply the current client dimensions.
export function observeServiceViewport(shell: HTMLElement, cell: HTMLElement) {
  if (typeof ResizeObserver === "undefined") return;
  let applied: Insets | undefined;
  let busy = false;
  let dirty = false;
  let stopped = false;
  async function measure() {
    if (busy) {
      dirty = true;
      return;
    }
    if (stopped) return;
    const root = shell.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const insets = {
      left: rect.left - root.left,
      top: rect.top - root.top,
      right: root.right - rect.right,
      bottom: root.bottom - rect.bottom,
    };
    if (!Object.values(insets).every((n) => Number.isFinite(n) && n >= 0))
      return;
    if (
      applied &&
      applied.left === insets.left &&
      applied.top === insets.top &&
      applied.right === insets.right &&
      applied.bottom === insets.bottom
    )
      return;
    busy = true;
    try {
      await invoke("sync_service_viewport", { insets });
      applied = insets;
    } catch {
      // A minimized/destroyed native window can reject the measurement.
      // The next actual resize will retry with fresh bounds.
    } finally {
      busy = false;
      if (dirty) {
        dirty = false;
        void measure();
      }
    }
  }
  const observer = new ResizeObserver(() => void measure());
  observer.observe(shell);
  observer.observe(cell);
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    stopped = true;
    observer.disconnect();
  });
}
