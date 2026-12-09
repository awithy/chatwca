import { Value } from "@sinclair/typebox/value";

import { ServerMessageSchema, UserConversationEventSchema, type ServerMessage } from "../../shared/protocol.js";
import type { MembershipRepository } from "../membership-repository.js";
import {
  OutboundFlowController,
  type OutboundDeliveryCheck,
  type OutboundFlowOptions,
  type OutboundSocket,
} from "../outbound-flow.js";
import type { AuthorizationService } from "./authorization.js";
import type { SessionService } from "./sessions.js";

/** Server-owned audience, never deserialized from a command or supplied by a model. */
export type OutboundAudience =
  | { readonly kind: "authenticated" }
  | { readonly kind: "admins"; readonly recheck?: () => void }
  /** Always preserve the original RoleProjections collection check, even for broadcasts. */
  | { readonly kind: "workspace-list"; readonly recheck: () => void }
  | { readonly kind: "workspace"; readonly workspaceId: string; readonly recheck?: () => void }
  /** Cross-workspace Recent listing; every named workspace is admitted for this socket. */
  | { readonly kind: "recent"; readonly recheck: () => void }
  | {
    readonly kind: "recipient";
    readonly requestId?: string;
    /** Original command/object receipt check, not a newly acquired grant after IO. */
    readonly recheck: () => void;
  };

export interface AuthorizedOutboundOptions {
  readonly socket: OutboundSocket;
  /** Obtain from AuthTransport's socket binding, never from client JSON. */
  readonly sessionId: string;
  readonly authorization: AuthorizationService;
  readonly sessions: Pick<SessionService, "subscribe">;
  readonly memberships: Pick<MembershipRepository, "subscribe">;
  readonly flow?: OutboundFlowOptions;
  /** Bounded settlement for a correlated frame discarded at final-byte admission. */
  readonly onSuppressedResponse?: () => void;
}

/**
 * Production per-authenticated-socket, deny-by-default delivery adapter.
 *
 * Every frame requires an explicit audience. No generic authenticated broadcast of
 * arbitrary messages exists. Full workspace/config projections remain admin-only;
 * user workspace lists use a separate closed schema and complete-set receipts.
 * Correlated payloads require the ORIGINAL request's post-IO recheck as well as
 * fresh audience admission. Ack/error recipients and all user workspace lists
 * always require their original check, including uncorrelated empty lists.
 * Producers still own trusted object resolution and safe payload/error projection;
 * this adapter is not authority to read a runtime, filesystem, or global history.
 *
 * Receipts are captured on enqueue and checked again immediately before ws.send;
 * revoke/regrant cannot revive a buffered frame. Session/membership notifications
 * eagerly discard application queues. Bytes already handed to ws/the network
 * cannot be recalled. No shared conversation work is aborted by this adapter.
 */
export class AuthorizedOutbound {
  readonly #authorization: AuthorizationService;
  readonly #sessionId: string;
  readonly #flow: OutboundFlowController;
  readonly #unsubscribeSession: () => void;
  readonly #unsubscribeMemberships: () => void;
  readonly #onSuppressedResponse: () => void;
  #disposed = false;

  constructor(options: AuthorizedOutboundOptions) {
    this.#authorization = options.authorization;
    this.#sessionId = options.sessionId;
    this.#onSuppressedResponse = options.onSuppressedResponse ?? (() => undefined);
    this.#authorization.requirePrincipal(this.#sessionId);
    this.#flow = new OutboundFlowController(options.socket, options.flow);
    // Recheck active() on every send too; notifications alone are not authority.
    this.#unsubscribeSession = options.sessions.subscribe(this.#sessionId, () => this.dispose()) ?? (() => undefined);
    this.#unsubscribeMemberships = options.memberships.subscribe(() => this.#flow.discardUnauthorized());
    try { this.#authorization.requirePrincipal(this.#sessionId); } catch (error) {
      this.dispose();
      throw error;
    }
  }

  get queuedBytes(): number { return this.#flow.queuedBytes; }
  get bufferedBytes(): number { return this.#flow.bufferedBytes; }

  /** True means admitted to flow control, not delivered (coalescing/backpressure apply). */
  send(message: ServerMessage, audience: OutboundAudience): boolean {
    if (this.#disposed) return false;
    try {
      this.#authorization.requirePrincipal(this.#sessionId);
      // Detach from mutable producers/toJSON hooks before validating identities and
      // selecting policy. Only this exact closed wire snapshot enters flow control.
      const snapshot: unknown = JSON.parse(JSON.stringify(message));
      if (!Value.Check(ServerMessageSchema, snapshot)) return false;
      const check = this.#deliveryCheck(snapshot, audience);
      if (!check || !check() || this.#disposed) return false;
      this.#flow.send(snapshot, check);
      return true;
    } catch {
      // Authorization/shape failures never serialize errors or invoke diagnostic
      // callbacks with payloads, identities, credentials, or policy details.
      return false;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#flow.dispose();
    this.#unsubscribeSession();
    this.#unsubscribeMemberships();
  }

  #deliveryCheck(message: ServerMessage, audience: OutboundAudience): OutboundDeliveryCheck | undefined {
    // Copy all policy inputs now. A caller mutating an audience later cannot
    // retarget the receipt/callback associated with already-serialized bytes.
    const kind = audience.kind;
    const recheck = "recheck" in audience ? audience.recheck : undefined;
    let checkScope: () => void;
    switch (kind) {
      case "authenticated":
        if (message.type !== "ready" && message.type !== "server.shutdown" && message.type !== "access.changed") return undefined;
        checkScope = () => { this.#authorization.requirePrincipal(this.#sessionId); };
        break;
      case "admins":
        switch (message.type) {
          case "workspaces":
            if (typeof recheck !== "function") return undefined;
            break;
          case "workspace.members":
          case "jobs":
          case "job.runs":
          case "job.run.state":
          case "job.run.updated":
            break;
          default: return undefined;
        }
        checkScope = () => { this.#authorization.requireAdmin(this.#sessionId); };
        break;
      case "workspace-list": {
        if (message.type !== "user.workspaces" || typeof recheck !== "function") return undefined;
        const access = this.#authorization.requireWorkspaceListAccess(this.#sessionId);
        if (access.principal.role !== "user") return undefined;
        // This is a complete list, not a client-selected subset. Reject duplicates,
        // foreign IDs and incomplete/stale sets, including transitions from empty.
        const ids = message.workspaces.map((workspace) => workspace.id).sort();
        if (ids.length !== access.workspaceIds.length || ids.some((id, index) => id !== access.workspaceIds[index])) {
          return undefined;
        }
        checkScope = () => this.#authorization.recheckWorkspaceList(access);
        break;
      }
      case "workspace": {
        const workspaceId = audience.workspaceId;
        switch (message.type) {
          case "history":
          case "user.history":
            if (message.workspaceId !== workspaceId ||
              message.conversations.some((conversation) => conversation.workspaceId !== workspaceId)) return undefined;
            break;
          case "state":
          case "user.state":
            if (message.conversation.workspaceId !== workspaceId) return undefined;
            break;
          case "message.started":
          case "message.delta":
          case "message.completed":
          case "tool.started":
          case "tool.updated":
          case "tool.completed":
          case "conversation.queue":
          case "conversation.status":
          case "conversation.metadata":
          case "conversation.notice":
          case "network.blocked":
            if (message.workspaceId !== workspaceId) return undefined;
            break;
          default: return undefined;
        }
        const access = this.#authorization.requireWorkspaceAccess(this.#sessionId, workspaceId);
        // Full trusted state/history contain host paths and are admin-only even
        // under a valid workspace grant. User events require explicit authors.
        if (access.principal.role !== "admin") {
          if (message.type === "state" || message.type === "history") return undefined;
          if (message.type !== "user.state" && message.type !== "user.history" &&
            !Value.Check(UserConversationEventSchema, message)) return undefined;
        }
        // Histories are collections even when empty; state is a protected read.
        // Uncorrelated refreshes must keep their producer's original check too.
        if ((message.type === "state" || message.type === "history" ||
          message.type === "user.state" || message.type === "user.history") && typeof recheck !== "function") return undefined;
        checkScope = () => this.#authorization.recheck(access);
        break;
      }
      case "recent": {
        if ((message.type !== "history.recent" && message.type !== "user.history.recent") || typeof recheck !== "function") return undefined;
        const workspaceIds = message.counts.map((count) => count.workspaceId);
        const listed = new Set(workspaceIds);
        if (listed.size !== workspaceIds.length ||
          message.conversations.some((conversation) => !listed.has(conversation.workspaceId))) return undefined;
        const principal = this.#authorization.requirePrincipal(this.#sessionId);
        // Full summaries contain host paths and job owners: admin-only, like history.
        if ((message.type === "history.recent") !== (principal.role === "admin")) return undefined;
        const accesses = workspaceIds.map((id) => this.#authorization.requireWorkspaceAccess(this.#sessionId, id));
        checkScope = () => { for (const access of accesses) this.#authorization.recheck(access); };
        break;
      }
      case "recipient":
        // A request recipient is not a general-purpose bypass for private payloads.
        if ((message.type !== "ack" && message.type !== "error") || message.requestId !== audience.requestId ||
          typeof recheck !== "function") return undefined;
        checkScope = () => { this.#authorization.requirePrincipal(this.#sessionId); };
        break;
      default: return undefined;
    }
    // Merely acquiring a new grant after an awaited read loses revoke/regrant
    // history. Require the originating request's receipt for correlated results.
    if ("requestId" in message && message.requestId !== undefined && typeof recheck !== "function") return undefined;
    let suppressed = false;
    const suppress = () => {
      if (!suppressed && "requestId" in message && message.requestId !== undefined) {
        suppressed = true;
        try { this.#onSuppressedResponse(); } catch { /* Never turn denial into delivery. */ }
      }
      return false;
    };
    return () => {
      if (this.#disposed) return false;
      try {
        checkScope();
        // Async/boolean callbacks are not synchronous authorization checks.
        const result: unknown = recheck?.();
        if (result !== undefined) {
          // Reject accidental async guards without leaving rejected native
          // promises unhandled. They never postpone or authorize this delivery.
          if (result instanceof Promise) void result.catch(() => undefined);
          return suppress();
        }
        return !this.#disposed;
      } catch { return suppress(); }
    };
  }
}
