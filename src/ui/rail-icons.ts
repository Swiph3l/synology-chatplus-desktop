import type { ProviderId } from "../app/providers";

const assets: Record<ProviderId, string> = {
  "synology-chatplus": "/providers/synology-chatplus.png",
  "synology-chat": "/providers/synology-chat.png",
  "custom-web": "/chatplus.png",
  slack: "/providers/slack.svg",
  discord: "/providers/discord.svg",
  whatsapp: "/providers/whatsapp.svg",
  messenger: "/providers/messenger.svg",
  mattermost: "/providers/mattermost.svg",
  spotify: "/providers/spotify.svg",
  tiktok: "/providers/tiktok.svg",
};

export function providerIcon(provider: ProviderId) {
  const icon = document.createElement("img");
  icon.className = "provider-icon";
  if (provider === "mattermost") icon.classList.add("provider-icon-mattermost");
  icon.src = assets[provider];
  icon.alt = "";
  icon.width = 26;
  icon.height = 26;
  icon.draggable = false;
  return icon;
}

export function railIcon(
  kind: "add" | "settings" | "quick" | "center" | "organize",
) {
  const icon = document.createElement("span");
  icon.className = "rail-icon";
  icon.setAttribute("aria-hidden", "true");
  const paths = {
    quick: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
    center:
      '<path d="M5 11a7 7 0 0 1 14 0c0 3 1 4.5 2 6H3c1-1.5 2-3 2-6Z"/><path d="M9 20a3 3 0 0 0 6 0"/>',
    organize: '<path d="M3 5h5l2 3h11v12H3z"/>',
    add: '<path d="M12 5v14M5 12h14"/>',
    settings:
      '<path d="m9 3-.5 2-2 1-2-.5-2 3 1.5 1.5v3L2.5 15l2 3 2-.5 2 1L9 21h6l.5-2 2-1 2 .5 2-3-1.5-2v-3L21.5 9l-2-3-2 .5-2-1L15 3Z"/><circle cx="12" cy="12" r="3"/>',
  };
  icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[kind]}</svg>`;
  return icon;
}
