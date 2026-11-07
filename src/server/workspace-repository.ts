import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";

import type Database from "better-sqlite3";

import {
  SandboxWorkspaceAdmission,
  canonicalPathsOverlap,
  isCanonicalPathContained,
} from "./sandbox/admission.js";
import {
  AppError,
  ERROR_CODES,
  toAppError,
} from "../shared/errors.js";
import {
  CONVERSATION_TOOL_NAMES,
  HTTP_TOOL_NAME_PATTERN,
  MAX_WORKSPACE_HTTP_TOOLS,
  MAX_WORKSPACE_MOUNTS,
  NETWORK_POLICY_SET_ID_MAX_LENGTH,
  NETWORK_POLICY_SET_ID_PATTERN,
  WORKSPACE_MOUNT_NAME_PATTERN,
  WORKSPACE_MOUNT_SOURCE_MAX_LENGTH,
  type ConversationToolName,
  type ManagedEgressMode,
  type NetworkPolicySetId,
  type SandboxMode,
  type SandboxNetworkPolicy,
  type Workspace,
  type WorkspaceMount,
  type WorkspaceMountAccess,
  type WorkspaceNetworkPolicyIssue,
  type WorkspacePolicyIssue,
  type WorkspaceSecurityProfile,
  type WorkspaceSessionStorage,
  type WorkspaceSummary,
} from "../shared/protocol.js";
import {
  DEFAULT_NETWORK_POLICY_SET_ID,
  type CompiledNetworkPolicySet,
} from "./network/config.js";
import { compileDestinationPolicy } from "./network/policy.js";
import type { HttpToolCatalog, HttpToolConfig } from "./http-tool-catalog.js";
import { notifyMembershipChange, requireMembershipCommitBoundary } from "./membership-events.js";
import type { AuthFileProtection } from "./auth/protected-paths.js";

interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly session_storage: WorkspaceSessionStorage;
  readonly security_profile: WorkspaceSecurityProfile;
  readonly network_policy: SandboxNetworkPolicy;
  readonly network_policy_set_id: NetworkPolicySetId;
  readonly conversation_tools_enabled: number;
  readonly created_at: number;
  readonly updated_at: number;
}

interface WorkspaceMountRow {
  readonly workspace_id: string;
  readonly name: string;
  readonly source_path: string;
  readonly access: WorkspaceMountAccess;
}

interface WorkspaceHttpToolRow {
  readonly workspace_id: string;
  readonly tool_name: string;
}

export const WORKSPACE_SESSION_DIRECTORY = path.join(".chatwca", "sessions");

export function workspaceSessionDirectory(
  workspacePath: string,
  storage: WorkspaceSessionStorage,
): string | null {
  return storage === "workspace"
    ? path.join(workspacePath, WORKSPACE_SESSION_DIRECTORY)
    : null;
}

export interface WorkspaceFileSystem {
  readonly realpath: (target: string) => string;
  readonly stat: (target: string) => { readonly isDirectory: () => boolean };
  readonly access: (target: string, mode: number) => void;
}

const nodeFileSystem: WorkspaceFileSystem = {
  realpath: (target) => realpathSync(target),
  stat: (target) => statSync(target),
  access: (target, mode) => accessSync(target, mode),
};

export interface WorkspacePolicyInputs {
  readonly mode: SandboxMode;
  /** Canonical existing directories. */
  readonly workspaceRoots: readonly string[];
  readonly dataDirectory: string;
  readonly piAgentDirectory: string;
  /** Canonical read-only mount source paths. */
  readonly readOnlyMounts: readonly string[];
  /** Canonical trusted hook roots, protected for every workspace profile. */
  readonly jobScriptRoots?: readonly string[];
  /** Server-owned, revalidated credential paths; never part of a workspace projection. */
  readonly authFileProtection?: Pick<AuthFileProtection, "paths">;
  readonly managedEgressMode?: ManagedEgressMode;
  readonly networkHelperPath?: string;
  readonly networkHelperDirectory?: string;
  /** Administrator-compiled destination sets, copied at repository construction. */
  readonly networkPolicySets?: ReadonlyMap<string, CompiledNetworkPolicySet>;
}

const LEGACY_DEFAULT_POLICY_SET: CompiledNetworkPolicySet = Object.freeze({
  id: DEFAULT_NETWORK_POLICY_SET_ID,
  label: "Default",
  allowedDomainPatterns: Object.freeze([]),
  allowedPorts: Object.freeze([]),
  destinationPolicy: compileDestinationPolicy({
    allowedDomainPatterns: [],
    deniedDomainPatterns: [],
    allowedPorts: [],
  }),
});

const DEFAULT_POLICY: WorkspacePolicyInputs = Object.freeze({
  mode: "disabled",
  workspaceRoots: Object.freeze([]),
  // In disabled mode these inert sentinels can never reject unrestricted rows.
  dataDirectory: path.parse(process.cwd()).root,
  piAgentDirectory: path.parse(process.cwd()).root,
  readOnlyMounts: Object.freeze([]),
  managedEgressMode: "disabled",
});

export interface WorkspaceRepositoryOptions {
  /** Stable process base for resolving relative workspace paths. */
  readonly cwd?: string;
  readonly uuid?: () => string;
  readonly clock?: () => number;
  readonly fileSystem?: WorkspaceFileSystem;
  readonly policy?: Readonly<WorkspacePolicyInputs>;
  readonly sandboxAdmission?: Pick<SandboxWorkspaceAdmission, "admit" | "admitMount">;
  /** Startup-frozen definitions used to validate selections and resolve runtime grants. */
  readonly httpTools?: Readonly<HttpToolCatalog>;
  /** Startup mode only; readiness/outages never change selected authority. */
  readonly searchMode?: "disabled" | "optional";
}

export interface RuntimeWorkspacePolicy {
  readonly workspaceId: string;
  readonly cwd: string;
  readonly sessionDirectory: string | null;
  readonly securityProfile: WorkspaceSecurityProfile;
  readonly mounts?: readonly WorkspaceMount[];
  readonly networkPolicy: SandboxNetworkPolicy | null;
  /** Stored workspace selection, retained even while networking is isolated. */
  readonly networkPolicySetId: NetworkPolicySetId;
  readonly effectiveNetworkPolicySetId: NetworkPolicySetId | null;
  readonly networkPolicySet: CompiledNetworkPolicySet | null;
  /** Immutable effective parent-owned definitions captured for this runtime. */
  readonly effectiveHttpTools: readonly Readonly<HttpToolConfig>[];
  /** Immutable mode-derived history tool selection; independent of readiness. */
  readonly effectiveConversationTools: readonly ConversationToolName[];
}

/** Parent-only original admission check, never serialized or replaced after IO. */
export interface WorkspaceOperationGuard {
  readonly recheck: () => void;
}

export interface CreateWorkspaceInput {
  readonly name: string;
  readonly path: string;
  readonly sessionStorage?: WorkspaceSessionStorage;
  readonly securityProfile?: WorkspaceSecurityProfile;
  readonly mounts?: readonly WorkspaceMount[];
  readonly networkPolicy?: SandboxNetworkPolicy;
  readonly networkPolicySetId?: NetworkPolicySetId;
  readonly enabledHttpTools?: readonly string[];
  readonly conversationToolsEnabled?: boolean;
  readonly acknowledgeWritableMounts?: true;
}

export interface UpdateWorkspaceInput {
  readonly name?: string;
  readonly path?: string;
  readonly securityProfile?: WorkspaceSecurityProfile;
  readonly mounts?: readonly WorkspaceMount[];
  readonly networkPolicy?: SandboxNetworkPolicy;
  readonly networkPolicySetId?: NetworkPolicySetId;
  readonly enabledHttpTools?: readonly string[];
  readonly conversationToolsEnabled?: boolean;
  readonly acknowledgeSecurityDowngrade?: true;
  readonly acknowledgeNetworkExposure?: true;
  readonly acknowledgeWritableMounts?: true;
}

function workspaceFromRow(
  row: WorkspaceRow,
  mounts: readonly WorkspaceMount[],
  enabledHttpTools: readonly string[],
): Workspace {
  if (
    row.security_profile !== "unrestricted" &&
    row.security_profile !== "workspace-sandboxed"
  ) {
    throw new AppError(ERROR_CODES.DATABASE_ERROR);
  }
  if (row.network_policy !== "isolated" && row.network_policy !== "managed-egress") {
    throw new AppError(ERROR_CODES.DATABASE_ERROR);
  }
  if (row.conversation_tools_enabled !== 0 && row.conversation_tools_enabled !== 1) {
    throw new AppError(ERROR_CODES.DATABASE_ERROR);
  }
  if (!isStructurallyValidPolicySetId(row.network_policy_set_id)) {
    throw new AppError(ERROR_CODES.DATABASE_ERROR);
  }
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    sessionStorage: row.session_storage,
    sessionDirectory: workspaceSessionDirectory(row.path, row.session_storage),
    securityProfile: row.security_profile,
    mounts: [...mounts],
    networkPolicy: row.network_policy,
    networkPolicySetId: row.network_policy_set_id,
    enabledHttpTools: [...enabledHttpTools],
    conversationToolsEnabled: row.conversation_tools_enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isStructurallyValidPolicySetId(input: unknown): input is NetworkPolicySetId {
  return typeof input === "string" &&
    input.length <= NETWORK_POLICY_SET_ID_MAX_LENGTH &&
    new RegExp(NETWORK_POLICY_SET_ID_PATTERN, "u").test(input);
}

function compareWorkspaces(left: Pick<Workspace, "id" | "name">, right: Pick<Workspace, "id" | "name">): number {
  const leftName = left.name.toLowerCase();
  const rightName = right.name.toLowerCase();
  if (leftName < rightName) return -1;
  if (leftName > rightName) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function isDuplicatePathConstraint(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    readonly code?: unknown;
    readonly message?: unknown;
  };
  return (
    candidate.code === "SQLITE_CONSTRAINT_UNIQUE" &&
    typeof candidate.message === "string" &&
    candidate.message.includes("workspaces.path")
  );
}

/**
 * Persistent CRUD boundary for ChatWCA-owned workspace metadata.
 *
 * The repository does not own the SQLite connection and never mutates anything
 * beneath a workspace or mount path. Filesystem access is limited to
 * validating registered directories and their sandbox policy.
 */
export class WorkspaceRepository {
  readonly #connection: Database.Database;
  readonly #cwd: string;
  readonly #uuid: () => string;
  readonly #clock: () => number;
  readonly #fileSystem: WorkspaceFileSystem;
  readonly #policy: Readonly<WorkspacePolicyInputs>;
  readonly #sandboxAdmission: Pick<SandboxWorkspaceAdmission, "admit" | "admitMount">;
  readonly #networkPolicySets: ReadonlyMap<string, CompiledNetworkPolicySet>;
  readonly #httpToolByName: ReadonlyMap<string, Readonly<HttpToolConfig>>;
  readonly #searchMode: "disabled" | "optional";
  readonly #listStatement: Database.Statement<[], WorkspaceRow>;
  readonly #getStatement: Database.Statement<[string], WorkspaceRow>;
  readonly #insertStatement: Database.Statement<
    [string, string, string, WorkspaceSessionStorage, WorkspaceSecurityProfile, SandboxNetworkPolicy, NetworkPolicySetId, number, number, number]
  >;
  readonly #updateStatement: Database.Statement<
    [string, string, WorkspaceSecurityProfile, SandboxNetworkPolicy, NetworkPolicySetId, number, number, string]
  >;
  readonly #deleteStatement: Database.Statement<[string]>;
  readonly #listMountsStatement: Database.Statement<[string], WorkspaceMountRow>;
  readonly #insertMountStatement: Database.Statement<[string, string, string, WorkspaceMountAccess]>;
  readonly #deleteMountsStatement: Database.Statement<[string]>;
  readonly #listHttpToolsStatement: Database.Statement<[string], WorkspaceHttpToolRow>;
  readonly #insertHttpToolStatement: Database.Statement<[string, string]>;
  readonly #deleteHttpToolsStatement: Database.Statement<[string]>;
  readonly #referencingJobStatement: Database.Statement<[string], { readonly found: number }>;

  constructor(
    connection: Database.Database,
    options: WorkspaceRepositoryOptions = {},
  ) {
    this.#connection = connection;
    this.#cwd = path.resolve(options.cwd ?? process.cwd());
    this.#uuid = options.uuid ?? randomUUID;
    this.#clock = options.clock ?? Date.now;
    this.#fileSystem = options.fileSystem ?? nodeFileSystem;
    const suppliedPolicy = options.policy ?? DEFAULT_POLICY;
    this.#policy = Object.freeze({
      ...suppliedPolicy,
      workspaceRoots: Object.freeze([...suppliedPolicy.workspaceRoots]),
      readOnlyMounts: Object.freeze([...suppliedPolicy.readOnlyMounts]),
      jobScriptRoots: Object.freeze([...(suppliedPolicy.jobScriptRoots ?? [])]),
      managedEgressMode: suppliedPolicy.managedEgressMode ?? "disabled",
    });
    this.#networkPolicySets = new Map(
      suppliedPolicy.networkPolicySets ?? [[DEFAULT_NETWORK_POLICY_SET_ID, LEGACY_DEFAULT_POLICY_SET]],
    );
    this.#httpToolByName = new Map(
      (options.httpTools?.tools ?? []).map((tool) => [tool.name, tool]),
    );
    this.#searchMode = options.searchMode ?? "disabled";
    this.#sandboxAdmission = options.sandboxAdmission ?? new SandboxWorkspaceAdmission();

    try {
      this.#listStatement = connection.prepare<[], WorkspaceRow>(
        "SELECT id, name, path, session_storage, security_profile, network_policy, network_policy_set_id, conversation_tools_enabled, created_at, updated_at FROM workspaces",
      );
      this.#getStatement = connection.prepare<[string], WorkspaceRow>(
        "SELECT id, name, path, session_storage, security_profile, network_policy, network_policy_set_id, conversation_tools_enabled, created_at, updated_at FROM workspaces WHERE id = ?",
      );
      this.#insertStatement = connection.prepare<
        [string, string, string, WorkspaceSessionStorage, WorkspaceSecurityProfile, SandboxNetworkPolicy, NetworkPolicySetId, number, number, number]
      >(
        "INSERT INTO workspaces (id, name, path, session_storage, security_profile, network_policy, network_policy_set_id, conversation_tools_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      this.#updateStatement = connection.prepare<
        [string, string, WorkspaceSecurityProfile, SandboxNetworkPolicy, NetworkPolicySetId, number, number, string]
      >(
        "UPDATE workspaces SET name = ?, path = ?, security_profile = ?, network_policy = ?, network_policy_set_id = ?, conversation_tools_enabled = ?, updated_at = ? WHERE id = ?",
      );
      this.#deleteStatement = connection.prepare<[string]>(
        "DELETE FROM workspaces WHERE id = ?",
      );
      this.#listMountsStatement = connection.prepare<[string], WorkspaceMountRow>(
        "SELECT workspace_id, name, source_path, access FROM workspace_mounts WHERE workspace_id = ? ORDER BY name",
      );
      this.#insertMountStatement = connection.prepare<[string, string, string, WorkspaceMountAccess]>(
        "INSERT INTO workspace_mounts (workspace_id, name, source_path, access) VALUES (?, ?, ?, ?)",
      );
      this.#deleteMountsStatement = connection.prepare<[string]>(
        "DELETE FROM workspace_mounts WHERE workspace_id = ?",
      );
      this.#listHttpToolsStatement = connection.prepare<[string], WorkspaceHttpToolRow>(
        "SELECT workspace_id, tool_name FROM workspace_http_tools WHERE workspace_id = ? ORDER BY tool_name",
      );
      this.#insertHttpToolStatement = connection.prepare<[string, string]>(
        "INSERT INTO workspace_http_tools (workspace_id, tool_name) VALUES (?, ?)",
      );
      this.#deleteHttpToolsStatement = connection.prepare<[string]>(
        "DELETE FROM workspace_http_tools WHERE workspace_id = ?",
      );
      this.#referencingJobStatement = connection.prepare<[string], { readonly found: number }>(
        "SELECT 1 AS found FROM jobs WHERE workspace_id = ? LIMIT 1",
      );
    } catch (error) {
      throw toAppError(error, { source: "database" });
    }
  }

  list(): WorkspaceSummary[] {
    return this.#database(() => this.#listStatement.all()
      .map((row) => this.#summary(this.#workspaceFromRow(row)))
      .sort(compareWorkspaces));
  }

  /** Stored session scopes only: no filesystem probes or runtime-policy evaluation. */
  listRegistrations(): readonly Readonly<Pick<Workspace, "id" | "name" | "path" | "sessionDirectory">>[] {
    return this.#database(() => Object.freeze(this.#listStatement.all().map((row) => Object.freeze({
      id: row.id, name: row.name, path: row.path, sessionDirectory: workspaceSessionDirectory(row.path, row.session_storage),
    })).sort(compareWorkspaces)));
  }

  get(workspaceId: string): WorkspaceSummary {
    const workspace = this.#getStored(workspaceId);
    return this.#summary(workspace);
  }

  /** Resolve a row for scoped history/filesystem operations that start no tools. */
  requireAvailable(workspaceId: string): Workspace {
    const workspace = this.#getStored(workspaceId);
    if (this.#authPathOverlap(workspace) || !this.#isAvailable(workspace)) {
      throw new AppError(ERROR_CODES.WORKSPACE_UNAVAILABLE);
    }
    return workspace;
  }

  /** Freshly resolve all policy needed to construct a conversation runtime. */
  async requireUsable(workspaceId: string, guard?: WorkspaceOperationGuard): Promise<RuntimeWorkspacePolicy> {
    guard?.recheck();
    const workspace = this.requireAvailable(workspaceId);
    const evaluation = this.#evaluatePolicy(workspace);
    if (!evaluation.usable || evaluation.effectiveSecurityProfile === null) {
      if (evaluation.policyIssue === "sandbox_disabled") {
        throw new AppError(ERROR_CODES.SANDBOX_DISABLED);
      }
      if (evaluation.networkPolicyIssue === "managed_egress_disabled") {
        throw new AppError(ERROR_CODES.MANAGED_EGRESS_DISABLED);
      }
      if (evaluation.networkPolicyIssue === "managed_egress_policy_set_unavailable") {
        throw new AppError(ERROR_CODES.NETWORK_POLICY_INVALID);
      }
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }

    if (evaluation.effectiveSecurityProfile === "workspace-sandboxed") {
      try {
        guard?.recheck();
        await this.#sandboxAdmission.admit({
          workspacePath: workspace.path,
          workspaceRoots: this.#policy.workspaceRoots,
          protectedPaths: this.#protectedPaths(),
        });
        guard?.recheck();
        for (const mount of workspace.mounts) {
          guard?.recheck();
          await this.#sandboxAdmission.admitMount({
            sourcePath: mount.source,
            writable: mount.access === "read-write",
          });
          guard?.recheck();
        }
      } catch (error) {
        guard?.recheck();
        throw error;
      }
    }
    guard?.recheck();
    // The bounded socket walks above yield. Revalidate credentials and all stored
    // policy after those waits before admitting runtime construction.
    if (!this.#evaluatePolicy(workspace).usable) {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }
    const mounts = evaluation.effectiveSecurityProfile === "workspace-sandboxed"
      ? Object.freeze(workspace.mounts.map((mount) => Object.freeze({ ...mount })))
      : Object.freeze([]);
    return Object.freeze({
      workspaceId: workspace.id,
      cwd: workspace.path,
      sessionDirectory: workspace.sessionDirectory,
      securityProfile: evaluation.effectiveSecurityProfile,
      mounts,
      networkPolicy: evaluation.effectiveNetworkPolicy,
      networkPolicySetId: workspace.networkPolicySetId,
      effectiveNetworkPolicySetId: evaluation.effectiveNetworkPolicySetId,
      networkPolicySet: evaluation.effectiveNetworkPolicySetId === null
        ? null
        : this.#networkPolicySets.get(evaluation.effectiveNetworkPolicySetId) ?? null,
      effectiveConversationTools: Object.freeze(this.#conversationTools(workspace)),
      effectiveHttpTools: Object.freeze(workspace.enabledHttpTools.flatMap((name) => {
        const tool = this.#httpToolByName.get(name);
        return tool === undefined ? [] : [tool];
      })),
    });
  }

  create(input: CreateWorkspaceInput, guard?: WorkspaceOperationGuard): WorkspaceSummary {
    guard?.recheck();
    requireMembershipCommitBoundary(this.#connection);
    const name = this.#validName(input.name);
    const conversationToolsEnabled = this.#validConversationToolsEnabled(
      input.conversationToolsEnabled === undefined ? false : input.conversationToolsEnabled,
    );
    const sessionStorage = this.#validSessionStorage(
      input.sessionStorage ?? "pi-default",
    );
    // The wire protocol requires this field. The fallback keeps trusted legacy
    // server callers source-compatible while preserving disabled-mode behavior.
    const securityProfile = this.#validSecurityProfile(
      input.securityProfile ?? "unrestricted",
    );
    this.#assertCreateProfileAllowed(securityProfile);
    const networkPolicy = this.#validNetworkPolicy(
      input.networkPolicy ?? "isolated",
    );
    const networkPolicySetId = this.#validNetworkPolicySetId(
      input.networkPolicySetId ?? DEFAULT_NETWORK_POLICY_SET_ID,
    );
    if (!this.#networkPolicySets.has(networkPolicySetId)) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (
      securityProfile === "workspace-sandboxed" &&
      networkPolicy === "managed-egress" &&
      this.#policy.managedEgressMode !== "optional"
    ) {
      throw new AppError(ERROR_CODES.MANAGED_EGRESS_DISABLED);
    }
    const canonicalPath = this.#canonicalDirectory(
      input.path,
      sessionStorage === "workspace",
    );
    const sessionDirectory = workspaceSessionDirectory(
      canonicalPath,
      sessionStorage,
    );
    if (
      sessionDirectory !== null &&
      !this.#isSessionDirectoryContained(canonicalPath, sessionDirectory)
    ) {
      throw new AppError(ERROR_CODES.INVALID_WORKSPACE_PATH);
    }
    const mounts = this.#validMounts(input.mounts ?? [], canonicalPath);
    const enabledHttpTools = this.#validHttpTools(input.enabledHttpTools ?? []);
    const addsWritableMounts = mounts.some(({ access }) => access === "read-write");
    if (input.acknowledgeWritableMounts === true && !addsWritableMounts) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (addsWritableMounts && input.acknowledgeWritableMounts !== true) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    guard?.recheck();
    this.#assertPathPolicy(canonicalPath, securityProfile, networkPolicy, mounts);
    const id = this.#uuid();
    const now = this.#clock();

    this.#database(() => {
      try {
        guard?.recheck();
        this.#connection.transaction(() => {
          guard?.recheck();
          this.#insertStatement.run(
            id,
            name,
            canonicalPath,
            sessionStorage,
            securityProfile,
            networkPolicy,
            networkPolicySetId,
            conversationToolsEnabled ? 1 : 0,
            now,
            now,
          );
          for (const mount of mounts) {
            this.#insertMountStatement.run(id, mount.name, mount.source, mount.access);
          }
          for (const toolName of enabledHttpTools) {
            this.#insertHttpToolStatement.run(id, toolName);
          }
        })();
      } catch (error) {
        if (isDuplicatePathConstraint(error)) {
          throw toAppError(error, {
            source: "workspace",
            issue: "duplicate",
          });
        }
        throw error;
      }
    });

    return this.#summary({
      id,
      name,
      path: canonicalPath,
      sessionStorage,
      sessionDirectory,
      securityProfile,
      mounts: [...mounts],
      networkPolicy,
      networkPolicySetId,
      enabledHttpTools: [...enabledHttpTools],
      conversationToolsEnabled,
      createdAt: now,
      updatedAt: now,
    });
  }

  update(
    workspaceId: string,
    changes: UpdateWorkspaceInput,
    guard?: WorkspaceOperationGuard,
  ): WorkspaceSummary {
    guard?.recheck();
    requireMembershipCommitBoundary(this.#connection);
    const current = this.#getStored(workspaceId);
    if (
      changes.name === undefined &&
      changes.path === undefined &&
      changes.securityProfile === undefined &&
      changes.mounts === undefined &&
      changes.networkPolicy === undefined &&
      changes.networkPolicySetId === undefined &&
      changes.enabledHttpTools === undefined &&
      changes.conversationToolsEnabled === undefined
    ) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }

    const conversationToolsEnabled = changes.conversationToolsEnabled === undefined
      ? current.conversationToolsEnabled
      : this.#validConversationToolsEnabled(changes.conversationToolsEnabled);
    const securityProfile = changes.securityProfile === undefined
      ? current.securityProfile
      : this.#validSecurityProfile(changes.securityProfile);
    const isDowngrade =
      current.securityProfile === "workspace-sandboxed" &&
      securityProfile === "unrestricted";
    if (changes.acknowledgeSecurityDowngrade === true && !isDowngrade) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (isDowngrade && changes.acknowledgeSecurityDowngrade !== true) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (
      changes.securityProfile !== undefined &&
      this.#policy.mode === "disabled" &&
      securityProfile === "workspace-sandboxed"
    ) {
      throw new AppError(ERROR_CODES.SANDBOX_DISABLED);
    }
    if (
      changes.securityProfile !== undefined &&
      this.#policy.mode === "required" &&
      securityProfile !== "workspace-sandboxed"
    ) {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }

    const networkPolicy = changes.networkPolicy === undefined
      ? current.networkPolicy
      : this.#validNetworkPolicy(changes.networkPolicy);
    const networkPolicySetId = changes.networkPolicySetId === undefined
      ? current.networkPolicySetId
      : this.#validNetworkPolicySetId(changes.networkPolicySetId);
    if (changes.networkPolicySetId !== undefined && !this.#networkPolicySets.has(networkPolicySetId)) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    const enablesManagedEgress =
      (current.securityProfile !== "workspace-sandboxed" || current.networkPolicy !== "managed-egress") &&
      securityProfile === "workspace-sandboxed" && networkPolicy === "managed-egress";
    // Preserve the original conservative acknowledgement rule even when the
    // workspace is currently unrestricted; a later profile change must not
    // activate an unacknowledged stored managed-network request.
    const selectsManagedNetwork =
      current.networkPolicy === "isolated" && networkPolicy === "managed-egress";
    const changesManagedSet =
      current.networkPolicySetId !== networkPolicySetId &&
      (current.networkPolicy === "managed-egress" || networkPolicy === "managed-egress");
    const addsNetworkExposure = enablesManagedEgress || selectsManagedNetwork || changesManagedSet;
    if (changes.acknowledgeNetworkExposure === true && !addsNetworkExposure) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (addsNetworkExposure && changes.acknowledgeNetworkExposure !== true) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (
      (changes.securityProfile !== undefined || changes.networkPolicy !== undefined) &&
      securityProfile === "workspace-sandboxed" &&
      networkPolicy === "managed-egress" &&
      this.#policy.managedEgressMode !== "optional"
    ) {
      throw new AppError(ERROR_CODES.MANAGED_EGRESS_DISABLED);
    }

    // A name-only update deliberately does not touch the filesystem. This lets
    // an unavailable registered workspace still be renamed.
    const name =
      changes.name === undefined ? current.name : this.#validName(changes.name);
    const canonicalPath =
      changes.path === undefined
        ? current.path
        : this.#canonicalDirectory(
            changes.path,
            current.sessionStorage === "workspace",
          );
    const mounts = changes.mounts === undefined
      ? current.mounts
      : this.#validMounts(changes.mounts, canonicalPath);
    const previousMounts = new Map(current.mounts.map((mount) => [mount.name, mount]));
    const addsWritableMounts = changes.mounts !== undefined && mounts.some((mount) => {
      if (mount.access !== "read-write") return false;
      const previous = previousMounts.get(mount.name);
      return previous === undefined || previous.access !== "read-write" || previous.source !== mount.source;
    });
    if (changes.acknowledgeWritableMounts === true && !addsWritableMounts) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    if (addsWritableMounts && changes.acknowledgeWritableMounts !== true) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    const sessionDirectory = workspaceSessionDirectory(
      canonicalPath,
      current.sessionStorage,
    );
    if (
      changes.path !== undefined &&
      sessionDirectory !== null &&
      !this.#isSessionDirectoryContained(canonicalPath, sessionDirectory)
    ) {
      throw new AppError(ERROR_CODES.INVALID_WORKSPACE_PATH);
    }
    if (
      changes.path !== undefined ||
      changes.securityProfile !== undefined ||
      changes.mounts !== undefined ||
      changes.networkPolicy !== undefined ||
      changes.networkPolicySetId !== undefined
    ) {
      this.#assertPathPolicy(canonicalPath, securityProfile, networkPolicy, mounts);
    }
    const enabledHttpTools = changes.enabledHttpTools === undefined
      ? current.enabledHttpTools
      : this.#validHttpTools(changes.enabledHttpTools);
    const now = this.#clock();

    this.#database(() => {
      try {
        guard?.recheck();
        this.#connection.transaction(() => {
          guard?.recheck();
          // Check inside the write transaction. The database trigger is the
          // final guard across connections; this gives callers a stable error.
          if (securityProfile === "unrestricted" && this.#connection.prepare(
            "SELECT 1 FROM workspace_memberships WHERE workspace_id = ? LIMIT 1",
          ).get(workspaceId) !== undefined) {
            throw new AppError(ERROR_CODES.INVALID_COMMAND);
          }
          guard?.recheck();
          const result = this.#updateStatement.run(
            name,
            canonicalPath,
            securityProfile,
            networkPolicy,
            networkPolicySetId,
            conversationToolsEnabled ? 1 : 0,
            now,
            workspaceId,
          );
          if (result.changes !== 1) {
            throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
          }
          if (changes.mounts !== undefined) {
            this.#deleteMountsStatement.run(workspaceId);
            for (const mount of mounts) {
              this.#insertMountStatement.run(workspaceId, mount.name, mount.source, mount.access);
            }
          }
          if (changes.enabledHttpTools !== undefined) {
            this.#deleteHttpToolsStatement.run(workspaceId);
            for (const toolName of enabledHttpTools) {
              this.#insertHttpToolStatement.run(workspaceId, toolName);
            }
          }
        })();
      } catch (error) {
        if (isDuplicatePathConstraint(error)) {
          throw toAppError(error, {
            source: "workspace",
            issue: "duplicate",
          });
        }
        throw error;
      }
    });

    return this.#summary({
      ...current,
      name,
      path: canonicalPath,
      sessionDirectory,
      securityProfile,
      mounts: [...mounts],
      networkPolicy,
      networkPolicySetId,
      enabledHttpTools: [...enabledHttpTools],
      conversationToolsEnabled,
      updatedAt: now,
    });
  }

  delete(workspaceId: string, guard?: WorkspaceOperationGuard): void {
    guard?.recheck();
    requireMembershipCommitBoundary(this.#connection);
    this.#database(() => this.#connection.transaction(() => {
      guard?.recheck();
      if (this.#referencingJobStatement.get(workspaceId) !== undefined) {
        throw new AppError(ERROR_CODES.WORKSPACE_BUSY);
      }
      guard?.recheck();
      const result = this.#deleteStatement.run(workspaceId);
      if (result.changes !== 1) {
        throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
      }
    }).immediate());
    // Cascade has committed. Invalidate even when no members remain so
    // subscribers can discard the deleted workspace without cached grants.
    notifyMembershipChange(this.#connection, workspaceId);
  }

  #getStored(workspaceId: string): Workspace {
    const row = this.#database(() => this.#getStatement.get(workspaceId));
    if (row === undefined) {
      throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
    }
    return this.#workspaceFromRow(row);
  }

  #workspaceFromRow(row: WorkspaceRow): Workspace {
    const mounts = this.#listMountsStatement.all(row.id).map((mount): WorkspaceMount => {
      if (
        mount.workspace_id !== row.id ||
        !new RegExp(WORKSPACE_MOUNT_NAME_PATTERN, "u").test(mount.name) ||
        !path.isAbsolute(mount.source_path) ||
        mount.source_path.length > WORKSPACE_MOUNT_SOURCE_MAX_LENGTH ||
        (mount.access !== "read-only" && mount.access !== "read-write")
      ) {
        throw new AppError(ERROR_CODES.DATABASE_ERROR);
      }
      return Object.freeze({
        name: mount.name,
        source: mount.source_path,
        access: mount.access,
      });
    });
    if (mounts.length > MAX_WORKSPACE_MOUNTS) {
      throw new AppError(ERROR_CODES.DATABASE_ERROR);
    }
    const enabledHttpTools = this.#listHttpToolsStatement.all(row.id).map(({ workspace_id, tool_name }) => {
      if (
        workspace_id !== row.id ||
        !new RegExp(HTTP_TOOL_NAME_PATTERN, "u").test(tool_name)
      ) {
        throw new AppError(ERROR_CODES.DATABASE_ERROR);
      }
      return tool_name;
    });
    if (enabledHttpTools.length > MAX_WORKSPACE_HTTP_TOOLS) {
      throw new AppError(ERROR_CODES.DATABASE_ERROR);
    }
    return workspaceFromRow(row, Object.freeze(mounts), Object.freeze(enabledHttpTools));
  }

  #validConversationToolsEnabled(input: unknown): boolean {
    if (typeof input !== "boolean") throw new AppError(ERROR_CODES.INVALID_COMMAND);
    return input;
  }

  #validHttpTools(input: readonly string[]): readonly string[] {
    if (!Array.isArray(input) || input.length > MAX_WORKSPACE_HTTP_TOOLS) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    const names = new Set<string>();
    for (const name of input) {
      if (
        typeof name !== "string" ||
        !new RegExp(HTTP_TOOL_NAME_PATTERN, "u").test(name) ||
        names.has(name) ||
        !this.#httpToolByName.has(name)
      ) {
        throw new AppError(ERROR_CODES.INVALID_COMMAND);
      }
      names.add(name);
    }
    return Object.freeze([...names].sort());
  }

  #validMounts(input: readonly WorkspaceMount[], workspacePath: string): readonly WorkspaceMount[] {
    if (!Array.isArray(input) || input.length > MAX_WORKSPACE_MOUNTS) {
      throw new AppError(ERROR_CODES.INVALID_WORKSPACE_MOUNT);
    }
    const mounts: WorkspaceMount[] = [];
    const names = new Set<string>();
    for (const candidate of input) {
      if (
        typeof candidate !== "object" || candidate === null ||
        typeof candidate.name !== "string" ||
        !new RegExp(WORKSPACE_MOUNT_NAME_PATTERN, "u").test(candidate.name) ||
        names.has(candidate.name) ||
        typeof candidate.source !== "string" ||
        candidate.source.length > WORKSPACE_MOUNT_SOURCE_MAX_LENGTH ||
        !path.isAbsolute(candidate.source) ||
        (candidate.access !== "read-only" && candidate.access !== "read-write")
      ) {
        throw new AppError(ERROR_CODES.INVALID_WORKSPACE_MOUNT);
      }
      try {
        const source = path.normalize(this.#fileSystem.realpath(candidate.source));
        if (!path.isAbsolute(source) || !this.#fileSystem.stat(source).isDirectory()) {
          throw new Error("mount source is not a directory");
        }
        this.#fileSystem.access(
          source,
          fsConstants.R_OK | fsConstants.X_OK |
            (candidate.access === "read-write" ? fsConstants.W_OK : 0),
        );
        if (
          canonicalPathsOverlap(source, workspacePath) ||
          this.#protectedPaths().some((protectedPath) => canonicalPathsOverlap(source, protectedPath)) ||
          mounts.some((mount) => canonicalPathsOverlap(source, mount.source))
        ) {
          throw new Error("mount source overlaps another admitted path");
        }
        names.add(candidate.name);
        mounts.push(Object.freeze({
          name: candidate.name,
          source,
          access: candidate.access,
        }));
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(ERROR_CODES.INVALID_WORKSPACE_MOUNT, { cause: error });
      }
    }
    return Object.freeze(mounts);
  }

  #validName(input: string): string {
    if (typeof input !== "string") {
      throw new AppError(ERROR_CODES.INVALID_WORKSPACE_NAME);
    }
    const name = input.trim();
    if (name.length === 0) {
      throw new AppError(ERROR_CODES.INVALID_WORKSPACE_NAME);
    }
    return name;
  }

  #validSessionStorage(input: unknown): WorkspaceSessionStorage {
    if (input !== "pi-default" && input !== "workspace") {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return input;
  }

  #validSecurityProfile(input: unknown): WorkspaceSecurityProfile {
    if (input !== "unrestricted" && input !== "workspace-sandboxed") {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return input;
  }

  #validNetworkPolicy(input: unknown): SandboxNetworkPolicy {
    if (input !== "isolated" && input !== "managed-egress") {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return input;
  }

  #validNetworkPolicySetId(input: unknown): NetworkPolicySetId {
    if (!isStructurallyValidPolicySetId(input)) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return input;
  }

  #assertCreateProfileAllowed(profile: WorkspaceSecurityProfile): void {
    if (this.#policy.mode === "disabled" && profile === "workspace-sandboxed") {
      throw new AppError(ERROR_CODES.SANDBOX_DISABLED);
    }
    if (this.#policy.mode === "required" && profile !== "workspace-sandboxed") {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }
  }

  #assertPathPolicy(
    canonicalPath: string,
    storedProfile: WorkspaceSecurityProfile,
    networkPolicy: SandboxNetworkPolicy,
    mounts: readonly WorkspaceMount[] = [],
  ): void {
    const workspace: Workspace = {
      id: "policy-candidate",
      name: "policy-candidate",
      path: canonicalPath,
      sessionStorage: "pi-default",
      sessionDirectory: null,
      securityProfile: storedProfile,
      mounts: [...mounts],
      networkPolicy,
      networkPolicySetId: DEFAULT_NETWORK_POLICY_SET_ID,
      enabledHttpTools: [],
      conversationToolsEnabled: false,
      createdAt: 0,
      updatedAt: 0,
    };
    const evaluation = this.#evaluatePolicy(workspace, true);
    if (evaluation.policyIssue === "outside_workspace_roots" ||
        evaluation.policyIssue === "protected_path_overlap") {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }
  }

  #canonicalDirectory(input: string, requireWrite = false): string {
    if (typeof input !== "string" || input.length === 0) {
      throw new AppError(ERROR_CODES.INVALID_WORKSPACE_PATH);
    }

    try {
      const resolved = path.resolve(this.#cwd, input);
      const real = this.#fileSystem.realpath(resolved);
      const canonical = path.isAbsolute(real)
        ? path.normalize(real)
        : path.resolve(this.#cwd, real);
      if (!this.#fileSystem.stat(canonical).isDirectory()) {
        throw new Error("Workspace target is not a directory");
      }
      this.#fileSystem.access(
        canonical,
        fsConstants.R_OK |
          fsConstants.X_OK |
          (requireWrite ? fsConstants.W_OK : 0),
      );
      return canonical;
    } catch (error) {
      throw toAppError(error, { source: "workspace", issue: "path" });
    }
  }

  #isAvailable(workspace: Workspace): boolean {
    try {
      const canonical = path.normalize(this.#fileSystem.realpath(workspace.path));
      if (canonical !== path.normalize(workspace.path)) return false;
      if (!this.#fileSystem.stat(canonical).isDirectory()) return false;
      this.#fileSystem.access(
        workspace.path,
        fsConstants.R_OK |
          fsConstants.X_OK |
          (workspace.sessionStorage === "workspace" ? fsConstants.W_OK : 0),
      );
      if (
        workspace.sessionDirectory !== null &&
        !this.#isSessionDirectoryContained(
          workspace.path,
          workspace.sessionDirectory,
        )
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  #mountsAvailable(mounts: readonly WorkspaceMount[]): boolean {
    try {
      for (const mount of mounts) {
        const canonical = path.normalize(this.#fileSystem.realpath(mount.source));
        if (canonical !== path.normalize(mount.source)) return false;
        if (!this.#fileSystem.stat(canonical).isDirectory()) return false;
        this.#fileSystem.access(
          canonical,
          fsConstants.R_OK | fsConstants.X_OK |
            (mount.access === "read-write" ? fsConstants.W_OK : 0),
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  #isSessionDirectoryContained(
    workspacePath: string,
    sessionDirectory: string,
  ): boolean {
    for (const candidate of [path.dirname(sessionDirectory), sessionDirectory]) {
      try {
        const canonical = this.#fileSystem.realpath(candidate);
        if (!this.#fileSystem.stat(canonical).isDirectory()) return false;
        this.#fileSystem.access(
          canonical,
          fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK,
        );
        const relative = path.relative(workspacePath, canonical);
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        ) {
          return false;
        }
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? (error as { readonly code?: unknown }).code
            : undefined;
        if (code !== "ENOENT") return false;
      }
    }
    return true;
  }

  #protectedPaths(): readonly string[] {
    const protectedPaths = [
      this.#policy.dataDirectory,
      this.#policy.piAgentDirectory,
      ...this.#policy.readOnlyMounts,
      ...(this.#policy.jobScriptRoots ?? []),
      ...(this.#policy.authFileProtection?.paths() ?? []),
    ];
    if (this.#policy.managedEgressMode === "optional") {
      if (this.#policy.networkHelperPath !== undefined) {
        protectedPaths.push(this.#policy.networkHelperPath);
      }
      if (this.#policy.networkHelperDirectory !== undefined) {
        protectedPaths.push(this.#policy.networkHelperDirectory);
      }
    }
    return protectedPaths;
  }

  #authPathOverlap(workspace: Workspace): boolean {
    try {
      return (this.#policy.authFileProtection?.paths() ?? []).some((protectedPath) =>
        canonicalPathsOverlap(workspace.path, protectedPath) ||
        workspace.mounts.some((mount) => canonicalPathsOverlap(mount.source, protectedPath))
      );
    } catch {
      // Missing/retargeted authentication state is never an unprotected path.
      return true;
    }
  }

  #evaluatePolicy(
    workspace: Workspace,
    ignoreDisabledRequest = false,
  ): Pick<WorkspaceSummary,
    | "effectiveSecurityProfile"
    | "effectiveNetworkPolicy"
    | "effectiveNetworkPolicySetId"
    | "networkPolicyIssue"
    | "usable"
    | "policyIssue"
  > {
    let effectiveSecurityProfile: WorkspaceSecurityProfile | null;
    let policyIssue: WorkspacePolicyIssue = null;
    if (this.#policy.mode === "disabled") {
      if (workspace.securityProfile === "workspace-sandboxed") {
        effectiveSecurityProfile = null;
        if (!ignoreDisabledRequest) policyIssue = "sandbox_disabled";
      } else {
        effectiveSecurityProfile = "unrestricted";
      }
    } else if (this.#policy.mode === "required") {
      effectiveSecurityProfile = "workspace-sandboxed";
    } else {
      effectiveSecurityProfile = workspace.securityProfile;
    }

    const effectiveNetworkPolicy = effectiveSecurityProfile === "workspace-sandboxed"
      ? workspace.networkPolicy
      : null;
    let networkPolicyIssue: WorkspaceNetworkPolicyIssue = null;
    if (
      !ignoreDisabledRequest &&
      effectiveNetworkPolicy === "managed-egress" &&
      this.#policy.managedEgressMode !== "optional"
    ) {
      networkPolicyIssue = "managed_egress_disabled";
    } else if (
      !ignoreDisabledRequest &&
      effectiveNetworkPolicy === "managed-egress" &&
      !this.#networkPolicySets.has(workspace.networkPolicySetId)
    ) {
      networkPolicyIssue = "managed_egress_policy_set_unavailable";
    }

    if (
      policyIssue === null &&
      this.#policy.workspaceRoots.length > 0 &&
      !this.#policy.workspaceRoots.some((root) => isCanonicalPathContained(root, workspace.path))
    ) {
      policyIssue = "outside_workspace_roots";
    }

    if (this.#authPathOverlap(workspace)) {
      policyIssue = "protected_path_overlap";
    }

    // Trusted hook roots are protected even for an unrestricted definition.
    // A later profile switch must never turn a pre-existing overlap into tool
    // authority over a hook, and unrestricted Pi tools can write the workspace.
    if (
      policyIssue === null &&
      (this.#policy.jobScriptRoots ?? []).some((scriptRoot) =>
        canonicalPathsOverlap(workspace.path, scriptRoot) ||
        workspace.mounts.some((mount) => canonicalPathsOverlap(mount.source, scriptRoot))
      )
    ) {
      policyIssue = "protected_path_overlap";
    }

    if (policyIssue === null && effectiveSecurityProfile === "workspace-sandboxed") {
      const mountOverlap = workspace.mounts.some((mount, index) =>
        canonicalPathsOverlap(workspace.path, mount.source) ||
        this.#protectedPaths().some((protectedPath) => canonicalPathsOverlap(mount.source, protectedPath)) ||
        workspace.mounts.some((other, otherIndex) =>
          index !== otherIndex && canonicalPathsOverlap(mount.source, other.source)
        )
      );
      if (
        this.#protectedPaths().some((protectedPath) => canonicalPathsOverlap(workspace.path, protectedPath)) ||
        mountOverlap
      ) {
        policyIssue = "protected_path_overlap";
      } else if (!this.#mountsAvailable(workspace.mounts)) {
        policyIssue = "mount_unavailable";
      }
    }

    const usable =
      effectiveSecurityProfile !== null &&
      policyIssue === null &&
      networkPolicyIssue === null &&
      this.#isAvailable(workspace);
    return {
      effectiveSecurityProfile,
      effectiveNetworkPolicy,
      effectiveNetworkPolicySetId:
        usable && effectiveSecurityProfile === "workspace-sandboxed" &&
          effectiveNetworkPolicy === "managed-egress"
          ? workspace.networkPolicySetId
          : null,
      networkPolicyIssue,
      usable,
      policyIssue,
    };
  }

  #conversationTools(workspace: Workspace): ConversationToolName[] {
    return workspace.conversationToolsEnabled && this.#searchMode === "optional"
      ? [...CONVERSATION_TOOL_NAMES] : [];
  }

  #summary(workspace: Workspace): WorkspaceSummary {
    const available = this.#isAvailable(workspace);
    const evaluation = this.#evaluatePolicy(workspace);
    return {
      ...workspace,
      enabledHttpTools: [...workspace.enabledHttpTools],
      effectiveHttpTools: workspace.enabledHttpTools.filter((name) => this.#httpToolByName.has(name)),
      effectiveConversationTools: this.#conversationTools(workspace),
      available,
      ...evaluation,
      usable: available && evaluation.usable,
    };
  }

  #database<T>(operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw toAppError(error, { source: "database" });
    }
  }
}
