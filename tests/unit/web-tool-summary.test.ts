import { describe, expect, it } from "vitest";

import type { ToolCallBlock, ToolResultBlock } from "../../src/shared/protocol.js";
import {
  compactJson, lineCount, outputLines, toolArgsSummary, toolBadges,
} from "../../src/web/src/components/tool-summary.js";

const call = (toolName: string, args: unknown): ToolCallBlock => ({
  type: "tool-call", toolCallId: "call-1", toolName, arguments: args, status: "succeeded",
});
const result = (truncated: boolean): ToolResultBlock => ({
  type: "tool-result", toolCallId: "call-1", content: "ok", isError: false, truncated,
});

describe("toolArgsSummary", () => {
  it.each([
    ["bash", { command: "npm test" }, "npm test", true],
    ["bash", { command: "sleep 9", timeout: 5 }, "sleep 9", false],
    ["read", { path: "src/a.ts" }, "src/a.ts", true],
    ["read", { path: "src/a.ts", offset: 10, limit: 5 }, "src/a.ts", false],
    ["write", { path: "b.md", content: "x" }, "b.md", false],
    ["edit", { path: "c.ts", edits: [] }, "c.ts", false],
    ["ls", { path: "src" }, "src", true],
    ["grep", { pattern: "TODO", path: "src" }, "TODO in src", true],
    ["find", { pattern: "*.ts" }, "*.ts", true],
    ["grep", { pattern: "x", path: "src", ignoreCase: true }, "x in src", false],
    ["conversation_search", { query: "deploy notes" }, "deploy notes", true],
    ["conversation_read", { sessionId: "s1" }, "s1", true],
    ["conversation_read", { sessionId: "s1", aroundEntryId: "e9" }, "s1 @e9", true],
    ["web_fetch", { query: "weather" }, "weather", true],
    ["web_fetch", { query: "weather", count: 3 }, "weather", false],
    ["custom", { a: 1, b: "two" }, '{"a":1,"b":"two"}', true],
  ])("%s %j → %s", (tool, args, text, complete) => {
    expect(toolArgsSummary(tool, args)).toEqual({ text, complete });
  });

  it("falls through to the generic rule when the expected field is missing or not a string", () => {
    expect(toolArgsSummary("bash", { cmd: "ls" })).toEqual({ text: '{"cmd":"ls"}', complete: true });
    expect(toolArgsSummary("read", { path: 3, query: "q" })).toEqual({ text: "q", complete: false });
  });

  it("handles non-object args", () => {
    expect(toolArgsSummary("bash", undefined)).toEqual({ text: "", complete: true });
    expect(toolArgsSummary("bash", null)).toEqual({ text: "", complete: true });
    expect(toolArgsSummary("bash", "ls -la")).toEqual({ text: '"ls -la"', complete: true });
    expect(toolArgsSummary("x", 42)).toEqual({ text: "42", complete: true });
    expect(toolArgsSummary("x", [1, 2])).toEqual({ text: "[1,2]", complete: true });
  });

  it("collapses multi-line values to the first line", () => {
    expect(toolArgsSummary("bash", { command: "cd src\nnpm test\n" })).toEqual({ text: "cd src …", complete: false });
    expect(toolArgsSummary("bash", { command: "a\r\nb" }).text).toBe("a …");
  });

  it("truncates the fallback JSON at 120 characters", () => {
    const summary = toolArgsSummary("custom", { data: "x".repeat(200) });
    expect(summary.text).toHaveLength(120);
    expect(summary.text.endsWith("…")).toBe(true);
    expect(summary.complete).toBe(false);
  });
});

describe("compactJson", () => {
  it("returns short JSON unchanged and truncates long JSON to max", () => {
    expect(compactJson({ a: [1, 2] })).toBe('{"a":[1,2]}');
    expect(compactJson("x".repeat(118))).toHaveLength(120);
    expect(compactJson("abcdef", 4)).toBe('"ab…');
  });

  it("survives values JSON cannot encode", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(compactJson(circular)).toBe("[object Object]");
    expect(compactJson(undefined)).toBe("undefined");
  });
});

describe("lineCount", () => {
  it.each([["", 0], ["a", 1], ["a\nb", 2], ["a\n", 1], ["\n", 1], ["a\n\n", 2], ["a\nb\nc", 3]])(
    "%j → %d", (text, count) => expect(lineCount(text)).toBe(count),
  );
});

describe("toolBadges", () => {
  it("counts edits[] lines without subtracting common lines", () => {
    const edit = call("edit", { path: "a.ts", edits: [
      { oldText: "a\nb", newText: "a\nb\nc" },
      { oldText: "x\n", newText: "y" },
    ] });
    expect(toolBadges(edit, undefined)).toEqual([
      { kind: "added", label: "+4" }, { kind: "removed", label: "−3" },
    ]);
  });

  it("counts the legacy single edit shape", () => {
    expect(toolBadges(call("edit", { path: "a", oldText: "one", newText: "two\nthree" }), undefined)).toEqual([
      { kind: "added", label: "+2" }, { kind: "removed", label: "−1" },
    ]);
  });

  it("omits zero counts, e.g. a deletion with empty newText", () => {
    expect(toolBadges(call("edit", { path: "a", edits: [{ oldText: "gone\nalso", newText: "" }] }), undefined))
      .toEqual([{ kind: "removed", label: "−2" }]);
    expect(toolBadges(call("edit", { path: "a" }), undefined)).toEqual([]);
  });

  it("counts write content", () => {
    expect(toolBadges(call("write", { path: "a", content: "1\n2\n3\n" }), undefined))
      .toEqual([{ kind: "added", label: "+3" }]);
    expect(toolBadges(call("write", { path: "a", content: "" }), undefined)).toEqual([]);
  });

  it("adds truncated last, even without a call", () => {
    expect(toolBadges(call("write", { content: "x" }), result(true))).toEqual([
      { kind: "added", label: "+1" }, { kind: "truncated", label: "truncated" },
    ]);
    expect(toolBadges(undefined, result(true))).toEqual([{ kind: "truncated", label: "truncated" }]);
    expect(toolBadges(undefined, result(false))).toEqual([]);
    expect(toolBadges(call("bash", "nope"), result(false))).toEqual([]);
  });
});

describe("outputLines", () => {
  it("tints error-looking lines in normal output", () => {
    expect(outputLines("ok\nError: boom\nfailed: 2\nterrorist\n", false)).toEqual([
      { text: "ok", bad: false },
      { text: "Error: boom", bad: true },
      { text: "failed: 2", bad: true },
      { text: "terrorist", bad: false },
    ]);
  });

  it("marks every line bad for error results", () => {
    expect(outputLines("a\r\nb", true)).toEqual([{ text: "a", bad: true }, { text: "b", bad: true }]);
  });

  it("returns no lines for empty output", () => {
    expect(outputLines("", false)).toEqual([]);
  });
});
