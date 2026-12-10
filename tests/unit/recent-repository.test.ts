import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type ChatWcaDatabase } from "../../src/server/database.js";
import { RecentConversationRepository } from "../../src/server/recent-repository.js";
import type { ConversationSummary } from "../../src/shared/protocol.js";

function summary(workspaceId: string, id: string, modifiedAt: number): ConversationSummary {
  return {
    id,
    workspaceId,
    sessionFile: `/sessions/${workspaceId}/${id}.jsonl`,
    title: `Conversation ${id}`,
    cwd: `/work/${workspaceId}`,
    createdAt: 1,
    modifiedAt,
    messageCount: 3,
    status: "closed",
    runnable: true,
  };
}

describe("RecentConversationRepository", () => {
  let directory: string;
  let database: ChatWcaDatabase;
  let repository: RecentConversationRepository;

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "chatwca-recent-"));
    database = openDatabase(directory, ":memory:");
    repository = new RecentConversationRepository(database.connection);
    const insert = database.connection.prepare(`
      INSERT INTO workspaces (id, name, path, created_at, updated_at)
      VALUES (?, ?, ?, 1, 1)
    `);
    for (const id of ["alpha", "beta", "empty", "private"]) insert.run(id, id, `/work/${id}`);
  });

  afterEach(() => {
    database?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("filters before limiting, counts only scoped rows, and applies both tie breakers", () => {
    const alphaSecond = summary("alpha", "same-id", 80);
    const alphaFirst = summary("alpha", "first-id", 80);
    const betaSecond = summary("beta", "same-id", 80);
    const betaFirst = summary("beta", "newest", 90);

    for (const row of [
      betaSecond, alphaSecond, alphaFirst, betaFirst,
      summary("alpha", "z", 80), summary("alpha", "old", 10),
      summary("private", "hidden-1", 100), summary("private", "hidden-2", 110),
      summary("private", "hidden-3", 120), summary("private", "hidden-4", 130),
    ]) repository.upsert(row);

    const scope = ["beta", "empty", "alpha"];
    expect(repository.list(scope, 4)).toEqual({
      conversations: [betaFirst, alphaFirst, alphaSecond, betaSecond],
      counts: [
        { workspaceId: "beta", conversations: 2 },
        { workspaceId: "empty", conversations: 0 },
        { workspaceId: "alpha", conversations: 4 },
      ],
    });
    expect(repository.list(scope, 1).conversations).toEqual([betaFirst]);
    expect(repository.list(["alpha"], 1).conversations).toEqual([alphaFirst]);
    expect(repository.list([], 4)).toEqual({ conversations: [], counts: [] });
  });

  it("keeps newer snapshots, permits equality, and never persists live status or owners", () => {
    const modifiedAt = 1_712_345_678_901;
    const original = summary("alpha", "session", modifiedAt);
    repository.upsert(original);
    repository.upsert({ ...original, title: "Old", modifiedAt: modifiedAt - 1 });
    expect(repository.list(["alpha"], 1).conversations).toEqual([original]);

    const { createdAt: _createdAt, ...withoutCreatedAt } = original;
    const refreshed = { ...withoutCreatedAt, title: "Refreshed", runnable: false, messageCount: 0 };
    repository.upsert({ ...refreshed, status: "streaming", owner: { jobId: "job", runId: "run" } });
    expect(repository.list(["alpha"], 1).conversations).toStrictEqual([refreshed]);
    repository.upsert({ ...original, modifiedAt: modifiedAt + 1 });
    expect(repository.list(["alpha"], 1).conversations).toEqual([{ ...original, modifiedAt: modifiedAt + 1 }]);
    expect(database.connection.prepare("SELECT last_modified_at FROM recent_conversations").get())
      .toEqual({ last_modified_at: modifiedAt + 1 });
  });

  it("removes only the conversation with the specified composite key", () => {
    const beta = summary("beta", "shared", 20);
    repository.upsert(summary("alpha", "shared", 10));
    repository.upsert(beta);
    expect(repository.remove("alpha", "shared")).toBe(true);
    expect(repository.remove("alpha", "shared")).toBe(false);
    expect(repository.list(["alpha", "beta"], 2).conversations).toEqual([beta]);
  });

  it("invalidates workspace rows atomically on a path change or deletion", () => {
    const alpha = summary("alpha", "session", 10);
    const beta = summary("beta", "session", 20);
    repository.upsert(alpha);
    repository.upsert(beta);
    const connection = database.connection;

    connection.exec("UPDATE workspaces SET name = 'Renamed', path = path WHERE id = 'alpha'");
    expect(repository.list(["alpha"], 1).conversations).toEqual([alpha]);

    connection.exec("BEGIN; UPDATE workspaces SET path = '/work/replaced' WHERE id = 'alpha'");
    try {
      expect(repository.list(["alpha"], 1)).toEqual({
        conversations: [], counts: [{ workspaceId: "alpha", conversations: 0 }],
      });
    } finally {
      connection.exec("ROLLBACK");
    }
    expect(repository.list(["alpha"], 1).conversations).toEqual([alpha]);

    connection.exec("UPDATE workspaces SET path = '/work/replaced' WHERE id = 'alpha'");
    expect(repository.list(["alpha", "beta"], 2).conversations).toEqual([beta]);

    connection.exec("DELETE FROM workspaces WHERE id = 'beta'");
    expect(connection.prepare("SELECT * FROM recent_conversations").all()).toEqual([]);
    expect(() => repository.upsert(beta)).toThrow(/FOREIGN KEY/);
  });
});
