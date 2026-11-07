import { AppError, ERROR_CODES, toAppError } from "../../shared/errors.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { JobService } from "../job-service.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";

export interface JobCommandResult {
  readonly response: Extract<ServerMessage, { type: "ack" | "jobs" | "job.runs" | "job.run.state" }>;
  /** ORIGINAL admin/session authority; retain through every outbound queue. */
  readonly recheck: () => void;
}
export interface JobCommandExecutorOptions {
  readonly commands: CommandAuthorization;
  readonly jobs: Pick<JobService, "list" | "create" | "update" | "delete" | "run" | "abort" | "runs" | "runState">;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}

/** Admin-only browser facade. Scheduled execution never receives a session or
 * admission: service guards end at durable run admission/cancellation. Shared job
 * events must independently authorize each CURRENT admin, not reuse this receipt.
 */
export class JobCommandExecutor {
  readonly #options: JobCommandExecutorOptions;
  constructor(options: JobCommandExecutorOptions) { this.#options = options; }

  async execute(admission: CommandAdmission): Promise<JobCommandResult> {
    const { commands, jobs } = this.#options;
    const recheck = () => commands.recheck(admission);
    recheck();
    const command = admission.command;
    let response: JobCommandResult["response"];
    const guard = { recheck };
    try {
      switch (command.type) {
        case "job.list":
          response = { type: "jobs", requestId: command.requestId, jobs: [...jobs.list(guard)] };
          break;
        case "job.create": {
          const { type: _type, requestId, ...input } = command;
          response = { type: "jobs", requestId, jobs: [...jobs.create(input, guard)] };
          break;
        }
        case "job.update": {
          const { type: _type, requestId, jobId, ...input } = command;
          response = { type: "jobs", requestId, jobs: [...jobs.update(jobId, input, guard)] };
          break;
        }
        case "job.delete":
          jobs.delete(command.jobId, guard);
          response = { type: "ack", requestId: command.requestId, command: command.type };
          break;
        case "job.run":
          response = { type: "job.run.state", requestId: command.requestId, run: jobs.run(command.jobId, guard) };
          break;
        case "job.abort":
          await jobs.abort(command.jobId, command.runId, guard);
          response = { type: "ack", requestId: command.requestId, command: command.type };
          break;
        case "job.runs": {
          const page = jobs.runs(command.jobId, command.cursor, guard);
          response = { type: "job.runs", requestId: command.requestId, jobId: command.jobId,
            runs: [...page.runs], ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
          break;
        }
        case "job.run.state":
          response = { type: "job.run.state", requestId: command.requestId, run: await jobs.runState(command.jobId, command.runId, guard) };
          break;
        default: throw new AppError(ERROR_CODES.INVALID_COMMAND);
      }
      recheck();
      const detached = structuredClone(response);
      freeze(detached);
      recheck();
      return Object.freeze({ response: detached, recheck });
    } catch (failure) {
      recheck(); // Original authority also supersedes validation/IO errors.
      throw toAppError(failure);
    }
  }
}
