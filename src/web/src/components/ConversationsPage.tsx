import * as React from "react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import {
  MAX_CONVERSATION_TITLE_LENGTH,
  type PublicConfig,
} from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import type { ChatViewState } from "../api/view-state.js";
import { useShell } from "./AppShell.js";
import { ConversationProperties } from "./ConversationProperties.js";
import { ConversationTitle } from "./ConversationTitle.js";
import { canCloseConversation, canDeleteConversation } from "./chat-interactions.js";
import { DraftComposer } from "./DraftComposer.js";
import { MessageTimeline, type SearchMessageTarget } from "./MessageTimeline.js";
import { NetworkBlockedNotices } from "./NetworkBlockedNotices.js";
import { PropertiesPanel, PropertiesPanelToggle, usePropertiesPanel } from "./PropertiesPanel.js";
import { TopBar } from "./TopBar.js";
import { WorkspaceConversationPicker } from "./WorkspaceConversationPicker.js";
import { conversationFacts } from "./conversation-facts.js";
import { summaryFromProjection } from "./recent-conversations.js";
import { Icon } from "./ui/icons.js";
import { useConversationActions } from "./useConversationActions.js";
import type { ConversationController } from "./useConversationController.js";

export interface ConversationsPageProps {
  readonly client: ChatSocketClient;
  readonly chat: ChatViewState;
  readonly server: ServerStatus;
  readonly controller: ConversationController;
  readonly onOpenSearch?: () => void;
  readonly searchTarget?: SearchMessageTarget | null;
  readonly onOpenJobRun: (jobId: string, runId: string) => void;
}

export interface ServerStatus {
  readonly health?: { readonly ready: boolean; readonly version?: string };
  readonly config?: PublicConfig;
  readonly error?: string;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function ConversationsPage({ client, chat, server, controller, onOpenSearch, onOpenJobRun, searchTarget }: ConversationsPageProps) {
  const { openSidebar, closeSidebar } = useShell();
  const {
    pendingAction,
    loadingConversationId,
    conversationError,
    setConversationError,
  } = controller;
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [mobileRenaming, setMobileRenaming] = useState(false);
  const [mobileTitleDraft, setMobileTitleDraft] = useState("");
  const mobileTitleInput = useRef<HTMLInputElement>(null);
  const connected = chat.connection === "connected";
  const liveStatuses = useMemo(
    () => Object.fromEntries(
      Object.entries(chat.conversations).map(([id, projection]) => [
        id,
        projection.conversation.status,
      ]),
    ),
    [chat.conversations],
  );
  const selectedWorkspace = chat.workspaces.find(
    (workspace) => workspace.id === chat.selectedWorkspaceId,
  );
  const selectedWorkspaceUnavailable = selectedWorkspace !== undefined && (
    !selectedWorkspace.available || chat.historyError?.code === "workspace_unavailable"
  );
  const selectedProjection = chat.selectedConversationId === null
    ? undefined
    : chat.conversations[chat.selectedConversationId];
  const selectedConversation = selectedProjection?.conversation;
  const selectedSummary = chat.history.find(
    (conversation) => conversation.id === chat.selectedConversationId,
  ) ?? (selectedConversation === undefined ? undefined : summaryFromProjection(selectedConversation));
  const facts = selectedSummary === undefined || selectedWorkspace === undefined
    ? undefined
    : conversationFacts({
        role: "admin",
        conversation: selectedConversation,
        summary: selectedSummary,
        workspace: selectedWorkspace,
        config: server.config,
        workspaceUnavailable: selectedWorkspaceUnavailable,
      });
  const actions = useConversationActions({
    client,
    controller,
    connected,
    workspace: selectedWorkspace,
    workspaceUnavailable: selectedWorkspaceUnavailable,
    summary: selectedSummary,
    conversation: selectedConversation,
    onNavigate: closeSidebar,
  });
  const panel = usePropertiesPanel(selectedSummary?.id ?? null);
  const title = facts?.title ?? selectedWorkspace?.name ?? "Conversations";
  const job = facts?.status.job ?? null;
  const loading = selectedSummary !== undefined && loadingConversationId === selectedSummary.id;
  const securityLabel = facts?.security?.label ?? (facts?.live === false ? "Unavailable while closed" : "Loading security profile…");

  useEffect(() => {
    setMobileActionsOpen(false);
    setMobileRenaming(false);
    setMobileTitleDraft(title);
  }, [selectedSummary?.id]);

  useEffect(() => {
    if (mobileRenaming) mobileTitleInput.current?.select();
  }, [mobileRenaming]);

  async function submitMobileTitle(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const nextTitle = mobileTitleDraft.trim();
    if (!actions.rename.enabled || nextTitle.length === 0 || nextTitle === title) return;
    try {
      await actions.rename.run(nextTitle);
      setMobileActionsOpen(false);
      setMobileRenaming(false);
    } catch {
      mobileTitleInput.current?.focus();
    }
  }

  const visibleError = conversationError ?? server.error ?? chat.lastError?.message;

  const titleBlock = facts === undefined ? null : (
    <ConversationTitle facts={facts} opening={loading && selectedConversation === undefined} rename={actions.rename} />
  );

  const sheetContent = mobileRenaming ? (
    <form className="mobile-title-form" onSubmit={(event) => void submitMobileTitle(event)}>
      <label htmlFor="mobile-conversation-title">Conversation title</label>
      <input
        ref={mobileTitleInput}
        id="mobile-conversation-title"
        value={mobileTitleDraft}
        maxLength={MAX_CONVERSATION_TITLE_LENGTH}
        disabled={!actions.rename.enabled}
        onChange={(event) => setMobileTitleDraft(event.target.value)}
      />
      <div>
        <button className="btn ghost" type="button" onClick={() => setMobileRenaming(false)}>
          Cancel
        </button>
        <button
          className="btn primary"
          type="submit"
          disabled={!actions.rename.enabled || mobileTitleDraft.trim().length === 0 || mobileTitleDraft.trim() === title}
        >
          {actions.rename.pending ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  ) : (
    <>
      <div className="mobile-conversation-actions">
        {job !== null && (
          <button
            type="button"
            onClick={() => {
              setMobileActionsOpen(false);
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
            setMobileActionsOpen(false);
            void actions.create.run();
          }}
        >
          {actions.create.pending ? "Creating…" : "New conversation"}
        </button>
        <button type="button" disabled={!actions.rename.enabled} onClick={() => setMobileRenaming(true)}>
          Rename
        </button>
        <button
          type="button"
          disabled={!actions.close.enabled}
          onClick={() => {
            setMobileActionsOpen(false);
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
            setMobileActionsOpen(false);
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

  const conversationActions = selectedWorkspace === undefined || facts === undefined ? null : (
    <>
      {job !== null && (
        <button className="pill job-pill" type="button" onClick={() => onOpenJobRun(job.jobId, job.runId)}>
          <Icon name="clock" size={11} />
          Scheduled job · View run
        </button>
      )}
      <button
        className="btn"
        type="button"
        disabled={!actions.create.enabled}
        title={selectedWorkspace.available && selectedWorkspace.usable
          ? `Start a new conversation in ${selectedWorkspace.name}`
          : "This workspace cannot start conversations"}
        onClick={() => void actions.create.run()}
      >
        <Icon name="plus" />
        <span className="btn-label">{actions.create.pending ? "Creating…" : `New in ${selectedWorkspace.name}`}</span>
      </button>
      <button
        className="btn danger"
        type="button"
        disabled={!actions.remove.enabled}
        title={job !== null
          ? "A scheduled run owns this conversation"
          : canDeleteConversation(selectedConversation?.status ?? selectedSummary!.status)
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
        title={job !== null
          ? "A scheduled run owns this conversation"
          : selectedConversation === undefined
            ? "This conversation is not running"
            : canCloseConversation(selectedConversation.status)
              ? "Close this live session"
              : "Active runs must finish or be aborted before closing"}
        onClick={() => void actions.close.run()}
      >
        {actions.close.pending ? "Closing…" : "Close session"}
      </button>
      <PropertiesPanelToggle panel={panel} />
    </>
  );

  return (
    <main className="conversation-page">
      <TopBar
        title={title}
        {...(facts !== undefined && selectedWorkspace !== undefined ? {
          crumb: {
            label: selectedWorkspace.name,
            onSelect: () => {
              setConversationError(null);
              client.selectConversation(null);
            },
          },
          status: facts.status.ring,
          mobileDetail: (
            <span aria-label={`Conversation security: ${securityLabel}`}>{securityLabel}</span>
          ),
          sheet: {
            open: mobileActionsOpen,
            onOpenChange: (open: boolean) => {
              if (open) setMobileTitleDraft(title);
              setMobileRenaming(false);
              setMobileActionsOpen(open);
            },
            content: sheetContent,
          },
        } : {})}
        connected={connected}
        {...(selectedWorkspace !== undefined && selectedSummary === undefined ? {
          actions: (
            <button
              className="btn primary"
              type="button"
              disabled={!actions.create.enabled || chat.historyError?.workspaceId === selectedWorkspace.id}
              onClick={() => void actions.create.run()}
            >
              <Icon name="plus" />
              {actions.create.pending ? "Creating…" : "New conversation"}
            </button>
          ),
        } : conversationActions === null ? {} : { actions: conversationActions })}
      />

        {selectedWorkspace === undefined ? (
          <section className="welcome-panel">
            <p className="eyebrow">Local agent platform</p>
            <h1>{chat.workspaces.length === 0 ? "Add your first workspace" : "Select a workspace"}</h1>
            <p>
              {chat.workspaces.length === 0
                ? "Register a named project directory to create and find its conversations."
                : "Choose a workspace"}
            </p>
            <button
              className="primary-button welcome-create"
              type="button"
              disabled={!connected}
              onClick={(event) => openSidebar(event.currentTarget)}
            >
              Manage workspaces
            </button>
            <small className="server-version">
              {connected ? "Server connected" : "Connecting to server…"}
              {chat.serverVersion !== null || server.health !== undefined
                ? ` · ChatWCA ${chat.serverVersion ?? server.health?.version ?? ""}`
                : ""}
            </small>
            {visibleError !== undefined && visibleError !== null && (
              <p className="page-error" role="alert">{visibleError}</p>
            )}
          </section>
        ) : selectedSummary === undefined ? (
          <WorkspaceConversationPicker
            workspace={selectedWorkspace}
            conversations={chat.historyWorkspaceId === selectedWorkspace.id ? chat.history : []}
            liveStatuses={liveStatuses}
            connected={connected}
            historyPending={chat.pendingHistoryWorkspaceId === selectedWorkspace.id}
            historyError={chat.historyError?.workspaceId === selectedWorkspace.id
              ? chat.historyError.message
              : null}
            actionPending={pendingAction !== null}
            error={visibleError ?? null}
            onSelect={(summary) => {
              closeSidebar();
              controller.selectConversation(summary);
            }}
          />
        ) : (
          <div className={`conversation-layout${panel.open ? " has-panel" : ""}`}>
            <section className="conversation-content">
              {visibleError !== undefined && visibleError !== null && (
                <div className="page-error conversation-alert" role="alert">{visibleError}</div>
              )}
              {loading && selectedConversation === undefined ? (
                <div className="conversation-placeholder">
                  {titleBlock}
                  <div className="content-empty">
                    <span className="loading-spinner" aria-hidden="true" />
                    <p>Opening conversation…</p>
                  </div>
                </div>
              ) : selectedConversation === undefined ? (
                <div className="conversation-placeholder">
                  {titleBlock}
                  <div className="content-empty">
                    <h2>{selectedSummary.runnable ? "Conversation closed" : "Workspace unavailable"}</h2>
                    <p>
                      {selectedSummary.runnable
                        ? "Select it again to reopen the persisted session."
                        : `Restore ${selectedSummary.cwd} before reopening this session.`}
                    </p>
                  </div>
                </div>
              ) : (
                <div className={`conversation-workspace${(selectedProjection?.networkBlocked.length ?? 0) > 0 ? " has-network-notices" : ""}${searchTarget?.conversationId === selectedConversation.id ? " has-search-notice" : ""}`}>
                  {searchTarget?.conversationId === selectedConversation.id && (
                    <div className="search-message-notice" role="status">
                      <span>{selectedConversation.messages.some((message) => message.entryId === searchTarget.entryId)
                        ? "Opened a cached search match."
                        : "This cached message is no longer on the saved branch. The conversation may have changed; no branch was switched."}</span>
                      {onOpenSearch && <button type="button" onClick={onOpenSearch}>Back to search results</button>}
                    </div>
                  )}
                  {(selectedProjection?.networkBlocked.length ?? 0) > 0 && (
                    <NetworkBlockedNotices
                      notices={selectedProjection?.networkBlocked ?? []}
                      onDismiss={() => client.dismissNetworkBlocked(selectedConversation.id)}
                    />
                  )}
                  <MessageTimeline
                    conversationId={selectedConversation.id}
                    focusEntryId={searchTarget?.conversationId === selectedConversation.id ? searchTarget.entryId : null}
                    messages={selectedConversation.messages}
                    notices={selectedProjection?.notices ?? []}
                    queue={selectedConversation.queue}
                    streaming={selectedConversation.status === "streaming"}
                    cwd={selectedConversation.cwd}
                    header={titleBlock}
                    canFork={actions.branch.enabled}
                    forkingEntryId={actions.branch.pending?.kind === "fork" && actions.branch.pending.conversationId === selectedConversation.id
                      ? actions.branch.pending.entryId
                      : null}
                    rewindingEntryId={actions.branch.pending?.kind === "rewind" && actions.branch.pending.conversationId === selectedConversation.id
                      ? actions.branch.pending.entryId
                      : null}
                    onFork={(entryId) => void actions.branch.fork(entryId)}
                    onRewind={(entryId) => void actions.branch.rewind(entryId)}
                  />
                  <DraftComposer
                    key={selectedConversation.id}
                    client={client}
                    conversationId={selectedConversation.id}
                    status={selectedConversation.status}
                    queue={selectedConversation.queue}
                    connected={connected && !selectedWorkspaceUnavailable && pendingAction === null}
                    mutationLocked={selectedConversation.owner?.kind === "scheduled-job"}
                    {...(server.config === undefined ? {} : {
                      imageLimits: {
                        maxImages: server.config.maxImages,
                        maxImageBytes: server.config.maxImageBytes,
                        maxTotalImageBytes: server.config.maxTotalImageBytes,
                      },
                    })}
                    onPrompt={actions.prompt}
                    onAbort={actions.abort}
                    onError={(error) => setConversationError(errorMessage(error, "Unable to send the command."))}
                  />
                </div>
              )}
            </section>
            {facts !== undefined && (
              <PropertiesPanel panel={panel}>
                <ConversationProperties facts={facts} onOpenJobRun={onOpenJobRun} />
              </PropertiesPanel>
            )}
          </div>
        )}
    </main>
  );
}
