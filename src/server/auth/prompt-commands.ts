import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface PromptCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  readonly registry: Pick<ConversationRegistry, "get" | "prompt">;
}
export interface PromptCommandResult {
  readonly response: Extract<ServerMessage, { type: "ack" }>;
  recheck(): void;
}
/** The registry invokes the final original guard synchronously at Pi handoff.
 * Admitted SDK work never calls it again; only requester completion/delivery does. */
export class PromptCommandExecutor {
  constructor(readonly options: PromptCommandExecutorOptions) {}
  async execute(admission: CommandAdmission): Promise<PromptCommandResult> {
    const { commands, registry } = this.options;
    commands.recheck(admission);
    const command = admission.command;
    if (command.type !== "prompt.submit" && command.type !== "prompt.steer" && command.type !== "prompt.followUp") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    const record = registry.get(command.conversationId);
    if (!record || record.workspaceId !== admission.workspaceId) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    const session = record.session;
    const file = record.sessionFile;
    const recheck = () => {
      commands.recheck(admission);
      if (registry.get(command.conversationId) !== record || record.session !== session || record.sessionFile !== file) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    };
    try {
      await registry.prompt(command.conversationId, command.text, command.images ?? [],
        command.type === "prompt.submit" ? undefined : command.type === "prompt.steer" ? "steer" : "followUp", {
          recheck,
          author: Object.freeze({ kind: "user", userId: admission.principal.id, username: admission.principal.username }),
        });
      recheck();
      return Object.freeze({ response: Object.freeze({ type: "ack", requestId: command.requestId, command: command.type }), recheck });
    } catch (error) { recheck(); throw error; }
  }
}
