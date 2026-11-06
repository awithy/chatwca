import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import type { ConversationRecord, ConversationRegistry } from "../conversation-registry.js";
import type { SessionHistory } from "../session-history.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface RewindCommandResult {
  readonly response: Extract<ServerMessage, { type: "state" }>;
  readonly affectedWorkspaceId: string;
  readonly history: readonly ConversationSummary[];
  /** Preserve for response AND request-derived history/search refresh delivery. */
  recheck(): void;
}

export interface RewindCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted services used by admission and ownership resolution. */
  readonly registry: Pick<ConversationRegistry, "get" | "fork" | "close">;
  readonly history: Pick<SessionHistory, "resolve" | "delete">;
  readonly workspaces: Pick<WorkspaceRepository, "requireAvailable">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/**
 * conversation.rewind ONLY, not production-mounted. Fork first, then guarded
 * close and canonical source deletion. There is deliberately no rollback of
 * committed shared work: a failure may leave both histories, or a closed source.
 * Never reacquire authorization after IO or cancel a fork for a stale requester.
 * Role projection, shared-event audiences, resync and attribution remain caller
 * integration work. Raw guardless registry/history APIs are trusted internal APIs.
 */
export class RewindCommandExecutor {
  readonly #options: RewindCommandExecutorOptions;

  constructor(options: RewindCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<RewindCommandResult> {
    const { commands, registry, history, workspaces } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "conversation.rewind") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const policy = commands.runtimePolicy(admission);
    const originalWorkspaceCheck = commands.rewindWorkspaceRecheck(admission);
    const source = registry.get(command.conversationId);
    if (!source || source.workspaceId !== admission.workspaceId) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    const sourceSession = source.session;
    const sourceFile = source.sessionFile;
    let closed = false;
    let absenceCheck: (() => void) | undefined;
    let forkRecord: ConversationRecord | undefined;
    let forkIdentityCheck: (() => void) | undefined;
    const recheck = () => {
      if (closed) {
        originalWorkspaceCheck();
        if (!absenceCheck) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
        absenceCheck();
      } else commands.recheck(admission);
      if (source.id !== command.conversationId || source.session !== sourceSession || source.sessionFile !== sourceFile ||
        (closed ? registry.get(command.conversationId) !== undefined : registry.get(command.conversationId) !== source)) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      forkIdentityCheck?.();
    };
    recheck();
    try {
      const workspace = workspaces.requireAvailable(source.workspaceId);
      recheck();
      // Prove that the exact original live file is deletable via scoped history
      // before creating a fork. A cached ID or another canonical file is not enough.
      const original = await history.resolve(workspace, source.id, { recheck });
      recheck();
      if (original.summary.sessionFile !== sourceFile) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      const fork = await registry.fork(source.id, command.entryId, policy, {
        recheck,
        registered: (record) => {
          if (forkRecord !== undefined || record.workspaceId !== admission.workspaceId || record.id === command.conversationId) {
            throw new AppError(ERROR_CODES.ACCESS_CHANGED);
          }
          forkRecord = record;
          const id = record.id;
          const session = record.session;
          const file = record.sessionFile;
          forkIdentityCheck = () => {
            if (registry.get(id) !== record || record.id !== id || record.session !== session || record.sessionFile !== file) {
              throw new AppError(ERROR_CODES.ACCESS_CHANGED);
            }
          };
          recheck();
        },
      });
      recheck();
      if (!forkRecord || fork.conversation.id !== forkRecord.id || fork.conversation.workspaceId !== workspace.id) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      await registry.close(command.conversationId, {
        recheck,
        closed: (recheckIdentity) => {
          if (closed || typeof recheckIdentity !== "function") throw new AppError(ERROR_CODES.ACCESS_CHANGED);
          // Exact registry-owned live -> absent commit, not a post-IO grant.
          absenceCheck = recheckIdentity;
          closed = true;
          recheck();
        },
      });
      recheck();
      if (!closed) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      const conversations = await history.delete(workspace, command.conversationId, {
        recheck, expectedSessionFile: sourceFile,
      });
      recheck();
      const result = structuredClone({
        response: { type: "state" as const, requestId: command.requestId, conversation: fork.conversation, editorText: fork.editorText },
        affectedWorkspaceId: workspace.id,
        history: conversations,
      });
      freeze(result);
      recheck();
      return Object.freeze({ ...result, recheck });
    } catch (error) {
      recheck(); // Revocation supersedes failed waits too; shared work stays shared.
      throw error;
    }
  }
}
