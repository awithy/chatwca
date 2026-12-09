import { useRef, useState } from "react";

import type { ConversationSummary, WorkspaceSummary } from "../../../shared/protocol.js";
import type { ChatSocketClient } from "../api/client.js";
import type { ChatViewState } from "../api/view-state.js";
import type { WorkspaceFormValues } from "./WorkspaceForm.js";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export interface WorkspaceUpdateInput {
  readonly name: string;
  readonly path?: string;
  readonly securityProfile?: WorkspaceFormValues["securityProfile"];
  readonly mounts?: WorkspaceFormValues["mounts"];
  readonly networkPolicy?: WorkspaceFormValues["networkPolicy"];
  readonly networkPolicySetId?: string;
  readonly enabledHttpTools?: readonly string[];
  readonly conversationToolsEnabled?: boolean;
  readonly acknowledgeSecurityDowngrade?: true;
  readonly acknowledgeNetworkExposure?: true;
  readonly acknowledgeWritableMounts?: true;
}

/** The single exclusive pending action, the opening conversation and the page error, for either role. */
export interface ConversationActionLock {
  readonly pendingAction: string | null;
  readonly isPending: () => boolean;
  readonly runExclusive: <T>(action: string, operation: () => Promise<T>) => Promise<T>;
  readonly loadingConversationId: string | null;
  readonly conversationError: string | null;
  readonly setConversationError: (error: string | null) => void;
}

export interface ConversationActionLockState extends ConversationActionLock {
  readonly setLoadingConversationId: (update: (current: string | null) => string | null) => void;
}

/** One exclusive action at a time; shared by the admin and user controllers. */
export function useConversationActionLock(): ConversationActionLockState {
  const [loadingConversationId, setLoadingConversationId] = useState<string | null>(null);
  const [conversationError, setConversationError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pendingActionRef = useRef<string | null>(null);

  async function runExclusive<T>(action: string, operation: () => Promise<T>): Promise<T> {
    if (pendingActionRef.current !== null) {
      throw new Error("Wait for the current action to finish.");
    }
    pendingActionRef.current = action;
    setPendingAction(action);
    try {
      return await operation();
    } finally {
      pendingActionRef.current = null;
      setPendingAction(null);
    }
  }

  return {
    pendingAction,
    isPending: () => pendingActionRef.current !== null,
    runExclusive,
    loadingConversationId,
    setLoadingConversationId,
    conversationError,
    setConversationError,
  };
}

export interface ConversationController extends ConversationActionLock {
  readonly changeWorkspace: (workspaceId: string) => Promise<void>;
  readonly selectConversation: (summary: ConversationSummary) => void;
  readonly openConversation: (workspaceId: string, summary: ConversationSummary) => void;
  readonly createWorkspace: (values: WorkspaceFormValues & { readonly acknowledgeWritableMounts?: true }) => Promise<void>;
  readonly updateWorkspace: (workspaceId: string, values: WorkspaceUpdateInput) => Promise<void>;
  readonly removeWorkspace: (workspace: WorkspaceSummary) => Promise<void>;
}

/**
 * Admin conversation navigation shared by the sidebar and the conversation page:
 * one exclusive pending action, the opening conversation, and the page error.
 */
export function useConversationController(client: ChatSocketClient, chat: ChatViewState): ConversationController {
  const lock = useConversationActionLock();
  const { isPending, runExclusive, setConversationError, setLoadingConversationId } = lock;

  async function changeWorkspace(workspaceId: string): Promise<void> {
    setConversationError(null);
    setLoadingConversationId(() => null);
    if (client.getState().selectedWorkspaceId === workspaceId) {
      client.selectConversation(null);
      return;
    }
    await client.selectWorkspace(workspaceId);
  }

  function selectConversation(summary: ConversationSummary): void {
    const authoritativeWorkspace = client.getState().workspaces.find(
      (workspace) => workspace.id === summary.workspaceId,
    );
    if (authoritativeWorkspace?.usable !== true) {
      setConversationError("This workspace is blocked by server policy.");
      return;
    }
    client.selectConversation(summary.id);
    setConversationError(null);

    if (!summary.runnable) {
      setConversationError("This conversation's working directory is unavailable.");
      return;
    }
    const state = client.getState();
    if (state.connection !== "connected") {
      setConversationError("Reconnect to the server before opening this conversation.");
      return;
    }
    if (summary.status !== "closed" && state.conversations[summary.id] !== undefined) {
      return;
    }

    setLoadingConversationId(() => summary.id);
    void runExclusive("conversation.open", () => summary.status === "closed"
      ? client.send({
          type: "conversation.open",
          workspaceId: summary.workspaceId,
          conversationId: summary.id,
        })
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

  /** Opens a conversation from any workspace, switching workspace first when needed. */
  function openConversation(workspaceId: string, summary: ConversationSummary): void {
    if (client.getState().selectedWorkspaceId === workspaceId) {
      selectConversation(summary);
      return;
    }
    const workspace = client.getState().workspaces.find((candidate) => candidate.id === workspaceId);
    if (workspace?.usable !== true) {
      setConversationError("This workspace is blocked by server policy.");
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

  async function createWorkspace(
    values: WorkspaceFormValues & { readonly acknowledgeWritableMounts?: true },
  ): Promise<void> {
    const knownIds = new Set(chat.workspaces.map((workspace) => workspace.id));
    const result = await runExclusive("workspace.create", () => client.send<"workspace.create">({
      type: "workspace.create",
      name: values.name,
      path: values.path,
      sessionStorage: values.sessionStorage,
      securityProfile: values.securityProfile,
      mounts: [...values.mounts],
      networkPolicy: values.networkPolicy,
      networkPolicySetId: values.networkPolicySetId,
      enabledHttpTools: [...values.enabledHttpTools],
      conversationToolsEnabled: values.conversationToolsEnabled,
      ...(values.acknowledgeWritableMounts === true
        ? { acknowledgeWritableMounts: true as const }
        : {}),
    }));
    const created = result.workspaces.find((workspace) => !knownIds.has(workspace.id));
    if (created !== undefined) {
      void changeWorkspace(created.id).catch(() => undefined);
    }
  }

  async function updateWorkspace(workspaceId: string, values: WorkspaceUpdateInput): Promise<void> {
    await runExclusive("workspace.update", () => client.send({
      type: "workspace.update",
      workspaceId,
      name: values.name,
      ...(values.path === undefined ? {} : { path: values.path }),
      ...(values.securityProfile === undefined
        ? {}
        : { securityProfile: values.securityProfile }),
      ...(values.mounts === undefined ? {} : { mounts: [...values.mounts] }),
      ...(values.networkPolicy === undefined
        ? {}
        : { networkPolicy: values.networkPolicy }),
      ...(values.networkPolicySetId === undefined
        ? {}
        : { networkPolicySetId: values.networkPolicySetId }),
      ...(values.enabledHttpTools === undefined
        ? {}
        : { enabledHttpTools: [...values.enabledHttpTools] }),
      ...(values.conversationToolsEnabled === undefined
        ? {} : { conversationToolsEnabled: values.conversationToolsEnabled }),
      ...(values.acknowledgeSecurityDowngrade === true
        ? { acknowledgeSecurityDowngrade: true as const }
        : {}),
      ...(values.acknowledgeNetworkExposure === true
        ? { acknowledgeNetworkExposure: true as const }
        : {}),
      ...(values.acknowledgeWritableMounts === true
        ? { acknowledgeWritableMounts: true as const }
        : {}),
    }));
    if (values.path !== undefined && chat.selectedWorkspaceId === workspaceId) {
      await client.selectWorkspace(null);
      void changeWorkspace(workspaceId).catch(() => undefined);
    }
  }

  async function removeWorkspace(workspace: WorkspaceSummary): Promise<void> {
    await runExclusive("workspace.delete", () => client.send({
      type: "workspace.delete",
      workspaceId: workspace.id,
    }));
    if (client.getState().selectedWorkspaceId === workspace.id) {
      await client.selectWorkspace(null);
    }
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
    createWorkspace,
    updateWorkspace,
    removeWorkspace,
  };
}
