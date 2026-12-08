import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import {
  MAX_CONVERSATION_TITLE_LENGTH,
  type ConversationSummary,
  type PublicConfig,
  type UiImage,
} from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import type { ChatViewState } from "../api/view-state.js";
import { useShell } from "./AppShell.js";
import { DraftComposer } from "./DraftComposer.js";
import { ConversationHeader } from "./ConversationHeader.js";
import { TopBar } from "./TopBar.js";
import { WorkspaceConversationPicker } from "./WorkspaceConversationPicker.js";
import type { ConversationController } from "./useConversationController.js";
import { conversationRingState } from "./ui/StatusRing.js";
import { Icon } from "./ui/icons.js";
import { CONVERSATION_HISTORY_DISCLOSURE } from "./conversation-history.js";
import { MessageTimeline, type SearchMessageTarget } from "./MessageTimeline.js";
import { NetworkBlockedNotices } from "./NetworkBlockedNotices.js";
import {
  canCloseConversation,
  canDeleteConversation,
  type PromptAction,
} from "./chat-interactions.js";
import { conversationTitle } from "./conversation-list.js";
import { summaryFromProjection } from "./recent-conversations.js";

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

function mobileSecurityLabel(conversation: ChatViewState["conversations"][string]["conversation"] | undefined): string {
  if (conversation === undefined) return "Loading security profile…";
  if (conversation.securityProfile !== "workspace-sandboxed") return "Unrestricted";
  return conversation.networkPolicy === "managed-egress"
    ? "Sandboxed · Managed egress"
    : "Sandboxed · Network isolated";
}

function mobileContextLabel(conversation: ChatViewState["conversations"][string]["conversation"] | undefined): string {
  const usage = conversation?.contextUsage;
  if (usage === undefined || usage === null) return "—";
  const window = usage.contextWindow < 1_000
    ? String(usage.contextWindow)
    : `${Math.round(usage.contextWindow / 1_000)}k`;
  return `${usage.percent === null ? "?" : `${usage.percent.toFixed(1)}%`}/${window}`;
}

export function ConversationsPage({ client, chat, server, controller, onOpenSearch, onOpenJobRun, searchTarget }: ConversationsPageProps) {
  const { openSidebar, closeSidebar } = useShell();
  const {
    pendingAction,
    isPending,
    runExclusive,
    loadingConversationId,
    conversationError,
    setConversationError,
  } = controller;
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [mobileRenaming, setMobileRenaming] = useState(false);
  const [mobileTitleDraft, setMobileTitleDraft] = useState("");
  const mobileTitleInput = useRef<HTMLInputElement>(null);
  const focusComposerConversationIdRef = useRef<string | null>(null);
  const [branchAction, setBranchAction] = useState<{
    readonly kind: "fork" | "rewind";
    readonly conversationId: string;
    readonly entryId: string;
  } | null>(null);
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
  const selectedWorkspaceBlocked = selectedWorkspace !== undefined &&
    selectedWorkspace.available && !selectedWorkspace.usable;
  const selectedProjection = chat.selectedConversationId === null
    ? undefined
    : chat.conversations[chat.selectedConversationId];
  const selectedConversation = selectedProjection?.conversation;
  const selectedSummary = chat.history.find(
    (conversation) => conversation.id === chat.selectedConversationId,
  ) ?? (selectedConversation === undefined ? undefined : summaryFromProjection(selectedConversation));
  const mobileTitle = selectedSummary === undefined
    ? selectedWorkspace?.name ?? "ChatWCA"
    : selectedConversation?.title.trim() || conversationTitle(selectedSummary);
  const mobileStatus = selectedConversation?.status ?? selectedSummary?.status;
  const mobileOwner = selectedConversation?.owner ?? selectedSummary?.owner;
  const mobileMutationLocked = mobileOwner?.kind === "scheduled-job";
  const mobileCloseEnabled = !mobileMutationLocked && selectedConversation !== undefined &&
    canCloseConversation(selectedConversation.status);
  const mobileDeleteEnabled = !mobileMutationLocked && mobileStatus !== undefined &&
    canDeleteConversation(mobileStatus);
  const mobileRenameEnabled = !mobileMutationLocked && selectedConversation !== undefined &&
    connected && loadingConversationId !== selectedSummary?.id && pendingAction === null;
  const mobileCreateEnabled = selectedWorkspace?.available === true && selectedWorkspace.usable;

  useEffect(() => {
    setMobileActionsOpen(false);
    setMobileRenaming(false);
    setMobileTitleDraft(mobileTitle);
  }, [selectedSummary?.id]);

  useEffect(() => {
    if (mobileRenaming) mobileTitleInput.current?.select();
  }, [mobileRenaming]);

  useEffect(() => {
    if (selectedConversation?.id !== focusComposerConversationIdRef.current) return;
    const composer = document.getElementById("conversation-composer");
    if (!(composer instanceof HTMLTextAreaElement) || composer.disabled) return;
    composer.focus();
    focusComposerConversationIdRef.current = null;
  }, [connected, pendingAction, selectedConversation?.id]);

  async function createConversation(): Promise<void> {
    const workspace = selectedWorkspace;
    if (
      workspace === undefined ||
      !workspace.available ||
      !workspace.usable ||
      selectedWorkspaceUnavailable
    ) {
      setConversationError("Select a usable workspace before creating a conversation.");
      return;
    }
    setConversationError(null);
    try {
      const result = await runExclusive("conversation.create", () => client.send<"conversation.create">({
        type: "conversation.create",
        workspaceId: workspace.id,
      }));
      focusComposerConversationIdRef.current = result.conversation.id;
      client.selectConversation(result.conversation.id);
      closeSidebar();
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to create the conversation."));
    }
  }

  async function prompt(
    action: PromptAction,
    text: string,
    images: readonly UiImage[],
  ): Promise<void> {
    const conversationId = selectedConversation?.id;
    if (conversationId === undefined) throw new Error("The conversation is not open.");
    if (selectedWorkspaceUnavailable) throw new Error("The workspace directory is unavailable.");
    setConversationError(null);
    const input = { conversationId, text, images: [...images] };
    switch (action) {
      case "prompt.submit":
        await client.send({ type: action, ...input });
        break;
      case "prompt.steer":
        await client.send({ type: action, ...input });
        break;
      case "prompt.followUp":
        await client.send({ type: action, ...input });
        break;
    }
  }

  async function abortConversation(): Promise<void> {
    if (selectedConversation === undefined || isPending()) return;
    setConversationError(null);
    try {
      await runExclusive("conversation.abort", () => client.send({
        type: "conversation.abort",
        conversationId: selectedConversation.id,
      }));
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to abort the conversation."));
    }
  }

  async function forkConversation(entryId: string): Promise<void> {
    if (
      selectedConversation === undefined ||
      selectedConversation.status !== "idle" ||
      branchAction !== null ||
      isPending() ||
      selectedWorkspaceUnavailable ||
      selectedWorkspaceBlocked
    ) return;

    const conversationId = selectedConversation.id;
    setBranchAction({ kind: "fork", conversationId, entryId });
    setConversationError(null);
    try {
      await runExclusive("conversation.fork", () => client.forkConversation(conversationId, entryId));
      closeSidebar();
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to fork the conversation."));
    } finally {
      setBranchAction(null);
    }
  }

  async function rewindConversation(entryId: string): Promise<void> {
    if (
      selectedConversation === undefined ||
      selectedConversation.status !== "idle" ||
      branchAction !== null ||
      isPending() ||
      selectedWorkspaceUnavailable ||
      selectedWorkspaceBlocked
    ) return;

    const title = selectedConversation.title.trim() || "Untitled conversation";
    const confirmed = window.confirm(
      `Rewind “${title}” to this message for all members? The current conversation will be permanently deleted, and this message will be copied into the new conversation’s composer as an unattributed draft until submitted. This cannot be undone.`,
    );
    if (!confirmed) return;

    const conversationId = selectedConversation.id;
    setBranchAction({ kind: "rewind", conversationId, entryId });
    setConversationError(null);
    try {
      await runExclusive("conversation.rewind", () => client.rewindConversation(conversationId, entryId));
      closeSidebar();
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to rewind the conversation."));
    } finally {
      setBranchAction(null);
    }
  }

  async function renameConversation(title: string): Promise<void> {
    if (selectedConversation === undefined || isPending()) return;
    setConversationError(null);
    try {
      await runExclusive("conversation.rename", () => client.send({
        type: "conversation.rename",
        conversationId: selectedConversation.id,
        title,
      }));
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to rename the conversation."));
      throw error;
    }
  }

  async function closeConversation(): Promise<void> {
    if (selectedConversation === undefined || isPending()) return;
    if (!window.confirm("Close the shared runtime for all members? This releases the runtime rather than hiding a personal tab. Saved history is retained.")) return;
    setConversationError(null);
    try {
      await runExclusive("conversation.close", () => client.send({
        type: "conversation.close",
        conversationId: selectedConversation.id,
      }));
      client.selectConversation(null);
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to close the conversation."));
    }
  }

  async function deleteConversation(): Promise<void> {
    if (selectedSummary === undefined || isPending()) return;
    const confirmed = window.confirm(
      `Delete “${selectedSummary.title.trim() || "Untitled conversation"}” for all members? This cannot be undone. Workspace membership is unchanged.`,
    );
    if (!confirmed) return;

    setConversationError(null);
    try {
      await runExclusive("conversation.delete", async () => {
        if (selectedConversation !== undefined) {
          await client.send({
            type: "conversation.close",
            conversationId: selectedConversation.id,
          });
        }
        await client.send({
          type: "conversation.delete",
          workspaceId: selectedSummary.workspaceId,
          conversationId: selectedSummary.id,
        });
      });
      client.clearDraft(selectedSummary.id);
      client.selectConversation(null);
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to delete the conversation."));
    }
  }

  async function submitMobileTitle(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const title = mobileTitleDraft.trim();
    if (!mobileRenameEnabled || title.length === 0 || title === mobileTitle) return;
    try {
      await renameConversation(title);
      setMobileActionsOpen(false);
      setMobileRenaming(false);
    } catch {
      mobileTitleInput.current?.focus();
    }
  }

  const visibleError = conversationError ?? server.error ?? chat.lastError?.message;

  const sheetContent = (
    <>
      {mobileRenaming ? (
        <form className="mobile-title-form" onSubmit={(event) => void submitMobileTitle(event)}>
          <label htmlFor="mobile-conversation-title">Conversation title</label>
          <input
            ref={mobileTitleInput}
            id="mobile-conversation-title"
            value={mobileTitleDraft}
            maxLength={MAX_CONVERSATION_TITLE_LENGTH}
            disabled={!mobileRenameEnabled}
            onChange={(event) => setMobileTitleDraft(event.target.value)}
          />
          <div>
            <button
              type="button"
              onClick={() => {
                setMobileRenaming(false);
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!mobileRenameEnabled || mobileTitleDraft.trim().length === 0 || mobileTitleDraft.trim() === mobileTitle}
            >
              {pendingAction === "conversation.rename" ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      ) : (
        <>
          <dl className="mobile-conversation-facts">
            <div><dt>Workspace</dt><dd>{selectedWorkspace?.name ?? "—"}</dd></div>
            <div><dt>Model</dt><dd>{selectedConversation?.model?.name ?? selectedConversation?.model?.id ?? "—"}</dd></div>
            <div><dt>Context</dt><dd>{mobileContextLabel(selectedConversation)}</dd></div>
            <div><dt>Security</dt><dd>{mobileSecurityLabel(selectedConversation)}</dd></div>
            <div><dt>HTTP tools</dt><dd>{selectedConversation === undefined
              ? "—"
              : selectedConversation.effectiveHttpTools.join(", ") || "None"}</dd></div>
            <div className="mobile-conversation-history-fact"><dt>Conversation history tools</dt><dd>{selectedConversation === undefined
              ? "—"
              : selectedConversation.effectiveConversationTools.join(", ") || "None"}</dd></div>
          </dl>
          {selectedConversation?.effectiveConversationTools.length ? (
            <p className="workspace-form-help mobile-conversation-history-disclosure">{CONVERSATION_HISTORY_DISCLOSURE}</p>
          ) : null}
          <div className="mobile-conversation-actions">
            {mobileOwner?.kind === "scheduled-job" && (
              <button
                type="button"
                onClick={() => {
                  setMobileActionsOpen(false);
                  onOpenJobRun(mobileOwner.jobId, mobileOwner.runId);
                }}
              >
                View scheduled run
              </button>
            )}
            <button
              type="button"
              disabled={!connected || pendingAction !== null || !mobileCreateEnabled}
              onClick={() => {
                setMobileActionsOpen(false);
                void createConversation();
              }}
            >
              {pendingAction === "conversation.create" ? "Creating…" : "New conversation"}
            </button>
            <button
              type="button"
              disabled={!mobileRenameEnabled}
              onClick={() => setMobileRenaming(true)}
            >
              Rename
            </button>
            <button
              type="button"
              disabled={!connected || pendingAction !== null || !mobileCloseEnabled}
              onClick={() => {
                setMobileActionsOpen(false);
                void closeConversation();
              }}
            >
              {pendingAction === "conversation.close" ? "Closing…" : "Close"}
            </button>
            <button
              className="mobile-delete-action"
              type="button"
              disabled={!connected || pendingAction !== null || !mobileDeleteEnabled}
              onClick={() => {
                setMobileActionsOpen(false);
                void deleteConversation();
              }}
            >
              {pendingAction === "conversation.delete" ? "Deleting…" : "Delete"}
            </button>
          </div>
        </>
      )}
    </>
  );

  return (
    <main className="conversation-page">
      <TopBar
        title={selectedSummary !== undefined
          ? mobileTitle
          : selectedWorkspace?.name ?? "Conversations"}
        {...(selectedSummary !== undefined && selectedWorkspace !== undefined ? {
          crumb: {
            label: selectedWorkspace.name,
            onSelect: () => {
              setConversationError(null);
              client.selectConversation(null);
            },
          },
        } : {})}
        {...(mobileStatus === undefined ? {} : {
          status: conversationRingState(mobileStatus, mobileOwner?.kind === "scheduled-job"),
          mobileDetail: (
            <span aria-label={`Conversation security: ${mobileSecurityLabel(selectedConversation)}`}>
              {mobileSecurityLabel(selectedConversation)}
            </span>
          ),
        })}
        connected={connected}
        {...(selectedWorkspace !== undefined && selectedSummary === undefined ? {
          actions: (
            <button
              className="btn primary"
              type="button"
              disabled={!connected || pendingAction !== null || !mobileCreateEnabled ||
                chat.historyError?.workspaceId === selectedWorkspace.id}
              onClick={() => void createConversation()}
            >
              <Icon name="plus" />
              {pendingAction === "conversation.create" ? "Creating…" : "New conversation"}
            </button>
          ),
        } : {})}
        {...(selectedSummary === undefined ? {} : {
          sheet: {
            open: mobileActionsOpen,
            onOpenChange: (open: boolean) => {
              if (open) setMobileTitleDraft(mobileTitle);
              setMobileRenaming(false);
              setMobileActionsOpen(open);
            },
            content: sheetContent,
          },
        })}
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
          <>
            <ConversationHeader
              conversation={selectedConversation}
              summary={selectedSummary}
              workspace={selectedWorkspace}
              loading={loadingConversationId === selectedSummary.id}
              connected={connected}
              actionPending={pendingAction === null
                ? null
                : pendingAction === "conversation.create"
                  ? "create"
                  : pendingAction === "conversation.close"
                    ? "close"
                    : pendingAction === "conversation.delete"
                      ? "delete"
                      : pendingAction === "conversation.rename"
                        ? "rename"
                        : "other"}
              onRename={renameConversation}
              onCreate={() => void createConversation()}
              onClose={() => void closeConversation()}
              onDelete={() => void deleteConversation()}
              onOpenJobRun={onOpenJobRun}
            />
            <section className="conversation-content">
              {visibleError !== undefined && visibleError !== null && (
                <div className="page-error conversation-alert" role="alert">{visibleError}</div>
              )}
              {loadingConversationId === selectedSummary.id && selectedConversation === undefined ? (
                <div className="content-empty">
                  <span className="loading-spinner" aria-hidden="true" />
                  <p>Opening conversation…</p>
                </div>
              ) : selectedConversation === undefined ? (
                <div className="content-empty">
                  <h2>{selectedSummary.runnable ? "Conversation closed" : "Workspace unavailable"}</h2>
                  <p>
                    {selectedSummary.runnable
                      ? "Select it again to reopen the persisted session."
                      : `Restore ${selectedSummary.cwd} before reopening this session.`}
                  </p>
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
                    canFork={connected && selectedConversation.owner === undefined && !selectedWorkspaceUnavailable && !selectedWorkspaceBlocked && pendingAction === null && selectedConversation.status === "idle"}
                    forkingEntryId={branchAction?.kind === "fork" && branchAction.conversationId === selectedConversation.id
                      ? branchAction.entryId
                      : null}
                    rewindingEntryId={branchAction?.kind === "rewind" && branchAction.conversationId === selectedConversation.id
                      ? branchAction.entryId
                      : null}
                    onFork={(entryId) => void forkConversation(entryId)}
                    onRewind={(entryId) => void rewindConversation(entryId)}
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
                    onPrompt={prompt}
                    onAbort={abortConversation}
                    onError={(error) => setConversationError(errorMessage(error, "Unable to send the command."))}
                  />
                </div>
              )}
            </section>
          </>
        )}
    </main>
  );
}
