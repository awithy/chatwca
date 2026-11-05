import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { WorkspaceMembersMessage } from "../../shared/protocol.js";
import type { AuthorizationService } from "./authorization.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface MembershipCommandResult {
  readonly response: WorkspaceMembersMessage;
  /** Keep both ORIGINAL command and membership-snapshot checks through delivery. */
  readonly recheck: () => void;
}

export interface MembershipCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  /** Same trusted policy service used by command admission. */
  readonly authorization: AuthorizationService;
}

/**
 * Admin membership list/replace ONLY. Not mounted by production dispatch.
 * No absent-service fallback, client principal, or direct repository mutation.
 * Assignment still requires effective sandbox/runtime admission; empty replacement
 * and listing work during outages so operators can always remove grants.
 *
 * A committed replacement may revoke queued/in-flight user work immediately.
 * Later admin logout suppresses completion but does not roll back that shared
 * transaction. Subscription removal, access-change notices and browser resync
 * remain transport duties; repository notifications are only invalidations.
 */
export class MembershipCommandExecutor {
  readonly #options: MembershipCommandExecutorOptions;

  constructor(options: MembershipCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<MembershipCommandResult> {
    const { commands, authorization } = this.#options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "workspace.members.list" && command.type !== "workspace.members.replace") {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    const sessionId = commands.sessionHandle(admission);
    const original = () => commands.recheck(admission);
    if (command.type === "workspace.members.replace") {
      try {
        // No await between the original check and the policy service's capture
        // of its own workspace receipt. Its internal check precedes the atomic
        // write; this outer receipt also covers successful and failed waits.
        original();
        await authorization.replaceMembers(sessionId, command.workspaceId, command.userIds);
      } catch (error) {
        original();
        throw error;
      }
      original();
    }
    // Return a fresh authoritative snapshot after mutation, not the input array.
    // Another admin may have committed during an awaited completion. Retain the
    // ORIGINAL command check too, never replace it with this new list receipt.
    const snapshot = authorization.listMembers(sessionId, command.workspaceId);
    const recheck = () => { original(); snapshot.recheck(); };
    const response: WorkspaceMembersMessage = {
      type: "workspace.members", requestId: command.requestId,
      workspaceId: command.workspaceId, userIds: [...snapshot.userIds],
    };
    Object.freeze(response.userIds);
    Object.freeze(response);
    recheck();
    return Object.freeze({ response, recheck });
  }
}
