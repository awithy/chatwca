import { describe, expect, it } from "vitest";
import { createInitialChatClientState, reduceChatClientState } from "../../src/web/src/api/state.js";

describe("private browser eviction", () => {
  it("evicts removed administrator workspace projections and drafts on a fresh authoritative list", () => {
    const initial = createInitialChatClientState();
    const state = { ...initial, selectedWorkspaceId: "removed", selectedConversationId: "chat", drafts: { chat: "private" }, conversations: { chat: { notices: [], networkBlocked: [], conversation: {
      id: "chat", workspaceId: "removed", sessionFile: "/synthetic/chat.jsonl", cwd: "/synthetic", title: "Private", model: null, status: "idle" as const,
      createdAt: 1, lastActiveAt: 1, revision: 0, durable: true, contextUsage: null, messages: [], queue: { steering: [], followUp: [] }, securityProfile: "unrestricted" as const, networkPolicy: null, networkPolicySetId: "default", effectiveNetworkPolicySetId: null, effectiveHttpTools: [], effectiveConversationTools: [],
    } } } };
    const next = reduceChatClientState(state, { type: "workspaces", workspaces: [] });
    expect(next.conversations).toEqual({}); expect(next.drafts).toEqual({}); expect(next.selectedWorkspaceId).toBeNull();
  });
  it("evicts revoked drafts and selection from the authoritative list even if the access event was missed while disconnected", () => {
    const next = reduceChatClientState({ ...createInitialChatClientState(), selectedWorkspaceId: "revoked", selectedConversationId: "secret", drafts: { secret: "private draft" } }, { type: "user.workspaces", workspaces: [] });
    expect(next.drafts).toEqual({}); expect(next.selectedWorkspaceId).toBeNull(); expect(next.selectedConversationId).toBeNull();
  });
  it("resets every private projection, draft, selection and pending read on access change", () => {
    const initial = createInitialChatClientState();
    const state = { ...initial, connection: "connected" as const, drafts: { private: "secret" }, selectedWorkspaceId: "old", selectedConversationId: "private", pendingHistoryWorkspaceId: "old" };
    const next = reduceChatClientState(state, { type: "access.reset" });
    expect(next).toEqual({ ...initial, connection: "connected", accessEpoch: 1 });
  });
  it("consumes explicit safe user workspaces without manufacturing administrator fields", () => {
    const workspace = { id: "one", name: "One", available: true, usable: true, securityProfile: "workspace-sandboxed" as const, networkPolicy: "isolated" as const, capabilities: { httpTools: false, conversationHistory: true }, disclosures: [] };
    const next = reduceChatClientState(createInitialChatClientState(), { type: "user.workspaces", workspaces: [workspace] });
    expect(next.userWorkspaces).toEqual([workspace]);
    expect(next.workspaces).toEqual([]);
    expect(next.userWorkspaces[0]).not.toHaveProperty("path");
  });
});
