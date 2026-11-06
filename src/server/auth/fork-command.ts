import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRecord, ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface ForkCommandResult {
  readonly response: Extract<ServerMessage, { type: "state" }>;
  readonly affectedWorkspaceId: string;
  /** Preserve original source access AND exact fork identity through final delivery. */
  recheck(): void;
}

export interface ForkCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted registry used by admission and ownership resolution. */
  readonly registry: Pick<ConversationRegistry, "fork" | "get">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/**
 * conversation.fork ONLY, not production-mounted. Source identity never transitions;
 * retain its full original admission and pin the fork at exact shared registration.
 * No fresh grant/legacy fallback. Committed forks survive requester revocation.
 * Transport still owns role projections, subscriptions, refresh and final delivery.
 * Attribution metadata preservation is a separate pinned-SDK implementation step.
 */
export class ForkCommandExecutor {
  readonly #options: ForkCommandExecutorOptions;

  constructor(options: ForkCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<ForkCommandResult> {
    const { commands, registry } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.fork") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const policy = commands.runtimePolicy(admission);
    let record: ConversationRecord | undefined;
    let identityCheck: (() => void) | undefined;
    const recheck = () => { commands.recheck(admission); identityCheck?.(); };
    try {
      const fork = await registry.fork(command.conversationId, command.entryId, policy, {
        recheck,
        registered: (committed) => {
          if (record !== undefined || committed.workspaceId !== admission.workspaceId || committed.id === command.conversationId) {
            throw new AppError(ERROR_CODES.ACCESS_CHANGED);
          }
          record = committed;
          const id = committed.id;
          const session = committed.session;
          const file = committed.sessionFile;
          identityCheck = () => {
            if (registry.get(id) !== committed || committed.id !== id || committed.session !== session || committed.sessionFile !== file) {
              throw new AppError(ERROR_CODES.ACCESS_CHANGED);
            }
          };
          recheck();
        },
      });
      recheck();
      if (record === undefined || fork.conversation.id !== record.id || fork.conversation.workspaceId !== admission.workspaceId) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      const result = structuredClone({
        response: { type: "state" as const, requestId: command.requestId, conversation: fork.conversation, editorText: fork.editorText },
        affectedWorkspaceId: record.workspaceId,
      });
      freeze(result);
      recheck();
      return Object.freeze({ ...result, recheck });
    } catch (error) {
      recheck();
      throw error;
    }
  }
}
