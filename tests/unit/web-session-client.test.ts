import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage, UserConversationState, UserWorkspaceSummary } from "../../src/shared/protocol.js";
import { ChatSocketClient } from "../../src/web/src/api/client.js";

class Socket {
  readyState = 1;
  commands: Array<{ type: string; requestId: string }> = [];
  listeners = new Map<string, Array<(event: { data?: string; code?: number }) => void>>();
  addEventListener(type: string, callback: (event: { data?: string; code?: number }) => void) { this.listeners.set(type, [...this.listeners.get(type) ?? [], callback]); }
  send(data: string) { this.commands.push(JSON.parse(data) as { type: string; requestId: string }); }
  close() { this.readyState = 3; this.emit("close", {}); }
  emit(type: string, event: { data?: string; code?: number }) { for (const listener of this.listeners.get(type) ?? []) listener(event); }
  server(message: ServerMessage) { this.emit("message", { data: JSON.stringify(message) }); }
}
const workspace: UserWorkspaceSummary = { id: "one", name: "One", available: true, usable: true, securityProfile: "workspace-sandboxed", networkPolicy: "isolated", capabilities: { httpTools: false, conversationHistory: true }, disclosures: [] };
const conversation: UserConversationState = { id: "chat", workspaceId: "one", title: "Private", model: null, status: "idle", createdAt: 1, lastActiveAt: 1, revision: 0, durable: true, contextUsage: null, messages: [], queue: { steering: [], followUp: [] }, mutationLocked: false, securityProfile: "workspace-sandboxed", networkPolicy: "isolated", capabilities: workspace.capabilities, disclosures: [] };
afterEach(() => vi.useRealTimers());

describe("session/access transport settlement", () => {
  it("recovers only user workspace reads, projects safe state and never requests jobs", async () => {
    const socket = new Socket(); const client = new ChatSocketClient({ role: "user", url: "ws://test/ws", webSocketFactory: () => socket as unknown as WebSocket });
    client.connect(); socket.server({ type: "ready", serverVersion: "test" });
    socket.server({ type: "user.workspaces", workspaces: [workspace], requestId: socket.commands[0]!.requestId });
    await Promise.resolve();
    expect(socket.commands.map((command) => command.type)).toEqual(["workspace.list", "history.recent"]);
    await expect(client.send({ type: "job.list" })).rejects.toThrow("Administrator");
    socket.server({ type: "user.state", conversation });
    await client.selectWorkspace(null); // no history request
    expect(client.getState().userConversations.chat?.title).toBe("Private");
    expect(client.getState().conversations).toEqual({});
    client.disconnect(); expect(client.getState().userConversations).toEqual({});
  });
  it("explicit search navigation resolves user history/state projections instead of depending on administrator fields", async () => {
    const socket = new Socket(); const client = new ChatSocketClient({ role: "user", url: "ws://test/ws", webSocketFactory: () => socket as unknown as WebSocket });
    client.connect(); socket.server({ type: "ready", serverVersion: "test" });
    socket.server({ type: "user.workspaces", workspaces: [workspace], requestId: socket.commands[0]!.requestId });
    await Promise.resolve();
    const opened = client.openGeneratedConversation("one", "chat");
    const history = socket.commands.at(-1)!; expect(history.type).toBe("history.list");
    socket.server({ type: "user.history", requestId: history.requestId, workspaceId: "one", conversations: [{ id: "chat", workspaceId: "one", title: "Private", modifiedAt: 1, messageCount: 1, status: "closed", runnable: true, mutationLocked: false }] });
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    const open = socket.commands.at(-1)!; expect(open.type).toBe("conversation.open");
    socket.server({ type: "user.state", requestId: open.requestId, conversation });
    expect(await opened).toBe(true); expect(client.getState().selectedConversationId).toBe("chat");
    expect(client.getState().conversations).toEqual({}); client.disconnect();
  });

  it("reads known live user Recent state without waiting for the destination picker", async () => {
    const socket = new Socket();
    const client = new ChatSocketClient({ role: "user", url: "ws://test/ws", webSocketFactory: () => socket as unknown as WebSocket });
    await client.selectWorkspace("other");
    client.connect();
    socket.server({ type: "user.workspaces", workspaces: [workspace, { ...workspace, id: "other" }] });
    socket.server({ type: "ready", serverVersion: "test" });
    socket.server({ type: "user.state", conversation });
    const summary = { id: "chat", workspaceId: "one", title: "Private", modifiedAt: 1, messageCount: 1, status: "idle", runnable: true, mutationLocked: false } as const;
    const opened = client.openRecentConversation(summary);
    const [state, history] = socket.commands.slice(1);
    expect(state).toMatchObject({ type: "conversation.state", conversationId: "chat" });
    expect(history).toMatchObject({ type: "history.list", workspaceId: "one" });
    socket.server({ type: "user.state", requestId: state!.requestId, conversation: { ...conversation, revision: 1 } });
    expect(await opened).toBe(true);
    expect(client.getState()).toMatchObject({ selectedWorkspaceId: "one", selectedConversationId: "chat", historyWorkspaceId: null });
    socket.server({ type: "error", requestId: history!.requestId, code: "internal_error", message: "History unavailable" });
    await Promise.resolve();
    expect(client.getState()).toMatchObject({ selectedConversationId: "chat", historyError: { workspaceId: "one" } });
    client.disconnect();
  });

  it("auth closure rejects pending mutation, clears private drafts and stops reconnect", async () => {
    vi.useFakeTimers(); const socket = new Socket(); const expired = vi.fn(); const factory = vi.fn(() => socket as unknown as WebSocket);
    const client = new ChatSocketClient({ role: "user", url: "ws://test/ws", webSocketFactory: factory, onAuthenticationRequired: expired });
    client.connect(); socket.server({ type: "ready", serverVersion: "test" }); client.setDraft("chat", "alice secret");
    const pending = client.send({ type: "prompt.submit", conversationId: "chat", text: "same", images: [] });
    const rejected = expect(pending).rejects.toThrow("closed");
    socket.emit("close", { code: 4401 }); await rejected;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(expired).toHaveBeenCalledOnce(); expect(factory).toHaveBeenCalledOnce(); expect(client.getState().drafts).toEqual({});
  });
  it("settles uncertain mutations on access change and ignores their late completions without replay", async () => {
    const socket = new Socket(); const changed = vi.fn(); const client = new ChatSocketClient({ role: "user", url: "ws://test/ws", webSocketFactory: () => socket as unknown as WebSocket, onAccessChanged: changed });
    client.connect(); socket.server({ type: "ready", serverVersion: "test" }); socket.server({ type: "user.state", conversation }); client.setDraft("chat", "secret");
    const pending = client.send<"conversation.rename">({ type: "conversation.rename", conversationId: "chat", title: "new" });
    const command = socket.commands.at(-1)!; const rejected = expect(pending).rejects.toThrow("outcome may be unknown");
    socket.server({ type: "access.changed" }); await rejected;
    socket.server({ type: "user.state", conversation, requestId: command.requestId });
    expect(client.getState().userConversations).toEqual({}); expect(client.getState().drafts).toEqual({}); expect(changed).toHaveBeenCalledOnce();
    expect(socket.commands.filter((item) => item.type === "conversation.rename")).toHaveLength(1);
    client.disconnect();
  });
});
