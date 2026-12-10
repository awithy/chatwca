import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";

import type { ConversationRecord, ConversationRegistryListener } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { RecentConversationIndex, type RecentConversationIndexOptions } from "../../src/server/recent-index.js";
import { RecentConversationRepository } from "../../src/server/recent-repository.js";
import type { SessionHistoryIdentity } from "../../src/server/session-history.js";
import type { SessionWorkspaceScope } from "../../src/server/session-scope.js";
import type { ConversationSummary, Workspace } from "../../src/shared/protocol.js";

function workspace(id: string): Workspace {
  return {
    id, name: id, path: `/work/${id}`, sessionDirectory: `/sessions/${id}`,
    sessionStorage: "workspace", securityProfile: "unrestricted", mounts: [],
    networkPolicy: "isolated", networkPolicySetId: "default", enabledHttpTools: [],
    conversationToolsEnabled: false, createdAt: 1, updatedAt: 1,
  };
}

const alpha = workspace("alpha");
const beta = workspace("beta");

function summary(scope: SessionWorkspaceScope, id: string, modifiedAt = 10): ConversationSummary {
  return {
    id, workspaceId: scope.id, sessionFile: `${scope.sessionDirectory}/${id}.jsonl`,
    cwd: scope.path, title: id, createdAt: 1, modifiedAt, messageCount: 1,
    status: "closed", runnable: true,
  };
}

type EntryType = ReturnType<ConversationRecord["session"]["sessionManager"]["getEntries"]>[number]["type"];

function record(row: ConversationSummary, entries: readonly EntryType[] = ["message"]): ConversationRecord {
  const fields = {
    id: row.id, workspaceId: row.workspaceId, workspacePath: row.cwd,
    sessionDirectory: path.dirname(row.sessionFile), sessionFile: row.sessionFile, cwd: row.cwd,
    title: row.title, createdAt: row.createdAt ?? 1, status: "aborting",
    owner: { kind: "scheduled-job", jobId: "job", runId: "run" },
  } satisfies Pick<ConversationRecord, "id" | "workspaceId" | "workspacePath" | "sessionDirectory" |
    "sessionFile" | "cwd" | "title" | "createdAt" | "status" | "owner">;
  // Only this record slice is used; don't construct a Pi runtime for unit tests.
  return { ...fields, session: { sessionManager: { getEntries: () => entries.map((type) => ({ type, message: { role: "user" } })) } } } as ConversationRecord;
}

function eventSource<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    subscribe(listener: (event: T) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event: T): void {
      for (const listener of listeners) listener(event);
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function blockedScan(...rows: ConversationSummary[]) {
  const entered = deferred<{ scope: SessionWorkspaceScope; signal: AbortSignal }>();
  const released = deferred<void>();
  return {
    started: entered.promise,
    release: () => released.resolve(),
    async *run(scope: SessionWorkspaceScope, signal: AbortSignal) {
      entered.resolve({ scope, signal });
      await released.promise;
      // Deliberately yield even after abort to exercise the index's publication guards.
      yield* rows;
    },
  };
}

function setup(workspaces: readonly Workspace[], ...scans: ReturnType<typeof blockedScan>[]) {
  const directory = mkdtempSync(path.join(tmpdir(), "chatwca-recent-index-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const database = openDatabase(directory, ":memory:");
  onTestFinished(() => database.close());
  const insertWorkspace = database.connection.prepare(`
    INSERT INTO workspaces (id, name, path, created_at, updated_at) VALUES (?, ?, ?, 1, 1)
  `);
  for (const { id, name, path } of workspaces) insertWorkspace.run(id, name, path);
  const repository = new RecentConversationRepository(database.connection);
  const registrations = new Map(workspaces.map((value) => [value.id, value]));
  const current = new Map<string, ConversationRecord>();
  const registry = eventSource<Parameters<ConversationRegistryListener>[0]>();
  const deleted = eventSource<SessionHistoryIdentity>();
  let next = 0;
  const scan = vi.fn<NonNullable<RecentConversationIndexOptions["scan"]>>(async function* (scope, _dir, signal) {
    const planned = scans[next++];
    if (!planned) throw new Error(`Unexpected scan of ${scope.id}`);
    yield* planned.run(scope, signal);
  });
  const onError = vi.fn();
  const index = new RecentConversationIndex({
    repository,
    workspaces: {
      listRegistrations: () => [...registrations.values()],
      requireAvailable: (id) => {
        const value = registrations.get(id);
        if (!value) throw new Error(`Unregistered workspace ${id}`);
        return value;
      },
    },
    registry: { subscribe: registry.subscribe, getBySessionFile: (file) => current.get(file) },
    history: { subscribeDeleted: deleted.subscribe },
    piAgentDirectory: "/pi",
    scan,
    onError,
  });
  onTestFinished(async () => {
    for (const planned of scans) planned.release();
    await index.close();
    expect(onError).not.toHaveBeenCalled();
  });
  return { index, repository, registrations, current, registry, deleted, scan };
}

it("serves cached reads before and during backfill, and serializes workspace scans", async () => {
  const cached = summary(alpha, "cached");
  const discovered = summary(alpha, "discovered", 20);
  const first = blockedScan(discovered);
  const second = blockedScan(summary(beta, "other"));
  const { index, repository, scan } = setup([alpha, beta], first, second);
  const changed = vi.fn();
  index.subscribe(changed);
  repository.upsert(cached);

  expect(index.list([alpha.id], 1).conversations).toEqual([cached]);
  expect(scan).not.toHaveBeenCalled();
  index.start();
  expect(scan).not.toHaveBeenCalled();
  expect((await first.started).scope.id).toBe(alpha.id);

  index.start();
  index.refreshRegistrations();
  expect(index.list([alpha.id], 1).conversations).toEqual([cached]);
  await setImmediate();
  expect(scan).toHaveBeenCalledTimes(1);
  expect(changed).not.toHaveBeenCalled();

  first.release();
  expect((await second.started).scope.id).toBe(beta.id);
  expect(scan).toHaveBeenCalledTimes(2);
  expect(index.list([alpha.id], 1)).toEqual({
    conversations: [discovered], counts: [{ workspaceId: alpha.id, conversations: 2 }],
  });
  expect(changed.mock.calls).toEqual([[alpha.id]]);
});

it("records persisted modifications and only notifies subscribers for changes", () => {
  const initial = summary(alpha, "live");
  const { index, registry, deleted } = setup([alpha]);
  const changed = vi.fn();
  const unsubscribe = index.subscribe(changed);
  registry.emit({ type: "conversation.registered", source: "create", record: record(initial) });
  registry.emit({ type: "conversation.modified", record: record(initial, []), modifiedAt: 20, title: "Empty" });
  expect(index.list([alpha.id], 4).conversations).toEqual([]);
  expect(changed).not.toHaveBeenCalled();

  registry.emit({
    type: "conversation.modified", record: record(initial, ["message", "session_info", "message"]),
    modifiedAt: 30, title: "Persisted title",
  });
  expect(index.list([alpha.id], 4).conversations).toEqual([
    { ...initial, modifiedAt: 30, title: "Persisted title", messageCount: 2 },
  ]);
  expect(changed.mock.calls).toEqual([[alpha.id]]);

  deleted.emit(initial);
  deleted.emit(initial);
  expect(index.list([alpha.id], 4)).toEqual({
    conversations: [], counts: [{ workspaceId: alpha.id, conversations: 0 }],
  });
  expect(changed.mock.calls).toEqual([[alpha.id], [alpha.id]]);
  unsubscribe();
  registry.emit({ type: "conversation.registered", source: "fork", record: record(initial) });
  expect(index.list([alpha.id], 4).conversations).toEqual([{ ...initial, modifiedAt: initial.createdAt }]);
  expect(changed).toHaveBeenCalledTimes(2);
});

it("does not resurrect deleted rows or overwrite live changes with an active scan's snapshots", async () => {
  const removed = summary(alpha, "removed");
  const notYetCached = summary(alpha, "not-cached");
  const touched = summary(alpha, "touched");
  const discovered = summary(alpha, "untouched");
  // Give the stale snapshot a higher timestamp so SQLite's conflict rule cannot mask the race.
  const active = blockedScan(removed, notYetCached, { ...touched, modifiedAt: 99 }, discovered);
  const barrier = blockedScan();
  const { index, repository, registry, deleted } = setup([alpha, beta], active, barrier);
  repository.upsert(removed);
  index.start();
  await active.started;

  deleted.emit(removed);
  deleted.emit(notYetCached);
  registry.emit({ type: "conversation.modified", record: record(touched), modifiedAt: 20, title: "Live edit" });
  active.release();
  await barrier.started;

  expect(index.list([alpha.id], 10).conversations).toEqual([
    { ...touched, title: "Live edit", modifiedAt: 20 }, discovered,
  ]);
});

it.each(["removed", "relocated"] as const)("aborts a scan when its workspace is %s", async (change) => {
  const stale = summary(alpha, "obsolete");
  const active = blockedScan(stale);
  const replacement = blockedScan();
  const { index, registrations, scan } = setup([alpha, beta], active, replacement);
  index.start();
  const { signal } = await active.started;

  if (change === "removed") {
    registrations.delete(alpha.id);
  } else {
    registrations.set(alpha.id, { ...alpha, sessionDirectory: "/sessions/relocated" });
    registrations.delete(beta.id);
  }
  index.refreshRegistrations();
  expect(signal.aborted).toBe(true);
  await setImmediate();
  expect(scan).toHaveBeenCalledTimes(1);
  active.release();

  expect((await replacement.started).scope).toEqual(change === "removed"
    ? { id: beta.id, path: beta.path, sessionDirectory: beta.sessionDirectory }
    : { id: alpha.id, path: alpha.path, sessionDirectory: "/sessions/relocated" });
  expect(index.list([alpha.id], 10).conversations).toEqual([]);
});

it("aborts and drains backfill on shutdown, but records settling writes until close", async () => {
  const late = summary(alpha, "late-scan-row");
  const settling = summary(alpha, "settling");
  const active = blockedScan(late);
  const { index, scan, registry, deleted } = setup([alpha, beta], active);
  const changed = vi.fn();
  index.subscribe(changed);
  index.start();
  const { signal } = await active.started;

  const stopped = vi.fn();
  const stopping = index.stopBackfill().then(stopped);
  expect(signal.aborted).toBe(true);
  await setImmediate();
  expect(stopped).not.toHaveBeenCalled();
  active.release();
  await stopping;
  expect(scan).toHaveBeenCalledTimes(1);
  expect(index.list([alpha.id], 10).conversations).toEqual([]);
  expect(changed).not.toHaveBeenCalled();

  registry.emit({ type: "conversation.modified", record: record(settling), modifiedAt: 20, title: settling.title });
  expect(index.list([alpha.id], 10).conversations).toEqual([{ ...settling, modifiedAt: 20 }]);
  await index.close();
  deleted.emit(settling);
  registry.emit({ type: "conversation.modified", record: record(late), modifiedAt: 30, title: late.title });
  expect(index.list([alpha.id], 10).conversations).toEqual([{ ...settling, modifiedAt: 20 }]);
  expect(changed.mock.calls).toEqual([[alpha.id]]);
});

it("overlays only matching live identity without changing cached ranking or the closed fallback", () => {
  const older = summary(alpha, "older", 10);
  const newer = summary(beta, "newer", 20);
  const { index, repository, current } = setup([alpha, beta]);
  repository.upsert(older);
  repository.upsert(newer);
  const live = { ...record(older), title: "Unpersisted title", lastActiveAt: 100 };
  current.set(older.sessionFile, live);
  current.set(newer.sessionFile, { ...record(newer), workspaceId: alpha.id });

  const scope = [alpha.id, beta.id];
  const overlaid = { ...older, status: "streaming", owner: live.owner };
  expect(index.list(scope, 1).conversations).toEqual([newer]);
  expect(index.list(scope, 2).conversations).toEqual([newer, overlaid]);

  current.set(older.sessionFile, { ...live, id: "replacement" });
  expect(index.list(scope, 2).conversations).toEqual([newer, older]);
  current.clear();
  expect(index.list(scope, 2).conversations).toEqual([newer, older]);
});
