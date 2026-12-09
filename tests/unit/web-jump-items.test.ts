import { describe, expect, it } from "vitest";

import type { ConversationSummary } from "../../src/shared/protocol.js";
import {
  JUMP_CONVERSATION_LIMIT,
  buildJumpGroups,
  fuzzyMatch,
  highlightParts,
  type JumpInput,
  type JumpSectionEntry,
} from "../../src/web/src/components/jump-items.js";
import type { RecentConversation } from "../../src/web/src/components/recent-conversations.js";

function conversation(
  id: string,
  title: string,
  overrides: Partial<RecentConversation> = {},
): RecentConversation {
  const workspaceId = overrides.workspaceId ?? "ws-1";
  const summary: ConversationSummary = {
    id,
    workspaceId,
    sessionFile: `/sessions/${id}.jsonl`,
    title,
    cwd: `/work/${workspaceId}`,
    modifiedAt: 1_000,
    messageCount: 1,
    status: "closed",
    runnable: overrides.runnable ?? true,
  };
  return {
    id,
    workspaceId,
    title,
    status: "closed",
    modifiedAt: 1_000,
    scheduledJob: false,
    runnable: true,
    summary,
    ...overrides,
  };
}

const sections: JumpSectionEntry[] = [
  { id: "conversations", label: "Conversations" },
  { id: "jobs", label: "Jobs" },
  { id: "search", label: "Search" },
];

const workspaces = [
  { id: "ws-1", name: "Alpha" },
  { id: "ws-2", name: "Beta project" },
];

function groups(overrides: Partial<JumpInput<ConversationSummary>> = {}) {
  return buildJumpGroups<ConversationSummary>({
    query: "",
    conversations: [],
    workspaces: [],
    sections: [],
    searchEnabled: false,
    ...overrides,
  });
}

function score(query: string, text: string): number {
  const match = fuzzyMatch(query, text);
  expect(match, `${query} in ${text}`).not.toBeNull();
  return match!.score;
}

describe("fuzzyMatch", () => {
  it("matches everything with score 0 for an empty or blank query", () => {
    expect(fuzzyMatch("", "Anything")).toEqual({ score: 0, ranges: [] });
    expect(fuzzyMatch("   \t", "Anything")).toEqual({ score: 0, ranges: [] });
    expect(fuzzyMatch("", "")).toEqual({ score: 0, ranges: [] });
  });

  it("is case-insensitive in both directions", () => {
    expect(fuzzyMatch("DEPLOY", "deploy notes")?.ranges).toEqual([[0, 6]]);
    expect(fuzzyMatch("deploy", "DEPLOY Notes")?.ranges).toEqual([[0, 6]]);
    expect(score("DePlOy", "deploy")).toBe(score("deploy", "DEPLOY"));
  });

  it("ranks prefix over word start over substring over subsequence", () => {
    const prefix = score("ab", "abc");
    const wordStart = score("ab", "x abc");
    const substring = score("ab", "xabc");
    const subsequence = score("ab", "axxb");
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(subsequence);
    expect(subsequence).toBeLessThan(2_000);
  });

  it("prefers shorter texts for prefixes and earlier positions within a tier", () => {
    expect(score("ab", "abc")).toBeGreaterThan(score("ab", "abcdef"));
    expect(score("ab", "x abc")).toBeGreaterThan(score("ab", "xxx abc"));
    expect(score("ab", "xabc")).toBeGreaterThan(score("ab", "xxxabc"));
  });

  it("prefers a word-start occurrence over an earlier mid-word one", () => {
    expect(fuzzyMatch("bar", "rebar bar")).toEqual({ score: 3_000 - 6, ranges: [[6, 9]] });
  });

  it("treats camelCase humps and punctuation as word starts", () => {
    expect(fuzzyMatch("bar", "fooBar")).toEqual({ score: 3_000 - 3, ranges: [[3, 6]] });
    expect(fuzzyMatch("bar", "foo-bar")).toEqual({ score: 3_000 - 4, ranges: [[4, 7]] });
    expect(fuzzyMatch("bar", "foo_bar")).toEqual({ score: 3_000 - 4, ranges: [[4, 7]] });
    expect(fuzzyMatch("bar", "foo/bar")).toEqual({ score: 3_000 - 4, ranges: [[4, 7]] });
    // Upper case after upper case is not a hump; digits are word characters.
    expect(fuzzyMatch("bar", "FOOBAR")?.score).toBe(2_000 - 3);
    expect(fuzzyMatch("bar", "1bar")?.score).toBe(2_000 - 1);
  });

  it("matches in-order subsequences with merged ranges", () => {
    const match = fuzzyMatch("dpn", "deploy plan");
    expect(match).not.toBeNull();
    expect(match!.score).toBeLessThan(2_000);
    expect(match!.ranges).toEqual([[0, 1], [7, 8], [10, 11]]);
    expect(fuzzyMatch("gcf", "git config")?.ranges).toEqual([[0, 1], [4, 5], [7, 8]]);
    // Consecutive characters merge into one range.
    expect(fuzzyMatch("gcon", "git config")?.ranges).toEqual([[0, 1], [4, 7]]);
    expect(fuzzyMatch("cfg", "config")?.ranges).toEqual([[0, 1], [3, 4], [5, 6]]);
  });

  it("prefers word starts for subsequences when that scores better", () => {
    // Plain greedy would take the "o" in "fo"; jumping to "Open" scores better.
    expect(fuzzyMatch("fo", "fxo Open")?.ranges).toEqual([[0, 1], [4, 5]]);
  });

  it("returns null when the characters are missing or out of order", () => {
    expect(fuzzyMatch("xyz", "deploy plan")).toBeNull();
    expect(fuzzyMatch("ba", "ab")).toBeNull();
    expect(fuzzyMatch("aa", "a")).toBeNull();
    expect(fuzzyMatch("a", "")).toBeNull();
  });

  it("falls back to plain greedy when jumping to a word start would strand later characters", () => {
    expect(fuzzyMatch("ad", "xabd Ab")?.ranges).toEqual([[1, 2], [3, 4]]);
  });

  it("matches multi-word queries as a phrase or as separate words in any order", () => {
    const phrase = fuzzyMatch("deploy plan", "deploy plan");
    expect(phrase).toEqual({ score: 4_000 - 11, ranges: [[0, 11]] });

    const reversed = fuzzyMatch("plan deploy", "deploy plan");
    expect(reversed).not.toBeNull();
    expect(reversed!.ranges).toEqual([[0, 6], [7, 11]]);
    // The weakest word (plan, word start at 7) minus a tier.
    expect(reversed!.score).toBe(3_000 - 7 - 1_000);
    expect(phrase!.score).toBeGreaterThan(reversed!.score);

    expect(score("deploy plan", "my deploy plan")).toBeGreaterThan(score("plan deploy", "my deploy plan"));
    expect(fuzzyMatch("plan missing", "deploy plan")).toBeNull();
  });

  it("normalises surrounding and repeated whitespace", () => {
    expect(fuzzyMatch("  deploy   plan ", "deploy plan")).toEqual(fuzzyMatch("deploy plan", "deploy plan"));
    expect(fuzzyMatch(" plan\t", "deploy plan")).toEqual(fuzzyMatch("plan", "deploy plan"));
    expect(fuzzyMatch("plan \n deploy", "deploy plan")).toEqual(fuzzyMatch("plan deploy", "deploy plan"));
  });

  it("merges overlapping and adjacent word ranges", () => {
    expect(fuzzyMatch("fo oo", "food")?.ranges).toEqual([[0, 3]]);
    expect(fuzzyMatch("bar foo", "foobar")?.ranges).toEqual([[0, 6]]);
  });

  it("keeps ranges aligned when lower-casing would change the text length", () => {
    // "İ".toLowerCase() is two code units; ranges must still index the original title.
    expect(fuzzyMatch("plan", "İstanbul plan")).toEqual({ score: 3_000 - 9, ranges: [[9, 13]] });
    expect(fuzzyMatch("stan", "İstanbul")?.ranges).toEqual([[1, 5]]);
  });
});

describe("highlightParts", () => {
  it("returns plain text when nothing matched", () => {
    expect(highlightParts("Alpha", [])).toEqual([{ text: "Alpha", match: false }]);
    expect(highlightParts("", [])).toEqual([]);
  });

  it("marks matches at the start, end and middle", () => {
    expect(highlightParts("Alpha", [[0, 2]])).toEqual([
      { text: "Al", match: true },
      { text: "pha", match: false },
    ]);
    expect(highlightParts("Alpha", [[3, 5]])).toEqual([
      { text: "Alp", match: false },
      { text: "ha", match: true },
    ]);
    expect(highlightParts("Alpha", [[1, 3]])).toEqual([
      { text: "A", match: false },
      { text: "lp", match: true },
      { text: "ha", match: false },
    ]);
    expect(highlightParts("Alpha", [[0, 5]])).toEqual([{ text: "Alpha", match: true }]);
  });

  it("merges overlapping, adjacent and unsorted ranges", () => {
    expect(highlightParts("abcdefg", [[1, 3], [2, 4]])).toEqual([
      { text: "a", match: false },
      { text: "bcd", match: true },
      { text: "efg", match: false },
    ]);
    expect(highlightParts("abcdefg", [[1, 2], [2, 3]])).toEqual([
      { text: "a", match: false },
      { text: "bc", match: true },
      { text: "defg", match: false },
    ]);
    expect(highlightParts("abcdefg", [[5, 6], [0, 1]])).toEqual([
      { text: "a", match: true },
      { text: "bcde", match: false },
      { text: "f", match: true },
      { text: "g", match: false },
    ]);
  });
});

describe("buildJumpGroups", () => {
  it("returns no groups when everything is empty", () => {
    expect(groups()).toEqual([]);
    expect(groups({ query: "x" })).toEqual([]);
  });

  it("orders groups Recent, Workspaces, Go to, Search", () => {
    const result = groups({
      query: "a",
      conversations: [conversation("c1", "Alpha notes")],
      workspaces,
      sections,
      searchEnabled: true,
    });
    expect(result.map((group) => [group.id, group.label])).toEqual([
      ["recent", "Recent"],
      ["workspaces", "Workspaces"],
      ["sections", "Go to"],
      ["search", "Search"],
    ]);
  });

  it("omits groups with no matches", () => {
    const result = groups({
      query: "beta",
      conversations: [conversation("c1", "Alpha notes")],
      workspaces,
      sections,
    });
    expect(result.map((group) => group.id)).toEqual(["workspaces"]);
    expect(groups({ query: "", workspaces, sections }).map((group) => group.id)).toEqual(["workspaces", "sections"]);
  });

  it("builds option ids, kinds and labels", () => {
    const c1 = conversation("c1", "Deploy", { workspaceId: "ws-2" });
    const result = groups({ conversations: [c1], workspaces, sections: sections.slice(0, 1), searchEnabled: true, query: "" });
    expect(result.flatMap((group) => group.options.map((option) => [option.kind, option.id, option.label]))).toEqual([
      ["conversation", "conversation-ws-2-c1", "Deploy"],
      ["workspace", "workspace-ws-1", "Alpha"],
      ["workspace", "workspace-ws-2", "Beta project"],
      ["section", "section-conversations", "Conversations"],
    ]);
    const [recent, matchedWorkspaces, matchedSections] = result;
    expect(recent!.options[0]).toMatchObject({ kind: "conversation", conversation: c1, ranges: [] });
    expect(matchedWorkspaces!.options[0]).toMatchObject({ kind: "workspace", workspace: workspaces[0] });
    expect(matchedSections!.options[0]).toMatchObject({ kind: "section", section: "conversations" });
  });

  it("drops non-runnable conversations", () => {
    const result = groups({
      conversations: [conversation("c1", "Runnable"), conversation("c2", "Stale", { runnable: false })],
    });
    expect(result[0]!.options.map((option) => option.id)).toEqual(["conversation-ws-1-c1"]);
    expect(groups({ conversations: [conversation("c2", "Stale", { runnable: false })] })).toEqual([]);
  });

  it("limits conversation options, to 8 by default, after ranking", () => {
    const many = Array.from({ length: 12 }, (_, index) => conversation(`c${index}`, `Chat ${index}`));
    expect(JUMP_CONVERSATION_LIMIT).toBe(8);
    expect(groups({ conversations: many })[0]!.options).toHaveLength(8);
    expect(groups({ conversations: many, conversationLimit: 3 })[0]!.options.map((option) => option.label))
      .toEqual(["Chat 0", "Chat 1", "Chat 2"]);

    // Ranking happens before the slice: the best match survives even when it is oldest.
    const ranked = [...many, conversation("best", "Deploy")];
    expect(groups({ query: "deploy", conversations: ranked, conversationLimit: 1 })[0]!.options[0]!.label).toBe("Deploy");
    expect(groups({ conversations: many, conversationLimit: 0 })).toEqual([]);
  });

  it("ranks conversations by score and keeps recency order for ties", () => {
    const result = groups({
      query: "plan",
      conversations: [
        conversation("c1", "My plan"),
        conversation("c2", "Plan B"),
        conversation("c3", "Nothing"),
        conversation("c4", "Plan A"),
        conversation("c5", "explanation"),
      ],
    });
    expect(result[0]!.options.map((option) => option.label)).toEqual(["Plan B", "Plan A", "My plan", "explanation"]);
    expect(result[0]!.options[0]!.ranges).toEqual([[0, 4]]);
  });

  it("labels blank titles Untitled conversation and matches against that label", () => {
    const result = groups({ conversations: [conversation("c1", ""), conversation("c2", "   ")] });
    expect(result[0]!.options.map((option) => option.label)).toEqual(["Untitled conversation", "Untitled conversation"]);
    expect(groups({ query: "untitled", conversations: [conversation("c1", " ")] })[0]!.options[0]!.ranges).toEqual([[0, 8]]);
    expect(groups({ query: "  padded", conversations: [conversation("c1", "  Padded  ")] })[0]!.options[0]!.label).toBe("Padded");
  });

  it("filters and ranks workspaces and sections", () => {
    const result = groups({
      query: "jo",
      workspaces: [{ id: "w1", name: "Major" }, { id: "w2", name: "Jobsite" }, { id: "w3", name: "Other" }],
      sections,
    });
    expect(result.map((group) => [group.id, group.options.map((option) => option.label)])).toEqual([
      ["workspaces", ["Jobsite", "Major"]],
      ["sections", ["Jobs"]],
    ]);
    expect(result[1]!.options[0]!.ranges).toEqual([[0, 2]]);
  });

  it("offers Search last only when enabled and the trimmed query is not empty", () => {
    expect(groups({ query: "deploy", searchEnabled: false })).toEqual([]);
    expect(groups({ query: "   ", searchEnabled: true })).toEqual([]);
    expect(groups({ query: "", searchEnabled: true })).toEqual([]);

    const result = groups({ query: "  deploy  plan ", searchEnabled: true, sections, workspaces });
    const search = result.at(-1)!;
    expect(search).toEqual({
      id: "search",
      label: "Search",
      options: [{ kind: "search", id: "search-messages", label: "Search messages for “deploy  plan”", ranges: [], query: "deploy  plan" }],
    });
    // Shown even when nothing else matches.
    expect(groups({ query: "zzz", searchEnabled: true, sections, workspaces }).map((group) => group.id)).toEqual(["search"]);
  });
});
