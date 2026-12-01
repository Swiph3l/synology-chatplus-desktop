// Secondary indicators never participate in a conversation read acknowledgement.
export interface DiscordActivity {
  hasMentions: boolean;
  mentionCount: number | null;
  serverUnread: boolean;
  channelUnread: boolean;
  mutedUnread: boolean;
}

export interface ProviderUnreadSnapshot {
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
  readContext(): string | null;
  contentContext(): string | null;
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
