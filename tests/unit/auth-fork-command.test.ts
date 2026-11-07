import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { ForkCommandExecutor } from "../../src/server/auth/fork-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationForkGuard, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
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
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});
const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.mocked(realpath).mockReset().mockImplementation(actualFs.realpath);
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
async function setup(maxLiveConversations = 10) {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-fork-command-"));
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
  const faux = fauxProvider({ provider: "fork-command-faux", tokensPerSecond: 100_000 });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  modelRuntime.registerNativeProvider(faux.provider);
  const worker = { state: "healthy", onFatalFailure: () => () => {}, close: vi.fn(async () => {}), readFile: vi.fn() };
  vi.spyOn(SandboxController, "start").mockResolvedValue(worker as unknown as SandboxController);
  const factory = await PiRuntimeFactory.create({
    modelRuntime, strictModelRuntime: modelRuntime, agentDir: pi,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }) }),
    sessionOptions: () => ({ model: faux.getModel() }),
    sandbox: { config: { commandTimeoutMs: 1000 } as never, host: {} as never, worker: {} as never, hiddenPaths: [pi, data] },
  });
  const refreshHistory = vi.fn(async (_workspaceId: string, _guard?: ConversationOperationGuard) => {});
  const listenerErrors = vi.fn();
  const registry = new ConversationRegistry({ runtimeFactory: factory, maxLiveConversations, refreshHistory, onListenerError: listenerErrors });
  cleanups.push(() => registry.dispose());
  const history = new SessionHistory();
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const projections = new RoleProjections({ authorization, workspaces, config: () => { throw new Error("unused config projection"); } });
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new ForkCommandExecutor({ commands, registry });
  const manager = SessionManager.create(one.path, workspaces.requireAvailable(one.id).sessionDirectory!);
  manager.appendMessage({ role: "user", content: "Inherited prompt", timestamp: 1_000 });
  const entryId = manager.appendMessage({ role: "user", content: "Selected prompt", timestamp: 1_001 });
  const conversationId = manager.getSessionId();
  const sessionFile = manager.getSessionFile()!;
  const source = await registry.open(await workspaces.requireUsable(one.id), sessionFile);
  refreshHistory.mockClear();
  const fork = { type: "conversation.fork" as const, requestId: "fork", conversationId, entryId };
  const run = async (sessionId = alice.session.id) => executor.execute(await commands.admit(sessionId, fork));
  const client = () => {
    const socket = new FakeSocket();
    const delivery = new AuthorizedOutbound({ socket, sessionId: alice.session.id, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { root, sessions, alice, bob, admin, workspaces, one, two, memberships, sandboxReady, authorization,
    commands, executor, registry, factory, refreshHistory, listenerErrors, history, projections, manager, sessionFile, conversationId, source, entryId, fork, run, client,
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

// Actual SQLite/Pi/registry, synthetic workers. Not production auth/HTTP verification.
describe("ForkCommandExecutor", () => {
  it.each(["member", "admin"])("forks shared native history as %s without changing its source", async (role) => {
    const s = await setup();
    const original = readFileSync(s.sessionFile, "utf8");
    const result = await s.run(role === "member" ? s.alice.session.id : s.admin.session.id);
    expect(result.response).toMatchObject({ type: "state", requestId: "fork", editorText: "Selected prompt", conversation: {
      workspaceId: s.one.id, securityProfile: "workspace-sandboxed", messages: [{ role: "user", blocks: [{ type: "text", text: "Inherited prompt" }] }],
    } });
    expect(result.response.conversation.id).not.toBe(s.source.id);
    expect(s.registry.records).toHaveLength(2);
    expect(readFileSync(s.sessionFile, "utf8")).toBe(original);
    expect(result.affectedWorkspaceId).toBe(s.one.id);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response.conversation.messages)).toBe(true);
    result.recheck();
    s.revokeRegrant();
    if (role === "member") expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    else result.recheck();
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });

  it("denies disjoint users, injected scope/author and raw tokens before construction", async () => {
    const s = await setup();
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.commands.admit(s.bob.session.id, s.fork)).rejects.toBeInstanceOf(AppError);
    await expect(s.commands.admit(s.alice.token, s.fork)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    for (const extra of [{ workspaceId: s.two.id }, { author: { kind: "unknown" } }]) {
      await expect(s.commands.admit(s.alice.session.id, { ...s.fork, ...extra })).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    }
    expect(construct).not.toHaveBeenCalled();
  });

  it("executes only genuine frozen admissions", async () => {
    const s = await setup();
    const input = { ...s.fork };
    const receipt = await s.commands.admit(s.alice.session.id, input);
    input.conversationId = "foreign"; input.entryId = "ffffffff"; input.requestId = "mutated";
    const other = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await other.admit(s.alice.session.id, s.fork))).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await s.commands.admit(s.alice.session.id, { type: "workspace.list", requestId: "r" }))).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect((await s.executor.execute(receipt)).response).toMatchObject({ requestId: "fork", editorText: "Selected prompt" });
  });

  it.each(kinds)("rejects queued fork after %s before runtime IO", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.fork);
    const construct = vi.spyOn(s.factory, "openPersistent");
    changes[kind](s);
    await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(construct).not.toHaveBeenCalled();
    expect(s.registry.records).toEqual([s.source]);
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`rechecks ${failing ? "failed" : "successful"} construction after %s`, async (kind) => {
      const s = await setup();
      const entered = deferred(); const release = deferred();
      const native = s.factory.openPersistent.bind(s.factory);
      let candidate: Awaited<ReturnType<typeof native>> | undefined;
      vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
        if (!failing) candidate = await native(policy, file);
        entered.resolve(); await release.promise;
        if (failing) throw new Error("private construction fault");
        return candidate!;
      });
      const pending = s.run();
      await entered.promise;
      changes[kind](s); release.resolve();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(candidate?.teardownComplete ?? true).toBe(true);
      expect(s.registry.records).toEqual([s.source]);
      expect(existsSync(s.sessionFile)).toBe(true);
      expect(s.refreshHistory).not.toHaveBeenCalled();
    });
  }

  for (const failing of [false, true]) {
    it.each(kinds)(`cleans uncommitted artifacts after ${failing ? "failed" : "successful"} Pi fork and %s`, async (kind) => {
      const s = await setup();
      const entered = deferred(); const release = deferred();
      const native = s.factory.openPersistent.bind(s.factory);
      let candidate: Awaited<ReturnType<typeof native>> | undefined;
      let forkFile: string | undefined;
      vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
        candidate = await native(policy, file);
        const fork = candidate.fork.bind(candidate);
        vi.spyOn(candidate, "fork").mockImplementationOnce(async (entryId) => {
          const result = await fork(entryId);
          forkFile = candidate!.identity.sessionFile;
          entered.resolve(); await release.promise;
          if (failing) throw new Error("private post-replacement fault");
          return result;
        });
        return candidate;
      });
      const pending = s.run();
      await entered.promise;
      changes[kind](s); release.resolve();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(candidate?.teardownComplete).toBe(true);
      expect(forkFile).not.toBe(s.sessionFile);
      expect(existsSync(forkFile!)).toBe(false);
      expect(existsSync(s.sessionFile)).toBe(true);
      expect(s.registry.records).toEqual([s.source]);
      expect(s.refreshHistory).not.toHaveBeenCalled();
    });
  }

  it.each([false, true])("rechecks canonical registration IO and its failure (%s)", async (failing) => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    vi.mocked(realpath).mockImplementation(async (file, options) => {
      if (typeof file === "string" && file.endsWith(".jsonl") && file !== s.sessionFile) {
        entered.resolve(); await release.promise;
        if (failing) throw Object.assign(new Error("private filesystem fault"), { code: "EACCES" });
      }
      return actualFs.realpath(file, options as never);
    });
    const pending = s.run();
    await entered.promise;
    s.revokeRegrant(); release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([s.source]);
  });

  it("rejects canonical alias remapping before registration, keeping the source file", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      const fork = candidate.fork.bind(candidate);
      vi.spyOn(candidate, "fork").mockImplementationOnce(async (entryId) => {
        const result = await fork(entryId);
        unlinkSync(candidate.identity.sessionFile);
        symlinkSync(s.sessionFile, candidate.identity.sessionFile);
        return result;
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([s.source]);
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it("checks synchronously immediately before registration publication", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      const fork = candidate.fork.bind(candidate);
      vi.spyOn(candidate, "fork").mockImplementationOnce(async (entryId) => {
        const result = await fork(entryId);
        const getName = candidate.session.sessionManager.getSessionName.bind(candidate.session.sessionManager);
        vi.spyOn(candidate.session.sessionManager, "getSessionName").mockImplementationOnce(() => { s.revokeRegrant(); return getName(); });
        return result;
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([s.source]);
  });

  it("pins the committed fork before observers can replace same-record identity", async () => {
    const s = await setup();
    s.registry.subscribe((event) => {
      if (event.type === "conversation.registered" && event.source === "fork") event.record.sessionFile += ".replacement";
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("keeps committed shared work and publication after observer revocation", async () => {
    const s = await setup();
    const observed = vi.fn();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") { s.revokeRegrant(); observed(); } });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(observed).toHaveBeenCalledOnce();
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed && existsSync(record.sessionFile))).toBe(true);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it.each(kinds)("guards post-commit history cache publication after %s", async (kind) => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const listSessions = vi.fn(SessionManager.list);
    const history = new SessionHistory({ listSessions });
    await history.refresh(s.workspaces.requireAvailable(s.one.id));
    const original = history.latest(s.one.id);
    listSessions.mockImplementationOnce(async () => { entered.resolve(); await release.promise; return []; });
    s.refreshHistory.mockImplementation(async (workspaceId, guard) => { await history.refresh(s.workspaces.requireAvailable(workspaceId), guard); });
    const pending = s.run();
    await entered.promise;
    changes[kind](s); release.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(history.latest(s.one.id)).toBe(original);
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });

  it("keeps a committed fork on failed state IO", async () => {
    const s = await setup();
    vi.spyOn(s.registry, "getState").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });

  it("rejects a queued same-record source replacement", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.fork);
    const construct = vi.spyOn(s.factory, "openPersistent");
    s.source.sessionFile += ".replacement";
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
  });

  it("pins the source over construction, before the Pi fork side effect", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    let fork: ReturnType<typeof vi.spyOn> | undefined;
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      candidate = await native(policy, file);
      fork = vi.spyOn(candidate, "fork");
      s.source.sessionFile += ".replacement";
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(fork).not.toHaveBeenCalled();
    expect(candidate?.teardownComplete).toBe(true);
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it("cleans uncommitted work if source identity changes during Pi replacement", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    let forkFile: string | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      const fork = candidate.fork.bind(candidate);
      vi.spyOn(candidate, "fork").mockImplementationOnce(async (entryId) => {
        const result = await fork(entryId);
        forkFile = candidate.identity.sessionFile;
        s.source.sessionFile += ".replacement";
        return result;
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existsSync(forkFile!)).toBe(false);
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.registry.records).toEqual([s.source]);
  });

  it("rejects duplicate fork identities without disposing or unlinking the existing writer", async () => {
    const s = await setup();
    const first = await s.run();
    const existing = s.registry.get(first.response.conversation.id)!;
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      const fork = candidate.fork.bind(candidate);
      vi.spyOn(candidate, "fork").mockImplementationOnce(async (entryId) => {
        const result = await fork(entryId);
        // Synthetic hostile runtime identity, not a second native writer.
        vi.spyOn(candidate, "identity", "get").mockReturnValue({ sessionId: existing.id, sessionFile: existing.sessionFile, cwd: existing.cwd });
        return result;
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existing.runtime.disposed).toBe(false);
    expect(existsSync(existing.sessionFile)).toBe(true);
    expect(s.registry.records).toHaveLength(2);
  });

  it("cleans cancelled Pi forks and releases source/capacity reservations", async () => {
    const s = await setup(2);
    const native = s.factory.openPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      candidate = await native(policy, file);
      vi.spyOn(candidate, "fork").mockResolvedValueOnce({ cancelled: true });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.PI_RUNTIME_REPLACE_FAILED));
    expect(candidate?.teardownComplete).toBe(true);
    expect(existsSync(s.sessionFile)).toBe(true);
    (await s.run()).recheck();
  });

  it("retains original checks across capacity eviction, protecting the source", async () => {
    const s = await setup(2);
    const other = await s.registry.create(await s.workspaces.requireUsable(s.one.id));
    const entered = deferred(); const release = deferred();
    const native = other.runtime.dispose.bind(other.runtime);
    vi.spyOn(other.runtime, "dispose").mockImplementationOnce(async () => { entered.resolve(); await release.promise; await native(); });
    const construct = vi.spyOn(s.factory, "openPersistent");
    const pending = s.run();
    await entered.promise;
    s.revokeRegrant(); release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
    expect(other.runtime.teardownComplete).toBe(true);
    expect(s.source.runtime.disposed).toBe(false);
    (await s.run()).recheck(); // Both source and capacity reservations were released.
  });

  it("does not evict its source when capacity is exhausted", async () => {
    const s = await setup(1);
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.LIVE_RUNTIME_LIMIT));
    expect(construct).not.toHaveBeenCalled();
    expect(s.source.runtime.disposed).toBe(false);
    await s.registry.close(s.source.id); // No leaked source reservation.
  });

  it("releases reservations after native construction failure", async () => {
    const s = await setup(2);
    vi.spyOn(s.factory, "openPersistent").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    (await s.run()).recheck();
  });

  it("protects the source from prompt/close while a fork is waiting", async () => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file); entered.resolve(); await release.promise; return candidate;
    });
    const pending = s.run();
    await entered.promise;
    await expect(s.registry.close(s.source.id)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    await expect(s.registry.prompt(s.source.id, "racing", [])).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    release.resolve();
    (await pending).recheck();
  });

  it.each(["busy", "job", "invalid-target"])("preserves existing %s rules", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.fork);
    if (kind === "busy") s.source.status = "streaming";
    if (kind === "job") Object.defineProperty(s.source, "owner", { value: { kind: "scheduled-job", jobId: "job", runId: "run" } });
    const construct = vi.spyOn(s.factory, "openPersistent");
    if (kind === "invalid-target") {
      await expect(s.executor.execute(await s.commands.admit(s.alice.session.id, { ...s.fork, entryId: "ffffffff" }))).rejects.toThrow(error(ERROR_CODES.INVALID_FORK_TARGET));
    } else await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(construct).not.toHaveBeenCalled();
  });

  it.each(kinds)("retains original final-delivery checks after %s", async (kind) => {
    const s = await setup();
    const result = await s.run();
    changes[kind](s);
    expect(result.recheck).toThrow();
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });

  it.each(["source", "fork"])("pins exact %s identity through final delivery", async (which) => {
    const s = await setup();
    const result = await s.run();
    const record = which === "source" ? s.source : s.registry.get(result.response.conversation.id)!;
    record.sessionFile += ".replacement";
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(["unchanged", "revoke-regrant", "source-replacement", "fork-replacement"])("guards projected blocked fork results after %s without cancelling shared work", async (change) => {
    vi.useFakeTimers();
    const s = await setup();
    const result = await s.run();
    const projected = s.projections.state(s.alice.session.id, result);
    const { socket, delivery } = s.client();
    const audience = { kind: "workspace" as const, workspaceId: s.one.id, recheck: projected.recheck };
    expect(projected.response.type).toBe("user.state");
    expect(delivery.send(result.response, { ...audience, recheck: result.recheck })).toBe(false);
    expect(delivery.send(projected.response, audience)).toBe(true);
    expect(delivery.queuedBytes).toBeGreaterThan(0);
    if (change === "revoke-regrant") s.revokeRegrant();
    if (change === "source-replacement") s.source.sessionFile += ".replacement";
    if (change === "fork-replacement") s.registry.get(result.response.conversation.id)!.sessionFile += ".replacement";
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(25);
    expect(delivery.queuedBytes).toBe(0);
    expect(socket.sent).toEqual(change === "unchanged" ? [projected.response] : []);
    expect(delivery.send(projected.response, audience)).toBe(change === "unchanged");
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });

  it("captures guard callbacks before waits", async () => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file); entered.resolve(); await release.promise; return candidate;
    });
    const registered = vi.fn();
    const guard: ConversationForkGuard = { recheck: () => {}, registered };
    const pending = s.registry.fork(s.source.id, s.entryId, await s.workspaces.requireUsable(s.one.id), guard);
    await entered.promise;
    guard.recheck = () => { throw new Error("replacement callback"); };
    guard.registered = () => { throw new Error("replacement callback"); };
    release.resolve();
    const result = await pending;
    expect(registered).toHaveBeenCalledExactlyOnceWith(s.registry.get(result.conversation.id));
  });

  it.each([null, {}, { recheck: async () => {}, registered: () => {} }, { recheck: () => 1, registered: () => {} }, { recheck: () => {} }])("rejects malformed guards (%j)", async (guard) => {
    const s = await setup();
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.registry.fork(s.source.id, s.entryId, await s.workspaces.requireUsable(s.one.id), guard as unknown as ConversationForkGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(construct).not.toHaveBeenCalled();
  });

  it.each([() => 1, async () => { throw new Error("private async fault"); }])("rejects non-void commit checks but keeps shared work", async (registered) => {
    const s = await setup();
    const observed = vi.fn();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") observed(); });
    await expect(s.registry.fork(s.source.id, s.entryId, await s.workspaces.requireUsable(s.one.id), {
      recheck: () => {}, registered,
    } as ConversationForkGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(observed).toHaveBeenCalledOnce();
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });
});
