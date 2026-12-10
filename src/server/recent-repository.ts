import type Database from "better-sqlite3";

import type { ConversationSummary, WorkspaceConversationCount } from "../shared/protocol.js";

type RecentRow = Omit<ConversationSummary, "status" | "owner" | "createdAt" | "runnable"> & {
  createdAt: number | null;
  runnable: 0 | 1;
};

type RecentListing = {
  conversations: ConversationSummary[];
  counts: WorkspaceConversationCount[];
};

function compareRecent(left: RecentRow, right: RecentRow): number {
  // Match the per-workspace SQLite BINARY ordering (UTF-8 bytes, not locale).
  return right.modifiedAt - left.modifiedAt ||
    Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)) ||
    Buffer.compare(Buffer.from(left.workspaceId), Buffer.from(right.workspaceId));
}

function toSummary({ createdAt, runnable, ...row }: RecentRow): ConversationSummary {
  return {
    ...row,
    ...(createdAt === null ? {} : { createdAt }),
    runnable: runnable === 1,
    status: "closed",
  };
}

/** Server-owned cache of session-file summaries, not a source of authorization. */
export class RecentConversationRepository {
  readonly #upsert;
  readonly #remove;
  readonly #listScoped;

  constructor(connection: Database.Database) {
    this.#upsert = connection.prepare<RecentRow>(`
      INSERT INTO recent_conversations (
        workspace_id, id, session_file, title, cwd, created_at,
        last_modified_at, message_count, runnable
      ) VALUES (
        @workspaceId, @id, @sessionFile, @title, @cwd, @createdAt,
        @modifiedAt, @messageCount, @runnable
      )
      ON CONFLICT (workspace_id, id) DO UPDATE SET
        session_file = excluded.session_file,
        title = excluded.title,
        cwd = excluded.cwd,
        created_at = excluded.created_at,
        last_modified_at = excluded.last_modified_at,
        message_count = excluded.message_count,
        runnable = excluded.runnable
      WHERE excluded.last_modified_at >= recent_conversations.last_modified_at
    `);
    this.#remove = connection.prepare<[string, string]>(`
      DELETE FROM recent_conversations WHERE workspace_id = ? AND id = ?
    `);
    const countWorkspace = connection.prepare<[string], number>(`
      SELECT count(*) FROM recent_conversations WHERE workspace_id = ?
    `).pluck();
    const listWorkspace = connection.prepare<[string, number], RecentRow>(`
      SELECT workspace_id AS workspaceId, id, session_file AS sessionFile, title,
        cwd, created_at AS createdAt, last_modified_at AS modifiedAt,
        message_count AS messageCount, runnable
      FROM recent_conversations
      WHERE workspace_id = ?
      ORDER BY last_modified_at DESC, id ASC
      LIMIT ?
    `);
    // Counts and summaries see the same snapshot, including across connections.
    this.#listScoped = connection.transaction((workspaceIds: readonly string[], limit: number): RecentListing => {
      const counts: WorkspaceConversationCount[] = [];
      const candidates: RecentRow[] = [];
      for (const workspaceId of new Set(workspaceIds)) {
        counts.push({ workspaceId, conversations: countWorkspace.get(workspaceId) ?? 0 });
        if (limit > 0) {
          // The workspace index supplies its top-k directly. No later row in
          // that workspace can be in the combined top-k.
          for (const row of listWorkspace.all(workspaceId, limit)) candidates.push(row);
        }
      }
      candidates.sort(compareRecent);
      return { conversations: candidates.slice(0, limit).map(toSummary), counts };
    });
  }

  upsert(summary: ConversationSummary): void {
    this.#upsert.run({
      ...summary,
      createdAt: summary.createdAt ?? null,
      runnable: summary.runnable ? 1 : 0,
    });
  }

  remove(workspaceId: string, conversationId: string): boolean {
    return this.#remove.run(workspaceId, conversationId).changes > 0;
  }

  /** Pass only workspace IDs already authorized by the server. */
  list(workspaceIds: readonly string[], limit: number): RecentListing {
    if (workspaceIds.length === 0) return { conversations: [], counts: [] };
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid Recent limit");
    return this.#listScoped(workspaceIds, limit);
  }
}
