import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { HistoryCommandExecutor } from "../../src/server/auth/history-commands.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { SessionHistory, type SessionHistoryIdentity } from "../../src/server/session-history.js";
import { WorkspaceRepository, type RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type { ClientCommand, ConversationOwner } from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});
const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const ALICE = "member-alice";
const BOB = "member-bob";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.mocked(unlink).mockReset().mockImplementation(actualFs.unlink);
});
const error = (code: string) => expect.objectContaining({ code });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-history-command-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const directory of [data, pi, ...["one", "two"].map((name) => path.join(work, name))]) {
    mkdirSync(directory, { recursive: true });
  }
  const database = openDatabase(data, ":memory:");
  cleanups.push(() => database.close());
  const document = accountDocument();
  document.users.push({ id: BOB, username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH });
  const accounts = new AccountDirectory(document);
  let now = 1_000;
  const sessions = new SessionService(accounts, () => now);
  cleanups.push(() => sessions.dispose());
  const admin = sessions.issue("operator");
  const alice = sessions.issue(ALICE);
  const bob = sessions.issue(BOB);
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
  const records = new Map<string, {
    workspaceId: string; securityProfile: RuntimeWorkspacePolicy["securityProfile"]; status: "idle";
  }>();
  const owners = new Map<string, ConversationOwner>();
  const registry = {
    get: (conversationId: string) => records.get(conversationId),
    getActiveOwner: (conversationId: string) => owners.get(conversationId),
  };
  // Real pinned-Pi persistence/listing; only the waits are controllable.
  const listSessions = vi.fn(async (cwd: string, directory?: string): Promise<readonly SessionInfo[]> => SessionManager.list(cwd, directory));
  const liveLookup = vi.fn((identity: SessionHistoryIdentity) => records.get(identity.id));
  const history = new SessionHistory({ listSessions, getLiveStatus: liveLookup });
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new HistoryCommandExecutor({ commands, workspaces, history });
  const manager = SessionManager.create(one.path, workspaces.requireAvailable(one.id).sessionDirectory!);
  manager.appendMessage({ role: "user", content: "Another member's shared prompt", timestamp: 1_000 });
  const conversationId = manager.getSessionId();
  const sessionFile = manager.getSessionFile()!;
  const list: ClientCommand = { type: "history.list", requestId: "list", workspaceId: one.id };
  const remove: ClientCommand = { type: "conversation.delete", requestId: "delete", workspaceId: one.id, conversationId };
  const revokeRegrant = () => { memberships.replace(one.id, []); memberships.replace(one.id, [ALICE]); };
  return {
    root, workspaces, one, two, memberships, sessions, admin, alice, bob, records, owners, history,
    listSessions, liveLookup, sandboxReady, commands, executor, manager, conversationId, sessionFile, list, remove,
    revokeRegrant, expire: () => { now += SESSION_LIFETIME_MS; },
  };
}

type Setup = ReturnType<typeof setup>;
const changes = {
  revokeRegrant: (s: Setup) => s.revokeRegrant(),
  logout: (s: Setup) => { s.sessions.logout(s.alice.token); },
  expiry: (s: Setup) => s.expire(),
  sandboxOutage: (s: Setup) => { s.sandboxReady.mockReturnValue(false); },
  settings: (s: Setup) => { s.workspaces.update(s.one.id, { name: "Changed" }); },
};

async function admitted(s: Setup, command: ClientCommand = s.list) { return s.commands.admit(s.alice.session.id, command); }

describe("HistoryCommandExecutor", () => {
  it("lists real native Pi history for a member and admin, never a disjoint user", async () => {
    const s = setup();
    for (const handle of [s.alice.session.id, s.admin.session.id]) {
      const result = await s.executor.execute(await s.commands.admit(handle, s.list));
      expect(result.response).toMatchObject({ type: "history", workspaceId: s.one.id, conversations: [{ id: s.conversationId }] });
      result.recheck();
    }
    s.listSessions.mockClear();
    await expect(s.commands.admit(s.bob.session.id, s.list)).rejects.toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(s.listSessions).not.toHaveBeenCalled();
  });

  it("deletes another member's real native session and returns scoped refresh with the original receipt", async () => {
    const s = setup();
    const result = await s.executor.execute(await admitted(s, s.remove));
    expect(result.response).toEqual({ type: "ack", requestId: "delete", command: "conversation.delete" });
    expect(result.affectedWorkspaceId).toBe(s.one.id);
    expect(result.history).toEqual([]);
    expect(existsSync(s.sessionFile)).toBe(false);
    expect(unlink).toHaveBeenCalledExactlyOnceWith(s.sessionFile);
    result.recheck();
    s.revokeRegrant();
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("rejects inaccessible objects and workspace/conversation mismatches before deletion", async () => {
    const s = setup();
    await expect(s.commands.admit(s.bob.session.id, s.remove)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    s.records.set(s.conversationId, { workspaceId: s.two.id, securityProfile: "workspace-sandboxed", status: "idle" });
    await expect(admitted(s, s.remove)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    expect(s.listSessions).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it.each(Object.keys(changes) as (keyof typeof changes)[])("rejects queued execution after %s before history IO", async (kind) => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    s.listSessions.mockClear();
    changes[kind](s);
    await expect(s.executor.execute(admission)).rejects.toBeInstanceOf(AppError);
    expect(s.listSessions).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it.each([false, true])("rejects a copied or foreign receipt (foreign=%s)", async (foreign) => {
    const s = setup();
    const admission = await admitted(s);
    const other = foreign ? setup().executor : s.executor;
    await expect(other.execute(foreign ? admission : { ...admission })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(s.listSessions).not.toHaveBeenCalled();
  });

  it("fails closed on unsupported admitted commands without legacy dispatch", async () => {
    const s = setup();
    const admission = await s.commands.admit(s.admin.session.id, { type: "workspace.list", requestId: "r" });
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.listSessions).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });

  it("executes only the frozen command snapshot and detaches/freeze results from the history cache", async () => {
    const s = setup();
    const input = { ...s.list };
    const admission = await admitted(s, input);
    input.workspaceId = s.two.id;
    const result = await s.executor.execute(admission);
    const cached = s.history.latest(s.one.id).conversations[0]!;
    (cached as { title: string }).title = "Mutated after completion";
    expect(result.response).toMatchObject({ type: "history", workspaceId: s.one.id, conversations: [{ title: "Another member's shared prompt" }] });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response)).toBe(true);
    if (result.response.type === "history") expect(Object.isFrozen(result.response.conversations[0])).toBe(true);
    s.revokeRegrant();
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  for (const failing of [false, true]) {
    it.each(Object.keys(changes) as (keyof typeof changes)[])(`suppresses ${failing ? "failed" : "successful"} listing and cache publication after %s`, async (kind) => {
      const s = setup();
      const admission = await admitted(s);
      const started = deferred();
      const release = deferred();
      s.listSessions.mockImplementationOnce(async (cwd, directory) => {
        const listed = await SessionManager.list(cwd, directory);
        started.resolve();
        await release.promise;
        if (failing) throw new Error("private filesystem failure");
        return listed;
      });
      const result = s.executor.execute(admission);
      await started.promise;
      changes[kind](s);
      release.resolve();
      await expect(result).rejects.toBeInstanceOf(AppError);
      expect(s.history.latest(s.one.id).conversations).toEqual([]);
      expect(unlink).not.toHaveBeenCalled();
    });
  }

  it("rechecks inside deletion's fresh listing, not only around the outer history.delete call", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    const snapshot = s.history.latest(s.one.id);
    const started = deferred();
    const release = deferred();
    s.listSessions.mockImplementationOnce(async (cwd, directory) => {
      const listed = await SessionManager.list(cwd, directory);
      started.resolve();
      await release.promise;
      return listed;
    });
    const result = s.executor.execute(admission);
    await started.promise;
    s.revokeRegrant();
    release.resolve();
    await expect(result).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.history.latest(s.one.id)).toBe(snapshot);
  });

  it("rejects remapping an admitted persisted ID to a different canonical file", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    const replacement = path.join(s.root, "replacement.jsonl");
    writeFileSync(replacement, "a different canonical file");
    const info = (await SessionManager.list(s.one.path, s.workspaces.requireAvailable(s.one.id).sessionDirectory!))[0]!;
    s.listSessions.mockResolvedValueOnce([{ ...info, path: replacement }]);
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(existsSync(replacement)).toBe(true);
  });

  it("detects a runtime appearing in the final fresh-resolve microtask before unlink", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    const resolve = s.history.resolve.bind(s.history);
    vi.spyOn(s.history, "resolve").mockImplementationOnce(async (...args) => {
      const listed = await resolve(...args);
      queueMicrotask(() => s.records.set(s.conversationId, { workspaceId: s.one.id, securityProfile: "workspace-sandboxed", status: "idle" }));
      return listed;
    });
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it("rechecks synchronously at the final unlink boundary after the live-writer lookup", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    s.liveLookup.mockImplementationOnce(() => undefined).mockImplementationOnce(() => {
      s.revokeRegrant();
      return undefined;
    });
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
    expect(existsSync(s.sessionFile)).toBe(true);
  });

  it("retains the live-writer and job-owner deletion rules", async () => {
    const s = setup();
    s.records.set(s.conversationId, { workspaceId: s.one.id, securityProfile: "workspace-sandboxed", status: "idle" });
    await expect(s.executor.execute(await admitted(s, s.remove))).rejects.toThrow(error(ERROR_CODES.LIVE_SESSION_DELETE));
    s.owners.set(s.conversationId, { kind: "scheduled-job", jobId: "job", runId: "run" });
    await expect(admitted(s, s.remove)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    expect(unlink).not.toHaveBeenCalled();
  });

  it("suppresses completion after an already-admitted unlink without undoing shared work", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    s.listSessions.mockClear();
    vi.mocked(unlink).mockImplementationOnce(async (file) => {
      await actualFs.unlink(file);
      s.revokeRegrant();
    });
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existsSync(s.sessionFile)).toBe(false);
    expect(s.listSessions).toHaveBeenCalledTimes(1); // No post-delete refresh admitted.
  });

  it("prioritizes revocation over a concurrent unlink failure and does not refresh", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    s.listSessions.mockClear();
    vi.mocked(unlink).mockImplementationOnce(async () => {
      s.revokeRegrant();
      throw new Error("private filesystem failure");
    });
    await expect(s.executor.execute(admission)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existsSync(s.sessionFile)).toBe(true);
    expect(s.listSessions).toHaveBeenCalledTimes(1);
  });

  it("suppresses a post-delete refresh revoked while listing without publishing its cache", async () => {
    const s = setup();
    const admission = await admitted(s, s.remove);
    const started = deferred();
    const release = deferred();
    const list = s.listSessions.getMockImplementation()!;
    s.listSessions.mockImplementationOnce(list).mockImplementationOnce(async (cwd, directory) => {
      const listed = await list(cwd, directory);
      started.resolve();
      await release.promise;
      return listed;
    });
    const result = s.executor.execute(admission);
    await started.promise;
    const previous = s.history.latest(s.one.id);
    s.revokeRegrant();
    release.resolve();
    await expect(result).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(existsSync(s.sessionFile)).toBe(false);
    expect(s.history.latest(s.one.id)).toBe(previous);
  });

  it("keeps admin execution valid across membership-only generations", async () => {
    const s = setup();
    const admission = await s.commands.admit(s.admin.session.id, s.remove);
    s.revokeRegrant();
    const result = await s.executor.execute(admission);
    s.revokeRegrant();
    result.recheck();
    expect(existsSync(s.sessionFile)).toBe(false);
  });

  it("guards persisted admission IO too, before publishing a now-stale canonical history cache", async () => {
    const s = setup();
    const started = deferred();
    const release = deferred();
    s.listSessions.mockImplementationOnce(async (cwd, directory) => {
      const listed = await SessionManager.list(cwd, directory);
      started.resolve();
      await release.promise;
      return listed;
    });
    const result = admitted(s, s.remove);
    await started.promise;
    s.revokeRegrant();
    release.resolve();
    await expect(result).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.history.latest(s.one.id).conversations).toEqual([]);
    expect(unlink).not.toHaveBeenCalled();
  });
});

describe("SessionHistory parent-owned operation guards", () => {
  it.each(["list", "refresh", "resolve", "delete"] as const)("rejects stale/async/invalid %s guards before SDK IO", async (method) => {
    const s = setup();
    const workspace = s.workspaces.requireAvailable(s.one.id);
    const guards = [
      { recheck: () => { throw new AppError(ERROR_CODES.ACCESS_CHANGED); } },
      { recheck: async () => { throw new Error("not synchronous"); } },
      { recheck: () => true },
      { recheck: null },
    ];
    for (const input of guards) {
      const guard = input as unknown as { recheck(): void };
      const result = method === "resolve" || method === "delete"
        ? s.history[method](workspace, s.conversationId, guard)
        : s.history[method](workspace, guard);
      await expect(result).rejects.toBeInstanceOf(AppError);
    }
    expect(s.listSessions).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });

  it("captures the expected canonical delete file before IO even if options later mutate", async () => {
    const s = setup();
    const workspace = s.workspaces.requireAvailable(s.one.id);
    const guard = { expectedSessionFile: s.sessionFile, recheck: () => undefined };
    s.listSessions.mockImplementationOnce(async (cwd, directory) => {
      guard.expectedSessionFile = "changed";
      return SessionManager.list(cwd, directory);
    });
    await expect(s.history.delete(workspace, s.conversationId, guard)).resolves.toEqual([]);
    expect(unlink).toHaveBeenCalledExactlyOnceWith(s.sessionFile);
  });

  it("captures the original guard across IO rather than re-reading mutable options", async () => {
    const s = setup();
    const workspace = s.workspaces.requireAvailable(s.one.id);
    let stale = false;
    const guard = { expectedSessionFile: s.sessionFile, recheck: () => { if (stale) throw new AppError(ERROR_CODES.ACCESS_CHANGED); } };
    s.listSessions.mockImplementationOnce(async (cwd, directory) => {
      guard.recheck = () => undefined;
      guard.expectedSessionFile = "changed";
      stale = true;
      return SessionManager.list(cwd, directory);
    });
    await expect(s.history.delete(workspace, s.conversationId, guard)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unlink).not.toHaveBeenCalled();
  });
});
