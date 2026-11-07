import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository, type RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const ALICE = "member-alice";
const BOB = "member-bob";
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const error = (code: string) => expect.objectContaining({ code });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-authorization-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const workRoot = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const directory of [workRoot, data, pi, ...["one", "two", "open"].map((name) => path.join(workRoot, name))]) {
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
  const admission = { admit: vi.fn(async (): Promise<void> => undefined), admitMount: vi.fn(async (): Promise<void> => undefined) };
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [workRoot], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [] },
    sandboxAdmission: admission,
  });
  const one = workspaces.create({ name: "One", path: path.join(workRoot, "one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(workRoot, "two"), securityProfile: "workspace-sandboxed" });
  const open = workspaces.create({ name: "Open", path: path.join(workRoot, "open"), securityProfile: "unrestricted" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, [ALICE]);
  memberships.replace(two.id, [BOB]);
  const records = new Map<string, { workspaceId: string; securityProfile: RuntimeWorkspacePolicy["securityProfile"] }>();
  const registry = { get: vi.fn((conversationId: string) => records.get(conversationId)) };
  const listSessions = vi.fn(async (_cwd: string): Promise<readonly SessionInfo[]> => []);
  const history = new SessionHistory({ listSessions });
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  return {
    root, database, accounts, sessions, admin, alice, bob, workspaces, one, two, open,
    memberships, records, registry, listSessions, history, sandboxReady, authorization, admission,
    expire: () => { now += SESSION_LIFETIME_MS; },
  };
}

function addHistory(s: ReturnType<typeof setup>) {
  const file = path.join(s.root, "persisted.jsonl");
  writeFileSync(file, "listed by trusted Pi boundary");
  s.listSessions.mockImplementation(async (cwd) => [{
    id: "persisted", cwd: s.one.path, path: file,
    created: new Date(1), modified: new Date(2), messageCount: 1,
    firstMessage: "Hello", allMessagesText: "Hello",
  }].filter((info) => info.cwd === cwd));
  return file;
}

describe("AuthorizationService workspace collections", () => {
  it("captures sorted immutable server-owned sets for disjoint users and admins", () => {
    const s = setup();
    const alice = s.authorization.requireWorkspaceListAccess(s.alice.session.id);
    const bob = s.authorization.requireWorkspaceListAccess(s.bob.session.id);
    const admin = s.authorization.requireWorkspaceListAccess(s.admin.session.id);
    expect(alice.workspaceIds).toEqual([s.one.id]);
    expect(bob.workspaceIds).toEqual([s.two.id]);
    expect(admin.workspaceIds).toEqual([s.one.id, s.two.id, s.open.id]);
    expect(Object.isFrozen(alice)).toBe(true);
    expect(Object.isFrozen(alice.workspaceIds)).toBe(true);
    expect(JSON.stringify(alice)).not.toMatch(/path|mounts|password|sessionId/u);
    s.authorization.recheckWorkspaceList(alice);
    expect(() => s.authorization.recheckWorkspaceList({ ...alice })).toThrow(error(ERROR_CODES.FORBIDDEN));
  });

  it("generation-checks empty sets and revoke/regrant without retaining stale grants", () => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const empty = s.authorization.requireWorkspaceListAccess(s.alice.session.id);
    expect(empty.workspaceIds).toEqual([]);
    s.memberships.replace(s.one.id, [ALICE]);
    s.memberships.replace(s.one.id, []);
    expect(() => s.authorization.recheckWorkspaceList(empty)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    const admin = s.authorization.requireWorkspaceListAccess(s.admin.session.id);
    s.memberships.replace(s.one.id, [ALICE]);
    expect(() => s.authorization.recheckWorkspaceList(admin)).not.toThrow();
  });

  it("detects policy/readiness changes and new admin workspace registrations", () => {
    const s = setup();
    const alice = s.authorization.requireWorkspaceListAccess(s.alice.session.id);
    s.sandboxReady.mockReturnValue(false);
    expect(s.authorization.requireWorkspaceListAccess(s.alice.session.id).workspaceIds).toEqual([]);
    expect(() => s.authorization.recheckWorkspaceList(alice)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    s.sandboxReady.mockReturnValue(true);
    const admin = s.authorization.requireWorkspaceListAccess(s.admin.session.id);
    s.workspaces.update(s.one.id, { name: "Changed" });
    expect(() => s.authorization.recheckWorkspaceList(admin)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    const fresh = s.authorization.requireWorkspaceListAccess(s.admin.session.id);
    s.workspaces.delete(s.open.id);
    expect(() => s.authorization.recheckWorkspaceList(fresh)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(["logout", "expiry", "dispose"] as const)("rejects collection delivery after %s", (operation) => {
    const s = setup();
    const access = s.authorization.requireWorkspaceListAccess(s.alice.session.id);
    if (operation === "logout") s.sessions.logout(s.alice.token);
    else if (operation === "expiry") s.expire();
    else s.authorization.dispose();
    expect(() => s.authorization.recheckWorkspaceList(access)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(() => s.authorization.requireWorkspaceListAccess(s.alice.session.id)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });
});

describe("AuthorizationService", () => {
  it("accepts only active server session handles, not raw tokens or client principals", () => {
    const s = setup();
    expect(s.authorization.requirePrincipal(s.alice.session.id)).toBe(s.accounts.findById(ALICE));
    for (const handle of ["", "missing", s.alice.token, { id: "operator", role: "admin" }]) {
      expect(() => s.authorization.requirePrincipal(handle as string)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    }
    expect(() => s.authorization.requireAdmin(s.alice.session.id)).toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(s.authorization.requireAdmin(s.admin.session.id).id).toBe("operator");
  });

  it("resolves roles from the startup directory rather than trusting a session projection", () => {
    const s = setup();
    const forged = new AuthorizationService({
      accounts: s.accounts,
      sessions: { active: () => ({ ...s.alice.session, principal: { id: ALICE, username: "admin", role: "admin" } }) },
      memberships: s.memberships, workspaces: s.workspaces, registry: s.registry, history: s.history, sandboxReady: s.sandboxReady,
    });
    cleanups.push(() => forged.dispose());
    expect(() => forged.requireAdmin("server-only-handle")).toThrow(error(ERROR_CODES.FORBIDDEN));
  });

  it("gives admins global workspace access without membership or sandbox readiness", () => {
    const s = setup();
    s.sandboxReady.mockReturnValue(false);
    for (const workspace of [s.one, s.two, s.open]) {
      const access = s.authorization.requireWorkspaceAccess(s.admin.session.id, workspace.id);
      expect(access).toEqual({ principal: s.accounts.findById("operator"), workspaceId: workspace.id });
      s.authorization.recheck(access);
    }
    expect(() => s.authorization.requireWorkspaceAccess(s.admin.session.id, "missing")).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
  });

  it("requires current membership and does not disclose unassigned workspace metadata", () => {
    const s = setup();
    const get = vi.spyOn(s.workspaces, "get");
    expect(() => s.authorization.requireWorkspaceAccess(s.alice.session.id, s.two.id)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(() => s.authorization.requireWorkspaceAccess(s.alice.session.id, "missing")).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(get).not.toHaveBeenCalled();
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    expect(Object.keys(access).sort()).toEqual(["principal", "workspaceId"]);
    expect(Object.isFrozen(access)).toBe(true);
    s.memberships.replace(s.one.id, []);
    expect(() => s.authorization.recheck(access)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(() => s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
  });

  it.each(["disabled", "unusable", "unrestricted", "unavailable"])("fails closed for %s sandbox state despite a stored membership", (state) => {
    const s = setup();
    if (state === "disabled") s.sandboxReady.mockReturnValue(false);
    else vi.spyOn(s.workspaces, "get").mockReturnValue({
      ...s.one,
      ...(state === "unusable" ? { usable: false } : {}),
      ...(state === "unrestricted" ? { effectiveSecurityProfile: "unrestricted" } : {}),
      ...(state === "unavailable" ? { usable: false, available: false } : {}),
    });
    expect(() => s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
  });

  it("rechecks logout, expiration and service disposal; receipts cannot be forged", () => {
    const s = setup();
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    expect(() => s.authorization.recheck({ ...access })).toThrow(error(ERROR_CODES.FORBIDDEN));
    s.sessions.logout(s.alice.token);
    expect(() => s.authorization.recheck(access)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    s.expire();
    expect(() => s.authorization.requireAdmin(s.admin.session.id)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    s.authorization.dispose();
    s.authorization.dispose();
    expect(() => s.authorization.requirePrincipal(s.bob.session.id)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });

  it("invalidates old ordinary-user receipts even after revoke/regrant, but not on no-op replacements", () => {
    const s = setup();
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    s.memberships.replace(s.one.id, [ALICE]);
    s.authorization.recheck(access);
    const otherRepository = new MembershipRepository(s.database.connection, s.accounts);
    otherRepository.replace(s.one.id, []);
    otherRepository.replace(s.one.id, [ALICE]);
    expect(() => s.authorization.recheck(access)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    s.authorization.recheck(s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id));
  });

  it("conservatively invalidates user receipts on unrelated changes without invalidating admin access", () => {
    const s = setup();
    const user = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    const admin = s.authorization.requireWorkspaceAccess(s.admin.session.id, s.one.id);
    s.memberships.replace(s.two.id, []);
    expect(() => s.authorization.recheck(user)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    s.authorization.recheck(admin);
  });

  it("detects policy changes even when the updated_at clock has the same value", () => {
    const s = setup();
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    s.database.connection.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run("Changed", s.one.id);
    expect(() => s.authorization.recheck(access)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("admits sandbox runtime policy through fresh filesystem admission", async () => {
    const s = setup();
    const usable = vi.spyOn(s.workspaces, "requireUsable");
    const result = await s.authorization.requireRuntimeAccess(s.alice.session.id, s.one.id);
    const guard = usable.mock.calls[0]?.[1];
    expect(guard?.recheck).toBeTypeOf("function");
    guard?.recheck();
    s.memberships.replace(s.one.id, []);
    expect(() => guard?.recheck()).toThrow();
    s.memberships.replace(s.one.id, [ALICE]);
    expect(result.policy.securityProfile).toBe("workspace-sandboxed");
    expect(result.policy.workspaceId).toBe(s.one.id);
    expect(s.admission.admit).toHaveBeenCalledOnce();
    expect(() => s.authorization.recheck(result.access)).toThrow();
  });

  it.each(["revoke", "regrant", "logout", "expire", "outage", "policy"])("rechecks %s during asynchronous runtime admission", async (change) => {
    const s = setup();
    const gate = deferred();
    s.admission.admit.mockImplementationOnce(() => gate.promise);
    const pending = s.authorization.requireRuntimeAccess(s.alice.session.id, s.one.id);
    if (change === "revoke" || change === "regrant") s.memberships.replace(s.one.id, []);
    if (change === "regrant") s.memberships.replace(s.one.id, [ALICE]);
    if (change === "logout") s.sessions.logout(s.alice.token);
    if (change === "expire") s.expire();
    if (change === "outage") s.sandboxReady.mockReturnValue(false);
    if (change === "policy") s.workspaces.update(s.one.id, { name: "New name" });
    gate.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
  });

  it("never falls back after sandbox admission failure", async () => {
    const s = setup();
    s.admission.admit.mockRejectedValueOnce(new AppError(ERROR_CODES.SANDBOX_UNAVAILABLE));
    await expect(s.authorization.requireRuntimeAccess(s.alice.session.id, s.one.id)).rejects.toThrow(error(ERROR_CODES.SANDBOX_UNAVAILABLE));
    expect(s.admission.admit).toHaveBeenCalledOnce();
  });

  it("rejects an unrestricted or mismatched runtime policy returned by a faulty adapter", async () => {
    const s = setup();
    const policy = await s.workspaces.requireUsable(s.one.id);
    const usable = vi.spyOn(s.workspaces, "requireUsable");
    usable.mockResolvedValueOnce({ ...policy, securityProfile: "unrestricted" });
    await expect(s.authorization.requireRuntimeAccess(s.alice.session.id, s.one.id)).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    usable.mockResolvedValueOnce({ ...policy, workspaceId: s.two.id });
    await expect(s.authorization.requireRuntimeAccess(s.admin.session.id, s.one.id)).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
  });

  it("resolves live ownership from the registry, rejects false pairs, and never falls through to history", async () => {
    const s = setup();
    s.records.set("live", { workspaceId: s.one.id, securityProfile: "workspace-sandboxed" });
    const access = await s.authorization.requireConversationAccess(s.alice.session.id, "live");
    expect(access).toMatchObject({ conversationId: "live", workspaceId: s.one.id });
    await expect(s.authorization.requireConversationAccess(s.bob.session.id, "live", s.two.id)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    await expect(s.authorization.requireConversationAccess(s.bob.session.id, "live")).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    expect(s.listSessions).not.toHaveBeenCalled();
    s.authorization.recheck(access);
    s.records.delete("live");
    expect(() => s.authorization.recheck(access)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("rejects an unrestricted live runtime even when its workspace currently evaluates as sandboxed", async () => {
    const s = setup();
    s.records.set("live", { workspaceId: s.one.id, securityProfile: "unrestricted" });
    await expect(s.authorization.requireConversationAccess(s.alice.session.id, "live")).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    await expect(s.authorization.requireConversationAccess(s.admin.session.id, "live")).resolves.toMatchObject({ workspaceId: s.one.id });
  });

  it("requires explicit scope for persisted IDs and resolves only authorized scoped canonical history", async () => {
    const s = setup();
    const file = addHistory(s);
    await expect(s.authorization.requireConversationAccess(s.alice.session.id, "persisted")).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    await expect(s.authorization.requireConversationAccess(s.bob.session.id, "persisted", s.one.id)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    expect(s.listSessions).not.toHaveBeenCalled();
    const result = await s.authorization.requireConversationAccess(s.alice.session.id, "persisted", s.one.id);
    expect(result.sessionFile).toBe(file);
    s.authorization.recheck(result);
    expect(s.listSessions).toHaveBeenCalledExactlyOnceWith(s.one.path);
    await expect(s.authorization.requireConversationAccess(s.bob.session.id, "persisted", s.two.id)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    s.records.set("persisted", { workspaceId: s.one.id, securityProfile: "workspace-sandboxed" });
    expect(() => s.authorization.recheck(result)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("does not authorize persisted IDs from the last cached history snapshot", async () => {
    const s = setup();
    addHistory(s);
    await s.history.list(s.one);
    s.listSessions.mockResolvedValue([]);
    expect(s.history.latest(s.one.id).conversations).toHaveLength(1);
    await expect(s.authorization.requireConversationAccess(s.alice.session.id, "persisted", s.one.id)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    expect(s.listSessions).toHaveBeenCalledTimes(2);
  });

  it("validates persisted identity returned by the scoped resolver as well as the supplied pair", async () => {
    const s = setup();
    addHistory(s);
    const listed = await s.history.resolve(s.one, "persisted");
    vi.spyOn(s.history, "resolve").mockResolvedValueOnce({ ...listed, summary: { ...listed.summary, workspaceId: s.two.id } });
    await expect(s.authorization.requireConversationAccess(s.alice.session.id, "persisted", s.one.id)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
  });

  it("rechecks session validity on a failed persisted-history lookup too", async () => {
    const s = setup();
    const gate = deferred();
    vi.spyOn(s.history, "resolve").mockImplementation(async () => {
      await gate.promise;
      throw new AppError(ERROR_CODES.SESSION_NOT_LISTED);
    });
    const pending = s.authorization.requireConversationAccess(s.alice.session.id, "persisted", s.one.id);
    s.sessions.logout(s.alice.token);
    gate.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });

  it.each(["revoke", "regrant", "logout", "live-open"])("suppresses persisted resolution after %s during IO", async (change) => {
    const s = setup();
    addHistory(s);
    const original = s.listSessions.getMockImplementation()!;
    const gate = deferred();
    s.listSessions.mockImplementation(async (cwd) => { await gate.promise; return original(cwd); });
    const pending = s.authorization.requireConversationAccess(s.alice.session.id, "persisted", s.one.id);
    if (change === "revoke" || change === "regrant") s.memberships.replace(s.one.id, []);
    if (change === "regrant") s.memberships.replace(s.one.id, [ALICE]);
    if (change === "logout") s.sessions.logout(s.alice.token);
    if (change === "live-open") s.records.set("persisted", { workspaceId: s.two.id, securityProfile: "workspace-sandboxed" });
    gate.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
  });

  it("requires admin for all membership replacements, including clearing", async () => {
    const s = setup();
    for (const ids of [[], [BOB]]) {
      await expect(s.authorization.replaceMembers(s.alice.session.id, s.one.id, ids)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    }
    expect(s.memberships.list(s.one.id)).toEqual([ALICE]);
    await expect(s.authorization.replaceMembers(s.admin.session.id, s.one.id, [BOB, ALICE])).resolves.toEqual([ALICE, BOB]);
  });

  it("rejects assignment when effective sandboxing is disabled or unavailable, but always permits clearing", async () => {
    const s = setup();
    s.sandboxReady.mockReturnValue(false);
    await expect(s.authorization.replaceMembers(s.admin.session.id, s.one.id, [BOB])).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    expect(s.memberships.list(s.one.id)).toEqual([ALICE]);
    await expect(s.authorization.replaceMembers(s.admin.session.id, s.one.id, [])).resolves.toEqual([]);
    await expect(s.authorization.replaceMembers(s.admin.session.id, s.open.id, [])).resolves.toEqual([]);
    s.sandboxReady.mockReturnValue(true);
    vi.spyOn(s.workspaces, "get").mockReturnValue({ ...s.one, effectiveSecurityProfile: null, usable: false });
    await expect(s.authorization.replaceMembers(s.admin.session.id, s.one.id, [ALICE])).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
  });

  it.each(["logout", "outage", "profile-switch"])("does not mutate assignments after %s during admission", async (change) => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const gate = deferred();
    s.admission.admit.mockImplementationOnce(() => gate.promise);
    const pending = s.authorization.replaceMembers(s.admin.session.id, s.one.id, [ALICE]);
    if (change === "logout") s.sessions.logout(s.admin.token);
    if (change === "outage") s.sandboxReady.mockReturnValue(false);
    if (change === "profile-switch") s.workspaces.update(s.one.id, { securityProfile: "unrestricted", acknowledgeSecurityDowngrade: true });
    gate.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(s.memberships.list(s.one.id)).toEqual([]);
  });

  it("preserves strict repository validation and rollback behind effective-policy admission", async () => {
    const s = setup();
    for (const ids of [["operator"], ["unknown"], [ALICE, ALICE]]) {
      await expect(s.authorization.replaceMembers(s.admin.session.id, s.one.id, ids)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
      expect(s.memberships.list(s.one.id)).toEqual([ALICE]);
    }
    await expect(s.authorization.replaceMembers(s.admin.session.id, s.open.id, [ALICE])).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
  });
});
