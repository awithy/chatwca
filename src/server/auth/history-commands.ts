import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type {
  ConversationSummary,
  RecentHistoryMessage,
  ServerMessage,
  WorkspaceConversationCount,
} from "../../shared/protocol.js";
import type { SessionHistory } from "../session-history.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import type { AuthorizationService } from "./authorization.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface HistoryCommandResult {
  readonly response: Extract<ServerMessage, { type: "history" | "ack" }>;
  readonly affectedWorkspaceId?: string;
  readonly history?: readonly ConversationSummary[];
  /** Preserve this ORIGINAL receipt through every response/broadcast delivery queue. */
  recheck(): void;
}

export interface HistoryCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted services used by command admission and authorization. */
  readonly workspaces: Pick<WorkspaceRepository, "requireAvailable">;
  readonly history: Pick<SessionHistory, "list" | "delete">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/**
 * Bounded authorized executor for history.list and conversation.delete ONLY.
 * Not mounted by production dispatch. Unsupported commands fail closed, never
 * fall through to the legacy dispatcher. No session/principal can be supplied
 * here: execution requires an authentic CommandAuthorization receipt.
 *
 * Admission alone cannot protect deletion's asynchronous fresh-list/unlink gap.
 * Pass the original receipt into SessionHistory so its inner IO/mutation checks
 * also observe logout, revoke/regrant, sandbox/policy and registry changes.
 */
export class HistoryCommandExecutor {
  readonly #options: HistoryCommandExecutorOptions;

  constructor(options: HistoryCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<HistoryCommandResult> {
    const { commands, workspaces, history } = this.#options;
    const recheck = () => commands.recheck(admission);
    recheck(); // Includes socket-queue waits; never execute the caller's old JSON.
    const command = admission.command;
    if (command.type !== "history.list" && command.type !== "conversation.delete") {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    const workspace = workspaces.requireAvailable(command.workspaceId);
    recheck();
    let result: Omit<HistoryCommandResult, "recheck">;
    try {
      if (command.type === "history.list") {
        const conversations = await history.list(workspace, { recheck });
        recheck();
        result = { response: {
          type: "history", requestId: command.requestId, workspaceId: workspace.id,
          conversations: [...conversations],
        } };
      } else {
        const expectedSessionFile = commands.persistedSessionFile(admission);
        const conversations = await history.delete(workspace, command.conversationId, {
          recheck, ...(expectedSessionFile === undefined ? {} : { expectedSessionFile }),
        });
        recheck();
        result = {
          response: { type: "ack", requestId: command.requestId, command: command.type },
          affectedWorkspaceId: workspace.id, history: conversations,
        };
      }
    } catch (error) {
      // Stale grants supersede IO errors too; do not serialize an old failure.
      recheck();
      throw error;
    }
    // Detached results cannot be changed through SessionHistory.latest() or by
    // later producer mutations while waiting for outbound delivery.
    const response = structuredClone(result);
    freeze(response);
    recheck();
    return Object.freeze({ ...response, recheck });
  }
}

export interface RecentHistoryResult {
  readonly response: RecentHistoryMessage;
  /** Original admission plus every listed workspace's receipt; preserve through delivery. */
  recheck(): void;
}

export interface RecentHistoryExecutorOptions {
  readonly commands: CommandAuthorization;
  readonly authorization: Pick<AuthorizationService, "requireWorkspaceAccess" | "recheck">;
  readonly workspaces: Pick<WorkspaceRepository, "requireAvailable">;
  readonly history: Pick<SessionHistory, "list">;
}

function compareRecent(left: ConversationSummary, right: ConversationSummary): number {
  return right.modifiedAt - left.modifiedAt ||
    left.id.localeCompare(right.id) ||
    left.workspaceId.localeCompare(right.workspaceId);
}

/**
 * Bounded executor for history.recent ONLY. The listing covers the complete
 * accessible set captured by admission (never client-selected workspaces). Each
 * workspace is admitted again and listed through the same scoped SessionHistory
 * path as history.list, under a guard combining the original admission and that
 * workspace's receipt. Unavailable workspaces and listing failures are skipped
 * silently, unless a recheck shows that authority changed, which fails the whole
 * request. The result is admin-shaped; RoleProjections.recent selects the view.
 */
export class RecentHistoryExecutor {
  readonly #options: RecentHistoryExecutorOptions;

  constructor(options: RecentHistoryExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<RecentHistoryResult> {
    const { commands, authorization, workspaces, history } = this.#options;
    const original = () => commands.recheck(admission);
    original();
    const command = admission.command;
    if (command.type !== "history.recent") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const sessionId = commands.sessionHandle(admission);
    const workspaceIds = commands.recentWorkspaceIds(admission);
    const accesses: ReturnType<AuthorizationService["requireWorkspaceAccess"]>[] = [];
    const recheck = () => {
      original();
      for (const access of accesses) authorization.recheck(access);
    };

    const listings = await Promise.all(workspaceIds.map(async (workspaceId) => {
      original();
      let workspace;
      try {
        workspace = workspaces.requireAvailable(workspaceId);
      } catch {
        recheck();
        return undefined;
      }
      const access = authorization.requireWorkspaceAccess(sessionId, workspaceId);
      const scoped = () => { original(); authorization.recheck(access); };
      try {
        const conversations = await history.list(workspace, { recheck: scoped });
        scoped();
        if (conversations.some((item) => item.workspaceId !== workspaceId)) return undefined;
        accesses.push(access);
        return { workspaceId, conversations };
      } catch {
        // Authority changes supersede IO failures; other failures skip this workspace.
        scoped();
        return undefined;
      }
    }));
    recheck();

    const counts: WorkspaceConversationCount[] = [];
    const conversations: ConversationSummary[] = [];
    for (const listing of listings) {
      if (listing === undefined) continue;
      counts.push({ workspaceId: listing.workspaceId, conversations: listing.conversations.length });
      conversations.push(...listing.conversations);
    }
    conversations.sort(compareRecent);
    const response: RecentHistoryMessage = structuredClone({
      type: "history.recent", requestId: command.requestId,
      conversations: conversations.slice(0, command.limit), counts,
    });
    freeze(response);
    recheck();
    return Object.freeze({ response, recheck });
  }
}
