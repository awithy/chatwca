import WebSocket, { type RawData, type WebSocketServer } from "ws";
import { AppError, ERROR_CODES, toErrorResponse } from "../../shared/errors.js";
import type { ClientCommand, ConversationEvent, ServerMessage } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { JobService } from "../job-service.js";
import type { MembershipRepository } from "../membership-repository.js";
import type { OutboundFlowOptions } from "../outbound-flow.js";
import type { RecentConversationIndex } from "../recent-index.js";
import { CommandDecodeError, decodeClientCommand, DEFAULT_MAX_INBOUND_MESSAGE_BYTES } from "../protocol.js";
import { WEBSOCKET_RESTART_CLOSE_CODE, WEBSOCKET_RESTART_CLOSE_REASON } from "../shutdown.js";
import type { AuthorizationService } from "./authorization.js";
import type { CommandAdmission, CommandAuthorization } from "./commands.js";
import type { GuardedDispatcher, GuardedResult } from "./dispatcher.js";
import { AuthorizedOutbound } from "./outbound.js";
import type { RoleProjections } from "./projections.js";
import type { SessionService } from "./sessions.js";
import type { AuthTransport } from "./transport.js";

export interface AuthenticatedProtocolOptions {
  readonly webSocketServer: WebSocketServer;
  readonly serverVersion: string;
  readonly registry: Pick<ConversationRegistry, "subscribe">;
  readonly recent?: Pick<RecentConversationIndex, "subscribe">;
  readonly jobs?: Pick<JobService, "subscribe">;
  readonly transport: AuthTransport;
  readonly authorization: AuthorizationService;
  readonly commands: CommandAuthorization;
  readonly dispatcher: GuardedDispatcher;
  readonly projections: RoleProjections;
  readonly sessions: SessionService;
  readonly memberships: MembershipRepository;
  readonly maxInboundMessageBytes?: number;
  readonly outboundFlow?: OutboundFlowOptions;
  readonly onSearchRefresh?: (request: { readonly workspaceId?: string }) => void;
  readonly onInternalError?: (error: unknown) => void;
  /** Debounce for pushed history.recent refreshes. Defaults to 500ms. */
  readonly recentRefreshDelayMs?: number;
}
export const DEFAULT_RECENT_REFRESH_DELAY_MS = 500;
interface Client {
  readonly socket: WebSocket;
  readonly sessionId: string;
  readonly outbound: AuthorizedOutbound;
  historyWorkspace?: string;
  refreshing: boolean;
  refreshRequested: boolean;
  /** Set by a delivered history.recent response; the limit used for pushed refreshes. */
  recentLimit?: number;
  recentTimer?: ReturnType<typeof setTimeout>;
  recentRefreshing: boolean;
  recentRequested: boolean;
}

/** Only mounted dispatcher. Every application byte passes AuthorizedOutbound. */
export class AuthenticatedWebSocketProtocol {
  readonly #options: AuthenticatedProtocolOptions;
  readonly #clients = new Map<WebSocket, Client>();
  readonly #unsubscribers: Array<() => void> = [];
  readonly #connection: (socket: WebSocket) => void;
  readonly #recentDelayMs: number;
  #disposed = false;
  #shuttingDown = false;

  constructor(options: AuthenticatedProtocolOptions) {
    if (!options.transport || !options.authorization || !options.commands || !options.dispatcher || !options.projections || !options.sessions || !options.memberships) {
      throw new Error("Authenticated protocol dependencies required");
    }
    this.#options = options;
    const max = options.maxInboundMessageBytes ?? DEFAULT_MAX_INBOUND_MESSAGE_BYTES;
    if (!Number.isSafeInteger(max) || max <= 0) throw new RangeError("Invalid inbound byte bound");
    this.#recentDelayMs = options.recentRefreshDelayMs ?? DEFAULT_RECENT_REFRESH_DELAY_MS;
    if (!Number.isSafeInteger(this.#recentDelayMs) || this.#recentDelayMs < 0) throw new RangeError("Invalid recent refresh delay");
    this.#connection = (socket) => this.#connect(socket);
    options.webSocketServer.on("connection", this.#connection);
    this.#unsubscribers.push(options.registry.subscribe((event) => {
      if (event.type === "conversation.event") this.#event(event.event);
      else if (event.type === "conversation.state-changed") this.#event({
        type: "conversation.metadata", workspaceId: event.record.workspaceId,
        conversationId: event.record.id, revision: event.record.revision,
        payload: { title: event.record.title, durable: event.record.durable, status: event.record.status },
      });
      if (event.type !== "conversation.modified" &&
          (event.type !== "conversation.event" || event.event.type === "conversation.status")) {
        for (const client of this.#clients.values()) if (client.historyWorkspace === event.record.workspaceId) this.#refreshHistory(client);
      }
      // Status can change without changing Recent rank. Refresh the live overlay only;
      // the persistence-based timestamp is maintained by the index itself.
      if (options.recent && ((event.type === "conversation.event" && event.event.type === "conversation.status") ||
          event.type === "conversation.closed" || event.type === "conversation.replaced" ||
          (event.type === "conversation.registered" && event.source === "open"))) {
        this.#recentAffected(event.record.workspaceId);
      }
    }));
    if (options.recent) this.#unsubscribers.push(options.recent.subscribe((id) => this.#recentAffected(id)));
    this.#unsubscribers.push(options.memberships.subscribe(() => this.resync()));
    if (options.jobs) this.#unsubscribers.push(options.jobs.subscribe((event) => {
      const message: ServerMessage = event.type === "jobs" ? { type: "jobs", jobs: [...event.jobs] } : {
        type: "job.run.updated", jobId: event.run.jobId, runId: event.run.id, revision: event.run.revision, run: event.run,
      };
      for (const client of this.#clients.values()) client.outbound.send(message, { kind: "admins" });
    }));
  }

  /** Post-commit current views, never a grant or retry of a destructive command. */
  resync(): void {
    for (const client of this.#clients.values()) {
      let role;
      try { role = this.#options.authorization.requirePrincipal(client.sessionId).role; }
      catch { continue; }
      if (client.historyWorkspace) {
        try { this.#options.authorization.requireWorkspaceAccess(client.sessionId, client.historyWorkspace); }
        catch { delete client.historyWorkspace; }
      }
      // Membership/config changes conservatively invalidate ordinary-user work.
      // Admin authority does not depend on memberships or workspace configuration:
      // an access.changed here would cancel even the original CRUD completion
      // whose commit triggered this synchronous callback. Admins instead receive a
      // separately generated current list (including removals). Existing request,
      // collection and object receipts STILL gate every queued/result byte; do not
      // refresh those old receipts or suppress their bounded 4409 settlement.
      if (role === "user") client.outbound.send({ type: "access.changed" }, { kind: "authenticated" });
      this.#workspaceList(client);
      // The accessible set (and so counts) may have changed; re-list under fresh admission.
      if (client.recentLimit !== undefined) this.#scheduleRecent(client);
    }
  }

  #workspaceList(client: Client): void {
    try { this.#deliver(client, this.#options.projections.workspaces(client.sessionId)); } catch { /* Session may have ended. */ }
  }

  #connect(socket: WebSocket): void {
    let sessionId: string;
    try { sessionId = this.#options.transport.requireSocketSession(socket).id; }
    catch { socket.terminate(); return; }
    let outbound: AuthorizedOutbound;
    try {
      outbound = new AuthorizedOutbound({ socket, sessionId, authorization: this.#options.authorization,
        sessions: this.#options.sessions, memberships: this.#options.memberships,
        onSuppressedResponse: () => {
          const current = this.#clients.get(socket);
          if (current) this.#close(current, 4409, "Resync required");
        },
        ...(this.#options.outboundFlow === undefined ? {} : { flow: this.#options.outboundFlow }) });
    } catch { socket.terminate(); return; }
    const client: Client = { socket, sessionId, outbound, refreshing: false, refreshRequested: false,
      recentRefreshing: false, recentRequested: false };
    this.#clients.set(socket, client);
    socket.once("close", () => { outbound.dispose(); this.#clearRecent(client); this.#clients.delete(socket); });
    socket.on("error", () => { /* ws diagnostics are not public and may contain payloads. */ });
    if (this.#disposed || this.#shuttingDown) { this.#close(client, 1012, "Server restarting"); return; }
    outbound.send({ type: "ready", serverVersion: this.#options.serverVersion }, { kind: "authenticated" });
    this.#workspaceList(client);
    let tail = Promise.resolve();
    let recentTail = Promise.resolve();
    socket.on("message", (data: RawData, isBinary: boolean) => {
      // Capture original authority NOW, before waiting behind another socket action.
      let input: ClientCommand | undefined;
      const admission = (async () => {
        if (this.#disposed || this.#shuttingDown) throw new AppError(ERROR_CODES.SHUTTING_DOWN);
        this.#options.transport.requireSocketSession(client.socket);
        input = decodeClientCommand(data, isBinary, this.#options.maxInboundMessageBytes);
        return this.#options.commands.admit(client.sessionId, input);
      })();
      void admission.catch(() => undefined);
      const execute = async () => {
        if (this.#disposed || this.#shuttingDown || socket.readyState !== WebSocket.OPEN) return;
        let receipt: CommandAdmission | undefined;
        try {
          receipt = await admission;
          const result = await this.#options.dispatcher.execute(receipt);
          const sent = this.#deliver(client, result);
          if (!sent) { this.#close(client, 4409, "Resync required"); return; }
          if (receipt.command.type === "history.list") client.historyWorkspace = receipt.command.workspaceId;
          if (receipt.command.type === "history.recent") client.recentLimit = receipt.command.limit;
          if (result.affectedWorkspaceId) {
            try { this.#options.onSearchRefresh?.({ workspaceId: result.affectedWorkspaceId }); } catch { /* Optional index invalidation. */ }
            for (const peer of this.#clients.values()) if (peer.historyWorkspace === result.affectedWorkspaceId) this.#refreshHistory(peer);
          }
        } catch (error) {
          const requestId = receipt?.command.requestId ?? (error instanceof CommandDecodeError ? error.requestId : requestIdFrom(data, isBinary, this.#options.maxInboundMessageBytes));
          const original = receipt;
          const recheck = original ? () => this.#options.commands.recheck(original) : () => { this.#options.authorization.requirePrincipal(client.sessionId); };
          try { recheck(); } catch { this.#close(client, 4409, "Resync required"); return; }
          const sent = outbound.send(toErrorResponse(error, undefined, requestId), { kind: "recipient", ...(requestId === undefined ? {} : { requestId }), recheck });
          if (!sent) this.#close(client, 4409, "Resync required");
        }
      };
      const failed = () => this.#close(client, 4409, "Resync required");
      // Recent is a read model, independent of runtime mutations. Keep ordering
      // within each lane without putting either lane behind the other.
      if (input?.type === "history.recent") recentTail = recentTail.then(execute).catch(failed);
      else tail = tail.then(execute).catch(failed);
    });
  }

  #deliver(client: Client, result: GuardedResult): boolean {
    const { response, recheck } = result;
    switch (response.type) {
      case "workspaces": case "workspace.members": case "jobs": case "job.runs": case "job.run.state": case "job.run.updated":
        return client.outbound.send(response, { kind: "admins", recheck });
      case "user.workspaces": return client.outbound.send(response, { kind: "workspace-list", recheck });
      case "history": case "user.history": return client.outbound.send(response, { kind: "workspace", workspaceId: response.workspaceId, recheck });
      case "history.recent": case "user.history.recent": return client.outbound.send(response, { kind: "recent", recheck });
      case "state": case "user.state": return client.outbound.send(response, { kind: "workspace", workspaceId: response.conversation.workspaceId, recheck });
      case "ack": case "error": return client.outbound.send(response, { kind: "recipient", ...(response.requestId === undefined ? {} : { requestId: response.requestId }), recheck });
      default: return false;
    }
  }

  #event(event: ConversationEvent): void {
    for (const client of this.#clients.values()) {
      try {
        const projection = this.#options.projections.event(client.sessionId, event);
        client.outbound.send(projection.response, { kind: "workspace", workspaceId: event.workspaceId, recheck: projection.recheck });
      } catch { /* Foreign workspaces and policy outages are silent. */ }
    }
  }

  #refreshHistory(client: Client): void {
    client.refreshRequested = true;
    if (client.refreshing) return;
    client.refreshing = true;
    void (async () => {
      try {
        while (client.refreshRequested && !this.#disposed && this.#clients.has(client.socket)) {
          client.refreshRequested = false;
          const workspaceId = client.historyWorkspace;
          if (!workspaceId) break;
          const receipt = await this.#options.commands.admit(client.sessionId, { type: "history.list", workspaceId, requestId: "resync-history" });
          const result = await this.#options.dispatcher.execute(receipt);
          if (client.historyWorkspace !== workspaceId) continue;
          if (result.response.type !== "history" && result.response.type !== "user.history") continue;
          const { requestId: _requestId, ...response } = result.response;
          this.#deliver(client, { response, recheck: result.recheck });
        }
      } catch { /* Invalid subscriptions are dropped; never retry mutations. */ delete client.historyWorkspace; }
      finally { client.refreshing = false; }
    })();
  }

  /** Schedule Recent refreshes for subscribed sockets that may access this workspace. */
  #recentAffected(workspaceId: string): void {
    for (const client of this.#clients.values()) {
      if (client.recentLimit === undefined) continue;
      try { this.#options.authorization.requireWorkspaceAccess(client.sessionId, workspaceId); }
      catch { continue; }
      this.#scheduleRecent(client);
    }
  }

  /** Debounced: bursts of status/metadata changes produce one listing per socket. */
  #scheduleRecent(client: Client): void {
    if (client.recentTimer !== undefined || this.#disposed) return;
    client.recentTimer = setTimeout(() => {
      delete client.recentTimer;
      this.#refreshRecent(client);
    }, this.#recentDelayMs);
    client.recentTimer.unref?.();
  }

  #clearRecent(client: Client): void {
    if (client.recentTimer !== undefined) clearTimeout(client.recentTimer);
    delete client.recentTimer;
    delete client.recentLimit;
  }

  /** Same coalescing loop as #refreshHistory, re-admitted from scratch every pass. */
  #refreshRecent(client: Client): void {
    client.recentRequested = true;
    if (client.recentRefreshing) return;
    client.recentRefreshing = true;
    void (async () => {
      try {
        while (client.recentRequested && !this.#disposed && this.#clients.has(client.socket)) {
          client.recentRequested = false;
          const limit = client.recentLimit;
          if (limit === undefined) break;
          try {
            const receipt = await this.#options.commands.admit(client.sessionId, { type: "history.recent", limit, requestId: "resync-recent" });
            const result = await this.#options.dispatcher.execute(receipt);
            if (client.recentLimit === undefined) continue;
            if (result.response.type !== "history.recent" && result.response.type !== "user.history.recent") continue;
            const { requestId: _requestId, ...response } = result.response;
            this.#deliver(client, { response, recheck: result.recheck });
          } catch {
            // Never retry here. An ended session drops the subscription; an access
            // change mid-listing is re-listed by the resync that the change triggers.
            try { this.#options.authorization.requirePrincipal(client.sessionId); }
            catch { this.#clearRecent(client); break; }
          }
        }
      } finally { client.recentRefreshing = false; }
    })();
  }

  #close(client: Client, code: number, reason: string): void {
    client.outbound.dispose();
    try { client.socket.close(code, reason); } catch { client.socket.terminate(); }
    const timer = setTimeout(() => client.socket.terminate(), 1000); timer.unref();
    client.socket.once("close", () => clearTimeout(timer));
  }
  beginShutdown(gracePeriodMs: number): void {
    if (this.#shuttingDown) return;
    this.#shuttingDown = true;
    for (const client of this.#clients.values()) {
      client.outbound.send({ type: "server.shutdown", gracePeriodMs }, { kind: "authenticated" });
      this.#close(client, WEBSOCKET_RESTART_CLOSE_CODE, WEBSOCKET_RESTART_CLOSE_REASON);
    }
  }
  terminateClients(): void { for (const client of this.#clients.values()) client.socket.terminate(); }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#options.webSocketServer.off("connection", this.#connection);
    for (const unsubscribe of this.#unsubscribers) unsubscribe();
    for (const client of this.#clients.values()) { client.outbound.dispose(); this.#clearRecent(client); }
    this.#clients.clear();
  }
}

function requestIdFrom(data: RawData, binary: boolean, max?: number): string | undefined {
  try { return decodeClientCommand(data, binary, max).requestId; } catch { return undefined; }
}
