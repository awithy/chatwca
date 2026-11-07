import { mkdirSync } from "node:fs";
import path from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { loginStartupAdmin } from "../fixtures/auth-startup.js";
import { authenticatedTransport, barrier, waitUntil, type Cleanup } from "../fixtures/authenticated-transport.js";

const cleanups: Cleanup[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });

describe("authenticated WebSocket command server", () => {
  it("keeps a real Pi run alive without clients and recovers persisted history/state after reconnect", async () => {
    const f = await authenticatedTransport(cleanups); const workspace = f.createWorkspace(); const first = await f.connect();
    const conversation = await f.createConversation(first, workspace.id);
    const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("Finished in the background"); }]);
    const abort = vi.spyOn(f.registry, "abort");
    expect(await f.command(first, { type: "prompt.submit", conversationId: conversation.id, text: "Keep going", images: [] })).toMatchObject({ type: "ack", command: "prompt.submit" });
    await entered.promise;
    expect(f.registry.get(conversation.id)?.status).toBe("streaming");
    first.socket.close(); await waitUntil(() => f.server.webSocketServer.clients.size === 0);
    release.resolve();
    await waitUntil(() => f.registry.get(conversation.id)?.status === "idle");
    expect(abort).not.toHaveBeenCalled();
    const second = await f.connect();
    // Pi's native listing counts the attribution custom-message entry too;
    // the normalized state below must still contain exactly two dialogue messages.
    expect(await f.command(second, { type: "history.list", workspaceId: workspace.id })).toMatchObject({ type: "history", workspaceId: workspace.id,
      conversations: [expect.objectContaining({ id: conversation.id, status: "idle", messageCount: 3 })] });
    const recovered = await f.command(second, { type: "conversation.state", conversationId: conversation.id });
    expect(recovered).toMatchObject({ type: "state", conversation: { id: conversation.id, durable: true, status: "idle", messages: [
      { role: "user", author: { kind: "user", userId: "operator", username: "admin" }, blocks: [{ type: "text", text: "Keep going" }] },
      { role: "assistant", blocks: [{ type: "text", text: "Finished in the background" }], stopReason: "stop" },
    ] } });
    // Re-open from native JSONL too, not merely the in-memory registry projection.
    expect(await f.command(second, { type: "conversation.close", conversationId: conversation.id })).toMatchObject({ type: "ack" });
    expect(await f.command(second, { type: "conversation.open", workspaceId: workspace.id, conversationId: conversation.id })).toMatchObject({ type: "state",
      conversation: { id: conversation.id, messages: [expect.objectContaining({ role: "user", author: { kind: "user", userId: "operator", username: "admin" } }), expect.objectContaining({ role: "assistant" })] } });
  });

  it("correlates valid errors/results independently of shared metadata, events and scoped history refreshes", async () => {
    const f = await authenticatedTransport(cleanups); const a = f.createWorkspace("A"); const b = f.createWorkspace("B");
    const first = await f.connect(); const second = await f.connect();
    const conversation = await f.createConversation(first, a.id);
    f.faux.setResponses([fauxAssistantMessage("Initial durable reply")]);
    expect(await f.command(first, { type: "prompt.submit", conversationId: conversation.id, text: "Persist history", images: [] })).toMatchObject({ type: "ack" });
    await waitUntil(() => f.registry.get(conversation.id)?.status === "idle" && f.registry.get(conversation.id)?.durable === true);
    const list = vi.spyOn(f.history, "list");
    expect(await f.command(first, { type: "conversation.state", conversationId: "missing" })).toMatchObject({ type: "error", code: "conversation_not_found" });
    first.socket.send(JSON.stringify({ type: "history.list", requestId: "malformed", extra: true }));
    await waitUntil(() => first.messages.some((message) => message.type === "error" && message.code === "invalid_command"));
    expect(await f.command(first, { type: "history.list", workspaceId: a.id })).toMatchObject({ type: "history", workspaceId: a.id,
      conversations: [expect.objectContaining({ id: conversation.id })] });
    expect(await f.command(second, { type: "history.list", workspaceId: b.id })).toMatchObject({ type: "history", workspaceId: b.id, conversations: [] });
    list.mockClear(); first.messages.length = 0; second.messages.length = 0;
    expect(await f.command(first, { type: "conversation.rename", conversationId: conversation.id, title: "Shared rename" })).toMatchObject({ type: "state", conversation: { title: "Shared rename" } });
    for (const client of [first, second]) await waitUntil(() => client.messages.some((message) => message.type === "conversation.metadata" && message.conversationId === conversation.id && message.payload.title === "Shared rename"));
    await waitUntil(() => first.messages.some((message) => message.type === "history" && message.requestId === undefined && message.workspaceId === a.id));
    expect(list.mock.calls.every(([workspace]) => workspace.id === a.id)).toBe(true);
    expect(second.messages.some((message) => message.type === "history" && message.requestId === undefined)).toBe(false);
    f.faux.setResponses([fauxAssistantMessage("Shared event response")]);
    expect(await f.command(first, { type: "prompt.submit", conversationId: conversation.id, text: "Shared event prompt", images: [] })).toMatchObject({ type: "ack" });
    for (const client of [first, second]) await waitUntil(() => client.messages.some((message) => message.type === "message.completed" && JSON.stringify(message).includes("Shared event response")));
    expect(second.messages.some((message) => "requestId" in message && message.requestId !== undefined)).toBe(false);
  });

  it("replaces history subscriptions without scanning the deselected workspace on lifecycle events", async () => {
    const f = await authenticatedTransport(cleanups); const a = f.createWorkspace("A"); const b = f.createWorkspace("B");
    const list = vi.spyOn(f.history, "list"); const client = await f.connect();
    expect(list).not.toHaveBeenCalled();
    const ca = await f.createConversation(client, a.id); const cb = await f.createConversation(client, b.id);
    for (const workspace of [a, b]) expect(await f.command(client, { type: "history.list", workspaceId: workspace.id })).toMatchObject({ type: "history", workspaceId: workspace.id });
    expect(list.mock.calls.map(([workspace]) => workspace.id)).toEqual([a.id, b.id]);
    list.mockClear(); client.messages.length = 0;
    await f.command(client, { type: "conversation.rename", conversationId: ca.id, title: "Deselected A" });
    expect(client.messages).toContainEqual(expect.objectContaining({ type: "conversation.metadata", conversationId: ca.id }));
    expect(list).not.toHaveBeenCalled();
    await f.command(client, { type: "conversation.rename", conversationId: cb.id, title: "Selected B" });
    await waitUntil(() => client.messages.some((message) => message.type === "history" && message.requestId === undefined && message.workspaceId === b.id));
    expect(list.mock.calls.length).toBeGreaterThan(0);
    expect(list.mock.calls.every(([workspace]) => workspace.id === b.id)).toBe(true);
    expect(client.messages.some((message) => message.type === "history" && message.workspaceId === a.id)).toBe(false);
  });

  it("correlates authoritative workspace create/update lists and independent role-safe mutation broadcasts", async () => {
    const f = await authenticatedTransport(cleanups); const first = await f.connect(); const second = await f.connect();
    const list = vi.spyOn(f.history, "list"); const resolve = vi.spyOn(f.history, "resolve"); const remove = vi.spyOn(f.history, "delete");
    expect(await f.command(first, { type: "workspace.list" })).toMatchObject({ type: "workspaces", workspaces: [] });
    const directory = path.join(f.work, "created-over-wire"); mkdirSync(directory);
    const created = await f.command(first, { type: "workspace.create", name: "Created", path: directory, sessionStorage: "workspace", securityProfile: "unrestricted" });
    expect(created).toMatchObject({ type: "workspaces", workspaces: [expect.objectContaining({ name: "Created", path: directory })] });
    if (created.type !== "workspaces" || !created.workspaces[0]) throw new Error("No created workspace");
    const workspaceId = created.workspaces[0].id;
    await waitUntil(() => second.messages.some((message) => message.type === "workspaces" && message.requestId === undefined && message.workspaces.some((workspace) => workspace.id === workspaceId)));
    expect(await f.command(first, { type: "workspace.update", workspaceId, name: "Renamed" })).toMatchObject({ type: "workspaces", workspaces: [expect.objectContaining({ id: workspaceId, name: "Renamed" })] });
    await waitUntil(() => second.messages.some((message) => message.type === "workspaces" && message.requestId === undefined && message.workspaces.some((workspace) => workspace.name === "Renamed")));
    first.messages.length = 0; second.messages.length = 0;
    // Delete deliberately has a correlated settlement plus independent fresh list.
    expect(await f.command(first, { type: "workspace.delete", workspaceId })).toMatchObject({ type: "ack", command: "workspace.delete" });
    for (const client of [first, second]) {
      await waitUntil(() => client.messages.some((message) => message.type === "workspaces" && message.requestId === undefined && message.workspaces.length === 0));
      // Both sockets are admins: membership-independent authority must not be
      // invalidated by their own CRUD. Current detached lists still refresh.
      expect(client.messages).not.toContainEqual({ type: "access.changed" });
    }
    expect(f.workspaces.list()).toEqual([]);
    expect(list).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled();
  });

  it("rejects workspace path changes/deletion while a genuine live runtime owns it but permits rename", async () => {
    const f = await authenticatedTransport(cleanups); const workspace = f.createWorkspace(); const client = await f.connect();
    await f.createConversation(client, workspace.id);
    const update = vi.spyOn(f.workspaces, "update"); const remove = vi.spyOn(f.workspaces, "delete");
    expect(await f.command(client, { type: "workspace.update", workspaceId: workspace.id, name: "Renamed while live" })).toMatchObject({ type: "workspaces", workspaces: [expect.objectContaining({ name: "Renamed while live", path: workspace.path })] });
    const replacement = path.join(f.work, "replacement"); mkdirSync(replacement);
    expect(await f.command(client, { type: "workspace.update", workspaceId: workspace.id, path: replacement })).toMatchObject({ type: "error", code: "workspace_busy" });
    expect(await f.command(client, { type: "workspace.delete", workspaceId: workspace.id })).toMatchObject({ type: "error", code: "workspace_busy" });
    expect(update).toHaveBeenCalledOnce(); expect(remove).not.toHaveBeenCalled();
    expect(f.workspaces.requireAvailable(workspace.id).path).toBe(workspace.path);
  });

  it("rejects oversized fragmented payloads inside ws before protected prompt dispatch", async () => {
    const f = await authenticatedTransport(cleanups, { maxInboundMessageBytes: 128 });
    const workspace = f.createWorkspace(); const client = await f.connect();
    // Creation is a short legal command; the fragmented prompt exceeds the wire bound.
    const conversation = await f.createConversation(client, workspace.id);
    const prompt = vi.spyOn(f.registry, "prompt");
    const closed = new Promise<number>((resolve) => client.socket.once("close", resolve));
    const payload = JSON.stringify({ type: "prompt.submit", requestId: "oversized", conversationId: conversation.id, text: "x".repeat(256), images: [] });
    const midpoint = Math.floor(payload.length / 2);
    client.socket.send(payload.slice(0, midpoint), { fin: false }); client.socket.send(payload.slice(midpoint), { fin: true });
    expect(await closed).toBe(1009); expect(prompt).not.toHaveBeenCalled(); expect(f.faux.state.callCount).toBe(0);
  });

  it("applies decoded image-byte limits before handing any prompt to native Pi", async () => {
    const f = await authenticatedTransport(cleanups, { env: { CHATWCA_MAX_IMAGE_BYTES: "32", CHATWCA_MAX_TOTAL_IMAGE_BYTES: "64" } });
    const client = await f.connect(); const conversation = await f.createConversation(client, f.createWorkspace().id);
    const native = f.registry.get(conversation.id)?.runtime;
    if (!native) throw new Error("Missing real runtime");
    const prompt = vi.spyOn(native, "prompt");
    expect(await f.command(client, { type: "prompt.submit", conversationId: conversation.id, text: "Too large", images: [
      { mimeType: "image/png", encoding: "base64", data: Buffer.alloc(33).toString("base64") },
    ] })).toMatchObject({ type: "error", code: "image_too_large" });
    expect(prompt).not.toHaveBeenCalled(); expect(f.faux.state.callCount).toBe(0);
  });

  it("discards a correlated state buffered before real HTTP logout while a separate device session survives", async () => {
    const f = await authenticatedTransport(cleanups, { outboundFlow: { highWaterBytes: 1, slowClientTimeoutMs: 2000, pollIntervalMs: 5 } });
    const slow = await f.connect(); const peerHeaders = await loginStartupAdmin(f.server.httpServer); const peer = await f.connect(peerHeaders);
    const conversation = await f.createConversation(peer, f.createWorkspace().id);
    const serverSocket = [...f.server.webSocketServer.clients][0]; if (!serverSocket) throw new Error("Missing real socket");
    const pressure = vi.spyOn(serverSocket, "bufferedAmount", "get").mockReturnValue(1024);
    const send = vi.spyOn(serverSocket, "send"); const read = f.registry.getState.bind(f.registry); const completed = barrier();
    vi.spyOn(f.registry, "getState").mockImplementationOnce(async (...args) => { const state = await read(...args); completed.resolve(); return state; });
    slow.socket.send(JSON.stringify({ type: "conversation.state", requestId: "buffered-state", conversationId: conversation.id }));
    await completed.promise; await new Promise<void>((resolve) => setImmediate(resolve));
    expect(send.mock.calls.some(([data]) => String(data).includes("buffered-state"))).toBe(false);
    const closed = new Promise<number>((resolve) => slow.socket.once("close", resolve));
    expect((await f.logout()).status).toBe(204); expect(await closed).toBe(4401); pressure.mockRestore();
    expect(slow.messages.some((message) => "requestId" in message && message.requestId === "buffered-state")).toBe(false);
    expect(await f.command(peer, { type: "conversation.state", conversationId: conversation.id })).toMatchObject({ type: "state", conversation: { id: conversation.id } });
    expect(peer.socket.readyState).toBe(WebSocket.OPEN);
  });

  it("bounds a slow authenticated socket without disrupting an independently writable peer", async () => {
    const f = await authenticatedTransport(cleanups, { outboundFlow: { highWaterBytes: 1, slowClientTimeoutMs: 100, pollIntervalMs: 5 } });
    const slow = await f.connect(); const peer = await f.connect();
    const serverSocket = [...f.server.webSocketServer.clients][0];
    if (!serverSocket) throw new Error("Missing server socket");
    // Deterministic network pressure on the REAL ws instance, not fake authority.
    const pressure = vi.spyOn(serverSocket, "bufferedAmount", "get").mockReturnValue(1024);
    const closed = new Promise<number>((resolve) => slow.socket.once("close", resolve));
    slow.socket.send(JSON.stringify({ type: "workspace.list", requestId: "backpressured-list" }));
    expect(await f.command(peer, { type: "workspace.list" })).toMatchObject({ type: "workspaces" });
    expect(await closed).toBe(1013); pressure.mockRestore();
    expect(slow.messages.some((message) => "requestId" in message && message.requestId === "backpressured-list")).toBe(false);
    expect(peer.socket.readyState).toBe(WebSocket.OPEN);
  });
});
