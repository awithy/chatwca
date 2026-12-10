import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, readlink, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";

import type { ConversationSummary } from "../shared/protocol.js";
import { isWellFormedText, MAX_SESSION_RECORD_BYTES, MAX_SESSION_SNAPSHOT_BYTES } from "./search/extract.js";
import { sameSourceFingerprint, sourceFingerprint } from "./search/session-source.js";
import { requireCanonicalSessionWorkspace, scopedSessionStorePath, storedCwdOwnsWorkspace, type SessionWorkspaceScope } from "./session-scope.js";

// Bound directory work (even non-JSONL entries), file/line bytes (128/48 MiB,
// as for search snapshots), tree IDs, and the size of retained summary fields.
const MAX_STORE_ENTRIES = 100_000;
const MAX_FILE_RECORDS = 100_000;
const MAX_PATH_BYTES = 4096;
const MAX_TITLE_LENGTH = 4096; // UTF-16 code units, never split a surrogate pair.
const CHUNK_BYTES = 64 * 1024;

function validPath(value: unknown): value is string {
  return typeof value === "string" && path.isAbsolute(value) && !value.includes("\0") &&
    isWellFormedText(value) && Buffer.byteLength(value) <= MAX_PATH_BYTES;
}

function validId(value: unknown): value is string {
  // Pi's session ID rules, with the protocol's length bound. The header, not
  // the filename, supplies the ID (Pi also opens renamed and legacy files).
  return typeof value === "string" && value.length <= 512 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u.test(value);
}

function invalid(): never { throw new Error("Invalid recent session source"); }

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function persistedTime(value: unknown): number {
  if (typeof value !== "string" || value.length > 64 || !/^\d{4}-\d{2}-\d{2}T/u.test(value)) return invalid();
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time < 0) return invalid();
  return time;
}

function titlePrefix(value: string): string {
  const prefix = value.slice(0, MAX_TITLE_LENGTH).replace(/[\ud800-\udbff]$/u, "").trimEnd();
  // Don't retain a large original prompt through V8's sliced-string backing.
  return Buffer.from(prefix, "utf16le").toString("utf16le");
}

/** Decode one record at a time. Large image/tool payloads are not retained. */
async function* records(handle: FileHandle, size: bigint, signal: AbortSignal): AsyncGenerator<unknown> {
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let total = 0;
  let pendingBytes = 0;
  let parts: Buffer[] = [];
  function parse(tail: Buffer): unknown {
    if (pendingBytes + tail.length > MAX_SESSION_RECORD_BYTES) return invalid();
    const bytes = pendingBytes === 0 ? tail : Buffer.concat([...parts, tail], pendingBytes + tail.length);
    parts = [];
    pendingBytes = 0;
    const text = decoder.decode(bytes);
    return text.trim() ? JSON.parse(text) as unknown : undefined;
  }
  while (true) {
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    signal.throwIfAborted();
    if (!bytesRead) break;
    total += bytesRead;
    if (BigInt(total) > size || total > MAX_SESSION_SNAPSHOT_BYTES) return invalid();
    const chunk = buffer.subarray(0, bytesRead);
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const value = parse(chunk.subarray(start, end));
      if (value !== undefined) yield value;
      start = end + 1;
    }
    const tail = chunk.subarray(start);
    if (tail.length) {
      pendingBytes += tail.length;
      if (pendingBytes > MAX_SESSION_RECORD_BYTES) return invalid();
      parts.push(Buffer.from(tail));
    }
  }
  if (BigInt(total) !== size) return invalid();
  if (pendingBytes) {
    // Pi can open a complete last record without its newline. A partial JSON
    // record, including a truncated UTF-8 sequence, invalidates the snapshot.
    const value = parse(buffer.subarray(0, 0));
    if (value !== undefined) yield value;
  }
}

function messageTitle(content: unknown, captureTitle: boolean): string {
  if (typeof content === "string") return captureTitle ? titlePrefix(content.trimStart()) : "";
  if (!Array.isArray(content)) return invalid();
  let title = "";
  for (const value of content) {
    const block = object(value);
    if (typeof block.type !== "string" || !block.type) return invalid();
    if (block.type !== "text") continue;
    if (typeof block.text !== "string") return invalid();
    if (!captureTitle || title.length >= MAX_TITLE_LENGTH) continue;
    // Bound the joined text, even if the first prompt contains a large paste.
    const remaining = MAX_TITLE_LENGTH - title.length;
    title += title ? ` ${block.text.slice(0, remaining - 1)}` : block.text.trimStart().slice(0, remaining);
  }
  return titlePrefix(title);
}

async function summarize(handle: FileHandle, size: bigint, sessionFile: string, workspace: SessionWorkspaceScope, signal: AbortSignal): Promise<ConversationSummary | undefined> {
  let header: { id: string; cwd: string; createdAt: number; version: number } | undefined;
  const entryIds = new Set<string>();
  let count = 0;
  let modifiedAt = 0;
  let messageCount = 0;
  let hasDialogue = false;
  let firstPrompt = "";
  let name: string | undefined;
  for await (const value of records(handle, size, signal)) {
    signal.throwIfAborted();
    if (++count > MAX_FILE_RECORDS) return invalid();
    const entry = object(value);
    if (!header) {
      const version = entry.version === undefined ? 1 : entry.version;
      if (entry.type !== "session" || !validId(entry.id) || !validPath(entry.cwd) ||
          (version !== 1 && version !== 2 && version !== 3)) return invalid();
      header = { id: entry.id, cwd: entry.cwd, createdAt: persistedTime(entry.timestamp), version };
      if (!await storedCwdOwnsWorkspace(header.cwd, workspace)) return undefined;
      continue;
    }
    if (typeof entry.type !== "string" || !entry.type || entry.type === "session") return invalid();
    const time = persistedTime(entry.timestamp);
    // V1 predates the tree. V2/V3 append entries in parent-before-child order.
    if (header.version >= 2) {
      if (!validId(entry.id) || entryIds.has(entry.id) ||
          (entry.parentId !== null && (!validId(entry.parentId) || !entryIds.has(entry.parentId)))) return invalid();
      entryIds.add(entry.id);
    }
    if (entry.type === "session_info") {
      if (entry.name != null && typeof entry.name !== "string") return invalid();
      name = typeof entry.name === "string" ? titlePrefix(entry.name.trimStart()) : undefined;
      modifiedAt = Math.max(modifiedAt, time);
      continue;
    }
    if (entry.type !== "message") continue;
    // Every persisted message (including a tool result) is a modification.
    // A session is durable only if it has a user or assistant message.
    const message = object(entry.message);
    if (typeof message.role !== "string" || !message.role) return invalid();
    messageCount++;
    modifiedAt = Math.max(modifiedAt, time);
    if (message.role !== "user" && message.role !== "assistant") continue;
    const prompt = messageTitle(message.content, !firstPrompt && message.role === "user");
    firstPrompt ||= prompt;
    hasDialogue = true;

  }
  if (!header || !hasDialogue) return undefined;
  const title = (name || (firstPrompt === "(no messages)" ? "" : firstPrompt) || "Untitled conversation");
  if (!isWellFormedText(title) || title.includes("\0")) return invalid();
  return {
    id: header.id, workspaceId: workspace.id, sessionFile, cwd: header.cwd,
    title, createdAt: header.createdAt, modifiedAt: Math.max(modifiedAt, header.createdAt),
    messageCount, status: "closed", runnable: true,
  };
}

function unchanged(expected: BigIntStats, actual: BigIntStats): boolean {
  return actual.isFile() && sameSourceFingerprint(sourceFingerprint(expected), sourceFingerprint(actual));
}

/**
 * Backfill only. On Linux, pin the store and open leaf names relative to its
 * descriptor, so swapping an ancestor cannot redirect enumeration or reads.
 * Require a canonical store and reject even in-store symlinks. Missing procfs
 * or inaccessible/unstable inputs are skipped, never interpreted as deletions.
 */
export async function* scanRecentSessions(workspace: SessionWorkspaceScope, piAgentDirectory: string, signal: AbortSignal): AsyncGenerator<ConversationSummary> {
  let store: FileHandle | undefined;
  try {
    signal.throwIfAborted();
    const scope = await requireCanonicalSessionWorkspace(workspace);
    const storePath = scopedSessionStorePath(scope, piAgentDirectory);
    if (!validPath(storePath) || await realpath(storePath) !== storePath) return;
    const expected = await lstat(storePath, { bigint: true });
    if (!expected.isDirectory()) return;
    store = await open(storePath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const storeFdPath = `/proc/self/fd/${store.fd}`;
    const opened = await store.stat({ bigint: true });
    if (!opened.isDirectory() || opened.dev !== expected.dev || opened.ino !== expected.ino) return;
    async function storeCurrent(): Promise<boolean> {
      if (await readlink(storeFdPath) !== storePath || await realpath(storePath) !== storePath) return false;
      const current = await lstat(storePath, { bigint: true });
      return current.isDirectory() && current.dev === opened.dev && current.ino === opened.ino;
    }
    signal.throwIfAborted();
    if (!await storeCurrent()) return;
    const directory = await opendir(storeFdPath);
    let count = 0;
    for await (const entry of directory) {
      signal.throwIfAborted();
      if (++count > MAX_STORE_ENTRIES) break;
      if (!entry.name.endsWith(".jsonl") || !entry.isFile()) continue;
      const sessionFile = path.join(storePath, entry.name);
      if (!validPath(sessionFile)) continue;
      if (!await storeCurrent()) return;
      signal.throwIfAborted();
      const leaf = path.join(storeFdPath, entry.name);
      let summary: ConversationSummary | undefined;
      try {
        const expectedFile = await lstat(leaf, { bigint: true });
        if (!expectedFile.isFile() || expectedFile.size > BigInt(MAX_SESSION_SNAPSHOT_BYTES)) continue;
        const file = await open(leaf, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const before = await file.stat({ bigint: true });
          if (!unchanged(expectedFile, before) || await readlink(`/proc/self/fd/${file.fd}`) !== sessionFile) continue;
          summary = await summarize(file, before.size, sessionFile, scope, signal);
          if (!summary || !unchanged(before, await file.stat({ bigint: true }))) continue;
        } finally {
          await file.close();
        }
        // Await CWD/alias validation before the final pathname witness, so a
        // change during parsing or close never publishes the previous snapshot.
        if (!await storedCwdOwnsWorkspace(summary.cwd, scope)) continue;
        if (!await storeCurrent()) return;
        if (!unchanged(expectedFile, await lstat(sessionFile, { bigint: true }))) continue;
      } catch {
        signal.throwIfAborted();
        // Unreadable, corrupt, over-limit, or replaced file: keep scanning.
        continue;
      }
      signal.throwIfAborted();
      yield summary;
    }
  } catch {
    signal.throwIfAborted();
    // Missing/aliased store, or a directory iteration failure: stop this scope.
  } finally {
    await store?.close().catch(() => undefined);
  }
}
