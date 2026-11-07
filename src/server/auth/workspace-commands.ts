import { AppError, ERROR_CODES, toAppError } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";
import type { RoleProjections } from "./projections.js";

export interface WorkspaceCommandResult {
  readonly response: Extract<ServerMessage, { type: "ack" | "workspaces" }>;
  /** The ORIGINAL admin/session check survives commit and final outbound queues. */
  readonly recheck: () => void;
}

export interface WorkspaceCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** The same trusted registry and repository used by admission/authorization. */
  readonly registry: Pick<ConversationRegistry, "hasLiveWorkspace">;
  readonly workspaces: Pick<WorkspaceRepository, "create" | "update" | "delete">;
  readonly projections: Pick<RoleProjections, "workspaces">;
  readonly refreshSearch: (request: { readonly workspaceId?: string }) => void;
  /** Post-commit invalidation ONLY. Regenerate RoleProjections for each current
   * recipient; do not rebroadcast an admin list or inherit requester receipts. */
  readonly onWorkspacesChanged: () => void;
}

/**
 * Standalone guarded CRUD, not mounted by production dispatch. Directory/profile
 * validation remains in the real repository (CRUD is synchronous); its guard is
 * checked inside the write transaction as well as before protected reads. No
 * outer legacy dispatch, nested transaction, directory creation, or role fallback.
 * A committed shared mutation and its invalidations survive requester logout.
 * Create/update return the admin's detached list; delete returns an ack. Neither
 * response is a broadcast: transports independently refresh current role lists.
 */
export class WorkspaceCommandExecutor {
  readonly #options: WorkspaceCommandExecutorOptions;

  constructor(options: WorkspaceCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<WorkspaceCommandResult> {
    const { commands, registry, workspaces, projections, refreshSearch, onWorkspacesChanged } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    const recheck = () => commands.recheck(admission);
    let search: { readonly workspaceId?: string } = {};
    try {
      switch (command.type) {
        case "workspace.create": {
          const { type: _type, requestId: _requestId, ...input } = command;
          workspaces.create(input, { recheck });
          break;
        }
        case "workspace.update": {
          const { type: _type, requestId: _requestId, workspaceId, ...changes } = command;
          const changesPolicy = changes.path !== undefined || changes.securityProfile !== undefined ||
            changes.mounts !== undefined || changes.networkPolicy !== undefined ||
            changes.networkPolicySetId !== undefined || changes.enabledHttpTools !== undefined ||
            changes.conversationToolsEnabled !== undefined;
          const mutationCheck = () => {
            recheck();
            if (changesPolicy && registry.hasLiveWorkspace(workspaceId)) throw new AppError(ERROR_CODES.WORKSPACE_BUSY);
          };
          mutationCheck();
          workspaces.update(workspaceId, changes, { recheck: mutationCheck });
          search = { workspaceId };
          break;
        }
        case "workspace.delete": {
          const mutationCheck = () => {
            recheck();
            if (registry.hasLiveWorkspace(command.workspaceId)) throw new AppError(ERROR_CODES.WORKSPACE_BUSY);
          };
          mutationCheck();
          // Job-reference protection and membership cascade are in the same real
          // SQLite transaction; deletion publishes membership invalidation only
          // after that top-level commit. No unguarded job diagnostic read here.
          workspaces.delete(command.workspaceId, { recheck: mutationCheck });
          break;
        }
        default:
          throw new AppError(ERROR_CODES.INVALID_COMMAND);
      }
    } catch (error) {
      recheck(); // Revocation supersedes validation/database failures too.
      throw toAppError(error);
    }
    // The repository committed. Never skip shared invalidations due to requester
    // revocation, and never let a failed optional observer undo/fail the mutation.
    try { refreshSearch(search); } catch { /* Source of truth already committed. */ }
    try { onWorkspacesChanged(); } catch { /* Independent resync can retry. */ }
    recheck();
    if (command.type === "workspace.delete") {
      const response = Object.freeze({ type: "ack" as const, requestId: command.requestId, command: command.type });
      return Object.freeze({ response, recheck });
    }
    try {
      const snapshot = projections.workspaces(commands.sessionHandle(admission), command.requestId);
      if (snapshot.response.type !== "workspaces") throw new AppError(ERROR_CODES.FORBIDDEN);
      const deliveryCheck = () => { recheck(); snapshot.recheck(); };
      deliveryCheck();
      return Object.freeze({ response: snapshot.response, recheck: deliveryCheck });
    } catch (error) {
      recheck();
      throw toAppError(error);
    }
  }
}
