import * as React from "react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { MAX_CONVERSATION_TITLE_LENGTH } from "../../../shared/protocol.js";
import { ConversationProperties } from "./ConversationProperties.js";
import { PropertiesPanel, PropertiesPanelToggle, type PropertiesPanelState } from "./PropertiesPanel.js";
import type { TopBarSheet } from "./TopBar.js";
import type { ConversationFacts } from "./conversation-facts.js";
import { Icon } from "./ui/icons.js";
import type { ConversationActions } from "./useConversationActions.js";

/** The workspace fields the conversation chrome reads; admin and user summaries both fit. */
export interface ChromeWorkspace {
  readonly name: string;
  readonly available: boolean;
  readonly usable: boolean;
}

export interface ConversationTopBarActionsProps {
  readonly facts: ConversationFacts;
  readonly workspace: ChromeWorkspace;
  readonly actions: ConversationActions;
  readonly panel: PropertiesPanelState;
  /** Rendered before the action buttons, e.g. the user's workspace search field. */
  readonly leading?: ReactNode;
  /** Title for Close session when it is enabled. */
  readonly closeTitle?: string;
  readonly onOpenJobRun?: (jobId: string, runId: string) => void;
}

/** Job pill, `New in <workspace>`, Delete, Close session and the panel toggle (design doc §6.3). */
export function ConversationTopBarActions({
  facts,
  workspace,
  actions,
  panel,
  leading,
  closeTitle = "Close this live session",
  onOpenJobRun,
}: ConversationTopBarActionsProps) {
  const job = facts.status.job;
  const locked = facts.status.locked;
  return (
    <>
      {leading}
      {job !== null && onOpenJobRun !== undefined && (
        <button className="pill job-pill" type="button" onClick={() => onOpenJobRun(job.jobId, job.runId)}>
          <Icon name="clock" size={11} />
          Scheduled job · View run
        </button>
      )}
      <button
        className="btn"
        type="button"
        disabled={!actions.create.enabled}
        title={workspace.available && workspace.usable
          ? `Start a new conversation in ${workspace.name}`
          : "This workspace cannot start conversations"}
        onClick={() => void actions.create.run()}
      >
        <Icon name="plus" />
        <span className="btn-label">{actions.create.pending ? "Creating…" : `New in ${workspace.name}`}</span>
      </button>
      <button
        className="btn danger"
        type="button"
        disabled={!actions.remove.enabled}
        title={locked
          ? "A scheduled run owns this conversation"
          : !facts.status.active
            ? "Delete this conversation permanently"
            : "Active runs cannot be deleted"}
        onClick={() => void actions.remove.run()}
      >
        {actions.remove.pending ? "Deleting…" : "Delete"}
      </button>
      <button
        className="btn"
        type="button"
        disabled={!actions.close.enabled}
        title={locked
          ? "A scheduled run owns this conversation"
          : !facts.live
            ? "This conversation is not running"
            : !facts.status.active
              ? closeTitle
              : "Active runs must finish or be aborted before closing"}
        onClick={() => void actions.close.run()}
      >
        {actions.close.pending ? "Closing…" : "Close session"}
      </button>
      <PropertiesPanelToggle panel={panel} />
    </>
  );
}

export interface ConversationSheetInput {
  readonly facts: ConversationFacts | undefined;
  readonly actions: ConversationActions;
  /** Extra sheet content above the actions, e.g. the user's workspace search. */
  readonly leading?: ReactNode;
  readonly onOpenJobRun?: (jobId: string, runId: string) => void;
}

/** The ≤720px `⋮` sheet: a rename form or the actions, then the properties cards. */
export function useConversationSheet({ facts, actions, leading, onOpenJobRun }: ConversationSheetInput): TopBarSheet {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const title = facts?.title ?? "";
  const job = facts?.status.job ?? null;

  useEffect(() => {
    setOpen(false);
    setRenaming(false);
    setDraft(title);
  }, [facts?.id]);

  useEffect(() => {
    if (renaming) input.current?.select();
  }, [renaming]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const next = draft.trim();
    if (!actions.rename.enabled || next.length === 0 || next === title) return;
    try {
      await actions.rename.run(next);
      setOpen(false);
      setRenaming(false);
    } catch {
      input.current?.focus();
    }
  }

  const content = renaming ? (
    <form className="mobile-title-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor="mobile-conversation-title">Conversation title</label>
      <input
        ref={input}
        id="mobile-conversation-title"
        value={draft}
        maxLength={MAX_CONVERSATION_TITLE_LENGTH}
        disabled={!actions.rename.enabled}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div>
        <button className="btn ghost" type="button" onClick={() => setRenaming(false)}>
          Cancel
        </button>
        <button
          className="btn primary"
          type="submit"
          disabled={!actions.rename.enabled || draft.trim().length === 0 || draft.trim() === title}
        >
          {actions.rename.pending ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  ) : (
    <>
      {leading}
      <div className="mobile-conversation-actions">
        {job !== null && onOpenJobRun !== undefined && (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenJobRun(job.jobId, job.runId);
            }}
          >
            View scheduled run
          </button>
        )}
        <button
          type="button"
          disabled={!actions.create.enabled}
          onClick={() => {
            setOpen(false);
            void actions.create.run();
          }}
        >
          {actions.create.pending ? "Creating…" : "New conversation"}
        </button>
        <button type="button" disabled={!actions.rename.enabled} onClick={() => setRenaming(true)}>
          Rename
        </button>
        <button
          type="button"
          disabled={!actions.close.enabled}
          onClick={() => {
            setOpen(false);
            void actions.close.run();
          }}
        >
          {actions.close.pending ? "Closing…" : "Close session"}
        </button>
        <button
          className="mobile-delete-action"
          type="button"
          disabled={!actions.remove.enabled}
          onClick={() => {
            setOpen(false);
            void actions.remove.run();
          }}
        >
          {actions.remove.pending ? "Deleting…" : "Delete"}
        </button>
      </div>
      {facts !== undefined && (
        <div className="mobile-conversation-properties">
          <ConversationProperties facts={facts} />
        </div>
      )}
    </>
  );

  return {
    open,
    onOpenChange: (next: boolean) => {
      if (next) setDraft(title);
      setRenaming(false);
      setOpen(next);
    },
    content,
  };
}

export interface ConversationViewProps {
  readonly facts: ConversationFacts | undefined;
  readonly panel: PropertiesPanelState;
  readonly error: string | null | undefined;
  /** The title block, shown above the opening and closed placeholders too. */
  readonly titleBlock: ReactNode;
  /** The selected conversation is opening and has no projection yet. */
  readonly opening: boolean;
  /** No projection: the closed or unavailable placeholder is shown instead of `children`. */
  readonly closed: { readonly runnable: boolean; readonly unavailableHint: string } | null;
  readonly onOpenJobRun?: (jobId: string, runId: string) => void;
  /** The live conversation: notices, timeline and composer. */
  readonly children: ReactNode;
}

/** The conversation column plus the properties panel (design doc §6.1, §6.7, §6.8). */
export function ConversationView({
  facts,
  panel,
  error,
  titleBlock,
  opening,
  closed,
  onOpenJobRun,
  children,
}: ConversationViewProps) {
  return (
    <div className={`conversation-layout${panel.open ? " has-panel" : ""}`}>
      <section className="conversation-content">
        {error !== undefined && error !== null && (
          <div className="page-error conversation-alert" role="alert">{error}</div>
        )}
        {opening ? (
          <div className="conversation-placeholder">
            {titleBlock}
            <div className="content-empty">
              <span className="loading-spinner" aria-hidden="true" />
              <p>Opening conversation…</p>
            </div>
          </div>
        ) : closed !== null ? (
          <div className="conversation-placeholder">
            {titleBlock}
            <div className="content-empty">
              <h2>{closed.runnable ? "Conversation closed" : "Workspace unavailable"}</h2>
              <p>
                {closed.runnable
                  ? "Select it again to reopen the persisted session."
                  : closed.unavailableHint}
              </p>
            </div>
          </div>
        ) : children}
      </section>
      {facts !== undefined && (
        <PropertiesPanel panel={panel}>
          <ConversationProperties facts={facts} {...(onOpenJobRun === undefined ? {} : { onOpenJobRun })} />
        </PropertiesPanel>
      )}
    </div>
  );
}
