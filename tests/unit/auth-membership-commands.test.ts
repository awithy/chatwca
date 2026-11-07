import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { MembershipCommandExecutor } from "../../src/server/auth/membership-commands.js";
import { AuthorizedOutbound, type OutboundAudience } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import { ClientCommandSchema, ServerMessageSchema, type ClientCommand, type ServerMessage } from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const ALICE = "member-alice";
const BOB = "member-bob";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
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
  bufferedAmount = 0;
  readonly sent: ServerMessage[] = [];
  close = vi.fn();
  send(data: string, callback: (error?: Error) => void): void {
    this.sent.push(JSON.parse(data) as ServerMessage);
    callback();
  }
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-membership-command-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const directory of [work, data, pi, ...["one", "two", "open"].map((name) => path.join(work, name))]) {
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
  const admission = { admit: vi.fn(async (): Promise<void> => undefined), admitMount: vi.fn(async (): Promise<void> => undefined) };
  let id = 0;
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [] },
    sandboxAdmission: admission,
  });
  const one = workspaces.create({ name: "One", path: path.join(work, "one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(work, "two"), securityProfile: "workspace-sandboxed" });
  const open = workspaces.create({ name: "Open", path: path.join(work, "open"), securityProfile: "unrestricted" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, [ALICE]);
  memberships.replace(two.id, [BOB]);
  const registry = { get: vi.fn(() => undefined), getActiveOwner: vi.fn(() => undefined) };
  const history = { resolve: vi.fn() };
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const projections = new RoleProjections({ authorization, workspaces, config: () => { throw new Error("unused config projection"); } });
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new MembershipCommandExecutor({ commands, authorization });
  const list = (workspaceId = one.id): ClientCommand => ({ type: "workspace.members.list", requestId: "list", workspaceId });
  const replace = (userIds: string[], workspaceId = one.id): ClientCommand => ({ type: "workspace.members.replace", requestId: "replace", workspaceId, userIds });
  const run = async (command: ClientCommand, sessionId = admin.session.id) => executor.execute(await commands.admit(sessionId, command));
  const client = (sessionId: string, blocked = false) => {
    const socket = new FakeSocket();
    if (blocked) socket.bufferedAmount = 100;
    const delivery = new AuthorizedOutbound({ socket, sessionId, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { database, accounts, sessions, admin, alice, bob, workspaces, one, two, open, memberships, registry, history,
    sandboxReady, authorization, commands, executor, projections, admission, list, replace, run, client,
    expire: () => { now += SESSION_LIFETIME_MS; },
  };
}

describe("MembershipCommandExecutor wire/admission", () => {
  it("has closed bounded command/result schemas and exact configured-ID syntax", () => {
    const s = setup();
    const valid = s.replace([ALICE, BOB]);
    expect(Value.Check(ClientCommandSchema, valid)).toBe(true);
    for (const userIds of [[ALICE, ALICE], [""], ["alice\n"], [" alice"], ["a".repeat(65)], ["é"], Array.from({ length: 1001 }, (_, i) => `id-${i}`)]) {
      expect(Value.Check(ClientCommandSchema, { ...valid, userIds })).toBe(false);
    }
    for (const extra of [{ principal: { role: "admin" } }, { author: "operator" }, { role: "admin" }, { username: "alice" }]) {
      expect(Value.Check(ClientCommandSchema, { ...valid, ...extra })).toBe(false);
    }
    const response = { type: "workspace.members", requestId: "r", workspaceId: s.one.id, userIds: [ALICE] };
    expect(Value.Check(ServerMessageSchema, response)).toBe(true);
    expect(Value.Check(ServerMessageSchema, { ...response, users: s.accounts.list() })).toBe(false);
    const { requestId: _, ...uncorrelated } = response;
    expect(Value.Check(ServerMessageSchema, uncorrelated)).toBe(false);
    expect(Value.Check(ClientCommandSchema, { ...s.list(), userIds: [] })).toBe(false);
  });

  it.each(["list", "replace", "clear"] as const)("rejects user %s before membership or filesystem IO", async (operation) => {
    const s = setup();
    const read = vi.spyOn(s.memberships, "list");
    const write = vi.spyOn(s.memberships, "replace");
    const command = operation === "list" ? s.list() : s.replace(operation === "clear" ? [] : [BOB]);
    for (const session of [s.alice.session, s.bob.session]) {
      await expect(s.run(command, session.id)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    }
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(s.admission.admit).not.toHaveBeenCalled();
    expect(s.history.resolve).not.toHaveBeenCalled();
  });

  it("rejects raw tokens and copied/foreign receipts; handles stay parent-only", async () => {
    const s = setup();
    await expect(s.commands.admit(s.admin.token, s.list())).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    const admitted = await s.commands.admit(s.admin.session.id, s.list());
    expect(s.commands.sessionHandle(admitted)).toBe(s.admin.session.id);
    expect(JSON.stringify(admitted)).not.toContain(s.admin.session.id);
    expect(() => s.commands.sessionHandle({ ...admitted })).toThrow(error(ERROR_CODES.FORBIDDEN));
    await expect(s.executor.execute({ ...admitted })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const otherCommands = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    const foreign = await otherCommands.admit(s.admin.session.id, s.list());
    await expect(s.executor.execute(foreign)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const unsupported = await s.commands.admit(s.admin.session.id, { type: "workspace.list", requestId: "r" });
    await expect(s.executor.execute(unsupported)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
  });

  it("executes frozen detached input and returns immutable safe sorted IDs", async () => {
    const s = setup();
    const input = { type: "workspace.members.replace", requestId: "original", workspaceId: s.one.id, userIds: [BOB, ALICE] };
    const admitted = await s.commands.admit(s.admin.session.id, input);
    input.workspaceId = s.two.id;
    input.userIds.splice(0, 2);
    const result = await s.executor.execute(admitted);
    expect(result.response).toEqual({ type: "workspace.members", requestId: "original", workspaceId: s.one.id, userIds: [ALICE, BOB] });
    expect(s.memberships.list(s.two.id)).toEqual([BOB]);
    expect(Object.isFrozen(admitted.command)).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response)).toBe(true);
    expect(Object.isFrozen(result.response.userIds)).toBe(true);
    expect(JSON.stringify(result.response)).not.toMatch(/password|username|path|mounts|session|csrf/u);
    result.recheck();
  });
});

describe("MembershipCommandExecutor policy and atomicity", () => {
  it("lists stored grants without requiring a usable sandbox or revealing account records", async () => {
    const s = setup();
    s.sandboxReady.mockReturnValue(false);
    const result = await s.run(s.list());
    expect(result.response.userIds).toEqual([ALICE]);
    expect((await s.run(s.list(s.open.id))).response.userIds).toEqual([]);
    expect(s.admission.admit).not.toHaveBeenCalled();
    result.recheck();
  });

  it("clears grants during outages, including unrestricted empty workspaces", async () => {
    const s = setup();
    s.sandboxReady.mockReturnValue(false);
    expect((await s.run(s.replace([]))).response.userIds).toEqual([]);
    expect((await s.run(s.replace([], s.open.id))).response.userIds).toEqual([]);
    expect(s.admission.admit).not.toHaveBeenCalled();
    expect(() => s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
  });

  it.each(["unknown", "operator"])("rejects non-user account %s without partial changes", async (id) => {
    const s = setup();
    await expect(s.run(s.replace([BOB, id]))).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.memberships.list(s.one.id)).toEqual([ALICE]);
  });

  it.each(["unrestricted", "outage", "disabled-effective", "admission-failure"] as const)("denies nonempty assignment after %s without fallback", async (operation) => {
    const s = setup();
    if (operation === "outage") s.sandboxReady.mockReturnValue(false);
    if (operation === "disabled-effective") vi.spyOn(s.workspaces, "get").mockReturnValue({ ...s.one, effectiveSecurityProfile: null, usable: false });
    if (operation === "admission-failure") s.admission.admit.mockRejectedValue(new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    await expect(s.run(s.replace([BOB], operation === "unrestricted" ? s.open.id : s.one.id))).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    expect(s.memberships.list(s.one.id)).toEqual([ALICE]);
    expect(s.memberships.list(s.open.id)).toEqual([]);
  });

  it("rolls back real SQLite insert failures and publishes no invalidation", async () => {
    const s = setup();
    const changed = vi.fn();
    const unsubscribe = s.memberships.subscribe(changed);
    cleanups.push(unsubscribe);
    s.database.connection.exec(`CREATE TRIGGER test_membership_fault BEFORE INSERT ON workspace_memberships
      WHEN NEW.user_id = '${BOB}' BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END;`);
    await expect(s.run(s.replace([BOB]))).rejects.toBeInstanceOf(AppError);
    expect(s.memberships.list(s.one.id)).toEqual([ALICE]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("publishes only committed changes and keeps no-op generation receipts valid", async () => {
    const s = setup();
    const before = await s.run(s.list());
    const seen: (readonly string[])[] = [];
    cleanups.push(s.memberships.subscribe(() => { seen.push(s.memberships.list(s.one.id)); }));
    await s.run(s.replace([ALICE]));
    before.recheck();
    expect(seen).toEqual([]);
    await s.run(s.replace([BOB]));
    expect(seen).toEqual([[BOB]]);
    expect(() => before.recheck()).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });
});

describe("MembershipCommandExecutor races", () => {
  it.each(["logout", "expiry", "settings", "delete"] as const)("rejects queued execution after %s before reads or writes", async (operation) => {
    const s = setup();
    const admitted = await s.commands.admit(s.admin.session.id, s.replace([BOB]));
    const read = vi.spyOn(s.memberships, "list");
    const write = vi.spyOn(s.memberships, "replace");
    if (operation === "logout") s.sessions.logout(s.admin.token);
    if (operation === "expiry") s.expire();
    if (operation === "settings") s.workspaces.update(s.one.id, { name: "Changed" });
    if (operation === "delete") s.workspaces.delete(s.one.id);
    await expect(s.executor.execute(admitted)).rejects.toBeInstanceOf(AppError);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(s.admission.admit).not.toHaveBeenCalled();
  });

  it.each(["logout", "expiry", "outage", "settings", "profile-switch", "failure-after-logout"] as const)("does not commit after %s during effective runtime admission", async (operation) => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const admitted = await s.commands.admit(s.admin.session.id, s.replace([BOB]));
    const entered = deferred();
    const release = deferred();
    s.admission.admit.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      if (operation === "failure-after-logout") throw new Error("synthetic IO fault");
    });
    const pending = s.executor.execute(admitted);
    await entered.promise;
    if (operation === "logout" || operation === "failure-after-logout") s.sessions.logout(s.admin.token);
    if (operation === "expiry") s.expire();
    if (operation === "outage") s.sandboxReady.mockReturnValue(false);
    if (operation === "settings") s.workspaces.update(s.one.id, { name: "Changed" });
    if (operation === "profile-switch") s.workspaces.update(s.one.id, { securityProfile: "unrestricted", acknowledgeSecurityDowngrade: true });
    release.resolve();
    await expect(pending).rejects.toThrow(operation === "failure-after-logout" ? error(ERROR_CODES.AUTHENTICATION_REQUIRED) : expect.any(AppError));
    expect(s.memberships.list(s.one.id)).toEqual([]);
  });

  it("suppresses completion after post-commit logout without undoing the revocation", async () => {
    const s = setup();
    cleanups.push(s.memberships.subscribe(() => { s.sessions.logout(s.admin.token); }));
    await expect(s.run(s.replace([]))).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    expect(s.memberships.list(s.one.id)).toEqual([]);
  });

  it("rechecks on failed synchronous listing and does not return an old snapshot", () => {
    const s = setup();
    vi.spyOn(s.memberships, "list").mockImplementationOnce(() => {
      s.sessions.logout(s.admin.token);
      throw new Error("private database failure");
    });
    expect(() => s.authorization.listMembers(s.admin.session.id, s.one.id)).toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
  });

  it.each(["revoke-regrant", "unrelated", "logout", "expiry", "settings"] as const)("keeps original final-delivery checks after %s", async (operation) => {
    const s = setup();
    const result = await s.run(s.list());
    if (operation === "revoke-regrant") { s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, [ALICE]); }
    if (operation === "unrelated") s.memberships.replace(s.two.id, []);
    if (operation === "logout") s.sessions.logout(s.admin.token);
    if (operation === "expiry") s.expire();
    if (operation === "settings") s.workspaces.update(s.one.id, { name: "Changed" });
    expect(() => result.recheck()).toThrow();
  });

  it("generation-checks empty membership snapshots", async () => {
    const s = setup();
    const result = await s.run(s.replace([]));
    s.memberships.replace(s.one.id, [ALICE]);
    s.memberships.replace(s.one.id, []);
    expect(() => result.recheck()).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });
});

describe("membership response and revocation delivery", () => {
  it("requires admin audience and the original membership response check", async () => {
    const s = setup();
    const result = await s.run(s.list());
    const admin = s.client(s.admin.session.id);
    const alice = s.client(s.alice.session.id);
    for (const audience of [{ kind: "authenticated" }, { kind: "workspace", workspaceId: s.one.id },
      { kind: "recipient", requestId: "list", recheck: result.recheck }] satisfies OutboundAudience[]) {
      expect(admin.delivery.send(result.response, audience)).toBe(false);
      expect(alice.delivery.send(result.response, audience)).toBe(false);
    }
    expect(admin.delivery.send(result.response, { kind: "admins" })).toBe(false);
    expect(alice.delivery.send(result.response, { kind: "admins", recheck: result.recheck })).toBe(false);
    expect(admin.delivery.send(result.response, { kind: "admins", recheck: result.recheck })).toBe(true);
    expect(admin.socket.sent).toEqual([result.response]);
    expect(alice.socket.sent).toEqual([]);
  });

  it("discards blocked admin snapshots after membership replacement and revoke/regrant", async () => {
    vi.useFakeTimers();
    const s = setup();
    const result = await s.run(s.list());
    const admin = s.client(s.admin.session.id, true);
    expect(admin.delivery.send(result.response, { kind: "admins", recheck: result.recheck })).toBe(true);
    expect(admin.delivery.queuedBytes).toBeGreaterThan(0);
    await s.run(s.replace([]));
    await s.run(s.replace([ALICE]));
    expect(admin.delivery.queuedBytes).toBe(0);
    expect(admin.delivery.send(result.response, { kind: "admins", recheck: result.recheck })).toBe(false);
    admin.socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(20);
    expect(admin.socket.sent).toEqual([]);
    const fresh = await s.run(s.list());
    expect(admin.delivery.send(fresh.response, { kind: "admins", recheck: fresh.recheck })).toBe(true);
    expect(admin.socket.sent).toEqual([fresh.response]);
  });

  it("committed command revocation prunes all blocked user sessions without aborting shared work", async () => {
    vi.useFakeTimers();
    const s = setup();
    const secondSession = s.sessions.issue(ALICE);
    const first = s.client(s.alice.session.id, true);
    const second = s.client(secondSession.session.id, true);
    const bob = s.client(s.bob.session.id);
    const projectHistory = async (sessionId: string) => {
      // Capture each empty collection's original admission before projection or queueing.
      const receipt = await s.commands.admit(sessionId, { type: "history.list", requestId: "history", workspaceId: s.one.id });
      return s.projections.history(sessionId, {
        response: { type: "history", requestId: "history", workspaceId: s.one.id, conversations: [] },
        recheck: () => s.commands.recheck(receipt),
      });
    };
    const recipients = [
      { client: first, projected: await projectHistory(s.alice.session.id) },
      { client: second, projected: await projectHistory(secondSession.session.id) },
    ];
    for (const { client, projected } of recipients) {
      expect(projected.response.type).toBe("user.history");
      expect(client.delivery.send(projected.response, { kind: "workspace", workspaceId: s.one.id, recheck: projected.recheck })).toBe(true);
      expect(client.delivery.queuedBytes).toBeGreaterThan(0);
    }
    await s.run(s.replace([BOB]));
    for (const { client, projected } of recipients) {
      expect(client.delivery.queuedBytes).toBe(0);
      expect(client.delivery.send(projected.response, { kind: "workspace", workspaceId: s.one.id, recheck: projected.recheck })).toBe(false);
      client.socket.bufferedAmount = 0;
    }
    await vi.advanceTimersByTimeAsync(20);
    expect(first.socket.sent).toEqual([]);
    expect(second.socket.sent).toEqual([]);
    // Independent authorized observation does not inherit the revoked users' receipts.
    const bobHistory = await projectHistory(s.bob.session.id);
    expect(bob.delivery.send(bobHistory.response, { kind: "workspace", workspaceId: s.one.id, recheck: bobHistory.recheck })).toBe(true);
    expect(bob.socket.sent).toEqual([bobHistory.response]);
    await s.run(s.replace([ALICE, BOB]));
    for (const { client, projected } of recipients) {
      expect(client.delivery.send(projected.response, { kind: "workspace", workspaceId: s.one.id, recheck: projected.recheck })).toBe(false);
      expect(client.socket.sent).toEqual([]);
    }
    expect(s.registry.get).not.toHaveBeenCalled();
    expect(s.registry.getActiveOwner).not.toHaveBeenCalled();
  });
});
