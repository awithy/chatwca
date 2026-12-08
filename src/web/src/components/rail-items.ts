import type {
  AssistantMessage,
  ImageBlock,
  NormalizedMessage,
  QueuedPrompt,
  QueueState,
  StatusNotice,
  TextBlock,
  ToolCallBlock,
  ToolResultBlock,
  Usage,
  UserMessage,
} from "../../../shared/protocol.js";
import type { PositionedStatusNotice } from "../api/state.js";

/**
 * The rail timeline (design doc §6.5) flattens normalized messages into one ordered list of
 * rail items. Message-owned items carry their `entryId` and `role`, so the renderer can wrap
 * the contiguous items of one message in its `article.chat-message`.
 */

export type StopTone = "ok" | "warn" | "error" | "neutral";

export interface RunStop {
  readonly label: string;
  readonly tone: StopTone;
}

interface MessageOwned {
  readonly key: string;
  readonly entryId: string;
  readonly role: NormalizedMessage["role"];
}

export interface UserRailItem extends MessageOwned {
  readonly kind: "user";
  readonly role: "user";
  readonly message: UserMessage;
}

export interface AssistantTextRailItem extends MessageOwned {
  readonly kind: "assistant-text";
  readonly role: "assistant";
  readonly blocks: readonly (TextBlock | ImageBlock)[];
  /** First text segment of a run: shows the `Pi` header and the time gutter. */
  readonly header: boolean;
  /** Gutter time; only set when `header` is true. */
  readonly timestamp: number | undefined;
  /** Header of a streaming run: shows the `Working…` tag. */
  readonly working: boolean;
  /** Final item of a streaming run: shows the blinking caret. */
  readonly caret: boolean;
}

export interface ThinkingRailItem extends MessageOwned {
  readonly kind: "thinking";
  readonly role: "assistant";
  readonly text: string;
}

export interface ToolRailItem extends MessageOwned {
  readonly kind: "tool";
  readonly role: "assistant";
  /** Undefined for an orphan result whose call is not on the loaded branch. */
  readonly call: ToolCallBlock | undefined;
  readonly result: ToolResultBlock | undefined;
}

export interface ErrorRailItem extends MessageOwned {
  readonly kind: "error";
  readonly role: "assistant";
  readonly message: string;
}

export interface RunMetaRailItem extends MessageOwned {
  readonly kind: "run-meta";
  readonly role: "assistant";
  readonly stop: RunStop | null;
  /** Summed over every assistant message in the run; null when none reported usage. */
  readonly usage: Usage | null;
}

export interface NoticeRailItem {
  readonly kind: "notice";
  readonly key: string;
  readonly notice: StatusNotice;
}

export interface WorkingRailItem {
  readonly kind: "working";
  readonly key: string;
}

export interface QueuedRailItem {
  readonly kind: "queued";
  readonly key: string;
  readonly prompt: QueuedPrompt;
  readonly mode: "steering" | "follow-up";
}

export type MessageRailItem =
  | UserRailItem
  | AssistantTextRailItem
  | ThinkingRailItem
  | ToolRailItem
  | ErrorRailItem
  | RunMetaRailItem;

export type RailItem = MessageRailItem | NoticeRailItem | WorkingRailItem | QueuedRailItem;

export function runStop(reason: AssistantMessage["stopReason"]): RunStop | null {
  switch (reason) {
    case "stop": return { label: "Completed", tone: "ok" };
    case "length": return { label: "Token limit reached", tone: "warn" };
    case "aborted": return { label: "Aborted", tone: "warn" };
    case "error": return { label: "Error", tone: "error" };
    case "unknown": return { label: "Unknown", tone: "neutral" };
    // A run that stopped for tool use was cut short; it is never shown as a final state.
    case "tool-use":
    case undefined: return null;
  }
}

/** Sums usage over messages; optional fields stay undefined unless some message reported them. */
export function sumUsage(messages: readonly AssistantMessage[]): Usage | null {
  let total: Usage | null = null;
  const add = (a: number | undefined, b: number | undefined) =>
    a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  for (const { usage } of messages) {
    if (usage === undefined) continue;
    if (total === null) {
      total = { ...usage };
      continue;
    }
    const cacheReadTokens = add(total.cacheReadTokens, usage.cacheReadTokens);
    const cacheWriteTokens = add(total.cacheWriteTokens, usage.cacheWriteTokens);
    const totalCost = add(total.totalCost, usage.totalCost);
    total = {
      inputTokens: total.inputTokens + usage.inputTokens,
      outputTokens: total.outputTokens + usage.outputTokens,
      ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
      ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
      ...(totalCost === undefined ? {} : { totalCost }),
    };
  }
  return total;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function assistantItems(
  message: AssistantMessage,
  toolCallIds: ReadonlySet<string>,
  toolResults: ReadonlyMap<string, ToolResultBlock>,
): Mutable<MessageRailItem>[] {
  const owned = { entryId: message.entryId, role: "assistant" as const };
  const items: Mutable<MessageRailItem>[] = [];
  let segment: (TextBlock | ImageBlock)[] | null = null;
  message.blocks.forEach((block, index) => {
    if (block.type === "text" || block.type === "image") {
      if (segment === null) {
        segment = [];
        items.push({
          ...owned, kind: "assistant-text", key: `${message.entryId}:text:${index}`, blocks: segment,
          header: false, timestamp: undefined, working: false, caret: false,
        });
      }
      segment.push(block);
      return;
    }
    segment = null;
    switch (block.type) {
      case "thinking":
        items.push({ ...owned, kind: "thinking", key: `${message.entryId}:thinking:${index}`, text: block.text });
        return;
      case "tool-call":
        items.push({
          ...owned, kind: "tool", key: `${message.entryId}:tool:${block.toolCallId}:${index}`,
          call: block, result: toolResults.get(block.toolCallId),
        });
        return;
      case "tool-result":
        // Persisted Pi tool results are separate messages; a linked result renders with its call.
        if (toolCallIds.has(block.toolCallId)) return;
        items.push({
          ...owned, kind: "tool", key: `${message.entryId}:orphan:${block.toolCallId}:${index}`,
          call: undefined, result: block,
        });
        return;
    }
  });
  if (message.error !== undefined) {
    items.push({ ...owned, kind: "error", key: `${message.entryId}:error`, message: message.error.message });
  }
  return items;
}

/**
 * Builds the rail. A run is the assistant messages between two user messages (or between a
 * user message and the end). Only the final run can be streaming; it gets no run metadata.
 */
export function buildRailItems(
  messages: readonly NormalizedMessage[],
  notices: readonly PositionedStatusNotice[],
  queue: QueueState,
  streaming: boolean,
): RailItem[] {
  const toolCallIds = new Set<string>();
  const toolResults = new Map<string, ToolResultBlock>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.blocks) {
      if (block.type === "tool-call") toolCallIds.add(block.toolCallId);
      if (block.type === "tool-result") toolResults.set(block.toolCallId, block);
    }
  }

  const perMessage: Mutable<MessageRailItem>[][] = messages.map((message) =>
    message.role === "user"
      ? [{ kind: "user", key: `${message.entryId}:user`, entryId: message.entryId, role: "user", message }]
      : assistantItems(message, toolCallIds, toolResults));

  // Runs: contiguous assistant message indexes.
  const runs: number[][] = [];
  let current: number[] | null = null;
  messages.forEach((message, index) => {
    if (message.role === "user") {
      current = null;
      return;
    }
    if (current === null) {
      current = [];
      runs.push(current);
    }
    current.push(index);
  });

  const lastMessage = messages.at(-1);
  const finalRun = lastMessage?.role === "assistant" ? runs.at(-1) : undefined;
  let needsWorking = streaming && finalRun === undefined && messages.length > 0;

  for (const run of runs) {
    const runStreaming = streaming && run === finalRun;
    const runItems = run.flatMap((index) => perMessage[index]!);
    const texts = runItems.filter(
      (item): item is Mutable<AssistantTextRailItem> => item.kind === "assistant-text",
    );
    const first = texts[0];
    if (first !== undefined) {
      first.header = true;
      first.timestamp = messages.find((message) => message.entryId === first.entryId)?.timestamp;
      first.working = runStreaming;
    } else if (runStreaming) {
      needsWorking = true;
    }
    if (runStreaming) {
      const last = runItems.at(-1);
      if (last?.kind === "assistant-text") last.caret = true;
      continue;
    }
    const lastIndex = run.at(-1)!;
    const last = messages[lastIndex] as AssistantMessage;
    const stop = runStop(last.stopReason);
    const usage = sumUsage(run.map((index) => messages[index] as AssistantMessage));
    if (stop !== null || usage !== null) {
      perMessage[lastIndex]!.push({
        kind: "run-meta", key: `${last.entryId}:run-meta`, entryId: last.entryId, role: "assistant", stop, usage,
      });
    }
  }

  // Notices anchor after the last visible message received before them (-1: before every message).
  const visible = perMessage.flatMap((items, index) => (items.length > 0 ? [index] : []));
  const noticesByAnchor = new Map<number, NoticeRailItem[]>();
  notices.forEach((positioned, index) => {
    let anchor = -1;
    for (const sourceIndex of visible) {
      if (sourceIndex >= positioned.afterMessageCount) break;
      anchor = sourceIndex;
    }
    const group = noticesByAnchor.get(anchor) ?? [];
    group.push({ kind: "notice", key: `notice:${index}`, notice: positioned.notice });
    noticesByAnchor.set(anchor, group);
  });

  const items: RailItem[] = [...(noticesByAnchor.get(-1) ?? [])];
  perMessage.forEach((messageItems, index) => {
    items.push(...messageItems, ...(noticesByAnchor.get(index) ?? []));
  });
  if (needsWorking) items.push({ kind: "working", key: "working" });
  queue.steering.forEach((prompt, index) => {
    items.push({ kind: "queued", key: `queued:steering:${index}`, prompt, mode: "steering" });
  });
  queue.followUp.forEach((prompt, index) => {
    items.push({ kind: "queued", key: `queued:follow-up:${index}`, prompt, mode: "follow-up" });
  });
  return items;
}

export type RailGroup =
  | { readonly kind: "message"; readonly entryId: string; readonly role: NormalizedMessage["role"]; readonly items: readonly MessageRailItem[] }
  | { readonly kind: "item"; readonly item: NoticeRailItem | WorkingRailItem | QueuedRailItem };

/** Groups contiguous items of one message so each message renders as one `article`. */
export function groupRailItems(items: readonly RailItem[]): RailGroup[] {
  const groups: RailGroup[] = [];
  for (const item of items) {
    if (item.kind === "notice" || item.kind === "working" || item.kind === "queued") {
      groups.push({ kind: "item", item });
      continue;
    }
    const previous = groups.at(-1);
    if (previous?.kind === "message" && previous.entryId === item.entryId) {
      (previous.items as MessageRailItem[]).push(item);
    } else {
      groups.push({ kind: "message", entryId: item.entryId, role: item.role, items: [item] });
    }
  }
  return groups;
}
