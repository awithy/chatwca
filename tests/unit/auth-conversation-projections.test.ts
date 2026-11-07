import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { HistoryCommandExecutor } from "../../src/server/auth/history-commands.js";
import { LiveCommandExecutor } from "../../src/server/auth/live-commands.js";
import { AuthorizedOutbound } from "../../src/server/auth/outbound.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import { serializeActiveBranch } from "../../src/server/serialize.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { MessageAuthorSchema } from "../../src/shared/message-author.js";
import { ServerMessageSchema, UserStateMessageSchema, type ConversationEvent } from "../../src/shared/protocol.js";
import { ChatSocketClient, ChatTransportError } from "../../src/web/src/api/client.js";
import { accountDocument } from "../fixtures/auth.js";

class BrowserSocket {
  readyState = 1;
  readonly sent: Array<{ type: string; requestId: string }> = [];
  readonly listeners = new Map<string, (event: { data?: unknown }) => void>();
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) { this.listeners.set(type, listener); }
  send(data: string) { this.sent.push(JSON.parse(data) as { type: string; requestId: string }); }
  close() { this.readyState = 3; this.listeners.get("close")?.({}); }
  server(message: unknown) { this.listeners.get("message")?.({ data: JSON.stringify(message) }); }
}

const ALICE = "member-alice";
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Real native persistence, runtime serializer, scoped history and SQLite policy.
 * Only model IO and worker startup are synthetic; this is NOT sandbox acceptance. */
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-conversation-projection-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const dir of [work, data, pi]) mkdirSync(dir);
  const db = openDatabase(data, ":memory:");
  cleanups.push(() => db.close());
  const accounts = new AccountDirectory(accountDocument());
  const sessions = new SessionService(accounts);
  cleanups.push(() => sessions.dispose());
  const alice = sessions.issue(ALICE);
  const admin = sessions.issue("operator");
  const workspaces = new WorkspaceRepository(db.connection, {
    policy: { mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [] },
    sandboxAdmission: { admit: async () => undefined, admitMount: async () => undefined },
  });
  const one = workspaces.create({ name: "Shared", path: work, sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
  const memberships = new MembershipRepository(db.connection, accounts);
  memberships.replace(one.id, [ALICE]);
  const faux = fauxProvider({ provider: "projection-faux", tokensPerSecond: 100_000 });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  modelRuntime.registerNativeProvider(faux.provider);
  const worker = { state: "healthy", onFatalFailure: () => () => {}, close: vi.fn(async () => {}) };
  vi.spyOn(SandboxController, "start").mockResolvedValue(worker as unknown as SandboxController);
  const factory = await PiRuntimeFactory.create({
    modelRuntime, strictModelRuntime: modelRuntime, agentDir: pi,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }) }),
    sessionOptions: () => ({ model: faux.getModel() }),
    sandbox: { config: { commandTimeoutMs: 1000 } as never, host: {} as never, worker: {} as never, hiddenPaths: [pi, data] },
  });
  const events: ConversationEvent[] = [];
  const registry = new ConversationRegistry({ runtimeFactory: factory });
  cleanups.push(() => registry.dispose());
  registry.subscribe((event) => { if (event.type === "conversation.event") events.push(event.event); });
  const history = new SessionHistory();
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady: () => true });
  cleanups.push(() => authorization.dispose());
  const projections = new RoleProjections({ authorization, workspaces, config: () => { throw new Error("must not read config"); } });
  const commands = new CommandAuthorization({ authorization, registry });
  const live = new LiveCommandExecutor({ commands, registry });
  const historyExecutor = new HistoryCommandExecutor({ commands, history, workspaces });
  const emptyResult = await historyExecutor.execute(await commands.admit(alice.session.id, { type: "history.list", requestId: "empty", workspaceId: one.id }));
  if (emptyResult.response.type !== "history") throw new Error("expected native empty history");
  const emptyHistory = { response: emptyResult.response, recheck: emptyResult.recheck };
  const record = await registry.create(await workspaces.requireUsable(one.id));
  faux.setResponses([fauxAssistantMessage("Assistant identity remains assistant")]);
  await record.runtime.prompt("Transcript retains /historical/host-path verbatim");
  await registry.getState(record.id); // Stabilize initial title/durability bookkeeping.
  const original = await live.execute(await commands.admit(alice.session.id, { type: "conversation.state", requestId: "state", conversationId: record.id }));
  const state = structuredClone(original.response.conversation);
  const projectedInput = { response: { ...original.response, conversation: state }, recheck: original.recheck };
  return { root, sessions, alice, admin, workspaces, one, memberships, registry, record, history, authorization, projections, events, state, original: projectedInput, commands, live, historyExecutor, emptyHistory,
    revokeRegrant: () => { memberships.replace(one.id, []); memberships.replace(one.id, [ALICE]); } };
}

describe("role-safe conversation projections from real producer output", () => {
  it("keeps admin diagnostics but selects a closed user allowlist without rewriting transcript", async () => {
    const s = await setup();
    const adminAccess = await s.authorization.requireConversationAccess(s.admin.session.id, s.record.id);
    s.state.networkPolicySetId = "private-policy-canary";
    s.state.effectiveHttpTools.push("private_tool_canary");
    const admin = s.projections.state(s.admin.session.id, { response: { ...s.original.response, conversation: s.state }, recheck: () => s.authorization.recheck(adminAccess) });
    const user = s.projections.state(s.alice.session.id, { ...s.original, response: { ...s.original.response, conversation: s.state } });
    expect(JSON.stringify(user.response)).not.toContain("private-policy-canary");
    expect(JSON.stringify(user.response)).not.toContain("private_tool_canary");
    expect(JSON.stringify(admin.response)).toContain("private-policy-canary");
    expect(admin.response.type).toBe("state");
    expect(JSON.stringify(admin.response)).toContain(s.root);
    expect(user.response.type).toBe("user.state");
    expect(Value.Check(UserStateMessageSchema, user.response)).toBe(true);
    expect(Value.Check(ServerMessageSchema, user.response)).toBe(true);
    expect(JSON.stringify(user.response)).not.toContain(s.root);
    expect(user.response.conversation.messages).toMatchObject([
      { role: "user", author: { kind: "unknown" }, blocks: [{ text: "Transcript retains /historical/host-path verbatim" }] },
      { role: "assistant" },
    ]);
    expect(user.response.conversation.messages[1]).not.toHaveProperty("author");
    expect(Object.isFrozen(user.response.conversation.messages[0])).toBe(true);
    expect(JSON.stringify(user.response)).not.toMatch(/sessionFile|"cwd"|networkPolicySetId|effectiveHttpTools|principal|submissionId|recheck/u);
    user.recheck();
    const oldTitle = user.response.conversation.title;
    s.state.title = "Later producer mutation";
    s.state.queue.steering.push({ text: "later", imageCount: 0 });
    expect(user.response.conversation.title).toBe(oldTitle);
    expect(user.response.conversation.queue.steering).toEqual([]);
  });

  it.each(["empty", "populated"] as const)("projects native scoped %s history retaining its original receipt", async (kind) => {
    const s = await setup();
    const executed = await s.historyExecutor.execute(await s.commands.admit(s.alice.session.id, { type: "history.list", requestId: "history", workspaceId: s.one.id }));
    if (executed.response.type !== "history") throw new Error("expected real history result");
    expect(executed.response.conversations).toHaveLength(1);
    expect(executed.response.conversations[0]!.sessionFile).toBe(s.record.sessionFile);
    const source = kind === "empty" ? s.emptyHistory : { response: executed.response, recheck: executed.recheck };
    const result = s.projections.history(s.alice.session.id, source);
    expect(result.response.type).toBe("user.history");
    expect(result.response.conversations).toHaveLength(kind === "empty" ? 0 : 1);
    expect(JSON.stringify(result.response)).not.toContain(s.root);
    expect(Value.Check(ServerMessageSchema, result.response)).toBe(true);
    result.recheck();
    s.revokeRegrant();
    expect(result.recheck).toThrow();
    // A fresh surrounding grant must not refresh the original collection.
    expect(() => s.projections.history(s.alice.session.id, source)).toThrow();
  });

  it("fails closed on nested extensions, while explicitly omitting privileged state fields", async () => {
    const s = await setup();
    Object.assign(s.state, { hostSettings: "private", submissionId: "private" });
    Object.assign(s.state.model!, { catalog: "private" });
    expect(() => s.projections.state(s.alice.session.id, s.original)).toThrow();
    delete (s.state.model as unknown as Record<string, unknown>).catalog;
    const user = s.projections.state(s.alice.session.id, s.original);
    expect(JSON.stringify(user.response)).not.toContain("private");
    expect(Value.Check(UserStateMessageSchema, { ...user.response, conversation: { ...user.response.conversation, cwd: "/private" } })).toBe(false);
  });

  it("projects actual normalized events and legacy reopened messages with the same unknown fallback", async () => {
    const s = await setup();
    const event = s.events.find((e) => e.type === "message.completed" && e.payload.message.role === "user");
    expect(event).toBeDefined();
    const live = s.projections.event(s.alice.session.id, event!);
    const reloaded = serializeActiveBranch(SessionManager.open(s.record.sessionFile));
    const reopened = s.projections.state(s.alice.session.id, { ...s.original, response: { ...s.original.response, conversation: { ...s.state, messages: reloaded } } });
    expect(live.response).toMatchObject({ payload: { message: { author: { kind: "unknown" } } } });
    expect(reopened.response.conversation.messages[0]).toMatchObject({ author: { kind: "unknown" } });
    s.revokeRegrant();
    expect(live.recheck).toThrow();
  });

  it("retains actual serializer image references, not session paths, credentials or receipt data", async () => {
    const s = await setup();
    // Synthetic tool output through real native persistence and registry serialization.
    const entryId = s.record.session.sessionManager.appendMessage({ role: "toolResult", toolCallId: "image-call", toolName: "read", timestamp: Date.now(), isError: false,
      content: [{ type: "text", text: "Generated image" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }] });
    const result = await s.live.execute(await s.commands.admit(s.alice.session.id, { type: "conversation.state", requestId: "image", conversationId: s.record.id }));
    const projected = s.projections.state(s.alice.session.id, result);
    const image = projected.response.conversation.messages.flatMap((item) => item.blocks).find((block) => block.type === "image");
    expect(image).toMatchObject({ type: "image", image: { mimeType: "image/png", url: `/api/conversations/${s.record.id}/messages/${entryId}/images/0` } });
    expect(JSON.stringify(projected.response)).not.toMatch(/"(?:sessionFile|token|cookie|csrf|submissionId|principal|recheck)"/u);
    expect(JSON.stringify(projected.response)).not.toContain(s.root);
  });

  it("validates actual live event families and rejects nested payload extensions", async () => {
    const s = await setup();
    expect(s.events.length).toBeGreaterThan(5);
    for (const event of s.events) {
      const result = s.projections.event(s.alice.session.id, event);
      expect(Value.Check(ServerMessageSchema, result.response)).toBe(true);
      expect(Object.isFrozen(result.response.payload)).toBe(true);
      expect(JSON.stringify(result.response)).not.toContain(s.root);
    }
    const event = s.events.find((item) => item.type === "message.completed");
    expect(event).toBeDefined();
    Object.assign(event!.payload, { globalSettings: "private-canary" });
    expect(() => s.projections.event(s.alice.session.id, event!)).toThrow();
  });

  it("validates tagged authors and pending authors without claiming persistence integration", async () => {
    const s = await setup();
    // Contract-level boundary input only: runtime attribution has NOT been implemented.
    const author = { kind: "user" as const, userId: ALICE, username: "alice-at-submission" };
    Object.assign(s.state.messages[0]!, { author });
    Object.assign(s.state.queue, { steering: [{ text: "same", imageCount: 1, author }], followUp: [{ text: "same", imageCount: 0 }] });
    const result = s.projections.state(s.alice.session.id, s.original);
    expect(result.response.conversation.messages[0]).toMatchObject({ author });
    expect(result.response.conversation.queue).toEqual({ steering: [{ text: "same", imageCount: 1, author }], followUp: [{ text: "same", imageCount: 0, author: { kind: "unknown" } }] });
    Object.assign(s.state.messages[0]!, { author: { ...author, role: "admin" } });
    expect(s.projections.state(s.alice.session.id, s.original).response.conversation.messages[0]).toMatchObject({ author: { kind: "unknown" } });
    for (const bad of [{ kind: "user", userId: ALICE }, { kind: "unknown", username: "guess" }, { ...author, role: "admin" }]) expect(Value.Check(MessageAuthorSchema, bad)).toBe(false);
    expect(Value.Check(MessageAuthorSchema, { kind: "job", jobId: "job-1", jobName: "Historical job" })).toBe(true);
  });

  it.each([false, true])("rechecks original access after %s serialization failures or success", async (failing) => {
    const s = await setup();
    const model = { ...s.state.model! };
    Object.assign(s.state.model!, { toJSON: () => {
      s.revokeRegrant();
      if (failing) throw new Error("private producer failure");
      return model;
    } });
    expect(() => s.projections.state(s.alice.session.id, s.original)).toThrow(expect.objectContaining({ code: "access_changed" }));
  });

  it("rejects async original checks rather than wrapping their Promise in a void check", async () => {
    const s = await setup();
    expect(() => s.projections.state(s.alice.session.id, { response: s.original.response, recheck: async () => {} })).toThrow();
    expect(() => s.projections.history(s.alice.session.id, { response: { type: "history", workspaceId: s.one.id, conversations: [] }, recheck: async () => { throw new Error("not authority"); } })).toThrow();
    await Promise.resolve();
  });

  it("correlates closed role responses in the existing browser parser without inventing admin fields", async () => {
    const s = await setup();
    const socket = new BrowserSocket();
    let id = 0;
    const client = new ChatSocketClient({ url: "ws://test/ws", requestId: () => `browser-${++id}`, webSocketFactory: () => socket as unknown as WebSocket });
    cleanups.push(() => client.disconnect());
    client.connect();
    socket.server({ type: "ready", serverVersion: "test" });
    const initial = socket.sent.at(-1)!;
    socket.server(s.projections.workspaces(s.alice.session.id, initial.requestId).response);
    await Promise.resolve();
    const jobs = socket.sent.at(-1)!;
    if (jobs.type === "job.list") socket.server({ type: "error", requestId: jobs.requestId, code: "forbidden", message: "Forbidden" });
    await Promise.resolve();
    const pending = client.send<"conversation.state">({ type: "conversation.state", conversationId: s.record.id });
    const request = socket.sent.at(-1)!;
    const projected = s.projections.state(s.alice.session.id, { ...s.original, response: { ...s.original.response, requestId: request.requestId } });
    socket.server(projected.response);
    await expect(pending).resolves.toEqual(projected.response);
    for (const workspaceId of [s.one.id, "foreign"]) {
      const list = client.send<"history.list">({ type: "history.list", workspaceId: s.one.id });
      const command = socket.sent.at(-1)!;
      socket.server({ type: "user.history", requestId: command.requestId, workspaceId, conversations: [] });
      if (workspaceId === s.one.id) await expect(list).resolves.toMatchObject({ type: "user.history" });
      else await expect(list).rejects.toBeInstanceOf(ChatTransportError);
    }
    // User UI storage/rendering is Tasks 16–17; no unsafe legacy defaults are fabricated.
    expect(client.getState().conversations[s.record.id]).toBeUndefined();
  });

  it.each(["state", "empty history", "populated history"] as const)("withholds original %s under outbound backpressure after revoke/regrant", async (kind) => {
    const s = await setup();
    vi.useFakeTimers();
    const sent: string[] = [];
    const socket = { readyState: 1, bufferedAmount: 100, close: vi.fn(), send: (data: string, callback: (error?: Error) => void) => { sent.push(data); callback(); } };
    const delivery = new AuthorizedOutbound({ socket, sessionId: s.alice.session.id, authorization: s.authorization, sessions: s.sessions, memberships: s.memberships, flow: { highWaterBytes: 100, pollIntervalMs: 10 } });
    cleanups.push(() => delivery.dispose());
    expect(delivery.send(s.original.response, { kind: "workspace", workspaceId: s.one.id, recheck: s.original.recheck })).toBe(false);
    expect(delivery.send({ type: "history", workspaceId: s.one.id, conversations: [] }, { kind: "workspace", workspaceId: s.one.id })).toBe(false);
    const historyResult = await s.historyExecutor.execute(await s.commands.admit(s.alice.session.id, { type: "history.list", requestId: "buffered-history", workspaceId: s.one.id }));
    if (historyResult.response.type !== "history") throw new Error("expected history");
    const historySource = kind === "empty history" ? s.emptyHistory : { response: historyResult.response, recheck: historyResult.recheck };
    const projected = kind === "state" ? s.projections.state(s.alice.session.id, s.original) : s.projections.history(s.alice.session.id, historySource);
    expect(delivery.send(projected.response, { kind: "workspace", workspaceId: s.one.id, recheck: projected.recheck })).toBe(true);
    s.revokeRegrant();
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(20);
    expect(sent).toEqual([]);
    const freshAccess = await s.authorization.requireConversationAccess(s.alice.session.id, s.record.id);
    const fresh = s.projections.state(s.alice.session.id, { response: s.original.response, recheck: () => s.authorization.recheck(freshAccess) });
    expect(delivery.send(fresh.response, { kind: "workspace", workspaceId: s.one.id, recheck: fresh.recheck })).toBe(true);
    expect(sent).toHaveLength(1);
  });
});
