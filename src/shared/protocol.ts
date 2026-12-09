import { type Static, Type, type TSchema } from "@sinclair/typebox";

import { ErrorCodeSchema } from "./errors.js";
import { MessageAuthorSchema } from "./message-author.js";
export { MessageAuthorSchema } from "./message-author.js";
export type { MessageAuthor } from "./message-author.js";
import {
  JobIdentifierSchema,
  JobNameSchema,
  JobPromptSchema,
  JobRunCursorSchema,
  JobRunStateSchema,
  JobRunSummarySchema,
  JobScheduleInputSchema,
  JobScriptPathSchema,
  JobSummarySchema,
  PublicJobsConfigSchema,
} from "./jobs.js";

export {
  JobConfigurationIssueSchema,
  JobErrorCodeSchema,
  JobIdentifierSchema,
  JobNameSchema,
  JobPromptSchema,
  JobRunCursorSchema,
  JobRunPhaseSchema,
  JobRunStateSchema,
  JobRunStatusSchema,
  JobRunSummarySchema,
  JobRunTriggerSchema,
  JobScheduleInputSchema,
  JobScheduleSchema,
  JobScriptPathSchema,
  JobSummarySchema,
  JobTimestampSchema,
  PublicJobsConfigSchema,
} from "./jobs.js";
export type {
  JobConfigurationIssue,
  JobErrorCode,
  JobRunPhase,
  JobRunState,
  JobRunStatus,
  JobRunSummary,
  JobRunTrigger,
  JobSchedule,
  JobScheduleInput,
  JobSummary,
  PublicJobsConfig,
} from "./jobs.js";

/**
 * ChatWCA's JSON wire contract.
 *
 * All protocol objects are closed (`additionalProperties: false`). This makes
 * client/server version mismatches fail visibly instead of silently ignoring
 * misspelled or unsupported fields. Binary image data is transported as base64
 * without a data-URL prefix; `mimeType` carries the declared media type.
 */

const strictObject = <T extends Record<string, TSchema>>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });

const NonEmptyStringSchema = Type.String({ minLength: 1 });
const IdentifierSchema = Type.String({ minLength: 1, maxLength: 512 });
export const MAX_CONVERSATION_TITLE_LENGTH = 200;
export const RequestIdSchema = Type.String({ minLength: 1, maxLength: 128 });
export const RevisionSchema = Type.Integer({
  minimum: 0,
  maximum: Number.MAX_SAFE_INTEGER,
});

export const ImageMimeTypeSchema = Type.Union([
  Type.Literal("image/png"),
  Type.Literal("image/jpeg"),
  Type.Literal("image/webp"),
]);
export type ImageMimeType = Static<typeof ImageMimeTypeSchema>;

export const ImagePayloadSchema = strictObject({
  mimeType: ImageMimeTypeSchema,
  encoding: Type.Literal("base64"),
  data: NonEmptyStringSchema,
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
  width: Type.Optional(Type.Integer({ minimum: 1 })),
  height: Type.Optional(Type.Integer({ minimum: 1 })),
  byteSize: Type.Optional(Type.Integer({ minimum: 0 })),
});
export type ImagePayload = Static<typeof ImagePayloadSchema>;

// The command-side name is retained from the design. Serialized image blocks
// use the same shape so persisted images can be submitted again if desired.
export const UiImageSchema = ImagePayloadSchema;
export type UiImage = Static<typeof UiImageSchema>;

export const TextBlockSchema = strictObject({
  type: Type.Literal("text"),
  text: Type.String(),
});
export type TextBlock = Static<typeof TextBlockSchema>;

export const ThinkingBlockSchema = strictObject({
  type: Type.Literal("thinking"),
  text: Type.String(),
});
export type ThinkingBlock = Static<typeof ThinkingBlockSchema>;

export const ImageReferenceSchema = strictObject({
  mimeType: ImageMimeTypeSchema,
  url: Type.String({ minLength: 1, maxLength: 2048 }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
});
export type ImageReference = Static<typeof ImageReferenceSchema>;

export const ImageBlockSchema = Type.Union([
  strictObject({
    type: Type.Literal("image"),
    image: ImagePayloadSchema,
    alt: Type.Optional(Type.String()),
  }),
  strictObject({
    type: Type.Literal("image"),
    image: ImageReferenceSchema,
    alt: Type.Optional(Type.String()),
  }),
]);
export type ImageBlock = Static<typeof ImageBlockSchema>;

export const ToolCallBlockSchema = strictObject({
  type: Type.Literal("tool-call"),
  toolCallId: IdentifierSchema,
  toolName: NonEmptyStringSchema,
  arguments: Type.Unknown(),
  status: Type.Union([
    Type.Literal("pending"),
    Type.Literal("running"),
    Type.Literal("succeeded"),
    Type.Literal("failed"),
  ]),
});
export type ToolCallBlock = Static<typeof ToolCallBlockSchema>;

export const ToolResultBlockSchema = strictObject({
  type: Type.Literal("tool-result"),
  toolCallId: IdentifierSchema,
  toolName: Type.Optional(NonEmptyStringSchema),
  content: Type.String(),
  isError: Type.Boolean(),
  truncated: Type.Boolean(),
  originalBytes: Type.Optional(Type.Integer({ minimum: 0 })),
});
export type ToolResultBlock = Static<typeof ToolResultBlockSchema>;

export const UserContentBlockSchema = Type.Union([
  TextBlockSchema,
  ImageBlockSchema,
]);
export type UserContentBlock = Static<typeof UserContentBlockSchema>;

export const AssistantContentBlockSchema = Type.Union([
  TextBlockSchema,
  ThinkingBlockSchema,
  ImageBlockSchema,
  ToolCallBlockSchema,
  ToolResultBlockSchema,
]);
export type AssistantContentBlock = Static<typeof AssistantContentBlockSchema>;

export const UsageSchema = strictObject({
  inputTokens: Type.Integer({ minimum: 0 }),
  outputTokens: Type.Integer({ minimum: 0 }),
  cacheReadTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  cacheWriteTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  totalCost: Type.Optional(Type.Number({ minimum: 0 })),
});
export type Usage = Static<typeof UsageSchema>;

export const ContextUsageSchema = strictObject({
  /** Estimated active-context tokens; unknown immediately after compaction. */
  tokens: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
  contextWindow: Type.Number({ exclusiveMinimum: 0 }),
  /** Percentage of the model context window; unknown when tokens are unknown. */
  percent: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
});
export type ContextUsage = Static<typeof ContextUsageSchema>;

const MessageErrorSchema = strictObject({
  code: ErrorCodeSchema,
  message: NonEmptyStringSchema,
});

export const UserMessageSchema = strictObject({
  entryId: IdentifierSchema,
  role: Type.Literal("user"),
  /** Transitional trusted producer field; role-safe projections always supply it. */
  author: Type.Optional(MessageAuthorSchema),
  blocks: Type.Array(UserContentBlockSchema),
  timestamp: Type.Optional(Type.Number({ minimum: 0 })),
  /** True only when the server observed a canonical Pi entry on the active branch. */
  forkEligible: Type.Boolean(),
});
export type UserMessage = Static<typeof UserMessageSchema>;

export const AssistantMessageSchema = strictObject({
  entryId: IdentifierSchema,
  role: Type.Literal("assistant"),
  blocks: Type.Array(AssistantContentBlockSchema),
  timestamp: Type.Optional(Type.Number({ minimum: 0 })),
  stopReason: Type.Optional(
    Type.Union([
      Type.Literal("stop"),
      Type.Literal("length"),
      Type.Literal("tool-use"),
      Type.Literal("aborted"),
      Type.Literal("error"),
      Type.Literal("unknown"),
    ]),
  ),
  error: Type.Optional(MessageErrorSchema),
  usage: Type.Optional(UsageSchema),
});
export type AssistantMessage = Static<typeof AssistantMessageSchema>;

export const NormalizedMessageSchema = Type.Union([
  UserMessageSchema,
  AssistantMessageSchema,
]);
export type NormalizedMessage = Static<typeof NormalizedMessageSchema>;

export const LiveConversationStatusSchema = Type.Union([
  Type.Literal("idle"),
  Type.Literal("streaming"),
  Type.Literal("aborting"),
  Type.Literal("error"),
]);
export type LiveConversationStatus = Static<
  typeof LiveConversationStatusSchema
>;

export const WorkspaceSessionStorageSchema = Type.Union([
  Type.Literal("pi-default"),
  Type.Literal("workspace"),
]);
export type WorkspaceSessionStorage = Static<
  typeof WorkspaceSessionStorageSchema
>;

export const WorkspaceSecurityProfileSchema = Type.Union([
  Type.Literal("unrestricted"),
  Type.Literal("workspace-sandboxed"),
]);
export type WorkspaceSecurityProfile = Static<
  typeof WorkspaceSecurityProfileSchema
>;

export const MAX_WORKSPACE_MOUNTS = 32;
export const MAX_WORKSPACE_HTTP_TOOLS = 64;
export const HTTP_TOOL_NAME_PATTERN = "^[a-z][a-z0-9_]{0,63}$";
export const HttpToolNameSchema = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: HTTP_TOOL_NAME_PATTERN,
});
export type HttpToolName = Static<typeof HttpToolNameSchema>;

export const WORKSPACE_MOUNT_NAME_MAX_LENGTH = 64;
export const WORKSPACE_MOUNT_SOURCE_MAX_LENGTH = 4_096;
export const WORKSPACE_MOUNT_NAME_PATTERN = "^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$";
export const WORKSPACE_MOUNT_GUEST_ROOT = "/mounts";

export const WorkspaceMountAccessSchema = Type.Union([
  Type.Literal("read-only"),
  Type.Literal("read-write"),
]);
export type WorkspaceMountAccess = Static<typeof WorkspaceMountAccessSchema>;

export const WorkspaceMountSchema = strictObject({
  name: Type.String({
    minLength: 1,
    maxLength: WORKSPACE_MOUNT_NAME_MAX_LENGTH,
    pattern: WORKSPACE_MOUNT_NAME_PATTERN,
  }),
  source: Type.String({ minLength: 1, maxLength: WORKSPACE_MOUNT_SOURCE_MAX_LENGTH }),
  access: WorkspaceMountAccessSchema,
});
export type WorkspaceMount = Static<typeof WorkspaceMountSchema>;

export function workspaceMountGuestPath(name: string): string {
  return `${WORKSPACE_MOUNT_GUEST_ROOT}/${name}`;
}

export const SandboxModeSchema = Type.Union([
  Type.Literal("disabled"),
  Type.Literal("optional"),
  Type.Literal("required"),
]);
export type SandboxMode = Static<typeof SandboxModeSchema>;

export const SandboxNetworkPolicySchema = Type.Union([
  Type.Literal("isolated"),
  Type.Literal("managed-egress"),
]);
export type SandboxNetworkPolicy = Static<typeof SandboxNetworkPolicySchema>;

/** Stable administrator-defined destination-policy set identifier. */
export const NETWORK_POLICY_SET_ID_MAX_LENGTH = 64;
export const NETWORK_POLICY_SET_ID_PATTERN = "^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$";
export const NetworkPolicySetIdSchema = Type.String({
  minLength: 1,
  maxLength: NETWORK_POLICY_SET_ID_MAX_LENGTH,
  pattern: NETWORK_POLICY_SET_ID_PATTERN,
});
export type NetworkPolicySetId = Static<typeof NetworkPolicySetIdSchema>;

export const ManagedEgressModeSchema = Type.Union([
  Type.Literal("disabled"),
  Type.Literal("optional"),
]);
export type ManagedEgressMode = Static<typeof ManagedEgressModeSchema>;

export const WorkspacePolicyIssueSchema = Type.Union([
  Type.Literal("sandbox_disabled"),
  Type.Literal("outside_workspace_roots"),
  Type.Literal("protected_path_overlap"),
  Type.Literal("mount_unavailable"),
  Type.Null(),
]);
export type WorkspacePolicyIssue = Static<typeof WorkspacePolicyIssueSchema>;

export const WorkspaceNetworkPolicyIssueSchema = Type.Union([
  Type.Literal("managed_egress_disabled"),
  Type.Literal("managed_egress_policy_set_unavailable"),
  Type.Null(),
]);
export type WorkspaceNetworkPolicyIssue = Static<
  typeof WorkspaceNetworkPolicyIssueSchema
>;

export const PublicSandboxConfigSchema = strictObject({
  mode: SandboxModeSchema,
  selectableProfiles: Type.Array(WorkspaceSecurityProfileSchema),
  remoteProviderWarning: NonEmptyStringSchema,
  functionalProbeSucceeded: Type.Boolean(),
});
export type PublicSandboxConfig = Static<typeof PublicSandboxConfigSchema>;

export const ManagedEgressProtocolSchema = Type.Union([
  Type.Literal("http"),
  Type.Literal("https-connect"),
  Type.Literal("websocket"),
  Type.Literal("websocket-secure"),
  Type.Literal("socks5-tcp"),
]);
export type ManagedEgressProtocol = Static<typeof ManagedEgressProtocolSchema>;

export const NETWORK_POLICY_SET_LABEL_MAX_LENGTH = 128;
export const MAX_PUBLIC_NETWORK_POLICY_SETS = 64;

export const PublicNetworkPolicySetSchema = strictObject({
  id: NetworkPolicySetIdSchema,
  label: Type.String({ minLength: 1, maxLength: NETWORK_POLICY_SET_LABEL_MAX_LENGTH }),
  // Synthesized `default` mirrors legacy ceilings exactly, including an empty
  // disabled-mode ceiling. Explicit configured sets are non-empty at startup.
  allowedDomainPatterns: Type.Array(Type.String({ minLength: 1 })),
  allowedPorts: Type.Array(Type.Integer({ minimum: 1, maximum: 65_535 })),
});
export type PublicNetworkPolicySet = Static<typeof PublicNetworkPolicySetSchema>;

export const PublicManagedEgressConfigSchema = strictObject({
  mode: ManagedEgressModeSchema,
  selectablePolicies: Type.Array(SandboxNetworkPolicySchema),
  policySets: Type.Array(PublicNetworkPolicySetSchema, {
    minItems: 1,
    maxItems: MAX_PUBLIC_NETWORK_POLICY_SETS,
  }),
  allowedDomainPatterns: Type.Array(Type.String({ minLength: 1 })),
  deniedDomainPatterns: Type.Array(Type.String({ minLength: 1 })),
  allowedPorts: Type.Array(Type.Integer({ minimum: 1, maximum: 65_535 })),
  supportedProtocols: Type.Array(ManagedEgressProtocolSchema),
  denyNonPublicAddresses: Type.Boolean(),
  tlsInterception: Type.Boolean(),
  disclosureWarning: NonEmptyStringSchema,
  functionalProbeSucceeded: Type.Boolean(),
});
export type PublicManagedEgressConfig = Static<
  typeof PublicManagedEgressConfigSchema
>;

export const PublicHttpToolSchema = strictObject({
  name: HttpToolNameSchema,
  label: Type.String({ minLength: 1, maxLength: 128 }),
  description: Type.String({ minLength: 1, maxLength: 2_000 }),
  method: Type.Literal("POST"),
  url: Type.String({ minLength: 1, maxLength: 2_048 }),
});
export type PublicHttpTool = Static<typeof PublicHttpToolSchema>;

export const PublicSearchConfigSchema = strictObject({
  mode: Type.Union([Type.Literal("disabled"), Type.Literal("optional")]),
  available: Type.Boolean(),
  state: Type.Union([Type.Literal("disabled"), Type.Literal("initializing"), Type.Literal("ready"), Type.Literal("unavailable"), Type.Literal("closed")]),
  rerankAvailable: Type.Boolean(),
});

export const PublicConfigSchema = strictObject({
  maxImages: Type.Integer({ minimum: 1 }),
  maxImageBytes: Type.Integer({ minimum: 1 }),
  maxTotalImageBytes: Type.Integer({ minimum: 1 }),
  sandbox: PublicSandboxConfigSchema,
  managedEgress: PublicManagedEgressConfigSchema,
  httpTools: Type.Array(PublicHttpToolSchema, { maxItems: MAX_WORKSPACE_HTTP_TOOLS }),
  jobs: PublicJobsConfigSchema,
  search: Type.Optional(PublicSearchConfigSchema),
});
export type PublicConfig = Static<typeof PublicConfigSchema>;

/** Stable disclosures, not administrator-defined paths, destinations or tool definitions. */
export const UserDisclosureSchema = Type.Union([
  Type.Literal("remote_provider_execution"),
  Type.Literal("administrator_data_grants"),
  Type.Literal("managed_egress"),
]);

/** Deliberately separate from the full, admin-only configuration contract. */
export const UserConfigSchema = strictObject({
  maxImages: Type.Integer({ minimum: 1 }),
  maxImageBytes: Type.Integer({ minimum: 1 }),
  maxTotalImageBytes: Type.Integer({ minimum: 1 }),
  search: Type.Optional(PublicSearchConfigSchema),
  disclosures: Type.Array(UserDisclosureSchema, { uniqueItems: true, maxItems: 3 }),
});
export type UserConfig = Static<typeof UserConfigSchema>;

export const RoleConfigResponseSchema = Type.Union([
  strictObject({ role: Type.Literal("admin"), config: PublicConfigSchema }),
  strictObject({ role: Type.Literal("user"), config: UserConfigSchema }),
]);
export type RoleConfigResponse = Static<typeof RoleConfigResponseSchema>;

export const CONVERSATION_TOOL_NAMES = Object.freeze(["conversation_search", "conversation_read"] as const);
export const ConversationToolNameSchema = Type.Union([
  Type.Literal("conversation_search"), Type.Literal("conversation_read"),
]);
export type ConversationToolName = Static<typeof ConversationToolNameSchema>;

export const WorkspaceSchema = strictObject({
  id: IdentifierSchema,
  name: NonEmptyStringSchema,
  path: NonEmptyStringSchema,
  sessionStorage: WorkspaceSessionStorageSchema,
  sessionDirectory: Type.Union([NonEmptyStringSchema, Type.Null()]),
  securityProfile: WorkspaceSecurityProfileSchema,
  mounts: Type.Array(WorkspaceMountSchema, { maxItems: MAX_WORKSPACE_MOUNTS }),
  networkPolicy: SandboxNetworkPolicySchema,
  networkPolicySetId: NetworkPolicySetIdSchema,
  enabledHttpTools: Type.Array(HttpToolNameSchema, {
    maxItems: MAX_WORKSPACE_HTTP_TOOLS,
    uniqueItems: true,
  }),
  conversationToolsEnabled: Type.Boolean(),
  createdAt: Type.Number({ minimum: 0 }),
  updatedAt: Type.Number({ minimum: 0 }),
});
export type Workspace = Static<typeof WorkspaceSchema>;

export const WorkspaceSummarySchema = strictObject({
  id: IdentifierSchema,
  name: NonEmptyStringSchema,
  path: NonEmptyStringSchema,
  sessionStorage: WorkspaceSessionStorageSchema,
  sessionDirectory: Type.Union([NonEmptyStringSchema, Type.Null()]),
  securityProfile: WorkspaceSecurityProfileSchema,
  mounts: Type.Array(WorkspaceMountSchema, { maxItems: MAX_WORKSPACE_MOUNTS }),
  networkPolicy: SandboxNetworkPolicySchema,
  effectiveSecurityProfile: Type.Union([
    WorkspaceSecurityProfileSchema,
    Type.Null(),
  ]),
  effectiveNetworkPolicy: Type.Union([
    SandboxNetworkPolicySchema,
    Type.Null(),
  ]),
  networkPolicySetId: NetworkPolicySetIdSchema,
  effectiveNetworkPolicySetId: Type.Union([
    NetworkPolicySetIdSchema,
    Type.Null(),
  ]),
  networkPolicyIssue: WorkspaceNetworkPolicyIssueSchema,
  enabledHttpTools: Type.Array(HttpToolNameSchema, {
    maxItems: MAX_WORKSPACE_HTTP_TOOLS,
    uniqueItems: true,
  }),
  effectiveHttpTools: Type.Array(HttpToolNameSchema, {
    maxItems: MAX_WORKSPACE_HTTP_TOOLS,
    uniqueItems: true,
  }),
  createdAt: Type.Number({ minimum: 0 }),
  updatedAt: Type.Number({ minimum: 0 }),
  conversationToolsEnabled: Type.Boolean(),
  effectiveConversationTools: Type.Array(ConversationToolNameSchema, { maxItems: 2, uniqueItems: true }),
  available: Type.Boolean(),
  usable: Type.Boolean(),
  policyIssue: WorkspacePolicyIssueSchema,
});
export type WorkspaceSummary = Static<typeof WorkspaceSummarySchema>;

/** Read-only user view. No host paths, mounts, policy sets or tool catalog names. */
export const UserWorkspaceSummarySchema = strictObject({
  id: IdentifierSchema,
  name: NonEmptyStringSchema,
  available: Type.Boolean(),
  usable: Type.Boolean(),
  securityProfile: Type.Literal("workspace-sandboxed"),
  networkPolicy: Type.Union([SandboxNetworkPolicySchema, Type.Null()]),
  capabilities: strictObject({
    httpTools: Type.Boolean(),
    conversationHistory: Type.Boolean(),
  }),
  disclosures: Type.Array(UserDisclosureSchema, { uniqueItems: true, maxItems: 3 }),
});
export type UserWorkspaceSummary = Static<typeof UserWorkspaceSummarySchema>;

export const ConversationOwnerSchema = strictObject({
  kind: Type.Literal("scheduled-job"),
  jobId: IdentifierSchema,
  runId: IdentifierSchema,
});
export type ConversationOwner = Static<typeof ConversationOwnerSchema>;

export const ConversationSummarySchema = strictObject({
  id: IdentifierSchema,
  workspaceId: IdentifierSchema,
  sessionFile: NonEmptyStringSchema,
  title: Type.String(),
  cwd: NonEmptyStringSchema,
  createdAt: Type.Optional(Type.Number({ minimum: 0 })),
  modifiedAt: Type.Number({ minimum: 0 }),
  messageCount: Type.Integer({ minimum: 0 }),
  status: Type.Union([
    Type.Literal("closed"),
    Type.Literal("idle"),
    Type.Literal("streaming"),
    Type.Literal("error"),
  ]),
  runnable: Type.Boolean(),
  /** Present only while a scheduled run owns the live runtime. */
  owner: Type.Optional(ConversationOwnerSchema),
});
export type ConversationSummary = Static<typeof ConversationSummarySchema>;

export const ModelInfoSchema = strictObject({
  id: NonEmptyStringSchema,
  provider: NonEmptyStringSchema,
  name: Type.Optional(NonEmptyStringSchema),
  supportsImages: Type.Boolean(),
});
export type ModelInfo = Static<typeof ModelInfoSchema>;

export const QueuedPromptSchema = strictObject({
  /** Transitional until the attributed queue adapter is integrated. */
  author: Type.Optional(MessageAuthorSchema),
  text: Type.String(),
  imageCount: Type.Integer({ minimum: 0 }),
});
export type QueuedPrompt = Static<typeof QueuedPromptSchema>;

export const QueueStateSchema = strictObject({
  steering: Type.Array(QueuedPromptSchema),
  followUp: Type.Array(QueuedPromptSchema),
});
export type QueueState = Static<typeof QueueStateSchema>;

export const ConversationStateSchema = strictObject({
  id: IdentifierSchema,
  workspaceId: IdentifierSchema,
  sessionFile: NonEmptyStringSchema,
  title: Type.String(),
  cwd: NonEmptyStringSchema,
  model: Type.Union([ModelInfoSchema, Type.Null()]),
  status: LiveConversationStatusSchema,
  createdAt: Type.Number({ minimum: 0 }),
  lastActiveAt: Type.Number({ minimum: 0 }),
  revision: RevisionSchema,
  durable: Type.Boolean(),
  contextUsage: Type.Union([ContextUsageSchema, Type.Null()]),
  messages: Type.Array(NormalizedMessageSchema),
  queue: QueueStateSchema,
  securityProfile: WorkspaceSecurityProfileSchema,
  networkPolicy: Type.Union([SandboxNetworkPolicySchema, Type.Null()]),
  networkPolicySetId: NetworkPolicySetIdSchema,
  effectiveNetworkPolicySetId: Type.Union([NetworkPolicySetIdSchema, Type.Null()]),
  /** Effective parent-owned tools captured immutably when this runtime started. */
  effectiveHttpTools: Type.Array(HttpToolNameSchema, {
    maxItems: MAX_WORKSPACE_HTTP_TOOLS,
    uniqueItems: true,
  }),
  /** Effective cached-history tools captured when this runtime started. */
  effectiveConversationTools: Type.Array(ConversationToolNameSchema, { maxItems: 2, uniqueItems: true }),
  /** Safe live ownership; closed persisted sessions have no owner. */
  owner: Type.Optional(ConversationOwnerSchema),
});
export type ConversationState = Static<typeof ConversationStateSchema>;

/** Public attributed views require a tagged author, including the legacy fallback. */
export const AttributedMessageSchema = Type.Union([
  strictObject({ ...UserMessageSchema.properties, author: MessageAuthorSchema }),
  AssistantMessageSchema,
]);
export const AttributedQueueStateSchema = strictObject({
  steering: Type.Array(strictObject({ ...QueuedPromptSchema.properties, author: MessageAuthorSchema })),
  followUp: Type.Array(strictObject({ ...QueuedPromptSchema.properties, author: MessageAuthorSchema })),
});
/** User activity, never job definitions/run IDs or host/session paths. */
export const UserConversationSummarySchema = strictObject({
  id: IdentifierSchema,
  workspaceId: IdentifierSchema,
  title: Type.String(),
  createdAt: Type.Optional(Type.Number({ minimum: 0 })),
  modifiedAt: Type.Number({ minimum: 0 }),
  messageCount: Type.Integer({ minimum: 0 }),
  status: ConversationSummarySchema.properties.status,
  runnable: Type.Boolean(),
  mutationLocked: Type.Boolean(),
});
export type UserConversationSummary = Static<typeof UserConversationSummarySchema>;
export const UserConversationStateSchema = strictObject({
  id: IdentifierSchema,
  workspaceId: IdentifierSchema,
  title: Type.String(),
  model: Type.Union([ModelInfoSchema, Type.Null()]),
  status: LiveConversationStatusSchema,
  createdAt: Type.Number({ minimum: 0 }),
  lastActiveAt: Type.Number({ minimum: 0 }),
  revision: RevisionSchema,
  durable: Type.Boolean(),
  contextUsage: Type.Union([ContextUsageSchema, Type.Null()]),
  messages: Type.Array(AttributedMessageSchema),
  queue: AttributedQueueStateSchema,
  mutationLocked: Type.Boolean(),
  securityProfile: Type.Literal("workspace-sandboxed"),
  networkPolicy: Type.Union([SandboxNetworkPolicySchema, Type.Null()]),
  capabilities: UserWorkspaceSummarySchema.properties.capabilities,
  disclosures: Type.Array(UserDisclosureSchema, { uniqueItems: true, maxItems: 3 }),
});
export type UserConversationState = Static<typeof UserConversationStateSchema>;

export const WorkspaceListCommandSchema = strictObject({
  type: Type.Literal("workspace.list"),
  requestId: RequestIdSchema,
});
/** Stable configured user IDs only; membership does not grant account administration. */
export const MembershipUserIdsSchema = Type.Array(Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: "^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?![\\s\\S])",
}), { maxItems: 1_000, uniqueItems: true });
export const WorkspaceMembersListCommandSchema = strictObject({
  type: Type.Literal("workspace.members.list"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
});
export const WorkspaceMembersReplaceCommandSchema = strictObject({
  type: Type.Literal("workspace.members.replace"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
  userIds: MembershipUserIdsSchema,
});
export const WorkspaceCreateCommandSchema = strictObject({
  type: Type.Literal("workspace.create"),
  requestId: RequestIdSchema,
  name: NonEmptyStringSchema,
  path: NonEmptyStringSchema,
  sessionStorage: WorkspaceSessionStorageSchema,
  securityProfile: WorkspaceSecurityProfileSchema,
  mounts: Type.Optional(Type.Array(WorkspaceMountSchema, { maxItems: MAX_WORKSPACE_MOUNTS })),
  networkPolicy: Type.Optional(SandboxNetworkPolicySchema),
  networkPolicySetId: Type.Optional(NetworkPolicySetIdSchema),
  enabledHttpTools: Type.Optional(Type.Array(HttpToolNameSchema, {
    maxItems: MAX_WORKSPACE_HTTP_TOOLS,
    uniqueItems: true,
  })),
  conversationToolsEnabled: Type.Optional(Type.Boolean()),
  acknowledgeWritableMounts: Type.Optional(Type.Literal(true)),
});
export const WorkspaceUpdateCommandSchema = strictObject({
  type: Type.Literal("workspace.update"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
  name: Type.Optional(NonEmptyStringSchema),
  path: Type.Optional(NonEmptyStringSchema),
  securityProfile: Type.Optional(WorkspaceSecurityProfileSchema),
  mounts: Type.Optional(Type.Array(WorkspaceMountSchema, { maxItems: MAX_WORKSPACE_MOUNTS })),
  networkPolicy: Type.Optional(SandboxNetworkPolicySchema),
  networkPolicySetId: Type.Optional(NetworkPolicySetIdSchema),
  enabledHttpTools: Type.Optional(Type.Array(HttpToolNameSchema, {
    maxItems: MAX_WORKSPACE_HTTP_TOOLS,
    uniqueItems: true,
  })),
  conversationToolsEnabled: Type.Optional(Type.Boolean()),
  acknowledgeSecurityDowngrade: Type.Optional(Type.Literal(true)),
  acknowledgeNetworkExposure: Type.Optional(Type.Literal(true)),
  acknowledgeWritableMounts: Type.Optional(Type.Literal(true)),
});
export const WorkspaceDeleteCommandSchema = strictObject({
  type: Type.Literal("workspace.delete"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
});

export const HistoryListCommandSchema = strictObject({
  type: Type.Literal("history.list"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
});
/** Upper bound for one cross-workspace Recent listing. */
export const MAX_RECENT_HISTORY_LIMIT = 50;
/**
 * Newest conversations across every workspace the principal may currently access.
 * A successful request also subscribes the socket to debounced uncorrelated refreshes.
 */
export const HistoryRecentCommandSchema = strictObject({
  type: Type.Literal("history.recent"),
  requestId: RequestIdSchema,
  limit: Type.Integer({ minimum: 1, maximum: MAX_RECENT_HISTORY_LIMIT }),
});
export const ConversationCreateCommandSchema = strictObject({
  type: Type.Literal("conversation.create"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
});
export const ConversationOpenCommandSchema = strictObject({
  type: Type.Literal("conversation.open"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
  conversationId: IdentifierSchema,
});
export const ConversationStateCommandSchema = strictObject({
  type: Type.Literal("conversation.state"),
  requestId: RequestIdSchema,
  conversationId: IdentifierSchema,
});
export const ConversationRenameCommandSchema = strictObject({
  type: Type.Literal("conversation.rename"),
  requestId: RequestIdSchema,
  conversationId: IdentifierSchema,
  title: Type.String({ minLength: 1, maxLength: MAX_CONVERSATION_TITLE_LENGTH }),
});
export const ConversationCloseCommandSchema = strictObject({
  type: Type.Literal("conversation.close"),
  requestId: RequestIdSchema,
  conversationId: IdentifierSchema,
});
export const ConversationDeleteCommandSchema = strictObject({
  type: Type.Literal("conversation.delete"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
  conversationId: IdentifierSchema,
});
export const ConversationForkCommandSchema = strictObject({
  type: Type.Literal("conversation.fork"),
  requestId: RequestIdSchema,
  conversationId: IdentifierSchema,
  entryId: IdentifierSchema,
});
export const ConversationRewindCommandSchema = strictObject({
  type: Type.Literal("conversation.rewind"),
  requestId: RequestIdSchema,
  conversationId: IdentifierSchema,
  entryId: IdentifierSchema,
});

const promptCommand = <T extends "prompt.submit" | "prompt.steer" | "prompt.followUp">(
  type: T,
) =>
  strictObject({
    type: Type.Literal(type),
    requestId: RequestIdSchema,
    conversationId: IdentifierSchema,
    text: Type.String(),
    images: Type.Array(UiImageSchema),
  });

export const PromptSubmitCommandSchema = promptCommand("prompt.submit");
export const PromptSteerCommandSchema = promptCommand("prompt.steer");
export const PromptFollowUpCommandSchema = promptCommand("prompt.followUp");
export const ConversationAbortCommandSchema = strictObject({
  type: Type.Literal("conversation.abort"),
  requestId: RequestIdSchema,
  conversationId: IdentifierSchema,
});

export const JobListCommandSchema = strictObject({
  type: Type.Literal("job.list"),
  requestId: RequestIdSchema,
});
export const JobCreateCommandSchema = strictObject({
  type: Type.Literal("job.create"),
  requestId: RequestIdSchema,
  name: JobNameSchema,
  workspaceId: JobIdentifierSchema,
  prompt: JobPromptSchema,
  schedule: JobScheduleInputSchema,
  preRunScript: Type.Optional(JobScriptPathSchema),
  postRunScript: Type.Optional(JobScriptPathSchema),
  enabled: Type.Boolean(),
  acknowledgeHostHooks: Type.Optional(Type.Literal(true)),
});
export const JobUpdateCommandSchema = strictObject({
  type: Type.Literal("job.update"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
  name: Type.Optional(JobNameSchema),
  workspaceId: Type.Optional(JobIdentifierSchema),
  prompt: Type.Optional(JobPromptSchema),
  schedule: Type.Optional(JobScheduleInputSchema),
  preRunScript: Type.Optional(Type.Union([JobScriptPathSchema, Type.Null()])),
  postRunScript: Type.Optional(Type.Union([JobScriptPathSchema, Type.Null()])),
  enabled: Type.Optional(Type.Boolean()),
  acknowledgeHostHooks: Type.Optional(Type.Literal(true)),
});
export const JobDeleteCommandSchema = strictObject({
  type: Type.Literal("job.delete"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
});
export const JobRunCommandSchema = strictObject({
  type: Type.Literal("job.run"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
});
export const JobAbortCommandSchema = strictObject({
  type: Type.Literal("job.abort"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
  runId: JobIdentifierSchema,
});
export const JobRunsCommandSchema = strictObject({
  type: Type.Literal("job.runs"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
  cursor: Type.Optional(JobRunCursorSchema),
});
export const JobRunStateCommandSchema = strictObject({
  type: Type.Literal("job.run.state"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
  runId: JobIdentifierSchema,
});

export type WorkspaceListCommand = Static<typeof WorkspaceListCommandSchema>;
export type WorkspaceMembersListCommand = Static<typeof WorkspaceMembersListCommandSchema>;
export type WorkspaceMembersReplaceCommand = Static<typeof WorkspaceMembersReplaceCommandSchema>;
export type WorkspaceCreateCommand = Static<typeof WorkspaceCreateCommandSchema>;
export type WorkspaceUpdateCommand = Static<typeof WorkspaceUpdateCommandSchema>;
export type WorkspaceDeleteCommand = Static<typeof WorkspaceDeleteCommandSchema>;
export type HistoryListCommand = Static<typeof HistoryListCommandSchema>;
export type HistoryRecentCommand = Static<typeof HistoryRecentCommandSchema>;
export type ConversationCreateCommand = Static<
  typeof ConversationCreateCommandSchema
>;
export type ConversationOpenCommand = Static<
  typeof ConversationOpenCommandSchema
>;
export type ConversationStateCommand = Static<
  typeof ConversationStateCommandSchema
>;
export type ConversationRenameCommand = Static<
  typeof ConversationRenameCommandSchema
>;
export type ConversationCloseCommand = Static<
  typeof ConversationCloseCommandSchema
>;
export type ConversationDeleteCommand = Static<
  typeof ConversationDeleteCommandSchema
>;
export type ConversationForkCommand = Static<
  typeof ConversationForkCommandSchema
>;
export type ConversationRewindCommand = Static<
  typeof ConversationRewindCommandSchema
>;
export type PromptSubmitCommand = Static<typeof PromptSubmitCommandSchema>;
export type PromptSteerCommand = Static<typeof PromptSteerCommandSchema>;
export type PromptFollowUpCommand = Static<typeof PromptFollowUpCommandSchema>;
export type ConversationAbortCommand = Static<
  typeof ConversationAbortCommandSchema
>;
export type JobListCommand = Static<typeof JobListCommandSchema>;
export type JobCreateCommand = Static<typeof JobCreateCommandSchema>;
export type JobUpdateCommand = Static<typeof JobUpdateCommandSchema>;
export type JobDeleteCommand = Static<typeof JobDeleteCommandSchema>;
export type JobRunCommand = Static<typeof JobRunCommandSchema>;
export type JobAbortCommand = Static<typeof JobAbortCommandSchema>;
export type JobRunsCommand = Static<typeof JobRunsCommandSchema>;
export type JobRunStateCommand = Static<typeof JobRunStateCommandSchema>;

export const ClientCommandSchema = Type.Union([
  WorkspaceListCommandSchema,
  WorkspaceMembersListCommandSchema,
  WorkspaceMembersReplaceCommandSchema,
  WorkspaceCreateCommandSchema,
  WorkspaceUpdateCommandSchema,
  WorkspaceDeleteCommandSchema,
  HistoryListCommandSchema,
  HistoryRecentCommandSchema,
  ConversationCreateCommandSchema,
  ConversationOpenCommandSchema,
  ConversationStateCommandSchema,
  ConversationRenameCommandSchema,
  ConversationCloseCommandSchema,
  ConversationDeleteCommandSchema,
  ConversationForkCommandSchema,
  ConversationRewindCommandSchema,
  PromptSubmitCommandSchema,
  PromptSteerCommandSchema,
  PromptFollowUpCommandSchema,
  ConversationAbortCommandSchema,
  JobListCommandSchema,
  JobCreateCommandSchema,
  JobUpdateCommandSchema,
  JobDeleteCommandSchema,
  JobRunCommandSchema,
  JobAbortCommandSchema,
  JobRunsCommandSchema,
  JobRunStateCommandSchema,
]);
export type ClientCommand = Static<typeof ClientCommandSchema>;
export type ClientCommandType = ClientCommand["type"];

/** Minimal invalidation: never names revoked objects or retries a mutation. */
export const AccessChangedMessageSchema = strictObject({ type: Type.Literal("access.changed") });
export type AccessChangedMessage = Static<typeof AccessChangedMessageSchema>;

export const ReadyMessageSchema = strictObject({
  type: Type.Literal("ready"),
  serverVersion: NonEmptyStringSchema,
});
export type ReadyMessage = Static<typeof ReadyMessageSchema>;

/** Process-level notice sent immediately before sockets close for shutdown. */
export const ServerShutdownMessageSchema = strictObject({
  type: Type.Literal("server.shutdown"),
  gracePeriodMs: Type.Integer({ minimum: 1 }),
});
export type ServerShutdownMessage = Static<
  typeof ServerShutdownMessageSchema
>;

export const AcknowledgedCommandTypeSchema = Type.Union([
  Type.Literal("workspace.delete"),
  Type.Literal("conversation.close"),
  Type.Literal("conversation.delete"),
  Type.Literal("prompt.submit"),
  Type.Literal("prompt.steer"),
  Type.Literal("prompt.followUp"),
  Type.Literal("conversation.abort"),
  Type.Literal("job.delete"),
  Type.Literal("job.abort"),
]);
export type AcknowledgedCommandType = Static<
  typeof AcknowledgedCommandTypeSchema
>;

/**
 * Commands without a result payload receive an acknowledgement. Commands
 * which read or create state use their correlated history/state result as the
 * success response instead of sending a second acknowledgement.
 */
export const AcknowledgementMessageSchema = strictObject({
  type: Type.Literal("ack"),
  requestId: RequestIdSchema,
  command: AcknowledgedCommandTypeSchema,
});
export type AcknowledgementMessage = Static<
  typeof AcknowledgementMessageSchema
>;

export const ErrorMessageSchema = strictObject({
  type: Type.Literal("error"),
  requestId: Type.Optional(RequestIdSchema),
  code: ErrorCodeSchema,
  message: NonEmptyStringSchema,
});
export type ErrorMessage = Static<typeof ErrorMessageSchema>;

export const WorkspacesMessageSchema = strictObject({
  type: Type.Literal("workspaces"),
  requestId: Type.Optional(RequestIdSchema),
  workspaces: Type.Array(WorkspaceSummarySchema),
});
export type WorkspacesMessage = Static<typeof WorkspacesMessageSchema>;

/** Distinct type prevents accidentally treating a full admin snapshot as a user view. */
export const UserWorkspacesMessageSchema = strictObject({
  type: Type.Literal("user.workspaces"),
  requestId: Type.Optional(RequestIdSchema),
  workspaces: Type.Array(UserWorkspaceSummarySchema),
});
export type UserWorkspacesMessage = Static<typeof UserWorkspacesMessageSchema>;

/** Admin-only correlated snapshot; never a workspace-member broadcast. */
export const WorkspaceMembersMessageSchema = strictObject({
  type: Type.Literal("workspace.members"),
  requestId: RequestIdSchema,
  workspaceId: IdentifierSchema,
  userIds: MembershipUserIdsSchema,
});
export type WorkspaceMembersMessage = Static<typeof WorkspaceMembersMessageSchema>;

export const HistoryMessageSchema = strictObject({
  type: Type.Literal("history"),
  requestId: Type.Optional(RequestIdSchema),
  workspaceId: IdentifierSchema,
  conversations: Type.Array(ConversationSummarySchema),
});
export type HistoryMessage = Static<typeof HistoryMessageSchema>;

export const StateMessageSchema = strictObject({
  type: Type.Literal("state"),
  requestId: Type.Optional(RequestIdSchema),
  conversation: ConversationStateSchema,
  editorText: Type.Optional(Type.String()),
});
export type StateMessage = Static<typeof StateMessageSchema>;

export const UserHistoryMessageSchema = strictObject({
  type: Type.Literal("user.history"),
  requestId: Type.Optional(RequestIdSchema),
  workspaceId: IdentifierSchema,
  conversations: Type.Array(UserConversationSummarySchema),
});
export type UserHistoryMessage = Static<typeof UserHistoryMessageSchema>;

/** Persisted conversation count for one listed workspace. */
export const WorkspaceConversationCountSchema = strictObject({
  workspaceId: IdentifierSchema,
  conversations: Type.Integer({ minimum: 0 }),
});
export type WorkspaceConversationCount = Static<typeof WorkspaceConversationCountSchema>;

/**
 * Admin cross-workspace Recent listing, newest first. `counts` has one entry per
 * listed workspace; unavailable workspaces are omitted from both fields.
 */
export const RecentHistoryMessageSchema = strictObject({
  type: Type.Literal("history.recent"),
  requestId: Type.Optional(RequestIdSchema),
  conversations: Type.Array(ConversationSummarySchema, { maxItems: MAX_RECENT_HISTORY_LIMIT }),
  counts: Type.Array(WorkspaceConversationCountSchema),
});
export type RecentHistoryMessage = Static<typeof RecentHistoryMessageSchema>;

/** User counterpart of RecentHistoryMessage; summaries carry no host paths or owners. */
export const UserRecentHistoryMessageSchema = strictObject({
  type: Type.Literal("user.history.recent"),
  requestId: Type.Optional(RequestIdSchema),
  conversations: Type.Array(UserConversationSummarySchema, { maxItems: MAX_RECENT_HISTORY_LIMIT }),
  counts: Type.Array(WorkspaceConversationCountSchema),
});
export type UserRecentHistoryMessage = Static<typeof UserRecentHistoryMessageSchema>;
export const UserStateMessageSchema = strictObject({
  type: Type.Literal("user.state"),
  requestId: Type.Optional(RequestIdSchema),
  conversation: UserConversationStateSchema,
  editorText: Type.Optional(Type.String()),
});
export type UserStateMessage = Static<typeof UserStateMessageSchema>;

/** Full definition snapshot. Correlated for commands and uncorrelated for broadcasts. */
export const JobsMessageSchema = strictObject({
  type: Type.Literal("jobs"),
  requestId: Type.Optional(RequestIdSchema),
  jobs: Type.Array(JobSummarySchema),
});
export type JobsMessage = Static<typeof JobsMessageSchema>;

export const JobRunsMessageSchema = strictObject({
  type: Type.Literal("job.runs"),
  requestId: RequestIdSchema,
  jobId: JobIdentifierSchema,
  runs: Type.Array(JobRunSummarySchema),
  nextCursor: Type.Optional(JobRunCursorSchema),
});
export type JobRunsMessage = Static<typeof JobRunsMessageSchema>;

export const JobRunStateMessageSchema = strictObject({
  type: Type.Literal("job.run.state"),
  requestId: RequestIdSchema,
  run: JobRunStateSchema,
});
export type JobRunStateMessage = Static<typeof JobRunStateMessageSchema>;

export const JobRunUpdatedMessageSchema = strictObject({
  type: Type.Literal("job.run.updated"),
  jobId: JobIdentifierSchema,
  runId: JobIdentifierSchema,
  revision: RevisionSchema,
  run: JobRunSummarySchema,
});
export type JobRunUpdatedMessage = Static<typeof JobRunUpdatedMessageSchema>;

/** A correlated successful response, selected by the originating command. */
type Correlated<T extends { requestId?: string }> = T extends unknown ? Omit<T, "requestId"> & {
  requestId: string;
} : never;
type AckFor<TCommand extends AcknowledgedCommandType> = Omit<
  AcknowledgementMessage,
  "command"
> & { command: TCommand };
type ForkStateMessage = Correlated<StateMessage | UserStateMessage> & { editorText: string };

/**
 * The one success response expected for each command. Failures use a
 * correlated ErrorMessage instead. Uncorrelated history/state messages remain
 * valid server broadcasts and are not command responses.
 */
export type CommandSuccessByType = {
  "workspace.list": Correlated<WorkspacesMessage | UserWorkspacesMessage>;
  "workspace.members.list": WorkspaceMembersMessage;
  "workspace.members.replace": WorkspaceMembersMessage;
  "workspace.create": Correlated<WorkspacesMessage>;
  "workspace.update": Correlated<WorkspacesMessage>;
  "workspace.delete": AckFor<"workspace.delete">;
  "history.list": Correlated<HistoryMessage | UserHistoryMessage>;
  "history.recent": Correlated<RecentHistoryMessage | UserRecentHistoryMessage>;
  "conversation.create": Correlated<StateMessage | UserStateMessage>;
  "conversation.open": Correlated<StateMessage | UserStateMessage>;
  "conversation.state": Correlated<StateMessage | UserStateMessage>;
  "conversation.rename": Correlated<StateMessage | UserStateMessage>;
  "conversation.close": AckFor<"conversation.close">;
  "conversation.delete": AckFor<"conversation.delete">;
  "conversation.fork": ForkStateMessage;
  "conversation.rewind": ForkStateMessage;
  "prompt.submit": AckFor<"prompt.submit">;
  "prompt.steer": AckFor<"prompt.steer">;
  "prompt.followUp": AckFor<"prompt.followUp">;
  "conversation.abort": AckFor<"conversation.abort">;
  "job.list": Correlated<JobsMessage>;
  "job.create": Correlated<JobsMessage>;
  "job.update": Correlated<JobsMessage>;
  "job.delete": AckFor<"job.delete">;
  "job.run": JobRunStateMessage;
  "job.abort": AckFor<"job.abort">;
  "job.runs": JobRunsMessage;
  "job.run.state": JobRunStateMessage;
};
export type CommandSuccess<
  TCommand extends ClientCommandType = ClientCommandType,
> = CommandSuccessByType[TCommand];

export const MessageStartedPayloadSchema = strictObject({
  message: NormalizedMessageSchema,
});
export const MessageDeltaPayloadSchema = strictObject({
  entryId: IdentifierSchema,
  blockIndex: Type.Integer({ minimum: 0 }),
  blockType: Type.Union([Type.Literal("text"), Type.Literal("thinking")]),
  delta: Type.String(),
});
export const MessageCompletedPayloadSchema = strictObject({
  message: NormalizedMessageSchema,
  contextUsage: Type.Union([ContextUsageSchema, Type.Null()]),
});
export const ToolStartedPayloadSchema = strictObject({
  entryId: Type.Optional(IdentifierSchema),
  tool: ToolCallBlockSchema,
});
export const ToolUpdatedPayloadSchema = strictObject({
  toolCallId: IdentifierSchema,
  content: Type.String(),
  truncated: Type.Boolean(),
});
export const ToolCompletedPayloadSchema = strictObject({
  result: ToolResultBlockSchema,
});
export const StatusUpdatePayloadSchema = strictObject({
  status: LiveConversationStatusSchema,
});
export const ConversationMetadataPayloadSchema = strictObject({
  title: Type.String(),
  durable: Type.Boolean(),
  status: LiveConversationStatusSchema,
});
export type MessageStartedPayload = Static<
  typeof MessageStartedPayloadSchema
>;
export type MessageDeltaPayload = Static<typeof MessageDeltaPayloadSchema>;
export type MessageCompletedPayload = Static<
  typeof MessageCompletedPayloadSchema
>;
export type ToolStartedPayload = Static<typeof ToolStartedPayloadSchema>;
export type ToolUpdatedPayload = Static<typeof ToolUpdatedPayloadSchema>;
export type ToolCompletedPayload = Static<typeof ToolCompletedPayloadSchema>;
export type StatusUpdatePayload = Static<typeof StatusUpdatePayloadSchema>;
export type ConversationMetadataPayload = Static<
  typeof ConversationMetadataPayloadSchema
>;

export const RetryNoticeSchema = strictObject({
  kind: Type.Literal("retry"),
  phase: Type.Union([
    Type.Literal("scheduled"),
    Type.Literal("started"),
    Type.Literal("completed"),
  ]),
  message: NonEmptyStringSchema,
  attempt: Type.Optional(Type.Integer({ minimum: 1 })),
  maxAttempts: Type.Optional(Type.Integer({ minimum: 1 })),
  delayMs: Type.Optional(Type.Integer({ minimum: 0 })),
});
export const CompactionNoticeSchema = strictObject({
  kind: Type.Literal("compaction"),
  phase: Type.Union([
    Type.Literal("started"),
    Type.Literal("completed"),
    Type.Literal("aborted"),
    Type.Literal("failed"),
  ]),
  message: NonEmptyStringSchema,
});
export const RuntimeNoticeSchema = strictObject({
  kind: Type.Literal("runtime"),
  level: Type.Union([
    Type.Literal("info"),
    Type.Literal("warning"),
    Type.Literal("error"),
  ]),
  message: NonEmptyStringSchema,
});
export const StatusNoticeSchema = Type.Union([
  RetryNoticeSchema,
  CompactionNoticeSchema,
  RuntimeNoticeSchema,
]);
export type RetryNotice = Static<typeof RetryNoticeSchema>;
export type CompactionNotice = Static<typeof CompactionNoticeSchema>;
export type RuntimeNotice = Static<typeof RuntimeNoticeSchema>;
export type StatusNotice = Static<typeof StatusNoticeSchema>;
export const NoticePayloadSchema = strictObject({ notice: StatusNoticeSchema });
export type NoticePayload = Static<typeof NoticePayloadSchema>;

export const NetworkBlockedReasonSchema = Type.Union([
  Type.Literal("explicit_deny"),
  Type.Literal("not_allowed"),
  Type.Literal("local_address"),
  Type.Literal("port_not_allowed"),
  Type.Literal("dns_failure"),
  Type.Literal("limit_exceeded"),
  Type.Literal("proxy_unavailable"),
]);
export type NetworkBlockedReason = Static<typeof NetworkBlockedReasonSchema>;

export const NetworkBlockedPayloadSchema = strictObject({
  host: Type.String({ minLength: 1, maxLength: 253 }),
  port: Type.Integer({ minimum: 1, maximum: 65_535 }),
  protocol: Type.Union([
    Type.Literal("http"),
    Type.Literal("https-connect"),
    Type.Literal("socks5-tcp"),
  ]),
  reason: NetworkBlockedReasonSchema,
  occurrenceCount: Type.Optional(Type.Integer({
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
  })),
});
export type NetworkBlockedPayload = Static<typeof NetworkBlockedPayloadSchema>;

export type EventEnvelope<TType extends string, TPayload> = {
  type: TType;
  workspaceId: string;
  conversationId: string;
  revision: number;
  payload: TPayload;
};

const eventEnvelope = <TType extends string, TPayload extends TSchema>(
  type: TType,
  payload: TPayload,
) =>
  strictObject({
    type: Type.Literal(type),
    workspaceId: IdentifierSchema,
    conversationId: IdentifierSchema,
    revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    payload,
  });

export const MessageStartedEventSchema = eventEnvelope(
  "message.started",
  MessageStartedPayloadSchema,
);
export const MessageDeltaEventSchema = eventEnvelope(
  "message.delta",
  MessageDeltaPayloadSchema,
);
export const MessageCompletedEventSchema = eventEnvelope(
  "message.completed",
  MessageCompletedPayloadSchema,
);
export const ToolStartedEventSchema = eventEnvelope(
  "tool.started",
  ToolStartedPayloadSchema,
);
export const ToolUpdatedEventSchema = eventEnvelope(
  "tool.updated",
  ToolUpdatedPayloadSchema,
);
export const ToolCompletedEventSchema = eventEnvelope(
  "tool.completed",
  ToolCompletedPayloadSchema,
);
export const QueueEventSchema = eventEnvelope(
  "conversation.queue",
  QueueStateSchema,
);
export const StatusEventSchema = eventEnvelope(
  "conversation.status",
  StatusUpdatePayloadSchema,
);
export const ConversationMetadataEventSchema = eventEnvelope(
  "conversation.metadata",
  ConversationMetadataPayloadSchema,
);
export const NoticeEventSchema = eventEnvelope(
  "conversation.notice",
  NoticePayloadSchema,
);
export const NetworkBlockedEventSchema = eventEnvelope(
  "network.blocked",
  NetworkBlockedPayloadSchema,
);

export type MessageStartedEvent = Static<typeof MessageStartedEventSchema>;
export type MessageDeltaEvent = Static<typeof MessageDeltaEventSchema>;
export type MessageCompletedEvent = Static<typeof MessageCompletedEventSchema>;
export type ToolStartedEvent = Static<typeof ToolStartedEventSchema>;
export type ToolUpdatedEvent = Static<typeof ToolUpdatedEventSchema>;
export type ToolCompletedEvent = Static<typeof ToolCompletedEventSchema>;
export type QueueEvent = Static<typeof QueueEventSchema>;
export type StatusEvent = Static<typeof StatusEventSchema>;
export type ConversationMetadataEvent = Static<
  typeof ConversationMetadataEventSchema
>;
export type NoticeEvent = Static<typeof NoticeEventSchema>;
export type NetworkBlockedEvent = Static<typeof NetworkBlockedEventSchema>;

export const ConversationEventSchema = Type.Union([
  MessageStartedEventSchema,
  MessageDeltaEventSchema,
  MessageCompletedEventSchema,
  ToolStartedEventSchema,
  ToolUpdatedEventSchema,
  ToolCompletedEventSchema,
  QueueEventSchema,
  StatusEventSchema,
  ConversationMetadataEventSchema,
  NoticeEventSchema,
  NetworkBlockedEventSchema,
]);
export type ConversationEvent = Static<typeof ConversationEventSchema>;

/** Same event envelopes, but user-facing messages/queues must carry an author. */
export const UserConversationEventSchema = Type.Union([
  eventEnvelope("message.started", strictObject({ message: AttributedMessageSchema })),
  eventEnvelope("message.completed", strictObject({ message: AttributedMessageSchema, contextUsage: Type.Union([ContextUsageSchema, Type.Null()]) })),
  eventEnvelope("conversation.queue", AttributedQueueStateSchema),
  MessageDeltaEventSchema,
  ToolStartedEventSchema,
  ToolUpdatedEventSchema,
  ToolCompletedEventSchema,
  StatusEventSchema,
  ConversationMetadataEventSchema,
  NoticeEventSchema,
  NetworkBlockedEventSchema,
]);

export const ServerMessageSchema = Type.Union([
  AccessChangedMessageSchema,
  ReadyMessageSchema,
  ServerShutdownMessageSchema,
  AcknowledgementMessageSchema,
  ErrorMessageSchema,
  WorkspacesMessageSchema,
  UserWorkspacesMessageSchema,
  WorkspaceMembersMessageSchema,
  HistoryMessageSchema,
  StateMessageSchema,
  UserHistoryMessageSchema,
  UserStateMessageSchema,
  RecentHistoryMessageSchema,
  UserRecentHistoryMessageSchema,
  JobsMessageSchema,
  JobRunsMessageSchema,
  JobRunStateMessageSchema,
  JobRunUpdatedMessageSchema,
  ConversationEventSchema,
]);
export type ServerMessage = Static<typeof ServerMessageSchema>;
