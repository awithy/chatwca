import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface CloseCommandResult {
  readonly response: Extract<ServerMessage, { type: "ack" }>;
  readonly affectedWorkspaceId: string;
  /** Preserve this ORIGINAL receipt for ack and history/search-refresh delivery. */
  recheck(): void;
}

export interface CloseCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted registry used by authorization and admission. */
  readonly registry: Pick<ConversationRegistry, "get" | "close">;
}

/**
 * Guarded close ONLY, not mounted by production dispatch. Explicitly handles the
 * live -> absent registry transition without acquiring a new workspace grant.
 * Once teardown is admitted it is shared cleanup: revocation suppresses request
 * completion/refresh/delivery, not resource disposal or shared lifecycle events.
 * Callers still own authorized subscriptions, role-safe payloads and delivery.
 */
export class CloseCommandExecutor {
  readonly #options: CloseCommandExecutorOptions;

  constructor(options: CloseCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<CloseCommandResult> {
    const { commands, registry } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.close") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const originalWorkspaceCheck = commands.closeWorkspaceRecheck(admission);
    const record = registry.get(command.conversationId);
    if (!record || record.workspaceId !== admission.workspaceId) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    const session = record.session;
    const sessionFile = record.sessionFile;
    let closed = false;
    let closedIdentityCheck: (() => void) | undefined;
    const recheck = () => {
      if (closed) {
        originalWorkspaceCheck();
        if (!closedIdentityCheck) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
        closedIdentityCheck();
      } else commands.recheck(admission);
      if (record.id !== command.conversationId || record.session !== session || record.sessionFile !== sessionFile ||
        (closed ? registry.get(command.conversationId) !== undefined : registry.get(command.conversationId) !== record)) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
    };
    recheck();
    try {
      await registry.close(command.conversationId, {
        recheck,
        closed: (recheckIdentity) => {
          if (closed || typeof recheckIdentity !== "function") throw new AppError(ERROR_CODES.ACCESS_CHANGED);
          // The trusted registry invokes this synchronously AFTER removing the
          // exact record and BEFORE its guarded history refresh. Not on admission.
          closedIdentityCheck = recheckIdentity;
          closed = true;
          recheck();
        },
      });
      recheck();
      if (!closed) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      return Object.freeze({
        response: Object.freeze({ type: "ack" as const, requestId: command.requestId, command: command.type }),
        affectedWorkspaceId: record.workspaceId,
        recheck,
      });
    } catch (error) {
      recheck(); // Logout/revocation supersedes both successful and failed waits.
      throw error;
    }
  }
}
