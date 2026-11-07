import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { SESSION_LIFETIME_MS } from "../../src/server/auth/sessions.js";
import { loadConfig } from "../../src/server/config.js";
import { createChatWcaServer } from "../../src/server/index.js";
import { authenticatedProductionFixture, authHttpRequest as fetch } from "../fixtures/auth-production.js";
import { TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const action of cleanup.splice(0).reverse()) await action(); vi.restoreAllMocks(); });
async function fixture(members = false, now: () => number = Date.now, extensions: ExtensionFactory[] = []) {
  const f = await authenticatedProductionFixture(members, now, extensions);
  cleanup.push(() => f.cleanup());
  return f;
}

function barrier() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }

type CommandInput<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
let sequence = 0;
async function sendCommand(client: { ws: WebSocket; messages: ServerMessage[] }, input: CommandInput): Promise<ServerMessage> {
  const requestId = `r-${++sequence}`;
  client.ws.send(JSON.stringify({ ...input, requestId }));
  await expect.poll(() => client.messages.some((message) => "requestId" in message && message.requestId === requestId)).toBe(true);
  return client.messages.find((message) => "requestId" in message && message.requestId === requestId)!;
}
async function opened(clients: Array<{ ws: WebSocket }>): Promise<void> {
  await Promise.all(clients.map(({ ws }) => ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); })));
}

describe("production authenticated transport tracer bullet", () => {
  it("serves real registry workspace/tool-result image bytes only after authenticated owner admission and denies canonical credential aliases", async () => {
    const f = await fixture(true);
    const alice = await f.login("alice"); const bob = await f.login("bob"); const admin = await f.login("admin");
    const user = f.socket(alice.cookie); const operator = f.socket(admin.cookie); await opened([user, operator]);
    const created = await sendCommand(user, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    if (created.type !== "user.state") throw new Error("expected member state");
    const conversationId = created.conversation.id;
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
    const entryId = f.registry.get(conversationId)!.session.sessionManager.appendMessage({ role: "toolResult", toolCallId: "fixture-image", toolName: "fixture", content: [{ type: "image", mimeType: "image/png", data: png }], isError: false, timestamp: Date.now() });
    const imageUrl = `${f.base}/api/conversations/${conversationId}/messages/${entryId}/images/0`;
    const image = await fetch(imageUrl, { headers: { ...f.headers, Cookie: alice.cookie } });
    expect(image.status).toBe(200); expect(await image.bytes()).toEqual(Buffer.from(png, "base64"));
    expect(image.headers.get("content-type")).toBe("image/png"); expect(image.headers.get("cache-control")).toBe("private, no-store");
    const lookup = vi.spyOn(f.registry, "getImage");
    expect((await fetch(imageUrl, { headers: { ...f.headers, Cookie: bob.cookie } })).status).toBe(404);
    expect(lookup).not.toHaveBeenCalled();
    const unrestricted = await sendCommand(operator, { type: "conversation.create", workspaceId: f.adminWorkspace.id });
    if (unrestricted.type !== "state") throw new Error("expected admin state");
    const safePath = path.join(f.adminWorkspace.path, "safe.png"); writeFileSync(safePath, Buffer.from(png, "base64"));
    symlinkSync(path.join(f.root, "accounts.json"), path.join(f.adminWorkspace.path, "credential.png"));
    const workspaceImage = `${f.base}/api/conversations/${unrestricted.conversation.id}/workspace-images`;
    const safe = await fetch(`${workspaceImage}?path=safe.png`, { headers: { ...f.headers, Cookie: admin.cookie } });
    expect(safe.status).toBe(200); expect(await safe.bytes()).toEqual(Buffer.from(png, "base64"));
    expect((await fetch(`${workspaceImage}?path=credential.png`, { headers: { ...f.headers, Cookie: admin.cookie } })).status).toBe(404);
    expect((await fetch(`${workspaceImage}?path=${encodeURIComponent(path.join(f.root, "accounts.json"))}`, { headers: { ...f.headers, Cookie: admin.cookie } })).status).toBe(404);
    const workspaceLookup = vi.spyOn(f.registry, "getWorkspaceImage");
    expect((await fetch(`${workspaceImage}?path=safe.png`, { headers: { ...f.headers, Cookie: bob.cookie } })).status).toBe(404);
    expect(workspaceLookup).not.toHaveBeenCalled();
  });

  it("mounts steer/follow-up native queues with exact authors and consumes admitted work after originating logout", async () => {
    const f = await fixture(true); f.memberships.replace(f.memberWorkspace.id, ["member-alice", "empty"]);
    const credentials = await f.login("alice"); const user = f.socket(credentials.cookie); const peer = f.socket((await f.login("empty")).cookie); await opened([user, peer]);
    const created = await sendCommand(user, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    if (created.type !== "user.state") throw new Error("expected safe state");
    const conversationId = created.conversation.id;
    const entered = barrier(); const release = barrier(); cleanup.push(() => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("Root answer"); }, fauxAssistantMessage("Native steer answer"), fauxAssistantMessage("Native followup answer")]);
    expect(await sendCommand(user, { type: "prompt.submit", conversationId, text: "Root", images: [] })).toMatchObject({ type: "ack" }); await entered.promise;
    expect(await sendCommand(user, { type: "prompt.steer", conversationId, text: "identical queued content", images: [] })).toMatchObject({ type: "ack" });
    expect(await sendCommand(peer, { type: "prompt.followUp", conversationId, text: "identical queued content", images: [] })).toMatchObject({ type: "ack" });
    const queue = await sendCommand(peer, { type: "conversation.state", conversationId });
    expect(queue).toMatchObject({ type: "user.state", conversation: { queue: { steering: [{ author: { kind: "user", userId: "member-alice", username: "alice" } }], followUp: [{ author: { kind: "user", userId: "empty", username: "empty" } }] } } });
    const closed = new Promise<number>((resolve) => user.ws.once("close", resolve));
    expect((await fetch(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: credentials.cookie, "X-CSRF-Token": credentials.csrfToken } })).status).toBe(204);
    expect(await closed).toBe(4401); release.resolve();
    await expect.poll(() => JSON.stringify(peer.messages)).toContain("Native followup answer");
    const state = await sendCommand(peer, { type: "conversation.state", conversationId });
    if (state.type !== "user.state") throw new Error("expected current state");
    expect(state.conversation.messages.filter((message) => message.role === "user").map((message) => message.author)).toEqual([
      { kind: "user", userId: "member-alice", username: "alice" }, { kind: "user", userId: "member-alice", username: "alice" }, { kind: "user", userId: "empty", username: "empty" },
    ]);
    // Shared workspace authority, deliberately not per-author ownership.
    expect(await sendCommand(peer, { type: "conversation.close", conversationId })).toMatchObject({ type: "ack" });
    expect(await sendCommand(peer, { type: "conversation.delete", workspaceId: f.memberWorkspace.id, conversationId })).toMatchObject({ type: "ack" });
  });

  it("prunes a real socket's backpressured correlated bytes after revoke/regrant and permits a new safe request only", async () => {
    const f = await fixture(true); const credentials = await f.login("alice");
    const user = f.socket(credentials.cookie); await opened([user]);
    await expect.poll(() => user.messages.some((message) => message.type === "user.workspaces")).toBe(true);
    const serverSocket = [...f.server.webSocketServer.clients][0]!;
    let buffered = 100;
    vi.spyOn(serverSocket, "bufferedAmount", "get").mockImplementation(() => buffered);
    const list = vi.spyOn(f.workspaces, "list");
    user.ws.send(JSON.stringify({ type: "workspace.list", requestId: "stale-buffered" }));
    await expect.poll(() => list.mock.calls.length).toBeGreaterThan(1);
    const closed = new Promise<number>((resolve) => user.ws.once("close", resolve));
    f.memberships.replace(f.memberWorkspace.id, []); f.memberships.replace(f.memberWorkspace.id, ["member-alice"]);
    buffered = 0;
    expect(await closed).toBe(4409);
    expect(user.messages.some((message) => "requestId" in message && message.requestId === "stale-buffered")).toBe(false);
    const fresh = f.socket(credentials.cookie); await opened([fresh]);
    expect(await sendCommand(fresh, { type: "workspace.list" })).toMatchObject({ type: "user.workspaces", workspaces: [{ id: f.memberWorkspace.id }] });
  });

  it("rejects anonymous/spoofed upgrades, URL tokens, wrong Host/Origin and unknown API verbs without an unprotected handler", async () => {
    const f = await fixture(); const auth = await f.login("admin");
    const upgrade = (suffix: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${f.base.replace("http:", "ws:")}${suffix}`, { headers });
      ws.on("error", () => {});
      ws.once("open", () => { ws.terminate(); reject(new Error("Unexpected authorized upgrade")); });
      ws.once("unexpected-response", (_request, response) => { response.resume(); resolve(response.statusCode ?? 0); ws.terminate(); });
      cleanup.push(() => ws.terminate());
    });
    expect(await upgrade("/ws", { ...f.headers, "X-User-Id": "operator", "X-Role": "admin" })).toBe(401);
    expect(await upgrade("/ws", { Host: f.headers.Host, Cookie: auth.cookie })).toBe(403);
    expect(await upgrade("/ws", { ...f.headers, Host: "foreign.invalid", Cookie: auth.cookie })).toBe(403);
    expect(await upgrade("/ws", { ...f.headers, Origin: "http://foreign.invalid", Cookie: auth.cookie })).toBe(403);
    expect(await upgrade("/ws?token=pretend", { ...f.headers, Cookie: auth.cookie })).toBe(403);
    expect((await fetch(`${f.base}/api/unknown`, { headers: { ...f.headers, Cookie: auth.cookie } })).status).toBe(404);
    expect((await fetch(`${f.base}/api/unknown`, { method: "DELETE", headers: { ...f.headers, Cookie: auth.cookie } })).status).toBe(403);
    expect((await fetch(`${f.base}/api/unknown`, { method: "DELETE", headers: { ...f.headers, Cookie: auth.cookie, "X-CSRF-Token": auth.csrfToken } })).status).toBe(404);
  });

  it("denies a genuine socket command queued before revoke/regrant and never hands its prompt to Pi", async () => {
    const f = await fixture(true); const user = f.socket((await f.login("alice")).cookie); await opened([user]);
    const created = await sendCommand(user, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    if (created.type !== "user.state") throw new Error("expected create");
    const conversationId = created.conversation.id;
    const entered = barrier(); const release = barrier(); cleanup.push(() => release.resolve());
    const originalState = f.registry.getState.bind(f.registry);
    vi.spyOn(f.registry, "getState").mockImplementationOnce(async (...args) => { entered.resolve(); await release.promise; return originalState(...args); });
    user.ws.send(JSON.stringify({ type: "conversation.state", requestId: "blocking-state", conversationId })); await entered.promise;
    const admitted = barrier(); const originalOwner = f.registry.getActiveOwner.bind(f.registry);
    vi.spyOn(f.registry, "getActiveOwner").mockImplementation((id) => { admitted.resolve(); return originalOwner(id); });
    const native = vi.spyOn(f.registry.get(conversationId)!.runtime, "prompt");
    user.ws.send(JSON.stringify({ type: "prompt.submit", requestId: "queued-prompt", conversationId, text: "must never execute", images: [] })); await admitted.promise;
    const closed = new Promise<number>((resolve) => user.ws.once("close", resolve));
    f.memberships.replace(f.memberWorkspace.id, []); f.memberships.replace(f.memberWorkspace.id, ["member-alice"]);
    release.resolve(); expect(await closed).toBe(4409);
    expect(native).not.toHaveBeenCalled();
    expect(JSON.stringify(user.messages)).not.toContain("must never execute");
  });
  it("continues actual post-handoff SDK preparation after logout, delivers independently to a peer and suppresses stale requester completion", async () => {
    const entered = barrier(); const release = barrier();
    const f = await fixture(false, Date.now, [(pi) => { pi.on("input", async (event) => {
      if (event.text === "admitted-after-revoke") { entered.resolve(); await release.promise; }
      return { action: "continue" };
    }); }]);
    cleanup.push(() => release.resolve());
    const credentials = await f.login("admin");
    const user = f.socket(credentials.cookie); const peer = f.socket((await f.login("admin")).cookie); await opened([user, peer]);
    const created = await sendCommand(user, { type: "conversation.create", workspaceId: f.adminWorkspace.id });
    if (created.type !== "state") throw new Error("expected create");
    const conversationId = created.conversation.id;
    let providerCalls = 0;
    f.faux.setResponses([() => { providerCalls++; return fauxAssistantMessage("Late admitted provider answer"); }]);
    user.ws.send(JSON.stringify({ type: "prompt.submit", requestId: "stale-prompt", conversationId, text: "admitted-after-revoke", images: [] }));
    await entered.promise;
    const closed = new Promise<number>((resolve) => user.ws.once("close", resolve));
    expect((await fetch(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: credentials.cookie, "X-CSRF-Token": credentials.csrfToken } })).status).toBe(204);
    expect(await closed).toBe(4401);
    release.resolve();
    await expect.poll(() => JSON.stringify(peer.messages)).toContain("Late admitted provider answer");
    expect(providerCalls).toBe(1);
    expect(JSON.stringify(user.messages)).not.toContain("Late admitted provider answer");
    expect(user.messages.some((message) => "requestId" in message && message.requestId === "stale-prompt")).toBe(false);
    const state = await sendCommand(peer, { type: "conversation.state", conversationId });
    expect(state).toMatchObject({ type: "state", conversation: { messages: [{ author: { kind: "user", userId: "operator", username: "admin" } }, { role: "assistant" }] } });
  });

  it("closes an otherwise idle production socket on the real absolute-expiry timer", async () => {
    let now = 0; const f = await fixture(false, () => now);
    const user = f.socket((await f.login("alice")).cookie); await opened([user]);
    const closed = new Promise<number>((resolve) => user.ws.once("close", resolve));
    now = SESSION_LIFETIME_MS - 20; f.sessions.logout(null); // Reschedule expiry without revoking a real token.
    now = SESSION_LIFETIME_MS;
    expect(await closed).toBe(4401);
  });
  it("mounts guarded workspace CRUD/membership administration and regenerates current per-device user lists", async () => {
    const f = await fixture(true);
    const admin = f.socket((await f.login("admin")).cookie); const user = f.socket((await f.login("empty")).cookie);
    await opened([admin, user]);
    const directory = path.join(f.root, "work", "new"); mkdirSync(directory);
    for (const command of [
      { type: "workspace.create", name: "denied", path: directory, securityProfile: "workspace-sandboxed", sessionStorage: "workspace" },
      { type: "workspace.update", workspaceId: f.memberWorkspace.id, name: "denied" },
      { type: "workspace.delete", workspaceId: f.memberWorkspace.id },
      { type: "workspace.members.list", workspaceId: f.memberWorkspace.id },
      { type: "workspace.members.replace", workspaceId: f.memberWorkspace.id, userIds: [] },
    ] satisfies CommandInput[]) expect(await sendCommand(user, command)).toMatchObject({ type: "error", code: "forbidden" });
    const created = await sendCommand(admin, { type: "workspace.create", name: "Private new workspace", path: directory, securityProfile: "workspace-sandboxed", sessionStorage: "workspace" });
    expect(created.type).toBe("workspaces"); if (created.type !== "workspaces") throw new Error("expected workspace CRUD");
    const workspaceId = created.workspaces.find((workspace) => workspace.name === "Private new workspace")!.id;
    expect(JSON.stringify(user.messages)).not.toContain("Private new workspace");
    expect(await sendCommand(admin, { type: "workspace.members.list", workspaceId })).toMatchObject({ type: "workspace.members", userIds: [] });
    expect(await sendCommand(admin, { type: "workspace.members.replace", workspaceId, userIds: ["empty"] })).toMatchObject({ type: "workspace.members", userIds: ["empty"] });
    await expect.poll(() => JSON.stringify(user.messages)).toContain("Private new workspace");
    expect(JSON.stringify(user.messages)).not.toContain(directory);
    expect(await sendCommand(admin, { type: "workspace.update", workspaceId, name: "Renamed shared workspace" })).toMatchObject({ type: "workspaces" });
    await expect.poll(() => JSON.stringify(user.messages)).toContain("Renamed shared workspace");
    expect(await sendCommand(admin, { type: "workspace.delete", workspaceId })).toMatchObject({ type: "ack" });
    await expect.poll(() => user.messages.filter((message) => message.type === "user.workspaces").at(-1)).toMatchObject({ workspaces: [] });
  });

  it("mounts all admin job commands, keeps admin broadcasts private, and exposes job-authored output only through member conversations", async () => {
    const f = await fixture(true);
    const admin = f.socket((await f.login("admin")).cookie);
    const user = f.socket((await f.login("alice")).cookie);
    const foreign = f.socket((await f.login("bob")).cookie);
    await opened([admin, user, foreign]);
    const created = await sendCommand(admin, { type: "job.create", name: "Private job definition", workspaceId: f.memberWorkspace.id, prompt: "Job conversation input", schedule: { kind: "interval", intervalMinutes: 5 }, enabled: true });
    expect(created.type).toBe("jobs"); if (created.type !== "jobs") throw new Error("expected jobs");
    const jobId = created.jobs[0]!.id;
    expect(await sendCommand(admin, { type: "job.update", jobId, name: "Updated private job" })).toMatchObject({ type: "jobs" });
    expect(await sendCommand(admin, { type: "job.list" })).toMatchObject({ type: "jobs", jobs: [{ name: "Updated private job" }] });
    const denied: CommandInput[] = [
      { type: "job.list" }, { type: "job.create", name: "denied", workspaceId: f.memberWorkspace.id, prompt: "denied", schedule: { kind: "interval", intervalMinutes: 5 }, enabled: false },
      { type: "job.update", jobId, name: "denied" }, { type: "job.delete", jobId }, { type: "job.run", jobId },
      { type: "job.abort", jobId, runId: "foreign-run" }, { type: "job.runs", jobId }, { type: "job.run.state", jobId, runId: "foreign-run" },
    ];
    for (const command of denied) expect(await sendCommand(user, command)).toMatchObject({ type: "error", code: "forbidden" });
    f.faux.setResponses([fauxAssistantMessage("Shared job answer")]);
    const run = await sendCommand(admin, { type: "job.run", jobId });
    expect(run).toMatchObject({ type: "job.run.state" }); if (run.type !== "job.run.state") throw new Error("expected run");
    const runId = run.run.id;
    await expect.poll(() => f.jobRepository.getRun(jobId, runId).status).toBe("succeeded");
    expect(await sendCommand(admin, { type: "job.runs", jobId })).toMatchObject({ type: "job.runs" });
    expect(await sendCommand(admin, { type: "job.run.state", jobId, runId })).toMatchObject({ type: "job.run.state", run: { status: "succeeded" } });
    expect(await sendCommand(admin, { type: "job.abort", jobId, runId })).toMatchObject({ type: "error", code: "job_not_found" });
    const conversationId = f.jobRepository.getRun(jobId, runId).conversationId!;
    const state = await sendCommand(user, { type: "conversation.open", workspaceId: f.memberWorkspace.id, conversationId });
    expect(state).toMatchObject({ type: "user.state", conversation: { messages: [{ role: "user", author: { kind: "job", jobId, jobName: "Updated private job" } }, { role: "assistant" }] } });
    expect(await sendCommand(foreign, { type: "conversation.state", conversationId })).toMatchObject({ type: "error" });
    expect(JSON.stringify(user.messages)).not.toContain("Private job definition");
    expect(JSON.stringify(user.messages)).not.toContain('"type":"jobs"');
    expect(JSON.stringify(foreign.messages)).not.toContain("Shared job answer");
    expect(await sendCommand(admin, { type: "job.delete", jobId })).toMatchObject({ type: "ack" });
  });

  it("preserves real attributed user views across rename, close/reopen, fork and rewind with guarded lifecycle completion", async () => {
    const f = await fixture(true);
    const user = f.socket((await f.login("alice")).cookie); await opened([user]);
    const created = await sendCommand(user, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    if (created.type !== "user.state") throw new Error("expected safe create");
    const conversationId = created.conversation.id;
    for (const text of ["Persisted first author", "Fork edit target"]) {
      f.faux.setResponses([fauxAssistantMessage(`Answer ${text}`)]);
      expect(await sendCommand(user, { type: "prompt.submit", conversationId, text, images: [] })).toMatchObject({ type: "ack" });
      await expect.poll(() => user.messages.some((message) => message.type === "message.completed" && message.payload.message.role === "assistant" && JSON.stringify(message).includes(`Answer ${text}`))).toBe(true);
    }
    expect(await sendCommand(user, { type: "conversation.rename", conversationId, title: "Member renamed" })).toMatchObject({ type: "user.state", conversation: { title: "Member renamed" } });
    expect(await sendCommand(user, { type: "conversation.abort", conversationId })).toMatchObject({ type: "ack" });
    expect(await sendCommand(user, { type: "conversation.close", conversationId })).toMatchObject({ type: "ack" });
    const reopened = await sendCommand(user, { type: "conversation.open", workspaceId: f.memberWorkspace.id, conversationId });
    expect(reopened.type).toBe("user.state"); if (reopened.type !== "user.state") throw new Error("expected reopen");
    const authors = reopened.conversation.messages.filter((message) => message.role === "user");
    expect(authors).toHaveLength(2);
    expect(authors.map((message) => message.author)).toEqual([{ kind: "user", userId: "member-alice", username: "alice" }, { kind: "user", userId: "member-alice", username: "alice" }]);
    const entryId = authors[1]!.entryId;
    const fork = await sendCommand(user, { type: "conversation.fork", conversationId, entryId });
    expect(fork).toMatchObject({ type: "user.state", editorText: "Fork edit target", conversation: { messages: [{ role: "user", author: { kind: "user", userId: "member-alice", username: "alice" } }, { role: "assistant" }] } });
    const rewind = await sendCommand(user, { type: "conversation.rewind", conversationId, entryId });
    expect(rewind).toMatchObject({ type: "user.state", editorText: "Fork edit target", conversation: { messages: [{ role: "user", author: { kind: "user", userId: "member-alice", username: "alice" } }, { role: "assistant" }] } });
    if (fork.type !== "user.state") throw new Error("expected fork");
    expect(await sendCommand(user, { type: "conversation.close", conversationId: fork.conversation.id })).toMatchObject({ type: "ack" });
    expect(await sendCommand(user, { type: "conversation.delete", workspaceId: f.memberWorkspace.id, conversationId: fork.conversation.id })).toMatchObject({ type: "ack" });
    expect(await sendCommand(user, { type: "history.list", workspaceId: f.memberWorkspace.id })).toMatchObject({ type: "user.history" });
  });
  it("requires security dependencies instead of constructing an anonymous shell", () => {
    const config = loadConfig({ CHATWCA_SANDBOX_MODE: "disabled" });
    expect(() => createChatWcaServer(config)).toThrow();
  });
  it("isolates member prompt/state/history/events and resyncs both devices without revoking other sessions", async () => {
    const f = await fixture(true);
    const user = await f.login("alice"); const second = await f.login("alice"); const foreign = await f.login("bob");
    const a = f.socket(user.cookie); const device = f.socket(second.cookie); const b = f.socket(foreign.cookie);
    await Promise.all([a, device, b].map(({ ws }) => new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); })));
    let request = 0;
    type Input<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
    const command = async (client: typeof a, input: Input) => {
      const requestId = `c-${++request}`; client.ws.send(JSON.stringify({ ...input, requestId }));
      await expect.poll(() => client.messages.some((message) => "requestId" in message && message.requestId === requestId)).toBe(true);
      return client.messages.find((message) => "requestId" in message && message.requestId === requestId)!;
    };
    const created = await command(a, { type: "conversation.create", workspaceId: f.memberWorkspace.id });
    expect(created.type).toBe("user.state");
    if (created.type !== "user.state") throw new Error("expected user state");
    const id = created.conversation.id;
    expect(await command(b, { type: "conversation.state", conversationId: id })).toMatchObject({ type: "error" });
    f.faux.setResponses([fauxAssistantMessage("Shared answer canary")]);
    expect(await command(a, { type: "prompt.submit", conversationId: id, text: "Shared question canary", images: [] })).toMatchObject({ type: "ack" });
    await expect.poll(() => JSON.stringify(device.messages)).toContain("Shared answer canary");
    expect(JSON.stringify(b.messages)).not.toContain("Shared question canary");
    expect(JSON.stringify(b.messages)).not.toContain("Shared answer canary");
    const live = await command(a, { type: "conversation.state", conversationId: id });
    expect(live).toMatchObject({ type: "user.state", conversation: { messages: [{ role: "user", author: { kind: "user", userId: "member-alice", username: "alice" } }, { role: "assistant" }] } });
    expect(JSON.stringify(live)).not.toContain(f.root);
    expect(await command(a, { type: "history.list", workspaceId: f.memberWorkspace.id })).toMatchObject({ type: "user.history" });
    f.memberships.replace(f.memberWorkspace.id, []);
    await expect.poll(() => a.messages.some((message) => message.type === "access.changed")).toBe(true);
    await expect.poll(() => device.messages.some((message) => message.type === "access.changed")).toBe(true);
    await expect.poll(() => a.messages.filter((message) => message.type === "user.workspaces").at(-1)).toMatchObject({ workspaces: [] });
    expect(a.ws.readyState).toBe(WebSocket.OPEN); expect(device.ws.readyState).toBe(WebSocket.OPEN);
    expect(await command(a, { type: "conversation.state", conversationId: id })).toMatchObject({ type: "error" });
    f.memberships.replace(f.memberWorkspace.id, ["member-alice"]);
    expect(await command(device, { type: "conversation.state", conversationId: id })).toMatchObject({ type: "user.state" });
  });
  it("protects config and unknown APIs, logs in with real Argon2, projects role-safe lists and closes only logged-out sessions", async () => {
    const f = await fixture();
    expect((await fetch(`${f.base}/api/config`, { headers: f.headers })).status).toBe(401);
    expect((await fetch(`${f.base}/api/unknown`, { headers: f.headers })).status).toBe(401);
    const user = await f.login("alice"); const device = await f.login("alice"); const admin = await f.login("admin");
    const a = f.socket(user.cookie); const b = f.socket(device.cookie); const c = f.socket(admin.cookie);
    await Promise.all([a,b,c].map(({ ws }) => new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); })));
    a.ws.send(JSON.stringify({ type: "workspace.list", requestId: "u" }));
    c.ws.send(JSON.stringify({ type: "workspace.list", requestId: "a" }));
    await expect.poll(() => a.messages).toContainEqual({ type: "user.workspaces", requestId: "u", workspaces: [] });
    await expect.poll(() => JSON.stringify(c.messages)).toContain("Private administrative workspace");
    expect(JSON.stringify(a.messages)).not.toContain("Private administrative workspace");
    const config = await fetch(`${f.base}/api/config`, { headers: { ...f.headers, Cookie: user.cookie } });
    expect(await config.json()).toMatchObject({ role: "user" });
    const closed = new Promise<void>((resolve) => a.ws.once("close", () => resolve()));
    const logout = await fetch(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers, Cookie: user.cookie, "X-CSRF-Token": user.csrfToken } });
    expect(logout.status).toBe(204); await closed;
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    expect(JSON.stringify([...a.messages,...c.messages])).not.toContain(TEST_PASSWORD_HASH);
  });
});
