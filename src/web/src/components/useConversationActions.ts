import { useEffect, useRef, useState } from "react";

import type {
  ConversationState,
  ConversationSummary,
  UiImage,
  WorkspaceSummary,
} from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import {
  canCloseConversation,
  canDeleteConversation,
  type PromptAction,
} from "./chat-interactions.js";
import type { ConversationController } from "./useConversationController.js";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Whether an action can run now, and whether it is the one running. */
export interface ActionState {
  readonly enabled: boolean;
  readonly pending: boolean;
}

export interface BranchAction {
  readonly kind: "fork" | "rewind";
  readonly conversationId: string;
  readonly entryId: string;
}

export interface ConversationActions {
  readonly create: ActionState & { readonly run: () => Promise<void> };
  /** Rejects when the rename fails, so a title form can keep focus. */
  readonly rename: ActionState & { readonly run: (title: string) => Promise<void> };
  /** Confirms first; closes the shared runtime for all members. */
  readonly close: ActionState & { readonly run: () => Promise<void> };
  /** Confirms first; closes a live runtime, then deletes the session. */
  readonly remove: ActionState & { readonly run: () => Promise<void> };
  /** Fork and Rewind from a user message (Rewind confirms first). */
  readonly branch: {
    readonly enabled: boolean;
    readonly pending: BranchAction | null;
    readonly fork: (entryId: string) => Promise<void>;
    readonly rewind: (entryId: string) => Promise<void>;
  };
  readonly abort: () => Promise<void>;
  readonly prompt: (action: PromptAction, text: string, images: readonly UiImage[]) => Promise<void>;
}

export interface ConversationActionsInput {
  readonly client: ChatSocketClient;
  readonly controller: ConversationController;
  readonly connected: boolean;
  readonly workspace: WorkspaceSummary | undefined;
  /** The directory was reported unavailable, even if the summary still says available. */
  readonly workspaceUnavailable: boolean;
  readonly summary: ConversationSummary | undefined;
  readonly conversation: ConversationState | undefined;
  /** Called after an action moves to another conversation (closes the mobile drawer). */
  readonly onNavigate: () => void;
}

/**
 * Admin create, rename, close, delete, fork, rewind, abort and prompt wiring for the selected
 * conversation, with one enablement rule per action (design doc §6.3). The top bar, the `⋮` sheet
 * and the title block all consume it, so their rules cannot drift.
 */
export function useConversationActions({
  client,
  controller,
  connected,
  workspace,
  workspaceUnavailable,
  summary,
  conversation,
  onNavigate,
}: ConversationActionsInput): ConversationActions {
  const { pendingAction, isPending, runExclusive, loadingConversationId, setConversationError } = controller;
  const [branchAction, setBranchAction] = useState<BranchAction | null>(null);
  const focusComposerConversationIdRef = useRef<string | null>(null);

  const workspaceBlocked = workspace !== undefined && workspace.available && !workspace.usable;
  const loading = summary !== undefined && loadingConversationId === summary.id;
  const owner = conversation?.owner ?? summary?.owner;
  const mutationLocked = owner?.kind === "scheduled-job";
  const status = conversation?.status ?? summary?.status;
  const idle = connected && pendingAction === null && !loading;
  const createEnabled = connected && pendingAction === null && !loading &&
    workspace?.available === true && workspace.usable && !workspaceUnavailable;

  useEffect(() => {
    if (conversation?.id !== focusComposerConversationIdRef.current) return;
    const composer = document.getElementById("conversation-composer");
    if (!(composer instanceof HTMLTextAreaElement) || composer.disabled) return;
    composer.focus();
    focusComposerConversationIdRef.current = null;
  }, [connected, pendingAction, conversation?.id]);

  async function createConversation(): Promise<void> {
    if (workspace === undefined || !workspace.available || !workspace.usable || workspaceUnavailable) {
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
      onNavigate();
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to create the conversation."));
    }
  }

  async function prompt(action: PromptAction, text: string, images: readonly UiImage[]): Promise<void> {
    const conversationId = conversation?.id;
    if (conversationId === undefined) throw new Error("The conversation is not open.");
    if (workspaceUnavailable) throw new Error("The workspace directory is unavailable.");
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
    if (conversation === undefined || isPending()) return;
    setConversationError(null);
    try {
      await runExclusive("conversation.abort", () => client.send({
        type: "conversation.abort",
        conversationId: conversation.id,
      }));
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to abort the conversation."));
    }
  }

  function canStartBranch(): boolean {
    return conversation !== undefined &&
      conversation.status === "idle" &&
      branchAction === null &&
      !isPending() &&
      !workspaceUnavailable &&
      !workspaceBlocked;
  }

  async function forkConversation(entryId: string): Promise<void> {
    if (conversation === undefined || !canStartBranch()) return;
    const conversationId = conversation.id;
    setBranchAction({ kind: "fork", conversationId, entryId });
    setConversationError(null);
    try {
      await runExclusive("conversation.fork", () => client.forkConversation(conversationId, entryId));
      onNavigate();
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to fork the conversation."));
    } finally {
      setBranchAction(null);
    }
  }

  async function rewindConversation(entryId: string): Promise<void> {
    if (conversation === undefined || !canStartBranch()) return;
    const title = conversation.title.trim() || "Untitled conversation";
    const confirmed = window.confirm(
      `Rewind “${title}” to this message for all members? The current conversation will be permanently deleted, and this message will be copied into the new conversation’s composer as an unattributed draft until submitted. This cannot be undone.`,
    );
    if (!confirmed) return;

    const conversationId = conversation.id;
    setBranchAction({ kind: "rewind", conversationId, entryId });
    setConversationError(null);
    try {
      await runExclusive("conversation.rewind", () => client.rewindConversation(conversationId, entryId));
      onNavigate();
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to rewind the conversation."));
    } finally {
      setBranchAction(null);
    }
  }

  async function renameConversation(title: string): Promise<void> {
    if (conversation === undefined || isPending()) return;
    setConversationError(null);
    try {
      await runExclusive("conversation.rename", () => client.send({
        type: "conversation.rename",
        conversationId: conversation.id,
        title,
      }));
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to rename the conversation."));
      throw error;
    }
  }

  async function closeConversation(): Promise<void> {
    if (conversation === undefined || isPending()) return;
    if (!window.confirm("Close the shared runtime for all members? This releases the runtime rather than hiding a personal tab. Saved history is retained.")) return;
    setConversationError(null);
    try {
      await runExclusive("conversation.close", () => client.send({
        type: "conversation.close",
        conversationId: conversation.id,
      }));
      client.selectConversation(null);
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to close the conversation."));
    }
  }

  async function deleteConversation(): Promise<void> {
    if (summary === undefined || isPending()) return;
    const confirmed = window.confirm(
      `Delete “${summary.title.trim() || "Untitled conversation"}” for all members? This cannot be undone. Workspace membership is unchanged.`,
    );
    if (!confirmed) return;

    setConversationError(null);
    try {
      await runExclusive("conversation.delete", async () => {
        if (conversation !== undefined) {
          await client.send({
            type: "conversation.close",
            conversationId: conversation.id,
          });
        }
        await client.send({
          type: "conversation.delete",
          workspaceId: summary.workspaceId,
          conversationId: summary.id,
        });
      });
      client.clearDraft(summary.id);
      client.selectConversation(null);
    } catch (error) {
      setConversationError(errorMessage(error, "Unable to delete the conversation."));
    }
  }

  return {
    create: {
      enabled: createEnabled,
      pending: pendingAction === "conversation.create",
      run: createConversation,
    },
    rename: {
      enabled: idle && !mutationLocked && conversation !== undefined,
      pending: pendingAction === "conversation.rename",
      run: renameConversation,
    },
    close: {
      enabled: idle && !mutationLocked && conversation !== undefined && canCloseConversation(conversation.status),
      pending: pendingAction === "conversation.close",
      run: closeConversation,
    },
    remove: {
      enabled: idle && !mutationLocked && status !== undefined && canDeleteConversation(status),
      pending: pendingAction === "conversation.delete",
      run: deleteConversation,
    },
    branch: {
      enabled: connected && conversation !== undefined && conversation.owner === undefined &&
        !workspaceUnavailable && !workspaceBlocked && pendingAction === null && conversation.status === "idle",
      pending: branchAction,
      fork: forkConversation,
      rewind: rewindConversation,
    },
    abort: abortConversation,
    prompt,
  };
}
