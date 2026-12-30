// Secondary indicators never participate in a conversation read acknowledgement.
export interface DiscordActivity {
  hasMentions: boolean;
  mentionCount: number | null;
  serverUnread: boolean;
  channelUnread: boolean;
  mutedUnread: boolean;
}

export interface ProviderUnreadSnapshot {
  // Renderer-only controls whose uninterrupted unread-to-zero transition can
  // confirm a read at latest. Never include DOM nodes in a native packet.
  readSurface?: { controls: readonly Element[]; marked: boolean };
  discordActivity?: DiscordActivity;
  signInScreen?: true;
  hasUnread: boolean | null;
  count: number | null;
  unreadScope?: "direct-messages" | "notification-attention";
  unattributedUnread?: boolean;
  conversations?: Array<{
    id: string;
    hasUnread: boolean;
    count?: number | null;
  }>;
  currentConversation?: string | null;
}

export interface ProviderNotification {
  tag: string;
  title?: string;
  arrival?: number;
}

export interface ProviderUnreadAdapter {
  source:
    | "chatplus-dom"
    | "synology-chat-dom"
    | "discord-dom"
    | "whatsapp-dom"
    | "slack-dom"
    | "messenger-dom"
    | "mattermost-dom";
  snapshot(): ProviderUnreadSnapshot;
  enableExtendedActivity?(enabled: boolean): void;
  observe(changed: () => void): () => void;
  // The host can share the navigation sample within one synchronous report.
  // Gestures, completion callbacks and provider-zero checks sample afresh.
  readContext(
    mode?: "automatic",
    sample?: ProviderUnreadSnapshot,
  ): string | null;
  contentContext(sample?: ProviderUnreadSnapshot): string | null;
  interactionContext(event: Event): string | null;
  providerUnreadZero?(): boolean;
  providerAllUnreadZero?(): boolean;
  tracksNotificationArrivals?: boolean;
  onReadAccepted?(arrivals: number[], completeThrough?: number): void;
  onNotificationObserved?(notification: ProviderNotification): void;
  notificationConversation?(tag: string): string | null;
  isViewingNotification(notification: ProviderNotification): boolean;
  onHostForegroundChanged?(
    foreground: boolean,
    generation?: number,
    incomingSequence?: number,
  ): void;
  readAllStep?(operation: string): import("./discord-read").InboxReadStatus;
  currentChannelReadStep?(
    operation: string,
    begin: boolean,
  ): "waiting" | "submitted" | "unavailable";
}
