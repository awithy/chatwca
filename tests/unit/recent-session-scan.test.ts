import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { scanRecentSessions } from "../../src/server/recent-session-scan.js";
import { scopedSessionStorePath, type SessionWorkspaceScope } from "../../src/server/session-scope.js";

vi.mock(import("node:fs/promises"), async (original) => ({ ...await original() }));

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const start = 1_774_000_000_000;
const iso = (offset: number) => new Date(start + offset).toISOString();
const header = (id: string, cwd: string, version = 3) => ({ type: "session", id, version, cwd, timestamp: iso(0) });
const message = (id: string, parentId: string | null, role: string, content: unknown, offset = 100) => ({
  type: "message", id, parentId, timestamp: iso(offset + 1), message: { role, content, timestamp: start + offset },
});
const info = (id: string, parentId: string, name: string, offset: number) => ({
  type: "session_info", id, parentId, name, timestamp: iso(offset),
});
const jsonl = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join("\n");

async function fixture(useDefault = false) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "chatwca-recent-scan-")));
  roots.push(root);
  const cwd = path.join(root, "workspace");
  const agent = path.join(root, "agent");
  const workspace: SessionWorkspaceScope = { id: "w", path: cwd, sessionDirectory: useDefault ? null : path.join(cwd, ".sessions") };
  const store = scopedSessionStorePath(workspace, agent);
  await fs.mkdir(cwd);
  await fs.mkdir(store, { recursive: true });
  const file = (name: string) => path.join(store, `${name}.jsonl`);
  const put = async (name: string, ...records: unknown[]) => fs.writeFile(file(name), jsonl(...records));
  const simple = (name: string) => put(name, header(name, cwd), message("u", null, "user", "prompt"));
  const scan = (signal = new AbortController().signal) => scanRecentSessions(workspace, agent, signal);
  return { root, cwd, agent, workspace, store, file, put, simple, scan };
}

async function collect<T>(iterator: AsyncIterable<T>): Promise<T[]> {
  const results: T[] = [];
  for await (const result of iterator) results.push(result);
  return results;
}

// Wrap only opens through the pinned store; fixture operations remain real IO.
function interceptFile(name: string, wrap: (handle: fs.FileHandle) => void) {
  const open = fs.open;
  return vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (typeof args[0] === "string" && args[0].startsWith("/proc/self/fd/") && path.basename(args[0]) === `${name}.jsonl`) wrap(handle);
    return handle;
  });
}

describe("recent session backfill", () => {
  it("reads a durable native user-only file and ranks by append time, even with a different filename", async () => {
    const f = await fixture();
    const manager = SessionManager.create(f.cwd, f.store);
    const entryId = manager.appendMessage({ role: "user", content: "   Native prompt   ", timestamp: 1000 });
    await fs.rename(manager.getSessionFile()!, f.file("renamed"));
    const [native] = await SessionManager.list(f.cwd, f.store);
    expect(native).toBeDefined();
    expect(await collect(f.scan())).toEqual([{
      id: native!.id, workspaceId: "w", sessionFile: f.file("renamed"), cwd: f.cwd,
      title: native!.firstMessage.trim(), createdAt: native!.created.getTime(),
      modifiedAt: Date.parse(manager.getEntry(entryId)!.timestamp),
      messageCount: native!.messageCount, status: "closed", runnable: true,
    }]);
  });

  it("uses persisted title activity (including clears) and original CWD; ignores setup and file mtime", async () => {
    const f = await fixture();
    const alias = path.join(f.root, "alias");
    await fs.symlink(f.cwd, alias);
    await f.put("turns", header("turns", alias),
      message("u", null, "user", [{ type: "image", data: "A".repeat(130_000) }, { type: "text", text: " Hello" }, { type: "text", text: "world 😀 " }]),
      message("a", "u", "assistant", [], 200), message("tool", "a", "toolResult", [], 400),
      info("i", "tool", " Original name ", 500));
    expect(await collect(f.scan())).toMatchObject([{ title: "Original name", cwd: alias, modifiedAt: start + 500, messageCount: 3 }]);
    await fs.appendFile(f.file("turns"), `\r\n${jsonl(info("clear", "i", "   ", 600), {
      type: "model_change", id: "m", parentId: "clear", timestamp: iso(8000),
    })}`);
    await fs.utimes(f.file("turns"), new Date(), new Date());
    expect(await collect(f.scan())).toMatchObject([{ title: "Hello world 😀", modifiedAt: start + 600, createdAt: start, messageCount: 3 }]);
    await fs.appendFile(f.file("turns"), `\n${jsonl(message("new-tool", "m", "toolResult", [], 1000))}`);
    expect(await collect(f.scan())).toMatchObject([{ modifiedAt: start + 1001, messageCount: 4 }]);
  });

  it("scans only the configured Pi default store, skips symlinks and nonregular leaf paths, and requires owned CWD", async () => {
    const f = await fixture(true);
    const other = path.join(f.agent, "sessions", "other-store");
    await fs.mkdir(other);
    const outside = path.join(other, "outside.jsonl");
    const valid = jsonl(header("outside", f.cwd), message("u", null, "user", "hidden"));
    await fs.writeFile(outside, valid);
    await fs.symlink(outside, f.file("escape"));
    await fs.mkdir(f.file("nested"));
    await fs.writeFile(path.join(f.file("nested"), "valid.jsonl"), valid);
    execFileSync("mkfifo", [f.file("fifo")]);
    await f.put("foreign-cwd", header("foreign", other), message("u", null, "user", "hidden"));
    await f.put("missing-cwd", header("missing", path.join(f.root, "missing")), message("u", null, "user", "hidden"));
    await f.simple("visible");
    await fs.symlink(f.file("visible"), f.file("alias"));
    expect(await collect(f.scan())).toMatchObject([{ id: "visible" }]);
    const moved = path.join(f.root, "moved");
    await fs.rename(f.store, moved);
    await fs.symlink(moved, f.store);
    expect(await collect(f.scan())).toEqual([]);
  });

  it("continues past malformed, oversized, setup-only and non-native files, including invalid native IDs", async () => {
    const f = await fixture();
    await f.put("bad-id", header("../unsafe", f.cwd), message("u", null, "user", "prompt"));
    await f.put("bad-tree", header("bad-tree", f.cwd), message("u", "missing", "user", "prompt"));
    await f.put("new-version", header("new-version", f.cwd, 99), message("u", null, "user", "prompt"));
    await f.put("setup", header("setup", f.cwd), { type: "model_change", id: "m", parentId: null, timestamp: iso(50) });
    await f.put("tool-only", header("tool-only", f.cwd), message("tool", null, "toolResult", []));
    await f.simple("partial");
    await fs.appendFile(f.file("partial"), '\n{"type":');
    await f.simple("encoding");
    await fs.appendFile(f.file("encoding"), Buffer.from([10, 0xff]));
    await f.simple("oversized");
    await fs.truncate(f.file("oversized"), 128 * 1024 * 1024 + 1);
    await f.simple("overlong-record");
    await fs.appendFile(f.file("overlong-record"), "\n");
    await fs.truncate(f.file("overlong-record"), 49 * 1024 * 1024);
    await f.put("old", header("native-v1", f.cwd, 1), {
      type: "message", timestamp: iso(123), message: { role: "assistant", content: [] },
    });
    expect(await collect(f.scan())).toMatchObject([{ id: "native-v1", title: "Untitled conversation", modifiedAt: start + 123, messageCount: 1 }]);
  });

  it("bounds retained title length without splitting Unicode", async () => {
    const f = await fixture();
    const prefix = "x".repeat(4095);
    await f.put("long-title", header("long-title", f.cwd), message("u", null, "user", `${prefix}😀 more`));
    expect(await collect(f.scan())).toMatchObject([{ title: prefix }]);
  });

  it("discards a replaced file even if replacement occurs during close, after descriptor validation", async () => {
    const f = await fixture();
    await f.simple("race");
    await f.simple("stable");
    interceptFile("race", (handle) => {
      const close = handle.close;
      vi.spyOn(handle, "close").mockImplementationOnce(async () => {
        await close();
        await fs.rename(f.file("race"), path.join(f.store, "old"));
        await f.simple("race");
      });
    });
    expect(await collect(f.scan())).toMatchObject([{ id: "stable" }]);
  });

  it("never yields from a store swapped during a read, even if the replacement is a real directory", async () => {
    const f = await fixture();
    await f.simple("race");
    interceptFile("race", (handle) => {
      const read = handle.read.bind(handle);
      vi.spyOn(handle, "read").mockImplementationOnce(async () => {
        await fs.rename(f.store, path.join(f.root, "old"));
        await fs.mkdir(f.store);
        await f.simple("new");
        return read({ buffer: Buffer.alloc(64 * 1024) });
      });
    });
    expect(await collect(f.scan())).toEqual([]);
    expect(await collect(f.scan())).toMatchObject([{ id: "new" }]);
  });

  it("does not read through an ancestor replaced by a symlink between lstat and open", async () => {
    const f = await fixture(true);
    await f.simple("race");
    const ancestor = path.dirname(f.store);
    const outside = path.join(f.root, "outside");
    const otherStore = path.join(outside, path.basename(f.store));
    await fs.mkdir(otherStore, { recursive: true });
    await fs.writeFile(path.join(otherStore, "race.jsonl"), jsonl(header("outside", f.cwd), message("u", null, "user", "hidden")));
    const open = fs.open;
    const openedPath = vi.fn();
    let read: ReturnType<typeof vi.fn> | undefined;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (typeof args[0] !== "string" || !args[0].endsWith("/race.jsonl")) return open(...args);
      await fs.rename(ancestor, path.join(f.root, "moved"));
      await fs.symlink(outside, ancestor);
      const handle = await open(...args);
      openedPath(await fs.readlink(`/proc/self/fd/${handle.fd}`));
      read = vi.spyOn(handle, "read");
      return handle;
    });
    expect(await collect(f.scan())).toEqual([]);
    expect(openedPath).toHaveBeenCalledExactlyOnceWith(path.join(f.root, "moved", path.basename(f.store), "race.jsonl"));
    expect(read).not.toHaveBeenCalled();
  });

  it("stops during a read on cancellation and closes the file", async () => {
    const f = await fixture();
    await f.simple("cancel");
    const controller = new AbortController();
    const reason = new Error("cancelled");
    let close: ReturnType<typeof vi.fn> | undefined;
    interceptFile("cancel", (handle) => {
      const read = handle.read.bind(handle);
      close = vi.spyOn(handle, "close");
      vi.spyOn(handle, "read").mockImplementationOnce(async () => {
        controller.abort(reason);
        return read({ buffer: Buffer.alloc(0) });
      });
    });
    await expect(collect(f.scan(controller.signal))).rejects.toBe(reason);
    expect(close).toHaveBeenCalledOnce();
  });
});
