import * as React from "react";
import { useMemo } from "react";

import type { PublicConfig } from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import type { ChatViewState } from "../api/view-state.js";
import { useShell } from "./AppShell.js";
import { ConversationTopBarActions, ConversationView, useConversationSheet } from "./ConversationChrome.js";
import { ConversationTitle } from "./ConversationTitle.js";
import { DraftComposer } from "./DraftComposer.js";
import { MessageTimeline, type SearchMessageTarget } from "./MessageTimeline.js";
import { NetworkBlockedNotices } from "./NetworkBlockedNotices.js";
import { usePropertiesPanel } from "./PropertiesPanel.js";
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
    role: "admin",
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
  const loading = selectedSummary !== undefined && loadingConversationId === selectedSummary.id;
  const securityLabel = facts?.security?.label ?? (facts?.live === false ? "Unavailable while closed" : "Loading security profile…");

  const visibleError = conversationError ?? server.error ?? chat.lastError?.message;

  const titleBlock = facts === undefined ? null : (
    <ConversationTitle facts={facts} opening={loading && selectedConversation === undefined} rename={actions.rename} />
  );
  const sheet = useConversationSheet({ facts, actions, onOpenJobRun });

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
          sheet,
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
        } : selectedWorkspace === undefined || facts === undefined ? {} : {
          actions: (
            <ConversationTopBarActions
              facts={facts}
              workspace={selectedWorkspace}
              actions={actions}
              panel={panel}
              onOpenJobRun={onOpenJobRun}
            />
          ),
        })}
      />

        {selectedWorkspace === undefined ? (
          <section className="welcome-panel">
            <span className="empty-icon" aria-hidden="true"><Icon name="chat" /></span>
            <h1>{chat.workspaces.length === 0 ? "Add your first workspace" : "Select a workspace"}</h1>
            <p>
              {chat.workspaces.length === 0
                ? "Register a named project directory to create and find its conversations."
                : "Choose a workspace"}
            </p>
            <button
              className="btn primary welcome-create"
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
          <ConversationView
            facts={facts}
            panel={panel}
            error={visibleError}
            titleBlock={titleBlock}
            opening={loading && selectedConversation === undefined}
            closed={selectedConversation === undefined ? {
              runnable: selectedSummary.runnable,
              unavailableHint: `Restore ${selectedSummary.cwd} before reopening this session.`,
            } : null}
            onOpenJobRun={onOpenJobRun}
          >
            {selectedConversation !== undefined && (
              <div className={`conversation-workspace${(selectedProjection?.networkBlocked.length ?? 0) > 0 ? " has-network-notices" : ""}${searchTarget?.conversationId === selectedConversation.id ? " has-search-notice" : ""}`}>
                {searchTarget?.conversationId === selectedConversation.id && (
                  <div className="search-message-notice" role="status">
                    <span>{selectedConversation.messages.some((message) => message.entryId === searchTarget.entryId)
                      ? "Opened a cached search match."
                      : "This cached message is no longer on the saved branch. The conversation may have changed; no branch was switched."}</span>
                    {onOpenSearch && <button type="button" className="btn" onClick={onOpenSearch}>Back to search results</button>}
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
          </ConversationView>
        )}
    </main>
  );
}
