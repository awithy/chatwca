import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { LiveCommandExecutor } from "../../src/server/auth/live-commands.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type { ClientCommand } from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, access: vi.fn(actual.access) };
});
const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const ALICE = "member-alice";
const BOB = "member-bob";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.mocked(access).mockReset().mockImplementation(actualFs.access);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});
const error = (code: string) => expect.objectContaining({ code });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Real SQLite, sessions, registry and pinned Pi; only worker startup/model IO are synthetic. */
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-live-command-"));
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
  const faux = fauxProvider({ provider: "live-command-faux", tokensPerSecond: 100_000 });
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
  const registry = new ConversationRegistry({ runtimeFactory: factory, refreshHistory, onListenerError: listenerErrors, now: () => now });
  cleanups.push(() => registry.dispose());
  const history = new SessionHistory();
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new LiveCommandExecutor({ commands, registry });
  const record = await registry.create(await workspaces.requireUsable(one.id));
  faux.setResponses([fauxAssistantMessage("Shared persisted reply")]);
  await record.runtime.prompt("Another member's shared prompt");
  // Materialize and stabilize all initial durability/title/history bookkeeping.
  await registry.getState(record.id);
  refreshHistory.mockClear();
  const append = vi.spyOn(record.session.sessionManager, "appendSessionInfo");
  const branch = vi.spyOn(record.session.sessionManager, "getBranch");
  branch.mockClear();
  const state: ClientCommand = { type: "conversation.state", requestId: "state", conversationId: record.id };
  const rename: ClientCommand = { type: "conversation.rename", requestId: "rename", conversationId: record.id, title: "Shared renamed title" };
  return {
    root, sessions, alice, bob, admin, workspaces, one, two, memberships, sandboxReady,
    commands, executor, registry, record, append, branch, refreshHistory, listenerErrors,
    state, rename, history, tick: () => { now += 100; },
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
async function admit(s: Setup, command: ClientCommand = s.state) { return s.commands.admit(s.alice.session.id, command); }

function pauseAccess(s: Setup, failing = false) {
  const entered = deferred();
  const release = deferred();
  vi.mocked(access).mockImplementation(async (file, mode) => {
    if (file === s.record.sessionFile) {
      entered.resolve();
      await release.promise;
      if (failing) throw Object.assign(new Error("private filesystem error"), { code: "EACCES" });
    }
    return actualFs.access(file, mode);
  });
  return { entered: entered.promise, release: release.resolve };
}

describe("LiveCommandExecutor with real registry and pinned Pi", () => {
  it("reads shared state as member/admin, without another workspace member reading or renaming", async () => {
    const s = await setup();
    for (const sessionId of [s.alice.session.id, s.admin.session.id]) {
      const result = await s.executor.execute(await s.commands.admit(sessionId, s.state));
      expect(result.response).toMatchObject({ type: "state", requestId: "state", conversation: {
        id: s.record.id, workspaceId: s.one.id, messages: [{ role: "user" }, { role: "assistant" }],
      } });
      expect(result.affectedWorkspaceId).toBeUndefined();
      result.recheck();
    }
    s.branch.mockClear();
    for (const command of [s.state, s.rename]) {
      await expect(s.commands.admit(s.bob.session.id, command)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    }
    expect(s.branch).not.toHaveBeenCalled();
    expect(s.append).not.toHaveBeenCalled();
  });

  it("renames another member's native session and retains the original delivery receipt", async () => {
    const s = await setup();
    const result = await s.executor.execute(await admit(s, s.rename));
    expect(s.append).toHaveBeenCalledExactlyOnceWith("Shared renamed title");
    expect(readFileSync(s.record.sessionFile, "utf8")).toContain('"name":"Shared renamed title"');
    expect(result.response.conversation.title).toBe("Shared renamed title");
    expect(result.affectedWorkspaceId).toBe(s.one.id);
    result.recheck();
    s.revokeRegrant();
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("executes detached frozen commands and returns deeply detached/frozen state", async () => {
    const s = await setup();
    const input = { ...s.rename };
    const receipt = await admit(s, input);
    input.title = "Changed by producer";
    const result = await s.executor.execute(receipt);
    s.record.title = "Later producer mutation";
    expect(result.response.conversation.title).toBe("Shared renamed title");
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response)).toBe(true);
    expect(Object.isFrozen(result.response.conversation.messages[0])).toBe(true);
    expect(Object.isFrozen(result.response.conversation.queue.steering)).toBe(true);
  });

  it.each(kinds)("blocks queued state/rename after %s before IO or mutation", async (kind) => {
    const s = await setup();
    const receipts = await Promise.all([admit(s), admit(s, s.rename)]);
    vi.mocked(access).mockClear();
    changes[kind](s);
    for (const receipt of receipts) await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(access).not.toHaveBeenCalled();
    expect(s.append).not.toHaveBeenCalled();
    expect(s.branch).not.toHaveBeenCalled();
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`rejects ${failing ? "failed" : "successful"} state IO after %s before serialization/LRU publication`, async (kind) => {
      const s = await setup();
      const receipt = await admit(s);
      const lastActiveAt = s.record.lastActiveAt;
      s.tick();
      const gate = pauseAccess(s, failing);
      const pending = s.executor.execute(receipt);
      await gate.entered;
      changes[kind](s);
      gate.release();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(s.record.lastActiveAt).toBe(lastActiveAt);
      expect(s.branch).not.toHaveBeenCalled();
      expect(s.refreshHistory).not.toHaveBeenCalled();
      expect(s.listenerErrors).not.toHaveBeenCalled();
    });
  }

  it("suppresses completion after an admitted rename, without undoing the shared persisted change", async () => {
    const s = await setup();
    const receipt = await admit(s, s.rename);
    const gate = pauseAccess(s);
    const pending = s.executor.execute(receipt);
    await gate.entered;
    expect(s.append).toHaveBeenCalledOnce();
    s.revokeRegrant();
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(readFileSync(s.record.sessionFile, "utf8")).toContain('"name":"Shared renamed title"');
    expect(s.branch).not.toHaveBeenCalled();
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it.each([false, true])("preserves the receipt inside a history refresh wait (failing=%s)", async (failing) => {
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
      if (failing) throw new Error("private history error");
      return [];
    });
    s.refreshHistory.mockImplementation(async (workspaceId, guard) => {
      await history.refresh(s.workspaces.requireAvailable(workspaceId), guard);
    });
    const pending = s.executor.execute(await admit(s, s.rename));
    await entered.promise;
    s.revokeRegrant();
    release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(history.latest(s.one.id)).toBe(original);
    expect(s.branch).not.toHaveBeenCalled();
    expect(s.listenerErrors).not.toHaveBeenCalled();
  });

  it("still reports best-effort refresh faults when access remains valid", async () => {
    const s = await setup();
    s.refreshHistory.mockRejectedValueOnce(new Error("synthetic refresh fault"));
    const result = await s.executor.execute(await admit(s, s.rename));
    expect(result.response.conversation.title).toBe("Shared renamed title");
    expect(s.listenerErrors).toHaveBeenCalledOnce();
    result.recheck();
  });

  it("pins the original live registry record across a close during state IO", async () => {
    const s = await setup();
    const receipt = await admit(s);
    const gate = pauseAccess(s);
    const pending = s.executor.execute(receipt);
    await gate.entered;
    await s.registry.close(s.record.id);
    s.branch.mockClear();
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.branch).not.toHaveBeenCalled();
  });

  it("checks the final synchronous native append boundary", async () => {
    const s = await setup();
    const receipt = await admit(s, s.rename);
    const original = s.record.session.sessionManager.getSessionName.bind(s.record.session.sessionManager);
    vi.spyOn(s.record.session.sessionManager, "getSessionName").mockImplementationOnce(() => {
      s.revokeRegrant();
      return original();
    });
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.append).not.toHaveBeenCalled();
  });

  it("revocation supersedes native persistence faults without returning an old failure", async () => {
    const s = await setup();
    s.append.mockImplementationOnce(() => {
      s.revokeRegrant();
      throw new Error("private append path");
    });
    await expect(s.executor.execute(await admit(s, s.rename))).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("handles a no-op rename with the same inner read guard", async () => {
    const s = await setup();
    s.record.session.sessionManager.appendSessionInfo(s.record.title);
    s.append.mockClear();
    const receipt = await admit(s, { ...s.rename, title: s.record.title });
    const gate = pauseAccess(s);
    const pending = s.executor.execute(receipt);
    await gate.entered;
    s.revokeRegrant();
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.append).not.toHaveBeenCalled();
    expect(s.branch).not.toHaveBeenCalled();
  });

  it("rejects copied/foreign receipts and unsupported commands without a legacy fallback", async () => {
    const s = await setup();
    const receipt = await admit(s);
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const foreignAuthorization = new AuthorizationService({
      accounts: new AccountDirectory(accountDocument()), sessions: s.sessions, memberships: s.memberships,
      workspaces: s.workspaces, registry: s.registry, history: s.history, sandboxReady: s.sandboxReady,
    });
    cleanups.push(() => foreignAuthorization.dispose());
    const foreign = new CommandAuthorization({ authorization: foreignAuthorization, registry: s.registry });
    const other = new LiveCommandExecutor({ commands: foreign, registry: s.registry });
    await expect(other.execute(receipt)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const unsupported = await s.commands.admit(s.admin.session.id, { type: "workspace.list", requestId: "r" });
    await expect(s.executor.execute(unsupported)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.branch).not.toHaveBeenCalled();
  });

  it("allows job output reads but not interactive rename for any role", async () => {
    const s = await setup();
    const lease = await s.registry.reserveRuntimeCapacity();
    const job = await s.registry.createJobConversation(await s.workspaces.requireUsable(s.one.id), { kind: "scheduled-job", jobId: "job", runId: "run" }, lease);
    const command = { ...s.state, conversationId: job.id };
    const result = await s.executor.execute(await admit(s, command));
    expect(result.response.conversation.owner).toEqual({ kind: "scheduled-job", jobId: "job", runId: "run" });
    for (const sessionId of [s.alice.session.id, s.admin.session.id]) {
      await expect(s.commands.admit(sessionId, { ...s.rename, conversationId: job.id })).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    }
  });

  it.each(["logout", "expiry", "sandboxOutage", "settings"] as const)("retains final delivery checks after %s", async (kind) => {
    const s = await setup();
    const result = await s.executor.execute(await admit(s));
    changes[kind](s);
    expect(result.recheck).toThrow(AppError);
  });

  it.each(["session", "sessionFile"] as const)("rejects a queued same-record %s replacement using the ORIGINAL admission", async (key) => {
    const s = await setup();
    const receipt = await admit(s);
    const session = s.record.session;
    const sessionFile = s.record.sessionFile;
    if (key === "session") s.record.session = { ...session } as typeof session;
    else s.record.sessionFile += ".replacement";
    vi.mocked(access).mockClear();
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(access).not.toHaveBeenCalled();
    expect(s.branch).not.toHaveBeenCalled();
    s.record.session = session;
    s.record.sessionFile = sessionFile;
  });

  it("keeps exact live identity through final delivery even for same-record Pi replacement", async () => {
    const s = await setup();
    const result = await s.executor.execute(await admit(s));
    const original = s.record.session;
    s.record.session = { ...original } as typeof original;
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    s.record.session = original;
    s.record.sessionFile += ".replacement";
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    s.record.sessionFile = original.sessionFile!;
  });

  it("rejects mismatched result identities without creating a new grant", async () => {
    const s = await setup();
    const state = await s.registry.getState(s.record.id);
    vi.spyOn(s.registry, "getState").mockResolvedValueOnce({ ...state, workspaceId: s.two.id });
    await expect(s.executor.execute(await admit(s))).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("rejects async/non-void guards before IO, captures callbacks, and pins same-record session replacement", async () => {
    const s = await setup();
    for (const recheck of [() => true, async () => { throw new Error("async rejection"); }]) {
      await expect(s.registry.getState(s.record.id, { recheck } as unknown as ConversationOperationGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
      await expect(s.registry.rename(s.record.id, "Denied", { recheck } as unknown as ConversationOperationGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    }
    expect(s.append).not.toHaveBeenCalled();
    let revoked = false;
    const guard = { recheck: () => { if (revoked) throw new AppError(ERROR_CODES.ACCESS_CHANGED); } };
    const gate = pauseAccess(s);
    const pending = s.registry.getState(s.record.id, guard);
    await gate.entered;
    guard.recheck = () => {};
    revoked = true;
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    vi.mocked(access).mockReset().mockImplementation(actualFs.access);
    const second = pauseAccess(s);
    const originalSession = s.record.session;
    const replacement = s.registry.getState(s.record.id, { recheck: () => {} });
    await second.entered;
    s.record.session = { ...originalSession } as typeof originalSession;
    second.release();
    await expect(replacement).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    s.record.session = originalSession;
  });
});
