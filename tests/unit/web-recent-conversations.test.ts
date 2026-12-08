import { describe, expect, it } from "vitest";

import type { ConversationState, ConversationSummary } from "../../src/shared/protocol.js";
import {
  RECENT_CONVERSATION_LIMIT,
  mergeRecentConversations,
  summaryFromProjection,
} from "../../src/web/src/components/recent-conversations.js";

const jobOwner = { kind: "scheduled-job", jobId: "job-1", runId: "run-1" } as const;

function history(
  id: string,
  workspaceId: string,
  modifiedAt: number,
  overrides: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    workspaceId,
    sessionFile: `/sessions/${id}.jsonl`,
    title: `history ${id}`,
    cwd: `/work/${workspaceId}`,
    modifiedAt,
    messageCount: 3,
    status: "closed",
    runnable: true,
    ...overrides,
  };
}

function live(
  id: string,
  workspaceId: string,
  lastActiveAt: number,
  overrides: Partial<ConversationState> = {},
): ConversationState {
  return {
    id,
    workspaceId,
    sessionFile: `/sessions/${id}.jsonl`,
    title: `live ${id}`,
    cwd: `/work/${workspaceId}`,
    model: null,
    status: "idle",
    createdAt: 5,
    lastActiveAt,
    revision: 0,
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
    ...overrides,
  };
}

describe("mergeRecentConversations", () => {
  it("merges history with live projections from every workspace, de-duplicated by id", () => {
    const merged = mergeRecentConversations(
      [history("a", "ws-1", 10), history("shared", "ws-1", 20)],
      [live("shared", "ws-1", 15), live("b", "ws-2", 30)],
    );
    expect(merged.map(({ id, workspaceId }) => [id, workspaceId])).toEqual([
      ["b", "ws-2"],
      ["shared", "ws-1"],
      ["a", "ws-1"],
    ]);
  });

  it("lets live status, title and owner win over history", () => {
    const stored = history("c", "ws-1", 10, { status: "closed" });
    const [row] = mergeRecentConversations(
      [stored],
      [live("c", "ws-1", 10, { status: "streaming", title: "Renamed", owner: jobOwner })],
    );
    expect(row).toMatchObject({ status: "streaming", title: "Renamed", scheduledJob: true });
    expect(row?.summary).toBe(stored);
  });

  it("keeps history ownership when nothing live overrides it", () => {
    const [row] = mergeRecentConversations([history("c", "ws-1", 10, { status: "idle", owner: jobOwner })], []);
    expect(row?.scheduledJob).toBe(true);
  });

  it("uses the newer of history modifiedAt and live lastActiveAt", () => {
    const merged = mergeRecentConversations(
      [history("older-live", "ws-1", 50), history("newer-live", "ws-1", 10)],
      [live("older-live", "ws-1", 20), live("newer-live", "ws-1", 40)],
    );
    expect(merged.map(({ id, modifiedAt }) => [id, modifiedAt])).toEqual([
      ["older-live", 50],
      ["newer-live", 40],
    ]);
  });

  it("sorts newest first and breaks ties by id", () => {
    const merged = mergeRecentConversations(
      [history("b", "ws-1", 10), history("a", "ws-1", 10), history("c", "ws-1", 30)],
      [live("d", "ws-2", 10)],
    );
    expect(merged.map(({ id }) => id)).toEqual(["c", "a", "b", "d"]);
  });

  it("limits to twelve rows by default and honours an explicit limit", () => {
    const rows = Array.from({ length: 20 }, (_, index) => history(`h${String(index).padStart(2, "0")}`, "ws-1", index));
    expect(RECENT_CONVERSATION_LIMIT).toBe(12);
    const merged = mergeRecentConversations(rows, []);
    expect(merged).toHaveLength(12);
    expect(merged[0]?.id).toBe("h19");
    expect(mergeRecentConversations(rows, [], 3).map(({ id }) => id)).toEqual(["h19", "h18", "h17"]);
    expect(mergeRecentConversations(rows, [], 0)).toEqual([]);
  });

  it("falls back to the history title when the live title is blank", () => {
    const [kept] = mergeRecentConversations([history("t", "ws-1", 1)], [live("t", "ws-1", 1, { title: "  " })]);
    expect(kept?.title).toBe("history t");
    const [liveOnly] = mergeRecentConversations([], [live("u", "ws-1", 1, { title: "  " })]);
    expect(liveOnly?.title).toBe("");
  });

  it("keeps history runnability and treats live-only rows as runnable", () => {
    const merged = mergeRecentConversations(
      [history("blocked", "ws-1", 1, { runnable: false })],
      [live("blocked", "ws-1", 2), live("fresh", "ws-2", 3)],
    );
    expect(merged.find(({ id }) => id === "blocked")?.runnable).toBe(false);
    const fresh = merged.find(({ id }) => id === "fresh");
    expect(fresh?.runnable).toBe(true);
    expect(fresh?.summary).toMatchObject({ id: "fresh", workspaceId: "ws-2", runnable: true });
  });

  it("does not mutate its inputs", () => {
    const historyRows = [history("x", "ws-1", 1), history("y", "ws-1", 2)];
    const liveRows = [live("x", "ws-1", 5, { status: "streaming" })];
    const before = JSON.stringify([historyRows, liveRows]);
    mergeRecentConversations(historyRows, liveRows, 1);
    expect(JSON.stringify([historyRows, liveRows])).toBe(before);
  });
});

describe("summaryFromProjection", () => {
  it("synthesizes a runnable summary from a live projection", () => {
    const projection = live("p", "ws-1", 42, {
      title: "Live title",
      createdAt: 7,
      status: "error",
      messages: [{ entryId: "m1", role: "user", blocks: [{ type: "text", text: "hi" }], forkEligible: true }],
    });
    expect(summaryFromProjection(projection)).toStrictEqual({
      id: "p",
      workspaceId: "ws-1",
      sessionFile: "/sessions/p.jsonl",
      title: "Live title",
      cwd: "/work/ws-1",
      createdAt: 7,
      modifiedAt: 42,
      messageCount: 1,
      status: "error",
      runnable: true,
    });
  });

  it("maps aborting to streaming and carries the owner", () => {
    expect(summaryFromProjection(live("p", "ws-1", 1, { status: "aborting", owner: jobOwner })))
      .toMatchObject({ status: "streaming", owner: jobOwner });
    expect(summaryFromProjection(live("p", "ws-1", 1))).not.toHaveProperty("owner");
  });
});
