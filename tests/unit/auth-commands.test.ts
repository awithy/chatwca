import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository, type RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import { ClientCommandSchema, type ClientCommand, type ClientCommandType, type ConversationOwner } from "../../src/shared/protocol.js";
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
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-command-auth-"));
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
  const records = new Map<string, { workspaceId: string; securityProfile: RuntimeWorkspacePolicy["securityProfile"] }>();
  records.set("live", { workspaceId: one.id, securityProfile: "workspace-sandboxed" });
  records.set("foreign", { workspaceId: two.id, securityProfile: "workspace-sandboxed" });
  const owners = new Map<string, ConversationOwner>();
  const registry = {
    get: vi.fn((conversationId: string) => records.get(conversationId)),
    getActiveOwner: vi.fn((conversationId: string) => owners.get(conversationId)),
  };
  const listSessions = vi.fn(async (_cwd: string): Promise<readonly SessionInfo[]> => []);
  const history = new SessionHistory({ listSessions });
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  return {
    root, accounts, sessions, admin, alice, bob, workspaces, one, two, open, memberships, records, owners,
    registry, listSessions, history, sandboxReady, authorization, commands, admission,
    expire: () => { now += SESSION_LIFETIME_MS; },
  };
}

type Setup = ReturnType<typeof setup>;
function addHistory(s: Setup) {
  const file = path.join(s.root, "persisted.jsonl");
  writeFileSync(file, "trusted session resolver fixture");
  s.listSessions.mockImplementation(async (cwd) => [{
    id: "persisted", cwd: s.one.path, path: file,
    created: new Date(1), modified: new Date(2), messageCount: 1, firstMessage: "Hello", allMessagesText: "Hello",
  }].filter((info) => info.cwd === cwd));
  return file;
}

// Compile-time and runtime completeness checks: every current command has a
// valid example AND an explicit expected policy, including every job read.
const examples = {
  "workspace.list": { type: "workspace.list", requestId: "r" },
  "workspace.members.list": { type: "workspace.members.list", requestId: "r", workspaceId: "workspace-1" },
  "workspace.members.replace": { type: "workspace.members.replace", requestId: "r", workspaceId: "workspace-1", userIds: [ALICE] },
  "workspace.create": { type: "workspace.create", requestId: "r", name: "New", path: "/new", sessionStorage: "pi-default", securityProfile: "unrestricted" },
  "workspace.update": { type: "workspace.update", requestId: "r", workspaceId: "workspace-1", name: "New" },
  "workspace.delete": { type: "workspace.delete", requestId: "r", workspaceId: "workspace-1" },
  "history.list": { type: "history.list", requestId: "r", workspaceId: "workspace-1" },
  "history.recent": { type: "history.recent", requestId: "r", limit: 12 },
  "conversation.create": { type: "conversation.create", requestId: "r", workspaceId: "workspace-1" },
  "conversation.open": { type: "conversation.open", requestId: "r", workspaceId: "workspace-1", conversationId: "live" },
  "conversation.state": { type: "conversation.state", requestId: "r", conversationId: "live" },
  "conversation.rename": { type: "conversation.rename", requestId: "r", conversationId: "live", title: "Shared" },
  "conversation.close": { type: "conversation.close", requestId: "r", conversationId: "live" },
  "conversation.delete": { type: "conversation.delete", requestId: "r", workspaceId: "workspace-1", conversationId: "live" },
  "conversation.fork": { type: "conversation.fork", requestId: "r", conversationId: "live", entryId: "entry" },
  "conversation.rewind": { type: "conversation.rewind", requestId: "r", conversationId: "live", entryId: "entry" },
  "prompt.submit": { type: "prompt.submit", requestId: "r", conversationId: "live", text: "Hello", images: [] },
  "prompt.steer": { type: "prompt.steer", requestId: "r", conversationId: "live", text: "Hello", images: [] },
  "prompt.followUp": { type: "prompt.followUp", requestId: "r", conversationId: "live", text: "Hello", images: [] },
  "conversation.abort": { type: "conversation.abort", requestId: "r", conversationId: "live" },
  "job.list": { type: "job.list", requestId: "r" },
  "job.create": { type: "job.create", requestId: "r", name: "Report", workspaceId: "workspace-1", prompt: "Report", schedule: { kind: "interval", intervalMinutes: 60 }, enabled: true },
  "job.update": { type: "job.update", requestId: "r", jobId: "job-1", name: "Changed" },
  "job.delete": { type: "job.delete", requestId: "r", jobId: "job-1" },
  "job.run": { type: "job.run", requestId: "r", jobId: "job-1" },
  "job.abort": { type: "job.abort", requestId: "r", jobId: "job-1", runId: "run-1" },
  "job.runs": { type: "job.runs", requestId: "r", jobId: "job-1" },
  "job.run.state": { type: "job.run.state", requestId: "r", jobId: "job-1", runId: "run-1" },
} satisfies Record<ClientCommandType, ClientCommand>;

const policy = {
  "workspace.members.list": "admin", "workspace.members.replace": "admin",
  "workspace.list": "list", "workspace.create": "admin", "workspace.update": "admin", "workspace.delete": "admin",
  "history.list": "workspace", "history.recent": "list", "conversation.create": "workspace", "conversation.open": "conversation",
  "conversation.state": "conversation", "conversation.rename": "conversation", "conversation.close": "conversation",
  "conversation.delete": "conversation", "conversation.fork": "conversation", "conversation.rewind": "conversation",
  "prompt.submit": "conversation", "prompt.steer": "conversation", "prompt.followUp": "conversation", "conversation.abort": "conversation",
  "job.list": "admin", "job.create": "admin", "job.update": "admin", "job.delete": "admin", "job.run": "admin",
  "job.abort": "admin", "job.runs": "admin", "job.run.state": "admin",
} satisfies Record<ClientCommandType, "admin" | "list" | "workspace" | "conversation">;

const jobOwner: ConversationOwner = { kind: "scheduled-job", jobId: "job-1", runId: "run-1" };

describe("CommandAuthorization", () => {
  it("has valid examples and explicit policies for the entire closed wire union", () => {
    const types = ClientCommandSchema.anyOf.map((schema) => schema.properties.type.const).sort();
    expect(Object.keys(examples).sort()).toEqual(types);
    expect(Object.keys(policy).sort()).toEqual(types);
    for (const command of Object.values(examples)) expect(Value.Check(ClientCommandSchema, command)).toBe(true);
  });

  it.each(Object.keys(examples) as ClientCommandType[])("enforces admin, assigned and disjoint policy for %s", async (type) => {
    const s = setup();
    const command = examples[type];
    const admin = await s.commands.admit(s.admin.session.id, command);
    s.commands.recheck(admin);
    if (policy[type] === "admin") {
      await expect(s.commands.admit(s.alice.session.id, command)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
      await expect(s.commands.admit(s.bob.session.id, command)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
      expect(s.listSessions).not.toHaveBeenCalled();
      expect(s.admission.admit).not.toHaveBeenCalled();
    } else {
      const alice = await s.commands.admit(s.alice.session.id, command);
      expect(alice.principal.id).toBe(ALICE);
      s.commands.recheck(alice);
      if (policy[type] === "list") await expect(s.commands.admit(s.bob.session.id, command)).resolves.toBeDefined();
      else await expect(s.commands.admit(s.bob.session.id, command)).rejects.toThrow(error(
        policy[type] === "workspace" ? ERROR_CODES.WORKSPACE_NOT_FOUND : ERROR_CODES.CONVERSATION_NOT_FOUND,
      ));
    }
  });

  it("requires an active server digest handle, never raw tokens or client principals", async () => {
    const s = setup();
    for (const handle of ["", "absent", s.admin.token, { principal: s.admin.session.principal }]) {
      await expect(s.commands.admit(handle as string, examples["workspace.list"])).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    }
    expect(s.registry.get).not.toHaveBeenCalled();
    expect(s.listSessions).not.toHaveBeenCalled();
  });

  it("rejects unknown/malformed commands and all client identity/author/scope injection", async () => {
    const s = setup();
    for (const value of [null, [], {}, { type: "future.command", requestId: "r" },
      ...["principal", "role", "author", "sessionId", "workspaceId", "accessScope"].map((key) => ({
        ...examples["prompt.submit"], [key]: key === "workspaceId" ? s.one.id : { role: "admin" },
      })),
      { ...examples["conversation.create"], workspaceId: "" },
      { ...examples["workspace.list"], execute: () => undefined },
    ]) {
      await expect(s.commands.admit(s.alice.session.id, value)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    }
    expect(s.registry.get).not.toHaveBeenCalled();
    expect(s.admission.admit).not.toHaveBeenCalled();
  });

  it("detaches and recursively freezes commands before IO, without serializing host paths or session material", async () => {
    const s = setup();
    const command = { ...examples["prompt.submit"], images: [{ mimeType: "image/png", encoding: "base64", data: "YQ==" }] };
    const pending = s.commands.admit(s.alice.session.id, command);
    command.conversationId = "foreign";
    command.images[0]!.data = "changed";
    const access = await pending;
    expect(access.command).toMatchObject({ conversationId: "live", images: [{ data: "YQ==" }] });
    expect(Object.isFrozen(access)).toBe(true);
    expect(Object.isFrozen(access.command)).toBe(true);
    expect("images" in access.command && Object.isFrozen(access.command.images)).toBe(true);
    expect("images" in access.command && Object.isFrozen(access.command.images[0])).toBe(true);
    expect(JSON.stringify(access)).not.toMatch(/passwordHash|sessionFile|csrf|policy|dataDirectory/u);
    expect(JSON.stringify(access)).not.toContain(s.alice.token);
    expect(JSON.stringify(access)).not.toContain(s.alice.session.id);
  });

  it("rejects copied or foreign-service receipts, including server-only context access", async () => {
    const s = setup();
    const access = await s.commands.admit(s.alice.session.id, examples["conversation.create"]);
    const other = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    for (const receipt of [{ ...access }, Object.freeze({ ...access })]) {
      expect(() => s.commands.recheck(receipt)).toThrow(error(ERROR_CODES.FORBIDDEN));
      expect(() => s.commands.runtimePolicy(receipt)).toThrow(error(ERROR_CODES.FORBIDDEN));
      expect(() => s.commands.persistedSessionFile(receipt)).toThrow(error(ERROR_CODES.FORBIDDEN));
    }
    expect(() => other.recheck(access)).toThrow(error(ERROR_CODES.FORBIDDEN));
  });

  it("uses current complete-set receipts even for empty workspace listings", async () => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const access = await s.commands.admit(s.alice.session.id, examples["workspace.list"]);
    s.commands.recheck(access);
    s.memberships.replace(s.one.id, [ALICE]);
    s.memberships.replace(s.one.id, []);
    expect(() => s.commands.recheck(access)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    const admin = await s.commands.admit(s.admin.session.id, examples["workspace.list"]);
    s.memberships.replace(s.one.id, [ALICE]);
    s.commands.recheck(admin);
  });

  it("rejects forged workspace/conversation pairs before trusted history or runtime IO", async () => {
    const s = setup();
    for (const type of ["conversation.open", "conversation.delete"] as const) {
      await expect(s.commands.admit(s.alice.session.id, { ...examples[type], conversationId: "foreign" }))
        .rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    }
    expect(s.listSessions).not.toHaveBeenCalled();
    expect(s.admission.admit).not.toHaveBeenCalled();
  });

  it("requires fresh scoped canonical history for persisted open/delete, not a cached listing", async () => {
    const s = setup();
    const file = addHistory(s);
    for (const type of ["conversation.open", "conversation.delete"] as const) {
      const access = await s.commands.admit(s.alice.session.id, { ...examples[type], conversationId: "persisted" });
      expect(access.workspaceId).toBe(s.one.id);
      expect(s.commands.persistedSessionFile(access)).toBe(file);
      expect(JSON.stringify(access)).not.toContain(file);
      expect(s.listSessions).toHaveBeenLastCalledWith(s.one.path);
      if (type === "conversation.open") expect(s.commands.runtimePolicy(access).workspaceId).toBe(s.one.id);
      else expect(() => s.commands.runtimePolicy(access)).toThrow(error(ERROR_CODES.INVALID_COMMAND));
    }
    s.listSessions.mockResolvedValue([]);
    expect(s.history.latest(s.one.id).conversations).toHaveLength(1);
    await expect(s.commands.admit(s.alice.session.id, { ...examples["conversation.open"], conversationId: "persisted" }))
      .rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    await expect(s.commands.admit(s.alice.session.id, { ...examples["conversation.state"], conversationId: "persisted" }))
      .rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
  });

  it.each(["conversation.create", "conversation.open", "conversation.fork", "conversation.rewind"] as const)("requires fresh runtime admission for %s", async (type) => {
    const s = setup();
    const access = await s.commands.admit(s.alice.session.id, examples[type]);
    expect(s.admission.admit).toHaveBeenCalledOnce();
    expect(s.commands.runtimePolicy(access)).toMatchObject({ workspaceId: s.one.id, securityProfile: "workspace-sandboxed" });
    expect(s.commands.persistedSessionFile(access)).toBeUndefined();
    expect(JSON.stringify(access)).not.toContain(s.one.path);
  });

  it("denies user access to unrestricted live runtimes and never falls back after sandbox failure", async () => {
    const s = setup();
    s.records.set("live", { workspaceId: s.one.id, securityProfile: "unrestricted" });
    await expect(s.commands.admit(s.alice.session.id, examples["prompt.submit"])).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    await expect(s.commands.admit(s.admin.session.id, examples["prompt.submit"])).resolves.toBeDefined();
    s.admission.admit.mockRejectedValueOnce(new AppError(ERROR_CODES.SANDBOX_UNAVAILABLE));
    await expect(s.commands.admit(s.alice.session.id, examples["conversation.create"])).rejects.toThrow(error(ERROR_CODES.SANDBOX_UNAVAILABLE));
    expect(s.admission.admit).toHaveBeenCalledOnce();
    s.sandboxReady.mockReturnValue(false);
    await expect(s.commands.admit(s.alice.session.id, examples["conversation.create"])).rejects.toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
  });

  it("requires policy identity and sandbox profile to match admission, even with a faulty policy supplier", async () => {
    const s = setup();
    const policy = await s.workspaces.requireUsable(s.one.id);
    const usable = vi.spyOn(s.workspaces, "requireUsable");
    for (const changes of [{ workspaceId: s.two.id }, { securityProfile: "unrestricted" as const }]) {
      usable.mockResolvedValueOnce({ ...policy, ...changes });
      await expect(s.commands.admit(s.alice.session.id, examples["conversation.create"])).rejects.toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    }
  });

  it("keeps shared membership rather than per-author ownership for every permitted chat action", async () => {
    const s = setup();
    s.memberships.replace(s.one.id, [ALICE, BOB]);
    for (const [type, command] of Object.entries(examples)) {
      if (policy[type as ClientCommandType] === "conversation") {
        const access = await s.commands.admit(s.bob.session.id, command);
        expect(access.workspaceId).toBe(s.one.id);
        s.commands.recheck(access);
      }
    }
  });

  it("allows reading job output but prevents user job control via conversation abort", async () => {
    const s = setup();
    s.owners.set("live", jobOwner);
    for (const type of ["conversation.state", "conversation.open"] as const) {
      await expect(s.commands.admit(s.alice.session.id, examples[type])).resolves.toBeDefined();
    }
    for (const type of ["conversation.rename", "conversation.close", "conversation.delete", "conversation.fork", "conversation.rewind", "prompt.submit", "prompt.steer", "prompt.followUp", "conversation.abort"] as const) {
      await expect(s.commands.admit(s.alice.session.id, examples[type])).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
      if (type !== "conversation.abort") await expect(s.commands.admit(s.admin.session.id, examples[type])).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    }
    await expect(s.commands.admit(s.admin.session.id, examples["conversation.abort"])).resolves.toBeDefined();
  });

  it("rechecks job ownership at execution without exposing it to unauthorized callers", async () => {
    const s = setup();
    const prompt = await s.commands.admit(s.alice.session.id, examples["prompt.submit"]);
    const abort = await s.commands.admit(s.alice.session.id, examples["conversation.abort"]);
    s.owners.set("live", jobOwner);
    expect(() => s.commands.recheck(prompt)).toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    expect(() => s.commands.recheck(abort)).toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    s.registry.getActiveOwner.mockClear();
    await expect(s.commands.admit(s.bob.session.id, examples["conversation.abort"])).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    expect(s.registry.getActiveOwner).not.toHaveBeenCalled();
  });

  it.each(["regrant", "logout", "expiry", "outage", "policy", "replacement"] as const)("invalidates queued admission after %s before execution", async (change) => {
    const s = setup();
    const access = await s.commands.admit(s.alice.session.id, examples["prompt.submit"]);
    if (change === "regrant") { s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, [ALICE]); }
    if (change === "logout") s.sessions.logout(s.alice.token);
    if (change === "expiry") s.expire();
    if (change === "outage") s.sandboxReady.mockReturnValue(false);
    if (change === "policy") s.workspaces.update(s.one.id, { name: "Changed" });
    if (change === "replacement") s.records.set("live", { workspaceId: s.one.id, securityProfile: "workspace-sandboxed" });
    const execute = vi.fn();
    await expect(Promise.resolve().then(() => { s.commands.recheck(access); execute(access.command); })).rejects.toBeInstanceOf(AppError);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["regrant", "logout", "outage", "replacement", "job-owner"] as const)("suppresses runtime admission after %s during policy IO", async (change) => {
    const s = setup();
    const entered = deferred();
    const gate = deferred();
    s.admission.admit.mockImplementationOnce(async () => { entered.resolve(); await gate.promise; });
    const pending = s.commands.admit(s.alice.session.id, examples["conversation.fork"]);
    await entered.promise;
    if (change === "regrant") { s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, [ALICE]); }
    if (change === "logout") s.sessions.logout(s.alice.token);
    if (change === "outage") s.sandboxReady.mockReturnValue(false);
    if (change === "replacement") s.records.set("live", { workspaceId: s.one.id, securityProfile: "workspace-sandboxed" });
    if (change === "job-owner") s.owners.set("live", jobOwner);
    gate.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
  });

  it("does not turn runtime IO failure into a stale error after revoke/regrant", async () => {
    const s = setup();
    const entered = deferred();
    const gate = deferred();
    s.admission.admit.mockImplementationOnce(async () => {
      entered.resolve(); await gate.promise;
      throw new AppError(ERROR_CODES.SANDBOX_UNAVAILABLE);
    });
    const pending = s.commands.admit(s.alice.session.id, examples["conversation.create"]);
    await entered.promise;
    s.memberships.replace(s.one.id, []);
    s.memberships.replace(s.one.id, [ALICE]);
    gate.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(["regrant", "logout", "replacement"] as const)("suppresses persisted-history admission after %s during IO", async (change) => {
    const s = setup();
    addHistory(s);
    const original = s.listSessions.getMockImplementation()!;
    const entered = deferred();
    const gate = deferred();
    s.listSessions.mockImplementation(async (cwd) => { entered.resolve(); await gate.promise; return original(cwd); });
    const pending = s.commands.admit(s.alice.session.id, { ...examples["conversation.open"], conversationId: "persisted" });
    await entered.promise;
    if (change === "regrant") { s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, [ALICE]); }
    if (change === "logout") s.sessions.logout(s.alice.token);
    if (change === "replacement") s.records.set("persisted", { workspaceId: s.two.id, securityProfile: "workspace-sandboxed" });
    gate.resolve();
    await expect(pending).rejects.toBeInstanceOf(AppError);
    expect(s.admission.admit).not.toHaveBeenCalled();
  });

  it("invalidates server-only context after revocation and intentional lifecycle transitions", async () => {
    const s = setup();
    addHistory(s);
    const access = await s.commands.admit(s.alice.session.id, { ...examples["conversation.open"], conversationId: "persisted" });
    s.records.set("persisted", { workspaceId: s.one.id, securityProfile: "workspace-sandboxed" });
    expect(() => s.commands.recheck(access)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(() => s.commands.persistedSessionFile(access)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    const create = await s.commands.admit(s.alice.session.id, examples["conversation.create"]);
    s.memberships.replace(s.one.id, []);
    expect(() => s.commands.runtimePolicy(create)).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
  });
});
