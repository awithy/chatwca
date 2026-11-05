import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRecord, ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface CreateCommandResult {
  readonly response: Extract<ServerMessage, { type: "state" }>;
  readonly affectedWorkspaceId: string;
  /** Preserve the ORIGINAL request and committed identity through final delivery. */
  recheck(): void;
}

export interface CreateCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted registry used by authorization and admission. */
  readonly registry: Pick<ConversationRegistry, "create" | "get" | "getState">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/**
 * Guarded conversation.create ONLY, not mounted by production dispatch. No fresh
 * post-IO grant replaces original admission. Uncommitted candidates are disposed;
 * committed runtimes remain shared work even if request completion is suppressed.
 * Transport still owns role-safe views, subscriptions, refresh/search invalidation
 * and authorized delivery. Open/fork/rewind and prompt attribution remain separate.
 */
export class CreateCommandExecutor {
  readonly #options: CreateCommandExecutorOptions;

  constructor(options: CreateCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<CreateCommandResult> {
    const { commands, registry } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.create") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const policy = commands.runtimePolicy(admission);
    let record: ConversationRecord | undefined;
    let identityCheck: (() => void) | undefined;
    const recheck = () => { commands.recheck(admission); identityCheck?.(); };
    try {
      const created = await registry.create(policy, {
        recheck,
        registered: (committed) => {
          if (record !== undefined || committed.workspaceId !== command.workspaceId) {
            throw new AppError(ERROR_CODES.ACCESS_CHANGED);
          }
          record = committed;
          const id = committed.id;
          const session = committed.session;
          const sessionFile = committed.sessionFile;
          identityCheck = () => {
            if (registry.get(id) !== committed || committed.id !== id || committed.session !== session || committed.sessionFile !== sessionFile) {
              throw new AppError(ERROR_CODES.ACCESS_CHANGED);
            }
          };
          recheck();
        },
      });
      recheck();
      if (record === undefined || created !== record) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      const conversation = await registry.getState(record.id, { recheck });
      recheck();
      if (conversation.id !== record.id || conversation.workspaceId !== command.workspaceId) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      const result = structuredClone({
        response: { type: "state" as const, requestId: command.requestId, conversation },
        affectedWorkspaceId: command.workspaceId,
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
