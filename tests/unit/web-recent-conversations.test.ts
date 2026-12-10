import { describe, expect, it } from "vitest";

import type { ConversationState, ConversationSummary, UserConversationSummary } from "../../src/shared/protocol.js";
import type { BrowserUserConversation } from "../../src/web/src/api/state.js";
import {
  RECENT_CONVERSATION_LIMIT,
  mergeRecentConversations,
  mergeUserRecentConversations,
  recentHistorySource,
  sidebarRecentConversations,
  summaryFromProjection,
  userSummaryFromProjection,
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

describe("sidebar Recent", () => {
  it("keeps server rank and timestamps while overlaying live status, without adding live or selected history rows", () => {
    const recent = [
      history("empty", "ws-2", 50, { messageCount: 0 }),
      history("new", "ws-2", 40),
      history("z-tie", "ws-2", 20),
      history("a-tie", "ws-1", 20),
    ];
    const selected = [history("a-tie", "ws-1", 60), history("selected-only", "ws-1", 50)];
    const rows = sidebarRecentConversations(recent, selected, [
      live("a-tie", "ws-1", 100, { status: "streaming", owner: jobOwner }),
      live("opened", "ws-1", 200),
      live("streaming", "ws-2", 300, { status: "streaming" }),
    ]);
    expect(rows.map(({ id, modifiedAt }) => [id, modifiedAt])).toEqual([["new", 40], ["z-tie", 20], ["a-tie", 20]]);
    expect(rows[2]).toMatchObject({ status: "streaming", scheduledJob: true });
    expect(rows[2]?.summary).toBe(recent[3]);
  });

  it("uses only nonempty selected history in modified order until the first listing, even if it is empty", () => {
    const selected = [userHistory("older", "ws-1", 10), userHistory("empty", "ws-1", 100, { messageCount: 0 }), userHistory("newer", "ws-1", 20)];
    const projections = [userLive("older", "ws-1", 300), userLive("not-persisted", "ws-1", 400, { durable: false })];
    expect(sidebarRecentConversations(undefined, selected, projections).map(({ id, modifiedAt }) => [id, modifiedAt]))
      .toEqual([["newer", 20], ["older", 10]]);
    expect(sidebarRecentConversations([], selected, projections)).toEqual([]);
  });
});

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

function userHistory(
  id: string,
  workspaceId: string,
  modifiedAt: number,
  overrides: Partial<UserConversationSummary> = {},
): UserConversationSummary {
  return {
    id,
    workspaceId,
    title: `history ${id}`,
    modifiedAt,
    messageCount: 3,
    status: "closed",
    runnable: true,
    mutationLocked: false,
    ...overrides,
  };
}

function userLive(
  id: string,
  workspaceId: string,
  lastActiveAt: number,
  overrides: Partial<BrowserUserConversation> = {},
): BrowserUserConversation {
  return {
    id,
    workspaceId,
    title: `live ${id}`,
    model: null,
    status: "idle",
    createdAt: 5,
    lastActiveAt,
    revision: 0,
    durable: true,
    contextUsage: null,
    messages: [],
    queue: { steering: [], followUp: [] },
    mutationLocked: false,
    securityProfile: "workspace-sandboxed",
    networkPolicy: "isolated",
    capabilities: { httpTools: false, conversationHistory: false },
    disclosures: [],
    ...overrides,
  };
}

describe("mergeUserRecentConversations", () => {
  it("merges user history with live projections, de-duplicated by id", () => {
    const merged = mergeUserRecentConversations(
      [userHistory("a", "ws-1", 10), userHistory("shared", "ws-1", 20)],
      [userLive("shared", "ws-1", 15), userLive("b", "ws-2", 30)],
    );
    expect(merged.map(({ id, workspaceId }) => [id, workspaceId])).toEqual([
      ["b", "ws-2"],
      ["shared", "ws-1"],
      ["a", "ws-1"],
    ]);
  });

  it("lets live status and title win and keeps the history summary", () => {
    const stored = userHistory("c", "ws-1", 10);
    const [row] = mergeUserRecentConversations(
      [stored],
      [userLive("c", "ws-1", 10, { status: "streaming", title: "Renamed" })],
    );
    expect(row).toMatchObject({ status: "streaming", title: "Renamed" });
    expect(row?.summary).toBe(stored);
  });

  it("uses the newer of history modifiedAt and live lastActiveAt", () => {
    const merged = mergeUserRecentConversations(
      [userHistory("older-live", "ws-1", 50), userHistory("newer-live", "ws-1", 10)],
      [userLive("older-live", "ws-1", 20), userLive("newer-live", "ws-1", 40)],
    );
    expect(merged.map(({ id, modifiedAt }) => [id, modifiedAt])).toEqual([
      ["older-live", 50],
      ["newer-live", 40],
    ]);
  });

  it("derives scheduledJob from mutationLocked, live winning over history", () => {
    const merged = mergeUserRecentConversations(
      [userHistory("locked", "ws-1", 3, { mutationLocked: true }), userHistory("unlocked", "ws-1", 2, { mutationLocked: true })],
      [userLive("unlocked", "ws-1", 2, { mutationLocked: false }), userLive("live-locked", "ws-1", 1, { mutationLocked: true })],
    );
    expect(Object.fromEntries(merged.map(({ id, scheduledJob }) => [id, scheduledJob]))).toEqual({
      locked: true,
      unlocked: false,
      "live-locked": true,
    });
  });

  it("keeps history runnability and treats live-only rows as runnable", () => {
    const merged = mergeUserRecentConversations(
      [userHistory("blocked", "ws-1", 1, { runnable: false })],
      [userLive("blocked", "ws-1", 2), userLive("fresh", "ws-2", 3)],
    );
    expect(merged.find(({ id }) => id === "blocked")?.runnable).toBe(false);
    expect(merged.find(({ id }) => id === "fresh")?.runnable).toBe(true);
  });

  it("limits to twelve rows by default and honours an explicit limit", () => {
    const rows = Array.from({ length: 20 }, (_, index) => userHistory(`h${String(index).padStart(2, "0")}`, "ws-1", index));
    expect(mergeUserRecentConversations(rows, [])).toHaveLength(RECENT_CONVERSATION_LIMIT);
    expect(mergeUserRecentConversations(rows, [], 2).map(({ id }) => id)).toEqual(["h19", "h18"]);
  });
});

describe("userSummaryFromProjection", () => {
  it("synthesizes exactly the user summary keys, without host paths", () => {
    const projection = userLive("p", "ws-1", 42, {
      title: "Live title",
      createdAt: 7,
      status: "aborting",
      mutationLocked: true,
      messages: [{ entryId: "m1", role: "user", blocks: [{ type: "text", text: "hi" }], forkEligible: true }],
    });
    const summary = userSummaryFromProjection(projection);
    expect(summary).toStrictEqual({
      id: "p",
      workspaceId: "ws-1",
      title: "Live title",
      createdAt: 7,
      modifiedAt: 42,
      messageCount: 1,
      status: "streaming",
      runnable: true,
      mutationLocked: true,
    });
    expect(summary).not.toHaveProperty("cwd");
    expect(summary).not.toHaveProperty("sessionFile");
  });

  it("is used for live-only rows in the merged list", () => {
    const [row] = mergeUserRecentConversations([], [userLive("fresh", "ws-2", 3, { status: "aborting" })]);
    expect(row?.status).toBe("aborting");
    expect(row?.summary).toMatchObject({ id: "fresh", status: "streaming", mutationLocked: false });
    expect(Object.keys(row?.summary ?? {}).sort()).toEqual(
      ["createdAt", "id", "messageCount", "modifiedAt", "mutationLocked", "runnable", "status", "title", "workspaceId"],
    );
  });
});

describe("recentHistorySource", () => {
  it("uses only the selected workspace's history before the first Recent listing", () => {
    const selected = [history("a", "ws-1", 10)];
    const source = recentHistorySource(undefined, selected);
    expect(source).toEqual(selected);
    expect(source).not.toBe(selected);
    expect(recentHistorySource<ConversationSummary>(undefined, [])).toEqual([]);
  });

  it("adds the selected history to the listing, de-duplicated by id with the selected summary winning", () => {
    const listed = [history("a", "ws-1", 10, { title: "stale" }), history("b", "ws-2", 8)];
    const fresher = history("a", "ws-1", 12, { title: "fresh" });
    const source = recentHistorySource(listed, [fresher, history("c", "ws-1", 1)]);
    expect(source).toEqual([history("b", "ws-2", 8), fresher, history("c", "ws-1", 1)]);
    expect(listed).toEqual([history("a", "ws-1", 10, { title: "stale" }), history("b", "ws-2", 8)]);
  });

  it("keeps the listing when no workspace history is selected", () => {
    const listed = [userHistory("a", "ws-1", 10)];
    expect(recentHistorySource(listed, [])).toEqual(listed);
  });

  it("feeds a merge across several workspaces with live projections", () => {
    const listed = [
      history("a", "ws-1", 50),
      history("b", "ws-2", 40, { title: "listed b" }),
      history("c", "ws-3", 30),
      history("d", "ws-2", 20),
    ];
    const selected = [history("b", "ws-2", 45, { title: "selected b" }), history("old", "ws-2", 1)];
    const merged = mergeRecentConversations(
      recentHistorySource(listed, selected),
      [live("c", "ws-3", 60, { title: "live c", status: "streaming" }), live("new", "ws-4", 55)],
      4,
    );
    expect(merged.map(({ id, workspaceId, title, status, modifiedAt }) => [id, workspaceId, title, status, modifiedAt])).toEqual([
      ["c", "ws-3", "live c", "streaming", 60],
      ["new", "ws-4", "live new", "idle", 55],
      ["a", "ws-1", "history a", "closed", 50],
      ["b", "ws-2", "selected b", "closed", 45],
    ]);
    expect(merged.find((row) => row.id === "c")?.summary).toEqual(history("c", "ws-3", 30));

    const user = mergeUserRecentConversations(
      recentHistorySource([userHistory("x", "ws-1", 9), userHistory("y", "ws-2", 7)], [userHistory("z", "ws-3", 8)]),
      [userLive("w", "ws-4", 10)],
    );
    expect(user.map(({ id, workspaceId }) => [id, workspaceId])).toEqual([
      ["w", "ws-4"], ["x", "ws-1"], ["z", "ws-3"], ["y", "ws-2"],
    ]);
  });
});
