import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { SessionManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { loadAccountsFile, type AccountDirectory } from "../../src/server/auth/accounts.js";
import { LoginVerifier } from "../../src/server/auth/login.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { createChatWcaServer } from "../../src/server/index.js";
import { AUTHOR_CUSTOM_TYPE, resolveMessageAuthors } from "../../src/server/message-attribution.js";
import { serializeActiveBranch } from "../../src/server/serialize.js";
import type { ServerMessage, UiImage } from "../../src/shared/protocol.js";
import { authenticatedProductionFixture, authHttpRequest } from "../fixtures/auth-production.js";
import { authenticatedSandboxMembers, barrier, command, MEMBER_IDS, SAFE_PNG, type MemberSocket } from "../fixtures/auth-sandbox-members.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

// Native SDK/JSONL, actual HTTP/WS/auth and real worker startup where membership
// is exercised. Never use auth-production's members=true synthetic worker path.
const cleanups: Array<() => unknown | Promise<unknown>> = [];
const releases: Array<() => void> = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  try { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }
  finally { vi.restoreAllMocks(); }
});
const operator = { kind: "user" as const, userId: "operator", username: "admin" };
const alice = { kind: "user" as const, userId: "member-alice", username: "alice" };
type NativeRecord = Awaited<ReturnType<ConversationRegistry["create"]>>;
type Production = Awaited<ReturnType<typeof authenticatedProductionFixture>>;
let sequence = 0;
function held() {
  const entered = barrier(); const release = barrier();
  releases.push(() => release.resolve());
  return { entered, release };
}
async function opened(client: MemberSocket) {
  await expect.poll(() => client.messages.some((message) => message.type === "ready")).toBe(true);
  return client;
}
async function production(now: () => number = Date.now, extensions: ExtensionFactory[] = []) {
  const f = await authenticatedProductionFixture(false, now, extensions);
  cleanups.push(() => f.cleanup());
  return f;
}
async function adminConversation(f: Production) {
  const auth = await f.login("admin");
  const requester = await opened(f.socket(auth.cookie));
  const sameTokenTab = await opened(f.socket(auth.cookie));
  const peer = await opened(f.socket((await f.login("admin")).cookie));
  const created = await command(requester, { type: "conversation.create", workspaceId: f.adminWorkspace.id });
  if (created.type !== "state") throw new Error(`Expected actual admin state: ${JSON.stringify(created)}`);
  const record = f.registry.get(created.conversation.id);
  if (!record) throw new Error("Actual guarded create did not register native runtime");
  return { auth, requester, sameTokenTab, peer, record };
}
function sendPending(client: MemberSocket, record: NativeRecord, text: string, images: UiImage[] = [], mode?: "steer" | "followUp") {
  const requestId = `native-acceptance-${++sequence}`;
  client.ws.send(JSON.stringify({ type: mode === "steer" ? "prompt.steer" : mode === "followUp" ? "prompt.followUp" : "prompt.submit", requestId, conversationId: record.id, text, images }));
  return requestId;
}
function noCompletion(client: MemberSocket, requestId: string, secret: string, since: number) {
  const subsequent = client.messages.slice(since);
  expect(subsequent.some((message) => "requestId" in message && message.requestId === requestId)).toBe(false);
  expect(JSON.stringify(subsequent)).not.toContain(secret);
  expect(subsequent.filter((message) => "conversationId" in message || message.type === "state" || message.type === "user.state")).toEqual([]);
}
function observeHandoff(record: NativeRecord) {
  const prompt = vi.spyOn(record.runtime, "prompt");
  return (index = 0) => {
    const submission = prompt.mock.calls[index]?.[1]?.submission;
    if (!submission) throw new Error("Actual synchronous runtime handoff omitted submission identity");
    expect(Object.isFrozen(submission.author)).toBe(true);
    return structuredClone(submission);
  };
}
function nativeAuthor(record: NativeRecord, text: string, expected: typeof operator | typeof alice, submissionId?: string) {
  const manager = SessionManager.open(record.sessionFile);
  const user = serializeActiveBranch(manager).find((message) => message.role === "user" && message.blocks.some((block) => block.type === "text" && block.text === text));
  expect(user).toMatchObject({ author: expected });
  const identity = resolveMessageAuthors(manager.getEntries()).get(user!.entryId);
  expect(identity).toMatchObject({ author: expected, targetEntryId: user!.entryId });
  expect(identity?.submissionId).toMatch(/^[0-9a-f-]{36}$/);
  if (submissionId !== undefined) expect(identity?.submissionId).toBe(submissionId);
  expect(manager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === AUTHOR_CUSTOM_TYPE && (entry.data as { targetEntryId?: string }).targetEntryId === user!.entryId)).toHaveLength(1);
  return { user: user!, identity: identity!, manager };
}
function observeNativeCreates() {
  const records: NativeRecord[] = [];
  const create = ConversationRegistry.prototype.create;
  vi.spyOn(ConversationRegistry.prototype, "create").mockImplementation(async function (this: ConversationRegistry, ...args) {
    const record = await create.apply(this, args); records.push(record); return record;
  });
  return records;
}
function seedAutomaticCompaction(record: NativeRecord, f: { faux: Production["faux"] }) {
  const manager = record.session.sessionManager;
  const model = f.faux.getModel();
  const old = fauxAssistantMessage("old synthetic context ".repeat(10_000));
  Object.assign(old, { api: model.api, model: model.id, provider: model.provider });
  manager.appendMessage({ role: "user", content: "old context", timestamp: Date.now() - 1_000 });
  manager.appendMessage(old);
  manager.appendMessage({ role: "user", content: "recent context", timestamp: Date.now() });
  const latest = fauxAssistantMessage("recent response", { stopReason: "aborted" });
  Object.assign(latest, { api: model.api, model: model.id, provider: model.provider });
  latest.usage.input = model.contextWindow; latest.usage.totalTokens = model.contextWindow;
  manager.appendMessage(latest);
  record.session.refreshContext(); record.session.settingsManager.setCompactionEnabled(true);
}

describe("remaining pinned-native attribution acceptance seams", () => {
  it.each(["logout", "absolute expiry", "socket loss"] as const)("admitted before_agent_start preparation survives %s with exact authors, independent peer delivery and no stale completion", async (change) => {
    const gate = held(); let now = 1_000; let extensionCompleted = false;
    const text = `native extension ${change}`; const answer = `after extension ${change}`;
    const f = await production(() => now, [(pi) => { pi.on("before_agent_start", async (event) => {
      if (!("prompt" in event) || event.prompt !== text) return;
      gate.entered.resolve(); await gate.release.promise;
      pi.appendEntry("test.native-acceptance.extension", { completed: true });
      extensionCompleted = true;
    }); }]);
    const s = await adminConversation(f);
    f.faux.setResponses([() => { expect(extensionCompleted).toBe(true); return fauxAssistantMessage(answer); }]);
    const handoff = observeHandoff(s.record);
    const requestId = sendPending(s.requester, s.record, text);
    await gate.entered.promise;
    const identity = handoff();
    expect(f.faux.state.callCount).toBe(0);
    expect(s.record.session.sessionManager.getEntries().some((entry) => entry.type === "message" && entry.message.role === "user")).toBe(false);
    let peer = s.peer;
    if (change === "absolute expiry") {
      // A later-issued device remains valid when the original 72h session expires.
      now += SESSION_LIFETIME_MS - 1;
      peer = await opened(f.socket((await f.login("admin")).cookie));
      now += 1;
      expect((await authHttpRequest(`${f.base}/api/auth/me`, { headers: { ...f.headers, Cookie: s.auth.cookie } })).status).toBe(401);
    } else if (change === "logout") {
      expect((await authHttpRequest(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: s.auth.cookie, "X-CSRF-Token": s.auth.csrfToken } })).status).toBe(204);
    } else s.requester.ws.terminate();
    await expect.poll(() => s.requester.ws.readyState).toBe(3);
    if (change !== "socket loss") await expect.poll(() => s.sameTokenTab.ws.readyState).toBe(3);
    else expect(s.sameTokenTab.ws.readyState).toBe(1);
    const since = s.requester.messages.length; const tabSince = s.sameTokenTab.messages.length;
    gate.release.resolve();
    await s.record.session.waitForIdle();
    await expect.poll(() => JSON.stringify(peer.messages)).toContain(answer);
    noCompletion(s.requester, requestId, answer, since);
    if (change !== "socket loss") noCompletion(s.sameTokenTab, requestId, answer, tabSince);
    else await expect.poll(() => JSON.stringify(s.sameTokenTab.messages)).toContain(answer);
    expect(f.faux.state.callCount).toBe(1);
    expect(s.record.session.sessionManager.getEntries()).toContainEqual(expect.objectContaining({ type: "custom", customType: "test.native-acceptance.extension", data: { completed: true } }));
    nativeAuthor(s.record, text, operator, identity.submissionId);
    expect(await command(peer, { type: "conversation.state", conversationId: s.record.id })).toMatchObject({ type: "state", conversation: { messages: [{ author: operator }, { role: "assistant" }] } });
  }, 30_000);

  it("actual image-only preparation after logout normalizes a real PNG and persists the frozen author before independent peer publication", async () => {
    const gate = held(); let imageSeen = false; let providerImages = 0;
    const f = await production(Date.now, [(pi) => { pi.on("before_agent_start", async (event) => {
      if (!("prompt" in event) || event.prompt !== "") return;
      imageSeen = event.images?.length === 1;
      gate.entered.resolve(); await gate.release.promise;
    }); }]);
    const s = await adminConversation(f);
    // Declare the synthetic provider's vision capability through the public native
    // model selection API, not an SDK image-processing stub or policy patch.
    await s.record.session.setModel({ ...f.faux.getModel(), input: ["text", "image"] });
    f.faux.setResponses([(context) => {
      providerImages = context.messages.filter((message) => message.role === "user").flatMap((message) => typeof message.content === "string" ? [] : message.content).filter((block) => block.type === "image").length;
      return fauxAssistantMessage("actual normalized image reply");
    }]);
    const handoff = observeHandoff(s.record);
    const requestId = sendPending(s.requester, s.record, "", [{ mimeType: "image/png", encoding: "base64", data: SAFE_PNG.toString("base64") }]);
    await gate.entered.promise; expect(imageSeen).toBe(true); expect(f.faux.state.callCount).toBe(0);
    expect((await authHttpRequest(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: s.auth.cookie, "X-CSRF-Token": s.auth.csrfToken } })).status).toBe(204);
    await expect.poll(() => s.requester.ws.readyState).toBe(3);
    const since = s.requester.messages.length;
    gate.release.resolve(); await s.record.session.waitForIdle();
    await expect.poll(() => JSON.stringify(s.peer.messages)).toContain("actual normalized image reply");
    expect(providerImages).toBe(1);
    const saved = nativeAuthor(s.record, "", operator, handoff().submissionId);
    expect(saved.user.blocks).toContainEqual(expect.objectContaining({ type: "image", image: expect.objectContaining({ mimeType: "image/png" }) }));
    noCompletion(s.requester, requestId, "actual normalized image reply", since);
  }, 30_000);

  it.each(["steer", "followUp"] as const)("image-only %s first enters the native queue after actual input preparation and logout, then consumes with the original exact identity", async (mode) => {
    const inputGate = held(); const providerGate = held();
    const f = await production(Date.now, [(pi) => { pi.on("input", async (event) => {
      if (event.text === "" && event.images?.length === 1) { inputGate.entered.resolve(); await inputGate.release.promise; }
      return { action: "continue" };
    }); }]);
    const s = await adminConversation(f);
    await s.record.session.setModel({ ...f.faux.getModel(), input: ["text", "image"] });
    const handoff = observeHandoff(s.record);
    f.faux.setResponses([
      async () => { providerGate.entered.resolve(); await providerGate.release.promise; return fauxAssistantMessage("root queue reply"); },
      fauxAssistantMessage(`queued ${mode} image reply`),
    ]);
    expect(await command(s.peer, { type: "prompt.submit", conversationId: s.record.id, text: "native root queue prompt", images: [] })).toMatchObject({ type: "ack" });
    await providerGate.entered.promise;
    const requestId = sendPending(s.requester, s.record, "", [{ mimeType: "image/png", encoding: "base64", data: SAFE_PNG.toString("base64") }], mode);
    await inputGate.entered.promise;
    const identity = handoff(1);
    const key = mode === "steer" ? "steering" : "followUp";
    expect((await f.registry.getState(s.record.id)).queue[key]).toEqual([]);
    expect((await authHttpRequest(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: s.auth.cookie, "X-CSRF-Token": s.auth.csrfToken } })).status).toBe(204);
    await expect.poll(() => s.requester.ws.readyState).toBe(3);
    await expect.poll(() => s.sameTokenTab.ws.readyState).toBe(3);
    const since = s.requester.messages.length; const tabSince = s.sameTokenTab.messages.length;
    inputGate.release.resolve();
    await expect.poll(async () => (await f.registry.getState(s.record.id)).queue[key]).toEqual([{ text: "", imageCount: 1, author: operator }]);
    expect(f.faux.state.callCount).toBe(1); // Still queued; root IO remains blocked.
    await expect.poll(() => s.peer.messages.some((message) => message.type === "conversation.queue" && message.payload[key].some((queued) => queued.imageCount === 1))).toBe(true);
    providerGate.release.resolve(); await s.record.session.waitForIdle();
    await expect.poll(() => JSON.stringify(s.peer.messages)).toContain(`queued ${mode} image reply`);
    const consumed = nativeAuthor(s.record, "", operator, identity.submissionId);
    const root = nativeAuthor(s.record, "native root queue prompt", operator, handoff().submissionId);
    expect(consumed.user.entryId).not.toBe(root.user.entryId);
    expect(consumed.identity.submissionId).not.toBe(root.identity.submissionId);
    expect(consumed.user.blocks).toContainEqual(expect.objectContaining({ type: "image" }));
    expect((await f.registry.getState(s.record.id)).queue[key]).toEqual([]);
    expect(f.faux.state.callCount).toBe(2);
    noCompletion(s.requester, requestId, `queued ${mode} image reply`, since);
    noCompletion(s.sameTokenTab, requestId, `queued ${mode} image reply`, tabSince);
  }, 30_000);

  it.each(["isolated", "managed-egress"] as const)("actual %s worker: membership removal during native pre-prompt compaction does not cancel admitted work or recheck its author", async (networkPolicy) => {
    const records = observeNativeCreates(); const gate = held();
    const f = await authenticatedSandboxMembers(networkPolicy); cleanups.push(() => f.cleanup());
    const auth = await f.login("alice"); const requester = await f.socket(auth.cookie);
    const otherDevice = await f.socket((await f.login("alice")).cookie);
    const peer = await f.socket((await f.login("peer")).cookie);
    const created = await command(requester, { type: "conversation.create", workspaceId: f.aliceWorkspace.id });
    if (created.type !== "user.state") throw new Error(`Expected member state: ${JSON.stringify(created)}`);
    const record = records.find((candidate) => candidate.id === created.conversation.id);
    if (!record) throw new Error("Missing observed actual native runtime");
    seedAutomaticCompaction(record, f);
    const calls: string[] = [];
    f.faux.setResponses([
      async () => { calls.push("compaction"); gate.entered.resolve(); await gate.release.promise; return fauxAssistantMessage("native compaction summary"); },
      () => { calls.push("prompt"); return fauxAssistantMessage(`survived ${networkPolicy} compaction revocation`); },
    ]);
    const text = `admitted before ${networkPolicy} compaction`;
    const handoff = observeHandoff(record);
    const requestId = sendPending(requester, record, text);
    await gate.entered.promise; expect(calls).toEqual(["compaction"]);
    expect(serializeActiveBranch(SessionManager.open(record.sessionFile)).some((message) => message.blocks.some((block) => block.type === "text" && block.text === text))).toBe(false);
    expect(await command(f.admin, { type: "workspace.members.replace", workspaceId: f.aliceWorkspace.id, userIds: ["member-peer"] })).toMatchObject({ type: "workspace.members" });
    await expect.poll(() => requester.messages.some((message) => message.type === "access.changed")).toBe(true);
    await expect.poll(() => otherDevice.messages.some((message) => message.type === "access.changed")).toBe(true);
    const since = requester.messages.length; const otherSince = otherDevice.messages.length;
    gate.release.resolve(); await record.session.waitForIdle();
    await expect.poll(() => JSON.stringify(peer.messages)).toContain(`survived ${networkPolicy} compaction revocation`);
    await expect.poll(() => requester.ws.readyState).toBe(3);
    // Membership resync evicts data on idle devices; it does not log them out.
    expect(otherDevice.ws.readyState).toBe(1);
    expect(calls).toEqual(["compaction", "prompt"]);
    const compactions = SessionManager.open(record.sessionFile).getEntries().filter((entry) => entry.type === "compaction");
    expect(compactions).toHaveLength(1);
    expect(compactions[0]?.summary).toContain("native compaction summary");
    nativeAuthor(record, text, alice, handoff().submissionId);
    noCompletion(requester, requestId, text, since); noCompletion(otherDevice, requestId, text, otherSince);
    // A fresh device cannot submit new work using the removed membership.
    const fresh = await f.socket((await f.login("alice")).cookie);
    const count = f.faux.state.callCount;
    expect(await command(fresh, { type: "prompt.submit", conversationId: record.id, text: "unhanded denied after compaction", images: [] })).toMatchObject({ type: "error", code: "conversation_not_found" });
    expect(f.faux.state.callCount).toBe(count);
  }, 60_000);

  it("real worker original receipts reject revoke/regrant before synchronous Pi handoff without native preparation, metadata or provider IO", async () => {
    const records = observeNativeCreates(); const gate = held();
    const f = await authenticatedSandboxMembers("isolated"); cleanups.push(() => f.cleanup());
    const requester = await f.socket((await f.login("alice")).cookie);
    const created = await command(requester, { type: "conversation.create", workspaceId: f.aliceWorkspace.id });
    if (created.type !== "user.state") throw new Error("Expected member state");
    const record = records.find((candidate) => candidate.id === created.conversation.id)!;
    const nativePrompt = ConversationRegistry.prototype.prompt; const settled = barrier();
    const handoff = vi.spyOn(record.runtime, "prompt");
    vi.spyOn(ConversationRegistry.prototype, "prompt").mockImplementationOnce(async function (this: ConversationRegistry, ...args) {
      gate.entered.resolve(); await gate.release.promise;
      try { return await nativePrompt.apply(this, args); } finally { settled.resolve(); }
    });
    const before = existsSync(record.sessionFile) ? readFileSync(record.sessionFile, "utf8") : null;
    sendPending(requester, record, "never admitted original receipt"); await gate.entered.promise;
    await command(f.admin, { type: "workspace.members.replace", workspaceId: f.aliceWorkspace.id, userIds: ["member-peer"] });
    await command(f.admin, { type: "workspace.members.replace", workspaceId: f.aliceWorkspace.id, userIds: MEMBER_IDS });
    gate.release.resolve(); await settled.promise;
    // A fresh device has a new grant, but the original receipt still lost.
    const fresh = await f.socket((await f.login("alice")).cookie);
    expect(await command(fresh, { type: "conversation.state", conversationId: record.id })).toMatchObject({ type: "user.state" });
    expect(handoff).not.toHaveBeenCalled();
    expect(f.faux.state.callCount).toBe(0);
    expect(existsSync(record.sessionFile) ? readFileSync(record.sessionFile, "utf8") : null).toBe(before);
  }, 60_000);

  it.each(["handled", "provider-throws", "provider-error"] as const)("native %s after logout retains failure semantics, avoids false associations and permits a later current submission", async (failure) => {
    const gate = held();
    const f = await production(Date.now, [(pi) => { pi.on("input", async (event) => {
      if (event.text !== "same failure text") return { action: "continue" };
      gate.entered.resolve(); await gate.release.promise;
      return failure === "handled" ? { action: "handled" } : { action: "continue" };
    }); }]);
    const s = await adminConversation(f);
    const settled = barrier(); const nativePrompt = f.registry.prompt.bind(f.registry);
    vi.spyOn(f.registry, "prompt").mockImplementationOnce(async (...args) => {
      try { return await nativePrompt(...args); } finally { settled.resolve(); }
    });
    f.faux.setResponses([failure === "provider-throws"
      ? () => { throw new Error("native synthetic provider failure"); }
      : fauxAssistantMessage("", { stopReason: "error", errorMessage: "native synthetic provider failure" })]);
    const requestId = sendPending(s.requester, s.record, "same failure text");
    await gate.entered.promise;
    expect((await authHttpRequest(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: s.auth.cookie, "X-CSRF-Token": s.auth.csrfToken } })).status).toBe(204);
    await expect.poll(() => s.requester.ws.readyState).toBe(3);
    const since = s.requester.messages.length;
    gate.release.resolve(); await settled.promise; await s.record.session.waitForIdle();
    const users = serializeActiveBranch(SessionManager.open(s.record.sessionFile)).filter((message) => message.role === "user");
    if (failure !== "handled") {
      expect(users).toHaveLength(1); expect(users[0]?.author).toEqual(operator);
      expect(f.faux.state.callCount).toBe(1);
      expect(s.record.session.agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "error" });
      nativeAuthor(s.record, "same failure text", operator);
      await expect.poll(() => JSON.stringify(s.peer.messages)).toContain("same failure text");
    } else { expect(users).toEqual([]); expect(f.faux.state.callCount).toBe(0); }
    noCompletion(s.requester, requestId, "native synthetic provider failure", since);
    expect(s.record.session.sessionManager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === AUTHOR_CUSTOM_TYPE)).toHaveLength(failure === "handled" ? 0 : 1);
    f.faux.setResponses([fauxAssistantMessage("fresh valid reply")]);
    expect(await command(s.peer, { type: "prompt.submit", conversationId: s.record.id, text: "later valid text", images: [] })).toMatchObject({ type: "ack" });
    await s.record.session.waitForIdle();
    const valid = nativeAuthor(s.record, "later valid text", operator);
    if (failure !== "handled") {
      const failed = nativeAuthor(s.record, "same failure text", operator);
      expect(valid.identity.submissionId).not.toBe(failed.identity.submissionId);
      expect(valid.user.entryId).not.toBe(failed.user.entryId);
    }
  }, 30_000);

  it("reconstructed renamed then removed account directories cannot rewrite historical native author snapshots or require a live author lookup", async () => {
    const f = await production(); const s = await adminConversation(f);
    f.faux.setResponses([fauxAssistantMessage("history answer")]);
    expect(await command(s.requester, { type: "prompt.submit", conversationId: s.record.id, text: "historical account snapshot", images: [] })).toMatchObject({ type: "ack" });
    await s.record.session.waitForIdle();
    const original = nativeAuthor(s.record, "historical account snapshot", operator);
    await f.registry.close(s.record.id);
    const usersFile = path.join(f.root, "historical-reconstructed-accounts.json");
    const document = accountDocument();
    document.users[0] = { ...document.users[0]!, username: "renamed-admin", passwordHash: TEST_PASSWORD_HASH };
    document.users.push({ id: "new-operator", username: "new-admin", role: "admin", passwordHash: TEST_PASSWORD_HASH });
    const readThroughReconstructedAuthority = async (accounts: AccountDirectory) => {
      // New sessions/login/authorization/projections/HTTP/WS over the real native
      // repository. This rebuilds the directory boundary, not an entire process.
      const lookup = accounts.findById.bind(accounts);
      const lookups = vi.spyOn(accounts, "findById").mockImplementation((id) => {
        if (id === "operator") throw new Error("Historical author must not be resolved through the current directory");
        return lookup(id);
      });
      const sessions = new SessionService(accounts); cleanups.push(() => sessions.dispose());
      const server = createChatWcaServer(f.config, "reconstructed-history-authority", {
        registry: f.registry, history: f.history, workspaces: f.workspaces, images: f.registry,
        security: { config: { usersFile, publicOrigin: f.headers.Origin, cookieSecure: false }, accounts, sessions,
          memberships: f.memberships, login: await LoginVerifier.create(accounts) },
      });
      cleanups.push(() => server.shutdown());
      await new Promise<void>((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
      const address = server.httpServer.address();
      if (!address || typeof address === "string") throw new Error("Reconstructed authority did not listen");
      const login = await authHttpRequest(`http://127.0.0.1:${address.port}/api/auth/login`, {
        method: "POST", headers: { ...f.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "new-admin", password: "test-password" }),
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";")[0];
      if (!cookie) throw new Error("Missing reconstructed authority session cookie");
      const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, { headers: { ...f.headers, Cookie: cookie } });
      cleanups.push(() => ws.terminate());
      const messages: ServerMessage[] = [];
      ws.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
      const client = await opened({ ws, messages });
      const response = await command(client, { type: "conversation.open", workspaceId: f.adminWorkspace.id, conversationId: s.record.id });
      expect(response).toMatchObject({ type: "state", conversation: { messages: [{ author: operator }, { role: "assistant" }] } });
      expect(lookups.mock.calls.some(([id]) => id === "operator")).toBe(false);
      expect(await command(client, { type: "conversation.close", conversationId: s.record.id })).toMatchObject({ type: "ack" });
    };
    writeFileSync(usersFile, JSON.stringify(document), { mode: 0o600 });
    const renamed = (await loadAccountsFile(usersFile)).directory;
    expect(renamed.findById("operator")?.username).toBe("renamed-admin");
    await readThroughReconstructedAuthority(renamed);
    expect(nativeAuthor(s.record, "historical account snapshot", operator).user).toEqual(original.user);
    document.users = document.users.filter((user) => user.id !== "operator");
    writeFileSync(usersFile, JSON.stringify(document), { mode: 0o600 });
    const removed = (await loadAccountsFile(usersFile)).directory;
    expect(removed.findById("operator")).toBeUndefined();
    await readThroughReconstructedAuthority(removed);
    const reopened = nativeAuthor(s.record, "historical account snapshot", operator);
    expect(reopened.user).toEqual(original.user); expect(reopened.identity).toEqual(original.identity);
  }, 30_000);
});
