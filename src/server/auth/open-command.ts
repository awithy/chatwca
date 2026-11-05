import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRecord, ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface OpenCommandResult {
  readonly response: Extract<ServerMessage, { type: "state" }>;
  readonly affectedWorkspaceId: string;
  /** Retain original access generation AND exact live identity until final send. */
  recheck(): void;
}

export interface OpenCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted registry used for admission/ownership resolution. */
  readonly registry: Pick<ConversationRegistry, "open" | "get" | "getState">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/**
 * conversation.open ONLY; not production-mounted. Live opens retain their original
 * conversation receipt. Persisted opens retire only its absence check at the exact
 * registry-owned commit, retaining original workspace/runtime/session generations.
 * No post-IO grant or legacy dispatch fallback. Committed work remains shared.
 * Transport still owns role projections, subscriptions, refresh and final delivery.
 */
export class OpenCommandExecutor {
  readonly #options: OpenCommandExecutorOptions;

  constructor(options: OpenCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<OpenCommandResult> {
    const { commands, registry } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.open") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const policy = commands.runtimePolicy(admission);
    const sessionFile = commands.persistedSessionFile(admission);
    let record = registry.get(command.conversationId);
    let committed = false;
    const originalWorkspaceCheck = sessionFile === undefined ? undefined : commands.openWorkspaceRecheck(admission);
    let identityCheck: (() => void) | undefined;
    const recheck = () => {
      if (committed) originalWorkspaceCheck!();
      else commands.recheck(admission);
      identityCheck?.();
    };
    const pin = (opened: ConversationRecord) => {
      if (opened.id !== command.conversationId || opened.workspaceId !== command.workspaceId ||
        (sessionFile !== undefined && opened.sessionFile !== sessionFile)) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      record = opened;
      const session = opened.session;
      const file = opened.sessionFile;
      identityCheck = () => {
        if (registry.get(command.conversationId) !== opened || opened.id !== command.conversationId ||
          opened.session !== session || opened.sessionFile !== file) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      };
    };
    try {
      if (sessionFile === undefined) {
        if (!record) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
        pin(record);
      } else {
        const opened = await registry.open(policy, sessionFile, {
          conversationId: command.conversationId,
          recheck,
          registered: (opened) => {
            if (committed) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
            pin(opened); // Pin before shared registration observers can replace it.
            committed = true;
            recheck();
          },
        });
        recheck();
        if (!committed || opened !== record) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      recheck();
      const conversation = await registry.getState(command.conversationId, { recheck });
      recheck();
      if (conversation.id !== command.conversationId || conversation.workspaceId !== command.workspaceId) {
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
