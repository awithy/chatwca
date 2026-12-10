import { Value } from "@sinclair/typebox/value";

import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { ClientCommandSchema, type ClientCommand } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { RuntimeWorkspacePolicy } from "../workspace-repository.js";
import type { Principal } from "./accounts.js";
import type { AuthorizationService } from "./authorization.js";

/** Parent-only admission receipt. It is neither a wire response nor a durable grant. */
export interface CommandAdmission {
  /** Detached, recursively frozen command; execute this snapshot, not the input. */
  readonly command: ClientCommand;
  readonly principal: Principal;
  readonly workspaceId?: string;
}

export interface CommandAuthorizationOptions {
  readonly authorization: AuthorizationService;
  /** The same trusted registry used by AuthorizationService and command execution. */
  readonly registry: Pick<ConversationRegistry, "getActiveOwner">;
}

interface AdmissionRecord {
  readonly sessionId: string;
  readonly recheck: () => void;
  readonly policy?: RuntimeWorkspacePolicy;
  readonly sessionFile?: string;
  readonly closeWorkspaceRecheck?: () => void;
  readonly openWorkspaceRecheck?: () => void;
  readonly rewindWorkspaceRecheck?: () => void;
  /** history.recent only: the complete accessible set captured at admission. */
  readonly recentWorkspaceIds?: readonly string[];
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

function snapshot(value: unknown): ClientCommand {
  try {
    const copy: unknown = structuredClone(value);
    if (Value.Check(ClientCommandSchema, copy)) {
      freeze(copy);
      return copy;
    }
  } catch { /* Unsupported objects and invalid commands have the same safe error. */ }
  throw new AppError(ERROR_CODES.INVALID_COMMAND);
}

/**
 * Deny-by-default command admission, deliberately not mounted by WebSocketProtocol
 * yet. Requires a server session handle from AuthTransport on EVERY command. No
 * anonymous/admin fallback, client principal, or cached list of grants exists.
 *
 * This is an admission layer, NOT a wrapper that makes the legacy dispatcher safe.
 * Future execution must use admission.command, recheck before each protected action
 * and after relevant waits, and preserve original receipts through final delivery.
 * Runtime construction, busy/fork reservations and attribution remain caller duties.
 * Intentional registry transitions (open/close/rewind) invalidate conversation
 * receipts too; callers must explicitly handle those transitions, never reacquire a
 * fresh grant after IO as a substitute for the original generation check.
 */
export class CommandAuthorization {
  readonly #authorization: AuthorizationService;
  readonly #registry: CommandAuthorizationOptions["registry"];
  readonly #receipts = new WeakMap<CommandAdmission, AdmissionRecord>();

  constructor(options: CommandAuthorizationOptions) {
    this.#authorization = options.authorization;
    this.#registry = options.registry;
  }

  async admit(sessionId: string, input: unknown): Promise<CommandAdmission> {
    const principal = this.#authorization.requirePrincipal(sessionId);
    const command = snapshot(input);
    const checks: (() => void)[] = [() => { this.#authorization.requirePrincipal(sessionId); }];
    const recheck = () => { for (const check of checks) check(); };
    let workspaceId: string | undefined;
    let policy: RuntimeWorkspacePolicy | undefined;
    let sessionFile: string | undefined;
    let closeWorkspaceRecheck: (() => void) | undefined;
    let recentWorkspaceIds: readonly string[] | undefined;
    let conversationCheck: (() => void) | undefined;

    const workspace = (id: string): void => {
      const access = this.#authorization.requireWorkspaceAccess(sessionId, id);
      workspaceId = access.workspaceId;
      checks.push(() => this.#authorization.recheck(access));
    };
    const runtime = async (id: string): Promise<void> => {
      // Capture the ORIGINAL generation before awaiting filesystem admission,
      // including its failure path. Reacquiring access after IO is not sufficient.
      recheck();
      workspace(id);
      try {
        const result = await this.#authorization.requireRuntimeAccess(sessionId, id);
        checks.push(() => this.#authorization.recheck(result.access));
        policy = result.policy;
      } catch (error) {
        recheck();
        throw error;
      }
      recheck();
    };
    const conversation = async (id: string, suppliedWorkspaceId?: string): Promise<string> => {
      const access = await this.#authorization.requireConversationAccess(sessionId, id, suppliedWorkspaceId);
      conversationCheck = () => this.#authorization.recheck(access);
      checks.push(conversationCheck);
      workspaceId = access.workspaceId;
      sessionFile = access.sessionFile;
      recheck();
      if (command.type === "conversation.close") {
        // Capture before execution, in the SAME synchronous turn as the original
        // conversation recheck. An intentional removal may retire live identity,
        // never the original workspace/session/membership-generation checks.
        const originalWorkspace = this.#authorization.requireWorkspaceAccess(sessionId, access.workspaceId);
        closeWorkspaceRecheck = () => this.#authorization.recheck(originalWorkspace);
      }
      return access.workspaceId;
    };
    const interactive = (id: string): void => {
      const check = () => {
        if (this.#registry.getActiveOwner(id) !== undefined) throw new AppError(ERROR_CODES.CONVERSATION_BUSY);
      };
      checks.push(check);
      recheck();
    };

    switch (command.type) {
      case "workspace.create":
      case "workspace.update":
      case "workspace.delete":
      case "job.list":
      case "job.create":
      case "job.update":
      case "job.delete":
      case "job.run":
      case "job.abort":
      case "job.runs":
      case "job.run.state":
        this.#authorization.requireAdmin(sessionId);
        checks.push(() => { this.#authorization.requireAdmin(sessionId); });
        break;
      case "workspace.members.list":
      case "workspace.members.replace":
        this.#authorization.requireAdmin(sessionId);
        checks.push(() => { this.#authorization.requireAdmin(sessionId); });
        // Pin original workspace settings without requiring a usable sandbox:
        // reading/clearing assignments must remain possible during outages.
        workspace(command.workspaceId);
        break;
      case "workspace.list": {
        const access = this.#authorization.requireWorkspaceListAccess(sessionId);
        checks.push(() => this.#authorization.recheckWorkspaceList(access));
        break;
      }
      case "history.list":
        workspace(command.workspaceId);
        break;
      case "history.recent": {
        // A server-owned complete set, never client-selected workspaces. Any
        // membership/workspace change before delivery invalidates the listing;
        // the executor restricts the index query to available workspace IDs.
        const access = this.#authorization.requireWorkspaceListAccess(sessionId);
        checks.push(() => this.#authorization.recheckWorkspaceList(access));
        recentWorkspaceIds = access.workspaceIds;
        break;
      }
      case "conversation.create":
        await runtime(command.workspaceId);
        break;
      case "conversation.open":
        await conversation(command.conversationId, command.workspaceId);
        await runtime(command.workspaceId);
        break;
      case "conversation.delete":
        await conversation(command.conversationId, command.workspaceId);
        interactive(command.conversationId);
        break;
      case "conversation.fork":
      case "conversation.rewind": {
        const ownerId = await conversation(command.conversationId);
        interactive(command.conversationId);
        // Ownership is trusted registry data, never a workspace chosen by a client.
        await runtime(ownerId);
        break;
      }
      case "conversation.rename":
      case "conversation.close":
      case "prompt.submit":
      case "prompt.steer":
      case "prompt.followUp":
        await conversation(command.conversationId);
        interactive(command.conversationId);
        break;
      case "conversation.state":
        await conversation(command.conversationId);
        break;
      case "conversation.abort":
        await conversation(command.conversationId);
        // A member may read job output, but may not control the scheduler/job run
        // through the conversation endpoint. Admins retain the existing abort path.
        if (principal.role !== "admin") interactive(command.conversationId);
        break;
      default: {
        // New wire commands require an explicit policy here at compile time, and
        // unsupported runtime values fail closed even if type validation changes.
        const unsupported: never = command;
        void unsupported;
        throw new AppError(ERROR_CODES.INVALID_COMMAND);
      }
    }

    recheck();
    const admission: CommandAdmission = Object.freeze({
      command, principal, ...(workspaceId === undefined ? {} : { workspaceId }),
    });
    this.#receipts.set(admission, {
      sessionId, recheck,
      ...(policy === undefined ? {} : { policy }),
      ...(sessionFile === undefined ? {} : { sessionFile }),
      ...(closeWorkspaceRecheck === undefined ? {} : { closeWorkspaceRecheck }),
      ...(recentWorkspaceIds === undefined ? {} : { recentWorkspaceIds }),
      ...(command.type !== "conversation.rewind" ? {} : {
        // Rewind retires source identity ONLY after exact registry removal. Keep
        // all original runtime/workspace/generation and interactive checks.
        rewindWorkspaceRecheck: (() => {
          const retained = checks.filter((check) => check !== conversationCheck);
          return () => { for (const check of retained) check(); };
        })(),
      }),
      ...(command.type !== "conversation.open" || sessionFile === undefined ? {} : {
        // Retire ONLY the original absent-conversation check at registration.
        // Original principal/workspace/runtime generations remain unchanged.
        openWorkspaceRecheck: (() => {
          const retained = checks.filter((check) => check !== conversationCheck);
          return () => { for (const check of retained) check(); };
        })(),
      }),
    });
    return admission;
  }

  /** Recheck at execution, after waits and before delivery; copied receipts fail. */
  recheck(admission: CommandAdmission): void { this.#record(admission).recheck(); }

  /**
   * Original workspace receipt for the close executor's post-removal phase ONLY.
   * This does not authorize a transition: the executor must pin the live identity,
   * use recheck(admission) until registry removal commits, then verify absence.
   * No fresh post-IO grant is acquired. Other command types cannot use this seam.
   */
  closeWorkspaceRecheck(admission: CommandAdmission): () => void {
    const record = this.#record(admission);
    record.recheck();
    if (admission.command.type !== "conversation.close" || !record.closeWorkspaceRecheck) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return record.closeWorkspaceRecheck;
  }

  /**
   * Original workspace/runtime checks for persisted open's post-registration phase
   * ONLY. Executor must retain the full admission until the exact expected runtime
   * commits, then pin that live identity. This is not a fresh authorization grant.
   */
  openWorkspaceRecheck(admission: CommandAdmission): () => void {
    const record = this.#record(admission);
    record.recheck();
    if (admission.command.type !== "conversation.open" || !record.openWorkspaceRecheck) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return record.openWorkspaceRecheck;
  }

  /**
   * Original runtime/workspace checks for rewind's post-source-removal phase ONLY.
   * Executor must retain full admission until close commits, then pin source
   * absence AND the exact committed fork. This is not a new authorization grant.
   */
  rewindWorkspaceRecheck(admission: CommandAdmission): () => void {
    const record = this.#record(admission);
    record.recheck();
    if (admission.command.type !== "conversation.rewind" || !record.rewindWorkspaceRecheck) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return record.rewindWorkspaceRecheck;
  }

  /**
   * history.recent ONLY: the frozen accessible workspace set captured at admission.
   * Executors must still admit and recheck each workspace before reading it.
   */
  recentWorkspaceIds(admission: CommandAdmission): readonly string[] {
    const record = this.#record(admission);
    record.recheck();
    if (admission.command.type !== "history.recent" || !record.recentWorkspaceIds) {
      throw new AppError(ERROR_CODES.INVALID_COMMAND);
    }
    return record.recentWorkspaceIds;
  }

  /** Parent-only session digest handle for guarded executors. NEVER serialize. */
  sessionHandle(admission: CommandAdmission): string {
    const record = this.#record(admission);
    record.recheck();
    return record.sessionId;
  }

  /** Server-only admitted policy, never a browser/model projection. */
  runtimePolicy(admission: CommandAdmission): RuntimeWorkspacePolicy {
    const record = this.#record(admission);
    record.recheck();
    if (!record.policy) throw new AppError(ERROR_CODES.INVALID_COMMAND);
    return record.policy;
  }

  /** Fresh trusted-history canonical file only; live identities need no history IO. */
  persistedSessionFile(admission: CommandAdmission): string | undefined {
    const record = this.#record(admission);
    record.recheck();
    return record.sessionFile;
  }

  #record(admission: CommandAdmission): AdmissionRecord {
    const record = this.#receipts.get(admission);
    if (!record) throw new AppError(ERROR_CODES.FORBIDDEN);
    return record;
  }
}
