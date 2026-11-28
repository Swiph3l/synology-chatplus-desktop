export interface ServiceUnreadState {
  hasUnread: boolean;
  totalUnreadCount?: number | null;
  attentionCount?: number | null;
  mentionCount?: number | null;
  activityKind?:
    "direct-mentions" | "mentions" | "channel" | "server" | "muted";
  generation?: number;
  source?: string | null;
  lastArrival?: number | null;
  lastReadEvidence?: number | null;
  certainty?: "known-unread" | "known-read" | "unknown";
  lastProviderRevision?: number | null;
  currentConversation?: string | null;
  conversations?: Array<{
    id: string;
    hasUnread: boolean | null;
    count: number | null;
  }>;
  locallyAcknowledged?: boolean;
  unreadScope?: "notification-attention" | null;
}

export interface UnreadSnapshot {
  revision: number;
  services: Record<string, ServiceUnreadState>;
  aggregate: ServiceUnreadState;
}

export function acceptUnreadSnapshot(
  current: UnreadSnapshot,
  incoming: UnreadSnapshot,
): UnreadSnapshot {
  // Swiph3l: Native events and startup IPC can arrive out of order; an older
  // snapshot must not resurrect a sidebar dot already cleared in the tray.
  return incoming.revision >= current.revision ? incoming : current;
}
