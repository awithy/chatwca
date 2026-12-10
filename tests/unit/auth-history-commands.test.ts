import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { HistoryCommandExecutor, RecentHistoryExecutor } from "../../src/server/auth/history-commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { RecentConversationRepository } from "../../src/server/recent-repository.js";
import { SessionHistory, type SessionHistoryIdentity } from "../../src/server/session-history.js";
import { WorkspaceRepository, type RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type { ClientCommand, ConversationOwner, RecentHistoryMessage } from "../../src/shared/protocol.js";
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
    workspaceId: string; securityProfile: RuntimeWorkspacePolicy["securityProfile"]; status: "idle"; owner?: ConversationOwner;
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
    root, database, workspaces, one, two, memberships, sessions, admin, alice, bob, records, owners, history, authorization,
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

function recentSetup() {
  const s = setup();
  const repository = new RecentConversationRepository(s.database.connection);
  const readRecent = repository.list.bind(repository);
  const listRecent = vi.fn(readRecent);
  const recent = new RecentHistoryExecutor({ commands: s.commands, workspaces: s.workspaces, recent: { list: listRecent } });
  const projections = new RoleProjections({ authorization: s.authorization, workspaces: s.workspaces, config: () => { throw new Error("unused config projection"); } });
  const seed = (workspace: typeof s.one, id: string, createdAt: number, modifiedAt: number) => {
    repository.upsert({ id, workspaceId: workspace.id, title: id, cwd: workspace.path,
      sessionFile: path.join(workspace.path, `${id}.jsonl`), createdAt, modifiedAt, messageCount: 1, status: "closed", runnable: true });
    return id;
  };
  // Cache-only rows; the real Pi session from setup is deliberately not indexed.
  const ids = {
    oneOld: seed(s.one, "one-old", 900, 1_000),
    oneNew: seed(s.one, "one-new", 800, 3_000),
    twoOld: seed(s.two, "two-old", 700, 2_000),
    twoNew: seed(s.two, "two-new", 600, 4_000),
  };
  const command = (limit = 50): ClientCommand => ({ type: "history.recent", requestId: "recent", limit });
  const admit = (handle: string, limit = 50) => s.commands.admit(handle, command(limit));
  // Production order: admission -> RecentHistoryExecutor -> RoleProjections.recent.
  const run = async (handle: string, limit = 50) => {
    const result = await recent.execute(await admit(handle, limit));
    return projections.recent(handle, result);
  };
  const sortedCounts = (response: { counts: readonly { workspaceId: string; conversations: number }[] }) =>
    [...response.counts].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
  return { ...s, recent, projections, ids, command, admit, run, sortedCounts, readRecent, listRecent };
}

describe("history.recent", () => {
  it("lists every workspace for an admin, newest first, sliced to limit with full persisted counts", async () => {
    const s = recentSetup();
    const all = await s.run(s.admin.session.id);
    expect(all.response.type).toBe("history.recent");
    expect(all.response.requestId).toBe("recent");
    expect(all.response.conversations.map((item) => item.id)).toEqual([s.ids.twoNew, s.ids.oneNew, s.ids.twoOld, s.ids.oneOld]);
    expect(all.response.conversations.map((item) => item.workspaceId)).toEqual([s.two.id, s.one.id, s.two.id, s.one.id]);
    expect(s.sortedCounts(all.response)).toEqual([{ workspaceId: s.one.id, conversations: 2 }, { workspaceId: s.two.id, conversations: 2 }]);
    all.recheck();

    const sliced = await s.run(s.admin.session.id, 3);
    expect(sliced.response.conversations.map((item) => item.id)).toEqual([s.ids.twoNew, s.ids.oneNew, s.ids.twoOld]);
    const one = await s.run(s.admin.session.id, 1);
    expect(one.response.conversations.map((item) => item.id)).toEqual([s.ids.twoNew]);
    // Counts describe the persisted workspaces, not the slice.
    expect(s.sortedCounts(one.response)).toEqual([{ workspaceId: s.one.id, conversations: 2 }, { workspaceId: s.two.id, conversations: 2 }]);
    // Admin summaries keep the trusted fields.
    expect(one.response.conversations[0]).toHaveProperty("sessionFile");
    expect(one.response.conversations[0]).toHaveProperty("cwd", s.two.path);
  });

  it("reads a synchronous snapshot with the admitted limit and never reads SessionHistory", async () => {
    const s = recentSetup();
    const latest = vi.spyOn(s.history, "latest");
    const input = s.command(1);
    const admission = await s.commands.admit(s.alice.session.id, input);
    Object.assign(input, { limit: 50 });
    const pending = s.recent.execute(admission);
    expect(s.listRecent).toHaveBeenCalledExactlyOnceWith([s.one.id], 1);
    const result = await pending;
    expect(result.response.conversations.map((item) => item.id)).toEqual([s.ids.oneNew]);
    expect(latest).not.toHaveBeenCalled();
    expect(s.listSessions).not.toHaveBeenCalled();
  });

  it("returns frozen results detached from the port's snapshot", async () => {
    const s = recentSetup();
    const cached = s.readRecent([s.one.id], 50);
    s.listRecent.mockReturnValueOnce(cached);
    const result = await s.recent.execute(await s.admit(s.alice.session.id));
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response)).toBe(true);
    expect(Object.isFrozen(result.response.conversations[0])).toBe(true);
    expect(Object.isFrozen(result.response.counts[0])).toBe(true);
    cached.conversations[0]!.title = "Changed in cache";
    cached.counts[0]!.conversations = 0;
    expect(result.response.conversations[0]!.title).toBe(s.ids.oneNew);
    expect(result.response.counts[0]!.conversations).toBe(2);
  });

  it("filters members to their own workspaces and gives an empty listing to a user without memberships", async () => {
    const s = recentSetup();
    const alice = await s.run(s.alice.session.id);
    expect(alice.response.type).toBe("user.history.recent");
    expect(alice.response.conversations.map((item) => item.id)).toEqual([s.ids.oneNew, s.ids.oneOld]);
    expect(alice.response.counts).toEqual([{ workspaceId: s.one.id, conversations: 2 }]);
    expect(JSON.stringify(alice.response)).not.toContain(s.two.id);

    const bob = await s.run(s.bob.session.id);
    expect(bob.response.type).toBe("user.history.recent");
    expect(bob.response.conversations.map((item) => item.id)).toEqual([s.ids.twoNew, s.ids.twoOld]);
    expect(bob.response.counts).toEqual([{ workspaceId: s.two.id, conversations: 2 }]);
    expect(JSON.stringify(bob.response)).not.toContain(s.one.id);
    expect(s.listRecent.mock.calls).toEqual([[[s.one.id], 50], [[s.two.id], 50]]);

    s.memberships.replace(s.two.id, []);
    s.listRecent.mockClear();
    const empty = await s.run(s.bob.session.id);
    expect(empty.response).toEqual({ type: "user.history.recent", requestId: "recent", conversations: [], counts: [] });
    expect(s.listRecent).toHaveBeenCalledExactlyOnceWith([], 50);
    empty.recheck();
    s.memberships.replace(s.two.id, [BOB]);
    expect(empty.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("projects users to exactly the user summary allowlist and locks job-owned conversations", async () => {
    const s = recentSetup();
    const owner: ConversationOwner = { kind: "scheduled-job", jobId: "job", runId: "run" };
    s.listRecent.mockImplementation((workspaceIds, limit) => {
      const listing = s.readRecent(workspaceIds, limit);
      return { ...listing, conversations: listing.conversations.map((item) =>
        item.id === s.ids.oneNew ? { ...item, status: "idle", owner } : item) };
    });
    const admin = await s.run(s.admin.session.id);
    expect(admin.response.conversations.find((item) => item.id === s.ids.oneNew)).toMatchObject({ owner, status: "idle" });
    const { response } = await s.run(s.alice.session.id);
    expect(response.type).toBe("user.history.recent");
    for (const item of response.conversations) {
      expect(Object.keys(item).sort()).toEqual(["createdAt", "id", "messageCount", "modifiedAt", "mutationLocked", "runnable", "status", "title", "workspaceId"]);
      for (const field of ["sessionFile", "cwd", "owner"]) expect(item).not.toHaveProperty(field);
    }
    expect(response.conversations).toMatchObject([
      { id: s.ids.oneNew, mutationLocked: true, status: "idle" },
      { id: s.ids.oneOld, mutationLocked: false, status: "closed" },
    ]);
    expect(JSON.stringify(response)).not.toContain(s.one.path);
  });

  it("skips an admin's unavailable workspace silently, without a count entry", async () => {
    const s = recentSetup();
    rmSync(s.two.path, { recursive: true, force: true });
    const result = await s.run(s.admin.session.id);
    expect(result.response.counts).toEqual([{ workspaceId: s.one.id, conversations: 2 }]);
    expect(result.response.conversations.map((item) => item.id)).toEqual([s.ids.oneNew, s.ids.oneOld]);
    expect(s.listRecent).toHaveBeenCalledExactlyOnceWith([s.one.id], 50);
    result.recheck();
  });

  it("skips a workspace whose requireAvailable throws for a member of both", async () => {
    const s = recentSetup();
    s.memberships.replace(s.two.id, [ALICE, BOB]);
    const actual = s.workspaces.requireAvailable.bind(s.workspaces);
    vi.spyOn(s.workspaces, "requireAvailable").mockImplementation((id) => {
      if (id === s.two.id) throw new AppError(ERROR_CODES.WORKSPACE_UNAVAILABLE);
      return actual(id);
    });
    const result = await s.run(s.alice.session.id);
    expect(result.response.counts).toEqual([{ workspaceId: s.one.id, conversations: 2 }]);
    expect(result.response.conversations.map((item) => item.workspaceId)).toEqual([s.one.id, s.one.id]);
    expect(s.listRecent).toHaveBeenCalledExactlyOnceWith([s.one.id], 50);
  });

  it.each(["counts", "conversations"] as const)("fails closed on unauthorized %s returned by the port", async (field) => {
    const s = recentSetup();
    const valid = s.readRecent([s.one.id], 50);
    const foreign = s.readRecent([s.two.id], 50);
    const admission = await s.admit(s.alice.session.id);
    s.listRecent.mockReturnValueOnce({ ...valid, [field]: [...valid[field], ...foreign[field]] });
    await expect(s.recent.execute(admission)).rejects.toThrow(error(ERROR_CODES.INTERNAL_ERROR));
    expect(s.listRecent).toHaveBeenCalledExactlyOnceWith([s.one.id], 50);
    await expect(s.recent.execute(admission)).resolves.toMatchObject({ response: valid });
  });

  it.each(Object.keys(changes) as (keyof typeof changes)[])("rejects queued execution after %s before reading the port", async (kind) => {
    const s = recentSetup();
    const admission = await s.admit(s.alice.session.id);
    changes[kind](s);
    await expect(s.recent.execute(admission)).rejects.toThrow(kind === "revokeRegrant" ? error(ERROR_CODES.ACCESS_CHANGED) : AppError);
    expect(s.listRecent).not.toHaveBeenCalled();
  });

  it.each(Object.keys(changes) as (keyof typeof changes)[])("invalidates captured executor and projection rechecks after %s", async (kind) => {
    const s = recentSetup();
    const result = await s.recent.execute(await s.admit(s.alice.session.id));
    const projection = s.projections.recent(s.alice.session.id, result);
    result.recheck();
    projection.recheck();
    changes[kind](s);
    expect(result.recheck).toThrow(AppError);
    expect(projection.recheck).toThrow(AppError);
    // A stale executor result cannot be projected afresh either.
    expect(() => s.projections.recent(s.alice.session.id, result)).toThrow(AppError);
  });

  it("keeps admin listings valid across membership-only changes but not workspace changes", async () => {
    const s = recentSetup();
    const projection = await s.run(s.admin.session.id);
    s.revokeRegrant();
    projection.recheck();
    s.workspaces.update(s.two.id, { name: "Changed" });
    expect(projection.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("rechecks the original collection receipt before sending a buffered projection", async () => {
    const s = recentSetup();
    const handle = s.admin.session.id;
    const actual = s.workspaces.requireAvailable.bind(s.workspaces);
    vi.spyOn(s.workspaces, "requireAvailable").mockImplementation((id) => {
      if (id === s.two.id) throw new AppError(ERROR_CODES.WORKSPACE_UNAVAILABLE);
      return actual(id);
    });
    const wireSend = vi.fn();
    const socket = { readyState: 1, bufferedAmount: 100, send: wireSend, close: vi.fn() };
    const suppressed = vi.fn();
    vi.useFakeTimers();
    const outbound = new AuthorizedOutbound({ socket, sessionId: handle, authorization: s.authorization,
      sessions: s.sessions, memberships: s.memberships, onSuppressedResponse: suppressed,
      flow: { highWaterBytes: 100, pollIntervalMs: 10 } });
    try {
      const projection = await s.run(handle);
      expect(projection.response.counts).toEqual([{ workspaceId: s.one.id, conversations: 2 }]);
      expect(outbound.send(projection.response, { kind: "recent", recheck: projection.recheck })).toBe(true);
      expect(outbound.queuedBytes).toBeGreaterThan(0);
      // Two is not in the payload: per-workspace checks alone would still allow it.
      s.workspaces.update(s.two.id, { name: "Changed while queued" });
      expect(outbound.queuedBytes).toBeGreaterThan(0);
      socket.bufferedAmount = 0;
      await vi.advanceTimersByTimeAsync(10);
      expect(wireSend).not.toHaveBeenCalled();
      expect(suppressed).toHaveBeenCalledTimes(1);
      expect(outbound.queuedBytes).toBe(0);

      const fresh = await s.run(handle);
      expect(fresh.response).toEqual(projection.response);
      expect(outbound.send(fresh.response, { kind: "recent", recheck: fresh.recheck })).toBe(true);
      expect(wireSend).toHaveBeenCalledTimes(1);
      expect(JSON.parse(wireSend.mock.calls[0]![0])).toEqual(fresh.response);
    } finally {
      outbound.dispose();
      vi.useRealTimers();
    }
  });

  it.each([0, 51, 1.5, -1, "5", undefined])("rejects limit %s at admission", async (limit) => {
    const s = recentSetup();
    const input = { type: "history.recent", requestId: "recent", ...(limit === undefined ? {} : { limit }) };
    await expect(s.commands.admit(s.admin.session.id, input)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.listRecent).not.toHaveBeenCalled();
  });

  it("accepts the 1 and 50 limit bounds", async () => {
    const s = recentSetup();
    for (const limit of [1, 50]) {
      const result = await s.run(s.admin.session.id, limit);
      expect(result.response.conversations.length).toBe(Math.min(limit, 4));
    }
  });

  it("fails closed for a foreign or unsupported admission", async () => {
    const s = recentSetup();
    const other = recentSetup();
    const admission = await s.admit(s.alice.session.id);
    await expect(other.recent.execute(admission)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.recent.execute({ ...admission })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.recent.execute(await s.commands.admit(s.alice.session.id, s.list))).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.listRecent).not.toHaveBeenCalled();
    expect(other.listRecent).not.toHaveBeenCalled();
  });

  it("projection fails closed on conversations outside counts, duplicate counts and foreign workspaces", async () => {
    const s = recentSetup();
    const result = await s.recent.execute(await s.admit(s.admin.session.id));
    const base = result.response;
    const project = (handle: string, response: RecentHistoryMessage) => () => s.projections.recent(handle, { response, recheck: result.recheck });
    const oneOnly: RecentHistoryMessage = { ...base, counts: base.counts.filter((count) => count.workspaceId === s.one.id) };
    const duplicate: RecentHistoryMessage = { ...base, counts: [...base.counts, base.counts[0]!] };
    for (const handle of [s.admin.session.id, s.alice.session.id]) {
      expect(project(handle, oneOnly)).toThrow(error(ERROR_CODES.INTERNAL_ERROR));
      expect(project(handle, duplicate)).toThrow(handle === s.admin.session.id ? error(ERROR_CODES.INTERNAL_ERROR) : AppError);
    }
    // Alice may not be shown workspace Two even when the executor listed it.
    expect(project(s.alice.session.id, base)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    const aliceOnly: RecentHistoryMessage = { ...oneOnly, conversations: base.conversations.filter((item) => item.workspaceId === s.one.id) };
    expect(project(s.alice.session.id, aliceOnly)().response.type).toBe("user.history.recent");
    expect(project(s.admin.session.id, base)().response.type).toBe("history.recent");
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
