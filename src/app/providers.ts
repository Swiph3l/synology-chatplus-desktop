export type ProviderId =
  | "synology-chatplus"
  | "synology-chat"
  | "slack"
  | "discord"
  | "whatsapp"
  | "messenger"
  | "mattermost"
  | "spotify"
  | "tiktok"
  | "custom-web";
export type NamedNotificationColor =
  | "auto"
  | "blue"
  | "cyan"
  | "green"
  | "amber"
  | "orange"
  | "red"
  | "purple"
  | "magenta";
// Custom colors cross the persistence boundary only after #rrggbb validation.
export type NotificationColor = NamedNotificationColor | `#${string}`;
export interface ServiceConfig {
  id: string;
  provider: ProviderId;
  name: string;
  url: string;
  enabled: boolean;
  notifications: boolean;
  notificationColor?: NotificationColor;
  zoomPercent?: number;
  blockExternalLinks?: boolean;
  hideUnread?: boolean;
  hideBadgeOnOpen?: boolean;
  muteAudio?: boolean;
  spellCheck?: boolean;
  loadOnDemand?: boolean;
  showMiniPlayer?: boolean;
  controlSpotifyApp?: boolean;
  tiktokExperimental?: boolean;
  pauseBackgroundVideo?: boolean;
  backgroundPolicy?: import("./performance").BackgroundPolicy;
  discordIndicator?:
    "direct-messages" | "direct-messages-and-mentions" | "all" | "disabled";
}
export interface ProviderDefinition {
  name: string;
  icon: string;
  experimental: boolean;
  notifications: boolean;
  urlMode: "server" | "workspace" | "fixed";
  urlLabel: string;
  defaultUrl: string;
  defaultNotificationColor?: Exclude<NotificationColor, "auto">;
}
export const providers = {
  "synology-chatplus": {
    name: "Synology ChatPlus",
    icon: "CP",
    experimental: false,
    notifications: true,
    urlMode: "server",
    urlLabel: "Server URL",
    defaultUrl: "",
  },
  "synology-chat": {
    name: "Synology Chat",
    icon: "SC",
    experimental: false,
    notifications: true,
    urlMode: "server",
    urlLabel: "Server URL",
    defaultUrl: "",
  },
  "custom-web": {
    name: "Custom web app",
    icon: "Web",
    experimental: true,
    notifications: true,
    urlMode: "server",
    urlLabel: "HTTPS address",
    defaultUrl: "",
  },
  slack: {
    name: "Slack",
    icon: "S",
    experimental: true,
    notifications: true,
    urlMode: "workspace",
    urlLabel: "Workspace URL",
    defaultUrl: "https://app.slack.com/client/",
  },
  discord: {
    name: "Discord",
    icon: "D",
    experimental: true,
    notifications: true,
    urlMode: "fixed",
    urlLabel: "",
    defaultUrl: "https://discord.com/app/",
  },
  whatsapp: {
    name: "WhatsApp",
    icon: "WA",
    experimental: true,
    notifications: true,
    urlMode: "fixed",
    urlLabel: "",
    defaultUrl: "https://web.whatsapp.com/",
  },
  messenger: {
    name: "Messenger",
    icon: "ME",
    experimental: true,
    notifications: true,
    urlMode: "fixed",
    urlLabel: "",
    defaultUrl: "https://www.facebook.com/messages/",
  },
  mattermost: {
    name: "Mattermost",
    icon: "M",
    experimental: true,
    notifications: true,
    urlMode: "server",
    urlLabel: "Server URL",
    defaultUrl: "",
  },
  spotify: {
    name: "Spotify",
    icon: "SP",
    experimental: true,
    notifications: false,
    urlMode: "fixed",
    urlLabel: "",
    defaultUrl: "https://open.spotify.com/",
  },
  tiktok: {
    name: "TikTok",
    icon: "TT",
    experimental: true,
    notifications: false,
    urlMode: "fixed",
    urlLabel: "",
    defaultUrl: "https://www.tiktok.com/messages",
  },
} as const satisfies Record<ProviderId, ProviderDefinition>;

export function providerCategory(id: ProviderId) {
  if (id === "spotify" || id === "tiktok") return "media";
  return id === "custom-web" ? "custom" : "communication";
}

export function serviceSupportsNotifications(
  service: Pick<ServiceConfig, "id" | "provider" | "url">,
  fixtureServiceIds?: ReadonlySet<string>,
): boolean {
  if (providers[service.provider].notifications) return true;
  if (service.provider !== "mattermost" || !fixtureServiceIds?.has(service.id))
    return false;
  try {
    const url = new URL(service.url);
    return (
      url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      url.port === "17830" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
