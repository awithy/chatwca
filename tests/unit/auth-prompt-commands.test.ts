import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { PromptCommandExecutor } from "../../src/server/auth/prompt-commands.js";
import { OpenCommandExecutor } from "../../src/server/auth/open-command.js";
import { RewindCommandExecutor } from "../../src/server/auth/rewind-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry, type ConversationOperationGuard } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import type { OutboundSocket } from "../../src/server/outbound-flow.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { serializeActiveBranch } from "../../src/server/serialize.js";
import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type { ServerMessage } from "../../src/shared/protocol.js";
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
async function setup(extensions: ExtensionFactory[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-abort-command-"));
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
  const faux = fauxProvider({ provider: "abort-command-faux", tokensPerSecond: 100_000 });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  modelRuntime.registerNativeProvider(faux.provider);
  vi.spyOn(SandboxController, "start").mockImplementation(async (options) => ({
    state: "healthy", onFatalFailure: () => () => {}, close: vi.fn(async () => {}), readFile: vi.fn(),
    waitUntilReady: async () => {},
    abort: async () => { await options.abortActiveRun(); await options.waitForPiIdle(); },
  }) as unknown as SandboxController);
  const factory = await PiRuntimeFactory.create({
    modelRuntime, strictModelRuntime: modelRuntime, agentDir: pi,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }), resourceLoaderOptions: { extensionFactories: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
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
  const executor = new PromptCommandExecutor({ commands, registry });
  const policy = await workspaces.requireUsable(one.id);
  const record = await registry.create(policy);
  faux.setResponses([fauxAssistantMessage("Persisted shared reply")]);
  await record.runtime.prompt("Another member's shared prompt");
  await registry.getState(record.id);
  refreshHistory.mockClear();
  const nativeAbort = record.runtime.abort.bind(record.runtime);
  const abort = vi.spyOn(record.runtime, "abort");
  const abortCommand = { type: "prompt.submit" as const, requestId: "prompt", conversationId: record.id, text: "Alice shared prompt", images: [] };
  const run = async (sessionId = alice.session.id) => executor.execute(await commands.admit(sessionId, abortCommand));
  const client = () => {
    const socket = new FakeSocket();
    const delivery = new AuthorizedOutbound({ socket, sessionId: alice.session.id, authorization, sessions, memberships,
      flow: { highWaterBytes: 100, pollIntervalMs: 10, slowClientTimeoutMs: 1_000 },
    });
    cleanups.push(() => delivery.dispose());
    return { socket, delivery };
  };
  return { root, database, sessions, alice, bob, admin, accounts, workspaces, one, two, memberships, sandboxReady, authorization,
    commands, executor, registry, record, refreshHistory, listenerErrors, history, nativeAbort, abort, abortCommand, run, client, policy, faux,
    revokeRegrant: () => { memberships.replace(one.id, []); memberships.replace(one.id, [ALICE]); },
    expire: () => { now += SESSION_LIFETIME_MS; },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;
const changes = {
  revokeRegrant: (s: Setup) => s.revokeRegrant(),
  logout: (s: Setup) => s.sessions.logout(s.alice.token),
  expiry: (s: Setup) => s.expire(),
  policy: (s: Setup) => s.workspaces.update(s.one.id, { name: "Changed" }),
};
const kinds = Object.keys(changes) as (keyof typeof changes)[];

describe("PromptCommandExecutor genuine receipts and real Pi", () => {
  it("guarded close/reopen after removing the author account preserves its submission-time snapshot", async () => {
    const s = await setup(); await s.run(); await s.record.session.waitForIdle();
    const id = s.record.id; await s.registry.close(id);
    s.memberships.replace(s.one.id, []);
    const accounts = new AccountDirectory({ version: 1, users: [accountDocument().users[0]!] });
    const sessions = new SessionService(accounts); cleanups.push(() => sessions.dispose());
    const admin = sessions.issue("operator");
    const authorization = new AuthorizationService({ accounts, sessions, memberships: s.memberships, workspaces: s.workspaces, registry: s.registry, history: s.history, sandboxReady: () => true });
    cleanups.push(() => authorization.dispose());
    const commands = new CommandAuthorization({ authorization, registry: s.registry });
    const open = new OpenCommandExecutor({ commands, registry: s.registry });
    const result = await open.execute(await commands.admit(admin.session.id, { type: "conversation.open", requestId: "reopen", conversationId: id, workspaceId: s.one.id }));
    expect(accounts.findById(ALICE)).toBeUndefined();
    expect(result.response.conversation.messages.filter((m) => m.role === "user").at(-1)).toMatchObject({ author: { kind: "user", userId: ALICE, username: "alice" } });
  });
  it.each(["logout", "expiry"])("allows admitted shared continuation during actual native input preparation after %s, not a mocked runtime wait", async (kind) => {
    const entered = deferred(); const release = deferred(); cleanups.push(release.resolve);
    const s = await setup([(pi) => { pi.on("input", async (event) => {
      if (event.text === "native SDK preparation") { entered.resolve(); await release.promise; }
      return { action: "continue" };
    }); }]);
    const directory = path.join(path.dirname(s.one.path), "admin-workspace"); mkdirSync(directory);
    const workspace = s.workspaces.create({ name: "Admin", path: directory, securityProfile: "unrestricted", sessionStorage: "workspace" });
    const record = await s.registry.create(await s.workspaces.requireUsable(workspace.id));
    const submission = s.executor.execute(await s.commands.admit(s.admin.session.id, { ...s.abortCommand, conversationId: record.id, text: "native SDK preparation" }));
    const assertion = expect(submission).rejects.toBeDefined();
    await entered.promise;
    if (kind === "logout") s.sessions.logout(s.admin.token); else s.expire();
    release.resolve(); await assertion; await record.session.waitForIdle();
    const messages = serializeActiveBranch(SessionManager.open(record.sessionFile));
    expect(messages.find((m) => m.role === "user")).toMatchObject({ author: { kind: "user", userId: "operator", username: "admin" } });
    expect(messages.find((m) => m.role === "assistant")).toBeDefined();
  });
  it("preserves inherited authors on guarded rewind and attributes resubmitted editor text to Bob", async () => {
    const s = await setup(); s.memberships.replace(s.one.id, [ALICE, BOB]);
    await s.run(); await s.record.session.waitForIdle();
    await s.run(); await s.record.session.waitForIdle();
    const selected = serializeActiveBranch(s.record.session.sessionManager).filter((m) => m.role === "user").at(-1)!;
    const rewind = new RewindCommandExecutor({ commands: s.commands, registry: s.registry, history: s.history, workspaces: s.workspaces });
    const result = await rewind.execute(await s.commands.admit(s.bob.session.id, { type: "conversation.rewind", requestId: "rewind", conversationId: s.record.id, entryId: selected.entryId }));
    expect(result.response.editorText).toBe("Alice shared prompt");
    const inherited = result.response.conversation.messages.filter((m) => m.role === "user");
    expect(inherited.at(-1)).toMatchObject({ author: { kind: "user", userId: ALICE } });
    const id = result.response.conversation.id;
    await s.executor.execute(await s.commands.admit(s.bob.session.id, { ...s.abortCommand, conversationId: id, text: result.response.editorText }));
    await s.registry.get(id)!.session.waitForIdle();
    expect(serializeActiveBranch(SessionManager.open(s.registry.get(id)!.sessionFile)).filter((m) => m.role === "user").at(-1)).toMatchObject({ author: { kind: "user", userId: BOB, username: "bob" } });
  });
  it.each([false, true])("guards worker image success/failure after an actual pending IO boundary (failure=%s)", async (failure) => {
    const s = await setup();
    const access = await s.authorization.requireConversationAccess(s.alice.session.id, s.record.id);
    const entered = deferred(); const release = deferred(); cleanups.push(release.resolve);
    const reader = s.record.runtime.sandboxFileReader!;
    vi.spyOn(reader, "readFile").mockImplementation(async () => {
      entered.resolve(); await release.promise;
      if (failure) throw new Error("private worker failure");
      return { data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"), mimeType: "image/png" };
    });
    const pending = s.registry.getWorkspaceImage(s.record.id, "photo.png", { recheck: () => s.authorization.recheck(access) });
    const assertion = expect(pending).rejects.toBeDefined();
    await entered.promise; s.revokeRegrant(); release.resolve(); await assertion;
  });
  it("persists the detached server principal and protects final ack bytes", async () => {
    const s = await setup();
    const result = await s.run();
    await s.record.session.waitForIdle();
    const user = serializeActiveBranch(SessionManager.open(s.record.sessionFile)).filter((m) => m.role === "user").at(-1);
    expect(user).toMatchObject({ author: { kind: "user", userId: ALICE, username: "alice" } });
    const { socket, delivery } = s.client();
    expect(delivery.send(result.response, { kind: "recipient", requestId: "prompt", recheck: result.recheck })).toBe(true);
    expect(socket.sent).toEqual([]);
    s.revokeRegrant(); socket.bufferedAmount = 0;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(socket.sent).toEqual([]);
    expect(() => result.recheck()).toThrow();
  });
  it.each(kinds)("denies %s before real handoff after server waiting, including revoke/regrant", async (kind) => {
    const s = await setup();
    const admission = await s.commands.admit(s.alice.session.id, s.abortCommand);
    const entered = deferred(); const release = deferred(); cleanups.push(release.resolve);
    const native = s.registry.prompt.bind(s.registry);
    vi.spyOn(s.registry, "prompt").mockImplementationOnce(async (...args) => { entered.resolve(); await release.promise; return native(...args); });
    const before = readFileSync(s.record.sessionFile, "utf8");
    const calls = s.faux.state.callCount;
    const denied = s.executor.execute(admission);
    const assertion = expect(denied).rejects.toBeDefined();
    await entered.promise; changes[kind](s); release.resolve(); await assertion;
    expect(readFileSync(s.record.sessionFile, "utf8")).toBe(before);
    expect(s.faux.state.callCount).toBe(calls);
  });
  it.each(["busy", "fork"])("denies changed %s authority before handoff", async (kind) => {
    const s = await setup();
    const admission = await s.commands.admit(s.alice.session.id, s.abortCommand);
    if (kind === "busy") s.record.status = "streaming";
    let reservation;
    if (kind === "fork") {
      const entryId = serializeActiveBranch(s.record.session.sessionManager).find((m) => m.role === "user")!.entryId;
      reservation = await s.registry.reserveFork(s.record.id, entryId);
    }
    const calls = s.faux.state.callCount;
    await expect(s.executor.execute(admission)).rejects.toBeDefined();
    expect(s.faux.state.callCount).toBe(calls);
    reservation?.release();
  });
  it("refuses forged authors/submission IDs and foreign/zero-member commands", async () => {
    const s = await setup();
    for (const field of ["author", "principal", "submissionId"]) {
      await expect(s.commands.admit(s.alice.session.id, { ...s.abortCommand, [field]: "forged" })).rejects.toMatchObject({ code: ERROR_CODES.INVALID_COMMAND });
    }
    const job = await s.registry.createJobConversation(s.policy, { kind: "scheduled-job", jobId: "job-one", runId: "run-one" }, await s.registry.reserveRuntimeCapacity());
    await expect(s.commands.admit(s.alice.session.id, { ...s.abortCommand, conversationId: job.id })).rejects.toBeDefined();
    await expect(s.commands.admit(s.bob.session.id, s.abortCommand)).rejects.toBeDefined();
    s.memberships.replace(s.one.id, []);
    await expect(s.commands.admit(s.alice.session.id, s.abortCommand)).rejects.toBeDefined();
    const success = await s.run(s.admin.session.id);
    expect(success.response.command).toBe("prompt.submit");
    await s.record.session.waitForIdle();
  });
  it("admits native SDK core continuation after revoke, independently publishes to a current peer and withholds stale ack", async () => {
    const s = await setup(); s.memberships.replace(s.one.id, [ALICE, BOB]);
    const aliceClient = s.client(); aliceClient.socket.bufferedAmount = 0;
    const bobSocket = new FakeSocket(); bobSocket.bufferedAmount = 0;
    const bobDelivery = new AuthorizedOutbound({ socket: bobSocket, sessionId: s.bob.session.id, authorization: s.authorization, sessions: s.sessions, memberships: s.memberships });
    cleanups.push(() => bobDelivery.dispose());
    s.registry.subscribe((event) => {
      if (event.type !== "conversation.event") return;
      aliceClient.delivery.send(event.event, { kind: "workspace", workspaceId: s.one.id });
      bobDelivery.send(event.event, { kind: "workspace", workspaceId: s.one.id });
    });
    const entered = deferred(); const release = deferred(); cleanups.push(release.resolve);
    const core = s.record.session.agent.prompt.bind(s.record.session.agent);
    vi.spyOn(s.record.session.agent, "prompt").mockImplementationOnce(async (...args: [Parameters<typeof core>[0]]) => {
      entered.resolve(); await release.promise; return core(...args);
    });
    const submission = s.run(); const assertion = expect(submission).rejects.toBeDefined();
    await entered.promise; s.memberships.replace(s.one.id, [BOB]); release.resolve(); await assertion;
    await s.record.session.waitForIdle();
    expect(bobSocket.sent).toContainEqual(expect.objectContaining({ type: "message.completed", payload: expect.objectContaining({ message: expect.objectContaining({ role: "user", author: { kind: "user", userId: ALICE, username: "alice" } }) }) }));
    expect(aliceClient.socket.sent.some((m) => m.type === "message.completed" || m.type === "ack")).toBe(false);
    expect(serializeActiveBranch(SessionManager.open(s.record.sessionFile)).filter((m) => m.role === "user").at(-1)).toMatchObject({ author: { kind: "user", userId: ALICE } });
  });
});
