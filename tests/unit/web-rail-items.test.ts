import { describe, expect, it } from "vitest";

import type {
  AssistantContentBlock,
  AssistantMessage,
  NormalizedMessage,
  QueueState,
  StatusNotice,
  ToolCallBlock,
  ToolResultBlock,
  Usage,
  UserMessage,
} from "../../src/shared/protocol.js";
import type { PositionedStatusNotice } from "../../src/web/src/api/state.js";
import {
  buildRailItems,
  groupRailItems,
  runStop,
  sumUsage,
  type AssistantTextRailItem,
  type RailItem,
  type RunMetaRailItem,
  type ToolRailItem,
} from "../../src/web/src/components/rail-items.js";

const EMPTY_QUEUE: QueueState = { steering: [], followUp: [] };

function user(entryId: string, timestamp?: number): UserMessage {
  return {
    entryId, role: "user", blocks: [{ type: "text", text: `${entryId} says hi` }], forkEligible: true,
    ...(timestamp === undefined ? {} : { timestamp }),
  };
}
function assistant(
  entryId: string,
  blocks: AssistantContentBlock[],
  extra: Partial<Omit<AssistantMessage, "entryId" | "role" | "blocks">> = {},
): AssistantMessage {
  return { entryId, role: "assistant", blocks, ...extra };
}
const text = (value: string) => ({ type: "text" as const, text: value });
const image = { type: "image" as const, image: { mimeType: "image/png" as const, url: "/img/1.png" } };
const thinking = (value: string) => ({ type: "thinking" as const, text: value });
const call = (id: string, toolName = "bash"): ToolCallBlock =>
  ({ type: "tool-call", toolCallId: id, toolName, arguments: { command: "ls" }, status: "succeeded" });
const result = (id: string): ToolResultBlock =>
  ({ type: "tool-result", toolCallId: id, content: "ok", isError: false, truncated: false });
const notice = (message: string): StatusNotice => ({ kind: "runtime", level: "info", message });
const at = (afterMessageCount: number, message: string): PositionedStatusNotice =>
  ({ notice: notice(message), afterMessageCount });

function build(
  messages: NormalizedMessage[],
  { notices = [], queue = EMPTY_QUEUE, streaming = false }:
    { notices?: PositionedStatusNotice[]; queue?: QueueState; streaming?: boolean } = {},
): RailItem[] {
  return buildRailItems(messages, notices, queue, streaming);
}
/** Compact `kind@entryId` (or `kind:detail`) summary of a rail. */
function shape(items: readonly RailItem[]): string[] {
  return items.map((item) => {
    switch (item.kind) {
      case "notice": return `notice:${item.notice.message}`;
      case "working": return "working";
      case "queued": return `queued:${item.mode}:${item.prompt.text}`;
      default: return `${item.kind}@${item.entryId}`;
    }
  });
}
const texts = (items: readonly RailItem[]) =>
  items.filter((item): item is AssistantTextRailItem => item.kind === "assistant-text");
const metas = (items: readonly RailItem[]) =>
  items.filter((item): item is RunMetaRailItem => item.kind === "run-meta");

describe("runStop", () => {
  it("maps stop reasons to label and tone", () => {
    expect(runStop("stop")).toEqual({ label: "Completed", tone: "ok" });
    expect(runStop("length")).toEqual({ label: "Token limit reached", tone: "warn" });
    expect(runStop("aborted")).toEqual({ label: "Aborted", tone: "warn" });
    expect(runStop("error")).toEqual({ label: "Error", tone: "error" });
    expect(runStop("unknown")).toEqual({ label: "Unknown", tone: "neutral" });
  });

  it("never shows tool-use or a missing reason as a final state", () => {
    expect(runStop("tool-use")).toBeNull();
    expect(runStop(undefined)).toBeNull();
  });
});

describe("sumUsage", () => {
  it("returns null when no message reported usage", () => {
    expect(sumUsage([])).toBeNull();
    expect(sumUsage([assistant("a", [])])).toBeNull();
  });

  it("sums required fields and keeps optional fields only when reported", () => {
    const a = assistant("a", [], { usage: { inputTokens: 10, outputTokens: 2 } });
    const b = assistant("b", []);
    const c = assistant("c", [], { usage: { inputTokens: 5, outputTokens: 3, cacheReadTokens: 7 } });
    expect(sumUsage([a, b, c])).toEqual({ inputTokens: 15, outputTokens: 5, cacheReadTokens: 7 });
    expect(sumUsage([a, a])).toEqual({ inputTokens: 20, outputTokens: 4 });
  });

  it("sums cache write and cost", () => {
    const usage: Usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 3, totalCost: 0.25 };
    expect(sumUsage([assistant("a", [], { usage }), assistant("b", [], { usage: { inputTokens: 1, outputTokens: 1, totalCost: 0.5 } })]))
      .toEqual({ inputTokens: 2, outputTokens: 2, cacheReadTokens: 2, cacheWriteTokens: 3, totalCost: 0.75 });
  });

  it("does not mutate the input usage", () => {
    const usage: Usage = { inputTokens: 1, outputTokens: 1 };
    sumUsage([assistant("a", [], { usage }), assistant("b", [], { usage })]);
    expect(usage).toEqual({ inputTokens: 1, outputTokens: 1 });
  });
});

describe("buildRailItems", () => {
  it("returns an empty rail for empty input", () => {
    expect(build([])).toEqual([]);
    expect(build([], { streaming: true })).toEqual([]);
  });

  it("renders a user message as one user item and keeps message order", () => {
    const u1 = user("u1", 1000);
    const items = build([u1, assistant("a1", [text("hi")]), user("u2"), assistant("a2", [text("yo")])]);
    expect(shape(items)).toEqual(["user@u1", "assistant-text@a1", "user@u2", "assistant-text@a2"]);
    expect(items[0]).toMatchObject({ kind: "user", role: "user", entryId: "u1", message: u1 });
  });

  it("splits an assistant message into thinking, text segments and tools", () => {
    const blocks: AssistantContentBlock[] = [thinking("hmm"), text("a"), image, call("t1"), text("b")];
    const items = build([user("u"), assistant("a", blocks)]);
    expect(shape(items)).toEqual([
      "user@u", "thinking@a", "assistant-text@a", "tool@a", "assistant-text@a",
    ]);
    expect(items[1]).toMatchObject({ kind: "thinking", role: "assistant", text: "hmm" });
    const [first, second] = texts(items);
    expect(first!.blocks).toEqual([text("a"), image]);
    expect(second!.blocks).toEqual([text("b")]);
    expect(items[3]).toMatchObject({ kind: "tool", call: blocks[3], result: undefined });
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });

  it("gives only the first text segment of each run the header and its own timestamp", () => {
    const items = build([
      assistant("a0", [text("before any user")], { timestamp: 5 }),
      user("u1", 10),
      assistant("a1", [thinking("t"), call("c1")], { timestamp: 20 }),
      assistant("a2", [text("one"), call("c2"), text("two")], { timestamp: 30 }),
      assistant("a3", [text("three")], { timestamp: 40 }),
      user("u2", 50),
      assistant("a4", [text("four")], { timestamp: 60 }),
    ]);
    expect(texts(items).map(({ entryId, header, timestamp }) => ({ entryId, header, timestamp }))).toEqual([
      { entryId: "a0", header: true, timestamp: 5 },
      { entryId: "a2", header: true, timestamp: 30 },
      { entryId: "a2", header: false, timestamp: undefined },
      { entryId: "a3", header: false, timestamp: undefined },
      { entryId: "a4", header: true, timestamp: 60 },
    ]);
  });

  describe("tool results", () => {
    it("folds a linked result message into its call", () => {
      const items = build([
        user("u"),
        assistant("a1", [call("c1")]),
        assistant("r1", [result("c1")]),
        assistant("a2", [text("done")], { stopReason: "stop" }),
      ]);
      expect(shape(items)).toEqual(["user@u", "tool@a1", "assistant-text@a2", "run-meta@a2"]);
      expect((items[1] as ToolRailItem).result).toEqual(result("c1"));
    });

    it("renders an orphan result with no call", () => {
      const items = build([user("u"), assistant("r", [result("gone")])]);
      expect(shape(items)).toEqual(["user@u", "tool@r"]);
      expect(items[1]).toMatchObject({ kind: "tool", call: undefined, result: result("gone") });
    });
  });

  it("adds an error item after the message content", () => {
    const items = build([
      user("u"),
      assistant("a", [text("partial")], { error: { code: "model_failed", message: "boom" }, stopReason: "error" }),
    ]);
    expect(shape(items)).toEqual(["user@u", "assistant-text@a", "error@a", "run-meta@a"]);
    expect(items[2]).toMatchObject({ kind: "error", role: "assistant", message: "boom" });
  });

  describe("run metadata", () => {
    it("adds one run-meta per finished run, owned by its last message, with summed usage", () => {
      const items = build([
        user("u1"),
        assistant("a1", [call("c1")], { stopReason: "tool-use", usage: { inputTokens: 100, outputTokens: 10 } }),
        assistant("a2", [text("x")], {
          stopReason: "stop", usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 900, totalCost: 0.01 },
        }),
        user("u2"),
        assistant("a3", [text("y")], { stopReason: "length", usage: { inputTokens: 1, outputTokens: 1 } }),
      ]);
      expect(shape(items)).toEqual([
        "user@u1", "tool@a1", "assistant-text@a2", "run-meta@a2", "user@u2", "assistant-text@a3", "run-meta@a3",
      ]);
      const [first, second] = metas(items);
      expect(first).toMatchObject({
        role: "assistant",
        stop: { label: "Completed", tone: "ok" },
        usage: { inputTokens: 150, outputTokens: 15, cacheReadTokens: 900, totalCost: 0.01 },
      });
      expect(first!.usage).not.toHaveProperty("cacheWriteTokens");
      expect(second).toMatchObject({ stop: { label: "Token limit reached", tone: "warn" }, usage: { inputTokens: 1, outputTokens: 1 } });
      expect(second!.usage).toEqual({ inputTokens: 1, outputTokens: 1 });
    });

    it("takes the stop from the final message; tool-use or missing gives null", () => {
      const usage = { inputTokens: 1, outputTokens: 1 };
      const toolUse = build([user("u"), assistant("a1", [text("x")], { stopReason: "stop" }), assistant("a2", [call("c")], { stopReason: "tool-use", usage })]);
      expect(metas(toolUse)).toMatchObject([{ entryId: "a2", stop: null, usage }]);
      const missing = build([user("u"), assistant("a", [text("x")], { usage })]);
      expect(metas(missing)).toMatchObject([{ entryId: "a", stop: null, usage }]);
    });

    it("has no usage when none was reported", () => {
      const items = build([user("u"), assistant("a", [text("x")], { stopReason: "aborted" })]);
      expect(metas(items)).toEqual([expect.objectContaining({ stop: { label: "Aborted", tone: "warn" }, usage: null })]);
    });

    it("is omitted when there is neither stop nor usage", () => {
      const items = build([user("u"), assistant("a", [text("x")], { stopReason: "tool-use" }), assistant("b", [text("y")])]);
      expect(metas(items)).toEqual([]);
    });

    it("makes a run's last linked-result-only message visible", () => {
      const items = build([
        user("u"),
        assistant("a", [call("c")], { usage: { inputTokens: 1, outputTokens: 1 } }),
        assistant("r", [result("c")], { stopReason: "aborted" }),
      ]);
      expect(shape(items)).toEqual(["user@u", "tool@a", "run-meta@r"]);
    });
  });

  describe("streaming", () => {
    it("marks the streaming run's header working and its final text with a caret, with no run-meta", () => {
      const items = build([
        user("u1"),
        assistant("a1", [text("old")], { stopReason: "stop" }),
        user("u2"),
        assistant("a2", [text("first"), call("c")], { stopReason: "tool-use", usage: { inputTokens: 1, outputTokens: 1 } }),
        assistant("a3", [text("streamed")]),
      ], { streaming: true });
      expect(shape(items)).toEqual([
        "user@u1", "assistant-text@a1", "run-meta@a1", "user@u2", "assistant-text@a2", "tool@a2", "assistant-text@a3",
      ]);
      expect(texts(items).map(({ working, caret }) => ({ working, caret }))).toEqual([
        { working: false, caret: false },
        { working: true, caret: false },
        { working: false, caret: true },
      ]);
    });

    it("puts no caret on a final non-text item", () => {
      const items = build([user("u"), assistant("a", [text("x"), call("c")])], { streaming: true });
      expect(shape(items)).toEqual(["user@u", "assistant-text@a", "tool@a"]);
      expect(texts(items)[0]).toMatchObject({ working: true, caret: false });
    });

    it("appends a working item before the queue when the last message is a user message", () => {
      const queue: QueueState = { steering: [{ text: "s", imageCount: 0 }], followUp: [] };
      const items = build([user("u1"), assistant("a", [text("x")], { stopReason: "stop" }), user("u2")], { streaming: true, queue });
      expect(shape(items)).toEqual(["user@u1", "assistant-text@a", "run-meta@a", "user@u2", "working", "queued:steering:s"]);
    });

    it("appends a working item when the streaming run has no text yet", () => {
      const items = build([user("u"), assistant("a", [thinking("t"), call("c")])], { streaming: true });
      expect(shape(items)).toEqual(["user@u", "thinking@a", "tool@a", "working"]);
    });

    it("adds no working item or caret when not streaming", () => {
      const items = build([user("u"), assistant("a", [thinking("t")]), user("u2")]);
      expect(items.some((item) => item.kind === "working")).toBe(false);
      const finished = build([user("u"), assistant("a", [text("x")])]);
      expect(texts(finished)[0]).toMatchObject({ working: false, caret: false });
    });
  });

  describe("notices", () => {
    const messages = [
      user("u1"),
      assistant("a1", [call("c")]),
      assistant("r1", [result("c")]),
      assistant("a2", [text("x")], { stopReason: "stop" }),
    ];

    it("anchors after the last visible message below afterMessageCount", () => {
      const items = build(messages, { notices: [at(0, "first"), at(1, "after-user"), at(4, "end")] });
      expect(shape(items)).toEqual([
        "notice:first", "user@u1", "notice:after-user", "tool@a1", "assistant-text@a2", "run-meta@a2", "notice:end",
      ]);
    });

    it("skips invisible messages when anchoring", () => {
      // r1 (index 2) has no items, so a notice received after it anchors to a1.
      const items = build(messages, { notices: [at(3, "after-result")] });
      expect(shape(items)).toEqual([
        "user@u1", "tool@a1", "notice:after-result", "assistant-text@a2", "run-meta@a2",
      ]);
    });

    it("keeps the order of several notices at one anchor", () => {
      const items = build(messages, { notices: [at(1, "one"), at(1, "two"), at(0, "zero"), at(1, "three")] });
      expect(shape(items).slice(0, 5)).toEqual(["notice:zero", "user@u1", "notice:one", "notice:two", "notice:three"]);
    });
  });

  it("puts steering then follow-up queued items at the very end", () => {
    const queue: QueueState = {
      steering: [{ text: "s1", imageCount: 0 }, { text: "s2", imageCount: 1 }],
      followUp: [{ text: "f1", imageCount: 0 }],
    };
    const items = build([user("u"), assistant("a", [text("x")])], { streaming: true, queue, notices: [at(2, "n")] });
    expect(shape(items)).toEqual([
      "user@u", "assistant-text@a", "notice:n", "queued:steering:s1", "queued:steering:s2", "queued:follow-up:f1",
    ]);
    expect(items.at(-2)).toMatchObject({ kind: "queued", prompt: queue.steering[1], mode: "steering" });
  });
});

describe("groupRailItems", () => {
  it("groups contiguous items of one message and keeps other items standalone", () => {
    const items = build(
      [user("u"), assistant("a", [thinking("t"), text("x"), call("c")]), assistant("b", [text("y")])],
      { streaming: true, notices: [at(1, "n")], queue: { steering: [], followUp: [{ text: "f", imageCount: 0 }] } },
    );
    const groups = groupRailItems(items);
    expect(groups.map((group) =>
      group.kind === "message"
        ? { kind: "message", role: group.role, entryId: group.entryId, items: group.items.map((item) => item.kind) }
        : { kind: "item", item: group.item.kind })).toEqual([
      { kind: "message", role: "user", entryId: "u", items: ["user"] },
      { kind: "item", item: "notice" },
      { kind: "message", role: "assistant", entryId: "a", items: ["thinking", "assistant-text", "tool"] },
      { kind: "message", role: "assistant", entryId: "b", items: ["assistant-text"] },
      { kind: "item", item: "queued" },
    ]);
  });

  it("keeps a working item standalone and returns [] for no items", () => {
    expect(groupRailItems([])).toEqual([]);
    const groups = groupRailItems(build([user("u")], { streaming: true }));
    expect(groups.map((group) => group.kind)).toEqual(["message", "item"]);
  });
});
