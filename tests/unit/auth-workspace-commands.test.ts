import { accessSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { WorkspaceCommandExecutor } from "../../src/server/auth/workspace-commands.js";
import { openDatabase } from "../../src/server/database.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { ERROR_CODES } from "../../src/shared/errors.js";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { accountDocument } from "../fixtures/auth.js";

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
function setup(persistent = false) {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-workspace-command-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const directory of [work, data, pi, ...["one", "two", "new", "mount"].map((name) => path.join(work, name))]) mkdirSync(directory, { recursive: true });
  const database = openDatabase(data, persistent ? undefined : ":memory:");
  cleanups.push(() => database.close());
  const accounts = new AccountDirectory(accountDocument());
  let now = 1000;
  const sessions = new SessionService(accounts, () => now);
  cleanups.push(() => sessions.dispose());
  const admin = sessions.issue("operator");
  const alice = sessions.issue("member-alice");
  const fileSystem = {
    realpath: vi.fn((target: string) => realpathSync(target)),
    stat: vi.fn((target: string) => statSync(target)),
    access: vi.fn((target: string, mode: number) => accessSync(target, mode)),
  };
  const sandboxAdmission = { admit: vi.fn(async (): Promise<void> => {}), admitMount: vi.fn(async (): Promise<void> => {}) };
  let id = 0;
  const clock = vi.fn(() => 1000);
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`, clock, fileSystem,
    sandboxAdmission,
    policy: { mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [],
      authFileProtection: { paths: () => [path.join(work, "credentials")] } },
  });
  const one = workspaces.create({ name: "One", path: path.join(work, "one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(work, "two"), securityProfile: "workspace-sandboxed" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, ["member-alice"]);
  const registry = { get: vi.fn(() => undefined), getActiveOwner: vi.fn(() => undefined), hasLiveWorkspace: vi.fn(() => false) };
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history: { resolve: vi.fn() }, sandboxReady: () => true });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  const refreshSearch = vi.fn();
  const onWorkspacesChanged = vi.fn();
  const projections = new RoleProjections({ authorization, workspaces, config: () => { throw new Error("unused config"); } });
  const executor = new WorkspaceCommandExecutor({ commands, registry, workspaces, projections, refreshSearch, onWorkspacesChanged });
  const create = { type: "workspace.create" as const, requestId: "create", name: "New", path: path.join(work, "new"), sessionStorage: "workspace" as const, securityProfile: "workspace-sandboxed" as const };
  const update = { type: "workspace.update" as const, requestId: "update", workspaceId: one.id, name: "Renamed" };
  const remove = { type: "workspace.delete" as const, requestId: "delete", workspaceId: one.id };
  const run = async (command: ClientCommand, sessionId = admin.session.id) => executor.execute(await commands.admit(sessionId, command));
  fileSystem.realpath.mockClear(); fileSystem.stat.mockClear(); fileSystem.access.mockClear();
  return { root, work, data, database, accounts, sessions, admin, alice, workspaces, memberships, one, two, registry, authorization, projections,
    commands, executor, fileSystem, sandboxAdmission, clock, refreshSearch, onWorkspacesChanged, create, update, remove, run,
    expire: () => { now += SESSION_LIFETIME_MS; } };
}

describe("WorkspaceCommandExecutor genuine admission and commits", () => {
  it.each(["create", "update", "remove"] as const)("denies user %s before repository, filesystem, or job-reference reads", async (operation) => {
    const s = setup();
    const write = vi.spyOn(s.workspaces, operation === "remove" ? "delete" : operation);
    await expect(s.run(s[operation], s.alice.session.id)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(write).not.toHaveBeenCalled();
    expect(s.fileSystem.realpath).not.toHaveBeenCalled();
    expect(s.registry.hasLiveWorkspace).not.toHaveBeenCalled();
    expect(s.refreshSearch).not.toHaveBeenCalled();
    expect(s.onWorkspacesChanged).not.toHaveBeenCalled();
    expect(s.database.connection.prepare("SELECT COUNT(*) AS count FROM workspaces").get()).toEqual({ count: 2 });
  });

  it("creates, renames, deletes, and returns detached correlated acks with independent invalidations", async () => {
    const s = setup();
    for (const command of [s.create, s.update, s.remove]) {
      const result = await s.run(command);
      if (command.type === "workspace.delete") {
        expect(result.response).toEqual({ type: "ack", requestId: command.requestId, command: command.type });
      } else {
        expect(result.response).toMatchObject({ type: "workspaces", requestId: command.requestId });
      }
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.response)).toBe(true);
      result.recheck();
    }
    expect(s.workspaces.list().map((workspace) => workspace.name).sort()).toEqual(["New", "Two"]);
    expect(s.database.connection.prepare("SELECT user_id FROM workspace_memberships WHERE workspace_id = ?").all(s.one.id)).toEqual([]);
    expect(s.refreshSearch.mock.calls).toEqual([[{}], [{ workspaceId: s.one.id }], [{}]]);
    expect(s.onWorkspacesChanged).toHaveBeenCalledTimes(3);
    expect(s.onWorkspacesChanged.mock.calls).toEqual([[], [], []]);
    // CRUD never creates/deletes workspace-local files, even with local storage.
    expect(readdirSync(path.join(s.work, "new"))).toEqual([]);
    expect(readdirSync(path.join(s.work, "one"))).toEqual([]);
  });

  it("executes the frozen admitted input, rejects copied/foreign receipts and unsupported commands", async () => {
    const s = setup();
    const input = { ...s.create, mounts: [{ name: "shared", source: path.join(s.work, "mount"), access: "read-only" as const }] };
    const admission = await s.commands.admit(s.admin.session.id, input);
    input.name = "tampered"; input.path = s.two.path; input.mounts[0]!.source = s.data;
    const result = await s.executor.execute(admission);
    const created = s.workspaces.list().find((workspace) => workspace.name === "New");
    expect(created?.mounts[0]?.source).toBe(path.join(s.work, "mount"));
    expect(Object.isFrozen(result.response)).toBe(true);
    if (result.response.type !== "workspaces") throw new Error("expected admin list");
    expect(Object.isFrozen(result.response.workspaces)).toBe(true);
    expect(Object.isFrozen(result.response.workspaces[0]?.mounts)).toBe(true);
    await expect(s.executor.execute({ ...admission })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const foreign = await new CommandAuthorization({ authorization: s.authorization, registry: s.registry }).admit(s.admin.session.id, s.update);
    await expect(s.executor.execute(foreign)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute(await s.commands.admit(s.admin.session.id, { type: "workspace.list", requestId: "list" }))).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
  });

  it.each(["create", "update", "remove"] as const)("rejects queued %s after logout without probing or changing state", async (operation) => {
    const s = setup();
    const admission = await s.commands.admit(s.admin.session.id, s[operation]);
    s.sessions.logout(s.admin.token);
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(s.fileSystem.realpath).not.toHaveBeenCalled();
    expect(s.registry.hasLiveWorkspace).not.toHaveBeenCalled();
    expect(s.database.connection.prepare("SELECT name FROM workspaces ORDER BY name").all()).toEqual([{ name: "One" }, { name: "Two" }]);
    expect(readdirSync(path.join(s.work, "new"))).toEqual([]);
  });
});

describe("WorkspaceCommandExecutor actual mutation boundaries", () => {
  it.each(["create", "update"] as const)("rejects %s when logout wins at the real pre-write clock boundary", async (operation) => {
    const s = setup();
    s.clock.mockImplementationOnce(() => { s.sessions.logout(s.admin.token); return 2000; });
    await expect(s.run(s[operation])).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(s.database.connection.prepare("SELECT name FROM workspaces ORDER BY name").all()).toEqual([{ name: "One" }, { name: "Two" }]);
    expect(s.onWorkspacesChanged).not.toHaveBeenCalled();
  });

  it("checks inside the SQLite deletion transaction, not just before dispatch", async () => {
    const s = setup();
    const live = s.registry.hasLiveWorkspace;
    live.mockImplementation(() => {
      if (s.database.connection.inTransaction) s.sessions.logout(s.admin.token);
      return false;
    });
    await expect(s.run(s.remove)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(s.memberships.list(s.one.id)).toEqual(["member-alice"]);
    expect(s.workspaces.get(s.one.id).name).toBe("One");
  });

  it.each(["create", "update", "remove"] as const)("keeps committed %s and independent role refreshes after requester logout", async (operation) => {
    const s = setup();
    const refreshed: string[][] = [];
    s.refreshSearch.mockImplementationOnce(() => { s.sessions.logout(s.admin.token); });
    s.onWorkspacesChanged.mockImplementationOnce(() => {
      const view = s.projections.workspaces(s.alice.session.id);
      refreshed.push(view.response.workspaces.map((workspace) => workspace.name));
      view.recheck();
    });
    await expect(s.run(s[operation])).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(s.onWorkspacesChanged).toHaveBeenCalledOnce();
    expect(refreshed).toEqual([operation === "remove" ? [] : [operation === "update" ? "Renamed" : "One"]]);
    const names = s.workspaces.list().map((workspace) => workspace.name);
    expect(names).toContain(operation === "create" ? "New" : "Two");
    if (operation === "update") expect(names).toContain("Renamed");
    if (operation === "remove") expect(names).not.toContain("One");
  });

  it("cascades memberships before invalidation and never rolls back for logout in a commit listener", async () => {
    const s = setup();
    const observations: unknown[] = [];
    const original = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    cleanups.push(s.memberships.subscribe(() => {
      observations.push({ inTransaction: s.database.connection.inTransaction,
        rows: s.database.connection.prepare("SELECT * FROM workspace_memberships WHERE workspace_id = ?").all(s.one.id) });
      s.sessions.logout(s.admin.token);
    }));
    await expect(s.run(s.remove)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(observations).toEqual([{ inTransaction: false, rows: [] }]);
    expect(() => s.authorization.recheck(original)).toThrow();
    expect(s.refreshSearch).toHaveBeenCalledOnce();
    expect(s.onWorkspacesChanged).toHaveBeenCalledOnce();
  });

  it.each(["create", "update", "remove"] as const)("withholds original %s completion after logout/relogin", async (operation) => {
    const s = setup();
    const result = await s.run(s[operation]);
    s.sessions.logout(s.admin.token);
    const replacement = s.sessions.issue("operator");
    expect(() => result.recheck()).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    s.authorization.requireAdmin(replacement.session.id);
  });

  it("contains failed observer errors after commit and still performs independent invalidation", async () => {
    const s = setup();
    s.refreshSearch.mockImplementationOnce(() => { throw new Error("private search failure"); });
    s.onWorkspacesChanged.mockImplementationOnce(() => { throw new Error("private socket failure"); });
    const result = await s.run(s.update);
    result.recheck();
    expect(s.workspaces.get(s.one.id).name).toBe("Renamed");
    expect(s.onWorkspacesChanged).toHaveBeenCalledOnce();
  });

  it("rolls back a real multi-row create fault without invalidating or leaking SQL details", async () => {
    const s = setup();
    s.database.connection.exec("CREATE TRIGGER workspace_test_fault BEFORE INSERT ON workspace_mounts BEGIN SELECT RAISE(ABORT, 'private SQL/path canary'); END;");
    try {
      await s.run({ ...s.create, mounts: [{ name: "shared", source: path.join(s.work, "mount"), access: "read-only" }] });
      throw new Error("expected failure");
    } catch (failure) {
      expect(failure).toMatchObject({ code: ERROR_CODES.DATABASE_ERROR });
      expect(String(failure)).not.toContain("canary");
    }
    expect(s.workspaces.list()).toHaveLength(2);
    expect(s.database.connection.prepare("SELECT * FROM workspace_mounts").all()).toEqual([]);
    expect(s.refreshSearch).not.toHaveBeenCalled();
  });

  it("rejects nested create/update/delete so notifications cannot precede an outer rollback", async () => {
    const s = setup();
    for (const command of [s.create, s.update, s.remove]) {
      const admitted = await s.commands.admit(s.admin.session.id, command);
      s.database.connection.exec("BEGIN");
      try { await expect(s.executor.execute(admitted)).rejects.toThrow(); }
      finally { s.database.connection.exec("ROLLBACK"); }
    }
    expect(s.workspaces.get(s.one.id).name).toBe("One");
    expect(s.onWorkspacesChanged).not.toHaveBeenCalled();
  });

  it.each(["create", "update"] as const)("rejects credential-path exposure on %s without partial mutation", async (operation) => {
    const s = setup();
    const protectedRoot = path.join(s.work, "credentials");
    mkdirSync(protectedRoot);
    await expect(s.run({ ...s[operation], path: protectedRoot })).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    expect(s.workspaces.list()).toHaveLength(2);
    expect(s.workspaces.get(s.one.id).name).toBe("One");
    expect(s.refreshSearch).not.toHaveBeenCalled();
  });

  it("protects job references inside real SQLite deletion and permits deletion once removed", async () => {
    const s = setup();
    const jobs = new JobRepository(s.database.connection);
    const job = jobs.create({ name: "Referenced", workspaceId: s.one.id, prompt: "safe synthetic job", schedule: { kind: "interval", intervalMinutes: 1 }, enabled: false });
    await expect(s.run(s.remove)).rejects.toThrow(error(ERROR_CODES.WORKSPACE_BUSY));
    expect(s.memberships.list(s.one.id)).toEqual(["member-alice"]);
    expect(s.onWorkspacesChanged).not.toHaveBeenCalled();
    jobs.delete(job.id);
    await s.run(s.remove);
    expect(s.workspaces.list()).toHaveLength(1);
  });

  it("uses the trusted real registry: permits live rename but rejects policy changes/deletion", async () => {
    const s = setup();
    // An unrestricted disposable runtime avoids asserting untested real sandbox
    // isolation; no prompt or provider request is made in this CRUD test.
    s.workspaces.update(s.two.id, { securityProfile: "unrestricted", acknowledgeSecurityDowngrade: true });
    const faux = fauxProvider({ provider: "workspace-crud-test" });
    const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(s.root, "models.json") });
    modelRuntime.registerNativeProvider(faux.provider);
    const factory = await PiRuntimeFactory.create({ modelRuntime, agentDir: path.join(s.root, "pi"),
      serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }) }), sessionOptions: () => ({ model: faux.getModel() }) });
    const registry = new ConversationRegistry({ runtimeFactory: factory });
    cleanups.push(() => registry.dispose());
    const authorization = new AuthorizationService({ accounts: s.accounts, sessions: s.sessions, memberships: s.memberships, workspaces: s.workspaces, registry, history: { resolve: vi.fn() }, sandboxReady: () => true });
    cleanups.push(() => authorization.dispose());
    const commands = new CommandAuthorization({ authorization, registry });
    const projections = new RoleProjections({ authorization, workspaces: s.workspaces, config: () => { throw new Error("unused"); } });
    const executor = new WorkspaceCommandExecutor({ commands, registry, workspaces: s.workspaces, projections, refreshSearch: s.refreshSearch, onWorkspacesChanged: s.onWorkspacesChanged });
    const record = await registry.create(await s.workspaces.requireUsable(s.two.id));
    const run = async (command: ClientCommand) => executor.execute(await commands.admit(s.admin.session.id, command));
    await run({ ...s.update, workspaceId: s.two.id });
    await expect(run({ ...s.update, workspaceId: s.two.id, conversationToolsEnabled: true })).rejects.toThrow(error(ERROR_CODES.WORKSPACE_BUSY));
    await expect(run({ ...s.remove, workspaceId: s.two.id })).rejects.toThrow(error(ERROR_CODES.WORKSPACE_BUSY));
    expect(s.workspaces.get(s.two.id).conversationToolsEnabled).toBe(false);
    await registry.close(record.id);
    await run({ ...s.remove, workspaceId: s.two.id });
    expect(s.workspaces.list()).toHaveLength(1);
  });
});

describe("Workspace command final delivery", () => {
  it.each([false, true])("sends permitted ack bytes but withholds buffered completion on expiry (expire=%s)", async (expire) => {
    vi.useFakeTimers();
    const s = setup();
    const result = await s.run(s.remove);
    const sent: ServerMessage[] = [];
    const socket = { readyState: 1, bufferedAmount: 100, close: vi.fn(),
      send(data, callback) { sent.push(JSON.parse(data) as ServerMessage); callback(); } } satisfies OutboundSocket;
    const outbound = new AuthorizedOutbound({ socket, sessionId: s.admin.session.id, authorization: s.authorization,
      sessions: s.sessions, memberships: s.memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1000 } });
    cleanups.push(() => outbound.dispose());
    expect(outbound.send(result.response, { kind: "recipient", requestId: "delete", recheck: result.recheck })).toBe(true);
    expect(outbound.queuedBytes).toBeGreaterThan(0);
    expect(sent).toEqual([]);
    if (expire) s.expire();
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(20);
    expect(sent).toEqual(expire ? [] : [result.response]);
    expect(s.workspaces.list()).toHaveLength(1);
  });
});

describe("Workspace validation waits and membership/profile races", () => {
  it("permits guarded async validation and subsequent mount admission with the original admin check", async () => {
    const s = setup();
    s.workspaces.update(s.one.id, { mounts: [{ name: "shared", source: path.join(s.work, "mount"), access: "read-only" }] });
    const original = await s.commands.admit(s.admin.session.id, s.update);
    const policy = await s.workspaces.requireUsable(s.one.id, { recheck: () => s.commands.recheck(original) });
    expect(policy.workspaceId).toBe(s.one.id);
    expect(s.sandboxAdmission.admitMount).toHaveBeenCalledOnce();
  });
  it.each([false, true])("retains original guard through successful/failed async sandbox validation (failure=%s)", async (failure) => {
    const s = setup();
    s.workspaces.update(s.one.id, { mounts: [{ name: "shared", source: path.join(s.work, "mount"), access: "read-only" }] });
    const original = await s.commands.admit(s.admin.session.id, s.update);
    const entered = deferred(); const release = deferred();
    s.sandboxAdmission.admit.mockImplementationOnce(async () => {
      entered.resolve(); await release.promise;
      if (failure) throw new Error("private admission error");
    });
    const pending = s.workspaces.requireUsable(s.one.id, { recheck: () => s.commands.recheck(original) });
    await entered.promise;
    s.sessions.logout(s.admin.token);
    release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(s.sandboxAdmission.admitMount).not.toHaveBeenCalled();
  });

  it("serializes an executor profile mutation against an independent SQLite membership writer", async () => {
    const s = setup(true);
    s.memberships.replace(s.one.id, []);
    s.database.connection.pragma("busy_timeout = 1");
    const other = openDatabase(s.data);
    cleanups.push(() => other.close());
    other.connection.exec("BEGIN IMMEDIATE");
    other.connection.prepare("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES (?, ?)").run(s.one.id, "member-alice");
    const command = { ...s.update, name: "Should roll back", securityProfile: "unrestricted" as const, acknowledgeSecurityDowngrade: true as const };
    try {
      await expect(s.run(command)).rejects.toThrow(error(ERROR_CODES.DATABASE_ERROR));
      expect(s.onWorkspacesChanged).not.toHaveBeenCalled();
    } finally { other.connection.exec("COMMIT"); }
    await expect(s.run(command)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.workspaces.get(s.one.id)).toMatchObject({ name: "One", securityProfile: "workspace-sandboxed" });
    expect(s.memberships.list(s.one.id)).toEqual(["member-alice"]);
  });

  it.each(["assignment", "profile"] as const)("serializes real membership/profile race with %s winning", async (winner) => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const entered = deferred(); const release = deferred();
    s.sandboxAdmission.admit.mockImplementationOnce(async () => { entered.resolve(); await release.promise; });
    const assignment = s.authorization.replaceMembers(s.admin.session.id, s.one.id, ["member-alice"]);
    await entered.promise;
    const downgrade = { ...s.update, name: "Downgraded", securityProfile: "unrestricted" as const, acknowledgeSecurityDowngrade: true as const };
    if (winner === "profile") {
      await s.run(downgrade);
      release.resolve();
      await expect(assignment).rejects.toThrow();
      expect(s.memberships.list(s.one.id)).toEqual([]);
      expect(s.workspaces.get(s.one.id).securityProfile).toBe("unrestricted");
    } else {
      release.resolve(); await assignment;
      await expect(s.run(downgrade)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
      expect(s.workspaces.get(s.one.id)).toMatchObject({ name: "One", securityProfile: "workspace-sandboxed" });
      expect(s.memberships.list(s.one.id)).toEqual(["member-alice"]);
      // SQL trigger remains the final boundary, not only repository validation.
      expect(() => s.database.connection.prepare("UPDATE workspaces SET security_profile = 'unrestricted' WHERE id = ?").run(s.one.id)).toThrow(/Remove workspace memberships/u);
    }
  });
});
