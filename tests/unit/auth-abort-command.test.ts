import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { AbortCommandExecutor } from "../../src/server/auth/abort-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type { ServerMessage } from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const ALICE = "member-alice";
const BOB = "member-bob";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const error = (code: string) => expect.objectContaining({ code });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
class FakeSocket implements OutboundSocket {
  readyState = 1;
  bufferedAmount = 100;
  readonly sent: ServerMessage[] = [];
  close = vi.fn();
  send(data: string, callback: (error?: Error) => void): void {
    this.sent.push(JSON.parse(data) as ServerMessage);
    callback();
  }
}

/** Actual registry/Pi JSONL and SQLite; synthetic model and worker startup only. */
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-abort-command-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const directory of [data, pi, ...["one", "two"].map((name) => path.join(work, name))]) mkdirSync(directory, { recursive: true });
  const database = openDatabase(data, ":memory:");
  cleanups.push(() => database.close());
  const document = accountDocument();
  document.users.push({ id: BOB, username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH });
  const accounts = new AccountDirectory(document);
  let now = 1_000;
  const sessions = new SessionService(accounts, () => now);
  cleanups.push(() => sessions.dispose());
  const alice = sessions.issue(ALICE);
  const bob = sessions.issue(BOB);
  const admin = sessions.issue("operator");
  let id = 0;
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [] },
    sandboxAdmission: { admit: async () => undefined, admitMount: async () => undefined },
  });
  const one = workspaces.create({ name: "One", path: path.join(work, "one"), sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(work, "two"), sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, [ALICE]);
  memberships.replace(two.id, [BOB]);
  const faux = fauxProvider({ provider: "abort-command-faux", tokensPerSecond: 100_000 });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  modelRuntime.registerNativeProvider(faux.provider);
  vi.spyOn(SandboxController, "start").mockImplementation(async (options) => ({
    state: "healthy", onFatalFailure: () => () => {}, close: vi.fn(async () => {}), readFile: vi.fn(),
    waitUntilReady: async () => {},
    abort: async () => { await options.abortActiveRun(); await options.waitForPiIdle(); },
  }) as unknown as SandboxController);
  const factory = await PiRuntimeFactory.create({
    modelRuntime, strictModelRuntime: modelRuntime, agentDir: pi,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }) }),
    sessionOptions: () => ({ model: faux.getModel() }),
    sandbox: { config: { commandTimeoutMs: 1000 } as never, host: {} as never, worker: {} as never, hiddenPaths: [pi, data] },
  });
  const refreshHistory = vi.fn(async (_workspaceId: string, _guard?: ConversationOperationGuard) => {});
  const listenerErrors = vi.fn();
  const registry = new ConversationRegistry({ runtimeFactory: factory, refreshHistory, onListenerError: listenerErrors });
  cleanups.push(() => registry.dispose());
  const history = new SessionHistory();
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new AbortCommandExecutor({ commands, registry });
  const policy = await workspaces.requireUsable(one.id);
  const record = await registry.create(policy);
  faux.setResponses([fauxAssistantMessage("Persisted shared reply")]);
  await record.runtime.prompt("Another member's shared prompt");
  await registry.getState(record.id);
  refreshHistory.mockClear();
  const nativeAbort = record.runtime.abort.bind(record.runtime);
  const abort = vi.spyOn(record.runtime, "abort");
  const abortCommand = { type: "conversation.abort" as const, requestId: "abort", conversationId: record.id };
  const run = async (sessionId = alice.session.id) => executor.execute(await commands.admit(sessionId, abortCommand));
  const client = () => {
    const socket = new FakeSocket();
    const delivery = new AuthorizedOutbound({ socket, sessionId: alice.session.id, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { root, database, sessions, alice, bob, admin, accounts, workspaces, one, two, memberships, sandboxReady, authorization,
    commands, executor, registry, record, refreshHistory, listenerErrors, history, nativeAbort, abort, abortCommand, run, client, policy, faux,
    revokeRegrant: () => { memberships.replace(one.id, []); memberships.replace(one.id, [ALICE]); },
    expire: () => { now += SESSION_LIFETIME_MS; },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const changes = {
  revokeRegrant: (s: Setup) => s.revokeRegrant(),
  logout: (s: Setup) => { s.sessions.logout(s.alice.token); },
  expiry: (s: Setup) => s.expire(),
  sandboxOutage: (s: Setup) => { s.sandboxReady.mockReturnValue(false); },
  settings: (s: Setup) => { s.workspaces.update(s.one.id, { name: "Changed" }); },
};
const kinds = Object.keys(changes) as (keyof typeof changes)[];

function pauseAbort(s: Setup, failing = false) {
  const entered = deferred();
  const release = deferred();
  s.abort.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    await s.nativeAbort();
    if (failing) throw new Error("private native cancellation failure");
  });
  cleanups.push(release.resolve);
  return { entered: entered.promise, release: release.resolve };
}

// Standalone guarded execution/delivery, NOT authenticated production HTTP or real
// ordinary-user sandbox verification. The worker is synthetic; Pi/SQLite are real.
describe("AbortCommandExecutor with real registry and pinned Pi", () => {
  it.each(["member", "admin"])("aborts a shared conversation as %s and keeps native history/runtime", async (role) => {
    const s = await setup();
    const before = readFileSync(s.record.sessionFile, "utf8");
    s.record.status = "streaming";
    const result = await s.run(role === "member" ? s.alice.session.id : s.admin.session.id);
    expect(result.response).toEqual({ type: "ack", requestId: "abort", command: "conversation.abort" });
    expect(s.abort).toHaveBeenCalledOnce();
    expect(s.record.status).toBe("idle");
    expect(s.registry.get(s.record.id)).toBe(s.record);
    expect(s.record.runtime.disposed).toBe(false);
    expect(readFileSync(s.record.sessionFile, "utf8")).toBe(before);
    expect(s.refreshHistory).not.toHaveBeenCalled();
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response)).toBe(true);
    result.recheck();
  });

  it("cancels an actual active pinned-Pi run, retaining its persisted user message", async () => {
    const s = await setup();
    const entered = deferred();
    const release = deferred();
    cleanups.push(release.resolve);
    s.faux.setResponses([async (_context, options) => {
      entered.resolve();
      const signal = options?.signal;
      if (signal?.aborted) release.resolve();
      signal?.addEventListener("abort", release.resolve, { once: true });
      await release.promise;
      signal?.removeEventListener("abort", release.resolve);
      return fauxAssistantMessage("Synthetic response after cancellation");
    }]);
    const completion = s.record.runtime.prompt("Shared active submission");
    await entered.promise;
    expect(s.record.session.isStreaming).toBe(true);
    const result = await s.run();
    await completion;
    expect(s.record.session.isStreaming).toBe(false);
    expect(s.record.status).toBe("idle");
    expect(readFileSync(s.record.sessionFile, "utf8")).toContain("Shared active submission");
    result.recheck();
  });

  it("does not reveal or abort a disjoint member's conversation", async () => {
    const s = await setup();
    s.record.status = "streaming";
    await expect(s.commands.admit(s.bob.session.id, s.abortCommand)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    expect(s.abort).not.toHaveBeenCalled();
    expect(s.record.status).toBe("streaming");
  });

  it("makes idle abort a guarded no-op, without a worker restart", async () => {
    const s = await setup();
    const result = await s.run();
    expect(s.abort).not.toHaveBeenCalled();
    result.recheck();
    s.revokeRegrant();
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(kinds)("rejects queued abort after %s before runtime/status/owner side effects", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const events = vi.fn();
    s.registry.subscribe(events);
    s.record.status = "streaming";
    changes[kind](s);
    await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(s.abort).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(s.record.status).toBe("streaming");
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`finishes admitted shared cancellation but suppresses ${failing ? "failed" : "successful"} completion after %s`, async (kind) => {
      const s = await setup();
      s.record.status = "streaming";
      const gate = pauseAbort(s, failing);
      const pending = s.run();
      await gate.entered;
      expect(s.record.status).toBe("aborting");
      changes[kind](s);
      gate.release();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(s.record.status).toBe(failing ? "error" : "idle");
      expect(s.abort).toHaveBeenCalledOnce();
      // Native cancellation failure has its own shared terminal teardown; stale
      // request completion must not interfere with that fail-closed cleanup.
      expect(s.record.runtime.disposed).toBe(failing);
      expect(s.registry.get(s.record.id)).toBe(s.record);
      expect(s.refreshHistory).not.toHaveBeenCalled();
    });
  }

  it("reports native cancellation failure safely when the original access stays valid", async () => {
    const s = await setup();
    s.record.status = "streaming";
    s.abort.mockRejectedValueOnce(new Error("private native failure path"));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.INTERNAL_ERROR));
    expect(s.record.status).toBe("error");
    expect(s.record.runtime.disposed).toBe(true);
    // Repeats are harmless on the terminal record; later shared close still works.
    await s.run();
    expect(s.abort).toHaveBeenCalledOnce();
    await s.registry.close(s.record.id);
    expect(s.registry.get(s.record.id)).toBeUndefined();
  });

  it("coalesces cancellation but keeps each request's own original completion receipt", async () => {
    const s = await setup();
    s.record.status = "streaming";
    const gate = pauseAbort(s);
    const first = s.run();
    await gate.entered;
    const second = s.run(s.admin.session.id);
    // Both calls must join before shared cancellation completes.
    await vi.waitFor(() => expect(s.registry.get(s.record.id)?.status).toBe("aborting"));
    s.revokeRegrant();
    gate.release();
    await expect(first).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    const result = await second;
    result.recheck();
    expect(s.abort).toHaveBeenCalledOnce();
    expect(s.record.status).toBe("idle");
  });

  it("rejects a stale request joining a pending abort without cancelling the admitted one", async () => {
    const s = await setup();
    s.record.status = "streaming";
    const stale = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const gate = pauseAbort(s);
    const shared = s.registry.abort(s.record.id);
    await gate.entered;
    s.revokeRegrant();
    await expect(s.executor.execute(stale)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    gate.release();
    await shared;
    expect(s.abort).toHaveBeenCalledOnce();
    expect(s.record.status).toBe("idle");
  });

  it("still completes cancellation if a synchronous shared status observer revokes access", async () => {
    const s = await setup();
    s.record.status = "streaming";
    s.registry.subscribe((event) => {
      if (event.type === "conversation.event" && event.event.type === "conversation.status" &&
        event.event.payload.status === "aborting") s.revokeRegrant();
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.abort).toHaveBeenCalledOnce();
    expect(s.record.status).toBe("idle");
  });

  it("coalesces reentrant status-observer cancellation before calling the runtime", async () => {
    const s = await setup();
    s.record.status = "streaming";
    const gate = pauseAbort(s);
    let reentrant: Promise<void> | undefined;
    s.registry.subscribe((event) => {
      if (event.type === "conversation.event" && event.event.type === "conversation.status" &&
        event.event.payload.status === "aborting") reentrant = s.registry.abort(s.record.id);
    });
    const shared = s.registry.abort(s.record.id);
    await gate.entered;
    expect(reentrant).toBeDefined();
    expect(s.abort).toHaveBeenCalledOnce();
    gate.release();
    await Promise.all([shared, reentrant]);
    expect(s.record.status).toBe("idle");
  });

  it("keeps original checks on a request that joins cancellation and then loses access", async () => {
    const s = await setup();
    s.record.status = "streaming";
    const gate = pauseAbort(s);
    const shared = s.registry.abort(s.record.id);
    await gate.entered;
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const pending = s.executor.execute(receipt);
    s.revokeRegrant();
    gate.release();
    await shared;
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.abort).toHaveBeenCalledOnce();
  });

  it("rejects forged/foreign receipts and unsupported commands without legacy fallback", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const other = new AbortCommandExecutor({ commands: new CommandAuthorization({ authorization: s.authorization, registry: s.registry }), registry: s.registry });
    await expect(other.execute(receipt)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const unsupported = await s.commands.admit(s.admin.session.id, { type: "workspace.list", requestId: "r" });
    await expect(s.executor.execute(unsupported)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.abort).not.toHaveBeenCalled();
  });

  it("executes only the detached command snapshot", async () => {
    const s = await setup();
    const input = { ...s.abortCommand };
    const receipt = await s.commands.admit(s.alice.session.id, input);
    input.conversationId = "foreign";
    input.requestId = "changed";
    s.record.status = "streaming";
    const result = await s.executor.execute(receipt);
    expect(result.response.requestId).toBe("abort");
    expect(s.abort).toHaveBeenCalledOnce();
  });

  it.each(["session", "sessionFile"] as const)("rejects queued same-record %s replacement before cancellation", async (key) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const session = s.record.session;
    const file = s.record.sessionFile;
    if (key === "session") s.record.session = { ...session } as typeof session;
    else s.record.sessionFile += ".replacement";
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.abort).not.toHaveBeenCalled();
    s.record.session = session;
    s.record.sessionFile = file;
  });

  it.each(["session", "sessionFile"] as const)("keeps exact live %s identity through admitted cancellation completion", async (key) => {
    const s = await setup();
    const session = s.record.session;
    const file = s.record.sessionFile;
    s.record.status = "streaming";
    const gate = pauseAbort(s);
    const pending = s.run();
    await gate.entered;
    if (key === "session") s.record.session = { ...session } as typeof session;
    else s.record.sessionFile += ".replacement";
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.abort).toHaveBeenCalledOnce();
    s.record.session = session;
    s.record.sessionFile = file;
  });

  it("rejects queued close/reopen identity replacement and stale final delivery", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const result = await s.executor.execute(receipt);
    await s.registry.close(s.record.id);
    await s.registry.open(s.policy, s.record.sessionFile);
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.abort).not.toHaveBeenCalled();
  });

  it("denies every ordinary-user job abort but routes admin cancellation through the exact owner notification", async () => {
    const s = await setup();
    const owner = { kind: "scheduled-job" as const, jobId: "job", runId: "run" };
    const lease = await s.registry.reserveRuntimeCapacity();
    const job = await s.registry.createJobConversation(s.policy, owner, lease);
    const command = { ...s.abortCommand, conversationId: job.id };
    const notify = vi.fn();
    s.registry.subscribeJobAborts(notify);
    const abort = vi.spyOn(job.runtime, "abort");
    for (const sessionId of [s.alice.session.id, s.bob.session.id]) {
      await expect(s.commands.admit(sessionId, command)).rejects.toBeInstanceOf(AppError);
    }
    expect(notify).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
    job.status = "streaming";
    const result = await s.executor.execute(await s.commands.admit(s.admin.session.id, command));
    expect(notify).toHaveBeenCalledExactlyOnceWith(owner);
    expect(abort).toHaveBeenCalledOnce();
    result.recheck();
    await s.executor.execute(await s.commands.admit(s.admin.session.id, command));
    expect(notify).toHaveBeenCalledOnce();
    expect(abort).toHaveBeenCalledOnce();
  });

  it("prevents queued ordinary-user abort from reaching a newly job-owned run", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    Object.defineProperty(s.record, "owner", { configurable: true, value: { kind: "scheduled-job", jobId: "job", runId: "run" } });
    const notify = vi.fn();
    s.registry.subscribeJobAborts(notify);
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    expect(notify).not.toHaveBeenCalled();
    expect(s.abort).not.toHaveBeenCalled();
    Reflect.deleteProperty(s.record, "owner");
  });

  it("coalesces reentrant job-owner cancellation and completes it after admin logout", async () => {
    const s = await setup();
    const owner = { kind: "scheduled-job" as const, jobId: "job", runId: "run" };
    const lease = await s.registry.reserveRuntimeCapacity();
    const job = await s.registry.createJobConversation(s.policy, owner, lease);
    job.status = "streaming";
    let reentrant: Promise<void> | undefined;
    const notify = vi.fn(() => {
      s.sessions.logout(s.admin.token);
      reentrant = s.registry.abort(job.id);
    });
    s.registry.subscribeJobAborts(notify);
    const abort = vi.spyOn(job.runtime, "abort");
    const receipt = await s.commands.admit(s.admin.session.id, { ...s.abortCommand, conversationId: job.id });
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    await reentrant;
    expect(notify).toHaveBeenCalledExactlyOnceWith(owner);
    expect(abort).toHaveBeenCalledOnce();
    expect(job.status).toBe("idle");
  });

  it("stops the real owning JobRunner and persists aborted status despite admin logout during cancellation", async () => {
    const s = await setup();
    const repository = new JobRepository(s.database.connection, { workspaceRepository: s.workspaces });
    const job = repository.create({ name: "Shared job", workspaceId: s.one.id, prompt: "Job-owned prompt",
      schedule: { kind: "interval", intervalMinutes: 60 }, enabled: true });
    const entered = deferred();
    const release = deferred();
    const internalErrors = vi.fn();
    const runner = new JobRunner({ repository, workspaces: s.workspaces, registry: s.registry,
      hookPaths: { validateForRun: () => { throw new Error("No hooks configured"); } },
      hooks: { run: async () => { throw new Error("No hooks configured"); } }, onInternalError: internalErrors,
    });
    cleanups.push(() => runner.dispose());
    cleanups.push(release.resolve);
    s.faux.setResponses([async (_context, options) => {
      entered.resolve();
      const signal = options?.signal;
      if (signal?.aborted) release.resolve();
      signal?.addEventListener("abort", release.resolve, { once: true });
      await release.promise;
      signal?.removeEventListener("abort", release.resolve);
      return fauxAssistantMessage("Job cancellation settled");
    }]);
    const claim = repository.claimManual(job.id);
    const completion = runner.run(claim);
    await entered.promise;
    const state = repository.getRun(job.id, claim.run.id);
    expect(state.conversationId).not.toBeNull();
    const conversationId = state.conversationId!;
    const record = s.registry.get(conversationId)!;
    const abort = vi.spyOn(record.runtime, "abort");
    await expect(s.commands.admit(s.alice.session.id, { ...s.abortCommand, conversationId })).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    expect(abort).not.toHaveBeenCalled();
    const receipt = await s.commands.admit(s.admin.session.id, { ...s.abortCommand, conversationId });
    s.registry.subscribeJobAborts(() => { s.sessions.logout(s.admin.token); });
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    const terminal = await completion;
    expect(terminal).toMatchObject({ jobId: job.id, id: claim.run.id, status: "aborted", errorCode: ERROR_CODES.JOB_ABORTED });
    expect(repository.getRun(job.id, claim.run.id).status).toBe("aborted");
    expect(runner.activeCount).toBe(0);
    expect(s.registry.get(conversationId)).toBeUndefined();
    expect(abort).toHaveBeenCalledOnce();
    expect(record.runtime.teardownComplete).toBe(true);
    expect(internalErrors).not.toHaveBeenCalled();
    expect(readFileSync(record.sessionFile, "utf8")).toContain("Job-owned prompt");
  });

  it("checks the final internal guard before any shared event or runtime cancellation", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const native = s.registry.abort.bind(s.registry);
    vi.spyOn(s.registry, "abort").mockImplementationOnce(async (id, guard) => {
      s.revokeRegrant();
      return native(id, guard);
    });
    const events = vi.fn();
    s.registry.subscribe(events);
    s.record.status = "streaming";
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.abort).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
  });

  it("captures synchronous-void guards before waits and rejects malformed/async guards", async () => {
    const s = await setup();
    s.record.status = "streaming";
    for (const guard of [null, {}, { recheck: () => true }, { recheck: async () => { throw new Error("async denial"); } }]) {
      await expect(s.registry.abort(s.record.id, guard as unknown as ConversationOperationGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    }
    expect(s.abort).not.toHaveBeenCalled();
    const gate = pauseAbort(s);
    let revoked = false;
    const guard = { recheck: () => { if (revoked) throw new AppError(ERROR_CODES.ACCESS_CHANGED); } };
    const pending = s.registry.abort(s.record.id, guard);
    await gate.entered;
    guard.recheck = () => {};
    revoked = true;
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.record.status).toBe("idle");
  });

  it("delivers a still-authorized ack after outbound backpressure clears", async () => {
    const s = await setup();
    const result = await s.run();
    const { socket, delivery } = s.client();
    vi.useFakeTimers();
    expect(delivery.send(result.response, { kind: "recipient", requestId: "abort", recheck: result.recheck })).toBe(true);
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(20);
    expect(socket.sent).toEqual([result.response]);
  });

  it.each(kinds)("retains original ack authorization through outbound backpressure after %s", async (kind) => {
    const s = await setup();
    const result = await s.run();
    const { socket, delivery } = s.client();
    vi.useFakeTimers();
    expect(delivery.send(result.response, { kind: "recipient", requestId: "abort", recheck: result.recheck })).toBe(true);
    expect(delivery.queuedBytes).toBeGreaterThan(0);
    expect(socket.sent).toEqual([]);
    changes[kind](s);
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(20);
    expect(socket.sent).toEqual([]);
    expect(result.recheck).toThrow(AppError);
  });
});
