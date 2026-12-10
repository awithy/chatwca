import * as React from "react";
import { useMemo, useState } from "react";

import type { AccountSummary } from "../../../shared/auth.js";
import type { UserConfig } from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import type { ChatViewState } from "../api/view-state.js";
import { AppShell, useShell } from "./AppShell.js";
import { AppSidebar } from "./AppSidebar.js";
import { ConversationTopBarActions, ConversationView, useConversationSheet } from "./ConversationChrome.js";
import { ConversationTitle } from "./ConversationTitle.js";
import { DraftComposer } from "./DraftComposer.js";
import { JumpSwitcher, useJumpSwitcher } from "./JumpSwitcher.js";
import { MessageTimeline, type SearchMessageTarget } from "./MessageTimeline.js";
import { usePropertiesPanel } from "./PropertiesPanel.js";
import { RecentConversations } from "./RecentConversations.js";
import { ScopedUserSearch } from "./ScopedUserSearch.js";
import { TopBar } from "./TopBar.js";
import { UserWorkspaceList } from "./UserWorkspaceList.js";
import { WorkspaceConversationPicker } from "./WorkspaceConversationPicker.js";
import { conversationFacts } from "./conversation-facts.js";
import {
  mergeUserRecentConversations,
  recentHistorySource,
  sidebarRecentConversations,
  userSummaryFromProjection,
} from "./recent-conversations.js";
import { USER_DISCLOSURES } from "./user-disclosures.js";
import { Icon } from "./ui/icons.js";
import { useConversationActions } from "./useConversationActions.js";
import { useUserConversationController, type UserConversationController } from "./useUserConversationController.js";

export { USER_DISCLOSURES };

export interface UserConversationsPageProps {
  readonly client: ChatSocketClient;
  readonly chat: ChatViewState;
  readonly config: UserConfig | undefined;
  readonly error: string | undefined;
  readonly user: AccountSummary;
  readonly onSignOut: () => void;
}

const JUMP_CONVERSATION_SOURCE_LIMIT = 50;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * The user-role page on the shared shell (design doc §6.9). It deliberately consumes only user
 * projections (`userWorkspaces`, `userHistory`, `userRecent`, `userConversations`): no host paths, mounts or
 * tool names, and no admin-form fallbacks.
 */
export function UserConversationsPage({ client, chat, config, error, user, onSignOut }: UserConversationsPageProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const controller = useUserConversationController(client);
  const jump = useJumpSwitcher();
  // Jump keeps broader coverage independently of the shared sidebar listing.
  const jumpConversations = useMemo(() => mergeUserRecentConversations(
    recentHistorySource(
      chat.userRecent?.conversations,
      chat.historyWorkspaceId === chat.selectedWorkspaceId ? chat.userHistory : [],
    ),
    Object.values(chat.userConversations),
    JUMP_CONVERSATION_SOURCE_LIMIT,
  ), [chat.historyWorkspaceId, chat.selectedWorkspaceId, chat.userConversations, chat.userHistory, chat.userRecent]);
  const recent = useMemo(() => sidebarRecentConversations(
    chat.userRecent?.conversations,
    chat.historyWorkspaceId === chat.selectedWorkspaceId ? chat.userHistory : [],
    Object.values(chat.userConversations),
  ), [chat.historyWorkspaceId, chat.selectedWorkspaceId, chat.userConversations, chat.userHistory, chat.userRecent]);
  const selectedWorkspace = chat.userWorkspaces.find((workspace) => workspace.id === chat.selectedWorkspaceId) ?? null;

  const sidebar = (
    <AppSidebar
      user={user}
      connection={chat.connection}
      section="conversations"
      searchEnabled={false}
      onNavigate={() => undefined}
      onSignOut={onSignOut}
      onJump={jump.open}
    >
      <RecentConversations
        conversations={recent}
        workspaces={chat.userWorkspaces}
        selectedConversationId={chat.selectedConversationId}
        selectedWorkspace={selectedWorkspace}
        disabled={controller.pendingAction !== null}
        onOpen={(conversation) => {
          setSidebarOpen(false);
          controller.openRecentConversation(conversation.summary);
        }}
        onShowAll={() => {
          setSidebarOpen(false);
          controller.setConversationError(null);
          client.selectConversation(null);
        }}
      />
      <UserWorkspaceList
        workspaces={chat.userWorkspaces}
        selectedWorkspaceId={chat.selectedWorkspaceId}
        counts={chat.userRecent?.counts}
        disabled={controller.pendingAction !== null}
        onSelectWorkspace={(workspaceId) => {
          setSidebarOpen(false);
          void controller.changeWorkspace(workspaceId).catch((cause: unknown) => {
            controller.setConversationError(errorMessage(cause, "Unable to load conversations."));
          });
        }}
      />
    </AppSidebar>
  );

  return (
    <AppShell sidebar={sidebar} sidebarOpen={sidebarOpen} onSidebarOpenChange={setSidebarOpen}>
      {jump.isOpen && (
        <JumpSwitcher
          conversations={jumpConversations}
          workspaces={chat.userWorkspaces}
          sections={[]}
          searchEnabled={false}
          returnFocusRef={jump.returnFocusRef}
          onClose={jump.close}
          onSelect={(option) => {
            setSidebarOpen(false);
            if (controller.pendingAction !== null) return;
            if (option.kind === "conversation") {
              controller.openRecentConversation(option.conversation.summary);
            } else if (option.kind === "workspace") {
              void controller.changeWorkspace(option.workspace.id).catch((cause: unknown) => {
                controller.setConversationError(errorMessage(cause, "Unable to load conversations."));
              });
            }
          }}
        />
      )}
      <UserConversationMain client={client} chat={chat} config={config} error={error} controller={controller} />
    </AppShell>
  );
}

function UserConversationMain({ client, chat, config, error, controller }: {
  readonly client: ChatSocketClient;
  readonly chat: ChatViewState;
  readonly config: UserConfig | undefined;
  readonly error: string | undefined;
  readonly controller: UserConversationController;
}) {
  const { openSidebar, closeSidebar } = useShell();
  const [searchTarget, setSearchTarget] = useState<SearchMessageTarget | null>(null);
  const connected = chat.connection === "connected";
  const workspace = chat.userWorkspaces.find((item) => item.id === chat.selectedWorkspaceId);
  const workspaceUnavailable = workspace !== undefined && !workspace.available;
  const conversation = chat.selectedConversationId === null ? undefined : chat.userConversations[chat.selectedConversationId];
  const summary = chat.userHistory.find((item) => item.id === chat.selectedConversationId) ??
    (conversation === undefined ? undefined : userSummaryFromProjection(conversation));
  const facts = summary === undefined || workspace === undefined
    ? undefined
    : conversationFacts({ role: "user", conversation, summary, workspace });
  const actions = useConversationActions({
    role: "user",
    client,
    controller,
    connected,
    workspace,
    workspaceUnavailable,
    summary,
    conversation,
    onNavigate: closeSidebar,
  });
  const panel = usePropertiesPanel(summary?.id ?? null);
  const liveStatuses = useMemo(
    () => Object.fromEntries(Object.entries(chat.userConversations).map(([id, item]) => [id, item.status])),
    [chat.userConversations],
  );
  const loading = summary !== undefined && controller.loadingConversationId === summary.id;
  const visibleError = controller.conversationError ?? error ?? chat.lastError?.message;
  const searchEnabled = config?.search?.mode === "optional";
  const title = facts?.title ?? workspace?.name ?? "Conversations";
  const securityLabel = facts?.security?.label ?? (facts?.live === false ? "Unavailable while closed" : "Loading security profile…");

  function openSearchResult(workspaceId: string, conversationId: string, entryId: string): Promise<boolean> {
    return client.openGeneratedConversation(workspaceId, conversationId).then((opened) => {
      if (opened) setSearchTarget({ conversationId, entryId });
      return opened;
    });
  }
  const search = (variant: "bar" | "sheet") => workspace !== undefined && searchEnabled
    ? <ScopedUserSearch key={`${workspace.id}-${variant}`} workspaceId={workspace.id} variant={variant} onOpenResult={openSearchResult} />
    : null;

  const titleBlock = facts === undefined ? null : (
    <ConversationTitle facts={facts} opening={loading && conversation === undefined} rename={actions.rename} />
  );
  const sheet = useConversationSheet({ facts, actions, leading: search("sheet") });

  return (
    <main className="conversation-page user-conversation-page">
      <TopBar
        title={title}
        {...(facts !== undefined && workspace !== undefined ? {
          crumb: {
            label: workspace.name,
            onSelect: () => {
              controller.setConversationError(null);
              client.selectConversation(null);
            },
          },
          status: facts.status.ring,
          mobileDetail: <span aria-label={`Conversation security: ${securityLabel}`}>{securityLabel}</span>,
          sheet,
        } : {})}
        connected={connected}
        {...(workspace !== undefined && summary === undefined ? {
          actions: (
            <>
              {search("bar")}
              <button
                className="btn primary"
                type="button"
                disabled={!actions.create.enabled || chat.historyError?.workspaceId === workspace.id}
                onClick={() => void actions.create.run()}
              >
                <Icon name="plus" />
                {actions.create.pending ? "Creating…" : "New conversation"}
              </button>
            </>
          ),
        } : workspace === undefined || facts === undefined ? {} : {
          actions: (
            <ConversationTopBarActions
              facts={facts}
              workspace={workspace}
              actions={actions}
              panel={panel}
              leading={search("bar")}
              closeTitle="Closing releases the shared runtime for all members, rather than hiding a personal tab."
            />
          ),
        })}
      />

      {workspace === undefined ? (
        <section className="welcome-panel">
          <span className="empty-icon" aria-hidden="true"><Icon name="chat" /></span>
          <h1>{chat.userWorkspaces.length === 0 ? "Nothing to show yet" : "Select a workspace"}</h1>
          <p>
            {chat.userWorkspaces.length === 0
              ? "No workspaces assigned; contact an administrator"
              : "Select an assigned workspace."}
          </p>
          {chat.userWorkspaces.length > 0 && (
            <button className="btn primary welcome-create" type="button" onClick={(event) => openSidebar(event.currentTarget)}>
              Choose a workspace
            </button>
          )}
          {visibleError !== undefined && visibleError !== null && (
            <p className="page-error" role="alert">{visibleError}</p>
          )}
        </section>
      ) : summary === undefined ? (
        <WorkspaceConversationPicker
          workspace={workspace}
          conversations={chat.historyWorkspaceId === workspace.id ? chat.userHistory : []}
          liveStatuses={liveStatuses}
          connected={connected}
          historyPending={chat.pendingHistoryWorkspaceId === workspace.id}
          historyError={chat.historyError?.workspaceId === workspace.id ? chat.historyError.message : null}
          actionPending={controller.pendingAction !== null}
          error={visibleError ?? null}
          onSelect={(selected) => {
            closeSidebar();
            controller.selectConversation(selected);
          }}
        />
      ) : (
        <ConversationView
          facts={facts}
          panel={panel}
          error={visibleError}
          titleBlock={titleBlock}
          opening={loading && conversation === undefined}
          closed={conversation === undefined ? {
            runnable: summary.runnable,
            unavailableHint: "This conversation is unavailable.",
          } : null}
        >
          {conversation !== undefined && (
            <div className={`conversation-workspace${searchTarget?.conversationId === conversation.id ? " has-search-notice" : ""}`}>
              {searchTarget?.conversationId === conversation.id && (
                <div className="search-message-notice" role="status">
                  <span>{conversation.messages.some((message) => message.entryId === searchTarget.entryId)
                    ? "Opened a cached search match."
                    : "This cached message is no longer on the saved branch. The conversation may have changed; no branch was switched."}</span>
                </div>
              )}
              <MessageTimeline
                conversationId={conversation.id}
                focusEntryId={searchTarget?.conversationId === conversation.id ? searchTarget.entryId : null}
                messages={conversation.messages}
                notices={[]}
                queue={conversation.queue}
                streaming={conversation.status === "streaming"}
                cwd={workspace.name}
                header={titleBlock}
                canFork={actions.branch.enabled}
                forkingEntryId={actions.branch.pending?.kind === "fork" && actions.branch.pending.conversationId === conversation.id
                  ? actions.branch.pending.entryId
                  : null}
                rewindingEntryId={actions.branch.pending?.kind === "rewind" && actions.branch.pending.conversationId === conversation.id
                  ? actions.branch.pending.entryId
                  : null}
                onFork={(entryId) => void actions.branch.fork(entryId)}
                onRewind={(entryId) => void actions.branch.rewind(entryId)}
              />
              <DraftComposer
                key={conversation.id}
                client={client}
                conversationId={conversation.id}
                status={conversation.status}
                queue={conversation.queue}
                connected={connected && workspace.available && workspace.usable && config !== undefined && controller.pendingAction === null}
                mutationLocked={conversation.mutationLocked}
                {...(config === undefined ? {} : {
                  imageLimits: {
                    maxImages: config.maxImages,
                    maxImageBytes: config.maxImageBytes,
                    maxTotalImageBytes: config.maxTotalImageBytes,
                  },
                })}
                onPrompt={actions.prompt}
                onAbort={actions.abort}
                onError={(cause) => controller.setConversationError(errorMessage(cause, "Unable to send the command."))}
              />
            </div>
          )}
        </ConversationView>
      )}
    </main>
  );
}
