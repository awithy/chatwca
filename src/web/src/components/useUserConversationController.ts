import type { UserConversationSummary } from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import { useConversationActionLock, type ConversationActionLock } from "./useConversationController.js";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export interface UserConversationController extends ConversationActionLock {
  /** Selects an assigned workspace, or returns to its picker and refreshes its history. */
  readonly changeWorkspace: (workspaceId: string) => Promise<void>;
  readonly selectConversation: (summary: UserConversationSummary) => void;
  /** Opens a conversation from any assigned workspace, switching workspace first when needed. */
  readonly openConversation: (workspaceId: string, summary: UserConversationSummary) => void;
}

/**
 * User-role navigation: the same exclusive lock as the admin controller, driven only by user
 * projections (`userWorkspaces`, `userHistory`, `userConversations`).
 */
export function useUserConversationController(client: ChatSocketClient): UserConversationController {
  const lock = useConversationActionLock();
  const { isPending, runExclusive, setConversationError, setLoadingConversationId } = lock;

  async function changeWorkspace(workspaceId: string): Promise<void> {
    setConversationError(null);
    setLoadingConversationId(() => null);
    if (client.getState().selectedWorkspaceId === workspaceId) client.selectConversation(null);
    // Re-requests history even for the selected workspace, which doubles as a refresh.
    await client.selectWorkspace(workspaceId);
  }

  function selectConversation(summary: UserConversationSummary): void {
    const workspace = client.getState().userWorkspaces.find((candidate) => candidate.id === summary.workspaceId);
    if (workspace === undefined) {
      setConversationError("This workspace is no longer assigned to you.");
      return;
    }
    client.selectConversation(summary.id);
    setConversationError(null);

    if (!summary.runnable) {
      setConversationError("This conversation is unavailable.");
      return;
    }
    const state = client.getState();
    if (state.connection !== "connected") {
      setConversationError("Reconnect to the server before opening this conversation.");
      return;
    }
    if (summary.status !== "closed" && state.userConversations[summary.id] !== undefined) return;

    setLoadingConversationId(() => summary.id);
    void runExclusive("conversation.open", () => summary.status === "closed"
      ? client.send({ type: "conversation.open", workspaceId: summary.workspaceId, conversationId: summary.id })
      : client.send({ type: "conversation.state", conversationId: summary.id }))
      .catch((error: unknown) => {
        if (client.getState().selectedConversationId === summary.id) {
          setConversationError(errorMessage(error, "Unable to open the conversation."));
        }
      })
      .finally(() => {
        setLoadingConversationId((current) => current === summary.id ? null : current);
      });
  }

  function openConversation(workspaceId: string, summary: UserConversationSummary): void {
    if (client.getState().selectedWorkspaceId === workspaceId) {
      selectConversation(summary);
      return;
    }
    if (isPending()) return;
    setConversationError(null);
    setLoadingConversationId(() => summary.id);
    void runExclusive("conversation.open", () => client.openGeneratedConversation(workspaceId, summary.id))
      .then((opened) => {
        if (!opened) setConversationError("Unable to open the conversation.");
      })
      .catch((error: unknown) => setConversationError(errorMessage(error, "Unable to open the conversation.")))
      .finally(() => {
        setLoadingConversationId((current) => current === summary.id ? null : current);
      });
  }

  return {
    pendingAction: lock.pendingAction,
    isPending,
    runExclusive,
    loadingConversationId: lock.loadingConversationId,
    conversationError: lock.conversationError,
    setConversationError,
    changeWorkspace,
    selectConversation,
    openConversation,
  };
}
