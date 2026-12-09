import type {
  ContextUsage,
  ConversationState,
  ConversationSummary,
  MessageAuthor,
  NormalizedMessage,
  PublicConfig,
  UserConversationSummary,
  UserWorkspaceSummary,
  WorkspaceSummary,
} from "../../../shared/protocol.js";
import type { BrowserUserConversation } from "../api/state.js";
import { CONVERSATION_HISTORY_DISCLOSURE } from "./conversation-history.js";
import { USER_DISCLOSURES } from "./user-disclosures.js";
import { authorHueKey } from "./ui/hues.js";
import { conversationRingState, type ConversationStatus, type RingState } from "./ui/StatusRing.js";

/** Disclosure shown whenever a runtime captured parent-owned HTTP tools. */
export const HTTP_TOOLS_DISCLOSURE =
  "HTTP tools run outside sandbox networking and may send readable workspace content to their fixed endpoints.";

/** Client-side totals over the loaded active branch (design doc §7.2). */
export interface ConversationUsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** `null` when no assistant message reported a cost. */
  readonly totalCost: number | null;
}

/** A distinct user-message author (design doc §7.3). */
export interface Participant {
  /** Stable hue key from `authorHueKey`: `user:<id>`, `job:<id>` or `unknown`. */
  readonly key: string;
  readonly kind: MessageAuthor["kind"];
  /** Username, job name, or "Unknown user". */
  readonly label: string;
}

/** Admins see tool names; users only see whether the capability is enabled. */
export type ToolGrant =
  | { readonly kind: "names"; readonly names: readonly string[] }
  | { readonly kind: "capability"; readonly enabled: boolean };

export interface SecurityFacts {
  /** Summary for `aria-label="Conversation security: …"`, e.g. `Sandboxed · Managed egress`. */
  readonly label: string;
  readonly profile: "sandboxed" | "unrestricted";
  /** `Managed egress · <set>`, `Isolated`, `Unavailable`; `null` (shown as `—`) when unrestricted. */
  readonly network: string | null;
  readonly httpTools: ToolGrant;
  readonly historyTools: ToolGrant;
  readonly notes: readonly string[];
}

export interface StatusFacts {
  readonly ring: RingState;
  /** Closed, Idle, Running, Stopping or Error (the real status, even when a job owns it). */
  readonly label: string;
  /** Streaming or aborting. */
  readonly active: boolean;
  /** A scheduled run owns the runtime (admin `owner`, user `mutationLocked`). */
  readonly locked: boolean;
  /** Timestamp of the last user message while active, for the elapsed counter (§7.4). */
  readonly since: number | null;
  /** The owning scheduled run; admin projections only. */
  readonly job: { readonly jobId: string; readonly runId: string } | null;
}

/** Role-neutral view model behind the title block and the properties panel (design doc §6.4, §6.7). */
export interface ConversationFacts {
  readonly id: string;
  readonly title: string;
  /** A live projection is loaded. Closed conversations only have a summary. */
  readonly live: boolean;
  readonly status: StatusFacts;
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly issue: "Unavailable" | "Policy blocked" | null;
  };
  /** Admin: the conversation cwd. User: the workspace name (no host paths). */
  readonly location: string;
  /** First user-message author, or `null` when missing or unknown. */
  readonly startedBy: string | null;
  /** `null` while closed (`—`); `label` is "No model available" when the runtime has none. */
  readonly model: { readonly label: string; readonly title?: string } | null;
  /** `null` while closed or when the runtime reports no usage. */
  readonly context: ContextUsage | null;
  readonly participants: readonly Participant[];
  /** `null` while closed. */
  readonly security: SecurityFacts | null;
  /** `null` while closed. */
  readonly usage: ConversationUsageTotals | null;
  /** Loaded messages when live, otherwise the summary's count. */
  readonly messageCount: number;
  readonly createdAt: number | null;
  readonly updatedAt: number | null;
}

export type ConversationFactsInput =
  | {
    readonly role: "admin";
    readonly conversation: ConversationState | undefined;
    readonly summary: ConversationSummary | undefined;
    readonly workspace: WorkspaceSummary;
    /** Used for the managed-egress policy set label. */
    readonly config?: PublicConfig | undefined;
    /** The workspace directory was reported unavailable after the summary loaded. */
    readonly workspaceUnavailable?: boolean;
  }
  | {
    readonly role: "user";
    /** A browser user projection; `UserConversationState` also fits. */
    readonly conversation: BrowserUserConversation | undefined;
    readonly summary: UserConversationSummary | undefined;
    readonly workspace: UserWorkspaceSummary;
  };

const STATUS_LABELS: Record<ConversationStatus, string> = {
  closed: "Closed",
  idle: "Idle",
  streaming: "Running",
  aborting: "Stopping",
  error: "Error",
};

export function conversationStatusLabel(status: ConversationStatus): string {
  return STATUS_LABELS[status];
}

/** Sums usage over assistant messages; cost stays `null` unless some message reported one. */
export function conversationUsage(messages: readonly NormalizedMessage[]): ConversationUsageTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalCost: number | null = null;
  for (const message of messages) {
    if (message.role !== "assistant" || message.usage === undefined) continue;
    const usage = message.usage;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    cacheReadTokens += usage.cacheReadTokens ?? 0;
    cacheWriteTokens += usage.cacheWriteTokens ?? 0;
    if (usage.totalCost !== undefined) totalCost = (totalCost ?? 0) + usage.totalCost;
  }
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalCost };
}

function participantFor(author: MessageAuthor | undefined): Participant {
  switch (author?.kind) {
    case "user": return { key: authorHueKey(author), kind: "user", label: author.username };
    case "job": return { key: authorHueKey(author), kind: "job", label: author.jobName };
    case "unknown":
    case undefined: return { key: authorHueKey(undefined), kind: "unknown", label: "Unknown user" };
  }
}

/** Distinct user-message authors in first-seen order; missing and unknown authors collapse into one. */
export function participants(messages: readonly NormalizedMessage[]): Participant[] {
  const seen = new Map<string, Participant>();
  for (const message of messages) {
    if (message.role !== "user") continue;
    const participant = participantFor(message.author);
    if (!seen.has(participant.key)) seen.set(participant.key, participant);
  }
  return [...seen.values()];
}

function lastUserTimestamp(messages: readonly NormalizedMessage[]): number | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "user") return message.timestamp ?? null;
  }
  return null;
}

function startedBy(messages: readonly NormalizedMessage[]): string | null {
  const first = messages.find((message) => message.role === "user");
  if (first?.role !== "user") return null;
  switch (first.author?.kind) {
    case "user": return first.author.username;
    case "job": return first.author.jobName;
    default: return null;
  }
}

function newest(...timestamps: readonly (number | undefined)[]): number | null {
  const known = timestamps.filter((value): value is number => value !== undefined);
  return known.length === 0 ? null : Math.max(...known);
}

function modelFacts(model: ConversationState["model"] | undefined): ConversationFacts["model"] {
  if (model === undefined) return null;
  if (model === null) return { label: "No model available" };
  return { label: model.name ?? model.id, title: `${model.provider}/${model.id}` };
}

function names(list: readonly string[]): ToolGrant {
  return { kind: "names", names: [...list] };
}

function adminSecurity(conversation: ConversationState, config: PublicConfig | undefined): SecurityFacts {
  const httpTools = names(conversation.effectiveHttpTools);
  const historyTools = names(conversation.effectiveConversationTools);
  const notes = [
    ...(conversation.effectiveHttpTools.length > 0 ? [HTTP_TOOLS_DISCLOSURE] : []),
    ...(conversation.effectiveConversationTools.length > 0 ? [CONVERSATION_HISTORY_DISCLOSURE] : []),
  ];
  if (conversation.securityProfile !== "workspace-sandboxed") {
    return { label: "Unrestricted", profile: "unrestricted", network: null, httpTools, historyTools, notes };
  }
  if (conversation.networkPolicy === "managed-egress") {
    const setId = conversation.effectiveNetworkPolicySetId ?? conversation.networkPolicySetId;
    const setLabel = config?.managedEgress.policySets.find(({ id }) => id === setId)?.label;
    return {
      label: "Sandboxed · Managed egress",
      profile: "sandboxed",
      network: setLabel === undefined ? "Managed egress" : `Managed egress · ${setLabel}`,
      httpTools,
      historyTools,
      notes,
    };
  }
  return {
    label: "Sandboxed · Network isolated",
    profile: "sandboxed",
    network: conversation.networkPolicy === "isolated" ? "Isolated" : "Unavailable",
    httpTools,
    historyTools,
    notes,
  };
}

function userSecurity(conversation: BrowserUserConversation): SecurityFacts {
  const network = conversation.networkPolicy === "managed-egress"
    ? "Managed egress"
    : conversation.networkPolicy === "isolated" ? "Isolated" : "Unavailable";
  return {
    label: conversation.networkPolicy === "managed-egress"
      ? "Sandboxed · Managed egress"
      : conversation.networkPolicy === "isolated" ? "Sandboxed · Network isolated" : "Sandboxed · Network unavailable",
    profile: "sandboxed",
    network,
    httpTools: { kind: "capability", enabled: conversation.capabilities.httpTools },
    historyTools: { kind: "capability", enabled: conversation.capabilities.conversationHistory },
    notes: conversation.disclosures.map((disclosure) => USER_DISCLOSURES[disclosure]),
  };
}

/** Builds the facts for an admin or user projection; needs a live projection, a summary, or both. */
export function conversationFacts(input: ConversationFactsInput): ConversationFacts {
  const { conversation, summary, workspace } = input;
  const id = conversation?.id ?? summary?.id;
  if (id === undefined || (conversation === undefined && summary === undefined)) {
    throw new Error("Conversation facts need a projection or a summary.");
  }
  const messages: readonly NormalizedMessage[] = conversation?.messages ?? [];
  const status: ConversationStatus = conversation?.status ?? summary!.status;
  const active = status === "streaming" || status === "aborting";
  const owner = input.role === "admin" ? input.conversation?.owner ?? input.summary?.owner : undefined;
  const locked = input.role === "admin"
    ? owner?.kind === "scheduled-job"
    : input.conversation?.mutationLocked ?? input.summary?.mutationLocked ?? false;
  const title = (conversation?.title ?? summary?.title ?? "").trim() || "Untitled conversation";

  return {
    id,
    title,
    live: conversation !== undefined,
    status: {
      ring: conversationRingState(status, locked),
      label: conversationStatusLabel(status),
      active,
      locked,
      since: active ? lastUserTimestamp(messages) : null,
      job: owner?.kind === "scheduled-job" ? { jobId: owner.jobId, runId: owner.runId } : null,
    },
    workspace: {
      id: workspace.id,
      name: workspace.name,
      issue: input.role === "user"
        ? null
        : !workspace.available || input.workspaceUnavailable === true
          ? "Unavailable"
          : !workspace.usable ? "Policy blocked" : null,
    },
    location: input.role === "admin" ? input.conversation?.cwd ?? input.summary!.cwd : workspace.name,
    startedBy: startedBy(messages),
    model: modelFacts(conversation?.model),
    context: conversation?.contextUsage ?? null,
    participants: participants(messages),
    security: input.role === "admin"
      ? input.conversation === undefined ? null : adminSecurity(input.conversation, input.config)
      : input.conversation === undefined ? null : userSecurity(input.conversation),
    usage: conversation === undefined ? null : conversationUsage(messages),
    messageCount: conversation === undefined ? summary!.messageCount : messages.length,
    createdAt: conversation?.createdAt ?? summary?.createdAt ?? null,
    updatedAt: newest(conversation?.lastActiveAt, summary?.modifiedAt),
  };
}
