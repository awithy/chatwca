import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { JobCommandExecutor } from "../../src/server/auth/job-commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import { JobScheduler } from "../../src/server/job-scheduler.js";
import { JobService } from "../../src/server/job-service.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { ERROR_CODES } from "../../src/shared/errors.js";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { accountDocument } from "../fixtures/auth.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
const error = (code: string) => expect.objectContaining({ code });
function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-auth-jobs-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, "data"); mkdirSync(data);
  const database = openDatabase(data, ":memory:"); cleanups.push(() => database.close());
  const accounts = new AccountDirectory(accountDocument());
  const sessions = new SessionService(accounts); cleanups.push(() => sessions.dispose());
  const admin = sessions.issue("operator"); const alice = sessions.issue("member-alice");
  const workspaces = new WorkspaceRepository(database.connection);
  const workspace = workspaces.create({ name: "Work", path: root, securityProfile: "unrestricted" });
  const memberships = new MembershipRepository(database.connection, accounts);
  const registry = { get: vi.fn(() => undefined), getActiveOwner: vi.fn(() => undefined) };
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history: { resolve: vi.fn() }, sandboxReady: () => true });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  const clock = vi.fn(() => 1000);
  const repository = new JobRepository(database.connection, { clock });
  const input = { name: "Report", workspaceId: workspace.id, prompt: "Write report", enabled: true, schedule: { kind: "interval" as const, intervalMinutes: 1 } };
  const job = repository.create(input);
  const prompt = deferred();
  const runnerRegistry = {
    reserveRuntimeCapacity: vi.fn(async () => ({ promote() {}, release() {} })),
    createJobConversation: vi.fn(async () => ({ id: "job-conversation" })),
    setJobConversationTitle: vi.fn(async () => {}),
    runJobPrompt: vi.fn(async () => { await prompt.promise; return { kind: "failed" as const, assistant: { entryId: "assistant", role: "assistant" as const, blocks: [], stopReason: "error" as const } }; }),
    releaseJobConversation: vi.fn(async () => {}), abort: vi.fn(async () => { prompt.resolve(); }),
  };
  const runner = new JobRunner({ repository, workspaces, registry: runnerRegistry, hookPaths: { validateForRun: () => { throw new Error("unexpected hook"); } }, hooks: { run: async () => { throw new Error("unexpected hook"); } } });
  const scheduler = new JobScheduler({ repository, runner, clock });
  await scheduler.start();
  cleanups.push(async () => { prompt.resolve(); await scheduler.dispose(); await runner.dispose(); });
  const historyGate = deferred();
  const history = { resolve: vi.fn(async () => { await historyGate.promise; return {}; }) };
  const service = new JobService({ repository, scheduler, runner, workspaces, history });
  const executor = new JobCommandExecutor({ commands, jobs: service });
  const run = async (command: ClientCommand, session = admin.session.id) => executor.execute(await commands.admit(session, command));
  const rows = () => database.connection.prepare("SELECT status FROM job_runs").all();
  const commandList: ClientCommand[] = [
    { type: "job.list", requestId: "list" }, { type: "job.create", requestId: "create", ...input },
    { type: "job.update", requestId: "update", jobId: job.id, name: "Changed" },
    { type: "job.delete", requestId: "delete", jobId: job.id }, { type: "job.run", requestId: "run", jobId: job.id },
    { type: "job.abort", requestId: "abort", jobId: job.id, runId: "run" },
    { type: "job.runs", requestId: "runs", jobId: job.id }, { type: "job.run.state", requestId: "state", jobId: job.id, runId: "run" },
  ];
  return { database, sessions, admin, alice, commands, authorization, memberships, repository, clock, job, input, runner, runnerRegistry, scheduler, service, executor, run, rows, commandList, history, historyGate, prompt };
}

describe("JobCommandExecutor original authority", () => {
  it.each(Array.from({ length: 8 }, (_, index) => index))("denies ordinary user command %i without job reads or actions", async (index) => {
    const f = await setup();
    const reads = [vi.spyOn(f.repository, "list"), vi.spyOn(f.repository, "get"), vi.spyOn(f.repository, "getRun"), vi.spyOn(f.repository, "listRuns")];
    const actions = [vi.spyOn(f.repository, "create"), vi.spyOn(f.repository, "update"), vi.spyOn(f.repository, "delete"), vi.spyOn(f.scheduler, "runNowAccepted"), vi.spyOn(f.runner, "abort")];
    await expect(f.run(f.commandList[index]!, f.alice.session.id)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    for (const call of [...reads, ...actions]) expect(call).not.toHaveBeenCalled();
    expect(f.rows()).toEqual([]);
    expect(f.runnerRegistry.reserveRuntimeCapacity).not.toHaveBeenCalled(); expect(f.history.resolve).not.toHaveBeenCalled();
  });
  it.each(Array.from({ length: 8 }, (_, index) => index))("denies queued command %i after logout", async (index) => {
    const f = await setup(); const admission = await f.commands.admit(f.admin.session.id, f.commandList[index]);
    const list = vi.spyOn(f.repository, "list"); f.sessions.logout(f.admin.token);
    await expect(f.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(list).not.toHaveBeenCalled(); expect(f.rows()).toEqual([]); expect(f.repository.get(f.job.id).name).toBe("Report");
  });
  it("supports real admin definition CRUD, detached lists, genuine receipts and original completion", async () => {
    const f = await setup();
    const created = await f.run({ type: "job.create", requestId: "create", ...f.input, name: "Second" });
    expect(created.response).toMatchObject({ type: "jobs", requestId: "create" });
    expect(Object.isFrozen(created.response)).toBe(true);
    await f.run({ type: "job.update", requestId: "update", jobId: f.job.id, name: "Renamed" });
    expect(f.repository.get(f.job.id).name).toBe("Renamed");
    await f.run({ type: "job.delete", requestId: "delete", jobId: f.job.id });
    expect(f.repository.list().map((job) => job.name)).toEqual(["Second"]);
    const admission = await f.commands.admit(f.admin.session.id, { type: "job.list", requestId: "list" });
    await expect(f.executor.execute({ ...admission })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    f.sessions.logout(f.admin.token); f.sessions.issue("operator");
    expect(() => created.recheck()).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });
  it("acknowledges deletion separately from the independent jobs refresh and retains original delivery authority", async () => {
    const f = await setup(); const events: unknown[] = [];
    f.service.subscribe((event) => events.push(event));
    const result = await f.run({ type: "job.delete", requestId: "delete-contract", jobId: f.job.id });
    expect(result.response).toEqual({ type: "ack", requestId: "delete-contract", command: "job.delete" });
    expect(Object.isFrozen(result.response)).toBe(true);
    expect(f.repository.list()).toEqual([]);
    expect(events).toEqual([{ type: "jobs", jobs: [] }]);
    result.recheck();
    f.sessions.logout(f.admin.token); f.sessions.issue("operator");
    expect(() => result.recheck()).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });
  it.each(["create", "update", "run"] as const)("checks at actual SQLite %s boundary after validation/clock", async (operation) => {
    const f = await setup();
    f.clock.mockImplementationOnce(() => { f.sessions.logout(f.admin.token); return 1001; });
    const command = f.commandList.find((entry) => entry.type === `job.${operation}`)!;
    await expect(f.run(command)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(f.repository.list().map((job) => job.name)).toEqual(["Report"]); expect(f.rows()).toEqual([]);
  });
  it("keeps admitted shared run independent of logout and prevents same-job overlap", async () => {
    const f = await setup(); const result = await f.run({ type: "job.run", requestId: "run", jobId: f.job.id });
    expect(result.response).toMatchObject({ type: "job.run.state", run: { status: "queued" } });
    await expect(f.run({ type: "job.run", requestId: "duplicate", jobId: f.job.id })).rejects.toThrow(error(ERROR_CODES.JOB_ALREADY_RUNNING));
    f.sessions.logout(f.admin.token); await vi.waitFor(() => expect(f.runnerRegistry.runJobPrompt).toHaveBeenCalledOnce());
    expect(() => result.recheck()).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    f.prompt.resolve(); await vi.waitFor(() => expect(f.rows()).toEqual([{ status: "failed" }]));
  });
  it("supports authorized admin list/history/state/abort on the real service runner", async () => {
    const f = await setup();
    expect((await f.run({ type: "job.list", requestId: "list" })).response).toMatchObject({ type: "jobs", jobs: [{ id: f.job.id }] });
    const result = await f.run({ type: "job.run", requestId: "run", jobId: f.job.id });
    if (result.response.type !== "job.run.state") throw new Error("expected run state");
    const runId = result.response.run.id;
    await vi.waitFor(() => expect(f.runnerRegistry.runJobPrompt).toHaveBeenCalledOnce());
    expect((await f.run({ type: "job.runs", requestId: "runs", jobId: f.job.id })).response).toMatchObject({ type: "job.runs", runs: [{ id: runId }] });
    // Avoid persisted-history IO while this exact runtime is live.
    f.historyGate.resolve();
    expect((await f.run({ type: "job.run.state", requestId: "state", jobId: f.job.id, runId })).response).toMatchObject({ type: "job.run.state", run: { id: runId } });
    expect((await f.run({ type: "job.abort", requestId: "abort", jobId: f.job.id, runId })).response).toEqual({ type: "ack", requestId: "abort", command: "job.abort" });
    await vi.waitFor(() => expect(f.rows()).toEqual([{ status: "aborted" }]));
  });
  it.each(["create", "update", "delete"] as const)("keeps committed %s and independent admin events after requester logout", async (operation) => {
    const f = await setup(); const events: unknown[] = [];
    f.service.subscribe((event) => events.push(event));
    vi.spyOn(f.scheduler, "refreshSchedule").mockImplementationOnce(() => { f.sessions.logout(f.admin.token); });
    const command = f.commandList.find((entry) => entry.type === `job.${operation}`)!;
    await expect(f.run(command)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    const jobs = f.repository.list();
    expect(jobs).toHaveLength(operation === "create" ? 2 : operation === "delete" ? 0 : 1);
    if (operation === "update") expect(jobs[0]?.name).toBe("Changed");
    expect(events).toEqual([{ type: "jobs", jobs }]);
  });
  it("does not let failed post-commit listeners/reporters skip shared notifications or fail a mutation", async () => {
    const f = await setup(); const events: unknown[] = [];
    const service = new JobService({ repository: f.repository, scheduler: f.scheduler, runner: f.runner,
      workspaces: { requireAvailable: () => ({ id: f.input.workspaceId, path: "/unused", sessionDirectory: null }) },
      onListenerError: () => { throw new Error("private observer failure"); } });
    service.subscribe(() => { throw new Error("private listener failure"); });
    service.subscribe((event) => events.push(event));
    const executor = new JobCommandExecutor({ commands: f.commands, jobs: service });
    const admission = await f.commands.admit(f.admin.session.id, { type: "job.update", requestId: "update", jobId: f.job.id, name: "Committed" });
    const result = await executor.execute(admission); result.recheck();
    expect(f.repository.get(f.job.id).name).toBe("Committed");
    expect(events).toEqual([{ type: "jobs", jobs: f.repository.list() }]);
  });
  it("denies filesystem hook validation if logout wins during trusted policy resolution", async () => {
    const f = await setup(); const probe = vi.fn(() => "/hooks/trusted.sh");
    const repository = new JobRepository(f.database.connection, {
      hookPathAdmission: { validateForConfiguration: probe },
      hookWorkspacePolicy: () => { f.sessions.logout(f.admin.token); return { cwd: "/workspace" }; },
    });
    const admission = await f.commands.admit(f.admin.session.id, { type: "job.create", requestId: "hook", ...f.input, preRunScript: "/hooks/trusted.sh", acknowledgeHostHooks: true });
    const guard = { recheck: () => f.commands.recheck(admission) };
    expect(() => repository.create({ ...f.input, preRunScript: "/hooks/trusted.sh", acknowledgeHostHooks: true }, guard)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(probe).not.toHaveBeenCalled(); expect(repository.list()).toHaveLength(1);
  });
  it("rolls back real SQLite faults and projects safe errors without SQL diagnostics", async () => {
    const f = await setup();
    f.database.connection.exec("CREATE TRIGGER job_test_fault BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'private job SQL canary'); END;");
    await expect(f.run({ type: "job.create", requestId: "fault", ...f.input })).rejects.toMatchObject({ code: ERROR_CODES.DATABASE_ERROR, message: expect.not.stringContaining("canary") });
    expect(f.repository.list()).toHaveLength(1);
  });
  it("retains deletion original check inside the actual SQLite transaction", async () => {
    const f = await setup();
    const admission = await f.commands.admit(f.admin.session.id, { type: "job.delete", requestId: "delete", jobId: f.job.id });
    const original = f.commands.recheck.bind(f.commands);
    vi.spyOn(f.commands, "recheck").mockImplementation((receipt) => {
      if (f.database.connection.inTransaction) f.sessions.logout(f.admin.token);
      original(receipt);
    });
    await expect(f.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(f.repository.get(f.job.id).name).toBe("Report");
  });
  it("does not cancel an actual active run when logout wins before queued abort execution", async () => {
    const f = await setup(); const result = await f.run({ type: "job.run", requestId: "run", jobId: f.job.id });
    if (result.response.type !== "job.run.state") throw new Error("expected run state");
    await vi.waitFor(() => expect(f.runnerRegistry.runJobPrompt).toHaveBeenCalledOnce());
    const admission = await f.commands.admit(f.admin.session.id, { type: "job.abort", requestId: "abort", jobId: f.job.id, runId: result.response.run.id });
    const cancel = vi.spyOn(f.runner, "abort"); f.sessions.logout(f.admin.token);
    await expect(f.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(cancel).not.toHaveBeenCalled(); expect(f.runnerRegistry.abort).not.toHaveBeenCalled();
    f.prompt.resolve(); await vi.waitFor(() => expect(f.rows()).toEqual([{ status: "failed" }]));
  });
  it("suppresses run completion after admission-time logout without undoing the durable enqueue", async () => {
    const f = await setup(); const accept = f.scheduler.runNowAccepted.bind(f.scheduler);
    vi.spyOn(f.scheduler, "runNowAccepted").mockImplementationOnce((...args) => {
      const state = accept(...args); f.sessions.logout(f.admin.token); return state;
    });
    await expect(f.run({ type: "job.run", requestId: "run", jobId: f.job.id })).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    await vi.waitFor(() => expect(f.runnerRegistry.runJobPrompt).toHaveBeenCalledOnce());
    f.prompt.resolve(); await vi.waitFor(() => expect(f.rows()).toEqual([{ status: "failed" }]));
  });
  it("preserves admitted cancellation after logout and suppresses its ack", async () => {
    const f = await setup(); const result = await f.run({ type: "job.run", requestId: "run", jobId: f.job.id });
    if (result.response.type !== "job.run.state") throw new Error("expected run state");
    await vi.waitFor(() => expect(f.runnerRegistry.runJobPrompt).toHaveBeenCalledOnce());
    f.runnerRegistry.abort.mockImplementationOnce(async () => { f.sessions.logout(f.admin.token); f.prompt.resolve(); });
    await expect(f.run({ type: "job.abort", requestId: "abort", jobId: f.job.id, runId: result.response.run.id })).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    await vi.waitFor(() => expect(f.rows()).toEqual([{ status: "aborted" }]));
  });
  it.each([false, true])("rechecks run-history read even when SQLite read fails=%s", async (fails) => {
    const f = await setup(); const original = f.repository.listRuns.bind(f.repository);
    vi.spyOn(f.repository, "listRuns").mockImplementationOnce((...args) => {
      const page = original(...args); f.sessions.logout(f.admin.token);
      if (fails) throw new Error("private SQL details");
      return page;
    });
    await expect(f.run({ type: "job.runs", requestId: "runs", jobId: f.job.id })).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });
  it.each([false, true])("delivers current admin diagnostics but drops backpressured revoked result (logout=%s)", async (logout) => {
    const f = await setup();
    const claim = f.repository.claimManual(f.job.id);
    f.repository.startRun(f.job.id, claim.run.id, "pre-hook");
    f.repository.recordHookResult(f.job.id, claim.run.id, "pre", { exitCode: 0, stdout: "admin-only hook diagnostics", stderr: "private hook path" });
    f.repository.finishRun(f.job.id, claim.run.id, { status: "succeeded" });
    const result = await f.run({ type: "job.run.state", requestId: "state", jobId: f.job.id, runId: claim.run.id });
    expect(result.response).toMatchObject({ type: "job.run.state", run: { preStdout: "admin-only hook diagnostics" } });
    vi.useFakeTimers(); const sent: ServerMessage[] = [];
    const socket = { readyState: 1, bufferedAmount: 100, close: vi.fn(),
      send(data, callback) { sent.push(JSON.parse(data) as ServerMessage); callback(); } } satisfies OutboundSocket;
    const outbound = new AuthorizedOutbound({ socket, sessionId: f.admin.session.id, authorization: f.authorization, sessions: f.sessions, memberships: f.memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1000 } });
    cleanups.push(() => outbound.dispose());
    expect(outbound.send(result.response, { kind: "admins", recheck: result.recheck })).toBe(true);
    expect(outbound.queuedBytes).toBeGreaterThan(0); expect(sent).toEqual([]);
    if (logout) f.sessions.logout(f.admin.token);
    socket.bufferedAmount = 0; await vi.advanceTimersByTimeAsync(20);
    expect(sent).toEqual(logout ? [] : [result.response]);
  });
  it.each([false, true])("suppresses diagnostic completion after logout (IO fails=%s)", async (fails) => {
    const f = await setup(); const claim = f.repository.claimManual(f.job.id);
    let state = f.repository.startRun(f.job.id, claim.run.id); state = f.repository.attachConversation(f.job.id, state.id, "persisted-session");
    f.repository.finishRun(f.job.id, state.id, { status: "succeeded" });
    const completion = f.run({ type: "job.run.state", requestId: "state", jobId: f.job.id, runId: state.id });
    await vi.waitFor(() => expect(f.history.resolve).toHaveBeenCalledOnce()); f.sessions.logout(f.admin.token);
    if (fails) f.historyGate.reject(new Error("private IO diagnostics")); else f.historyGate.resolve();
    await expect(completion).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });
});
