import type {
  ConversationState,
  ConversationSummary,
  LiveConversationStatus,
  UserConversationSummary,
} from "../../../shared/protocol.js";
import type { BrowserUserConversation } from "../api/state.js";

export const RECENT_CONVERSATION_LIMIT = 12;

/** A Recent row; `S` is the role's summary type (admin `ConversationSummary`, user `UserConversationSummary`). */
export interface RecentConversation<S = ConversationSummary> {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly status: ConversationSummary["status"] | LiveConversationStatus;
  readonly modifiedAt: number;
  /** A scheduled run owns it (admin `owner`, user `mutationLocked`). */
  readonly scheduledJob: boolean;
  readonly runnable: boolean;
  /** History summary, or one synthesized from the live projection, used to open the row. */
  readonly summary: S;
}

/** Sidebar rows come from the shared listing, in server order. Only the pre-listing fallback sorts locally. */
export function sidebarRecentConversations<S extends ConversationSummary | UserConversationSummary>(
  recent: readonly S[] | undefined,
  selectedHistory: readonly S[],
  live: readonly (ConversationState | BrowserUserConversation)[],
): RecentConversation<S>[] {
  const summaries = recent ?? [...selectedHistory]
    .sort((left, right) => right.modifiedAt - left.modifiedAt || left.id.localeCompare(right.id));
  const liveById = new Map(live.map((item) => [item.id, item]));
  return summaries.filter((item) => item.messageCount > 0).slice(0, RECENT_CONVERSATION_LIMIT).map((summary) => {
    const candidate = liveById.get(summary.id);
    const current = candidate?.workspaceId === summary.workspaceId ? candidate : undefined;
    const ownership = current ?? summary;
    return {
      id: summary.id,
      workspaceId: summary.workspaceId,
      title: summary.title,
      status: current?.status ?? summary.status,
      modifiedAt: summary.modifiedAt,
      scheduledJob: "mutationLocked" in ownership ? ownership.mutationLocked : ownership.owner?.kind === "scheduled-job",
      runnable: summary.runnable,
      summary,
    };
  });
}

/** The fields of a live projection that Jump reads. */
interface LiveRecentRow<S> {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly status: LiveConversationStatus;
  readonly lastActiveAt: number;
  readonly scheduledJob: boolean;
  readonly summary: () => S;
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

/** User-role counterpart of `summaryFromProjection`; carries no host paths. */
export function userSummaryFromProjection(conversation: BrowserUserConversation): UserConversationSummary {
  return {
    id: conversation.id,
    workspaceId: conversation.workspaceId,
    title: conversation.title,
    createdAt: conversation.createdAt,
    modifiedAt: conversation.lastActiveAt,
    messageCount: conversation.messages.length,
    status: conversation.status === "aborting" ? "streaming" : conversation.status,
    runnable: true,
    mutationLocked: conversation.mutationLocked,
  };
}

/**
 * History feeding Jump (not the sidebar): the cross-workspace `history.recent`
 * listing plus the selected workspace's history, de-duplicated by id. The selected
 * workspace's summary wins, as it may be fresher than the debounced Recent push. Before the
 * first listing arrives (`recent` absent) only the selected history is used.
 */
export function recentHistorySource<S extends { readonly id: string }>(
  recent: readonly S[] | undefined,
  selectedHistory: readonly S[],
): S[] {
  if (recent === undefined) return [...selectedHistory];
  const selected = new Set(selectedHistory.map((summary) => summary.id));
  return [...recent.filter((summary) => !selected.has(summary.id)), ...selectedHistory];
}

function mergeRows<S>(
  history: readonly RecentConversation<S>[],
  live: readonly LiveRecentRow<S>[],
  limit: number,
): RecentConversation<S>[] {
  const merged = new Map<string, RecentConversation<S>>();
  for (const row of history) merged.set(row.id, row);
  for (const conversation of live) {
    const existing = merged.get(conversation.id);
    merged.set(conversation.id, {
      id: conversation.id,
      workspaceId: conversation.workspaceId,
      title: conversation.title.trim() || existing?.title || "",
      status: conversation.status,
      modifiedAt: Math.max(conversation.lastActiveAt, existing?.modifiedAt ?? 0),
      scheduledJob: conversation.scheduledJob,
      runnable: existing?.runnable ?? true,
      summary: existing?.summary ?? conversation.summary(),
    });
  }
  return [...merged.values()]
    .sort((left, right) => right.modifiedAt - left.modifiedAt || left.id.localeCompare(right.id))
    .slice(0, Math.max(0, limit));
}

/**
 * Expanded Jump candidates: persisted summaries (see
 * `recentHistorySource`) merged with every live projection, de-duplicated by id, newest
 * first. Live projections win for status, title and ownership; the newer timestamp wins.
 */
export function mergeRecentConversations(
  history: readonly ConversationSummary[],
  live: readonly ConversationState[],
  limit = RECENT_CONVERSATION_LIMIT,
): RecentConversation[] {
  return mergeRows(
    history.map((summary) => ({
      id: summary.id,
      workspaceId: summary.workspaceId,
      title: summary.title,
      status: summary.status,
      modifiedAt: summary.modifiedAt,
      scheduledJob: summary.owner?.kind === "scheduled-job",
      runnable: summary.runnable,
      summary,
    })),
    live.map((conversation) => ({
      id: conversation.id,
      workspaceId: conversation.workspaceId,
      title: conversation.title,
      status: conversation.status,
      lastActiveAt: conversation.lastActiveAt,
      scheduledJob: conversation.owner?.kind === "scheduled-job",
      summary: () => summaryFromProjection(conversation),
    })),
    limit,
  );
}

/** `mergeRecentConversations` over user projections (`userHistory`, `userConversations`). */
export function mergeUserRecentConversations(
  history: readonly UserConversationSummary[],
  live: readonly BrowserUserConversation[],
  limit = RECENT_CONVERSATION_LIMIT,
): RecentConversation<UserConversationSummary>[] {
  return mergeRows(
    history.map((summary) => ({
      id: summary.id,
      workspaceId: summary.workspaceId,
      title: summary.title,
      status: summary.status,
      modifiedAt: summary.modifiedAt,
      scheduledJob: summary.mutationLocked,
      runnable: summary.runnable,
      summary,
    })),
    live.map((conversation) => ({
      id: conversation.id,
      workspaceId: conversation.workspaceId,
      title: conversation.title,
      status: conversation.status,
      lastActiveAt: conversation.lastActiveAt,
      scheduledJob: conversation.mutationLocked,
      summary: () => userSummaryFromProjection(conversation),
    })),
    limit,
  );
}
