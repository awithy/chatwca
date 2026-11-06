import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface AbortCommandResult {
  readonly response: Extract<ServerMessage, { type: "ack" }>;
  /** Preserve this ORIGINAL receipt through final-delivery queues. */
  recheck(): void;
}

export interface AbortCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted registry used by authorization, admission and the job runner. */
  readonly registry: Pick<ConversationRegistry, "get" | "abort">;
}

/**
 * Guarded conversation.abort ONLY, not mounted by production dispatch. No new
 * grant or legacy fallback. Ordinary users cannot control job-owned runs; admin
 * cancellation uses the registry's existing job-abort notification, which the
 * process-owned runner consumes to stop the exact owning run as well as Pi.
 *
 * Once admitted, cancellation (including sandbox worker replacement and shared
 * lifecycle publication) finishes despite requester revocation. Never attach
 * request checks to shared cancellation work. Only completion/ack is scoped to
 * the original request. Callers still own authorized events and resynchronization.
 */
export class AbortCommandExecutor {
  readonly #options: AbortCommandExecutorOptions;

  constructor(options: AbortCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<AbortCommandResult> {
    const { commands, registry } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.abort") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const record = registry.get(command.conversationId);
    if (!record || record.workspaceId !== admission.workspaceId) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    const session = record.session;
    const sessionFile = record.sessionFile;
    const recheck = () => {
      commands.recheck(admission);
      if (registry.get(command.conversationId) !== record || record.id !== command.conversationId ||
        record.session !== session || record.sessionFile !== sessionFile) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
    };
    recheck();
    try {
      await registry.abort(command.conversationId, { recheck });
      recheck();
      return Object.freeze({
        response: Object.freeze({ type: "ack" as const, requestId: command.requestId, command: command.type }),
        recheck,
      });
    } catch (error) {
      recheck(); // Stale original access supersedes successful AND failed waits.
      throw error;
    }
  }
}
