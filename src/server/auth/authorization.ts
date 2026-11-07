import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { WorkspaceSummary } from "../../shared/protocol.js";
import type { MembershipRepository } from "../membership-repository.js";
import type { SessionHistory, SessionHistoryWorkspace } from "../session-history.js";
import type { RuntimeWorkspacePolicy, WorkspaceRepository } from "../workspace-repository.js";
import type { AccountDirectory, Principal } from "./accounts.js";
import type { SessionService } from "./sessions.js";

interface LiveConversation {
  readonly workspaceId: string;
  readonly securityProfile: RuntimeWorkspacePolicy["securityProfile"];
  /** Pin replaceable Pi identity when exposed by the trusted live-ownership source. */
  readonly session?: unknown;
  readonly sessionFile?: string;
}

export interface AuthorizationOptions {
  readonly accounts: AccountDirectory;
  readonly sessions: Pick<SessionService, "active">;
  readonly memberships: Pick<MembershipRepository, "has" | "list" | "replace" | "subscribe">;
  readonly workspaces: Pick<WorkspaceRepository, "list" | "get" | "requireAvailable" | "requireUsable">;
  readonly registry: { get(conversationId: string): LiveConversation | undefined };
  readonly history: Pick<SessionHistory, "resolve">;
  /** Mandatory server-owned readiness source; never infer readiness from membership. */
  readonly sandboxReady: () => boolean;
}

/** Server-only receipt, not a durable capability. Recheck before mutation/delivery. */
export interface WorkspaceAccess {
  readonly principal: Principal;
  readonly workspaceId: string;
}

export interface ConversationAccess extends WorkspaceAccess {
  readonly conversationId: string;
  /** Only persisted resolution returns a freshly admitted canonical file. */
  readonly sessionFile?: string;
}

/** A server-owned collection snapshot, including the empty set; never client scope. */
export interface WorkspaceListAccess {
  readonly principal: Principal;
  readonly workspaceIds: readonly string[];
}

interface ListAccessRecord {
  readonly sessionId: string;
  readonly generation: bigint;
  readonly fingerprint: string;
}

interface AccessRecord {
  readonly sessionId: string;
  readonly generation: bigint;
  readonly workspaceFingerprint: string;
  readonly conversation?: {
    readonly id: string;
    readonly live: LiveConversation | undefined;
    readonly session: unknown;
    readonly sessionFile: string | undefined;
  };
}

/**
 * Browser entry-point policy, deliberately separate from trusted jobs/runtime APIs.
 * Inputs are server session digest handles, never client-supplied principals.
 * No service-absent or anonymous-admin compatibility path exists.
 *
 * This service does not start/probe workers or replace runtime busy/failure checks.
 * requireRuntimeAccess performs filesystem/policy admission; the registry must
 * still construct the sandbox successfully, without unrestricted fallback.
 */
export class AuthorizationService {
  readonly #options: AuthorizationOptions;
  readonly #receipts = new WeakMap<WorkspaceAccess, AccessRecord>();
  readonly #listReceipts = new WeakMap<WorkspaceListAccess, ListAccessRecord>();
  readonly #unsubscribe: () => void;
  // A single conservative generation is bounded and detects revoke/regrant races.
  // Unrelated membership changes may require an ordinary user's request to retry.
  #generation = 0n;
  #disposed = false;

  constructor(options: AuthorizationOptions) {
    this.#options = options;
    this.#unsubscribe = options.memberships.subscribe(() => { this.#generation += 1n; });
  }

  requirePrincipal(sessionId: string): Principal {
    if (this.#disposed) throw new AppError(ERROR_CODES.AUTHENTICATION_REQUIRED);
    const session = this.#options.sessions.active(sessionId);
    const principal = session && this.#options.accounts.findById(session.principal.id);
    if (!principal) throw new AppError(ERROR_CODES.AUTHENTICATION_REQUIRED);
    return principal;
  }

  requireAdmin(sessionId: string): Principal {
    const principal = this.requirePrincipal(sessionId);
    if (principal.role !== "admin") throw new AppError(ERROR_CODES.FORBIDDEN);
    return principal;
  }

  /** Synchronous admission for reads and final sends; no host config projection. */
  requireWorkspaceAccess(sessionId: string, workspaceId: string): WorkspaceAccess {
    const principal = this.requirePrincipal(sessionId);
    const summary = this.#workspace(principal, workspaceId);
    const access = Object.freeze({ principal, workspaceId });
    this.#receipts.set(access, {
      sessionId, generation: this.#generation, workspaceFingerprint: JSON.stringify(summary),
    });
    return access;
  }

  /** Call after every relevant await and immediately before side effects/final send. */
  recheck(access: WorkspaceAccess): void {
    const record = this.#receipts.get(access);
    if (!record) throw new AppError(ERROR_CODES.FORBIDDEN);
    const principal = this.requirePrincipal(record.sessionId);
    const summary = this.#workspace(principal, access.workspaceId);
    if ((principal.role !== "admin" && record.generation !== this.#generation) ||
      JSON.stringify(summary) !== record.workspaceFingerprint) {
      throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    }
    if (record.conversation) {
      const current = this.#options.registry.get(record.conversation.id);
      // Both record replacement and same-record Pi session/file replacement need
      // new admission. Retaining a mutable record is not retaining its old identity.
      if (current !== record.conversation.live || current?.session !== record.conversation.session ||
        current?.sessionFile !== record.conversation.sessionFile) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      if (current) this.#requireLivePolicy(principal, access.workspaceId, current);
    }
  }

  /** Capture the whole current authorized set, not a client-selected list or cached grants. */
  requireWorkspaceListAccess(sessionId: string): WorkspaceListAccess {
    const principal = this.requirePrincipal(sessionId);
    const summaries = this.#visibleWorkspaces(principal);
    const access = Object.freeze({ principal, workspaceIds: Object.freeze(summaries.map((summary) => summary.id)) });
    this.#listReceipts.set(access, { sessionId, generation: this.#generation, fingerprint: JSON.stringify(summaries) });
    return access;
  }

  /** Empty and multi-workspace responses need generation checks too. */
  recheckWorkspaceList(access: WorkspaceListAccess): void {
    const record = this.#listReceipts.get(access);
    if (!record) throw new AppError(ERROR_CODES.FORBIDDEN);
    const principal = this.requirePrincipal(record.sessionId);
    if ((principal.role !== "admin" && record.generation !== this.#generation) ||
      JSON.stringify(this.#visibleWorkspaces(principal)) !== record.fingerprint) {
      throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    }
  }

  /** Fresh runtime admission with session, membership and policy rechecks after IO. */
  async requireRuntimeAccess(sessionId: string, workspaceId: string): Promise<{
    readonly access: WorkspaceAccess;
    readonly policy: RuntimeWorkspacePolicy;
  }> {
    const access = this.requireWorkspaceAccess(sessionId, workspaceId);
    let policy: RuntimeWorkspacePolicy;
    try {
      policy = await this.#options.workspaces.requireUsable(workspaceId, { recheck: () => this.recheck(access) });
    } catch (error) {
      this.recheck(access);
      throw error;
    }
    this.recheck(access);
    if (policy.workspaceId !== workspaceId ||
      (access.principal.role !== "admin" && policy.securityProfile !== "workspace-sandboxed")) {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }
    return Object.freeze({ access, policy });
  }

  /**
   * Live ownership comes only from the registry. Persisted ownership requires an
   * explicit workspace and a fresh scoped history resolution; never search global
   * history or use a cached history snapshot as an ownership grant.
   */
  async requireConversationAccess(
    sessionId: string,
    conversationId: string,
    workspaceId?: string,
  ): Promise<ConversationAccess> {
    const principal = this.requirePrincipal(sessionId);
    const live = this.#options.registry.get(conversationId);
    const ownerId = live?.workspaceId ?? workspaceId;
    if (ownerId === undefined || (workspaceId !== undefined && workspaceId !== ownerId)) {
      throw new AppError(ERROR_CODES.CONVERSATION_NOT_FOUND);
    }
    let access: WorkspaceAccess;
    try {
      access = this.requireWorkspaceAccess(sessionId, ownerId);
    } catch (error) {
      if (error instanceof AppError && error.code === ERROR_CODES.WORKSPACE_NOT_FOUND) {
        throw new AppError(ERROR_CODES.CONVERSATION_NOT_FOUND);
      }
      throw error;
    }
    let sessionFile: string | undefined;
    if (live) {
      this.#requireLivePolicy(principal, ownerId, live);
    } else {
      const workspace: SessionHistoryWorkspace = this.#options.workspaces.requireAvailable(ownerId);
      let listed;
      try {
        listed = await this.#options.history.resolve(workspace, conversationId, {
          recheck: () => this.recheck(access),
        });
      } catch (error) {
        // Recheck even on failure: logout/revocation must supersede old IO results.
        this.recheck(access);
        if (error instanceof AppError && error.code === ERROR_CODES.SESSION_NOT_LISTED) {
          throw new AppError(ERROR_CODES.CONVERSATION_NOT_FOUND);
        }
        throw error;
      }
      this.recheck(access);
      if (listed.summary.id !== conversationId || listed.summary.workspaceId !== ownerId) {
        throw new AppError(ERROR_CODES.CONVERSATION_NOT_FOUND);
      }
      if (this.#options.registry.get(conversationId) !== undefined) {
        throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      }
      sessionFile = listed.summary.sessionFile;
    }
    const result: ConversationAccess = Object.freeze({
      ...access, conversationId, ...(sessionFile === undefined ? {} : { sessionFile }),
    });
    this.#receipts.set(result, {
      ...this.#receipts.get(access)!, conversation: {
        id: conversationId, live, session: live?.session, sessionFile: live?.sessionFile,
      },
    });
    return result;
  }

  /** Admin-only membership snapshot. Even empty sets keep original generation checks. */
  listMembers(sessionId: string, workspaceId: string): {
    readonly userIds: readonly string[];
    readonly recheck: () => void;
  } {
    this.requireAdmin(sessionId);
    const access = this.requireWorkspaceAccess(sessionId, workspaceId);
    const generation = this.#generation;
    const recheck = () => {
      this.requireAdmin(sessionId);
      this.recheck(access);
      // Unlike general admin access, a membership view is stale after ANY change.
      // Revoke/regrant must not revive a buffered membership editor snapshot.
      if (generation !== this.#generation) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    };
    let userIds: readonly string[];
    try {
      userIds = Object.freeze([...this.#options.memberships.list(workspaceId)]);
    } catch (error) {
      recheck();
      throw error;
    }
    recheck();
    return Object.freeze({ userIds, recheck });
  }

  /** Admin-only atomic replacement with effective-policy admission, not just a row check. */
  async replaceMembers(sessionId: string, workspaceId: string, userIds: readonly string[]): Promise<readonly string[]> {
    this.requireAdmin(sessionId);
    // Clearing access must work during sandbox outages or after disabling sandboxing.
    // The repository remains the strict input validator and transaction owner.
    if (Array.isArray(userIds) && userIds.length === 0) {
      return this.#options.memberships.replace(workspaceId, userIds);
    }
    const summary = this.#options.workspaces.get(workspaceId);
    this.#requireAssignable(summary);
    const { access, policy } = await this.requireRuntimeAccess(sessionId, workspaceId);
    this.requireAdmin(sessionId);
    this.recheck(access);
    this.#requireAssignable(this.#options.workspaces.get(workspaceId));
    if (policy.securityProfile !== "workspace-sandboxed") {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }
    // No await between final policy check and the repository's write transaction.
    return this.#options.memberships.replace(workspaceId, userIds);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe();
  }

  #workspace(principal: Principal, workspaceId: string): WorkspaceSummary {
    if (principal.role !== "admin" && !this.#options.memberships.has(workspaceId, principal.id)) {
      throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
    }
    const summary = this.#options.workspaces.get(workspaceId);
    if (principal.role !== "admin" &&
      (summary.effectiveSecurityProfile !== "workspace-sandboxed" || !summary.usable || !this.#options.sandboxReady())) {
      throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
    }
    return summary;
  }

  #visibleWorkspaces(principal: Principal): WorkspaceSummary[] {
    return this.#options.workspaces.list().filter((summary) => principal.role === "admin" ||
      (this.#options.memberships.has(summary.id, principal.id) &&
        summary.effectiveSecurityProfile === "workspace-sandboxed" && summary.usable && this.#options.sandboxReady()))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }

  #requireAssignable(summary: WorkspaceSummary): void {
    if (summary.securityProfile !== "workspace-sandboxed" ||
      summary.effectiveSecurityProfile !== "workspace-sandboxed" || !summary.usable || !this.#options.sandboxReady()) {
      throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
    }
  }

  #requireLivePolicy(principal: Principal, workspaceId: string, live: LiveConversation): void {
    if (live.workspaceId !== workspaceId ||
      (principal.role !== "admin" && live.securityProfile !== "workspace-sandboxed")) {
      throw new AppError(ERROR_CODES.CONVERSATION_NOT_FOUND);
    }
  }
}
