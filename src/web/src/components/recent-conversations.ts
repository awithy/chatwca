import type {
  ConversationState,
  ConversationSummary,
  LiveConversationStatus,
} from "../../../shared/protocol.js";

export const RECENT_CONVERSATION_LIMIT = 12;

export interface RecentConversation {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly status: ConversationSummary["status"] | LiveConversationStatus;
  readonly modifiedAt: number;
  readonly scheduledJob: boolean;
  readonly runnable: boolean;
  /** History summary, or one synthesized from the live projection, used to open the row. */
  readonly summary: ConversationSummary;
}

/** Summary-shaped view of a live projection, matching the selected-conversation fallback. */
export function summaryFromProjection(conversation: ConversationState): ConversationSummary {
  return {
    id: conversation.id,
    workspaceId: conversation.workspaceId,
    sessionFile: conversation.sessionFile,
    title: conversation.title,
    cwd: conversation.cwd,
    createdAt: conversation.createdAt,
    modifiedAt: conversation.lastActiveAt,
    messageCount: conversation.messages.length,
    status: conversation.status === "aborting" ? "streaming" : conversation.status,
    runnable: true,
    ...(conversation.owner === undefined ? {} : { owner: conversation.owner }),
  };
}

/**
 * Interim cross-workspace Recent list (design doc §6.2): the selected workspace's
 * history merged with every live projection, de-duplicated by id, newest first.
 * Live projections win for status, title and ownership; the newer timestamp wins.
 */
export function mergeRecentConversations(
  history: readonly ConversationSummary[],
  live: readonly ConversationState[],
  limit = RECENT_CONVERSATION_LIMIT,
): RecentConversation[] {
  const merged = new Map<string, RecentConversation>();
  for (const summary of history) {
    merged.set(summary.id, {
      id: summary.id,
      workspaceId: summary.workspaceId,
      title: summary.title,
      status: summary.status,
      modifiedAt: summary.modifiedAt,
      scheduledJob: summary.owner?.kind === "scheduled-job",
      runnable: summary.runnable,
      summary,
    });
  }
  for (const conversation of live) {
    const existing = merged.get(conversation.id);
    merged.set(conversation.id, {
      id: conversation.id,
      workspaceId: conversation.workspaceId,
      title: conversation.title.trim() || existing?.title || "",
      status: conversation.status,
      modifiedAt: Math.max(conversation.lastActiveAt, existing?.modifiedAt ?? 0),
      scheduledJob: conversation.owner?.kind === "scheduled-job",
      runnable: existing?.runnable ?? true,
      summary: existing?.summary ?? summaryFromProjection(conversation),
    });
  }
  return [...merged.values()]
    .sort((left, right) => right.modifiedAt - left.modifiedAt || left.id.localeCompare(right.id))
    .slice(0, Math.max(0, limit));
}
