import type {
  JobRunState,
  JobRunSummary,
  JobSummary,
} from "../shared/jobs.js";
import type {
  CreateJobInput,
  JobActionGuard,
  JobRunPage,
  UpdateJobInput,
} from "./job-repository.js";
import type { SessionHistoryWorkspace } from "./session-history.js";

export type JobServiceEvent =
  | { readonly type: "jobs"; readonly jobs: readonly JobSummary[] }
  | { readonly type: "job.run.updated"; readonly run: JobRunSummary };

export type JobServiceListener = (event: JobServiceEvent) => void;

export interface JobServiceRepositoryPort {
  list(): JobSummary[];
  create(input: CreateJobInput, guard?: JobActionGuard): JobSummary;
  get(jobId: string): JobSummary;
  update(jobId: string, input: UpdateJobInput, guard?: JobActionGuard): JobSummary;
  delete(jobId: string, guard?: JobActionGuard): void;
  referencesWorkspace(workspaceId: string): boolean;
  listRuns(jobId: string, options?: { readonly cursor?: string }): JobRunPage;
  getRun(jobId: string, runId: string): JobRunState;
}

export interface JobServiceSchedulerPort {
  runNowAccepted(jobId: string, guard?: JobActionGuard): JobRunState;
  refreshSchedule(): void;
}

export interface JobServiceRunnerPort {
  abort(jobId: string, runId: string, guard?: JobActionGuard): Promise<void>;
}

export interface JobServiceWorkspacePort {
  requireAvailable(workspaceId: string): SessionHistoryWorkspace;
}

export interface JobServiceHistoryPort {
  resolve(workspace: SessionHistoryWorkspace, conversationId: string): Promise<unknown>;
}

export interface JobServiceOptions {
  readonly repository: JobServiceRepositoryPort;
  readonly scheduler: JobServiceSchedulerPort;
  readonly runner: JobServiceRunnerPort;
  readonly workspaces: JobServiceWorkspacePort;
  readonly history?: JobServiceHistoryPort;
  readonly onListenerError?: (error: unknown) => void;
}

/**
 * Narrow protocol facade for process-owned job services. It deliberately
 * accepts only definition data; workspace authority is resolved by the server
 * repository/runner and never supplied by a WebSocket peer.
 */
export class JobService {
  readonly #repository: JobServiceRepositoryPort;
  readonly #scheduler: JobServiceSchedulerPort;
  readonly #runner: JobServiceRunnerPort;
  readonly #workspaces: JobServiceWorkspacePort;
  readonly #history: JobServiceHistoryPort | undefined;
  readonly #onListenerError: (error: unknown) => void;
  readonly #listeners = new Set<JobServiceListener>();

  constructor(options: Readonly<JobServiceOptions>) {
    this.#repository = options.repository;
    this.#scheduler = options.scheduler;
    this.#runner = options.runner;
    this.#workspaces = options.workspaces;
    this.#history = options.history;
    this.#onListenerError = options.onListenerError ?? (() => undefined);
  }

  list(guard?: JobActionGuard): readonly JobSummary[] {
    guard?.recheck();
    const jobs = this.#repository.list();
    guard?.recheck();
    return jobs;
  }

  create(input: CreateJobInput, guard?: JobActionGuard): readonly JobSummary[] {
    guard?.recheck();
    this.#workspaces.requireAvailable(input.workspaceId);
    guard?.recheck();
    this.#repository.create(input, guard);
    this.#definitionCommitted();
    return this.list(guard);
  }

  update(jobId: string, input: UpdateJobInput, guard?: JobActionGuard): readonly JobSummary[] {
    guard?.recheck();
    if (input.workspaceId !== undefined) this.#workspaces.requireAvailable(input.workspaceId);
    guard?.recheck();
    this.#repository.update(jobId, input, guard);
    this.#definitionCommitted();
    return this.list(guard);
  }

  delete(jobId: string, guard?: JobActionGuard): readonly JobSummary[] {
    guard?.recheck();
    this.#repository.delete(jobId, guard);
    this.#definitionCommitted();
    return this.list(guard);
  }

  #definitionCommitted(): void {
    // Do not let stale requester authority or optional observers undo a commit.
    try { this.#scheduler.refreshSchedule(); } catch (error) { this.#reportListenerError(error); }
    this.publishJobsChanged();
  }

  referencesWorkspace(workspaceId: string): boolean {
    return this.#repository.referencesWorkspace(workspaceId);
  }

  run(jobId: string, guard?: JobActionGuard): JobRunState {
    guard?.recheck();
    // SQLite claim + enqueue is admission. No browser guard follows the runner.
    return this.#scheduler.runNowAccepted(jobId, guard);
  }

  abort(jobId: string, runId: string, guard?: JobActionGuard): Promise<void> {
    guard?.recheck();
    return this.#runner.abort(jobId, runId, guard);
  }

  runs(jobId: string, cursor?: string, guard?: JobActionGuard): JobRunPage {
    guard?.recheck();
    const page = this.#repository.listRuns(jobId, cursor === undefined ? {} : { cursor });
    guard?.recheck();
    return page;
  }

  async runState(jobId: string, runId: string, guard?: JobActionGuard): Promise<JobRunState> {
    guard?.recheck();
    const state = this.#repository.getRun(jobId, runId);
    guard?.recheck();
    if (state.conversationId === null || state.conversationAvailable || this.#history === undefined) {
      return state;
    }
    // Pi history is consulted only for explicit detail requests, never for
    // scheduler startup, summaries, or broadcasts.
    try {
      const job = this.#repository.get(jobId);
      guard?.recheck();
      const workspace = this.#workspaces.requireAvailable(job.workspaceId);
      guard?.recheck();
      await this.#history.resolve(workspace, state.conversationId);
      guard?.recheck();
      return { ...state, conversationAvailable: true };
    } catch {
      guard?.recheck(); // Revocation supersedes history failure/fallback too.
      return state;
    }
  }

  subscribe(listener: JobServiceListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Called by the process runner after every persisted visible revision. */
  publishRunUpdated(state: JobRunState): void {
    const run = summaryOnly(state);
    this.#emit({ type: "job.run.updated", run });
  }

  /** Called after a summary-visible run transition. */
  publishJobsChanged(): void {
    try {
      this.#emit({ type: "jobs", jobs: this.#repository.list() });
    } catch (error) {
      this.#reportListenerError(error);
    }
  }

  #reportListenerError(error: unknown): void {
    try { this.#onListenerError(error); } catch { /* Optional reporting cannot fail shared commits/events. */ }
  }

  #emit(event: JobServiceEvent): void {
    for (const listener of this.#listeners) {
      try { listener(event); } catch (error) { this.#reportListenerError(error); }
    }
  }
}

/** Explicit projection prevents hook diagnostics from reaching broadcasts. */
export function summaryOnly(state: JobRunState): JobRunSummary {
  return {
    id: state.id,
    jobId: state.jobId,
    trigger: state.trigger,
    scheduledFor: state.scheduledFor,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    status: state.status,
    phase: state.phase,
    errorCode: state.errorCode,
    errorMessage: state.errorMessage,
    conversationId: state.conversationId,
    revision: state.revision,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
}
