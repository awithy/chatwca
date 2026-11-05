import type Database from "better-sqlite3";

import { AppError, ERROR_CODES, toAppError } from "../shared/errors.js";
import { AccountDirectory, MAX_ACCOUNTS } from "./auth/accounts.js";

import {
  notifyMembershipChange,
  requireMembershipCommitBoundary,
  subscribeMembershipChanges,
  type MembershipListener,
} from "./membership-events.js";

/**
 * Server-only persistence; not a transport authorization boundary. Callers must
 * require admin authority before mutation. Every access check still needs the
 * current account, effective policy, and runtime admission (not just a row).
 *
 * All writes are synchronous transactions without asynchronous gaps. SQLite
 * triggers additionally prevent membership/profile conflicts across connections.
 */
export class MembershipRepository {
  readonly #connection: Database.Database;
  readonly #accounts: AccountDirectory;

  constructor(connection: Database.Database, accounts: AccountDirectory) {
    this.#connection = connection;
    this.#accounts = accounts;
  }

  /** Invalidation only: subscribers must re-read current policy before delivery. */
  subscribe(listener: MembershipListener): () => void {
    return subscribeMembershipChanges(this.#connection, listener);
  }

  list(workspaceId: string): readonly string[] {
    return this.#database(() => {
      this.#requireWorkspace(workspaceId);
      return Object.freeze(this.#storedMembers(workspaceId)
        .filter((id) => this.#accounts.findById(id)?.role === "user"));
    });
  }

  has(workspaceId: string, userId: string): boolean {
    if (this.#accounts.findById(userId)?.role !== "user") return false;
    return this.#database(() => this.#connection.prepare(
      "SELECT 1 FROM workspace_memberships WHERE workspace_id = ? AND user_id = ?",
    ).get(workspaceId, userId) !== undefined);
  }

  /** Explicit assignments only, not an admin's global-access projection. */
  workspaceIdsForUser(userId: string): readonly string[] {
    if (this.#accounts.findById(userId)?.role !== "user") return Object.freeze([]);
    return this.#database(() => Object.freeze(this.#connection.prepare<[string], { workspace_id: string }>(
      "SELECT workspace_id FROM workspace_memberships WHERE user_id = ? ORDER BY workspace_id",
    ).all(userId).map((row) => row.workspace_id)));
  }

  replace(workspaceId: string, userIds: readonly string[]): readonly string[] {
    requireMembershipCommitBoundary(this.#connection);
    const result = this.#database(() => this.#connection.transaction(() => {
      const workspace = this.#requireWorkspace(workspaceId);
      if (!Array.isArray(userIds) || userIds.length > MAX_ACCOUNTS) {
        throw new AppError(ERROR_CODES.INVALID_COMMAND);
      }
      const unique = new Set<string>();
      for (const id of userIds) {
        if (typeof id !== "string" || unique.has(id) || this.#accounts.findById(id)?.role !== "user") {
          throw new AppError(ERROR_CODES.INVALID_COMMAND);
        }
        unique.add(id);
      }
      // Clearing must remain possible even when sandboxing is no longer usable.
      if (unique.size > 0 && workspace.security_profile !== "workspace-sandboxed") {
        throw new AppError(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED);
      }
      const next = [...unique].sort();
      const previous = this.#storedMembers(workspaceId);
      if (next.length === previous.length && next.every((id, i) => id === previous[i])) {
        return { changed: false, members: Object.freeze(next) };
      }
      this.#connection.prepare("DELETE FROM workspace_memberships WHERE workspace_id = ?").run(workspaceId);
      const insert = this.#connection.prepare("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES (?, ?)");
      for (const id of next) insert.run(workspaceId, id);
      return { changed: true, members: Object.freeze(next) };
    }).immediate());
    if (result.changed) notifyMembershipChange(this.#connection, workspaceId);
    return result.members;
  }

  /** Required at startup, before traffic: removed/promoted accounts lose stale grants. */
  reconcileAccounts(): number {
    requireMembershipCommitBoundary(this.#connection);
    const result = this.#database(() => this.#connection.transaction(() => {
      const rows = this.#connection.prepare<[], { workspace_id: string; user_id: string }>(
        "SELECT workspace_id, user_id FROM workspace_memberships ORDER BY workspace_id, user_id",
      ).all();
      const changed = new Set<string>();
      const remove = this.#connection.prepare("DELETE FROM workspace_memberships WHERE workspace_id = ? AND user_id = ?");
      let removed = 0;
      for (const row of rows) {
        if (this.#accounts.findById(row.user_id)?.role === "user") continue;
        remove.run(row.workspace_id, row.user_id);
        changed.add(row.workspace_id);
        removed += 1;
      }
      return { removed, changed };
    }).immediate());
    for (const workspaceId of result.changed) notifyMembershipChange(this.#connection, workspaceId);
    return result.removed;
  }

  #requireWorkspace(workspaceId: string): { security_profile: string } {
    const row = this.#connection.prepare<[string], { security_profile: string }>(
      "SELECT security_profile FROM workspaces WHERE id = ?",
    ).get(workspaceId);
    if (row === undefined) throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
    return row;
  }

  #storedMembers(workspaceId: string): string[] {
    return this.#connection.prepare<[string], { user_id: string }>(
      "SELECT user_id FROM workspace_memberships WHERE workspace_id = ? ORDER BY user_id",
    ).all(workspaceId).map((row) => row.user_id);
  }

  #database<T>(operation: () => T): T {
    try { return operation(); } catch (error) {
      if (error instanceof AppError) throw error;
      throw toAppError(error, { source: "database" });
    }
  }
}
