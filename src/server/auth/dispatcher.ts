import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ClientCommandType, ServerMessage } from "../../shared/protocol.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";
import type { RoleProjections } from "./projections.js";

export interface GuardedResult {
  readonly response: ServerMessage;
  readonly affectedWorkspaceId?: string;
  readonly recheck: () => void;
}
export interface GuardedExecutor { execute(admission: CommandAdmission): Promise<GuardedResult> }
/** Exhaustive wiring is mandatory: adding a wire command requires an executor. */
export type GuardedExecutors = Readonly<Record<Exclude<ClientCommandType, "workspace.list">, GuardedExecutor>>;

export class GuardedDispatcher {
  constructor(readonly commands: CommandAuthorization, readonly projections: RoleProjections, readonly executors: GuardedExecutors) {
    if (!commands || !projections || !executors) throw new Error("Authenticated dispatcher dependencies required");
  }

  async execute(admission: CommandAdmission): Promise<GuardedResult> {
    this.commands.recheck(admission);
    const sessionId = this.commands.sessionHandle(admission);
    if (admission.command.type === "workspace.list") {
      const result = this.projections.workspaces(sessionId, admission.command.requestId);
      const recheck = () => { this.commands.recheck(admission); result.recheck(); };
      recheck();
      return { response: result.response, recheck };
    }
    const executor = this.executors[admission.command.type];
    if (!executor) throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const result = await executor.execute(admission);
    result.recheck();
    if (result.response.type === "state") {
      const projection = this.projections.state(sessionId, { response: result.response, recheck: result.recheck });
      return { ...result, ...projection };
    }
    if (result.response.type === "history") {
      const projection = this.projections.history(sessionId, { response: result.response, recheck: result.recheck });
      return { ...result, ...projection };
    }
    if (result.response.type === "history.recent") {
      const projection = this.projections.recent(sessionId, { response: result.response, recheck: result.recheck });
      return { ...result, ...projection };
    }
    return result;
  }
}
