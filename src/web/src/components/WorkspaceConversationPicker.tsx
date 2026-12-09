import * as React from "react";

import type {
  ConversationSummary,
  LiveConversationStatus,
} from "../../../shared/protocol.js";
import { Icon } from "./ui/icons.js";
import { conversationTitle, orderConversations } from "./conversation-list.js";
import { formatRelativeTime } from "./ui/format.js";
import { conversationRingState, ringLabel, StatusRing, type RingState } from "./ui/StatusRing.js";

type DisplayStatus = ConversationSummary["status"] | LiveConversationStatus;

/** The workspace fields the picker reads; users have no `path`. */
export interface PickerWorkspace {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
  readonly usable: boolean;
  /** Admin only; users never see host paths. */
  readonly path?: string;
}

/** The summary fields the picker reads; admin and user summaries both fit. */
export interface PickerConversation {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly modifiedAt: number;
  readonly messageCount: number;
  readonly status: ConversationSummary["status"];
  readonly runnable: boolean;
}

export interface WorkspaceConversationPickerProps<S extends PickerConversation> {
  readonly workspace: PickerWorkspace;
  readonly conversations: readonly S[];
  readonly liveStatuses: Readonly<Record<string, LiveConversationStatus>>;
  readonly connected: boolean;
  readonly historyPending: boolean;
  readonly historyError: string | null;
  readonly actionPending: boolean;
  readonly error: string | null;
  readonly onSelect: (conversation: S) => void;
}

function ringState(status: DisplayStatus): RingState {
  return conversationRingState(status, false);
}

function formatModified(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
}

export function WorkspaceConversationPicker<S extends PickerConversation>({
  workspace,
  conversations,
  liveStatuses,
  connected,
  historyPending,
  historyError,
  actionPending,
  error,
  onSelect,
}: WorkspaceConversationPickerProps<S>) {
  const scopedConversations = orderConversations(
    conversations.filter((conversation) => conversation.workspaceId === workspace.id),
  );
  const unavailable = !workspace.available || historyError !== null;
  const canOpen = connected && workspace.available && workspace.usable && historyError === null;

  return (
    <section className="workspace-conversation-picker" aria-labelledby="workspace-picker-heading">
      <header className="page-intro workspace-picker-header">
        <div>
          <h1 id="workspace-picker-heading">
            {!workspace.available
              ? "Workspace unavailable"
              : !workspace.usable
                ? "Workspace blocked by policy"
                : `Start in ${workspace.name}`}
          </h1>
          {workspace.path !== undefined && <p className="workspace-picker-path">{workspace.path}</p>}
        </div>
      </header>

      {workspace.available && !workspace.usable && (
        <p className="workspace-picker-notice" role="status">
          History and Workspace Info remain available. New, Open, Fork, and Rewind are disabled.
        </p>
      )}

      {error !== null && error !== historyError && (
        <p className="error-box workspace-picker-error" role="alert">{error}</p>
      )}

      {historyPending ? (
        <div className="empty-state workspace-picker-state" role="status">
          <span className="loading-spinner" aria-hidden="true" />
          <p>Loading conversations…</p>
        </div>
      ) : unavailable ? (
        <div className="empty-state workspace-picker-state workspace-picker-state-error" role="status">
          <h2>{workspace.available ? "Unable to load conversations" : "Conversations unavailable"}</h2>
          <p>{historyError ?? "Restore the workspace directory to load its conversations."}</p>
        </div>
      ) : scopedConversations.length === 0 ? (
        <div className="empty-state workspace-picker-state">
          <span className="empty-icon" aria-hidden="true"><Icon name="chat" /></span>
          <h2>No conversations yet</h2>
          {workspace.usable && <p>Create a conversation to start working in this workspace.</p>}
        </div>
      ) : (
        <div className="workspace-picker-list-wrap">
          <h2 className="visually-hidden">Conversations</h2>
          <div className="workspace-picker-columns" aria-hidden="true">
            <span className="picker-status-cell" />
            <span>Conversation <span className="count">{scopedConversations.length}</span></span>
            <span className="picker-messages-cell">Messages</span>
            <span className="picker-updated-cell">Updated</span>
          </div>
          <ul className="workspace-picker-list">
            {scopedConversations.map((conversation) => {
              const status = liveStatuses[conversation.id] ?? conversation.status;
              const ring = ringState(status);
              return (
                <li key={conversation.id}>
                  <button
                    className="workspace-picker-row"
                    type="button"
                    disabled={!canOpen || actionPending || !conversation.runnable}
                    title={!workspace.usable
                      ? "Server policy prevents opening conversations in this workspace"
                      : !conversation.runnable
                        ? "This conversation is unavailable"
                        : undefined}
                    onClick={() => onSelect(conversation)}
                  >
                    <span className="picker-status-cell">
                      <StatusRing state={ring} />
                    </span>
                    <span className="picker-title-cell">
                      <strong>{conversationTitle(conversation)}</strong>
                      <span className="visually-hidden"> · {ringLabel(ring)} · </span>
                      {!conversation.runnable && (
                        <span className="unavailable-label">Conversation unavailable</span>
                      )}
                    </span>
                    <span className="picker-messages-cell">
                      {conversation.messageCount}
                      <span className="visually-hidden">{conversation.messageCount === 1 ? " message" : " messages"} · </span>
                    </span>
                    <time
                      className="picker-updated-cell"
                      dateTime={new Date(conversation.modifiedAt).toISOString()}
                      title={`Updated ${formatModified(conversation.modifiedAt)}`}
                    >
                      <span className="visually-hidden">Updated </span>{formatRelativeTime(conversation.modifiedAt)}
                    </time>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
