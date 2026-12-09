import { type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import { AppError, ERROR_CODES } from "../../shared/errors.js";
import {
  RoleConfigResponseSchema,
  ConversationEventSchema,
  HistoryMessageSchema,
  RecentHistoryMessageSchema,
  StateMessageSchema,
  UserHistoryMessageSchema,
  UserRecentHistoryMessageSchema,
  UserStateMessageSchema,
  UserConversationEventSchema,
  MessageAuthorSchema,
  type ConversationEvent,
  type ConversationSummary,
  type HistoryMessage,
  type RecentHistoryMessage,
  type UserConversationSummary,
  type UserRecentHistoryMessage,
  type StateMessage,
  type UserHistoryMessage,
  type UserStateMessage,
  type NormalizedMessage,
  type QueueState,
  UserWorkspacesMessageSchema,
  WorkspacesMessageSchema,
  type PublicConfig,
  type RoleConfigResponse,
  type UserWorkspaceSummary,
  type UserWorkspacesMessage,
  type WorkspacesMessage,
} from "../../shared/protocol.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import type { AuthorizationService } from "./authorization.js";

export interface AuthorizedProjection<T> {
  readonly response: T;
  /** Invoke immediately before HTTP delivery or pass to AuthorizedOutbound. */
  readonly recheck: () => void;
}

export interface RoleProjectionsOptions {
  readonly authorization: AuthorizationService;
  readonly workspaces: Pick<WorkspaceRepository, "get">;
  /** Parent-owned public settings only. Never pass raw process configuration. */
  readonly config: () => PublicConfig;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/** Detach all nested values; never return live settings or repository objects. */
function snapshot<T extends TSchema>(schema: T, value: unknown): Static<T> {
  try {
    const copy: unknown = JSON.parse(JSON.stringify(value));
    if (!Value.Check(schema, copy)) throw new Error();
    freeze(copy);
    return copy;
  } catch {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }
}

function synchronousCheck(recheck: () => void): void {
  const result: unknown = recheck();
  if (result !== undefined) {
    if (result instanceof Promise) void result.catch(() => undefined);
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }
}

function author(value: unknown) {
  return Value.Check(MessageAuthorSchema, value) ? value : { kind: "unknown" as const };
}

// The surrounding closed schema rejects nested extensions. Do not recursively
// strip transcript/tool arguments: those are shared historical conversation data.
function message(value: NormalizedMessage): NormalizedMessage {
  return value.role === "user" ? { ...value, author: author(value.author) } : value;
}
/** Explicit allowlist: no session files, CWDs or job owners. */
function userSummary(item: ConversationSummary): UserConversationSummary {
  return {
    id: item.id, workspaceId: item.workspaceId, title: item.title,
    ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
    modifiedAt: item.modifiedAt, messageCount: item.messageCount, status: item.status,
    runnable: item.runnable, mutationLocked: item.owner !== undefined,
  };
}
function queue(value: QueueState): QueueState {
  const prompt = (item: QueueState["steering"][number]) => ({ ...item, author: author(item.author) });
  return { steering: value.steering.map(prompt), followUp: value.followUp.map(prompt) };
}

/**
 * Production role-safe browser views. A session handle from
 * AuthTransport is required; neither role nor workspace scope is client input.
 * User views are explicit allowlists, not full objects with fields deleted.
 * Every list, including an empty list, keeps its original collection receipt.
 */
export class RoleProjections {
  readonly #authorization: AuthorizationService;
  readonly #workspaces: Pick<WorkspaceRepository, "get">;
  readonly #config: () => PublicConfig;

  constructor(options: RoleProjectionsOptions) {
    this.#authorization = options.authorization;
    this.#workspaces = options.workspaces;
    this.#config = options.config;
  }

  /** Adapt an executor result, retaining its ORIGINAL post-transition check.
   * This method does not authorize an earlier read or reacquire its receipt. */
  state(sessionId: string, source: AuthorizedProjection<StateMessage>): AuthorizedProjection<StateMessage | UserStateMessage> {
    const originalRecheck = source.recheck;
    synchronousCheck(originalRecheck);
    const state = source.response.conversation;
    const access = this.#authorization.requireWorkspaceAccess(sessionId, state.workspaceId);
    const recheck = () => { synchronousCheck(originalRecheck); this.#authorization.recheck(access); };
    try {
      const correlation = source.response.requestId === undefined ? {} : { requestId: source.response.requestId };
      const editor = source.response.editorText === undefined ? {} : { editorText: source.response.editorText };
      const messages = state.messages.map(message);
      const pending = queue(state.queue);
      let response: StateMessage | UserStateMessage;
      if (access.principal.role === "admin") {
        response = snapshot(StateMessageSchema, { ...source.response, conversation: { ...state, messages, queue: pending } });
      } else {
        response = snapshot(UserStateMessageSchema, { type: "user.state", ...correlation, ...editor, conversation: {
          id: state.id, workspaceId: state.workspaceId, title: state.title, model: state.model,
          status: state.status, createdAt: state.createdAt, lastActiveAt: state.lastActiveAt,
          revision: state.revision, durable: state.durable, contextUsage: state.contextUsage,
          messages, queue: pending, mutationLocked: state.owner !== undefined,
          securityProfile: state.securityProfile, networkPolicy: state.networkPolicy,
          capabilities: { httpTools: state.effectiveHttpTools.length > 0, conversationHistory: state.effectiveConversationTools.length > 0 },
          disclosures: ["remote_provider_execution", "administrator_data_grants",
            ...(state.networkPolicy === "managed-egress" ? ["managed_egress" as const] : [])],
        } });
      }
      recheck();
      return Object.freeze({ response, recheck });
    } catch {
      recheck();
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
  }

  /** Empty histories retain the original workspace/collection receipt too. */
  history(sessionId: string, source: AuthorizedProjection<HistoryMessage>): AuthorizedProjection<HistoryMessage | UserHistoryMessage> {
    const originalRecheck = source.recheck;
    synchronousCheck(originalRecheck);
    const input = source.response;
    const access = this.#authorization.requireWorkspaceAccess(sessionId, input.workspaceId);
    const recheck = () => { synchronousCheck(originalRecheck); this.#authorization.recheck(access); };
    try {
      if (input.conversations.some((item) => item.workspaceId !== access.workspaceId)) throw new Error();
      const response = access.principal.role === "admin" ? snapshot(HistoryMessageSchema, input) : snapshot(UserHistoryMessageSchema, {
        type: "user.history", workspaceId: input.workspaceId,
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
        conversations: input.conversations.map(userSummary),
      });
      recheck();
      return Object.freeze({ response, recheck });
    } catch {
      recheck();
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
  }

  /**
   * Cross-workspace Recent view. Every workspace named by the listing is admitted
   * again for THIS session and kept with the original executor check; a summary
   * outside the counted set, or a duplicated count, fails closed.
   */
  recent(sessionId: string, source: AuthorizedProjection<RecentHistoryMessage>): AuthorizedProjection<RecentHistoryMessage | UserRecentHistoryMessage> {
    const originalRecheck = source.recheck;
    synchronousCheck(originalRecheck);
    const input = source.response;
    const principal = this.#authorization.requirePrincipal(sessionId);
    const workspaceIds = input.counts.map((count) => count.workspaceId);
    const accesses = workspaceIds.map((id) => this.#authorization.requireWorkspaceAccess(sessionId, id));
    const recheck = () => {
      synchronousCheck(originalRecheck);
      for (const access of accesses) this.#authorization.recheck(access);
    };
    try {
      const listed = new Set(workspaceIds);
      if (listed.size !== workspaceIds.length ||
        accesses.some((access) => access.principal.role !== principal.role) ||
        input.conversations.some((item) => !listed.has(item.workspaceId))) throw new Error();
      const correlation = input.requestId === undefined ? {} : { requestId: input.requestId };
      const response = principal.role === "admin" ? snapshot(RecentHistoryMessageSchema, input) : snapshot(UserRecentHistoryMessageSchema, {
        type: "user.history.recent", ...correlation,
        conversations: input.conversations.map(userSummary),
        counts: input.counts.map((count) => ({ workspaceId: count.workspaceId, conversations: count.conversations })),
      });
      recheck();
      return Object.freeze({ response, recheck });
    } catch {
      recheck();
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
  }

  /** Independent shared events authorize each current recipient, not the submitter.
   * Request-derived state/history must use the methods above with original checks. */
  event(sessionId: string, input: ConversationEvent): AuthorizedProjection<ConversationEvent> {
    const access = this.#authorization.requireWorkspaceAccess(sessionId, input.workspaceId);
    const recheck = () => this.#authorization.recheck(access);
    try {
      let event: ConversationEvent;
      switch (input.type) {
        case "message.started":
          event = { ...input, payload: { ...input.payload, message: message(input.payload.message) } };
          break;
        case "message.completed":
          event = { ...input, payload: { ...input.payload, message: message(input.payload.message) } };
          break;
        case "conversation.queue":
          event = { ...input, payload: queue(input.payload) };
          break;
        case "message.delta":
        case "tool.started":
        case "tool.updated":
        case "tool.completed":
        case "conversation.status":
        case "conversation.metadata":
        case "conversation.notice":
        case "network.blocked":
          event = input;
          break;
        default: throw new Error();
      }
      const response = snapshot(access.principal.role === "admin" ? ConversationEventSchema : UserConversationEventSchema, event);
      recheck();
      return Object.freeze({ response, recheck });
    } catch {
      recheck();
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
  }

  config(sessionId: string): AuthorizedProjection<RoleConfigResponse> {
    const principal = this.#authorization.requirePrincipal(sessionId);
    const recheck = () => {
      const current = this.#authorization.requirePrincipal(sessionId);
      if (current !== principal) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    };
    let response: RoleConfigResponse;
    try {
      const source = this.#config();
      // Do not serialize the full source for users, even temporarily. Nested
      // search fields are selected individually too; no aggregate diagnostics.
      const config = principal.role === "admin" ? source : {
        maxImages: source.maxImages,
        maxImageBytes: source.maxImageBytes,
        maxTotalImageBytes: source.maxTotalImageBytes,
        ...(source.search === undefined ? {} : { search: {
          mode: source.search.mode,
          available: source.search.available,
          state: source.search.state,
          rerankAvailable: source.search.rerankAvailable,
        } }),
        disclosures: ["remote_provider_execution", "administrator_data_grants"],
      };
      response = snapshot(RoleConfigResponseSchema, { role: principal.role, config });
    } catch {
      recheck();
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    recheck();
    return Object.freeze({ response, recheck });
  }

  workspaces(sessionId: string, requestId?: string): AuthorizedProjection<WorkspacesMessage | UserWorkspacesMessage> {
    const access = this.#authorization.requireWorkspaceListAccess(sessionId);
    const recheck = () => this.#authorization.recheckWorkspaceList(access);
    const summaries = access.workspaceIds.map((id) => {
      const summary = this.#workspaces.get(id);
      if (summary.id !== id) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      return summary;
    });
    const correlation = requestId === undefined ? {} : { requestId };
    let response: WorkspacesMessage | UserWorkspacesMessage;
    if (access.principal.role === "admin") {
      response = snapshot(WorkspacesMessageSchema, { type: "workspaces", ...correlation, workspaces: summaries });
    } else {
      const workspaces: UserWorkspaceSummary[] = summaries.map((summary) => {
        if (summary.effectiveSecurityProfile !== "workspace-sandboxed" || !summary.usable) {
          throw new AppError(ERROR_CODES.ACCESS_CHANGED);
        }
        return {
          id: summary.id,
          name: summary.name,
          available: summary.available,
          usable: summary.usable,
          securityProfile: "workspace-sandboxed",
          networkPolicy: summary.effectiveNetworkPolicy,
          capabilities: {
            httpTools: summary.effectiveHttpTools.length > 0,
            conversationHistory: summary.effectiveConversationTools.length > 0,
          },
          disclosures: ["remote_provider_execution", "administrator_data_grants",
            ...(summary.effectiveNetworkPolicy === "managed-egress" ? ["managed_egress" as const] : [])],
        };
      });
      response = snapshot(UserWorkspacesMessageSchema, { type: "user.workspaces", ...correlation, workspaces });
    }
    recheck();
    return Object.freeze({ response, recheck });
  }
}
