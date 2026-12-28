import type { ProviderId } from "../app/providers";

export interface ExternalLinkPolicy {
  provider: ProviderId;
  origin: string;
  authenticationOrigins: readonly string[];
  authenticationDocuments: readonly string[];
}

const MAX_URL_LENGTH = 16_384;

function externalTarget(
  anchor: HTMLAnchorElement,
  document: Document,
  policy: ExternalLinkPolicy,
): string | null {
  if (
    anchor.isContentEditable ||
    anchor.getAttribute("aria-disabled") === "true" ||
    anchor.closest("[inert]")
  )
    return null;
  const href = anchor.getAttribute("href");
  const frameName =
    anchor.getAttribute("target") ??
    document.querySelector("base[target]")?.getAttribute("target");
  if (!href || href.length > MAX_URL_LENGTH) return null;
  let target: URL;
  try {
    target = new URL(href, document.baseURI);
  } catch {
    return null;
  }
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.href.length > MAX_URL_LENGTH
  )
    return null;
  if (
    policy.provider === "discord" &&
    document.location.origin === policy.origin &&
    target.protocol === "https:" &&
    !target.port &&
    ["cdn.discordapp.com", "media.discordapp.net"].includes(target.hostname) &&
    /^\/attachments\/[^/]+\/[^/]+\/[^/]+$/.test(target.pathname)
  ) {
    // Chromium can treat a cross-origin download attribute as navigation.
    // Keep that request in a related account window even for an <a download>.
    // The provider retains its click handlers, including file safety prompts.
    // The current window wins over a child with the same name. Chromium
    // also resolves names like "_chat" literally. Only keywords ignore case.
    const keyword = frameName?.toLowerCase();
    if (
      !frameName ||
      keyword === "_self" ||
      keyword === "_top" ||
      keyword === "_parent" ||
      (keyword !== "_blank" && frameName === document.defaultView?.name)
    ) {
      const previous = anchor.getAttribute("target");
      anchor.setAttribute("target", "_blank");
      setTimeout(() => {
        if (anchor.getAttribute("target") !== "_blank") return;
        if (previous === null) anchor.removeAttribute("target");
        else anchor.setAttribute("target", previous);
      }, 0);
    }
    return null;
  }
  if (
    frameName &&
    !frameName.startsWith("_") &&
    Array.from(document.querySelectorAll("iframe[name], frame[name]")).some(
      (frame) => frame.getAttribute("name") === frameName,
    )
  )
    return null;
  if (
    anchor.hasAttribute("download") ||
    target.origin === policy.origin ||
    policy.authenticationOrigins.includes(target.origin) ||
    policy.authenticationDocuments.includes(target.origin + target.pathname)
  )
    return null;
  // Slack's public video showcase opens a player in its own document.
  if (
    policy.provider === "slack" &&
    ["https://slack.com", "https://app.slack.com"].includes(
      document.location.origin,
    ) &&
    target.origin === "https://www.youtube.com" &&
    anchor.matches("a.c-youtube-video--showcase__link[data-yt]")
  ) {
    const id = anchor.getAttribute("data-yt")!;
    if (/^[A-Za-z0-9_-]{11}$/.test(id) && target.pathname === `/embed/${id}`)
      return null;
  }
  // Mattermost's delegated click handler uses the GIPHY tile to insert the GIF in the composer.
  if (
    policy.provider === "mattermost" &&
    document.location.origin === policy.origin &&
    target.origin === "https://giphy.com" &&
    anchor.matches(".gif-picker__items a.giphy-gif")
  )
    return null;
  if (
    policy.provider === "slack" &&
    target.protocol === "https:" &&
    !target.port &&
    (target.hostname === "slack.com" || target.hostname.endsWith(".slack.com"))
  )
    return null;
  return target.href;
}

export function installExternalLinks(
  document: Document,
  policy: ExternalLinkPolicy,
  postMessage: (message: string) => void,
): () => void {
  const target = document.defaultView ?? document;
  const click = (raw: Event) => {
    const event = raw as MouseEvent;
    if (
      !event.isTrusted ||
      !event.cancelable ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const anchor = event
      .composedPath()
      .find(
        (node): node is HTMLAnchorElement =>
          !!node &&
          (node as Element).nodeType === 1 &&
          (node as Element).localName === "a" &&
          (node as Element).hasAttribute("href"),
      );
    if (!anchor || anchor.ownerDocument !== document || !anchor.isConnected)
      return;
    const href = externalTarget(anchor, document, policy);
    if (!href) return;
    try {
      // Swiph3l: Send before consuming the click. If the native bridge is absent
      // or unavailable, ordinary navigation still reaches native policy.
      postMessage(JSON.stringify({ chatplusExternalLink: 1, href }));
    } catch {
      return;
    }
    // Only this explicit external link belongs to ChatPlus. Prevent a provider's
    // delegated handler from opening a second popup or swallowing the request.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  target.addEventListener("click", click, true);
  return () => target.removeEventListener("click", click, true);
}
