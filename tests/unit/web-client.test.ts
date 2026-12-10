import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ConversationState,
  ConversationSummary,
  ServerMessage,
  UserConversationSummary,
  UserWorkspaceSummary,
  WorkspaceSummary,
} from "../../src/shared/protocol.js";
import {
  ChatCommandError,
  ChatSocketClient,
  ChatTransportError,
  RECENT_HISTORY_REQUEST_LIMIT,
} from "../../src/web/src/api/client.js";

class FakeSocket {
  readyState = 1;
  /** How recovery's `history.recent` is answered: an empty listing of that role's shape, or not at all. */
  recentReply: "admin" | "user" | "none" = "admin";
  readonly sent: string[] = [];
  readonly #listeners = new Map<string, Set<(event: { data?: unknown; code?: number }) => void>>();

  addEventListener(type: string, listener: (event: { data?: unknown; code?: number }) => void): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  send(data: string): void {
    this.sent.push(data);
    const command = JSON.parse(data) as Record<string, unknown>;
    if (command.type === "job.list" && typeof command.requestId === "string") {
      queueMicrotask(() => this.server({
        type: "jobs",
        requestId: command.requestId as string,
        jobs: [],
      }));
    }
    if (command.type === "history.recent" && typeof command.requestId === "string" && this.recentReply !== "none") {
      const type = this.recentReply === "admin" ? "history.recent" : "user.history.recent";
      queueMicrotask(() => this.server({
        type,
        requestId: command.requestId as string,
        conversations: [],
        counts: [],
      }));
    }
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.#emit("close", {});
  }

  server(message: ServerMessage): void {
    this.#emit("message", { data: JSON.stringify(message) });
  }

  fail(): void {
    this.#emit("error", {});
  }

  remoteClose(code?: number): void {
    this.readyState = 3;
    this.#emit("close", code === undefined ? {} : { code });
  }

  /** Commands other than the recovery listings answered above. */
  commands(): Array<Record<string, unknown>> {
    return this.allCommands().filter((command) => command.type !== "job.list" && command.type !== "history.recent");
  }

  allCommands(): Array<Record<string, unknown>> {
    return this.sent.map((data) => JSON.parse(data) as Record<string, unknown>);
  }

  #emit(type: string, event: { data?: unknown; code?: number }): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

const workspace: WorkspaceSummary = {
  id: "workspace-1",
  name: "Workspace",
  path: "/workspace",
  sessionStorage: "pi-default",
  sessionDirectory: null,
  securityProfile: "unrestricted",
  mounts: [],
  networkPolicy: "isolated",
  effectiveSecurityProfile: "unrestricted",
  effectiveNetworkPolicy: null,
  networkPolicySetId: "default",
  effectiveNetworkPolicySetId: null,
  networkPolicyIssue: null,
  enabledHttpTools: [],
  effectiveHttpTools: [],
  conversationToolsEnabled: false,
  effectiveConversationTools: [],
  createdAt: 1,
  updatedAt: 1,
  available: true,
  usable: true,
  policyIssue: null,
};

function conversation(revision = 0): ConversationState {
  return {
    id: "conversation-1",
    workspaceId: "workspace-1",
    sessionFile: "/sessions/one.jsonl",
    title: "One",
    cwd: "/workspace",
    model: null,
    status: "idle",
    createdAt: 1,
    lastActiveAt: 1,
    revision,
    durable: true,
    contextUsage: null,
    messages: [],
    queue: { steering: [], followUp: [] },
    securityProfile: "unrestricted",
    networkPolicy: null,
    networkPolicySetId: "default",
    effectiveNetworkPolicySetId: null,
    effectiveHttpTools: [],
    effectiveConversationTools: [],
  };
}

const userWorkspace: UserWorkspaceSummary = {
  id: "workspace-1",
  name: "Workspace",
  available: true,
  usable: true,
  securityProfile: "workspace-sandboxed",
  networkPolicy: "isolated",
  capabilities: { httpTools: false, conversationHistory: true },
  disclosures: [],
};

function recentSummary(id: string, modifiedAt: number): ConversationSummary {
  return {
    id,
    workspaceId: "workspace-1",
    sessionFile: `/sessions/${id}.jsonl`,
    title: id,
    cwd: "/workspace",
    modifiedAt,
    messageCount: 1,
    status: "closed",
    runnable: true,
  };
}

function userRecentSummary(id: string, modifiedAt: number): UserConversationSummary {
  return { id, workspaceId: "workspace-1", title: id, modifiedAt, messageCount: 1, status: "closed", runnable: true, mutationLocked: false };
}

function recentCommand(socket: FakeSocket): Record<string, unknown> {
  const commands = socket.allCommands().filter((command) => command.type === "history.recent");
  expect(commands).toHaveLength(1);
  return commands[0]!;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ChatSocketClient", () => {
  it.each(["workspace.members.list", "workspace.members.replace"] as const)("correlates %s only with the exact workspace and does not mutate chat projections", async (type) => {
    let id = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({ url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket, requestId: () => `membership-${++id}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "test" });
    socket.server({ type: "workspaces", requestId: "membership-1", workspaces: [] });
    await flush();
    for (const workspaceId of ["workspace-1", "foreign"]) {
      const before = client.getState();
      const pending = type === "workspace.members.list"
        ? client.send({ type, workspaceId: "workspace-1" })
        : client.send({ type, workspaceId: "workspace-1", userIds: [] });
      const command = socket.commands().at(-1)!;
      const response = { type: "workspace.members" as const, requestId: command.requestId as string, workspaceId, userIds: [] };
      socket.server(response);
      if (workspaceId === "workspace-1") await expect(pending).resolves.toEqual(response);
      else await expect(pending).rejects.toBeInstanceOf(ChatTransportError);
      expect(client.getState()).toBe(before);
    }
    client.disconnect();
  });
  it("stops reconnecting and reports an announced server shutdown", async () => {
    const sockets: FakeSocket[] = [];
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      initialReconnectDelayMs: 0,
      maxReconnectDelayMs: 0,
    });
    client.connect();
    const socket = sockets[0];
    socket?.server({ type: "ready", serverVersion: "1" });

    socket?.server({ type: "server.shutdown", gracePeriodMs: 1000 });
    socket?.remoteClose();
    await flush();

    expect(client.getState()).toMatchObject({
      connection: "disconnected",
      lastError: {
        code: "shutting_down",
        message: "The server is shutting down.",
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets).toHaveLength(1);
  });

  it("correlates commands and surfaces stable server errors", async () => {
    let request = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `id-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1.0.0" });

    const workspaceCommand = socket.commands()[0];
    expect(workspaceCommand).toEqual({ type: "workspace.list", requestId: "id-1" });
    socket.server({
      type: "workspaces",
      requestId: "id-1",
      workspaces: [],
    });
    await flush();

    const create = client.send({
      type: "conversation.create",
      workspaceId: "workspace-1",
    });
    expect(socket.commands().at(-1)).toEqual({
      type: "conversation.create",
      workspaceId: "workspace-1",
      requestId: "id-2",
    });
    socket.server({
      type: "state",
      requestId: "id-2",
      conversation: conversation(),
    });
    await expect(create).resolves.toMatchObject({ type: "state" });
    expect(client.getState().conversations["conversation-1"]).toBeDefined();

    const close = client.send({
      type: "conversation.close",
      conversationId: "conversation-1",
    });
    socket.server({
      type: "error",
      requestId: "id-3",
      code: "conversation_busy",
      message: "The conversation is busy.",
    });
    await expect(close).rejects.toMatchObject({
      code: "conversation_busy",
      message: "The conversation is busy.",
    });
    client.disconnect();
  });

  it("requests history only on selection and ignores an out-of-order stale workspace", async () => {
    let request = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `switch-${++request}`,
    });
    const workspaceTwo = {
      ...workspace,
      id: "workspace-2",
      name: "Other",
      path: "/other",
    };
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({
      type: "workspaces",
      requestId: "switch-1",
      workspaces: [workspace, workspaceTwo],
    });
    await flush();
    expect(socket.commands()).toHaveLength(1);

    const selectOne = client.selectWorkspace("workspace-1");
    const selectTwo = client.selectWorkspace("workspace-2");
    expect(socket.commands().slice(1)).toMatchObject([
      { type: "history.list", workspaceId: "workspace-1" },
      { type: "history.list", workspaceId: "workspace-2" },
    ]);
    socket.server({
      type: "history",
      requestId: "switch-3",
      workspaceId: "workspace-2",
      conversations: [],
    });
    socket.server({
      type: "history",
      requestId: "switch-2",
      workspaceId: "workspace-1",
      conversations: [{
        id: "stale",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/stale.jsonl",
        title: "Stale",
        cwd: "/workspace",
        modifiedAt: 1,
        messageCount: 1,
        status: "closed",
        runnable: true,
      }],
    });
    await Promise.all([selectOne, selectTwo]);

    expect(client.getState()).toMatchObject({
      selectedWorkspaceId: "workspace-2",
      historyWorkspaceId: "workspace-2",
      history: [],
    });
    client.disconnect();
  });

  it("rejects a correlated history response for the wrong workspace", async () => {
    const socket = new FakeSocket();
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `match-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "match-1", workspaces: [workspace] });
    await flush();

    const selected = client.selectWorkspace("workspace-1");
    socket.server({
      type: "history",
      requestId: "match-2",
      workspaceId: "workspace-other",
      conversations: [],
    });
    await expect(selected).rejects.toBeInstanceOf(ChatTransportError);
    expect(client.getState().historyWorkspaceId).toBeNull();
    client.disconnect();
  });

  it("selects a successful fork and prefills only its local draft without submitting", async () => {
    let request = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `fork-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "fork-1", workspaces: [workspace] });
    await flush();
    const selection = client.selectWorkspace("workspace-1");
    socket.server({
      type: "history",
      requestId: "fork-2",
      workspaceId: "workspace-1",
      conversations: [{
        id: "conversation-1",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
        title: "One",
        cwd: "/workspace",
        modifiedAt: 2,
        messageCount: 1,
        status: "idle",
        runnable: true,
      }],
    });
    await selection;
    socket.server({
      type: "state",
      conversation: {
        ...conversation(2),
        messages: [{
          entryId: "user-entry-1",
          role: "user",
          blocks: [{ type: "text", text: "Keep the source" }],
          forkEligible: true,
        }],
      },
    });
    client.selectConversation("conversation-1");
    client.setDraft("conversation-1", "source draft");

    const pending = client.forkConversation("conversation-1", "user-entry-1");
    expect(socket.commands().at(-1)).toEqual({
      type: "conversation.fork",
      requestId: "fork-3",
      conversationId: "conversation-1",
      entryId: "user-entry-1",
    });

    const forked = {
      ...conversation(0),
      id: "conversation-2",
      sessionFile: "/sessions/two.jsonl",
      title: "Forked",
      messages: [],
      securityProfile: "workspace-sandboxed" as const,
      networkPolicy: "managed-egress" as const,
    };
    socket.server({
      type: "state",
      requestId: "fork-3",
      conversation: forked,
      editorText: "Keep the source",
    });
    await expect(pending).resolves.toMatchObject({ conversation: forked });

    expect(client.getState()).toMatchObject({
      selectedConversationId: "conversation-2",
      drafts: {
        "conversation-1": "source draft",
        "conversation-2": "Keep the source",
      },
    });
    expect(
      client.getState().conversations["conversation-1"]?.conversation.messages,
    ).toMatchObject([{ entryId: "user-entry-1", blocks: [{ text: "Keep the source" }] }]);
    expect(client.getState().conversations["conversation-2"]?.conversation).toEqual(forked);
    expect(client.getState().history).toMatchObject([{
      id: "conversation-1",
      title: "One",
    }]);
    expect(socket.commands().filter((command) =>
      typeof command.type === "string" && command.type.startsWith("prompt."),
    )).toEqual([]);

    client.setDraft("conversation-2", "Edited copied prompt");
    expect(client.getState().drafts).toMatchObject({
      "conversation-1": "source draft",
      "conversation-2": "Edited copied prompt",
    });
    client.setDraft("conversation-2", "");
    expect(client.getState().drafts["conversation-2"]).toBe("");
    client.disconnect();
  });

  it("selects a rewind fork and removes the replaced source projection and draft", async () => {
    let request = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `rewind-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "rewind-1", workspaces: [workspace] });
    await flush();
    const selection = client.selectWorkspace("workspace-1");
    socket.server({
      type: "history",
      requestId: "rewind-2",
      workspaceId: "workspace-1",
      conversations: [{
        id: "conversation-1",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
        title: "One",
        cwd: "/workspace",
        modifiedAt: 2,
        messageCount: 1,
        status: "idle",
        runnable: true,
      }],
    });
    await selection;
    socket.server({ type: "state", conversation: conversation() });
    client.selectConversation("conversation-1");
    client.setDraft("conversation-1", "discard this draft");

    const pending = client.rewindConversation("conversation-1", "user-entry-1");
    expect(socket.commands().at(-1)).toEqual({
      type: "conversation.rewind",
      requestId: "rewind-3",
      conversationId: "conversation-1",
      entryId: "user-entry-1",
    });

    const rewound = {
      ...conversation(0),
      id: "conversation-2",
      sessionFile: "/sessions/two.jsonl",
      title: "Rewound",
      messages: [],
      securityProfile: "workspace-sandboxed" as const,
      networkPolicy: "isolated" as const,
    };
    socket.server({
      type: "state",
      requestId: "rewind-3",
      conversation: rewound,
      editorText: "Try this prompt again",
    });
    await expect(pending).resolves.toMatchObject({ conversation: rewound });

    expect(client.getState()).toMatchObject({
      selectedConversationId: "conversation-2",
      drafts: { "conversation-2": "Try this prompt again" },
    });
    expect(client.getState().drafts).not.toHaveProperty("conversation-1");
    expect(client.getState().conversations).not.toHaveProperty("conversation-1");
    expect(client.getState().conversations["conversation-2"]?.conversation).toEqual(rewound);
    expect(client.getState().history).toEqual([]);
    client.disconnect();
  });

  it("does not change selection or drafts when a fork fails", async () => {
    let request = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `failed-fork-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({
      type: "workspaces",
      requestId: "failed-fork-1",
      workspaces: [workspace],
    });
    await flush();
    const selection = client.selectWorkspace("workspace-1");
    socket.server({
      type: "history",
      requestId: "failed-fork-2",
      workspaceId: "workspace-1",
      conversations: [],
    });
    await selection;
    socket.server({ type: "state", conversation: conversation() });
    client.selectConversation("conversation-1");
    client.setDraft("conversation-1", "unchanged");

    const pending = client.forkConversation("conversation-1", "user-entry-1");
    socket.server({
      type: "error",
      requestId: "failed-fork-3",
      code: "fork_source_busy",
      message: "A conversation cannot be forked while it is running.",
    });

    await expect(pending).rejects.toMatchObject({ code: "fork_source_busy" });
    expect(client.getState()).toMatchObject({
      selectedConversationId: "conversation-1",
      drafts: { "conversation-1": "unchanged" },
    });
    client.disconnect();
  });

  it("serializes prepared image payloads into prompt commands", async () => {
    let request = 0;
    const socket = new FakeSocket();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `image-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "image-1", workspaces: [] });
    await flush();

    const image = {
      mimeType: "image/webp" as const,
      encoding: "base64" as const,
      data: "AQID",
      name: "diagram.webp",
      width: 2048,
      height: 1024,
      byteSize: 3,
    };
    const pending = client.send({
      type: "prompt.submit",
      conversationId: "conversation-1",
      text: "Inspect this",
      images: [image],
    });
    expect(socket.commands().at(-1)).toEqual({
      type: "prompt.submit",
      requestId: "image-2",
      conversationId: "conversation-1",
      text: "Inspect this",
      images: [image],
    });
    socket.server({
      type: "ack",
      requestId: "image-2",
      command: "prompt.submit",
    });
    await expect(pending).resolves.toMatchObject({ type: "ack" });
    client.disconnect();
  });

  it("reconnects without a selection by listing workspaces only", async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      role: "admin",
      requestId: () => `unselected-${++request}`,
      initialReconnectDelayMs: 10,
      maxReconnectDelayMs: 10,
    });

    client.connect();
    sockets[0]?.server({ type: "ready", serverVersion: "1" });
    sockets[0]?.server({
      type: "workspaces",
      requestId: "unselected-1",
      workspaces: [workspace],
    });
    await flush();
    expect(sockets[0]?.commands()).toEqual([
      { type: "workspace.list", requestId: "unselected-1" },
    ]);
    expect(client.getState().selectedWorkspaceId).toBeNull();

    sockets[0]?.remoteClose();
    await vi.advanceTimersByTimeAsync(10);
    sockets[1]?.server({ type: "ready", serverVersion: "1" });
    sockets[1]?.server({
      type: "workspaces",
      requestId: "unselected-2",
      workspaces: [workspace],
    });
    await flush();

    expect(sockets[1]?.commands()).toEqual([
      { type: "workspace.list", requestId: "unselected-2" },
    ]);
    expect(sockets[1]?.allCommands()).toContainEqual({
      type: "job.list",
      requestId: expect.stringMatching(/^recovery-jobs-/),
    });
    await flush();
    for (const socket of sockets) {
      expect(socket.allCommands().filter((command) => command.type === "history.recent")).toEqual([{
        type: "history.recent",
        limit: RECENT_HISTORY_REQUEST_LIMIT,
        requestId: expect.stringMatching(/^recovery-recent-/),
      }]);
    }
    expect(client.getState()).toMatchObject({
      connection: "connected",
      selectedWorkspaceId: null,
      history: [],
      historyWorkspaceId: null,
      recent: { conversations: [], counts: {} },
    });
    client.disconnect();
  });

  it("reconnects with bounded backoff and reloads only selected history and state", async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      requestId: () => `id-${++request}`,
      initialReconnectDelayMs: 10,
      maxReconnectDelayMs: 20,
    });
    await client.selectWorkspace("workspace-1");
    client.connect();

    sockets[0]?.server({ type: "ready", serverVersion: "1" });
    expect(sockets[0]?.commands()).toMatchObject([{ type: "workspace.list" }]);
    sockets[0]?.server({ type: "workspaces", requestId: "id-1", workspaces: [workspace] });
    await flush();
    expect(sockets[0]?.commands()[1]).toMatchObject({
      type: "history.list",
      workspaceId: "workspace-1",
    });
    sockets[0]?.server({
      type: "history",
      requestId: "id-2",
      workspaceId: "workspace-1",
      conversations: [{
        id: "conversation-1",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
        title: "One",
        cwd: "/workspace",
        modifiedAt: 2,
        messageCount: 1,
        status: "idle",
        runnable: true,
      }],
    });
    await flush();
    sockets[0]?.server({
      type: "state",
      conversation: {
        ...conversation(2),
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
      },
    });
    client.selectConversation("conversation-1");
    client.setDraft("conversation-1", "local draft");
    sockets[0]?.server({
      type: "network.blocked",
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
      revision: 3,
      payload: {
        host: "blocked.example.com",
        port: 443,
        protocol: "https-connect",
        reason: "not_allowed",
      },
    });

    sockets[0]?.remoteClose();
    expect(client.getState().connection).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(10);
    expect(sockets).toHaveLength(2);

    sockets[1]?.server({ type: "ready", serverVersion: "1" });
    sockets[1]?.server({ type: "workspaces", requestId: "id-3", workspaces: [workspace] });
    await flush();
    expect(sockets[1]?.commands()[1]).toMatchObject({
      type: "history.list",
      workspaceId: "workspace-1",
    });
    sockets[1]?.server({
      type: "history",
      requestId: "id-4",
      workspaceId: "workspace-1",
      conversations: [{
        id: "conversation-1",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
        title: "One",
        cwd: "/workspace",
        modifiedAt: 3,
        messageCount: 1,
        status: "idle",
        runnable: true,
      }],
    });
    await flush();
    expect(sockets[1]?.commands()[2]).toMatchObject({
      type: "conversation.state",
      conversationId: "conversation-1",
    });
    sockets[1]?.server({
      type: "state",
      requestId: "id-5",
      conversation: {
        ...conversation(4),
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
      },
    });
    await flush();

    expect(client.getState()).toMatchObject({
      connection: "connected",
      selectedWorkspaceId: "workspace-1",
      selectedConversationId: "conversation-1",
      historyWorkspaceId: "workspace-1",
      drafts: { "conversation-1": "local draft" },
    });
    expect(client.getState().conversations["conversation-1"]?.networkBlocked).toEqual([
      expect.objectContaining({
        revision: 3,
        payload: expect.objectContaining({ host: "blocked.example.com" }),
      }),
    ]);
    expect(sockets[1]?.commands()).toHaveLength(3);
    client.disconnect();
  });

  it("opens a closed Recent conversation in another workspace before destination history responds", async () => {
    const socket = new FakeSocket();
    const client = new ChatSocketClient({ role: "admin", url: "ws://test/ws", webSocketFactory: () => socket as unknown as WebSocket });
    await client.selectWorkspace("origin");
    client.connect();
    socket.server({ type: "workspaces", workspaces: [{ ...workspace, id: "origin" }, workspace] });
    socket.server({ type: "ready", serverVersion: "test" });

    const summary = recentSummary("conversation-1", 5);
    await expect(client.openRecentConversation({ ...summary, runnable: false })).rejects.toThrow("conversation is unavailable");
    await expect(client.openRecentConversation({ ...summary, workspaceId: "unknown" })).rejects.toThrow("workspace is unavailable");
    expect(socket.commands().map((command) => command.type)).toEqual(["workspace.list"]);
    expect(client.getState().selectedWorkspaceId).toBe("origin");

    // The browser may retain a snapshot from before the shared runtime closed.
    socket.server({ type: "state", conversation: conversation() });
    expect(client.getState().conversations[summary.id]).toBeDefined();
    const opened = client.openRecentConversation(summary);
    const [open, history] = socket.commands().slice(1);
    expect(open).toMatchObject({ type: "conversation.open", workspaceId: workspace.id, conversationId: summary.id });
    expect(history).toMatchObject({ type: "history.list", workspaceId: workspace.id });
    socket.server({ type: "state", requestId: open!.requestId as string, conversation: conversation() });
    expect(await opened).toBe(true);
    expect(client.getState()).toMatchObject({
      selectedWorkspaceId: workspace.id,
      selectedConversationId: summary.id,
      historyWorkspaceId: null,
      pendingHistoryWorkspaceId: workspace.id,
    });
    socket.server({ type: "history", requestId: history!.requestId as string, workspaceId: workspace.id, conversations: [{ ...summary, status: "idle" }] });
    expect(client.getState()).toMatchObject({ selectedConversationId: summary.id, historyWorkspaceId: workspace.id });
    expect(client.getState().conversations[summary.id]?.conversation).toMatchObject({ workspaceId: workspace.id, status: "idle" });
    client.disconnect();
  });

  it.each(["picker", "workspace", "section"] as const)("does not steal selection after newer %s navigation", async (navigation) => {
    const socket = new FakeSocket();
    const client = new ChatSocketClient({ role: "admin", url: "ws://test/ws", webSocketFactory: () => socket as unknown as WebSocket });
    client.connect();
    socket.server({ type: "workspaces", workspaces: [workspace] });
    socket.server({ type: "ready", serverVersion: "test" });
    const opened = client.openRecentConversation(recentSummary("conversation-1", 5));
    const open = socket.commands().find((command) => command.type === "conversation.open")!;

    if (navigation === "picker") client.selectConversation(null);
    else if (navigation === "workspace") await client.selectWorkspace(null);
    else client.cancelRecentConversationNavigation();
    socket.server({ type: "state", requestId: open.requestId as string, conversation: conversation() });
    expect(await opened).toBe(false);
    expect(client.getState().selectedConversationId).toBeNull();
    client.disconnect();
  });

  it("projects correlated and pushed admin Recent listings and rejects the user listing", async () => {
    const socket = new FakeSocket();
    socket.recentReply = "none";
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      role: "admin",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `recent-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    expect(socket.allCommands().some((command) => command.type === "history.recent")).toBe(false);
    socket.server({ type: "workspaces", requestId: "recent-1", workspaces: [workspace] });
    await flush();
    await flush();
    const command = recentCommand(socket);
    expect(command).toEqual({
      type: "history.recent",
      limit: RECENT_HISTORY_REQUEST_LIMIT,
      requestId: expect.stringMatching(/^recovery-recent-/),
    });
    expect(RECENT_HISTORY_REQUEST_LIMIT).toBe(12);
    expect(client.getState().recent).toBeNull();

    socket.server({
      type: "history.recent",
      requestId: command.requestId as string,
      conversations: [recentSummary("a", 2)],
      counts: [{ workspaceId: "workspace-1", conversations: 3 }],
    });
    expect(client.getState().recent).toEqual({
      conversations: [recentSummary("a", 2)],
      counts: { "workspace-1": 3 },
    });

    socket.server({
      type: "history.recent",
      conversations: [recentSummary("b", 4), recentSummary("a", 2)],
      counts: [{ workspaceId: "workspace-1", conversations: 4 }],
    });
    const pushed = client.getState().recent;
    expect(pushed).toEqual({
      conversations: [recentSummary("b", 4), recentSummary("a", 2)],
      counts: { "workspace-1": 4 },
    });
    expect(client.getState().lastError).toBeNull();

    socket.server({
      type: "user.history.recent",
      conversations: [],
      counts: [{ workspaceId: "workspace-1", conversations: 0 }],
    });
    expect(client.getState().recent).toBe(pushed);
    expect(client.getState().userRecent).toBeNull();
    expect(client.getState().lastError).toMatchObject({ code: "transport_error" });
    client.disconnect();
  });

  it("projects user Recent listings and rejects the admin listing", async () => {
    const socket = new FakeSocket();
    socket.recentReply = "none";
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      role: "user",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => "user-1",
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "user.workspaces", requestId: "user-1", workspaces: [userWorkspace] });
    await flush();
    const command = recentCommand(socket);
    expect(command).toMatchObject({ type: "history.recent", limit: RECENT_HISTORY_REQUEST_LIMIT });

    socket.server({
      type: "user.history.recent",
      requestId: command.requestId as string,
      conversations: [userRecentSummary("a", 2)],
      counts: [{ workspaceId: "workspace-1", conversations: 1 }],
    });
    const listed = client.getState().userRecent;
    expect(listed).toEqual({ conversations: [userRecentSummary("a", 2)], counts: { "workspace-1": 1 } });
    expect(client.getState().recent).toBeNull();

    socket.server({
      type: "history.recent",
      conversations: [recentSummary("b", 3)],
      counts: [{ workspaceId: "workspace-1", conversations: 2 }],
    });
    expect(client.getState().recent).toBeNull();
    expect(client.getState().userRecent).toBe(listed);
    expect(client.getState().lastError).toMatchObject({ code: "transport_error" });
    client.disconnect();
  });

  it.each([
    ["an error response", (requestId: string): ServerMessage => ({
      type: "error", requestId, code: "internal_error", message: "An internal server error occurred.",
    })],
    ["a mismatched response", (requestId: string): ServerMessage => ({
      type: "history", requestId, workspaceId: "workspace-1", conversations: [],
    })],
  ])("continues recovery without an error banner when Recent fails with %s", async (_label, reply) => {
    const socket = new FakeSocket();
    socket.recentReply = "none";
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      role: "admin",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `fail-${++request}`,
    });
    await client.selectWorkspace("workspace-1");
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "fail-1", workspaces: [workspace] });
    await flush();
    await flush();
    const command = recentCommand(socket);
    socket.server(reply(command.requestId as string));
    await flush();
    expect(socket.commands().at(-1)).toMatchObject({ type: "history.list", workspaceId: "workspace-1" });
    socket.server({ type: "history", requestId: "fail-2", workspaceId: "workspace-1", conversations: [recentSummary("a", 1)] });
    await flush();

    expect(client.getState()).toMatchObject({
      connection: "connected",
      historyWorkspaceId: "workspace-1",
      history: [recentSummary("a", 1)],
      recent: null,
      lastError: null,
    });
    client.disconnect();
  });

  it.each(["access.changed", "4409"] as const)("clears the Recent listing on %s", async (signal) => {
    const socket = new FakeSocket();
    const changed = vi.fn();
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      role: "admin",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => "access-1",
      onAccessChanged: changed,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "access-1", workspaces: [workspace] });
    socket.server({
      type: "history.recent",
      conversations: [recentSummary("a", 2)],
      counts: [{ workspaceId: "workspace-1", conversations: 1 }],
    });
    expect(client.getState().recent).not.toBeNull();

    if (signal === "access.changed") socket.server({ type: "access.changed" });
    else socket.remoteClose(4409);
    expect(changed).toHaveBeenCalledOnce();
    expect(client.getState().recent).toBeNull();
    expect(client.getState().workspaces).toEqual([]);
    client.disconnect();
  });

  it("requests an authoritative state when an event revision has a gap", async () => {
    const socket = new FakeSocket();
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `id-${++request}`,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({
      type: "workspaces",
      requestId: "id-1",
      workspaces: [],
    });
    await flush();

    const create = client.send({
      type: "conversation.create",
      workspaceId: "workspace-1",
    });
    socket.server({
      type: "state",
      requestId: "id-2",
      conversation: conversation(2),
    });
    await create;
    socket.server({
      type: "conversation.status",
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
      revision: 4,
      payload: { status: "streaming" },
    });

    expect(socket.commands().at(-1)).toMatchObject({
      type: "conversation.state",
      conversationId: "conversation-1",
    });
    expect(client.getState().resyncConversationIds).toEqual(["conversation-1"]);
    client.disconnect();
  });

  it("correlates job pages and resynchronizes known run revision gaps", async () => {
    const socket = new FakeSocket();
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `jobs-${++request}`,
    });
    const run = {
      id: "run-1", jobId: "job-1", trigger: "manual" as const, scheduledFor: 1,
      startedAt: null, finishedAt: null, status: "queued" as const, phase: null,
      errorCode: null, errorMessage: null, conversationId: null, revision: 0,
      createdAt: 1, updatedAt: 1,
    };
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    socket.server({ type: "workspaces", requestId: "jobs-1", workspaces: [] });
    await flush();

    const listing = client.send({ type: "job.runs", jobId: "job-1" });
    socket.server({
      type: "job.runs", requestId: "jobs-2", jobId: "job-1", runs: [run],
    });
    await expect(listing).resolves.toMatchObject({ type: "job.runs" });
    expect(client.getState().jobRuns[run.id]).toEqual(run);

    socket.server({
      type: "job.run.updated", jobId: "job-1", runId: run.id, revision: 2,
      run: { ...run, revision: 2, status: "running", startedAt: 2, updatedAt: 2 },
    });
    expect(socket.allCommands().at(-1)).toEqual({
      type: "job.run.state", requestId: "jobs-3", jobId: "job-1", runId: run.id,
    });
    expect(client.getState().resyncJobRunIds).toEqual(["job-1\0run-1"]);

    socket.server({
      type: "job.run.state", requestId: "jobs-3",
      run: {
        ...run, revision: 2, status: "running", startedAt: 2, updatedAt: 2,
        preExitCode: null, preStdout: null, preStderr: null,
        postExitCode: null, postStdout: null, postStderr: null,
        conversationAvailable: false,
      },
    });
    await flush();
    expect(client.getState().resyncJobRunIds).toEqual([]);
    expect(client.getState().jobRuns[run.id]?.revision).toBe(2);
    client.disconnect();
  });

  it("times out commands and rejects pending work when disconnected", async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    let request = 0;
    const client = new ChatSocketClient({
      url: "ws://test/ws",
      webSocketFactory: () => socket as unknown as WebSocket,
      requestId: () => `request-${++request}`,
      commandTimeoutMs: 50,
    });
    client.connect();
    socket.server({ type: "ready", serverVersion: "1" });
    const pending = client.send({ type: "history.list", workspaceId: "workspace-1" });
    const rejection = expect(pending).rejects.toBeInstanceOf(ChatTransportError);
    await vi.advanceTimersByTimeAsync(50);
    await rejection;

    const interrupted = client.send({ type: "history.list", workspaceId: "workspace-1" });
    const disconnected = expect(interrupted).rejects.toBeInstanceOf(ChatTransportError);
    socket.remoteClose();
    await disconnected;
    client.disconnect();
  });
});
