import { describe, expect, it } from "vitest";

import type {
  ConversationEvent,
  ConversationState,
  ConversationSummary,
  UserConversationSummary,
  UserWorkspaceSummary,
  WorkspaceSummary,
} from "../../src/shared/protocol.js";
import {
  createInitialChatClientState,
  reduceChatClientState,
} from "../../src/web/src/api/state.js";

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
  };
}

function event<T extends ConversationEvent>(value: T): ConversationEvent {
  return value;
}

describe("web chat state", () => {
  it("synchronizes a live projection title from authoritative history", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "workspace.select",
      workspaceId: "workspace-1",
    });
    state = reduceChatClientState(state, {
      type: "snapshot",
      conversation: conversation(),
    });
    state = reduceChatClientState(state, {
      type: "history",
      workspaceId: "workspace-1",
      conversations: [{
        id: "conversation-1",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
        title: "Renamed conversation",
        cwd: "/workspace",
        modifiedAt: 2,
        messageCount: 0,
        status: "idle",
        runnable: true,
      }],
    });

    expect(state.conversations["conversation-1"]?.conversation.title).toBe(
      "Renamed conversation",
    );
  });

  it("applies contiguous deltas, ignores duplicates, and requests a snapshot on gaps", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: {
        ...conversation(3),
        messages: [{
          entryId: "stream:one:1",
          role: "assistant",
          blocks: [{ type: "text", text: "Hel" }],
        }],
      },
    });
    const delta = event({
      type: "message.delta",
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
      revision: 4,
      payload: {
        entryId: "stream:one:1",
        blockIndex: 0,
        blockType: "text",
        delta: "lo",
      },
    });

    state = reduceChatClientState(state, { type: "event", event: delta });
    expect(state.conversations["conversation-1"]?.conversation).toMatchObject({
      revision: 4,
      messages: [{ blocks: [{ text: "Hello" }] }],
    });

    const duplicate = reduceChatClientState(state, { type: "event", event: delta });
    expect(duplicate).toBe(state);

    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "conversation.status",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 6,
        payload: { status: "streaming" },
      },
    });
    expect(state.conversations["conversation-1"]?.conversation.status).toBe("idle");
    expect(state.resyncConversationIds).toEqual(["conversation-1"]);
  });

  it("keeps first-response deltas contiguous across title and durability metadata", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: { ...conversation(3), title: "Untitled conversation", durable: false },
    });
    const events: ConversationEvent[] = [
      {
        type: "conversation.metadata",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 4,
        payload: { title: "First prompt", durable: false, status: "streaming" },
      },
      {
        type: "message.started",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 5,
        payload: {
          message: {
            entryId: "stream:one:1",
            role: "assistant",
            blocks: [],
          },
        },
      },
      {
        type: "message.delta",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 6,
        payload: {
          entryId: "stream:one:1",
          blockIndex: 0,
          blockType: "thinking",
          delta: "Working",
        },
      },
      {
        type: "conversation.metadata",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 7,
        payload: { title: "First prompt", durable: true, status: "streaming" },
      },
    ];
    for (const item of events) {
      state = reduceChatClientState(state, { type: "event", event: item });
    }

    expect(state.conversations["conversation-1"]?.conversation).toMatchObject({
      title: "First prompt",
      durable: true,
      status: "streaming",
      revision: 7,
      messages: [{ blocks: [{ type: "thinking", text: "Working" }] }],
    });
    expect(state.resyncConversationIds).toEqual([]);
  });

  it("reconciles temporary message IDs and projects tools, notices, queue, and status", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: conversation(),
    });
    const events: ConversationEvent[] = [
      {
        type: "message.started",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 1,
        payload: {
          message: {
            entryId: "stream:one:1",
            role: "assistant",
            blocks: [{ type: "text", text: "draft" }],
          },
        },
      },
      {
        type: "message.completed",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 2,
        payload: {
          message: {
            entryId: "pi-entry-1",
            role: "assistant",
            blocks: [{ type: "text", text: "done" }],
          },
          contextUsage: { tokens: 14_144, contextWindow: 272_000, percent: 5.2 },
        },
      },
      {
        type: "tool.started",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 3,
        payload: {
          entryId: "pi-entry-1",
          tool: {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            arguments: { command: "pwd" },
            status: "running",
          },
        },
      },
      {
        type: "tool.updated",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 4,
        payload: { toolCallId: "call-1", content: "/work", truncated: false },
      },
      {
        type: "tool.completed",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 5,
        payload: {
          result: {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "bash",
            content: "/workspace",
            isError: false,
            truncated: false,
          },
        },
      },
      {
        type: "conversation.queue",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 6,
        payload: {
          steering: [],
          followUp: [{ text: "later", imageCount: 0 }],
        },
      },
      {
        type: "conversation.notice",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 7,
        payload: {
          notice: { kind: "runtime", level: "info", message: "Settled" },
        },
      },
      {
        type: "conversation.status",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 8,
        payload: { status: "streaming" },
      },
    ];
    for (const item of events) {
      state = reduceChatClientState(state, { type: "event", event: item });
    }

    const projection = state.conversations["conversation-1"];
    expect(projection?.conversation.messages).toHaveLength(1);
    expect(projection?.conversation.messages[0]).toMatchObject({
      entryId: "pi-entry-1",
      blocks: [
        { type: "text", text: "done" },
        { type: "tool-call", status: "succeeded" },
        { type: "tool-result", content: "/workspace" },
      ],
    });
    expect(projection?.conversation.queue.followUp).toHaveLength(1);
    expect(projection?.conversation.status).toBe("streaming");
    expect(projection?.notices).toEqual([{
      afterMessageCount: 1,
      notice: { kind: "runtime", level: "info", message: "Settled" },
    }]);
  });

  it("collects bounded revisioned network denials, coalesces counts, and preserves them across snapshots", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: {
        ...conversation(),
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
      },
    });
    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "network.blocked",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 1,
        payload: {
          host: "blocked.example.com",
          port: 443,
          protocol: "https-connect",
          reason: "explicit_deny",
        },
      },
    });
    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "network.blocked",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 2,
        payload: {
          host: "blocked.example.com",
          port: 443,
          protocol: "https-connect",
          reason: "explicit_deny",
          occurrenceCount: 4,
        },
      },
    });

    expect(state.conversations["conversation-1"]?.networkBlocked).toEqual([
      expect.objectContaining({ revision: 2, payload: expect.objectContaining({ occurrenceCount: 4 }) }),
    ]);

    state = reduceChatClientState(state, {
      type: "snapshot",
      conversation: {
        ...conversation(3),
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
      },
    });
    expect(state.conversations["conversation-1"]?.networkBlocked).toHaveLength(1);

    for (let revision = 4; revision <= 58; revision += 1) {
      state = reduceChatClientState(state, {
        type: "event",
        event: {
          type: "network.blocked",
          workspaceId: "workspace-1",
          conversationId: "conversation-1",
          revision,
          payload: {
            host: `blocked-${String(revision)}.example.com`,
            port: 80,
            protocol: "http",
            reason: "not_allowed",
          },
        },
      });
    }
    expect(state.conversations["conversation-1"]?.networkBlocked).toHaveLength(50);
    expect(state.conversations["conversation-1"]?.networkBlocked[0]?.revision).toBe(9);

    state = reduceChatClientState(state, {
      type: "network-blocked.dismiss",
      conversationId: "conversation-1",
    });
    expect(state.conversations["conversation-1"]?.networkBlocked).toEqual([]);

    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "network.blocked",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 59,
        payload: {
          host: "newly-blocked.example.com",
          port: 443,
          protocol: "https-connect",
          reason: "dns_failure",
        },
      },
    });
    expect(state.conversations["conversation-1"]?.networkBlocked).toEqual([
      expect.objectContaining({ revision: 59 }),
    ]);
  });

  it("updates context usage on completed messages and clears the estimate after compaction", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: conversation(),
    });
    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "message.completed",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 1,
        payload: {
          message: {
            entryId: "user-1",
            role: "user",
            blocks: [{ type: "text", text: "hello" }],
            forkEligible: true,
          },
          contextUsage: {
            tokens: 14_144,
            contextWindow: 272_000,
            percent: 5.2,
          },
        },
      },
    });

    expect(state.conversations["conversation-1"]?.conversation.contextUsage).toEqual({
      tokens: 14_144,
      contextWindow: 272_000,
      percent: 5.2,
    });

    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "conversation.notice",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 2,
        payload: {
          notice: {
            kind: "compaction",
            phase: "completed",
            message: "Conversation compaction completed.",
          },
        },
      },
    });
    expect(state.conversations["conversation-1"]?.conversation.contextUsage).toEqual({
      tokens: null,
      contextWindow: 272_000,
      percent: null,
    });
  });

  it("materializes streamed thinking and keeps active tool output and status current", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: {
        ...conversation(),
        messages: [{
          entryId: "stream:one:1",
          role: "assistant",
          blocks: [],
        }],
      },
    });
    const events: ConversationEvent[] = [
      {
        type: "message.delta",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 1,
        payload: {
          entryId: "stream:one:1",
          blockIndex: 0,
          blockType: "thinking",
          delta: "Inspecting",
        },
      },
      {
        type: "tool.started",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 2,
        payload: {
          entryId: "stream:one:1",
          tool: {
            type: "tool-call",
            toolCallId: "call-live",
            toolName: "bash",
            arguments: { command: "pwd" },
            status: "running",
          },
        },
      },
      {
        type: "tool.updated",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 3,
        payload: {
          toolCallId: "call-live",
          content: "partial output",
          truncated: true,
        },
      },
      {
        type: "tool.completed",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 4,
        payload: {
          result: {
            type: "tool-result",
            toolCallId: "call-live",
            toolName: "bash",
            content: "exit 1",
            isError: true,
            truncated: false,
          },
        },
      },
    ];

    for (const item of events.slice(0, 3)) {
      state = reduceChatClientState(state, { type: "event", event: item });
    }
    expect(state.conversations["conversation-1"]?.conversation.messages[0]).toMatchObject({
      blocks: [
        { type: "thinking", text: "Inspecting" },
        { type: "tool-call", status: "running" },
        { type: "tool-result", content: "partial output", truncated: true },
      ],
    });

    state = reduceChatClientState(state, { type: "event", event: events[3]! });
    expect(state.conversations["conversation-1"]?.conversation.messages[0]).toMatchObject({
      blocks: [
        { type: "thinking" },
        { type: "tool-call", status: "failed" },
        { type: "tool-result", content: "exit 1", isError: true },
      ],
    });
  });

  it("drops stale live projections when authoritative history marks them closed", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: conversation(4),
    });

    state = reduceChatClientState(state, {
      type: "workspace.select",
      workspaceId: "workspace-1",
    });
    state = reduceChatClientState(state, {
      type: "history",
      workspaceId: "workspace-1",
      conversations: [{
        id: "conversation-1",
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
        title: "One",
        cwd: "/workspace",
        modifiedAt: 2,
        messageCount: 1,
        status: "closed",
        runnable: true,
      }],
    });

    expect(state.history[0]?.status).toBe("closed");
    expect(state.conversations["conversation-1"]).toBeUndefined();
  });

  it("keeps selection and drafts local and replaces them independently", () => {
    let state = createInitialChatClientState();
    state = reduceChatClientState(state, {
      type: "select",
      conversationId: "conversation-1",
    });
    state = reduceChatClientState(state, {
      type: "draft",
      conversationId: "conversation-1",
      text: "unfinished",
    });
    state = reduceChatClientState(state, {
      type: "draft",
      conversationId: "conversation-2",
      text: "other",
    });

    expect(state.selectedConversationId).toBe("conversation-1");
    expect(state.drafts).toEqual({
      "conversation-1": "unfinished",
      "conversation-2": "other",
    });
  });

  it("replaces stored/effective usability from each authoritative workspace list", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "workspaces",
      workspaces: [{
        id: "workspace-1",
        name: "One",
        path: "/one",
        sessionStorage: "pi-default",
        sessionDirectory: null,
        securityProfile: "workspace-sandboxed",
        effectiveSecurityProfile: null,
        createdAt: 1,
        updatedAt: 1,
        available: true,
        usable: false,
        policyIssue: "sandbox_disabled",
      }],
    });
    expect(state.workspaces[0]).toMatchObject({
      securityProfile: "workspace-sandboxed",
      effectiveSecurityProfile: null,
      usable: false,
      policyIssue: "sandbox_disabled",
    });

    state = reduceChatClientState(state, {
      type: "workspaces",
      workspaces: [{
        ...state.workspaces[0]!,
        effectiveSecurityProfile: "workspace-sandboxed",
        usable: true,
        policyIssue: null,
      }],
    });
    expect(state.workspaces[0]).toMatchObject({
      securityProfile: "workspace-sandboxed",
      effectiveSecurityProfile: "workspace-sandboxed",
      usable: true,
      policyIssue: null,
    });
  });

  it("scopes history to the selected workspace and rejects stale responses", () => {
    let state = createInitialChatClientState();
    state = reduceChatClientState(state, {
      type: "workspaces",
      workspaces: [
        { id: "workspace-1", name: "One", path: "/one", createdAt: 1, updatedAt: 1, available: true },
        { id: "workspace-2", name: "Two", path: "/two", createdAt: 2, updatedAt: 2, available: true },
      ],
    });
    expect(state.history).toEqual([]);
    expect(state.selectedWorkspaceId).toBeNull();

    state = reduceChatClientState(state, {
      type: "workspace.select",
      workspaceId: "workspace-1",
    });
    state = reduceChatClientState(state, {
      type: "workspace.select",
      workspaceId: "workspace-2",
    });
    const stale = reduceChatClientState(state, {
      type: "history",
      workspaceId: "workspace-1",
      conversations: [],
    });
    expect(stale).toBe(state);

    state = reduceChatClientState(state, {
      type: "history",
      workspaceId: "workspace-2",
      conversations: [],
    });
    expect(state.historyWorkspaceId).toBe("workspace-2");
  });

  it("preserves background projections and drafts across workspace switches", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "snapshot",
      conversation: conversation(2),
    });
    state = reduceChatClientState(state, {
      type: "snapshot",
      conversation: {
        ...conversation(5),
        id: "conversation-2",
        workspaceId: "workspace-2",
        sessionFile: "/sessions/two.jsonl",
      },
    });
    state = reduceChatClientState(state, {
      type: "draft",
      conversationId: "conversation-1",
      text: "background draft",
    });
    state = reduceChatClientState(state, {
      type: "workspace.select",
      workspaceId: "workspace-2",
    });
    state = reduceChatClientState(state, {
      type: "history",
      workspaceId: "workspace-2",
      conversations: [],
    });
    state = reduceChatClientState(state, {
      type: "event",
      event: {
        type: "conversation.status",
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        revision: 3,
        payload: { status: "streaming" },
      },
    });

    expect(state.conversations["conversation-1"]?.conversation.status).toBe("streaming");
    expect(state.conversations["conversation-2"]).toBeDefined();
    expect(state.drafts["conversation-1"]).toBe("background draft");
  });

  it("clears removed selection and explicitly deleted conversation drafts", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "workspaces",
      workspaces: [{
        id: "workspace-1",
        name: "One",
        path: "/one",
        createdAt: 1,
        updatedAt: 1,
        available: true,
      }],
    });
    state = reduceChatClientState(state, {
      type: "workspace.select",
      workspaceId: "workspace-1",
    });
    state = reduceChatClientState(state, {
      type: "draft",
      conversationId: "conversation-1",
      text: "draft",
    });
    state = reduceChatClientState(state, {
      type: "conversation.deleted",
      conversationId: "conversation-1",
    });
    expect(state.drafts["conversation-1"]).toBeUndefined();

    state = reduceChatClientState(state, { type: "workspaces", workspaces: [] });
    expect(state).toMatchObject({
      selectedWorkspaceId: null,
      selectedConversationId: null,
      historyWorkspaceId: null,
      history: [],
    });
  });
});

function summary(id: string, workspaceId: string, modifiedAt = 1): ConversationSummary {
  return {
    id,
    workspaceId,
    sessionFile: `/sessions/${id}.jsonl`,
    title: id,
    cwd: `/${workspaceId}`,
    modifiedAt,
    messageCount: 1,
    status: "closed",
    runnable: true,
  };
}

function userSummary(id: string, workspaceId: string, modifiedAt = 1): UserConversationSummary {
  return { id, workspaceId, title: id, modifiedAt, messageCount: 1, status: "closed", runnable: true, mutationLocked: false };
}

function adminWorkspace(id: string): WorkspaceSummary {
  return { id, name: id, path: `/${id}`, createdAt: 1, updatedAt: 1, available: true } as WorkspaceSummary;
}

function userWorkspace(id: string): UserWorkspaceSummary {
  return {
    id, name: id, available: true, usable: true, securityProfile: "workspace-sandboxed", networkPolicy: "isolated",
    capabilities: { httpTools: false, conversationHistory: true }, disclosures: [],
  };
}

describe("cross-workspace Recent state", () => {
  it("starts empty and replaces the listing with each authoritative response", () => {
    let state = createInitialChatClientState();
    expect(state.recent).toBeNull();
    expect(state.userRecent).toBeNull();

    state = reduceChatClientState(state, {
      type: "recent",
      conversations: [summary("a", "one", 3), summary("b", "two", 2)],
      counts: [{ workspaceId: "one", conversations: 4 }, { workspaceId: "two", conversations: 1 }],
    });
    expect(state.recent).toEqual({
      conversations: [summary("a", "one", 3), summary("b", "two", 2)],
      counts: { one: 4, two: 1 },
    });
    expect(state.userRecent).toBeNull();

    state = reduceChatClientState(state, {
      type: "recent",
      conversations: [summary("c", "two", 5)],
      counts: [{ workspaceId: "two", conversations: 2 }],
    });
    expect(state.recent).toEqual({ conversations: [summary("c", "two", 5)], counts: { two: 2 } });
  });

  it("ignores listed conversations outside the counted workspaces", () => {
    const state = reduceChatClientState(createInitialChatClientState(), {
      type: "user.recent",
      conversations: [userSummary("a", "one"), userSummary("stray", "uncounted"), userSummary("proto", "__proto__")],
      counts: [{ workspaceId: "one", conversations: 1 }],
    });
    expect(state.userRecent).toEqual({ conversations: [userSummary("a", "one")], counts: { one: 1 } });
    expect(state.recent).toBeNull();
  });

  it("drops Recent rows and counts of workspaces missing from a new workspace list", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "recent",
      conversations: [summary("a", "one", 3), summary("b", "two", 2)],
      counts: [{ workspaceId: "one", conversations: 4 }, { workspaceId: "two", conversations: 1 }],
    });
    const unchanged = reduceChatClientState(state, { type: "workspaces", workspaces: [adminWorkspace("one"), adminWorkspace("two")] });
    expect(unchanged.recent).toBe(state.recent);

    state = reduceChatClientState(state, { type: "workspaces", workspaces: [adminWorkspace("two")] });
    expect(state.recent).toEqual({ conversations: [summary("b", "two", 2)], counts: { two: 1 } });

    let user = reduceChatClientState(createInitialChatClientState(), {
      type: "user.recent",
      conversations: [userSummary("a", "one"), userSummary("b", "two")],
      counts: [{ workspaceId: "one", conversations: 1 }, { workspaceId: "two", conversations: 3 }],
    });
    user = reduceChatClientState(user, { type: "user.workspaces", workspaces: [userWorkspace("one")] });
    expect(user.userRecent).toEqual({ conversations: [userSummary("a", "one")], counts: { one: 1 } });
  });

  it("removes a deleted conversation and decrements its workspace count without going negative", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "recent",
      conversations: [summary("a", "one", 3), summary("b", "two", 2)],
      counts: [{ workspaceId: "one", conversations: 4 }, { workspaceId: "two", conversations: 0 }],
    });
    state = reduceChatClientState(state, { type: "conversation.deleted", conversationId: "a" });
    expect(state.recent).toEqual({ conversations: [summary("b", "two", 2)], counts: { one: 3, two: 0 } });
    state = reduceChatClientState(state, { type: "conversation.deleted", conversationId: "b" });
    expect(state.recent).toEqual({ conversations: [], counts: { one: 3, two: 0 } });

    // A persisted conversation beyond the listed rows still leaves its workspace count.
    state = reduceChatClientState(state, { type: "workspace.select", workspaceId: "one" });
    state = reduceChatClientState(state, { type: "history", workspaceId: "one", conversations: [summary("old", "one")] });
    state = reduceChatClientState(state, { type: "conversation.deleted", conversationId: "old" });
    expect(state.recent?.counts).toEqual({ one: 2, two: 0 });

    // Unknown conversations leave the listing untouched.
    const before = state.recent;
    state = reduceChatClientState(state, { type: "conversation.deleted", conversationId: "unknown" });
    expect(state.recent).toBe(before);

    let user = reduceChatClientState(createInitialChatClientState(), {
      type: "user.recent",
      conversations: [userSummary("a", "one")],
      counts: [{ workspaceId: "one", conversations: 1 }],
    });
    user = reduceChatClientState(user, { type: "conversation.deleted", conversationId: "a" });
    expect(user.userRecent).toEqual({ conversations: [], counts: { one: 0 } });
  });

  it("resets both listings on an access change", () => {
    let state = reduceChatClientState(createInitialChatClientState(), {
      type: "recent",
      conversations: [summary("a", "one")],
      counts: [{ workspaceId: "one", conversations: 1 }],
    });
    state = reduceChatClientState(state, {
      type: "user.recent",
      conversations: [userSummary("b", "two")],
      counts: [{ workspaceId: "two", conversations: 1 }],
    });
    state = reduceChatClientState(state, { type: "access.reset" });
    expect(state.recent).toBeNull();
    expect(state.userRecent).toBeNull();
  });
});
