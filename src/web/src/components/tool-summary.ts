import type { ToolCallBlock, ToolResultBlock } from "../../../shared/protocol.js";

export interface ToolArgsSummary {
  /** One-line summary shown in the rail row (mono, faint, ellipsis). Empty string when there is nothing useful. */
  readonly text: string;
  /** True when `text` already shows the arguments in full, so the expanded body omits the arguments `pre`. */
  readonly complete: boolean;
}

export type ToolBadge =
  | { readonly kind: "added"; readonly label: string }
  | { readonly kind: "removed"; readonly label: string }
  | { readonly kind: "truncated"; readonly label: "truncated" };

export interface OutputLine { readonly text: string; readonly bad: boolean }

type Args = Readonly<Record<string, unknown>>;

const PATH_TOOLS = new Set(["read", "write", "edit", "ls"]);
const SEARCH_TOOLS = new Set(["grep", "find"]);
const BAD_LINE = /\b(error|failed|fatal)\b/i;

function asObject(value: unknown): Args | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Args : undefined;
}

function str(args: Args, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

/** Only `keys` are present (ignoring keys whose value is undefined). */
function onlyKeys(args: Args, keys: readonly string[]): boolean {
  return Object.keys(args).every((key) => keys.includes(key) || args[key] === undefined);
}

/** First line of a value, with " …" when more lines follow. */
function firstLine(value: string): { text: string; multiline: boolean } {
  const index = value.indexOf("\n");
  if (index === -1) return { text: value, multiline: false };
  return { text: `${value.slice(0, index).replace(/\r$/, "")} …`, multiline: true };
}

function summary(args: Args, parts: readonly string[], keys: readonly string[]): ToolArgsSummary {
  let multiline = false;
  const text = parts.map((part) => {
    const line = firstLine(part);
    multiline ||= line.multiline;
    return line.text;
  }).join("");
  return { text, complete: !multiline && onlyKeys(args, keys) };
}

function specificSummary(toolName: string, args: Args): ToolArgsSummary | undefined {
  if (toolName === "bash") {
    const command = str(args, "command");
    return command === undefined ? undefined : summary(args, [command], ["command"]);
  }
  if (PATH_TOOLS.has(toolName)) {
    const path = str(args, "path");
    return path === undefined ? undefined : summary(args, [path], ["path"]);
  }
  if (SEARCH_TOOLS.has(toolName)) {
    const pattern = str(args, "pattern");
    if (pattern === undefined) return undefined;
    const path = str(args, "path");
    return summary(args, path === undefined ? [pattern] : [pattern, " in ", path], ["pattern", "path"]);
  }
  if (toolName === "conversation_search") {
    const query = str(args, "query");
    return query === undefined ? undefined : summary(args, [query], ["query"]);
  }
  if (toolName === "conversation_read") {
    const sessionId = str(args, "sessionId");
    if (sessionId === undefined) return undefined;
    const around = str(args, "aroundEntryId");
    return summary(args, around === undefined ? [sessionId] : [sessionId, " @", around], ["sessionId", "aroundEntryId"]);
  }
  return undefined;
}

export function toolArgsSummary(toolName: string, args: unknown): ToolArgsSummary {
  if (args === undefined || args === null) return { text: "", complete: true };
  const object = asObject(args);
  if (object !== undefined) {
    const specific = specificSummary(toolName, object);
    if (specific !== undefined) return specific;
    const query = str(object, "query");
    if (query !== undefined) return summary(object, [query], ["query"]);
  }
  const text = compactJson(args);
  return { text, complete: text === fullJson(args) };
}

/** Number of lines in a text: "" → 0, "a" → 1, "a\nb" → 2, "a\n" → 1 (a trailing newline does not add a line). */
export function lineCount(text: string): number {
  if (text === "") return 0;
  let count = 1;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) count += 1;
  return text.endsWith("\n") ? count - 1 : count;
}

function editCounts(args: Args): { added: number; removed: number } {
  const edits = Array.isArray(args.edits) ? args.edits : [args];
  let added = 0;
  let removed = 0;
  for (const edit of edits) {
    const object = asObject(edit);
    if (object === undefined) continue;
    added += lineCount(str(object, "newText") ?? "");
    removed += lineCount(str(object, "oldText") ?? "");
  }
  return { added, removed };
}

export function toolBadges(call: ToolCallBlock | undefined, result: ToolResultBlock | undefined): ToolBadge[] {
  const badges: ToolBadge[] = [];
  const args = call === undefined ? undefined : asObject(call.arguments);
  if (call !== undefined && args !== undefined) {
    if (call.toolName === "edit") {
      const { added, removed } = editCounts(args);
      if (added > 0) badges.push({ kind: "added", label: `+${added}` });
      if (removed > 0) badges.push({ kind: "removed", label: `−${removed}` });
    } else if (call.toolName === "write") {
      const added = lineCount(str(args, "content") ?? "");
      if (added > 0) badges.push({ kind: "added", label: `+${added}` });
    }
  }
  if (result?.truncated === true) badges.push({ kind: "truncated", label: "truncated" });
  return badges;
}

/**
 * Splits tool output into lines for the expanded body. When `isError`, every line is bad. Otherwise a line is bad
 * when it matches /\b(error|failed|fatal)\b/i (a tint hint only).
 */
export function outputLines(content: string, isError: boolean): OutputLine[] {
  if (content === "") return [];
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((text) => ({ text, bad: isError || BAD_LINE.test(text) }));
}

function fullJson(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

/** Compact JSON of a value, truncated to `max` (default 120) characters with a trailing "…". */
export function compactJson(value: unknown, max = 120): string {
  const json = fullJson(value);
  return json.length <= max ? json : `${json.slice(0, Math.max(0, max - 1))}…`;
}
