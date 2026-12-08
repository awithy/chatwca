import { useState } from "react";
import type { AccountSummary } from "../../../shared/auth.js";
import type { UserConfig, UserConversationSummary } from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import type { ChatViewState } from "../api/view-state.js";
import { DraftComposer } from "./DraftComposer.js";
import { MessageTimeline, type SearchMessageTarget } from "./MessageTimeline.js";
import { ScopedUserSearch } from "./ScopedUserSearch.js";

export const USER_DISCLOSURES = {
  remote_provider_execution: "Conversation content may be sent to the configured model provider.",
  administrator_data_grants: "Administrator-configured tools and data grants may expose additional information to this workspace.",
  managed_egress: "Tools may send workspace content to administrator-approved external destinations.",
} as const;

/** Deliberately consumes only user projections; no host paths or admin-form fallbacks. */
export function UserConversationsPage({ client, chat, config, error, user, onSignOut }: {
  readonly client: ChatSocketClient;
  readonly chat: ChatViewState;
  readonly config: UserConfig | undefined;
  readonly error: string | undefined;
  readonly user: AccountSummary;
  readonly onSignOut: () => void;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [searchTarget, setSearchTarget] = useState<SearchMessageTarget | null>(null);
  const [pending, setPending] = useState(false);
  const workspace = chat.userWorkspaces.find((item) => item.id === chat.selectedWorkspaceId);
  const conversation = chat.selectedConversationId ? chat.userConversations[chat.selectedConversationId] : undefined;
  const connected = chat.connection === "connected";
  async function perform(operation: () => Promise<unknown>): Promise<void> {
    if (pending) return;
    setPending(true); setFailure(null);
    try { await operation(); } catch (cause) { setFailure(cause instanceof Error ? cause.message : "The action failed."); }
    finally { setPending(false); }
  }
  async function open(summary: UserConversationSummary): Promise<void> {
    if (!summary.runnable) throw new Error("This conversation is unavailable.");
    await client.send(summary.status === "closed" ? { type: "conversation.open", workspaceId: summary.workspaceId, conversationId: summary.id } : { type: "conversation.state", conversationId: summary.id });
    client.selectConversation(summary.id);
  }
  async function branch(entryId: string, rewind: boolean): Promise<void> {
    if (!conversation) return;
    if (rewind && !window.confirm("Rewind this shared conversation? This replaces its active branch for all members. The selected message becomes an unattributed draft until you submit it.")) return;
    if (rewind) await client.rewindConversation(conversation.id, entryId);
    else await client.forkConversation(conversation.id, entryId);
  }
  return <div className="user-shell">
    <aside className="user-sidebar" aria-label="Workspaces and conversations">
      <h1>Workspaces</h1>
      {chat.userWorkspaces.length === 0 && <p>No workspaces assigned; contact an administrator</p>}
      <ul>{chat.userWorkspaces.map((item) => <li key={item.id}><button aria-pressed={item.id === workspace?.id} onClick={() => void perform(() => client.selectWorkspace(item.id))}>{item.name}</button>{!item.usable && <span> Unavailable</span>}</li>)}</ul>
      {workspace && <>
        <details><summary>Workspace Info</summary><p>Read-only workspace information. Changes are managed by an administrator.</p><p>Workspace sandbox · {workspace.networkPolicy === "managed-egress" ? "Managed egress" : workspace.networkPolicy === "isolated" ? "Network isolated" : "Unavailable"}</p>
          <p>HTTP tools: {workspace.capabilities.httpTools ? "Enabled" : "Disabled"}. Conversation history tools: {workspace.capabilities.conversationHistory ? "Enabled" : "Disabled"}.</p>
          {workspace.disclosures.map((disclosure) => <p key={disclosure}>{USER_DISCLOSURES[disclosure]}</p>)}
        </details>
        <h2>Conversations</h2>
        <button disabled={!connected || !workspace.usable || pending} onClick={() => void perform(async () => { const result = await client.send<"conversation.create">({ type: "conversation.create", workspaceId: workspace.id }); client.selectConversation(result.conversation.id); })}>New conversation</button>
        <button disabled={!connected || pending} onClick={() => void perform(() => client.selectWorkspace(workspace.id))}>Refresh conversations</button>
        {chat.pendingHistoryWorkspaceId === workspace.id && <p role="status">Loading conversations…</p>}
        <ul>{chat.userHistory.map((summary) => <li key={summary.id}><button disabled={pending || !connected || !summary.runnable} aria-pressed={summary.id === conversation?.id} onClick={() => void perform(() => open(summary))}>{summary.title || "Untitled conversation"} · {summary.status}</button>
          <button disabled={pending || !connected || summary.mutationLocked || summary.status === "streaming"} onClick={() => { if (window.confirm("Delete this conversation for all members? This cannot be undone and does not change workspace membership.")) void perform(async () => {
            if (summary.status !== "closed") await client.send({ type: "conversation.close", conversationId: summary.id });
            await client.send({ type: "conversation.delete", workspaceId: summary.workspaceId, conversationId: summary.id });
            await client.selectWorkspace(summary.workspaceId);
          }); }}>Delete</button>
        </li>)}</ul>
      </>}
      {/* Interim account footer; P5 moves this page onto AppSidebar. */}
      <footer className="user-account">
        <span>{user.username} · {user.role}</span>
        <button type="button" onClick={onSignOut}>Sign out</button>
      </footer>
    </aside>
    <main className="user-main">
      {(failure || error || chat.historyError?.message) && <p role="alert">{failure || error || chat.historyError?.message}</p>}
      {!connected && <p role="status">{chat.connection === "reconnecting" ? "Reconnecting. Uncertain actions will not be repeated." : "Connecting…"}</p>}
      {workspace && config?.search?.mode === "optional" && <ScopedUserSearch key={workspace.id} workspaceId={workspace.id} onOpenResult={async (workspaceId, conversationId, entryId) => {
        const opened = await client.openGeneratedConversation(workspaceId, conversationId);
        if (opened) setSearchTarget({ conversationId, entryId });
        return opened;
      }} />}
      {conversation && workspace ? <>
        <header className="user-conversation-header"><h1>{conversation.title || "Untitled conversation"}</h1>
          <button disabled={pending || !connected || conversation.mutationLocked} onClick={() => { const title = window.prompt("Rename shared conversation", conversation.title); if (title?.trim()) void perform(() => client.send({ type: "conversation.rename", conversationId: conversation.id, title: title.trim() })); }}>Rename</button>
          <button title="Closing releases the shared runtime for all members, rather than hiding a personal tab." disabled={pending || !connected || conversation.status !== "idle" || conversation.mutationLocked} onClick={() => { if (window.confirm("Close the shared runtime for all members? This does not delete its history or merely hide a personal tab.")) void perform(() => client.send({ type: "conversation.close", conversationId: conversation.id })); }}>Close shared runtime</button>
        </header>
        <MessageTimeline conversationId={conversation.id} focusEntryId={searchTarget?.conversationId === conversation.id ? searchTarget.entryId : null} messages={conversation.messages} notices={[]} queue={conversation.queue} streaming={conversation.status === "streaming"} cwd={workspace.name}
          canFork={connected && !pending && !conversation.mutationLocked && conversation.status === "idle"}
          onFork={(entryId) => void perform(() => branch(entryId, false))} onRewind={(entryId) => void perform(() => branch(entryId, true))} />
        <DraftComposer key={conversation.id} client={client} conversationId={conversation.id} status={conversation.status} queue={conversation.queue} connected={connected && workspace.usable && config !== undefined && !pending} mutationLocked={conversation.mutationLocked}
          {...(config ? { imageLimits: { maxImages: config.maxImages, maxImageBytes: config.maxImageBytes, maxTotalImageBytes: config.maxTotalImageBytes } } : {})}
          onPrompt={async (type, text, images) => { await client.send({ type, conversationId: conversation.id, text, images: [...images] }); }}
          onAbort={async () => { await client.send({ type: "conversation.abort", conversationId: conversation.id }); }}
          onError={(cause) => setFailure(cause instanceof Error ? cause.message : "The action failed.")} />
      </> : <p>{workspace ? "Select or create a shared conversation." : "Select an assigned workspace."}</p>}
    </main>
  </div>;
}
