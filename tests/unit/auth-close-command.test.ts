import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CloseCommandExecutor } from "../../src/server/auth/close-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationCloseGuard, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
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
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-close-command-"));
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
  const faux = fauxProvider({ provider: "close-command-faux", tokensPerSecond: 100_000 });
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
  const registry = new ConversationRegistry({ runtimeFactory: factory, refreshHistory, onListenerError: listenerErrors });
  cleanups.push(() => registry.dispose());
  const history = new SessionHistory();
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  const executor = new CloseCommandExecutor({ commands, registry });
  const policy = await workspaces.requireUsable(one.id);
  const record = await registry.create(policy);
  faux.setResponses([fauxAssistantMessage("Persisted shared reply")]);
  await record.runtime.prompt("Another member's shared prompt");
  await registry.getState(record.id);
  refreshHistory.mockClear();
  const nativeDispose = record.runtime.dispose.bind(record.runtime);
  const dispose = vi.spyOn(record.runtime, "dispose");
  const close = { type: "conversation.close" as const, requestId: "close", conversationId: record.id };
  const run = async (sessionId = alice.session.id) => executor.execute(await commands.admit(sessionId, close));
  const client = () => {
    const socket = new FakeSocket();
    const delivery = new AuthorizedOutbound({ socket, sessionId: alice.session.id, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { root, sessions, alice, bob, admin, accounts, workspaces, one, two, memberships, sandboxReady, authorization,
    commands, executor, registry, record, refreshHistory, listenerErrors, history, nativeDispose, dispose, close, run, client, policy,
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
function pauseDisposal(s: Setup, failing = false) {
  const entered = deferred();
  const release = deferred();
  s.dispose.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    await s.nativeDispose();
    if (failing) throw new Error("private native disposal failure");
  });
  return { entered: entered.promise, release: release.resolve };
}

// These are standalone execution/delivery tests, NOT authenticated production HTTP
// or real ordinary-user sandbox verification. No application auth mount is added.
describe("CloseCommandExecutor with real registry and pinned Pi", () => {
  it.each(["member", "admin"])("closes a shared runtime as %s while retaining native history and original workspace access", async (role) => {
    const s = await setup();
    const before = readFileSync(s.record.sessionFile, "utf8");
    const receipt = await s.commands.admit(role === "member" ? s.alice.session.id : s.admin.session.id, s.close);
    const result = await s.executor.execute(receipt);
    expect(result.response).toEqual({ type: "ack", requestId: "close", command: "conversation.close" });
    expect(result.affectedWorkspaceId).toBe(s.one.id);
    expect(s.registry.get(s.record.id)).toBeUndefined();
    expect(s.record.runtime.teardownComplete).toBe(true);
    expect(s.dispose).toHaveBeenCalledOnce();
    expect(readFileSync(s.record.sessionFile, "utf8")).toBe(before);
    expect(s.refreshHistory).toHaveBeenCalledOnce();
    expect(s.refreshHistory.mock.calls[0]?.[1]).toEqual({ recheck: expect.any(Function) });
    expect(() => s.commands.recheck(receipt)).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    result.recheck(); // Original live receipt retires, ORIGINAL workspace receipt survives.
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.response)).toBe(true);
  });

  it("rejects disjoint users, raw tokens and injected fields before runtime IO", async () => {
    const s = await setup();
    await expect(s.commands.admit(s.bob.session.id, s.close)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_NOT_FOUND));
    await expect(s.commands.admit(s.alice.token, s.close)).rejects.toThrow(error(ERROR_CODES.AUTHENTICATION_REQUIRED));
    await expect(s.commands.admit(s.alice.session.id, { ...s.close, principal: { role: "admin" } })).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(s.dispose).not.toHaveBeenCalled();
    expect(s.registry.get(s.record.id)).toBe(s.record);
  });

  it("uses frozen admitted commands and rejects copied/foreign/unsupported receipts", async () => {
    const s = await setup();
    const input = { ...s.close };
    const receipt = await s.commands.admit(s.alice.session.id, input);
    input.conversationId = "foreign";
    input.requestId = "mutated";
    await expect(s.executor.execute({ ...receipt })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const other = new CommandAuthorization({ authorization: s.authorization, registry: s.registry });
    await expect(s.executor.execute(await other.admit(s.alice.session.id, s.close))).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    const unsupported = await s.commands.admit(s.admin.session.id, { type: "workspace.list", requestId: "r" });
    await expect(s.executor.execute(unsupported)).rejects.toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(() => s.commands.closeWorkspaceRecheck(unsupported)).toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(() => s.commands.closeWorkspaceRecheck({ ...receipt })).toThrow(error(ERROR_CODES.FORBIDDEN));
    expect((await s.executor.execute(receipt)).response.requestId).toBe("close");
  });

  it.each(kinds)("rejects queued close after %s without detaching or disposing the runtime", async (kind) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.close);
    const unsubscribe = vi.spyOn(s.record, "unsubscribe");
    changes[kind](s);
    await expect(s.executor.execute(receipt)).rejects.toBeInstanceOf(AppError);
    expect(s.dispose).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(s.refreshHistory).not.toHaveBeenCalled();
    expect(s.registry.get(s.record.id)).toBe(s.record);
  });

  for (const failing of [false, true]) {
    it.each(kinds)(`finishes admitted teardown but suppresses ${failing ? "failed" : "successful"} completion/refresh after %s`, async (kind) => {
      const s = await setup();
      const closed = vi.fn();
      s.registry.subscribe((event) => { if (event.type === "conversation.closed") closed(event.record.id); });
      const gate = pauseDisposal(s, failing);
      const pending = s.run();
      await gate.entered;
      changes[kind](s);
      gate.release();
      await expect(pending).rejects.toBeInstanceOf(AppError);
      expect(s.record.runtime.teardownComplete).toBe(true);
      expect(s.registry.get(s.record.id)).toBeUndefined();
      expect(closed).toHaveBeenCalledExactlyOnceWith(s.record.id);
      expect(s.refreshHistory).not.toHaveBeenCalled();
      expect(s.listenerErrors).not.toHaveBeenCalled();
    });
  }

  it.each([false, true])("keeps original checks inside post-removal history IO/cache publication (failing=%s)", async (failing) => {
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
      if (failing) throw new Error("private history fault");
      return [];
    });
    s.refreshHistory.mockImplementation(async (workspaceId, guard) => {
      await history.refresh(s.workspaces.requireAvailable(workspaceId), guard);
    });
    const pending = s.run();
    await entered.promise;
    expect(s.registry.get(s.record.id)).toBeUndefined();
    s.revokeRegrant();
    release.resolve();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(history.latest(s.one.id)).toBe(original);
    expect(s.listenerErrors).not.toHaveBeenCalled();
  });

  it("rechecks after shared lifecycle observers before starting history refresh", async () => {
    const s = await setup();
    s.registry.subscribe((event) => { if (event.type === "conversation.closed") s.revokeRegrant(); });
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.registry.get(s.record.id)).toBeUndefined();
    expect(s.record.runtime.teardownComplete).toBe(true);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("reports native disposal failure when access is valid and still retires the live record", async () => {
    const s = await setup();
    const gate = pauseDisposal(s, true);
    const pending = s.run();
    await gate.entered;
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.INTERNAL_ERROR));
    expect(s.registry.get(s.record.id)).toBeUndefined();
    expect(s.refreshHistory).toHaveBeenCalledOnce();
  });

  it("retains best-effort history failure behavior while access remains valid", async () => {
    const s = await setup();
    s.refreshHistory.mockRejectedValueOnce(new Error("synthetic history failure"));
    const result = await s.run();
    expect(s.listenerErrors).toHaveBeenCalledOnce();
    result.recheck();
  });

  it.each(kinds)("retains original post-close final-delivery checks after %s", async (kind) => {
    const s = await setup();
    const result = await s.run();
    changes[kind](s);
    expect(result.recheck).toThrow(AppError);
  });

  it("invalidates old completion when the same persisted conversation is reopened", async () => {
    const s = await setup();
    const result = await s.run();
    await s.registry.open(s.policy, s.record.sessionFile);
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it("cannot revive an old absence receipt after reopen/close, even when the ID is absent again", async () => {
    const s = await setup();
    const original = await s.run();
    await s.registry.open(s.policy, s.record.sessionFile);
    const replacement = await s.run();
    expect(s.registry.get(s.record.id)).toBeUndefined();
    expect(original.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    replacement.recheck();
  });

  it("conservatively invalidates closed identity receipts on unrelated runtime registration", async () => {
    const s = await setup();
    const result = await s.run();
    await s.registry.create(await s.workspaces.requireUsable(s.two.id));
    expect(result.recheck).toThrow(error(ERROR_CODES.ACCESS_CHANGED));
  });

  it.each(["session", "sessionFile"] as const)("pins same-record %s at queued admission and through teardown", async (key) => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.close);
    const session = s.record.session;
    const sessionFile = s.record.sessionFile;
    const change = () => { if (key === "session") s.record.session = { ...session } as typeof session; else s.record.sessionFile += ".replacement"; };
    const restore = () => { s.record.session = session; s.record.sessionFile = sessionFile; };
    change();
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.dispose).not.toHaveBeenCalled();
    restore();
    const gate = pauseDisposal(s);
    const pending = s.executor.execute(receipt);
    await gate.entered;
    change();
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    restore();
    expect(s.record.runtime.teardownComplete).toBe(true);
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("preserves busy and fork-reservation constraints without disposing", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.close);
    s.record.status = "streaming";
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    s.record.status = "idle";
    const entry = s.record.session.sessionManager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user")!;
    const reservation = await s.registry.reserveFork(s.record.id, entry.id);
    try {
      await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
      expect(s.dispose).not.toHaveBeenCalled();
    } finally { reservation.release(); }
  });

  it("rejects job-owned close for both roles and ownership acquired after admission", async () => {
    const s = await setup();
    const receipt = await s.commands.admit(s.alice.session.id, s.close);
    const owner = { kind: "scheduled-job" as const, jobId: "job", runId: "run" };
    Object.defineProperty(s.record, "owner", { value: owner, configurable: true });
    for (const sessionId of [s.alice.session.id, s.admin.session.id]) {
      await expect(s.commands.admit(sessionId, s.close)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    }
    await expect(s.executor.execute(receipt)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    expect(s.dispose).not.toHaveBeenCalled();
  });

  it("does not join another request's pending transition or issue a second disposal", async () => {
    const s = await setup();
    const first = await s.commands.admit(s.alice.session.id, s.close);
    const second = await s.commands.admit(s.admin.session.id, s.close);
    const gate = pauseDisposal(s);
    const pending = s.executor.execute(first);
    await gate.entered;
    await expect(s.executor.execute(second)).rejects.toThrow(error(ERROR_CODES.CONVERSATION_BUSY));
    gate.release();
    (await pending).recheck();
    expect(s.dispose).toHaveBeenCalledOnce();
  });

  it("requires a genuine committed registry transition rather than a no-op close", async () => {
    const s = await setup();
    vi.spyOn(s.registry, "close").mockResolvedValueOnce();
    await expect(s.run()).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(s.dispose).not.toHaveBeenCalled();
  });

  it("rejects malformed registry guards, captures callbacks, and preserves cleanup after async closed rejection", async () => {
    const s = await setup();
    for (const guard of [
      { recheck: () => true, closed: () => {} },
      { recheck: async () => { throw new Error("async guard"); }, closed: () => {} },
      { recheck: () => {}, closed: null },
    ]) {
      await expect(s.registry.close(s.record.id, guard as unknown as ConversationCloseGuard)).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    }
    expect(s.dispose).not.toHaveBeenCalled();
    const gate = pauseDisposal(s);
    let revoked = false;
    const closed = vi.fn();
    const guard = { recheck: () => { if (revoked) throw new AppError(ERROR_CODES.ACCESS_CHANGED); }, closed };
    const pending = s.registry.close(s.record.id, guard);
    await gate.entered;
    guard.recheck = () => {};
    guard.closed = vi.fn();
    revoked = true;
    gate.release();
    await expect(pending).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(closed).toHaveBeenCalledOnce();
    expect(guard.closed).not.toHaveBeenCalled();
    expect(s.record.runtime.teardownComplete).toBe(true);
    expect(s.refreshHistory).not.toHaveBeenCalled();
    const reopened = await s.registry.open(s.policy, s.record.sessionFile);
    s.refreshHistory.mockClear();
    await expect(s.registry.close(reopened.id, {
      recheck: () => {}, closed: async () => { throw new Error("async transition"); },
    })).rejects.toThrow(error(ERROR_CODES.FORBIDDEN));
    expect(reopened.runtime.teardownComplete).toBe(true);
    expect(s.registry.get(reopened.id)).toBeUndefined();
    expect(s.refreshHistory).not.toHaveBeenCalled();
  });

  it("rejects the final teardown admission without poisoning a later close", async () => {
    const s = await setup();
    let checks = 0;
    const unsubscribe = vi.spyOn(s.record, "unsubscribe");
    await expect(s.registry.close(s.record.id, {
      recheck: () => { if (++checks === 3) throw new AppError(ERROR_CODES.ACCESS_CHANGED); }, closed: () => {},
    })).rejects.toThrow(error(ERROR_CODES.ACCESS_CHANGED));
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(s.dispose).not.toHaveBeenCalled();
    (await s.run()).recheck();
    expect(s.dispose).toHaveBeenCalledOnce();
  });

  it("drops a queued close ack on revoke/regrant while another valid close ack can be delivered", async () => {
    const s = await setup();
    vi.useFakeTimers();
    const result = await s.run();
    const { socket, delivery } = s.client();
    expect(delivery.send(result.response, { kind: "recipient", requestId: s.close.requestId, recheck: result.recheck })).toBe(true);
    expect(delivery.queuedBytes).toBeGreaterThan(0);
    s.revokeRegrant();
    expect(delivery.queuedBytes).toBe(0);
    expect(delivery.send(result.response, { kind: "recipient", requestId: s.close.requestId, recheck: result.recheck })).toBe(false);
    const reopened = await s.registry.open(s.policy, s.record.sessionFile);
    expect(reopened.id).toBe(s.record.id);
    const fresh = await s.run();
    expect(delivery.send(fresh.response, { kind: "recipient", requestId: s.close.requestId, recheck: fresh.recheck })).toBe(true);
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(10);
    expect(socket.sent).toEqual([fresh.response]);
  });
});
