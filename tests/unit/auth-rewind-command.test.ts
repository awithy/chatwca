import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { realpath, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { RewindCommandExecutor } from "../../src/server/auth/rewind-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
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
  return { ...actual, realpath: vi.fn(actual.realpath), unlink: vi.fn(actual.unlink) };
});
const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.mocked(realpath).mockReset().mockImplementation(actualFs.realpath);
  vi.mocked(unlink).mockReset().mockImplementation(actualFs.unlink);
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
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-rewind-command-"));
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
  const faux = fauxProvider({ provider: "rewind-command-faux", tokensPerSecond: 100_000 });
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
  const history = new SessionHistory({ getLiveStatus: ({ id }) => registry.get(id) });
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const projections = new RoleProjections({ authorization, workspaces, config: () => { throw new Error("unused config projection"); } });
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new RewindCommandExecutor({ commands, registry, history, workspaces });
  const manager = SessionManager.create(one.path, workspaces.requireAvailable(one.id).sessionDirectory!);
  manager.appendMessage({ role: "user", content: "Inherited prompt", timestamp: 1_000 });
  const entryId = manager.appendMessage({ role: "user", content: "Selected prompt", timestamp: 1_001 });
  const conversationId = manager.getSessionId();
  const sessionFile = manager.getSessionFile()!;
  const source = await registry.open(await workspaces.requireUsable(one.id), sessionFile);
  refreshHistory.mockClear();
  const fork = { type: "conversation.rewind" as const, requestId: "rewind", conversationId, entryId };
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

// Real SQLite/registry/native Pi persistence; synthetic worker startup, no provider IO.
describe("RewindCommandExecutor", () => {
  it.each(["member", "admin"])("rewinds shared history as %s, deleting only the original source", async (role) => {
    const s = await setup();
    const result = await s.run(role === "member" ? s.alice.session.id : s.admin.session.id);
    expect(result.response).toMatchObject({ type: "state", requestId: "rewind", editorText: "Selected prompt", conversation: {
      workspaceId: s.one.id, messages: [{ role: "user", blocks: [{ type: "text", text: "Inherited prompt" }] }],
    } });
    const fork = s.registry.get(result.response.conversation.id)!;
    expect(fork.id).not.toBe(s.source.id);
    expect(s.registry.get(s.source.id)).toBeUndefined();
    expect(s.source.runtime.teardownComplete).toBe(true);
    expect(existsSync(s.sessionFile)).toBe(false);
    expect(existsSync(fork.sessionFile)).toBe(true);
    expect(result.history.map((item) => item.id)).toEqual([fork.id]);
    expect(Object.isFrozen(result.response.conversation.messages)).toBe(true);
    expect(Object.isFrozen(result.history[0])).toBe(true);
    expect(result.history).not.toBe(s.history.latest(s.one.id).conversations);
    result.recheck();
  });

  it("rejects disjoint members before any history or runtime IO", async () => {
    const s = await setup();
    const resolve = vi.spyOn(s.history, "resolve");
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.run(s.bob.session.id)).rejects.toBeInstanceOf(AppError);
    expect(resolve).not.toHaveBeenCalled();
    expect(construct).not.toHaveBeenCalled();
  });

  it("requires genuine matching frozen admissions", async () => {
    const s = await setup();
    const input = { ...s.fork };
    const receipt = await s.commands.admit(s.alice.session.id, input);
    input.conversationId = "foreign"; input.entryId = "ffffffff"; input.requestId = "changed";
    const other = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await other.admit(s.alice.session.id, s.fork))).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const list = await s.commands.admit(s.alice.session.id, { type: "workspace.list", requestId: "r" });
    await expect(s.executor.execute(list)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(() => s.commands.rewindWorkspaceRecheck(list)).toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(() => s.commands.rewindWorkspaceRecheck({ ...receipt })).toThrow(error(ERROR_CODES.FORBIDDEN));
    expect((await s.executor.execute(receipt)).response.requestId).toBe("rewind");
  });

  it.each(kinds)("rejects queued rewind after %s before IO", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.fork);
    const resolve = vi.spyOn(s.history, "resolve");
    const construct = vi.spyOn(s.factory, "openPersistent");
    changes[kind](s);
    await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(resolve).not.toHaveBeenCalled();
    expect(construct).not.toHaveBeenCalled();
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`rechecks ${failing ? "failed" : "successful"} initial history IO after %s`, async (kind) => {
      const s = await setup();
      const entered = deferred(); const release = deferred();
      const native = s.history.resolve.bind(s.history);
      vi.spyOn(s.history, "resolve").mockImplementationOnce(async (...args) => {
        entered.resolve(); await release.promise;
        if (failing) throw new Error("private listing fault");
        return native(...args);
      });
      const construct = vi.spyOn(s.factory, "openPersistent");
      const pending = s.run();
      await entered.promise; changes[kind](s); release.resolve();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(construct).not.toHaveBeenCalled();
      expect(s.registry.records).toEqual([s.source]);
      expect(existsSync(s.sessionFile)).toBe(true);
    });
  }

  it("requires the original live file in fresh scoped history before forking", async () => {
    const s = await setup();
    const native = s.history.resolve.bind(s.history);
    vi.spyOn(s.history, "resolve").mockImplementationOnce(async (...args) => {
      const listed = await native(...args);
      return { ...listed, summary: { ...listed.summary, sessionFile: listed.summary.sessionFile + ".other" } };
    });
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
  });

  it.each(kinds)("prevents initial native history-cache publication after %s", async (kind) => {
    const s = await setup();
    await s.history.refresh(s.workspaces.requireAvailable(s.one.id));
    const before = s.history.latest(s.one.id);
    const native = SessionManager.list.bind(SessionManager);
    vi.spyOn(SessionManager, "list").mockImplementationOnce(async (...args) => {
      const result = await native(...args); changes[kind](s); return result;
    });
    await expect(s.run()).rejects.toBeInstanceOf(AppError);
    expect(s.history.latest(s.one.id)).toBe(before);
    expect(s.registry.records).toEqual([s.source]);
  });

  it("rejects queued same-record source replacement before history IO", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.fork);
    const resolve = vi.spyOn(s.history, "resolve");
    s.source.sessionFile += ".replacement";
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(resolve).not.toHaveBeenCalled();
  });

  it("retains the source if fork construction fails and releases reservations", async () => {
    const s = await setup(2);
    vi.spyOn(s.factory, "openPersistent").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records).toEqual([s.source]);
    expect(existsSync(s.sessionFile)).toBe(true);
    (await s.run()).recheck();
  });

  it.each(kinds)("cleans only uncommitted fork work when construction loses access (%s)", async (kind) => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const native = s.factory.openPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (...args) => {
      candidate = await native(...args); entered.resolve(); await release.promise; return candidate;
    });
    const pending = s.run();
    await entered.promise; changes[kind](s); release.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(candidate?.teardownComplete).toBe(true);
    expect(s.registry.records).toEqual([s.source]);
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it("keeps both shared runtimes if a fork observer revokes access", async () => {
    const s = await setup();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") s.revokeRegrant(); });
    const close = vi.spyOn(s.registry, "close");
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(close).not.toHaveBeenCalled();
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed && existsSync(record.sessionFile))).toBe(true);
  });

  it("pins fork identity before shared observers", async () => {
    const s = await setup();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") event.record.sessionFile += ".changed"; });
    const close = vi.spyOn(s.registry, "close");
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(close).not.toHaveBeenCalled();
    expect(s.registry.records).toHaveLength(2);
  });

  it("keeps both histories when the committed fork snapshot fails", async () => {
    const s = await setup();
    vi.spyOn(s.registry, "getState").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed && existsSync(record.sessionFile))).toBe(true);
  });

  it.each(kinds)("finishes admitted source teardown but prevents deletion after %s", async (kind) => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const native = s.source.runtime.dispose.bind(s.source.runtime);
    vi.spyOn(s.source.runtime, "dispose").mockImplementationOnce(async () => {
      entered.resolve(); await release.promise; await native();
    });
    const remove = vi.spyOn(s.history, "delete");
    const pending = s.run();
    await entered.promise; changes[kind](s); release.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(remove).not.toHaveBeenCalled();
    expect(s.source.runtime.teardownComplete).toBe(true);
    expect(s.registry.get(s.source.id)).toBeUndefined();
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.registry.records).toHaveLength(1);
    expect(s.registry.records[0]!.runtime.disposed).toBe(false);
  });

  it.each(kinds)("checks again immediately before source teardown after %s", async (kind) => {
    const s = await setup();
    const native = s.registry.close.bind(s.registry);
    vi.spyOn(s.registry, "close").mockImplementationOnce(async (...args) => { changes[kind](s); return native(...args); });
    const dispose = vi.spyOn(s.source.runtime, "dispose");
    const remove = vi.spyOn(s.history, "delete");
    await expect(s.run()).rejects.toBeInstanceOf(AppError);
    expect(dispose).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(s.registry.records).toHaveLength(2);
    expect(s.registry.records.every((record) => !record.runtime.disposed)).toBe(true);
  });

  it("does not delete source history after a native teardown fault", async () => {
    const s = await setup();
    const native = s.source.runtime.dispose.bind(s.source.runtime);
    vi.spyOn(s.source.runtime, "dispose").mockImplementationOnce(async () => { await native(); throw new Error("private teardown fault"); });
    const remove = vi.spyOn(s.history, "delete");
    await expect(s.run()).rejects.toBeInstanceOf(AppError);
    expect(remove).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.registry.records).toHaveLength(1);
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`guards ${failing ? "failed" : "successful"} deletion history waits after source removal (%s)`, async (kind) => {
      const s = await setup();
      const entered = deferred(); const release = deferred();
      const native = s.history.resolve.bind(s.history);
      vi.spyOn(s.history, "resolve").mockImplementationOnce(native).mockImplementationOnce(async (...args) => {
        entered.resolve(); await release.promise;
        if (failing) throw new Error("private delete listing fault");
        return native(...args);
      });
      vi.mocked(unlink).mockClear();
      const pending = s.run();
      await entered.promise; changes[kind](s); release.resolve();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(unlink).not.toHaveBeenCalled();
      expect(existsSync(s.sessionFile)).toBe(true);
      expect(s.registry.records).toHaveLength(1);
    });
  }

  it("does not unlink a freshly remapped source ID", async () => {
    const s = await setup();
    const native = s.history.resolve.bind(s.history);
    vi.spyOn(s.history, "resolve").mockImplementationOnce(native).mockImplementationOnce(async (...args) => {
      const listed = await native(...args);
      const fork = s.registry.records[0]!;
      return { ...listed, summary: { ...listed.summary, sessionFile: fork.sessionFile } };
    });
    vi.mocked(unlink).mockClear();
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.registry.records.every((record) => existsSync(record.sessionFile))).toBe(true);
  });

  it("rechecks immediately after the final live-writer lookup, before unlink admission", async () => {
    const s = await setup();
    let arm = false;
    const history = new SessionHistory({ getLiveStatus: ({ id }) => {
      if (arm && id === s.source.id) s.revokeRegrant();
      return s.registry.get(id);
    } });
    const native = history.resolve.bind(history);
    vi.spyOn(history, "resolve").mockImplementationOnce(native).mockImplementationOnce(async (...args) => {
      const result = await native(...args); arm = true; return result;
    });
    const executor = new RewindCommandExecutor({ commands: s.commands, registry: s.registry, history, workspaces: s.workspaces });
    vi.mocked(unlink).mockClear();
    await expect(executor.execute(await s.commands.admit(s.alice.session.id, s.fork))).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.registry.records).toHaveLength(1);
  });

  it.each(kinds)("does not publish refreshed history after admitted unlink and %s", async (kind) => {
    const s = await setup();
    const native = SessionManager.list.bind(SessionManager);
    let before: ReturnType<SessionHistory["latest"]> | undefined;
    vi.spyOn(SessionManager, "list").mockImplementation(async (...args) => {
      const result = await native(...args);
      if (!existsSync(s.sessionFile)) { before = s.history.latest(s.one.id); changes[kind](s); }
      return result;
    });
    await expect(s.run()).rejects.toBeInstanceOf(AppError);
    expect(before).toBeDefined();
    expect(s.history.latest(s.one.id)).toBe(before);
    expect(existsSync(s.sessionFile)).toBe(false);
    expect(s.registry.records[0]!.runtime.disposed).toBe(false);
  });

  it("suppresses post-unlink completion on revocation without undoing shared deletion", async () => {
    const s = await setup();
    vi.mocked(unlink).mockImplementationOnce(async (file) => { await actualFs.unlink(file); s.revokeRegrant(); });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existsSync(s.sessionFile)).toBe(false);
    expect(s.registry.records).toHaveLength(1);
    expect(existsSync(s.registry.records[0]!.sessionFile)).toBe(true);
  });

  it("keeps the committed fork and source history on unlink failure", async () => {
    const s = await setup();
    vi.mocked(unlink).mockRejectedValueOnce(Object.assign(new Error("private unlink fault"), { code: "EACCES" }));
    await expect(s.run()).rejects.toBeInstanceOf(AppError);
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.registry.records).toHaveLength(1);
    expect(s.registry.records[0]!.runtime.disposed).toBe(false);
  });

  it("blocks deletion if the source is reopened, even when closed again (ABA)", async () => {
    const s = await setup();
    const native = s.history.delete.bind(s.history);
    vi.spyOn(s.history, "delete").mockImplementationOnce(async (...args) => {
      await s.registry.open(await s.workspaces.requireUsable(s.one.id), s.sessionFile);
      await s.registry.close(s.source.id);
      return native(...args);
    });
    vi.mocked(unlink).mockClear();
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it.each(["source", "fork"])("retains %s identity through final delivery", async (which) => {
    const s = await setup();
    const result = await s.run();
    const record = which === "source" ? s.source : s.registry.get(result.response.conversation.id)!;
    record.sessionFile += ".replacement";
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(kinds)("retains original access through final delivery after %s", async (kind) => {
    const s = await setup();
    const result = await s.run();
    changes[kind](s);
    expect(result.recheck).toThrow();
    expect(s.registry.records).toHaveLength(1);
    expect(s.registry.records[0]!.runtime.disposed).toBe(false);
  });

  it.each(["unchanged", "revoke-regrant", "source-replacement", "fork-replacement"])("guards projected blocked state/history results after %s without cancelling shared work", async (change) => {
    vi.useFakeTimers();
    const s = await setup();
    const result = await s.run();
    const state = s.projections.state(s.alice.session.id, result);
    const historySource = { response: { type: "history" as const, workspaceId: s.one.id, conversations: [...result.history] }, recheck: result.recheck };
    const history = s.projections.history(s.alice.session.id, historySource);
    const { socket, delivery } = s.client();
    const stateAudience = { kind: "workspace" as const, workspaceId: s.one.id, recheck: state.recheck };
    const historyAudience = { kind: "workspace" as const, workspaceId: s.one.id, recheck: history.recheck };
    expect(state.response.type).toBe("user.state");
    expect(history.response.type).toBe("user.history");
    expect(delivery.send(result.response, { ...stateAudience, recheck: result.recheck })).toBe(false);
    expect(delivery.send(historySource.response, { ...historyAudience, recheck: result.recheck })).toBe(false);
    expect(delivery.send(state.response, stateAudience)).toBe(true);
    expect(delivery.send(history.response, historyAudience)).toBe(true);
    expect(delivery.queuedBytes).toBeGreaterThan(0);
    if (change === "revoke-regrant") s.revokeRegrant();
    if (change === "source-replacement") s.source.sessionFile += ".replacement";
    if (change === "fork-replacement") s.registry.get(result.response.conversation.id)!.sessionFile += ".replacement";
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(25);
    expect(delivery.queuedBytes).toBe(0);
    expect(socket.sent).toEqual(change === "unchanged" ? [state.response, history.response] : []);
    expect(delivery.send(state.response, stateAudience)).toBe(change === "unchanged");
    expect(delivery.send(history.response, historyAudience)).toBe(change === "unchanged");
    expect(s.registry.records[0]!.runtime.disposed).toBe(false);
  });

  it.each(["busy", "job", "invalid-target", "capacity"])("preserves existing %s rules", async (kind) => {
    const s = await setup(kind === "capacity" ? 1 : 10);
    if (kind === "busy") s.source.status = "streaming";
    if (kind === "job") Object.defineProperty(s.source, "owner", { value: { jobId: "job", runId: "run" }, configurable: true });
    const command = { ...s.fork, ...(kind === "invalid-target" ? { entryId: "ffffffff" } : {}) };
    const execute = async () => s.executor.execute(await s.commands.admit(s.alice.session.id, command));
    await expect(execute()).rejects.toBeInstanceOf(AppError);
    expect(s.registry.records).toEqual([s.source]);
    expect(existsSync(s.sessionFile)).toBe(true);
    if (kind === "busy") s.source.status = "idle";
    if (kind === "job") Object.defineProperty(s.source, "owner", { value: undefined });
  });
});

