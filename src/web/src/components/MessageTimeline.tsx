import * as React from "react";
import { useEffect, useMemo, useRef, type ReactNode, type UIEvent } from "react";

import type {
  AssistantContentBlock,
  NormalizedMessage,
  QueueState,
  StatusNotice,
  Usage,
  UserContentBlock,
  UserMessage,
} from "../../../shared/protocol.js";
import type { PositionedStatusNotice } from "../api/state.js";
import { authorLabel } from "./author-label.js";
import { MarkdownContent } from "./MarkdownContent.js";
import {
  buildRailItems,
  groupRailItems,
  type AssistantTextRailItem,
  type MessageRailItem,
  type QueuedRailItem,
  type RunMetaRailItem,
} from "./rail-items.js";
import { noticeLabel, noticeMark, noticeVariant, retryDetails } from "./RunActivity.js";
import { ThinkingRow } from "./ThinkingRow.js";
import { toolDisplayStatus, ToolRow } from "./ToolRow.js";
import { Avatar } from "./ui/Avatar.js";
import { formatClock, formatCost } from "./ui/format.js";
import { authorHueKey } from "./ui/hues.js";
import { Icon } from "./ui/icons.js";
import { StatusRing, toolRingState } from "./ui/StatusRing.js";

export interface SearchMessageTarget { readonly conversationId: string; readonly entryId: string }

export interface MessageTimelineProps {
  readonly focusEntryId?: string | null;
  readonly conversationId?: string;
  readonly messages: readonly NormalizedMessage[];
  readonly notices: readonly PositionedStatusNotice[];
  readonly queue: QueueState;
  readonly streaming: boolean;
  readonly cwd: string;
  readonly canFork?: boolean;
  readonly forkingEntryId?: string | null;
  readonly rewindingEntryId?: string | null;
  readonly onFork?: (entryId: string) => void;
  readonly onRewind?: (entryId: string) => void;
  /** Rendered above the log inside the scroll region (the conversation title block). */
  readonly header?: ReactNode;
}

interface BranchProps {
  readonly canFork: boolean;
  readonly forkingEntryId: string | null;
  readonly rewindingEntryId: string | null;
  readonly onFork: ((entryId: string) => void) | undefined;
  readonly onRewind: ((entryId: string) => void) | undefined;
}

/** One rail row: time gutter · rail node · content. */
function RailEvent({
  className,
  time,
  node,
  children,
}: {
  readonly className: string;
  readonly time?: ReactNode;
  readonly node?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className={`rail-event ${className}`}>
      <span className="rail-time">{time}</span>
      <span className="rail-node">{node}</span>
      <div className="rail-content">{children}</div>
    </div>
  );
}

function GutterTime({ timestamp }: { readonly timestamp: number | undefined }) {
  if (timestamp === undefined) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.valueOf())) return null;
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{formatClock(timestamp)}</time>;
}

function PiNode() {
  return <span className="pi-node" aria-hidden="true">π</span>;
}

function ImageAttachment({
  block,
  assistant,
}: {
  readonly block: Extract<UserContentBlock | AssistantContentBlock, { type: "image" }>;
  readonly assistant: boolean;
}) {
  const source = "url" in block.image
    ? block.image.url
    : `data:${block.image.mimeType};base64,${block.image.data}`;
  const label = block.alt ?? block.image.name ?? (
    assistant ? "Generated image" : "Attached image"
  );

  return (
    <figure className="message-image">
      <a href={source} target="_blank" rel="noreferrer" aria-label={`Open ${label}`}>
        <img src={source} alt={label} decoding="async" />
      </a>
      <figcaption className="message-attachment">
        <Icon name="image" size={12} />
        {label}
      </figcaption>
    </figure>
  );
}

function BranchActions({ entryId, canFork, forkingEntryId, rewindingEntryId, onFork, onRewind }: BranchProps & {
  readonly entryId: string;
}) {
  const isForking = forkingEntryId === entryId;
  const isRewinding = rewindingEntryId === entryId;
  const branchActionPending = forkingEntryId !== null || rewindingEntryId !== null;
  return (
    <span className="message-branch-actions">
      <button
        className="message-fork-button"
        type="button"
        disabled={!canFork || branchActionPending || onFork === undefined}
        aria-busy={isForking || undefined}
        aria-label="Fork conversation from this message"
        title={!canFork ? "Forking is available while this conversation is idle and connected." : undefined}
        onClick={() => onFork?.(entryId)}
      >
        <Icon name="fork" size={12} />
        {isForking ? "Forking…" : "Fork"}
      </button>
      <button
        className="message-rewind-button"
        type="button"
        disabled={!canFork || branchActionPending || onRewind === undefined}
        aria-busy={isRewinding || undefined}
        aria-label="Rewind conversation to this message"
        title={!canFork ? "Rewinding is available while this conversation is idle and connected." : "Replace this conversation with a fork from this message"}
        onClick={() => onRewind?.(entryId)}
      >
        <Icon name="rewind" size={12} />
        {isRewinding ? "Rewinding…" : "Rewind"}
      </button>
    </span>
  );
}

function UserEvent({ message, branch }: { readonly message: UserMessage; readonly branch: BranchProps }) {
  const author = authorLabel(message.author);
  const branching = branch.forkingEntryId === message.entryId || branch.rewindingEntryId === message.entryId;
  return (
    <RailEvent
      className="rail-user"
      time={<GutterTime timestamp={message.timestamp} />}
      node={<Avatar name={author} hueKey={authorHueKey(message.author)} />}
    >
      <header className="message-heading">
        <strong>{author}</strong>
        {message.forkEligible && <BranchActions entryId={message.entryId} {...branch} />}
      </header>
      {branching && (
        <span className="visually-hidden" role="status">
          {branch.rewindingEntryId === message.entryId
            ? "Rewinding the conversation to this message."
            : "Creating a new conversation from this message."}
        </span>
      )}
      <div className="message-blocks">
        {message.blocks.map((block, index) => block.type === "text"
          ? <p className="message-text" key={`text-${index}`}>{block.text}</p>
          : <ImageAttachment block={block} assistant={false} key={`image-${index}`} />)}
      </div>
    </RailEvent>
  );
}

function AssistantTextEvent({
  item,
  conversationId,
}: {
  readonly item: AssistantTextRailItem;
  readonly conversationId: string | undefined;
}) {
  return (
    <RailEvent
      className={`rail-assistant${item.header ? "" : " is-continued"}${item.caret ? " has-caret" : ""}`}
      time={item.header ? <GutterTime timestamp={item.timestamp} /> : undefined}
      node={item.header ? <PiNode /> : undefined}
    >
      {item.header && (
        <header className="message-heading">
          <strong>Pi</strong>
          {item.working && <span className="working-tag">Working…</span>}
        </header>
      )}
      <div className="message-blocks">
        {item.blocks.map((block, index) => block.type === "text"
          ? (
            <MarkdownContent
              text={block.text}
              {...(conversationId === undefined ? {} : { conversationId })}
              key={`text-${index}`}
            />
          )
          : <ImageAttachment block={block} assistant key={`image-${index}`} />)}
      </div>
    </RailEvent>
  );
}

function usageTitle(usage: Usage): string {
  const parts = [
    `${usage.inputTokens.toLocaleString()} input tokens`,
    `${usage.outputTokens.toLocaleString()} output tokens`,
  ];
  if (usage.cacheReadTokens !== undefined) parts.push(`${usage.cacheReadTokens.toLocaleString()} cache-read tokens`);
  if (usage.cacheWriteTokens !== undefined) parts.push(`${usage.cacheWriteTokens.toLocaleString()} cache-write tokens`);
  if (usage.totalCost !== undefined) parts.push(`$${usage.totalCost.toFixed(6)} cost`);
  return `Run totals: ${parts.join(" · ")}`;
}

function RunMetaEvent({ item }: { readonly item: RunMetaRailItem }) {
  const { stop, usage } = item;
  return (
    <RailEvent className="rail-run-meta">
      <footer
        className="message-run-metadata"
        aria-label="Run metadata"
        {...(usage === null ? {} : { title: usageTitle(usage) })}
      >
        {stop !== null && (
          <span className={`run-stop tone-${stop.tone}`}>
            <i aria-hidden="true" />
            {stop.label}
          </span>
        )}
        {usage !== null && (
          <>
            <span>{usage.inputTokens.toLocaleString()} in</span>
            <span>{usage.outputTokens.toLocaleString()} out</span>
            {usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0 && (
              <span>{usage.cacheReadTokens.toLocaleString()} cached</span>
            )}
            {usage.totalCost !== undefined && <span>{formatCost(usage.totalCost)}</span>}
          </>
        )}
      </footer>
    </RailEvent>
  );
}

function MessageItem({
  item,
  conversationId,
  branch,
}: {
  readonly item: MessageRailItem;
  readonly conversationId: string | undefined;
  readonly branch: BranchProps;
}) {
  switch (item.kind) {
    case "user":
      return <UserEvent message={item.message} branch={branch} />;
    case "assistant-text":
      return <AssistantTextEvent item={item} conversationId={conversationId} />;
    case "thinking":
      return (
        <RailEvent className="rail-thinking is-compact" node={<StatusRing state="thinking" />}>
          <ThinkingRow text={item.text} />
        </RailEvent>
      );
    case "tool": {
      const status = toolDisplayStatus(item.call, item.result);
      return (
        <RailEvent className="rail-tool is-compact" node={<StatusRing state={toolRingState(status)} />}>
          <ToolRow call={item.call} result={item.result} />
        </RailEvent>
      );
    }
    case "error":
      return (
        <RailEvent className="rail-error" node={<StatusRing state="error" />}>
          <div className="message-error" role="alert">
            <strong>Run failed</strong>
            <span>{item.message}</span>
          </div>
        </RailEvent>
      );
    case "run-meta":
      return <RunMetaEvent item={item} />;
  }
}

function NoticeEvent({ notice }: { readonly notice: StatusNotice }) {
  const details = notice.kind === "retry" ? retryDetails(notice) : null;
  return (
    <RailEvent
      className={`run-notice notice-${notice.kind} notice-${noticeVariant(notice)}`}
      node={<span className="notice-node" aria-hidden="true">{noticeMark(notice)}</span>}
    >
      <div className="notice-line">
        <strong>{noticeLabel(notice)}</strong>
        <span className="notice-message">{notice.message}</span>
        {details !== null && <small>{details}</small>}
      </div>
    </RailEvent>
  );
}

function queuedText(item: QueuedRailItem): string {
  const text = item.prompt.text.trim();
  if (text.length > 0) return `“${text}”`;
  return item.prompt.imageCount === 1 ? "1 image" : `${item.prompt.imageCount} images`;
}

function QueuedEvent({ item }: { readonly item: QueuedRailItem }) {
  const author = authorLabel(item.prompt.author);
  const { imageCount } = item.prompt;
  return (
    <RailEvent
      className={`rail-queued queued-${item.mode}`}
      time={<span className="queued-gutter">queued</span>}
      node={<Icon name="queue" size={14} className="queued-node" />}
    >
      <div className="queued-row">
        <Avatar name={author} hueKey={authorHueKey(item.prompt.author)} size={18} />
        <span className="queued-author">{author}</span>
        <em className="queued-text" title={item.prompt.text.trim() || undefined}>{queuedText(item)}</em>
        {imageCount > 0 && item.prompt.text.trim().length > 0 && (
          <span className="queued-images">{imageCount === 1 ? "+1 image" : `+${imageCount} images`}</span>
        )}
        <span className="queued-mode">
          <span className="visually-hidden">{item.mode === "steering" ? "Steering prompt queued" : "Follow-up prompt queued"}</span>
          <span aria-hidden="true">{item.mode}</span>
        </span>
      </div>
    </RailEvent>
  );
}

function WorkingEvent() {
  return (
    <RailEvent className="rail-assistant rail-working has-caret" node={<PiNode />}>
      <header className="message-heading">
        <strong>Pi</strong>
        <span className="working-tag">Working…</span>
      </header>
      <div className="message-blocks"><span className="stream-caret" aria-hidden="true" /></div>
    </RailEvent>
  );
}

export function MessageTimeline({
  conversationId,
  focusEntryId = null,
  messages,
  notices,
  queue,
  streaming,
  cwd,
  canFork = false,
  forkingEntryId = null,
  rewindingEntryId = null,
  onFork,
  onRewind,
  header,
}: MessageTimelineProps) {
  const timelineRef = useRef<HTMLDivElement>(null);
  const followOutputRef = useRef(true);
  const groups = useMemo(
    () => groupRailItems(buildRailItems(messages, notices, queue, streaming)),
    [messages, notices, queue, streaming],
  );
  const branch: BranchProps = { canFork, forkingEntryId, rewindingEntryId, onFork, onRewind };

  useEffect(() => {
    const timeline = timelineRef.current;
    if (timeline !== null && followOutputRef.current && focusEntryId === null) {
      timeline.scrollTop = timeline.scrollHeight;
    }
  }, [messages, notices, queue, focusEntryId]);

  useEffect(() => {
    if (focusEntryId === null) return;
    const match = [...(timelineRef.current?.querySelectorAll<HTMLElement>("[data-entry-id]") ?? [])]
      .find((element) => element.dataset.entryId === focusEntryId);
    if (!match) return;
    // Exact data comparison avoids constructing a selector from a source entry ID.
    followOutputRef.current = false;
    match.focus({ preventScroll: true });
    match.scrollIntoView({ block: "center" });
  }, [conversationId, focusEntryId]);

  function trackScroll(event: UIEvent<HTMLDivElement>): void {
    const timeline = event.currentTarget;
    const distanceFromBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
    followOutputRef.current = distanceFromBottom < 96;
  }

  return (
    <div
      ref={timelineRef}
      className="message-timeline"
      onScroll={trackScroll}
    >
      {header}
      <div
        className={`message-list rail-log${messages.length === 0 ? " has-no-messages" : ""}`}
        role="log"
        aria-label="Conversation messages"
        aria-live="polite"
      >
        {messages.length === 0 && (
          <div className="timeline-empty">
            <h2>Ready for a new prompt</h2>
            <p>This session is open in <span>{cwd}</span>.</p>
          </div>
        )}
        {groups.map((group) => {
          if (group.kind === "item") {
            const { item } = group;
            switch (item.kind) {
              case "notice": return <NoticeEvent notice={item.notice} key={item.key} />;
              case "working": return <WorkingEvent key={item.key} />;
              case "queued": return <QueuedEvent item={item} key={item.key} />;
            }
          }
          const streamingMessage = group.items.some((item) => item.kind === "assistant-text" && item.caret);
          return (
            <article
              key={group.entryId}
              className={`chat-message message-${group.role}${streamingMessage ? " is-streaming" : ""}${group.entryId === focusEntryId ? " is-search-match" : ""}`}
              aria-label={group.role === "user" ? undefined : "Assistant message"}
              data-entry-id={group.entryId}
              tabIndex={-1}
            >
              {group.items.map((item) => (
                <MessageItem item={item} conversationId={conversationId} branch={branch} key={item.key} />
              ))}
            </article>
          );
        })}
      </div>
    </div>
  );
}
