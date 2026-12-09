import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { loadAuthConfig } from "../../src/server/auth/config.js";
import { AUTH_SOCKET_CLOSE_CODE, AuthTransport } from "../../src/server/auth/transport.js";
import { AuthorizedOutbound, type OutboundAudience } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import type { ConversationState, ConversationSummary, ServerMessage, UserConversationSummary } from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const ALICE = "member-alice";
const BOB = "member-bob";
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.useRealTimers();
});

class FakeSocket implements OutboundSocket {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  readonly sent: ServerMessage[] = [];
  readonly close = vi.fn();
  readonly callbacks: Array<(error?: Error) => void> = [];
  send(data: string, callback: (error?: Error) => void): void {
    this.sent.push(JSON.parse(data) as ServerMessage);
    this.callbacks.push(callback);
  }
  drain(): void {
    this.bufferedAmount = 0;
    for (const callback of this.callbacks.splice(0)) callback();
  }
}

function setup(fakeTimers = true) {
  if (fakeTimers) vi.useFakeTimers();
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-auth-outbound-"));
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
  let id = 0;
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [] },
  });
  const one = workspaces.create({ name: "One", path: path.join(work, "one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(work, "two"), securityProfile: "workspace-sandboxed" });
  const open = workspaces.create({ name: "Open", path: path.join(work, "open"), securityProfile: "unrestricted" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, [ALICE]);
  memberships.replace(two.id, [BOB]);
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, sandboxReady,
    registry: { get: () => undefined }, history: { resolve: vi.fn() },
  });
  cleanups.push(() => authorization.dispose());
  const projections = new RoleProjections({ authorization, workspaces, config: () => { throw new Error("unused"); } });
  const clients: Array<{ socket: FakeSocket; delivery: AuthorizedOutbound }> = [];
  const client = (sessionId: string, blocked = false) => {
    const socket = new FakeSocket();
    if (blocked) socket.bufferedAmount = 100;
    const delivery = new AuthorizedOutbound({ socket, sessionId, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    clients.push({ socket, delivery });
    return { socket, delivery };
  };
  return { database, accounts, sessions, admin, alice, bob, workspaces, one, two, open, memberships, authorization, projections, sandboxReady, client, clients,
    expire: () => { now += SESSION_LIFETIME_MS; },
  };
}

function delta(workspaceId: string, revision = 1): ServerMessage {
  return { type: "message.delta", workspaceId, conversationId: "same-conversation-id", revision,
    payload: { entryId: "entry-1", blockIndex: 0, blockType: "text", delta: "private text" } };
}
function history(workspaceId: string, requestId?: string): ServerMessage {
  return { type: "history", workspaceId, conversations: [], ...(requestId === undefined ? {} : { requestId }) };
}
function userHistory(workspaceId: string, requestId?: string): ServerMessage {
  return { type: "user.history", workspaceId, conversations: [], ...(requestId === undefined ? {} : { requestId }) };
}
const recipient = (requestId: string, recheck: () => void): OutboundAudience => ({ kind: "recipient", requestId, recheck });

describe("AuthorizedOutbound audiences", () => {
  it("settles a suppressed buffered original response exactly once without sending stale bytes", async () => {
    const s = setup();
    const socket = new FakeSocket(); socket.bufferedAmount = 100;
    const suppressed = vi.fn();
    const delivery = new AuthorizedOutbound({ socket, sessionId: s.alice.session.id, authorization: s.authorization,
      sessions: s.sessions, memberships: s.memberships, onSuppressedResponse: suppressed,
      flow: { highWaterBytes: 100, pollIntervalMs: 10 } });
    cleanups.push(() => delivery.dispose());
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    expect(delivery.send({ type: "ack", command: "prompt.submit", requestId: "original" }, recipient("original", () => s.authorization.recheck(access)))).toBe(true);
    s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, [ALICE]);
    socket.drain(); await vi.advanceTimersByTimeAsync(30);
    expect(socket.sent).toEqual([]);
    expect(suppressed).toHaveBeenCalledTimes(1);
  });
  it("requires an active digest handle and never treats an absent/invalid handle as admin", () => {
    const s = setup();
    for (const sessionId of ["", "guessed", s.alice.token]) expect(() => s.client(sessionId)).toThrow();
    s.sessions.logout(s.admin.token);
    expect(() => s.client(s.admin.session.id)).toThrow();
  });

  it("fans out disjoint workspaces to current members and admins, including duplicate conversation IDs", () => {
    const s = setup();
    const alice = s.client(s.alice.session.id);
    const bob = s.client(s.bob.session.id);
    const admin = s.client(s.admin.session.id);
    for (const workspace of [s.one, s.two, s.open]) {
      for (const client of [alice, bob, admin]) client.delivery.send(delta(workspace.id), { kind: "workspace", workspaceId: workspace.id });
    }
    expect(alice.socket.sent).toEqual([delta(s.one.id)]);
    expect(bob.socket.sent).toEqual([delta(s.two.id)]);
    expect(admin.socket.sent).toEqual([delta(s.one.id), delta(s.two.id), delta(s.open.id)]);
    s.memberships.replace(s.one.id, []);
    expect(alice.delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    expect(alice.delivery.send({ type: "jobs", jobs: [] }, { kind: "admins" })).toBe(false);
    expect(alice.delivery.send({ type: "workspaces", workspaces: s.workspaces.list() }, { kind: "admins" })).toBe(false);
  });

  it("allows only minimal process messages for the authenticated audience", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id);
    expect(delivery.send({ type: "ready", serverVersion: "test" }, { kind: "authenticated" })).toBe(true);
    expect(delivery.send({ type: "server.shutdown", gracePeriodMs: 10 }, { kind: "authenticated" })).toBe(true);
    for (const message of [delta(s.one.id), history(s.one.id), { type: "jobs", jobs: [] },
      { type: "workspaces", workspaces: s.workspaces.list() },
      { type: "error", code: "internal_error", message: "private error" }] satisfies ServerMessage[]) {
      expect(delivery.send(message, { kind: "authenticated" })).toBe(false);
    }
    expect(socket.sent).toHaveLength(2);
  });

  it("requires admin scope for full workspaces, job lists, and job responses", () => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    const admin = s.client(s.admin.session.id);
    for (const message of [
      { type: "workspaces", workspaces: s.workspaces.list() }, { type: "jobs", jobs: [] },
      { type: "job.runs", requestId: "r1", jobId: "j1", runs: [] },
    ] satisfies ServerMessage[]) {
      expect(user.delivery.send(message, { kind: "admins", recheck: () => {} })).toBe(false);
      expect(admin.delivery.send(message, { kind: "admins", recheck: () => {} })).toBe(true);
      expect(admin.delivery.send(message, { kind: "workspace", workspaceId: s.one.id, recheck: () => {} })).toBe(false);
      expect(admin.delivery.send(message, recipient("r1", () => {}))).toBe(false);
    }
    expect(user.socket.sent).toEqual([]);
    expect(admin.socket.sent).toHaveLength(3);
  });

  it("rejects unknown types, unknown/missing audiences, malformed wire data, and unknown fields", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.admin.session.id);
    expect(delivery.send({ type: "future.private" } as unknown as ServerMessage, { kind: "authenticated" })).toBe(false);
    expect(delivery.send(delta(s.one.id), { kind: "future" } as unknown as OutboundAudience)).toBe(false);
    expect(delivery.send(delta(s.one.id), undefined as unknown as OutboundAudience)).toBe(false);
    expect(delivery.send({ type: "ready", serverVersion: "test", secret: "canary" } as unknown as ServerMessage, { kind: "authenticated" })).toBe(false);
    expect(delivery.send({ type: "history", workspaceId: s.one.id, conversations: "bad" } as unknown as ServerMessage,
      { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    expect(socket.sent).toEqual([]);
  });

  it("rejects workspace mismatches in events, history, nested summaries and state", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.admin.session.id);
    const wrong = { kind: "workspace", workspaceId: s.two.id } as const;
    expect(delivery.send(delta(s.one.id), wrong)).toBe(false);
    expect(delivery.send(history(s.one.id), wrong)).toBe(false);
    const conversation: ConversationSummary = { id: "c1", workspaceId: s.one.id, title: "Title", createdAt: 1, modifiedAt: 2,
      status: "idle", cwd: s.one.path, messageCount: 1, runnable: true, sessionFile: "/private/file" };
    expect(delivery.send({ type: "history", workspaceId: s.two.id, conversations: [conversation] }, wrong)).toBe(false);
    const state: ConversationState = { id: "c1", workspaceId: s.one.id, title: "Title", createdAt: 1, lastActiveAt: 2,
      status: "idle", cwd: s.one.path, sessionFile: "/private/file", revision: 1, messages: [],
      queue: { steering: [], followUp: [] }, contextUsage: null, model: null, durable: true,
      securityProfile: "workspace-sandboxed", networkPolicy: "isolated", networkPolicySetId: "default",
      effectiveNetworkPolicySetId: null, effectiveHttpTools: [], effectiveConversationTools: [],
    };
    expect(delivery.send({ type: "state", conversation: state }, wrong)).toBe(false);
    expect(delivery.send({ type: "state", conversation: state }, { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    const access = s.authorization.requireWorkspaceAccess(s.admin.session.id, s.one.id);
    expect(delivery.send({ type: "state", conversation: state }, { kind: "workspace", workspaceId: s.one.id, recheck: () => s.authorization.recheck(access) })).toBe(true);
    expect(socket.sent).toHaveLength(1);
  });

  it("requires the original request receipt for correlated workspace/admin results", () => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    expect(user.delivery.send(userHistory(s.one.id, "r1"), { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    expect(user.delivery.send(userHistory(s.one.id, "r1"), { kind: "workspace", workspaceId: s.one.id,
      recheck: () => s.authorization.recheck(access) })).toBe(true);
    const admin = s.client(s.admin.session.id);
    expect(admin.delivery.send({ type: "jobs", requestId: "r2", jobs: [] }, { kind: "admins" })).toBe(false);
    expect(admin.delivery.send({ type: "jobs", requestId: "r2", jobs: [] }, { kind: "admins", recheck: () => {} })).toBe(true);
  });

  it("checks exact ack/error request recipients without allowing private payload bypasses", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id);
    const ack: ServerMessage = { type: "ack", requestId: "r1", command: "prompt.submit" };
    expect(delivery.send(ack, recipient("wrong", () => {}))).toBe(false);
    expect(delivery.send(ack, { kind: "recipient", requestId: "r1" } as OutboundAudience)).toBe(false);
    expect(delivery.send(ack, recipient("r1", () => { throw new Error("denied"); }))).toBe(false);
    expect(delivery.send(history(s.one.id, "r1"), recipient("r1", () => {}))).toBe(false);
    expect(delivery.send(ack, recipient("r1", () => {}))).toBe(true);
    expect(delivery.send({ type: "error", code: "invalid_command", message: "Invalid command" }, { kind: "recipient", recheck: () => {} })).toBe(true);
    expect(socket.sent).toHaveLength(2);
  });

  it("rejects asynchronous checks instead of using a Promise as a grant", async () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id);
    expect(delivery.send(userHistory(s.one.id, "r1"), { kind: "workspace", workspaceId: s.one.id, recheck: async () => {} })).toBe(false);
    expect(delivery.send(userHistory(s.one.id, "r1"), { kind: "workspace", workspaceId: s.one.id,
      recheck: async () => { throw new Error("async denial"); } })).toBe(false);
    await Promise.resolve();
    expect(socket.sent).toEqual([]);
  });
});

describe("AuthorizedOutbound user workspace lists", () => {
  it("requires a dedicated audience, closed user wire schema, and a complete current user set", () => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    const admin = s.client(s.admin.session.id);
    const result = s.projections.workspaces(s.alice.session.id);
    const message = result.response;
    const audience = { kind: "workspace-list", recheck: result.recheck } as const;
    expect(user.delivery.send(message, { kind: "workspace-list" } as OutboundAudience)).toBe(false);
    expect(user.delivery.send(message, audience)).toBe(true);
    for (const audience of [{ kind: "authenticated" }, { kind: "admins" },
      { kind: "workspace", workspaceId: s.one.id }, { kind: "recipient", recheck: () => {} }] satisfies OutboundAudience[]) {
      expect(user.delivery.send(message, audience)).toBe(false);
    }
    expect(admin.delivery.send(message, audience)).toBe(false);
    expect(user.delivery.send({ type: "workspaces", workspaces: s.workspaces.list() }, audience)).toBe(false);
    expect(user.delivery.send({ type: "user.workspaces", workspaces: s.workspaces.list() } as unknown as ServerMessage,
      audience)).toBe(false);
    expect(user.socket.sent).toEqual([message]);
  });

  it("rejects foreign, duplicate, and incomplete user workspace sets", () => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    const result = s.projections.workspaces(s.alice.session.id);
    const own = result.response.workspaces[0]!;
    const foreign = s.projections.workspaces(s.bob.session.id).response.workspaces[0]!;
    for (const workspaces of [[], [foreign], [own, own], [own, foreign]]) {
      expect(user.delivery.send({ type: "user.workspaces", workspaces } as ServerMessage,
        { kind: "workspace-list", recheck: result.recheck })).toBe(false);
    }
    expect(user.socket.sent).toEqual([]);
  });

  it.each([undefined, "r1"])("requires the original collection receipt before enqueue (requestId: %s)", (requestId) => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    const result = s.projections.workspaces(s.alice.session.id, requestId);
    expect(user.delivery.send(result.response, { kind: "workspace-list" } as OutboundAudience)).toBe(false);
    expect(user.delivery.send(result.response, { kind: "workspace-list", recheck: result.recheck })).toBe(true);
    s.memberships.replace(s.one.id, []);
    s.memberships.replace(s.one.id, [ALICE]);
    expect(user.delivery.send(result.response, { kind: "workspace-list", recheck: result.recheck })).toBe(false);
    expect(user.socket.sent).toHaveLength(1);
  });

  it("invalidates queued lists on revoke/regrant without affecting new authorized lists", () => {
    const s = setup();
    const user = s.client(s.alice.session.id, true);
    const before = s.projections.workspaces(s.alice.session.id);
    user.delivery.send(before.response, { kind: "workspace-list", recheck: before.recheck });
    expect(user.delivery.queuedBytes).toBeGreaterThan(0);
    s.memberships.replace(s.one.id, []);
    expect(user.delivery.queuedBytes).toBe(0);
    s.memberships.replace(s.one.id, [ALICE]);
    const after = s.projections.workspaces(s.alice.session.id);
    expect(user.delivery.send(after.response, { kind: "workspace-list", recheck: after.recheck })).toBe(true);
    user.socket.drain();
    vi.advanceTimersByTime(10);
    expect(user.socket.sent).toEqual([after.response]);
  });

  it("protects queued empty lists when access is granted and removed again", () => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const user = s.client(s.alice.session.id, true);
    const empty = s.projections.workspaces(s.alice.session.id);
    expect(user.delivery.send(empty.response, { kind: "workspace-list", recheck: empty.recheck })).toBe(true);
    s.memberships.replace(s.one.id, [ALICE]);
    s.memberships.replace(s.one.id, []);
    expect(user.delivery.queuedBytes).toBe(0);
    user.socket.drain();
    vi.advanceTimersByTime(10);
    expect(user.socket.sent).toEqual([]);
  });

  it("drops a whole multi-workspace response when any workspace changes during backpressure", () => {
    const s = setup();
    s.memberships.replace(s.two.id, [ALICE, BOB]);
    const user = s.client(s.alice.session.id, true);
    const result = s.projections.workspaces(s.alice.session.id);
    expect(result.response.workspaces).toHaveLength(2);
    expect(user.delivery.send(result.response, { kind: "workspace-list", recheck: result.recheck })).toBe(true);
    s.workspaces.update(s.two.id, { name: "Changed" });
    user.socket.drain();
    vi.advanceTimersByTime(10);
    expect(user.socket.sent).toEqual([]);
    expect(user.delivery.queuedBytes).toBe(0);
  });

  it.each(["outage", "logout", "expiry"] as const)("suppresses queued user lists after %s", (cause) => {
    const s = setup();
    const user = s.client(s.alice.session.id, true);
    const result = s.projections.workspaces(s.alice.session.id);
    expect(user.delivery.send(result.response, { kind: "workspace-list", recheck: result.recheck })).toBe(true);
    if (cause === "outage") s.sandboxReady.mockReturnValue(false);
    else if (cause === "logout") s.sessions.logout(s.alice.token);
    else s.expire();
    user.socket.drain();
    vi.advanceTimersByTime(10);
    expect(user.socket.sent).toEqual([]);
    expect(user.delivery.queuedBytes).toBe(0);
  });
});

function adminSummary(workspaceId: string, id = `c-${workspaceId}`): ConversationSummary {
  return { id, workspaceId, title: "Title", createdAt: 1, modifiedAt: 2, status: "idle", cwd: "/private/cwd",
    messageCount: 1, runnable: true, sessionFile: "/private/file.jsonl" };
}
function userSummary(workspaceId: string, id = `c-${workspaceId}`): UserConversationSummary {
  return { id, workspaceId, title: "Title", createdAt: 1, modifiedAt: 2, status: "idle", messageCount: 1, runnable: true, mutationLocked: false };
}
function recentCounts(...workspaceIds: string[]) {
  return workspaceIds.map((workspaceId) => ({ workspaceId, conversations: 1 }));
}
function adminRecent(workspaceIds: string[], requestId?: string): ServerMessage {
  return { type: "history.recent", ...(requestId === undefined ? {} : { requestId }),
    conversations: workspaceIds.map((id) => adminSummary(id)), counts: recentCounts(...workspaceIds) };
}
function userRecent(workspaceIds: string[], requestId?: string): ServerMessage {
  return { type: "user.history.recent", ...(requestId === undefined ? {} : { requestId }),
    conversations: workspaceIds.map((id) => userSummary(id)), counts: recentCounts(...workspaceIds) };
}
const recent = (recheck: () => void = () => {}): OutboundAudience => ({ kind: "recent", recheck });

describe("AuthorizedOutbound cross-workspace recent listings", () => {
  it("admits admin-shaped listings of any workspace to admins only, with a receipt", () => {
    const s = setup();
    const admin = s.client(s.admin.session.id);
    const all = [s.one.id, s.two.id, s.open.id];
    expect(admin.delivery.send(adminRecent(all), recent())).toBe(true);
    expect(admin.delivery.send(adminRecent(all, "r1"), recent())).toBe(true);
    expect(admin.delivery.send(adminRecent([]), recent())).toBe(true);
    expect(admin.delivery.send(adminRecent(all), { kind: "recent" } as OutboundAudience)).toBe(false);
    expect(admin.delivery.send(userRecent(all), recent())).toBe(false);
    expect(admin.delivery.send(userRecent([s.one.id]), recent())).toBe(false);
    expect(admin.socket.sent).toEqual([adminRecent(all), adminRecent(all, "r1"), adminRecent([])]);
  });

  it("admits user-shaped listings of member workspaces only", () => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    expect(user.delivery.send(userRecent([s.one.id]), recent())).toBe(true);
    expect(user.delivery.send(userRecent([s.one.id], "r1"), recent())).toBe(true);
    // Full summaries carry host paths and job owners, even for a member workspace.
    expect(user.delivery.send(adminRecent([s.one.id]), recent())).toBe(false);
    // Foreign or unrestricted workspaces in counts or conversations.
    for (const workspaceIds of [[s.two.id], [s.open.id], [s.one.id, s.two.id]]) {
      expect(user.delivery.send(userRecent(workspaceIds), recent())).toBe(false);
    }
    const foreignCountOnly: ServerMessage = { type: "user.history.recent", conversations: [userSummary(s.one.id)],
      counts: recentCounts(s.one.id, s.two.id) };
    expect(user.delivery.send(foreignCountOnly, recent())).toBe(false);
    expect(user.socket.sent).toEqual([userRecent([s.one.id]), userRecent([s.one.id], "r1")]);
  });

  it("requires a recheck and the dedicated audience", () => {
    const s = setup();
    const user = s.client(s.alice.session.id);
    const admin = s.client(s.admin.session.id);
    for (const requestId of [undefined, "r1"]) {
      expect(user.delivery.send(userRecent([s.one.id], requestId), { kind: "recent" } as OutboundAudience)).toBe(false);
      expect(admin.delivery.send(adminRecent([s.one.id], requestId), { kind: "recent" } as OutboundAudience)).toBe(false);
    }
    for (const audience of [{ kind: "authenticated" }, { kind: "admins", recheck: () => {} },
      { kind: "workspace", workspaceId: s.one.id, recheck: () => {} }, { kind: "workspace-list", recheck: () => {} },
      recipient("r1", () => {})] satisfies OutboundAudience[]) {
      expect(user.delivery.send(userRecent([s.one.id], "r1"), audience)).toBe(false);
      expect(admin.delivery.send(adminRecent([s.one.id], "r1"), audience)).toBe(false);
    }
    // The recent audience is not a bypass for other payloads.
    expect(user.delivery.send(userHistory(s.one.id), recent())).toBe(false);
    expect(admin.delivery.send(history(s.one.id), recent())).toBe(false);
    expect(admin.delivery.send({ type: "jobs", jobs: [] }, recent())).toBe(false);
    expect(user.delivery.send(userRecent([s.one.id]), recent(async () => {}))).toBe(false);
    expect(user.delivery.send(userRecent([s.one.id]), recent(() => { throw new Error("denied"); }))).toBe(false);
    expect(user.socket.sent).toEqual([]);
    expect(admin.socket.sent).toEqual([]);
  });

  it("rejects conversations outside the counted set and duplicate counts", () => {
    const s = setup();
    s.memberships.replace(s.two.id, [ALICE, BOB]);
    const user = s.client(s.alice.session.id);
    const admin = s.client(s.admin.session.id);
    const outside: ServerMessage = { type: "user.history.recent",
      conversations: [userSummary(s.one.id), userSummary(s.two.id)], counts: recentCounts(s.one.id) };
    const duplicate: ServerMessage = { type: "user.history.recent", conversations: [userSummary(s.one.id)],
      counts: recentCounts(s.one.id, s.one.id) };
    expect(user.delivery.send(outside, recent())).toBe(false);
    expect(user.delivery.send(duplicate, recent())).toBe(false);
    expect(admin.delivery.send({ type: "history.recent", conversations: [adminSummary(s.two.id)], counts: recentCounts(s.one.id) }, recent())).toBe(false);
    expect(admin.delivery.send({ type: "history.recent", conversations: [], counts: recentCounts(s.two.id, s.two.id) }, recent())).toBe(false);
    expect(user.delivery.send(userRecent([s.one.id, s.two.id]), recent())).toBe(true);
    expect(user.socket.sent).toEqual([userRecent([s.one.id, s.two.id])]);
    expect(admin.socket.sent).toEqual([]);
  });

  it("admits an empty user listing and keeps its original receipt", () => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const user = s.client(s.alice.session.id);
    const access = s.authorization.requireWorkspaceListAccess(s.alice.session.id);
    const check = () => s.authorization.recheckWorkspaceList(access);
    expect(user.delivery.send(userRecent([]), recent(check))).toBe(true);
    s.memberships.replace(s.one.id, [ALICE]);
    expect(user.delivery.send(userRecent([]), recent(check))).toBe(false);
    expect(user.socket.sent).toEqual([userRecent([])]);
  });

  it.each(["revoke", "revoke/regrant", "sandbox outage", "workspace change", "logout"] as const)("drops a queued recent frame after %s", (cause) => {
    const s = setup();
    const user = s.client(s.alice.session.id, true);
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    expect(user.delivery.send(userRecent([s.one.id]), recent(() => s.authorization.recheck(access)))).toBe(true);
    expect(user.delivery.queuedBytes).toBeGreaterThan(0);
    if (cause === "revoke") s.memberships.replace(s.one.id, []);
    else if (cause === "revoke/regrant") { s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, [ALICE]); }
    else if (cause === "sandbox outage") s.sandboxReady.mockReturnValue(false);
    else if (cause === "workspace change") s.workspaces.update(s.one.id, { name: "Changed" });
    else s.sessions.logout(s.alice.token);
    vi.advanceTimersByTime(10);
    expect(user.delivery.queuedBytes).toBe(0);
    user.socket.drain();
    vi.advanceTimersByTime(10);
    expect(user.socket.sent).toEqual([]);
  });

  it("drops a whole queued multi-workspace listing when any listed workspace changes, independent of the producer's check", () => {
    const s = setup();
    s.memberships.replace(s.two.id, [ALICE, BOB]);
    const user = s.client(s.alice.session.id, true);
    // A permissive producer check: the audience's own per-workspace admission still applies.
    expect(user.delivery.send(userRecent([s.one.id, s.two.id]), recent())).toBe(true);
    s.workspaces.update(s.two.id, { name: "Changed" });
    vi.advanceTimersByTime(10);
    user.socket.drain();
    vi.advanceTimersByTime(10);
    expect(user.socket.sent).toEqual([]);
    expect(user.delivery.queuedBytes).toBe(0);
  });

  it("settles a suppressed correlated recent response but not an uncorrelated push", async () => {
    const s = setup();
    for (const requestId of [undefined, "r1"]) {
      const socket = new FakeSocket(); socket.bufferedAmount = 100;
      const suppressed = vi.fn();
      const delivery = new AuthorizedOutbound({ socket, sessionId: s.alice.session.id, authorization: s.authorization,
        sessions: s.sessions, memberships: s.memberships, onSuppressedResponse: suppressed,
        flow: { highWaterBytes: 100, pollIntervalMs: 10 } });
      cleanups.push(() => delivery.dispose());
      let allowed = true;
      expect(delivery.send(userRecent([s.one.id], requestId), recent(() => { if (!allowed) throw new Error("stale"); }))).toBe(true);
      allowed = false;
      socket.drain(); await vi.advanceTimersByTimeAsync(30);
      expect(socket.sent).toEqual([]);
      expect(suppressed).toHaveBeenCalledTimes(requestId === undefined ? 0 : 1);
    }
  });

  it("keeps queued admin listings across membership-only changes and coalesces queued pushes", () => {
    const s = setup();
    const admin = s.client(s.admin.session.id, true);
    const first = adminRecent([s.one.id]);
    const latest = adminRecent([s.one.id, s.two.id]);
    expect(admin.delivery.send(first, recent())).toBe(true);
    expect(admin.delivery.send(latest, recent())).toBe(true);
    s.memberships.replace(s.one.id, []);
    admin.socket.drain();
    vi.advanceTimersByTime(10);
    expect(admin.socket.sent).toEqual([latest]);
  });
});

describe("AuthorizedOutbound revocation and buffered delivery", () => {
  it("eagerly discards revoked workspace bytes without closing sockets or affecting another member", () => {
    const s = setup();
    s.memberships.replace(s.one.id, [ALICE, BOB]);
    const alice = s.client(s.alice.session.id, true);
    const bob = s.client(s.bob.session.id, true);
    for (const client of [alice, bob]) client.delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id });
    expect(alice.delivery.queuedBytes).toBeGreaterThan(0);
    s.memberships.replace(s.one.id, [BOB]);
    // The conservative membership generation drops both old user receipts.
    expect(alice.delivery.queuedBytes).toBe(0);
    expect(bob.delivery.queuedBytes).toBe(0);
    expect(bob.delivery.send(delta(s.one.id, 2), { kind: "workspace", workspaceId: s.one.id })).toBe(true);
    bob.socket.drain();
    vi.advanceTimersByTime(10);
    expect(alice.socket.sent).toEqual([]);
    expect(bob.socket.sent).toEqual([delta(s.one.id, 2)]);
    expect(alice.socket.close).not.toHaveBeenCalled();
  });

  it("never revives a buffered frame after revoke/regrant, but admits fresh events", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id, true);
    delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id });
    s.memberships.replace(s.one.id, []);
    s.memberships.replace(s.one.id, [ALICE]);
    socket.drain();
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([]);
    expect(delivery.send(delta(s.one.id, 2), { kind: "workspace", workspaceId: s.one.id })).toBe(true);
    expect(socket.sent).toEqual([delta(s.one.id, 2)]);
  });

  it("rejects completed responses with a stale original receipt even if a new grant now exists", () => {
    const s = setup();
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    s.memberships.replace(s.one.id, []);
    s.memberships.replace(s.one.id, [ALICE]);
    const { delivery, socket } = s.client(s.alice.session.id);
    const recheck = () => s.authorization.recheck(access);
    expect(delivery.send(userHistory(s.one.id, "r1"), { kind: "workspace", workspaceId: s.one.id, recheck })).toBe(false);
    expect(delivery.send({ type: "ack", command: "conversation.delete", requestId: "r1" }, recipient("r1", recheck))).toBe(false);
    expect(socket.sent).toEqual([]);
  });

  it.each(["logout", "rotation", "expiry", "shutdown"] as const)("discards every queued audience on session %s", (operation) => {
    const s = setup();
    const { delivery, socket } = s.client(s.admin.session.id, true);
    delivery.send({ type: "jobs", jobs: [] }, { kind: "admins" });
    delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id });
    delivery.send({ type: "ready", serverVersion: "test" }, { kind: "authenticated" });
    expect(delivery.queuedBytes).toBeGreaterThan(0);
    if (operation === "logout") s.sessions.logout(s.admin.token);
    else if (operation === "rotation") s.sessions.issue(ALICE, s.admin.token);
    else if (operation === "expiry") { s.expire(); vi.advanceTimersByTime(10); }
    else s.sessions.dispose();
    expect(delivery.queuedBytes).toBe(0);
    socket.drain();
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([]);
    expect(delivery.send({ type: "ready", serverVersion: "test" }, { kind: "authenticated" })).toBe(false);
  });

  it.each(["sandbox outage", "policy change", "workspace deletion", "authorization shutdown"])("drops queued workspace frames on %s before a write", (operation) => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id, true);
    delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id });
    if (operation === "sandbox outage") s.sandboxReady.mockReturnValue(false);
    else if (operation === "policy change") s.workspaces.update(s.one.id, { name: "Changed" });
    else if (operation === "workspace deletion") s.workspaces.delete(s.one.id);
    else s.authorization.dispose();
    // Policy changes without notifications are detected even while still blocked.
    vi.advanceTimersByTime(10);
    expect(delivery.queuedBytes).toBe(0);
    socket.drain();
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([]);
  });

  it("rechecks request recipients when draining, not just workspace broadcasts", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id, true);
    const access = s.authorization.requireWorkspaceAccess(s.alice.session.id, s.one.id);
    delivery.send({ type: "ack", requestId: "r1", command: "prompt.submit" }, recipient("r1", () => s.authorization.recheck(access)));
    s.memberships.replace(s.one.id, []);
    expect(delivery.queuedBytes).toBe(0);
    socket.drain();
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([]);
  });

  it("preserves admin frames across membership changes and unrelated device sessions across logout", () => {
    const s = setup();
    const first = s.client(s.admin.session.id, true);
    const other = s.sessions.issue("operator");
    const second = s.client(other.session.id, true);
    for (const client of [first, second]) client.delivery.send({ type: "jobs", jobs: [] }, { kind: "admins" });
    s.memberships.replace(s.one.id, []);
    expect(first.delivery.queuedBytes).toBeGreaterThan(0);
    s.sessions.logout(s.admin.token);
    expect(first.delivery.queuedBytes).toBe(0);
    second.socket.drain();
    vi.advanceTimersByTime(10);
    expect(second.socket.sent).toEqual([{ type: "jobs", jobs: [] }]);
  });

  it("captures payload and audience/callback identity, including after coalescing", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.admin.session.id, true);
    const audience = { kind: "workspace" as const, workspaceId: s.one.id, recheck: vi.fn() };
    const latest = history(s.one.id);
    delivery.send(history(s.one.id), audience);
    delivery.send(latest, audience);
    audience.workspaceId = s.two.id;
    audience.recheck = vi.fn(() => { throw new Error("new callback must not replace captured one"); });
    (latest as { workspaceId: string }).workspaceId = s.two.id;
    socket.drain();
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([history(s.one.id)]);
    expect(audience.recheck).not.toHaveBeenCalled();
  });

  it("validates the actual serialized snapshot, not a toJSON object's claimed identity", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id);
    const message = { ...delta(s.one.id), toJSON: () => delta(s.two.id) };
    expect(delivery.send(message, { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    expect(socket.sent).toEqual([]);
  });

  it("disposes idempotently, removes listeners and cannot be reused", () => {
    const s = setup();
    const { delivery, socket } = s.client(s.alice.session.id, true);
    delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id });
    delivery.dispose();
    delivery.dispose();
    expect(delivery.queuedBytes).toBe(0);
    s.memberships.replace(s.one.id, []);
    s.sessions.logout(s.alice.token);
    socket.drain();
    vi.advanceTimersByTime(20);
    expect(delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    expect(socket.sent).toEqual([]);
  });
});

it("binds real authenticated WebSockets to audiences, revokes blocked deliveries and preserves other clients", async () => {
  const s = setup(false);
  const origin = "https://chat.example.test";
  const auth = new AuthTransport({ accounts: s.accounts, sessions: s.sessions,
    config: loadAuthConfig({ CHATWCA_USERS_FILE: "/operator/users.json", CHATWCA_PUBLIC_ORIGIN: origin }),
    login: { authenticate: async () => null }, ready: () => true,
  });
  const app = express();
  app.use("/api", auth.api);
  app.use("/api", auth.errors);
  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const peers = new Map<string, { delivery: AuthorizedOutbound; blocked: boolean }>();
  const clients: WebSocket[] = [];
  server.on("upgrade", (request, socket, head) => {
    try {
      const session = auth.admitUpgrade(request);
      wss.handleUpgrade(request, socket, head, (ws) => {
        if (!auth.bindSocket(ws, session)) return;
        const peer = { delivery: undefined as unknown as AuthorizedOutbound, blocked: true };
        // Real ws sends/receives, with deterministic application backpressure.
        // This tests the application's queue, not retracting bytes already in ws.
        const wire: OutboundSocket = {
          get readyState() { return ws.readyState; },
          get bufferedAmount() { return peer.blocked ? 100 : ws.bufferedAmount; },
          send: (data, callback) => ws.send(data, callback), close: (code, reason) => ws.close(code, reason),
        };
        peer.delivery = new AuthorizedOutbound({ socket: wire, sessionId: auth.requireSocketSession(ws).id,
          authorization: s.authorization, sessions: s.sessions, memberships: s.memberships,
          flow: { highWaterBytes: 100, pollIntervalMs: 10 },
        });
        peers.set(session.id, peer);
        ws.once("close", () => peer.delivery.dispose());
      });
    } catch { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const connect = async (issued: typeof s.alice) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { Host: "chat.example.test", Origin: origin, Cookie: `__Host-chatwca_session=${issued.token}` },
    });
    clients.push(client);
    const messages: ServerMessage[] = [];
    client.on("message", (data) => messages.push(JSON.parse(String(data)) as ServerMessage));
    await new Promise<void>((resolve, reject) => { client.once("open", resolve); client.once("error", reject); });
    return { client, messages, peer: peers.get(issued.session.id)! };
  };
  const barrier = (client: WebSocket) => new Promise<void>((resolve, reject) => {
    client.once("pong", () => resolve());
    client.once("error", reject);
    client.ping();
  });
  try {
    const alice = await connect(s.alice);
    const bob = await connect(s.bob);
    const admin = await connect(s.admin);
    for (const peer of peers.values()) {
      peer.delivery.send(delta(s.one.id), { kind: "workspace", workspaceId: s.one.id });
      peer.delivery.send(delta(s.two.id), { kind: "workspace", workspaceId: s.two.id });
      peer.delivery.send({ type: "jobs", jobs: [] }, { kind: "admins" });
    }
    expect(alice.peer.delivery.queuedBytes).toBeGreaterThan(0);
    expect(bob.peer.delivery.queuedBytes).toBeGreaterThan(0);
    s.memberships.replace(s.one.id, []);
    s.memberships.replace(s.one.id, [ALICE]);
    expect(alice.peer.delivery.queuedBytes).toBe(0);
    expect(bob.peer.delivery.queuedBytes).toBe(0);
    bob.peer.delivery.send(delta(s.two.id, 2), { kind: "workspace", workspaceId: s.two.id });
    for (const peer of peers.values()) peer.blocked = false;
    await vi.waitFor(() => { for (const peer of peers.values()) expect(peer.delivery.queuedBytes).toBe(0); });
    await Promise.all([alice, bob, admin].map(({ client }) => barrier(client)));
    expect(alice.messages).toEqual([]);
    expect(bob.messages).toEqual([delta(s.two.id, 2)]);
    expect(admin.messages).toEqual([delta(s.one.id), delta(s.two.id), { type: "jobs", jobs: [] }]);

    alice.peer.blocked = true;
    alice.peer.delivery.send(delta(s.one.id, 3), { kind: "workspace", workspaceId: s.one.id });
    const closed = new Promise<number>((resolve) => alice.client.once("close", resolve));
    s.sessions.logout(s.alice.token);
    expect(alice.peer.delivery.queuedBytes).toBe(0);
    expect(await closed).toBe(AUTH_SOCKET_CLOSE_CODE);
    bob.peer.delivery.send(delta(s.two.id, 3), { kind: "workspace", workspaceId: s.two.id });
    await barrier(bob.client);
    expect(bob.messages).toEqual([delta(s.two.id, 2), delta(s.two.id, 3)]);
  } finally {
    for (const peer of peers.values()) peer.delivery.dispose();
    for (const client of clients) client.terminate();
    for (const ws of wss.clients) ws.terminate();
    s.sessions.dispose();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
