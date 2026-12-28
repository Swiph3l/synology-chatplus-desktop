import type { ServiceConfig } from "../app/providers";

export const sameSession = (a: ServiceConfig, b: ServiceConfig) =>
  a.id === b.id && a.provider === b.provider && a.url === b.url;

// Native buttons click after pointerup or Space keyup. Keep the original
// target through that click without synthesizing clicks or moving focus.
export function trackServicePress(
  element: HTMLElement,
  options: {
    source?: () => ServiceConfig | undefined;
    released?: () => void;
  },
) {
  let held:
    | { start: PointerEvent | KeyboardEvent; service?: ServiceConfig }
    | undefined;
  const stop = () => {
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.removeEventListener("keyup", release, true);
    window.removeEventListener("blur", release);
    held?.start.target?.removeEventListener("blur", release);
  };
  const release = (event: Event) => {
    const press = held;
    if (!press) return;
    if (
      event.type !== "click" &&
      "pointerId" in event &&
      "pointerId" in press.start &&
      event.pointerId !== press.start.pointerId
    )
      return;
    if ("key" in event && event.key !== " ") return;
    stop();
    const finish = () => {
      if (held !== press) return;
      held = undefined;
      options.released?.();
    };
    if (event.type === "pointerup" || event.type === "keyup")
      window.setTimeout(finish, 0);
    else finish();
  };
  element.addEventListener("pointerdown", (start) => {
    if (start.button > 0 || start.isPrimary === false) return;
    if (held) stop();
    held = { start, service: options.source?.() };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", release);
  });
  element.addEventListener("keydown", (start) => {
    if (start.key !== " " || start.repeat || start.defaultPrevented) return;
    if (held) stop();
    held = { start, service: options.source?.() };
    window.addEventListener("keyup", release, true);
    window.addEventListener("blur", release);
    start.target?.addEventListener("blur", release);
  });
  return {
    active: () => !!held,
    consume(click: MouseEvent) {
      const press = held;
      if (!press || (press.start.type === "pointerdown") !== !!click.detail)
        return;
      release(click);
      return press;
    },
  };
}
