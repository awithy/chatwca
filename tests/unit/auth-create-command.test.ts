import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CreateCommandExecutor } from "../../src/server/auth/create-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationCreateGuard, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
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
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-create-command-"));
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
  const faux = fauxProvider({ provider: "create-command-faux", tokensPerSecond: 100_000 });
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
  const executor = new CreateCommandExecutor({ commands, registry });
  const create = { type: "conversation.create" as const, requestId: "create", workspaceId: one.id };
  const run = async (sessionId = alice.session.id) => executor.execute(await commands.admit(sessionId, create));
  const client = () => {
    const socket = new FakeSocket();
    const delivery = new AuthorizedOutbound({ socket, sessionId: alice.session.id, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { root, sessions, alice, bob, admin, workspaces, one, two, memberships, sandboxReady, authorization,
    commands, executor, registry, factory, refreshHistory, listenerErrors, history, projections, create, run, client,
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

// Real registry/Pi persistence, synthetic worker startup. Not production auth/HTTP.
describe("CreateCommandExecutor", () => {
  it.each(["member", "admin"])("creates a shared sandbox runtime as %s and pins original delivery", async (role) => {
    const s = await setup();
    const result = await s.run(role === "member" ? s.alice.session.id : s.admin.session.id);
    const state = result.response.conversation;
    expect(result.response).toMatchObject({ type: "state", requestId: "create", conversation: { workspaceId: s.one.id, messages: [], securityProfile: "workspace-sandboxed" } });
    expect(s.registry.get(state.id)?.sessionFile).toBe(state.sessionFile);
    expect(result.affectedWorkspaceId).toBe(s.one.id);
    expect(s.refreshHistory).toHaveBeenCalledExactlyOnceWith(s.one.id, { recheck: expect.any(Function) });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(state.messages)).toBe(true);
    expect(Object.isFrozen(state)).toBe(true);
    result.recheck();
    s.revokeRegrant();
    if (role === "member") expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    else result.recheck();
    expect(s.registry.get(state.id)?.runtime.disposed).toBe(false);
  });

  it("denies disjoint users, raw tokens and injected fields before construction", async () => {
    const s = await setup();
    const construct = vi.spyOn(s.factory, "createPersistent");
    await expect(s.commands.admit(s.bob.session.id, s.create)).rejects.toBeInstanceOf(AppError);
    await expect(s.commands.admit(s.alice.token, s.create)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    await expect(s.commands.admit(s.alice.session.id, { ...s.create, author: { kind: "unknown" } })).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(construct).not.toHaveBeenCalled();
  });

  it("executes frozen commands only, rejecting copied, foreign and unsupported receipts", async () => {
    const s = await setup();
    const input = { ...s.create };
    const receipt = await s.commands.admit(s.alice.session.id, input);
    input.workspaceId = s.two.id;
    input.requestId = "mutated";
    const other = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await other.admit(s.alice.session.id, s.create))).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await s.commands.admit(s.alice.session.id, { type: "workspace.list", requestId: "r" }))).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect((await s.executor.execute(receipt)).response).toMatchObject({ requestId: "create", conversation: { workspaceId: s.one.id } });
  });

  it.each(kinds)("rejects queued creation after %s before factory IO", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.create);
    const construct = vi.spyOn(s.factory, "createPersistent");
    changes[kind](s);
    await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(construct).not.toHaveBeenCalled();
    expect(s.registry.records).toEqual([]);
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`rejects ${failing ? "failed" : "successful"} construction after %s and disposes only uncommitted candidates`, async (kind) => {
      const s = await setup();
      const entered = deferred();
      const release = deferred();
      const native = s.factory.createPersistent.bind(s.factory);
      let candidate: Awaited<ReturnType<typeof native>> | undefined;
      vi.spyOn(s.factory, "createPersistent").mockImplementationOnce(async (policy) => {
        if (!failing) candidate = await native(policy);
        entered.resolve();
        await release.promise;
        if (failing) throw new Error("private factory failure");
        return candidate!;
      });
      const pending = s.run();
      await entered.promise;
      changes[kind](s);
      release.resolve();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(candidate?.teardownComplete ?? true).toBe(true);
      expect(s.registry.records).toEqual([]);
      expect(s.refreshHistory).not.toHaveBeenCalled();
    });
  }

  it.each([false, true])("retains original receipt across canonical registration IO, including failures (%s)", async (failing) => {
    const s = await setup();
    const entered = deferred();
    const release = deferred();
    const native = s.factory.createPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "createPersistent").mockImplementationOnce(async (policy) => {
      candidate = await native(policy);
      vi.mocked(realpath).mockImplementation(async (file, options) => {
        if (file === candidate!.identity.sessionFile) {
          entered.resolve();
          await release.promise;
          if (failing) throw Object.assign(new Error("private fs failure"), { code: "EACCES" });
        }
        return actualFs.realpath(file, options as never);
      });
      return candidate;
    });
    const pending = s.run();
    await entered.promise;
    s.revokeRegrant();
    release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(candidate?.teardownComplete).toBe(true);
    expect(s.registry.records).toEqual([]);
  });

  it("checks immediately before insertion, after synchronous record serialization", async () => {
    const s = await setup();
    const native = s.factory.createPersistent.bind(s.factory);
    vi.spyOn(s.factory, "createPersistent").mockImplementationOnce(async (policy) => {
      const candidate = await native(policy);
      const getName = candidate.session.sessionManager.getSessionName.bind(candidate.session.sessionManager);
      vi.spyOn(candidate.session.sessionManager, "getSessionName").mockImplementationOnce(() => {
        s.revokeRegrant();
        return getName();
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([]);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("keeps committed runtime and shared publication after synchronous observer revocation", async () => {
    const s = await setup();
    const observed = vi.fn();
    s.registry.subscribe((event) => {
      if (event.type === "conversation.registered") { observed(); s.revokeRegrant(); }
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(observed).toHaveBeenCalledOnce();
    expect(s.registry.records).toHaveLength(1);
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it.each(kinds)("keeps committed shared work but blocks history cache/completion after %s", async (kind) => {
    const s = await setup();
    const entered = deferred();
    const release = deferred();
    const listSessions = vi.fn(SessionManager.list);
    const history = new SessionHistory({ listSessions });
    await history.refresh(s.workspaces.requireAvailable(s.one.id));
    const original = history.latest(s.one.id);
    listSessions.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return [];
    });
    s.refreshHistory.mockImplementation(async (workspaceId, guard) => {
      await history.refresh(s.workspaces.requireAvailable(workspaceId), guard);
    });
    const pending = s.run();
    await entered.promise;
    changes[kind](s);
    release.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(history.latest(s.one.id)).toBe(original);
    expect(s.registry.records).toHaveLength(1);
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
    expect(s.listenerErrors).not.toHaveBeenCalled();
  });

  it("rechecks after admitted capacity eviction before constructing another runtime", async () => {
    const s = await setup(1);
    const existing = await s.registry.create(await s.workspaces.requireUsable(s.one.id));
    const receipt = await s.commands.admit(s.alice.session.id, s.create);
    const entered = deferred();
    const release = deferred();
    const native = existing.runtime.dispose.bind(existing.runtime);
    vi.spyOn(existing.runtime, "dispose").mockImplementationOnce(async () => {
      entered.resolve(); await release.promise; await native();
    });
    const construct = vi.spyOn(s.factory, "createPersistent");
    const pending = s.executor.execute(receipt);
    await entered.promise;
    s.revokeRegrant();
    release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
    expect(existing.runtime.teardownComplete).toBe(true);
    expect(s.registry.records).toEqual([]);
    // Reservation was released even on revocation; other members can continue.
    expect((await s.run()).response.conversation.workspaceId).toBe(s.one.id);
  });

  it("does not dispose a committed runtime when its post-registration state read fails", async () => {
    const s = await setup();
    vi.spyOn(s.registry, "getState").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records).toHaveLength(1);
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it("pins identity before shared observers can replace the same record", async () => {
    const s = await setup();
    s.registry.subscribe((event) => {
      if (event.type === "conversation.registered") {
        // Same-record replacement must not acquire authority to send new state.
        event.record.sessionFile += ".replacement";
      }
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("retains exact live identity through final delivery, not just original workspace access", async () => {
    const s = await setup();
    const result = await s.run();
    const record = s.registry.get(result.response.conversation.id)!;
    await s.registry.close(record.id);
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(["unchanged", "revoke-regrant", "identity-replacement"])("guards projected buffered creation responses after %s and preserves shared runtime", async (change) => {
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
    if (change === "identity-replacement") s.registry.get(result.response.conversation.id)!.sessionFile += ".replacement";
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(25);
    expect(delivery.queuedBytes).toBe(0);
    expect(socket.sent).toEqual(change === "unchanged" ? [projected.response] : []);
    expect(delivery.send(projected.response, audience)).toBe(change === "unchanged");
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it.each(kinds)("invalidates completed original responses after %s without aborting shared work", async (kind) => {
    const s = await setup();
    const result = await s.run();
    changes[kind](s);
    expect(result.recheck).toThrow();
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it("rejects runtime identity changes during canonicalization before publication", async () => {
    const s = await setup();
    const native = s.factory.createPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "createPersistent").mockImplementationOnce(async (policy) => {
      candidate = await native(policy);
      const original = candidate.identity;
      const changing = { ...original };
      vi.spyOn(candidate, "identity", "get").mockImplementation(() => changing);
      vi.mocked(realpath).mockImplementation(async (file, options) => {
        if (file === original.sessionFile) changing.sessionId = "replacement";
        return actualFs.realpath(file, options as never);
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([]);
    expect(candidate?.teardownComplete).toBe(true);
  });

  it("rejects a new candidate with duplicate identity without touching the existing writer", async () => {
    const s = await setup();
    const existing = await s.registry.create(await s.workspaces.requireUsable(s.one.id));
    const native = s.factory.createPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "createPersistent").mockImplementationOnce(async (policy) => {
      candidate = await native(policy);
      vi.spyOn(candidate, "identity", "get").mockReturnValue(existing.runtime.identity);
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([existing]);
    expect(existing.runtime.disposed).toBe(false);
    expect(candidate?.teardownComplete).toBe(true);
  });

  it("captures guard callbacks before waits, including the commit callback", async () => {
    const s = await setup();
    const entered = deferred();
    const release = deferred();
    const native = s.factory.createPersistent.bind(s.factory);
    vi.spyOn(s.factory, "createPersistent").mockImplementationOnce(async (policy) => {
      const candidate = await native(policy);
      entered.resolve(); await release.promise; return candidate;
    });
    const registered = vi.fn();
    const guard: ConversationCreateGuard = { recheck: vi.fn(), registered };
    const pending = s.registry.create(await s.workspaces.requireUsable(s.one.id), guard);
    await entered.promise;
    guard.recheck = () => { throw new Error("replacement callback"); };
    guard.registered = () => { throw new Error("replacement callback"); };
    release.resolve();
    const record = await pending;
    expect(registered).toHaveBeenCalledExactlyOnceWith(record);
  });

  it.each([() => 1, async () => { throw new Error("private async callback"); }])("rejects non-void commit callbacks without suppressing shared events or tearing down committed work", async (registered) => {
    const s = await setup();
    const observed = vi.fn();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") observed(); });
    await expect(s.registry.create(await s.workspaces.requireUsable(s.one.id), { recheck: () => {}, registered } as ConversationCreateGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(observed).toHaveBeenCalledOnce();
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it("releases capacity after native construction failure without changing shared state", async () => {
    const s = await setup(1);
    vi.spyOn(s.factory, "createPersistent").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records).toEqual([]);
    expect((await s.run()).response.conversation.workspaceId).toBe(s.one.id);
  });

  it.each([null, {}, { recheck: async () => {}, registered: () => {} }, { recheck: () => 1, registered: () => {} }, { recheck: () => {} }])("rejects malformed guards before construction (%j)", async (guard) => {
    const s = await setup();
    const construct = vi.spyOn(s.factory, "createPersistent");
    await expect(s.registry.create(await s.workspaces.requireUsable(s.one.id), guard as unknown as ConversationCreateGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(construct).not.toHaveBeenCalled();
  });
});
