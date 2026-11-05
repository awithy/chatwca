import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface LiveCommandResult {
  readonly response: Extract<ServerMessage, { type: "state" }>;
  readonly affectedWorkspaceId?: string;
  /** Retain the ORIGINAL request check through response/refresh delivery queues. */
  recheck(): void;
}

export interface LiveCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted registry used by authorization and command admission. */
  readonly registry: Pick<ConversationRegistry, "get" | "getState" | "rename">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/**
 * Guarded live state/rename ONLY; deliberately not mounted by production dispatch.
 * No fallback to the legacy dispatcher. Creation/open/fork/rewind/close need an
 * explicit registry-transition executor; prompts also need persistent attribution.
 * This is execution, not transport: callers still own role-safe serialization,
 * authorized subscriptions, refresh/search invalidation and final-delivery checks.
 */
export class LiveCommandExecutor {
  readonly #options: LiveCommandExecutorOptions;

  constructor(options: LiveCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<LiveCommandResult> {
    const { commands, registry } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.state" && command.type !== "conversation.rename") {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    const record = registry.get(command.conversationId);
    if (!record) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    const session = record.session;
    const sessionFile = record.sessionFile;
    const recheck = () => {
      commands.recheck(admission);
      // Keep exact Pi identity checks through FINAL delivery as well as inner IO.
      // A same-record session replacement is not authority to deliver old state.
      if (registry.get(command.conversationId) !== record || record.session !== session || record.sessionFile !== sessionFile) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
    };
    recheck();
    try {
      const conversation = command.type === "conversation.state"
        ? await registry.getState(command.conversationId, { recheck })
        : await registry.rename(command.conversationId, command.title, { recheck });
      recheck();
      if (conversation.id !== command.conversationId || conversation.workspaceId !== admission.workspaceId) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      const result = structuredClone({
        response: { type: "state" as const, requestId: command.requestId, conversation },
        ...(command.type === "conversation.rename" ? { affectedWorkspaceId: conversation.workspaceId } : {}),
      });
      freeze(result);
      recheck();
      return Object.freeze({ ...result, recheck });
    } catch (error) {
      recheck(); // Stale access supersedes IO failures, not just successful reads.
      throw error;
    }
  }
}
