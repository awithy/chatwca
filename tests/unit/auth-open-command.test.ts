import { mkdtempSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { OpenCommandExecutor } from "../../src/server/auth/open-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationOpenGuard, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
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
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-open-command-"));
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
  const faux = fauxProvider({ provider: "open-command-faux", tokensPerSecond: 100_000 });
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
  const executor = new OpenCommandExecutor({ commands, registry });
  const manager = SessionManager.create(one.path, workspaces.requireAvailable(one.id).sessionDirectory!);
  manager.appendMessage({ role: "user", content: "Shared persisted prompt", timestamp: 1_000 });
  const conversationId = manager.getSessionId();
  const sessionFile = manager.getSessionFile()!;
  const open = { type: "conversation.open" as const, requestId: "open", workspaceId: one.id, conversationId };
  const run = async (sessionId = alice.session.id) => executor.execute(await commands.admit(sessionId, open));
  const client = () => {
    const socket = new FakeSocket();
    const delivery = new AuthorizedOutbound({ socket, sessionId: alice.session.id, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { root, sessions, alice, bob, admin, workspaces, one, two, memberships, sandboxReady, authorization,
    commands, executor, registry, factory, refreshHistory, listenerErrors, history, projections, manager, sessionFile, conversationId, open, run, client,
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

// Actual SQLite, Pi JSONL, registry; synthetic workers. Not production auth/HTTP.
describe("OpenCommandExecutor", () => {
  it.each(["member", "admin"])("opens native shared history as %s and returns frozen original delivery", async (role) => {
    const s = await setup();
    const receipt = await s.commands.admit(role === "member" ? s.alice.session.id : s.admin.session.id, s.open);
    const result = await s.executor.execute(receipt);
    expect(result.response).toMatchObject({ type: "state", requestId: "open", conversation: {
      id: s.conversationId, workspaceId: s.one.id, durable: true, securityProfile: "workspace-sandboxed",
      messages: [{ role: "user" }],
    } });
    expect(Object.isFrozen(result.response.conversation.messages)).toBe(true);
    expect(s.registry.get(s.conversationId)?.sessionFile).toBe(s.sessionFile);
    result.recheck();
    // Original absent-conversation receipt is deliberately stale, not replaced.
    expect(() => s.commands.recheck(receipt)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    const fresh = await s.run(role === "member" ? s.alice.session.id : s.admin.session.id);
    fresh.recheck(); // Live open needs no new runtime or intentional transition.
    expect(s.registry.records).toHaveLength(1);
  });

  it("denies disjoint/forged scopes and executes only genuine frozen admissions", async () => {
    const s = await setup();
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.commands.admit(s.bob.session.id, s.open)).rejects.toBeInstanceOf(AppError);
    await expect(s.commands.admit(s.alice.session.id, { ...s.open, workspaceId: s.two.id })).rejects.toBeInstanceOf(AppError);
    const input = { ...s.open };
    const receipt = await s.commands.admit(s.alice.session.id, input);
    input.workspaceId = s.two.id;
    input.conversationId = "forged";
    input.requestId = "mutated";
    const other = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await other.admit(s.alice.session.id, s.open))).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await s.commands.admit(s.alice.session.id, { type: "workspace.list", requestId: "r" }))).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(construct).not.toHaveBeenCalled();
    expect((await s.executor.execute(receipt)).response.requestId).toBe("open");
  });

  it.each(kinds)("rejects queued persisted open after %s before runtime construction", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    const construct = vi.spyOn(s.factory, "openPersistent");
    changes[kind](s);
    await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(construct).not.toHaveBeenCalled();
    expect(s.registry.records).toEqual([]);
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`retains original checks over ${failing ? "failed" : "successful"} runtime construction after %s`, async (kind) => {
      const s = await setup();
      const entered = deferred(); const release = deferred();
      const native = s.factory.openPersistent.bind(s.factory);
      let candidate: Awaited<ReturnType<typeof native>> | undefined;
      vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
        if (!failing) candidate = await native(policy, file);
        entered.resolve(); await release.promise;
        if (failing) throw new Error("private construction failure");
        return candidate!;
      });
      const pending = s.run();
      await entered.promise;
      changes[kind](s); release.resolve();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(candidate?.teardownComplete ?? true).toBe(true);
      expect(s.registry.records).toEqual([]);
      expect(s.refreshHistory).not.toHaveBeenCalled();
    });
  }

  it.each([false, true])("rechecks successful/failed pre-open canonical IO (%s)", async (failing) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    const entered = deferred(); const release = deferred();
    vi.mocked(realpath).mockImplementation(async (file, options) => {
      if (file === s.sessionFile) {
        entered.resolve(); await release.promise;
        if (failing) throw Object.assign(new Error("private fs fault"), { code: "EACCES" });
      }
      return actualFs.realpath(file, options as never);
    });
    const construct = vi.spyOn(s.factory, "openPersistent");
    const pending = s.executor.execute(receipt);
    await entered.promise;
    s.revokeRegrant(); release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
  });

  it("rejects canonical target remapping instead of opening a replacement file", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    const replacement = SessionManager.create(s.one.path, s.workspaces.requireAvailable(s.one.id).sessionDirectory!);
    replacement.appendMessage({ role: "user", content: "replacement", timestamp: 1_001 });
    unlinkSync(s.sessionFile);
    symlinkSync(replacement.getSessionFile()!, s.sessionFile);
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
  });

  it("pins expected ID before publication even when persisted contents change after admission", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      candidate = await native(policy, file);
      vi.spyOn(candidate, "identity", "get").mockReturnValue({ ...candidate.identity, sessionId: "different-id" });
      return candidate;
    });
    const observed = vi.fn();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") observed(); });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(observed).not.toHaveBeenCalled();
    expect(candidate?.teardownComplete).toBe(true);
    expect(s.registry.records).toEqual([]);
  });

  it("rechecks candidate identity during registration canonicalization", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      candidate = await native(policy, file);
      const identity = { ...candidate.identity };
      vi.spyOn(candidate, "identity", "get").mockImplementation(() => identity);
      vi.mocked(realpath).mockImplementation(async (file, options) => {
        if (file === s.sessionFile) identity.sessionId = "changed-during-registration";
        return actualFs.realpath(file, options as never);
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(candidate?.teardownComplete).toBe(true);
    expect(s.registry.records).toEqual([]);
  });

  it.each([false, true])("rechecks original receipts across successful/failed registration IO (%s)", async (failing) => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const native = s.factory.openPersistent.bind(s.factory);
    let candidate: Awaited<ReturnType<typeof native>> | undefined;
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      candidate = await native(policy, file);
      vi.mocked(realpath).mockImplementation(async (file, options) => {
        if (file === s.sessionFile) {
          entered.resolve(); await release.promise;
          if (failing) throw Object.assign(new Error("private registration fault"), { code: "EACCES" });
        }
        return actualFs.realpath(file, options as never);
      });
      return candidate;
    });
    const pending = s.run();
    await entered.promise;
    s.revokeRegrant(); release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(candidate?.teardownComplete).toBe(true);
    expect(s.registry.records).toEqual([]);
  });

  it("rejects canonical remapping during registration before publishing another file owner", async () => {
    const s = await setup();
    const replacement = SessionManager.create(s.one.path, s.workspaces.requireAvailable(s.one.id).sessionDirectory!);
    replacement.appendMessage({ role: "user", content: "other", timestamp: 1_001 });
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      vi.mocked(realpath).mockImplementation(async (file, options) => {
        if (file === s.sessionFile) return replacement.getSessionFile()!;
        return actualFs.realpath(file, options as never);
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([]);
  });

  it("checks immediately before insertion after synchronous record serialization", async () => {
    const s = await setup();
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      const getName = candidate.session.sessionManager.getSessionName.bind(candidate.session.sessionManager);
      vi.spyOn(candidate.session.sessionManager, "getSessionName").mockImplementationOnce(() => {
        s.revokeRegrant(); return getName();
      });
      return candidate;
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records).toEqual([]);
  });

  it("does not borrow another request's pending open or dispose its eventual shared runtime", async () => {
    const s = await setup();
    const firstReceipt = await s.commands.admit(s.alice.session.id, s.open);
    const secondReceipt = await s.commands.admit(s.alice.session.id, s.open);
    const entered = deferred(); const release = deferred();
    const native = s.factory.openPersistent.bind(s.factory);
    const construct = vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file);
      entered.resolve(); await release.promise; return candidate;
    });
    const pending = s.executor.execute(firstReceipt);
    await entered.promise;
    await expect(s.executor.execute(secondReceipt)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    release.resolve();
    (await pending).recheck();
    expect(construct).toHaveBeenCalledOnce();
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it("rejects old absent identity when another open commits, without adopting it", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    const existing = await s.registry.open(await s.workspaces.requireUsable(s.one.id), s.sessionFile);
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existing.runtime.disposed).toBe(false);
    const construct = vi.spyOn(s.factory, "openPersistent");
    (await s.run()).recheck();
    expect(construct).not.toHaveBeenCalled();
  });

  it("pins registered identity before shared observers can mutate the same record", async () => {
    const s = await setup();
    s.registry.subscribe((event) => {
      if (event.type === "conversation.registered") event.record.sessionFile += ".replacement";
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("keeps committed runtime and lifecycle publication after observer revocation", async () => {
    const s = await setup();
    const observed = vi.fn();
    s.registry.subscribe((event) => {
      if (event.type === "conversation.registered") { s.revokeRegrant(); observed(); }
    });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(observed).toHaveBeenCalledOnce();
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it.each(kinds)("suppresses history cache/completion after post-commit %s, never cancels shared work", async (kind) => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const listSessions = vi.fn(SessionManager.list);
    const history = new SessionHistory({ listSessions });
    await history.refresh(s.workspaces.requireAvailable(s.one.id));
    const original = history.latest(s.one.id);
    listSessions.mockImplementationOnce(async () => { entered.resolve(); await release.promise; return []; });
    s.refreshHistory.mockImplementation(async (workspaceId, guard) => {
      await history.refresh(s.workspaces.requireAvailable(workspaceId), guard);
    });
    const pending = s.run();
    await entered.promise;
    changes[kind](s); release.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(history.latest(s.one.id)).toBe(original);
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it("rechecks after capacity eviction and releases its reservation after revocation", async () => {
    const s = await setup(1);
    const existing = await s.registry.create(await s.workspaces.requireUsable(s.one.id));
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    const entered = deferred(); const release = deferred();
    const native = existing.runtime.dispose.bind(existing.runtime);
    vi.spyOn(existing.runtime, "dispose").mockImplementationOnce(async () => { entered.resolve(); await release.promise; await native(); });
    const construct = vi.spyOn(s.factory, "openPersistent");
    const pending = s.executor.execute(receipt);
    await entered.promise;
    s.revokeRegrant(); release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(construct).not.toHaveBeenCalled();
    expect(existing.runtime.teardownComplete).toBe(true);
    (await s.run()).recheck();
  });

  it("releases capacity and pending-open ownership after native construction failure", async () => {
    const s = await setup(1);
    vi.spyOn(s.factory, "openPersistent").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records).toEqual([]);
    (await s.run()).recheck();
  });

  it("does not expose the persisted-open transition seam to live or unrelated receipts", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    expect(() => s.commands.openWorkspaceRecheck({ ...receipt })).toThrow(error(ERROR_CODES.FORBIDDEN));
    (await s.executor.execute(receipt)).recheck();
    const live = await s.commands.admit(s.alice.session.id, s.open);
    expect(() => s.commands.openWorkspaceRecheck(live)).toThrow(error(ERROR_CODES.INVALID_COMMAND));
    const state = await s.commands.admit(s.alice.session.id, { type: "conversation.state", requestId: "state", conversationId: s.conversationId });
    expect(() => s.commands.openWorkspaceRecheck(state)).toThrow(error(ERROR_CODES.INVALID_COMMAND));
  });

  it("does not dispose committed work after a state-read failure", async () => {
    const s = await setup();
    vi.spyOn(s.registry, "getState").mockRejectedValueOnce(new AppError(ERROR_CODES.SESSION_UNAVAILABLE));
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.SESSION_UNAVAILABLE));
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it.each(kinds)("invalidates completed responses after %s without cancelling shared work", async (kind) => {
    const s = await setup();
    const result = await s.run();
    changes[kind](s);
    expect(result.recheck).toThrow();
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });

  it("pins same-record session identity through live open and final delivery", async () => {
    const s = await setup();
    await s.run();
    const receipt = await s.commands.admit(s.alice.session.id, s.open);
    const record = s.registry.get(s.conversationId)!;
    const result = await s.executor.execute(receipt);
    record.sessionFile += ".replacement";
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(["unchanged", "revoke-regrant", "identity-replacement"])("guards projected blocked open results after %s and keeps the shared runtime", async (change) => {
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

  it("captures guard callbacks and expected ID before waits", async () => {
    const s = await setup();
    const entered = deferred(); const release = deferred();
    const native = s.factory.openPersistent.bind(s.factory);
    vi.spyOn(s.factory, "openPersistent").mockImplementationOnce(async (policy, file) => {
      const candidate = await native(policy, file); entered.resolve(); await release.promise; return candidate;
    });
    const registered = vi.fn();
    const guard: { conversationId: string; recheck(): void; registered(record: unknown): void } = {
      conversationId: s.conversationId, recheck: vi.fn(), registered,
    };
    const pending = s.registry.open(await s.workspaces.requireUsable(s.one.id), s.sessionFile, guard);
    await entered.promise;
    guard.conversationId = "replacement";
    guard.recheck = () => { throw new Error("replacement callback"); };
    guard.registered = () => { throw new Error("replacement callback"); };
    release.resolve();
    const record = await pending;
    expect(registered).toHaveBeenCalledExactlyOnceWith(record);
  });

  it.each([null, {}, { recheck: async () => {}, registered: () => {} }, { recheck: () => 1, registered: () => {} }, { recheck: () => {} }])("rejects malformed guards before construction (%j)", async (guard) => {
    const s = await setup();
    const construct = vi.spyOn(s.factory, "openPersistent");
    await expect(s.registry.open(await s.workspaces.requireUsable(s.one.id), s.sessionFile, guard as unknown as ConversationOpenGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(construct).not.toHaveBeenCalled();
  });

  it.each([() => 1, async () => { throw new Error("private async fault"); }])("rejects non-void commit callbacks without tearing down committed work", async (registered) => {
    const s = await setup();
    const observed = vi.fn();
    s.registry.subscribe((event) => { if (event.type === "conversation.registered") observed(); });
    await expect(s.registry.open(await s.workspaces.requireUsable(s.one.id), s.sessionFile, {
      conversationId: s.conversationId, recheck: () => {}, registered,
    } as ConversationOpenGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(observed).toHaveBeenCalledOnce();
    expect(s.registry.records[0]?.runtime.disposed).toBe(false);
  });
});

