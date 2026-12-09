import { Value } from "@sinclair/typebox/value";
import { TextDecoder } from "node:util";
import WebSocket, { type RawData, type WebSocketServer } from "ws";

import { AppError, ERROR_CODES, toErrorResponse } from "../shared/errors.js";
import {
  ClientCommandSchema,
  type ClientCommand,
  type ConversationOwner,
  type ConversationState,
  type ConversationSummary,
  type JobRunState,
  type JobSummary,
  type ServerMessage,
  type UiImage,
  type WorkspaceSummary,
} from "../shared/protocol.js";
import type { SearchRefreshRequest } from "./search/indexer.js";
import type { CreateJobInput, JobRunPage, UpdateJobInput } from "./job-repository.js";
import type { JobServiceListener } from "./job-service.js";
import type {
  ConversationRegistryEvent,
  ConversationRegistryListener,
} from "./conversation-registry.js";
import { OutboundFlowController, type OutboundFlowOptions } from "./outbound-flow.js";
import {
  WEBSOCKET_RESTART_CLOSE_CODE,
  WEBSOCKET_RESTART_CLOSE_REASON,
} from "./shutdown.js";
import type { SessionHistoryWorkspace } from "./session-history.js";
import type {
  RuntimeWorkspacePolicy,
  UpdateWorkspaceInput,
} from "./workspace-repository.js";

export const DEFAULT_MAX_INBOUND_MESSAGE_BYTES = 40 * 1024 * 1024;

export interface ProtocolRegistry {
  create(policy: RuntimeWorkspacePolicy): Promise<{ readonly id: string }>;
  open(
    policy: RuntimeWorkspacePolicy,
    sessionFile: string,
  ): Promise<{ readonly id: string }>;
  getState(conversationId: string): Promise<ConversationState>;
  rename(conversationId: string, title: string): Promise<ConversationState>;
  close(conversationId: string): Promise<void>;
  fork(
    conversationId: string,
    entryId: string,
    policy: RuntimeWorkspacePolicy,
  ): Promise<{
    readonly conversation: ConversationState;
    readonly editorText: string;
  }>;
  prompt(
    conversationId: string,
    text: string,
    images: readonly UiImage[],
    streamingBehavior?: "steer" | "followUp",
  ): Promise<void>;
  abort(conversationId: string): Promise<void>;
  hasLiveWorkspace(workspaceId: string): boolean;
  getActiveOwner?(conversationId: string): ConversationOwner | undefined;
  subscribe(listener: ConversationRegistryListener): () => void;
}

export interface ProtocolHistory {
  list(
    workspace: SessionHistoryWorkspace,
  ): Promise<readonly ConversationSummary[]>;
  resolve(workspace: SessionHistoryWorkspace, conversationId: string): Promise<{
    readonly summary: { readonly sessionFile: string };
  }>;
  delete(
    workspace: SessionHistoryWorkspace,
    conversationId: string,
  ): Promise<readonly ConversationSummary[]>;
}

export interface ProtocolWorkspaceRepository {
  list(): WorkspaceSummary[];
  requireAvailable(workspaceId: string): SessionHistoryWorkspace;
  requireUsable(workspaceId: string): RuntimeWorkspacePolicy | Promise<RuntimeWorkspacePolicy>;
  create(input: {
    readonly name: string;
    readonly path: string;
    readonly sessionStorage: WorkspaceSummary["sessionStorage"];
    readonly securityProfile: WorkspaceSummary["securityProfile"];
    readonly mounts?: WorkspaceSummary["mounts"];
    readonly networkPolicy?: WorkspaceSummary["networkPolicy"];
    readonly networkPolicySetId?: WorkspaceSummary["networkPolicySetId"];
    readonly enabledHttpTools?: readonly string[];
    readonly conversationToolsEnabled?: boolean;
    readonly acknowledgeWritableMounts?: true;
  }): WorkspaceSummary;
  update(workspaceId: string, changes: UpdateWorkspaceInput): WorkspaceSummary;
  delete(workspaceId: string): void;
}

export interface ProtocolJobs {
  list(): readonly JobSummary[];
  create(input: CreateJobInput): readonly JobSummary[];
  update(jobId: string, input: UpdateJobInput): readonly JobSummary[];
  delete(jobId: string): readonly JobSummary[];
  referencesWorkspace(workspaceId: string): boolean;
  run(jobId: string): JobRunState | Promise<JobRunState>;
  abort(jobId: string, runId: string): Promise<void>;
  runs(jobId: string, cursor?: string): JobRunPage;
  runState(jobId: string, runId: string): JobRunState | Promise<JobRunState>;
  subscribe(listener: JobServiceListener): () => void;
}

export type { AuthenticatedProtocolOptions as WebSocketProtocolOptions } from "./auth/ws-protocol.js";

export interface DispatchResult {
  readonly response: ServerMessage;
  readonly affectedWorkspaceId?: string;
  readonly history?: readonly ConversationSummary[];
  readonly workspaces?: readonly WorkspaceSummary[];
  readonly workspaceBroadcastIncludesSender?: boolean;
  readonly jobs?: readonly JobSummary[];
  readonly jobsBroadcastIncludesSender?: boolean;
}

export class CommandDecodeError extends AppError {
  readonly requestId: string | undefined;
  constructor(
    code: typeof ERROR_CODES.INVALID_COMMAND | typeof ERROR_CODES.MESSAGE_TOO_LARGE,
    requestId?: string,
  ) {
    super(code);
    this.requestId = requestId;
  }
}

function byteLength(data: RawData): number {
  if (Array.isArray(data)) return data.reduce((total, part) => total + part.byteLength, 0);
  return data.byteLength;
}

function rawBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

function requestIdOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("requestId" in value)) return undefined;
  const requestId = (value as { readonly requestId?: unknown }).requestId;
  return typeof requestId === "string" && requestId.length >= 1 && requestId.length <= 128
    ? requestId
    : undefined;
}

/** Hook diagnostics are returned only by the explicit job.run.state command. */
function withoutJobDiagnostics(run: JobRunState): JobRunState {
  return {
    ...run,
    preExitCode: null,
    preStdout: null,
    preStderr: null,
    postExitCode: null,
    postStdout: null,
    postStderr: null,
  };
}

export function decodeClientCommand(
  data: RawData,
  isBinary: boolean,
  maxBytes = DEFAULT_MAX_INBOUND_MESSAGE_BYTES,
): ClientCommand {
  if (byteLength(data) > maxBytes) throw new CommandDecodeError(ERROR_CODES.MESSAGE_TOO_LARGE);
  if (isBinary) throw new CommandDecodeError(ERROR_CODES.INVALID_COMMAND);

  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes(data))) as unknown;
  } catch {
    throw new CommandDecodeError(ERROR_CODES.INVALID_COMMAND);
  }
  if (!Value.Check(ClientCommandSchema, value)) {
    throw new CommandDecodeError(ERROR_CODES.INVALID_COMMAND, requestIdOf(value));
  }
  return value;
}

/** @deprecated Legacy trusted-service characterization only. Never mount this
 * guardless helper in a browser transport; production uses GuardedDispatcher. */
export async function dispatchClientCommand(
  command: ClientCommand,
  registry: ProtocolRegistry,
  history: ProtocolHistory,
  workspaces: ProtocolWorkspaceRepository,
  shuttingDown = false,
  jobs?: ProtocolJobs,
  onSearchRefresh?: (request: SearchRefreshRequest) => void,
): Promise<DispatchResult> {
  if (shuttingDown) throw new AppError(ERROR_CODES.SHUTTING_DOWN);

  const refreshSearch = (request: SearchRefreshRequest = {}): void => {
    try { onSearchRefresh?.(request); } catch { /* Optional search never fails a completed source mutation. */ }
  };
  const requireJobs = (): ProtocolJobs => {
    if (jobs === undefined) throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    return jobs;
  };
  const rejectJobOwnedMutation = (conversationId: string): void => {
    if (registry.getActiveOwner?.(conversationId) !== undefined) {
      throw new AppError(ERROR_CODES.CONVERSATION_BUSY);
    }
  };

  switch (command.type) {
    // Membership administration is available only through the guarded executor.
    // Never add a legacy/anonymous repository path during staged integration.
    case "workspace.members.list":
    case "workspace.members.replace":
    // Cross-workspace listings need per-principal admission and projection.
    case "history.recent":
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    case "workspace.list": {
      const authoritative = workspaces.list();
      return {
        response: { type: "workspaces", requestId: command.requestId, workspaces: authoritative },
      };
    }
    case "workspace.create": {
      workspaces.create({
        name: command.name,
        path: command.path,
        sessionStorage: command.sessionStorage,
        securityProfile: command.securityProfile,
        ...(command.mounts === undefined ? {} : { mounts: command.mounts }),
        ...(command.networkPolicy === undefined
          ? {}
          : { networkPolicy: command.networkPolicy }),
        ...(command.networkPolicySetId === undefined
          ? {}
          : { networkPolicySetId: command.networkPolicySetId }),
        ...(command.enabledHttpTools === undefined
          ? {}
          : { enabledHttpTools: command.enabledHttpTools }),
        ...(command.conversationToolsEnabled === undefined
          ? {}
          : { conversationToolsEnabled: command.conversationToolsEnabled }),
        ...(command.acknowledgeWritableMounts === undefined
          ? {}
          : { acknowledgeWritableMounts: command.acknowledgeWritableMounts }),
      });
      refreshSearch();
      const authoritative = workspaces.list();
      return {
        response: { type: "workspaces", requestId: command.requestId, workspaces: authoritative },
        workspaces: authoritative,
      };
    }
    case "workspace.update": {
      const securityProfile = command.securityProfile;
      const mounts = command.mounts;
      const networkPolicy = command.networkPolicy;
      const networkPolicySetId = command.networkPolicySetId;
      const enabledHttpTools = command.enabledHttpTools;
      const conversationToolsEnabled = command.conversationToolsEnabled;
      if (
        (
          command.path !== undefined ||
          securityProfile !== undefined ||
          mounts !== undefined ||
          networkPolicy !== undefined ||
          networkPolicySetId !== undefined ||
          enabledHttpTools !== undefined ||
          conversationToolsEnabled !== undefined
        ) &&
        registry.hasLiveWorkspace(command.workspaceId)
      ) {
        throw new AppError(ERROR_CODES.WORKSPACE_BUSY);
      }
      workspaces.update(command.workspaceId, {
        ...(command.name === undefined ? {} : { name: command.name }),
        ...(command.path === undefined ? {} : { path: command.path }),
        ...(securityProfile === undefined
          ? {}
          : { securityProfile }),
        ...(mounts === undefined ? {} : { mounts }),
        ...(networkPolicy === undefined
          ? {}
          : { networkPolicy }),
        ...(networkPolicySetId === undefined
          ? {}
          : { networkPolicySetId }),
        ...(enabledHttpTools === undefined ? {} : { enabledHttpTools }),
        ...(conversationToolsEnabled === undefined ? {} : { conversationToolsEnabled }),
        ...(command.acknowledgeSecurityDowngrade === undefined
          ? {}
          : { acknowledgeSecurityDowngrade: command.acknowledgeSecurityDowngrade }),
        ...(command.acknowledgeNetworkExposure === undefined
          ? {}
          : { acknowledgeNetworkExposure: command.acknowledgeNetworkExposure }),
        ...(command.acknowledgeWritableMounts === undefined
          ? {}
          : { acknowledgeWritableMounts: command.acknowledgeWritableMounts }),
      });
      refreshSearch({ workspaceId: command.workspaceId });
      const authoritative = workspaces.list();
      return {
        response: { type: "workspaces", requestId: command.requestId, workspaces: authoritative },
        workspaces: authoritative,
      };
    }
    case "workspace.delete": {
      if (
        registry.hasLiveWorkspace(command.workspaceId) ||
        jobs?.referencesWorkspace(command.workspaceId) === true
      ) {
        throw new AppError(ERROR_CODES.WORKSPACE_BUSY);
      }
      workspaces.delete(command.workspaceId);
      refreshSearch();
      return {
        response: { type: "ack", requestId: command.requestId, command: command.type },
        workspaces: workspaces.list(),
        workspaceBroadcastIncludesSender: true,
      };
    }
    case "history.list": {
      const workspace = workspaces.requireAvailable(command.workspaceId);
      return {
        response: {
          type: "history",
          requestId: command.requestId,
          workspaceId: workspace.id,
          conversations: [...(await history.list(workspace))],
        },
      };
    }
    case "conversation.create": {
      const policy = await workspaces.requireUsable(command.workspaceId);
      const record = await registry.create(policy);
      return {
        response: {
          type: "state",
          requestId: command.requestId,
          conversation: await registry.getState(record.id),
        },
        affectedWorkspaceId: command.workspaceId,
      };
    }
    case "conversation.open": {
      const availableWorkspace = workspaces.requireAvailable(command.workspaceId);
      const listed = await history.resolve(availableWorkspace, command.conversationId);
      const policy = await workspaces.requireUsable(command.workspaceId);
      const record = await registry.open(policy, listed.summary.sessionFile);
      return {
        response: {
          type: "state",
          requestId: command.requestId,
          conversation: await registry.getState(record.id),
        },
        affectedWorkspaceId: command.workspaceId,
      };
    }
    case "conversation.state":
      return {
        response: {
          type: "state",
          requestId: command.requestId,
          conversation: await registry.getState(command.conversationId),
        },
      };
    case "conversation.rename": {
      rejectJobOwnedMutation(command.conversationId);
      const conversation = await registry.rename(
        command.conversationId,
        command.title,
      );
      refreshSearch({ workspaceId: conversation.workspaceId });
      return {
        response: {
          type: "state",
          requestId: command.requestId,
          conversation,
        },
        affectedWorkspaceId: conversation.workspaceId,
      };
    }
    case "conversation.close": {
      rejectJobOwnedMutation(command.conversationId);
      const workspaceId = (await registry.getState(command.conversationId)).workspaceId;
      await registry.close(command.conversationId);
      return {
        response: { type: "ack", requestId: command.requestId, command: command.type },
        affectedWorkspaceId: workspaceId,
      };
    }
    case "conversation.delete": {
      rejectJobOwnedMutation(command.conversationId);
      const workspace = workspaces.requireAvailable(command.workspaceId);
      const conversations = await history.delete(workspace, command.conversationId);
      refreshSearch({ workspaceId: command.workspaceId });
      return {
        response: { type: "ack", requestId: command.requestId, command: command.type },
        affectedWorkspaceId: command.workspaceId,
        history: conversations,
      };
    }
    case "prompt.submit":
      rejectJobOwnedMutation(command.conversationId);
      await registry.prompt(command.conversationId, command.text, command.images);
      return { response: { type: "ack", requestId: command.requestId, command: command.type } };
    case "prompt.steer":
    case "prompt.followUp":
      rejectJobOwnedMutation(command.conversationId);
      await registry.prompt(
        command.conversationId,
        command.text,
        command.images,
        command.type === "prompt.steer" ? "steer" : "followUp",
      );
      return { response: { type: "ack", requestId: command.requestId, command: command.type } };
    case "conversation.abort": {
      const owner = registry.getActiveOwner?.(command.conversationId);
      if (owner === undefined) await registry.abort(command.conversationId);
      else await requireJobs().abort(owner.jobId, owner.runId);
      return { response: { type: "ack", requestId: command.requestId, command: command.type } };
    }
    case "conversation.fork": {
      rejectJobOwnedMutation(command.conversationId);
      const source = await registry.getState(command.conversationId);
      const policy = await workspaces.requireUsable(source.workspaceId);
      const fork = await registry.fork(command.conversationId, command.entryId, policy);
      return {
        response: {
          type: "state",
          requestId: command.requestId,
          conversation: fork.conversation,
          editorText: fork.editorText,
        },
        affectedWorkspaceId: fork.conversation.workspaceId,
      };
    }
    case "conversation.rewind": {
      rejectJobOwnedMutation(command.conversationId);
      // Rewind is deliberately server-orchestrated: the source is retained if
      // fork construction fails, and is closed/deleted only after the distinct
      // fork snapshot is available.
      const source = await registry.getState(command.conversationId);
      const workspace = workspaces.requireAvailable(source.workspaceId);
      await history.resolve(workspace, source.id);
      const policy = await workspaces.requireUsable(source.workspaceId);
      const fork = await registry.fork(command.conversationId, command.entryId, policy);
      await registry.close(source.id);
      const conversations = await history.delete(workspace, source.id);
      refreshSearch({ workspaceId: source.workspaceId });
      return {
        response: {
          type: "state",
          requestId: command.requestId,
          conversation: fork.conversation,
          editorText: fork.editorText,
        },
        affectedWorkspaceId: source.workspaceId,
        history: conversations,
      };
    }
    case "job.list": {
      const authoritative = [...requireJobs().list()];
      return { response: { type: "jobs", requestId: command.requestId, jobs: authoritative } };
    }
    case "job.create": {
      const authoritative = [...requireJobs().create({
        name: command.name,
        workspaceId: command.workspaceId,
        prompt: command.prompt,
        schedule: command.schedule,
        enabled: command.enabled,
        ...(command.preRunScript === undefined ? {} : { preRunScript: command.preRunScript }),
        ...(command.postRunScript === undefined ? {} : { postRunScript: command.postRunScript }),
        ...(command.acknowledgeHostHooks === undefined
          ? {}
          : { acknowledgeHostHooks: command.acknowledgeHostHooks }),
      })];
      return {
        response: { type: "jobs", requestId: command.requestId, jobs: authoritative },
        jobs: authoritative,
      };
    }
    case "job.update": {
      const changes: UpdateJobInput = {
        ...(command.name === undefined ? {} : { name: command.name }),
        ...(command.workspaceId === undefined ? {} : { workspaceId: command.workspaceId }),
        ...(command.prompt === undefined ? {} : { prompt: command.prompt }),
        ...(command.schedule === undefined ? {} : { schedule: command.schedule }),
        ...(command.preRunScript === undefined ? {} : { preRunScript: command.preRunScript }),
        ...(command.postRunScript === undefined ? {} : { postRunScript: command.postRunScript }),
        ...(command.enabled === undefined ? {} : { enabled: command.enabled }),
        ...(command.acknowledgeHostHooks === undefined
          ? {}
          : { acknowledgeHostHooks: command.acknowledgeHostHooks }),
      };
      const authoritative = [...requireJobs().update(command.jobId, changes)];
      return {
        response: { type: "jobs", requestId: command.requestId, jobs: authoritative },
        jobs: authoritative,
      };
    }
    case "job.delete": {
      const authoritative = [...requireJobs().delete(command.jobId)];
      return {
        response: { type: "ack", requestId: command.requestId, command: command.type },
        jobs: authoritative,
        jobsBroadcastIncludesSender: true,
      };
    }
    case "job.run":
      return {
        response: {
          type: "job.run.state",
          requestId: command.requestId,
          run: withoutJobDiagnostics(await requireJobs().run(command.jobId)),
        },
      };
    case "job.abort":
      await requireJobs().abort(command.jobId, command.runId);
      return { response: { type: "ack", requestId: command.requestId, command: command.type } };
    case "job.runs": {
      const page = requireJobs().runs(command.jobId, command.cursor);
      return {
        response: {
          type: "job.runs",
          requestId: command.requestId,
          jobId: command.jobId,
          runs: [...page.runs],
          ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        },
      };
    }
    case "job.run.state":
      return {
        response: {
          type: "job.run.state",
          requestId: command.requestId,
          run: await requireJobs().runState(command.jobId, command.runId),
        },
      };
  }
}

/** Production has no legacy or anonymous transport path. */
export { AuthenticatedWebSocketProtocol as WebSocketProtocol } from "./auth/ws-protocol.js";
