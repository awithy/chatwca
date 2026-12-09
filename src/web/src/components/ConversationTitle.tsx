import * as React from "react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { MAX_CONVERSATION_TITLE_LENGTH } from "../../../shared/protocol.js";
import type { ConversationFacts } from "./conversation-facts.js";
import { Icon } from "./ui/icons.js";
import { StatusRing } from "./ui/StatusRing.js";

export interface ConversationTitleProps {
  readonly facts: ConversationFacts;
  /** Shown instead of the status label while the conversation is opening. */
  readonly opening?: boolean;
  readonly rename: {
    readonly enabled: boolean;
    readonly pending: boolean;
    readonly run: (title: string) => Promise<void>;
  };
}

/** `<cwd> · started by <author> · <N> messages` (design doc §6.4). */
export function conversationSubtitle(facts: ConversationFacts): string {
  return [
    facts.location,
    ...(facts.startedBy === null ? [] : [`started by ${facts.startedBy}`]),
    `${facts.messageCount.toLocaleString()} ${facts.messageCount === 1 ? "message" : "messages"}`,
  ].join(" · ");
}

/** Status ring, title with an inline rename form, and the subtitle; scrolls with the timeline. */
export function ConversationTitle({ facts, opening = false, rename }: ConversationTitleProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(facts.title);
  const input = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const normalized = draft.trim();
  const saveEnabled = rename.enabled && normalized.length > 0 && normalized !== facts.title;

  useEffect(() => {
    setEditing(false);
    setDraft(facts.title);
    restoreFocus.current = false;
  }, [facts.id]);

  useEffect(() => {
    if (!editing) setDraft(facts.title);
  }, [facts.title, editing]);

  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  // The pencil is disabled while a rename is pending, so focus returns once it is enabled again.
  useEffect(() => {
    if (editing || !restoreFocus.current || !rename.enabled) return;
    restoreFocus.current = false;
    editButton.current?.focus();
  }, [editing, rename.enabled]);

  function finishEditing(): void {
    restoreFocus.current = true;
    setEditing(false);
  }

  function cancel(): void {
    setDraft(facts.title);
    finishEditing();
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!saveEnabled) return;
    try {
      await rename.run(normalized);
      finishEditing();
    } catch {
      input.current?.focus();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }

  return (
    <header className="conversation-title">
      <div className="conversation-title-row">
        <span className="title-status">
          <StatusRing state={facts.status.ring} size={16} />
          <span className="visually-hidden">{opening ? "Opening" : facts.status.label}</span>
        </span>
        {editing ? (
          <form className="conversation-title-form" onSubmit={(event) => void submit(event)}>
            <label className="visually-hidden" htmlFor="conversation-title-input">Conversation title</label>
            <input
              ref={input}
              id="conversation-title-input"
              value={draft}
              maxLength={MAX_CONVERSATION_TITLE_LENGTH}
              aria-invalid={normalized.length === 0}
              disabled={!rename.enabled}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
            />
            <button className="btn primary" type="submit" disabled={!saveEnabled}>
              {rename.pending ? "Saving…" : "Save"}
            </button>
            <button className="btn ghost" type="button" disabled={rename.pending} onClick={cancel}>
              Cancel
            </button>
          </form>
        ) : (
          <>
            <h1 title={facts.title}>{facts.title}</h1>
            <button
              ref={editButton}
              className="icon-only title-edit"
              type="button"
              aria-label="Edit conversation title"
              title="Rename"
              disabled={!rename.enabled}
              onClick={() => setEditing(true)}
            >
              <Icon name="pencil" size={14} />
            </button>
          </>
        )}
      </div>
      <p className="conversation-subtitle" title={conversationSubtitle(facts)}>{conversationSubtitle(facts)}</p>
    </header>
  );
}
