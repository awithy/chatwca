import { setImmediate } from "node:timers/promises";

import type { ConversationSummary } from "../shared/protocol.js";
import type { ConversationRecord, ConversationRegistry } from "./conversation-registry.js";
import type { RecentConversationRepository } from "./recent-repository.js";
import { scanRecentSessions } from "./recent-session-scan.js";
import type { SessionHistory } from "./session-history.js";
import type { SessionWorkspaceScope } from "./session-scope.js";
import type { WorkspaceRepository } from "./workspace-repository.js";

const BACKFILL_BATCH_SIZE = 32;
const MAX_RECENT_TITLE_LENGTH = 4096;

export interface RecentConversationIndexOptions {
  readonly repository: Pick<RecentConversationRepository, "list" | "upsert" | "remove">;
  readonly workspaces: Pick<WorkspaceRepository, "listRegistrations" | "requireAvailable">;
  readonly registry: Pick<ConversationRegistry, "subscribe" | "getBySessionFile">;
  readonly history: Pick<SessionHistory, "subscribeDeleted">;
  readonly piAgentDirectory: string;
  readonly scan?: typeof scanRecentSessions;
  readonly onError?: (error: unknown) => void;
}

function sameScope(left: SessionWorkspaceScope, right: SessionWorkspaceScope): boolean {
  return left.id === right.id && left.path === right.path && left.sessionDirectory === right.sessionDirectory;
}

/** A rebuildable sidebar index. Reads never start discovery or authorize opening a file. */
export class RecentConversationIndex {
  readonly #options: RecentConversationIndexOptions;
  readonly #scan: typeof scanRecentSessions;
  readonly #scopes = new Map<string, SessionWorkspaceScope>();
  readonly #pending = new Map<string, SessionWorkspaceScope>();
  readonly #listeners = new Set<(workspaceId: string) => void>();
  readonly #unsubscribe: Array<() => void>;
  #active: { scope: SessionWorkspaceScope; abort: AbortController; touched: Set<string> } | undefined;
  #task: Promise<void> | undefined;
  #started = false;
  #stopped = false;
  #closed = false;

  constructor(options: RecentConversationIndexOptions) {
    this.#options = options;
    this.#scan = options.scan ?? scanRecentSessions;
    this.refreshRegistrations();
    // Subscribe before scheduler catch-up: jobs use the same persisted messages.
    this.#unsubscribe = [options.registry.subscribe((event) => {
      if (event.type === "conversation.modified") {
        this.#writeLive(event.record, event.modifiedAt, event.title);
      } else if (event.type === "conversation.registered" && event.source === "fork") {
        this.#writeLive(event.record, event.record.createdAt, event.record.title);
      }
    }), options.history.subscribeDeleted(({ workspaceId, id }) => {
      if (this.#active?.scope.id === workspaceId) this.#active.touched.add(id);
      try {
        if (options.repository.remove(workspaceId, id)) this.#changed(workspaceId);
      } catch (error) { this.#report(error); }
    })];
  }

  /** Called after the listener binds, not on WebSocket connect. */
  start(): void {
    this.#started = true;
    this.#schedule();
  }

  /** Only a new or relocated workspace needs another backfill. */
  refreshRegistrations(): void {
    if (this.#stopped) return;
    const registrations = this.#options.workspaces.listRegistrations();
    const ids = new Set(registrations.map(({ id }) => id));
    for (const [id] of this.#scopes) {
      if (ids.has(id)) continue;
      this.#scopes.delete(id);
      this.#pending.delete(id);
      if (this.#active?.scope.id === id) this.#active.abort.abort();
    }
    for (const { id, path, sessionDirectory } of registrations) {
      const scope = { id, path, sessionDirectory };
      const previous = this.#scopes.get(id);
      if (previous && sameScope(previous, scope)) continue;
      if (this.#active?.scope.id === id) this.#active.abort.abort();
      this.#scopes.set(id, scope);
      this.#pending.set(id, scope);
    }
    this.#schedule();
  }

  list(workspaceIds: readonly string[], limit: number): ReturnType<RecentConversationRepository["list"]> {
    const result = this.#options.repository.list(workspaceIds, limit);
    const conversations = result.conversations.map((row): ConversationSummary => {
      const live = this.#options.registry.getBySessionFile(row.sessionFile);
      if (!live || live.id !== row.id || live.workspaceId !== row.workspaceId) return row;
      return { ...row, status: live.status === "aborting" ? "streaming" : live.status,
        ...(live.owner === undefined ? {} : { owner: live.owner }) };
    });
    return { conversations, counts: result.counts };
  }

  subscribe(listener: (workspaceId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Cancel maintenance, but keep recording writes while runtimes settle during shutdown. */
  async stopBackfill(): Promise<void> {
    this.#stopped = true;
    this.#pending.clear();
    this.#active?.abort.abort();
    await this.#task;
  }

  async close(): Promise<void> {
    if (!this.#closed) {
      this.#closed = true;
      for (const unsubscribe of this.#unsubscribe) unsubscribe();
      this.#listeners.clear();
    }
    await this.stopBackfill();
  }

  #writeLive(record: ConversationRecord, modifiedAt: number, title: string): void {
    const scope = this.#scopes.get(record.workspaceId);
    if (!scope || scope.path !== record.workspacePath || scope.sessionDirectory !== record.sessionDirectory) return;
    try {
      let messageCount = 0;
      let hasDialogue = false;
      for (const entry of record.session.sessionManager.getEntries()) {
        if (entry.type !== "message") continue;
        messageCount++;
        hasDialogue ||= entry.message.role === "user" || entry.message.role === "assistant";
      }
      if (!hasDialogue) return;
      const boundedTitle = title.slice(0, MAX_RECENT_TITLE_LENGTH).replace(/[\ud800-\udbff]$/u, "");
      this.#options.repository.upsert({
        id: record.id, workspaceId: record.workspaceId, sessionFile: record.sessionFile,
        cwd: record.cwd, title: boundedTitle, createdAt: record.createdAt,
        modifiedAt: Math.max(modifiedAt, record.createdAt),
        messageCount, status: "closed", runnable: true,
      });
      if (this.#active?.scope === scope) this.#active.touched.add(record.id);
      this.#changed(scope.id);
    } catch (error) { this.#report(error); }
  }

  #changed(workspaceId: string): void {
    for (const listener of this.#listeners) {
      try { listener(workspaceId); } catch (error) { this.#report(error); }
    }
  }

  #report(error: unknown): void {
    try { this.#options.onError?.(error); } catch { /* Sidebar housekeeping is best-effort. */ }
  }

  #schedule(): void {
    if (!this.#started || this.#stopped || this.#task || this.#pending.size === 0) return;
    this.#task = this.#backfill().catch((error: unknown) => this.#report(error)).finally(() => {
      this.#task = undefined;
      this.#schedule();
    });
  }

  async #backfill(): Promise<void> {
    // Let listener startup, and subsequently interactive work, proceed first.
    while (!this.#stopped && this.#pending.size > 0) {
      await setImmediate();
      const scope = this.#pending.values().next().value;
      if (scope === undefined) return;
      this.#pending.delete(scope.id);
      try {
        if (!sameScope(scope, this.#options.workspaces.requireAvailable(scope.id))) continue;
      } catch { continue; }
      const active = { scope, abort: new AbortController(), touched: new Set<string>() };
      this.#active = active;
      let written = 0;
      try {
        for await (const summary of this.#scan(scope, this.#options.piAgentDirectory, active.abort.signal)) {
          if (active.abort.signal.aborted || this.#scopes.get(scope.id) !== scope) break;
          if (summary.workspaceId !== scope.id || active.touched.has(summary.id)) continue;
          // No await between the scanner's yield, the tombstone/scope checks and publication.
          this.#options.repository.upsert(summary);
          if (++written % BACKFILL_BATCH_SIZE === 0) {
            this.#changed(scope.id);
            await setImmediate();
          }
        }
      } catch (error) {
        if (!active.abort.signal.aborted) this.#report(error);
      } finally {
        this.#active = undefined;
        if (!active.abort.signal.aborted && written % BACKFILL_BATCH_SIZE !== 0) this.#changed(scope.id);
      }
    }
  }
}
