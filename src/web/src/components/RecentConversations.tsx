import * as React from "react";
import { useEffect, useState } from "react";

import type { RecentConversation } from "./recent-conversations.js";
import { StatusRing, conversationRingState, ringLabel } from "./ui/StatusRing.js";
import { formatRelativeTime } from "./ui/format.js";

/** Only the id and name are read, so admin and user workspace summaries both fit. */
interface NamedWorkspace {
  readonly id: string;
  readonly name: string;
}

export interface RecentConversationsProps<S> {
  readonly conversations: readonly RecentConversation<S>[];
  readonly workspaces: readonly NamedWorkspace[];
  readonly selectedConversationId: string | null;
  readonly selectedWorkspace: NamedWorkspace | null;
  readonly disabled: boolean;
  readonly onOpen: (conversation: RecentConversation<S>) => void;
  readonly onShowAll: () => void;
}

/** Re-render relative times once a minute while the list is mounted. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function RecentConversations<S>({
  conversations,
  workspaces,
  selectedConversationId,
  selectedWorkspace,
  disabled,
  onOpen,
  onShowAll,
}: RecentConversationsProps<S>) {
  const now = useMinuteClock();
  const workspaceNames = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));

  return (
    <section className="sidebar-section recent-section" aria-labelledby="recent-heading">
      <div className="sidebar-section-heading">
        <h2 id="recent-heading">Recent</h2>
      </div>
      {conversations.length === 0 ? (
        <p className="sidebar-empty">No recent conversations.</p>
      ) : (
        <ul className="recent-list">
          {conversations.map((conversation) => {
            const ring = conversationRingState(conversation.status, conversation.scheduledJob);
            const selected = conversation.id === selectedConversationId;
            const title = conversation.title.trim() || "Untitled conversation";
            const workspaceName = workspaceNames.get(conversation.workspaceId) ?? "Unknown workspace";
            const titleId = `recent-title-${conversation.id}`;
            const metaId = `recent-meta-${conversation.id}`;
            return (
              // The meta line sits outside the button, so the button's name (its title) contains all of its
              // visible text (WCAG 2.5.3); the button's ::after still makes the whole row clickable.
              <li key={conversation.id} className={`recent-item${selected ? " is-selected" : ""}`}>
                <button
                  className={`recent-row${selected ? " is-selected" : ""}`}
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  aria-labelledby={titleId}
                  aria-describedby={metaId}
                  disabled={disabled || !conversation.runnable}
                  title={conversation.runnable ? title : "This conversation is unavailable"}
                  onClick={() => onOpen(conversation)}
                >
                  <StatusRing state={ring} />
                  <span className="recent-title" id={titleId}>{title}</span>
                </button>
                <small className="recent-meta" id={metaId}>
                  <span className="visually-hidden">{ringLabel(ring)} · </span>
                  {workspaceName} · <time dateTime={new Date(conversation.modifiedAt).toISOString()}>
                    {formatRelativeTime(conversation.modifiedAt, now)}
                  </time>
                </small>
              </li>
            );
          })}
        </ul>
      )}
      {selectedWorkspace !== null && (
        <button className="recent-show-all" type="button" onClick={onShowAll}>
          Show all in {selectedWorkspace.name}
        </button>
      )}
    </section>
  );
}
