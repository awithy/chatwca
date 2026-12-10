import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type {
  ConversationSummary,
  RecentHistoryMessage,
  ServerMessage,
} from "../../shared/protocol.js";
import type { SessionHistory } from "../session-history.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import type { RecentConversationIndex } from "../recent-index.js";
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
  readonly workspaces: Pick<WorkspaceRepository, "requireAvailable">;
  readonly recent: Pick<RecentConversationIndex, "list">;
}

/** Read the summary index, never Pi history. The original authorization still
 * gates delivery; the index is not an authority for any session operation. */
export class RecentHistoryExecutor {
  readonly #options: RecentHistoryExecutorOptions;

  constructor(options: RecentHistoryExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<RecentHistoryResult> {
    const { commands, workspaces, recent } = this.#options;
    const recheck = () => commands.recheck(admission);
    recheck();
    const command = admission.command;
    if (command.type !== "history.recent") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const workspaceIds = commands.recentWorkspaceIds(admission).filter((workspaceId) => {
      try { workspaces.requireAvailable(workspaceId); return true; }
      catch { return false; }
    });
    recheck();
    let listing: ReturnType<RecentConversationIndex["list"]>;
    try {
      listing = recent.list(workspaceIds, command.limit);
    } catch (error) {
      recheck();
      throw error;
    }
    const allowed = new Set(workspaceIds);
    if (listing.counts.some((item) => !allowed.has(item.workspaceId)) ||
        listing.conversations.some((item) => !allowed.has(item.workspaceId))) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    const response: RecentHistoryMessage = structuredClone({
      type: "history.recent", requestId: command.requestId, ...listing,
    });
    freeze(response);
    recheck();
    return Object.freeze({ response, recheck });
  }
}
