import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { loadConfig } from "../../src/server/config.js";
import type { ChatWcaServer } from "../../src/server/index.js";
import type { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { searchHttp, startAuthenticatedSearch } from "../fixtures/authenticated-search.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { scopedSessionStorePath } from "../../src/server/session-scope.js";
import { loadSearchMigrations, migrateSearchDatabase } from "../../src/server/search/migrations.js";
import { createSearchPool } from "../../src/server/search/postgres.js";
import { sourceFingerprint } from "../../src/server/search/session-source.js";
import { startFakeSearchOllama } from "../fixtures/search-ollama.js";
import { searchAssistantEntry, searchJsonl, searchSessionHeader, searchUserEntry } from "../fixtures/search-session.js";
import { SearchService, type SearchServiceStatus } from "../../src/server/search/service.js";
import { MAX_CONVERSATION_TOOL_BYTES } from "../../src/server/search/read-page.js";
import type { SearchRerankerOptions } from "../../src/server/search/rerank.js";
import { PostgresSearchRetrieval } from "../../src/server/search/retrieval.js";

const testUrl = process.env.CHATWCA_SEARCH_TEST_DATABASE_URL;
describe.skipIf(testUrl === undefined)("optional local search vertical slice with synthetic stores, SQLite, fake Ollama and disposable PostgreSQL", () => {
  const schema = `chatwca_search_server_${randomUUID().replaceAll("-", "")}`;
  let admin: Pool; let pool: Pool; let scopedUrl: string; let created = false;
  let root: string; let agent: string; let fake: Awaited<ReturnType<typeof startFakeSearchOllama>>;
  let server: ChatWcaServer; let search: SearchService; let base: string; let workspaces: WorkspaceRepository; let file: string; let workspaceId: string;
  let runtimeFactory: PiRuntimeFactory;
  let f: Awaited<ReturnType<typeof startAuthenticatedSearch>>;
  let secondWorkspaceId: string;
  beforeAll(async () => {
    admin = createSearchPool(testUrl!); await admin.query(`CREATE SCHEMA ${schema}`); created = true;
    const url = new URL(testUrl!); url.searchParams.set("options", `-c search_path=${schema},public`); scopedUrl = url.toString();
    pool = createSearchPool(scopedUrl); await migrateSearchDatabase(pool, await loadSearchMigrations());
  });
  async function start(rerankContext?: Pick<SearchRerankerOptions, "runtime" | "globalDefaults">) {
    const config = loadConfig({ CHATWCA_DATA_DIR: path.join(root, "data"), PI_CODING_AGENT_DIR: agent, CHATWCA_SEARCH_MODE: "optional",
      CHATWCA_SANDBOX_MODE: "optional", CHATWCA_WORKSPACE_ROOTS: JSON.stringify([path.join(root, "work")]),
      CHATWCA_SEARCH_DATABASE_URL: scopedUrl, CHATWCA_SEARCH_OLLAMA_URL: fake.url, CHATWCA_SEARCH_EMBEDDING_MODEL: "fake-conversation",
      CHATWCA_SEARCH_EMBEDDING_TIMEOUT_MS: "2000", CHATWCA_SEARCH_INDEX_INTERVAL_MS: "900000", CHATWCA_SHUTDOWN_GRACE_MS: "1000" });
    f = await startAuthenticatedSearch(config, { createSearchService: (settings) => {
      search = new SearchService({ ...settings, ...(rerankContext ? { getRerankContext: () => rerankContext } : {}) }); return search;
    } });
    server = f.server; workspaces = f.workspaces; runtimeFactory = f.runtimeFactory;
    vi.spyOn(runtimeFactory, "createPersistent"); vi.spyOn(runtimeFactory, "openPersistent");
    base = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
  }
  beforeEach(async () => {
    await pool.query("TRUNCATE search_workspaces CASCADE");
    root = await mkdtemp(path.join(tmpdir(), "chatwca-search-server-")); agent = path.join(root, "agent");
    await mkdir(path.join(root, "work", "first"), { recursive: true }); await mkdir(path.join(root, "work", "second"));
    fake = await startFakeSearchOllama(); await start();
    const first = workspaces.create({ name: "First workspace", path: path.join(root, "work", "first"), sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
    const second = workspaces.create({ name: "Second workspace", path: path.join(root, "work", "second"), sessionStorage: "pi-default", securityProfile: "workspace-sandboxed" });
    workspaceId = first.id; secondWorkspaceId = second.id;
    f.memberships.replace(first.id, ["member-alice"]); f.memberships.replace(second.id, ["member-bob"]);
    for (const workspace of [first, second]) await mkdir(scopedSessionStorePath(workspace, agent), { recursive: true });
    file = path.join(scopedSessionStorePath(first, agent), "first.jsonl");
    await writeFile(file, searchJsonl([searchSessionHeader(first.path, { id: "session-first" }), searchUserEntry("u1", null, "Chosen isolation approach"),
      searchAssistantEntry("a1", "u1", [{ type: "thinking", thinking: "Hidden reasoning" }, { type: "text", text: "Durable saved assistant evidence" }])]));
    await writeFile(path.join(scopedSessionStorePath(second, agent), "second.jsonl"), searchJsonl([searchSessionHeader(second.path, { id: "session-second" }), searchUserEntry("other", null, "Distinct second workspace decision evidence")]));
    await refresh();
  });
  afterEach(async () => { await server?.shutdown(); vi.restoreAllMocks(); await fake?.close(); if (root) await rm(root, { recursive: true, force: true }); });
  afterAll(async () => { await pool?.end(); if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin?.end(); });
  const post = (route: string, input: unknown, headers?: Readonly<Record<string, string>>) =>
    f.http(`/api/search${route}`, { method: "POST", body: input, ...(headers ? { headers } : {}) });
  async function status(): Promise<SearchServiceStatus> { return (await (await f.http("/api/search/status")).json()) as SearchServiceStatus; }
  async function refresh(route = "/refresh", input = {}) {
    const before = (await status()).indexer?.completedAt;
    expect((await post(route, input)).status).toBe(202);
    await vi.waitFor(async () => {
      const value = await status(); expect(value.state).toBe("ready"); expect(value.indexer?.pending).toBe(false); expect(value.indexer?.state).toBe("idle");
      expect(value.indexer?.completedAt).not.toBe(before); expect(value.counts?.documents).toBe(2);
    }, { timeout: 10_000 });
  }
  async function command(input: Record<string, unknown>) {
    const socket = new WebSocket(base.replace("http:", "ws:") + "/ws", { headers: f.headers });
    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        socket.on("error", reject);
        socket.on("message", (data) => {
          const message = JSON.parse(data.toString()) as Record<string, unknown>;
          if (message.type === "ready") socket.send(JSON.stringify({ ...input, requestId: "search-mutation" }));
          if (message.requestId === "search-mutation") resolve(message);
        });
      });
    } finally { socket.terminate(); }
  }
  it("starts real optional indexing/search asynchronously, exposes scoped results/status and leaves synthetic JSONL untouched", async () => {
    const before = { bytes: await readFile(file), fingerprint: sourceFingerprint(await stat(file, { bigint: true })) };
    const response = await post("", { query: "assistant evidence", workspaceId, rerank: false }); expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ cached: true, mode: "hybrid", results: [{ workspaceId, sessionId: "session-first" }], freshness: { state: "ready", lastSucceededAt: null, indexing: false, errorCount: 0 } });
    expect(result.results[0].excerpts[0]).toMatchObject({ entryId: "a1", role: "assistant", text: "Durable saved assistant evidence" });
    expect((await (await post("", { query: "decision" })).json()).results).toHaveLength(2);
    expect(await status()).toMatchObject({ available: true, counts: { documents: 2, chunks: 3 } });
    expect((await (await f.http("/api/config")).json()).config.search).toEqual({ mode: "optional", available: true, state: "ready", rerankAvailable: false });
    expect(await readFile(file)).toEqual(before.bytes); expect(sourceFingerprint(await stat(file, { bigint: true }))).toEqual(before.fingerprint);
    expect(JSON.stringify(result)).not.toMatch(/Hidden reasoning|sourcePath|sourceRevision|canonicalPath/u);
    expect(runtimeFactory.createPersistent).not.toHaveBeenCalled(); expect(runtimeFactory.openPersistent).not.toHaveBeenCalled();
  });
  it("serves paginated cached reads through the service and authenticated scoped HTTP, without inference/source mutation", async () => {
    const before = { bytes: await readFile(file), fingerprint: sourceFingerprint(await stat(file, { bigint: true })) };
    const requests = fake.requests.length;
    const first = await search.read({ workspaceId, sessionId: "session-first", limit: 1 });
    expect(first).toMatchObject({ cached: true, workspaceId, sessionId: "session-first", generation: "1", indexedAt: expect.any(Number),
      freshness: { state: "ready", indexing: false, lastSucceededAt: expect.any(Number) }, segments: [{ entryId: "u1", role: "user", text: "Chosen isolation approach" }] });
    expect(first.nextCursor).not.toBeNull();
    const next = await search.read({ workspaceId, sessionId: "session-first", cursor: first.nextCursor!, limit: 1 });
    expect(next.segments).toMatchObject([{ entryId: "a1", role: "assistant", text: "Durable saved assistant evidence" }]);
    expect(next.nextCursor).toBeNull();
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(MAX_CONVERSATION_TOOL_BYTES);
    expect(JSON.stringify([first, next])).not.toMatch(/Hidden reasoning|sourcePath|sourceRevision|canonicalPath|databaseUrl/u);
    expect(fake.requests).toHaveLength(requests);
    expect(await readFile(file)).toEqual(before.bytes); expect(sourceFingerprint(await stat(file, { bigint: true }))).toEqual(before.fingerprint);
    const userHeaders = await f.login("alice");
    const accepted = await post("/read", { workspaceId, sessionId: "session-first", limit: 1 }, userHeaders);
    expect(accepted.status).toBe(200);
    const page = await accepted.json();
    expect(page).toMatchObject({ cached: true, workspaceId, sessionId: "session-first", segments: first.segments,
      freshness: { state: "ready", indexing: false, lastSucceededAt: null, errorCode: null, errorCount: 0 } });
    const continuation = await post("/read", { workspaceId, sessionId: "session-first", limit: 1, cursor: page.nextCursor }, userHeaders);
    expect(continuation.status).toBe(200); expect((await continuation.json()).segments).toEqual(next.segments);
    expect((await searchHttp(server.httpServer, "/api/search/read", { method: "POST", body: { workspaceId, sessionId: "session-first" } })).status).toBe(401);
    const foreign = await post("/read", { workspaceId: secondWorkspaceId, sessionId: "session-second" }, userHeaders);
    expect(foreign.status).toBe(404); expect(await foreign.json()).toEqual({ error: { code: "search_scope_unavailable" } });
    expect(fake.requests).toHaveLength(requests);
    expect(runtimeFactory.createPersistent).not.toHaveBeenCalled(); expect(runtimeFactory.openPersistent).not.toHaveBeenCalled();
  });

  it("isolates real lexical/vector candidates, duplicate session IDs, counts and cached reads for disjoint users", async () => {
    const alice = await f.login("alice"); const bob = await f.login("bob"); const empty = await f.login("empty");
    const second = workspaces.listRegistrations().find(({ id }) => id === secondWorkspaceId)!;
    await writeFile(path.join(scopedSessionStorePath(second, agent), "second.jsonl"), searchJsonl([
      searchSessionHeader(second.path, { id: "session-first" }), searchUserEntry("other", null, "Distinct second workspace decision evidence"),
    ]));
    await refresh();
    const global = await post("", { query: "evidence", rerank: false });
    expect(global.status).toBe(200); expect((await global.json()).results).toHaveLength(2);
    for (const [headers, own, foreign, chunks] of [[alice, workspaceId, secondWorkspaceId, 2], [bob, secondWorkspaceId, workspaceId, 1]] as const) {
      const response = await post("", { query: "evidence", rerank: false }, headers);
      expect(response.status).toBe(200); const result = await response.json();
      expect(result.mode).toBe("hybrid"); expect(result.results).toMatchObject([{ workspaceId: own, sessionId: "session-first" }]);
      expect(result.results).toHaveLength(1); expect(JSON.stringify(result)).not.toContain(foreign);
      const scoped = await f.http("/api/search/status", { headers });
      expect(await scoped.json()).toMatchObject({ counts: { documents: 1, chunks }, indexer: null, lastSucceededAt: null, errorCode: null });
      const read = await post("/read", { workspaceId: own, sessionId: "session-first" }, headers);
      expect(read.status).toBe(200); expect((await read.json()).workspaceId).toBe(own);
      const before = fake.requests.length;
      const denied = await post("", { query: "evidence", workspaceId: foreign }, headers);
      expect(denied.status).toBe(404); expect(await denied.json()).toEqual({ error: { code: "search_scope_unavailable" } });
      expect((await post("/read", { workspaceId: foreign, sessionId: "session-first" }, headers)).status).toBe(404);
      expect(fake.requests).toHaveLength(before);
      expect((await post("/refresh", { workspaceId: own }, headers)).status).toBe(403);
      expect((await post("/rebuild", {}, { ...headers, "X-User": "admin", "X-Role": "admin" })).status).toBe(403);
    }
    const before = fake.requests.length;
    const cache = vi.spyOn(PostgresSearchRetrieval.prototype, "retrieve");
    const counts = vi.spyOn(PostgresSearchRetrieval.prototype, "readCounts");
    const reads = vi.spyOn(search, "read");
    const noResults = await post("", { query: "evidence" }, empty);
    expect(noResults.status).toBe(200); expect((await noResults.json()).results).toEqual([]);
    expect(await (await f.http("/api/search/status", { headers: empty })).json()).toMatchObject({ counts: { documents: 0, chunks: 0 }, indexer: null });
    expect((await post("/read", { workspaceId, sessionId: "session-first" }, empty)).status).toBe(404);
    expect(fake.requests).toHaveLength(before);
    expect(cache).not.toHaveBeenCalled(); expect(counts).not.toHaveBeenCalled(); expect(reads).not.toHaveBeenCalled();
    cache.mockRestore(); counts.mockRestore(); reads.mockRestore();
    fake.state.handler = (_request, response) => { response.writeHead(503).end("synthetic unavailable"); };
    try {
      for (const [headers, own] of [[alice, workspaceId], [bob, secondWorkspaceId]] as const) {
        const local = await (await post("", { query: "evidence", rerank: false }, headers)).json();
        expect(local).toMatchObject({ mode: "lexical", warnings: ["search_embedding_unavailable"], results: [{ workspaceId: own }] });
        expect(local.results).toHaveLength(1);
      }
    } finally { fake.state.handler = undefined; }
  });

  it("passes only scoped real pgvector excerpts to the pinned Pi reranker and suppresses a revoked provider completion", async () => {
    const second = workspaces.listRegistrations().find(({ id }) => id === secondWorkspaceId)!;
    await appendFile(path.join(scopedSessionStorePath(second, agent), "second.jsonl"), searchJsonl([
      searchAssistantEntry("other-assistant", "other", [{ type: "text", text: "Foreign second provider evidence" }]),
    ]));
    await refresh(); await server.shutdown();
    const faux = fauxProvider({ provider: "openai", api: "openai-responses", tokensPerSecond: 100_000 });
    const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null,
      modelsStorePath: path.join(root, "rerank-models.json"), refreshOnCreate: false });
    runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false }); await runtime.getAvailable();
    await start({ runtime, globalDefaults: { defaultProvider: "openai", defaultModel: faux.getModel().id } });
    await vi.waitFor(async () => expect((await status()).state).toBe("ready"));
    const alice = await f.login("alice"); const bob = await f.login("bob"); const empty = await f.login("empty");
    for (const [headers, own, expected, forbidden] of [[alice, workspaceId, "Durable saved assistant evidence", "Foreign second provider evidence"],
      [bob, secondWorkspaceId, "Foreign second provider evidence", "Durable saved assistant evidence"]] as const) {
      faux.setResponses([(context) => {
        const user = context.messages.find((message) => message.role === "user");
        const text = typeof user?.content === "string" ? user.content : JSON.stringify(user?.content);
        expect(text).toContain(expected); expect(text).not.toContain(forbidden);
        expect(text).not.toMatch(/argon2|csrfToken|passwordHash|Cookie/u);
        const input = JSON.parse(text) as { candidates: Array<{ id: string }> };
        expect(input.candidates.length).toBeGreaterThanOrEqual(2);
        return fauxAssistantMessage(JSON.stringify(input.candidates.map(({ id }) => id).reverse()));
      }]);
      const response = await post("", { query: "evidence" }, headers); expect(response.status).toBe(200);
      const result = await response.json(); expect(result.rerank).toEqual({ requested: true, applied: true, reason: "applied" });
      expect(result.results).toMatchObject([{ workspaceId: own }]); expect(result.results).toHaveLength(1);
    }
    const before = faux.state.callCount;
    expect((await (await post("", { query: "evidence" }, empty)).json()).results).toEqual([]);
    expect(faux.state.callCount).toBe(before);
    let entered!: () => void; let release!: () => void;
    const dispatched = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    faux.setResponses([async (context) => {
      const text = context.messages.find((message) => message.role === "user")!.content as string;
      expect(text).not.toContain("Foreign second provider evidence"); entered(); await wait;
      const input = JSON.parse(text) as { candidates: Array<{ id: string }> };
      return fauxAssistantMessage(JSON.stringify(input.candidates.map(({ id }) => id)));
    }]);
    const pending = post("", { query: "evidence" }, alice);
    try {
      await dispatched; f.memberships.replace(workspaceId, []); f.memberships.replace(workspaceId, ["member-alice"]);
    } finally { release(); }
    const denied = await pending; expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: { code: "access_changed" } });
    expect(faux.state.callCount).toBe(before + 1);
    expect((await post("", { query: "evidence", rerank: false }, bob)).status).toBe(200);

    // Pause after genuine SQL candidate retrieval but before Pi dispatch: a new
    // authorization generation must prevent even scoped excerpts reaching Pi.
    let retrieved!: () => void; let resume!: () => void;
    const candidatesReady = new Promise<void>((resolve) => { retrieved = resolve; });
    const candidateWait = new Promise<void>((resolve) => { resume = resolve; });
    const original = PostgresSearchRetrieval.prototype.retrieve;
    const retrieval = vi.spyOn(PostgresSearchRetrieval.prototype, "retrieve").mockImplementationOnce(async function (this: PostgresSearchRetrieval, ...args) {
      const candidates = await original.apply(this, args); retrieved(); await candidateWait; return candidates;
    });
    const beforeDispatch = faux.state.callCount;
    const undispatched = post("", { query: "evidence" }, alice);
    try {
      await candidatesReady; f.memberships.replace(workspaceId, []); f.memberships.replace(workspaceId, ["member-alice"]);
    } finally { resume(); }
    const suppressed = await undispatched; retrieval.mockRestore();
    expect(suppressed.status).toBe(403); expect(await suppressed.json()).toEqual({ error: { code: "access_changed" } });
    expect(faux.state.callCount).toBe(beforeDispatch);
  });

  it("reauthorizes cached cursors after revocation instead of treating a cursor as a grant", async () => {
    const alice = await f.login("alice"); const bob = await f.login("bob");
    const first = await (await post("/read", { workspaceId, sessionId: "session-first", limit: 1 }, alice)).json();
    expect(first.nextCursor).toEqual(expect.any(String));
    const input = { workspaceId, sessionId: "session-first", cursor: first.nextCursor, limit: 1 };
    expect((await post("/read", input, bob)).status).toBe(404);
    f.memberships.replace(workspaceId, []);
    const denied = await post("/read", input, alice); expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual({ error: { code: "search_scope_unavailable" } });
    expect((await (await post("", { query: "evidence" }, alice)).json()).results).toEqual([]);
    f.memberships.replace(workspaceId, ["member-alice"]);
    const accepted = await post("/read", input, alice); expect(accepted.status).toBe(200);
    expect((await accepted.json()).segments).toMatchObject([{ entryId: "a1", text: "Durable saved assistant evidence" }]);
  });

  it.each(["search", "read", "status"] as const)("suppresses a real completed %s response after revoke/regrant, while fresh authorized requests succeed", async (action) => {
    const alice = await f.login("alice"); const bob = await f.login("bob");
    let entered!: () => void; let release!: () => void;
    const completed = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const pause = async <T,>(result: Promise<T>): Promise<T> => { const value = await result; entered(); await wait; return value; };
    if (action === "search") {
      const original = search.search.bind(search); vi.spyOn(search, "search").mockImplementationOnce((...args) => pause(original(...args)));
    } else if (action === "read") {
      const original = search.read.bind(search); vi.spyOn(search, "read").mockImplementationOnce((...args) => pause(original(...args)));
    } else {
      const original = search.status.bind(search); vi.spyOn(search, "status").mockImplementationOnce((...args) => pause(original(...args)));
    }
    const request = () => action === "status" ? f.http("/api/search/status", { headers: alice }) :
      post(action === "read" ? "/read" : "", action === "read" ? { workspaceId, sessionId: "session-first" } : { query: "evidence", rerank: false }, alice);
    const pending = request();
    try {
      await completed;
      f.memberships.replace(workspaceId, []); f.memberships.replace(workspaceId, ["member-alice"]);
    } finally { release(); }
    const rejected = await pending; expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({ error: { code: "access_changed" } });
    expect((await request()).status).toBe(200);
    const peer = await post("", { query: "evidence", rerank: false }, bob);
    expect(peer.status).toBe(200); expect((await peer.json()).results).toMatchObject([{ workspaceId: secondWorkspaceId }]);
  });

  it("suppresses completed real search bytes after logout without poisoning another device", async () => {
    const alice = await f.login("alice"); const otherDevice = await f.login("alice");
    let entered!: () => void; let release!: () => void;
    const completed = new Promise<void>((resolve) => { entered = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const original = search.search.bind(search);
    vi.spyOn(search, "search").mockImplementationOnce(async (...args) => { const result = await original(...args); entered(); await wait; return result; });
    const pending = post("", { query: "evidence" }, alice);
    try {
      await completed; expect((await f.http("/api/auth/logout", { method: "POST", headers: alice })).status).toBe(204);
    } finally { release(); }
    const response = await pending; expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: "authentication_required" } });
    const surviving = await post("", { query: "evidence" }, otherDevice);
    expect(surviving.status).toBe(200); expect((await surviving.json()).results).toMatchObject([{ workspaceId }]);
  });

  it("reads retained cache with an unavailable directory/provider and never calls source workspace summary or tool-authority resolution", async () => {
    const workspace = workspaces.listRegistrations().find(({ id }) => id === workspaceId)!;
    await rename(workspace.path, `${workspace.path}-offline`);
    const summaries = vi.spyOn(workspaces, "list").mockImplementation(() => { throw new Error("Unexpected source availability probe"); });
    const usable = vi.spyOn(workspaces, "requireUsable").mockImplementation(async () => { throw new Error("Source sandbox policy unavailable"); });
    fake.state.handler = (_request, response) => { response.writeHead(503).end("private provider diagnostic"); };
    const requests = fake.requests.length;
    const page = await search.read({ workspaceId, sessionId: "session-first", aroundEntryId: "a1" });
    expect(page.segments.map(({ entryId }) => entryId)).toEqual(["u1", "a1"]);
    expect(page).toMatchObject({ aroundEntryId: "a1", precedingContextReduced: false, cached: true });
    expect(summaries).not.toHaveBeenCalled(); expect(usable).not.toHaveBeenCalled(); expect(fake.requests).toHaveLength(requests);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it("filters removed registrations immediately, even before the retained PostgreSQL cache is pruned", async () => {
    const first = await search.read({ workspaceId, sessionId: "session-first", limit: 1 });
    workspaces.delete(workspaceId);
    expect((await pool.query("SELECT count(*)::integer AS count FROM search_documents WHERE session_id = 'session-first'")).rows[0]?.count).toBe(1);
    await expect(search.read({ workspaceId, sessionId: "session-first", cursor: first.nextCursor! })).rejects.toThrow("search_scope_unavailable");
    expect(await readFile(file, "utf8")).toContain("Durable saved assistant evidence");
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it("preserves stale cursor errors through the service after a normal indexing publication", async () => {
    const first = await search.read({ workspaceId, sessionId: "session-first", limit: 1 });
    await appendFile(file, searchJsonl([searchUserEntry("u2", "a1", "New read evidence")])); await refresh("/refresh", { workspaceId });
    await expect(search.read({ workspaceId, sessionId: "session-first", cursor: first.nextCursor! })).rejects.toThrow("conversation_cursor_stale");
    const page = await search.read({ workspaceId, sessionId: "session-first", aroundEntryId: "u2" });
    expect(page.generation).toBe("2"); expect(page.segments.map(({ entryId }) => entryId)).toEqual(["u1", "a1", "u2"]);
    expect(page.freshness.state).toBe("ready");
  });

  it("isolates read database failures from chat readiness and recovers without recreating the service", async () => {
    await pool.query("ALTER TABLE search_documents RENAME TO search_documents_offline");
    try {
      await expect(search.read({ workspaceId, sessionId: "session-first" })).rejects.toThrow("search_database_unavailable");
      expect(search.freshness()).toMatchObject({ state: "unavailable", errorCode: "search_database_unavailable" });
      expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ready: true });
    } finally { await pool.query("ALTER TABLE search_documents_offline RENAME TO search_documents"); }
    const recovered = await search.read({ workspaceId, sessionId: "session-first" });
    expect(recovered.freshness).toMatchObject({ state: "ready", errorCode: null });
    expect(recovered.segments[1]?.text).toBe("Durable saved assistant evidence");
  });

  it("shutdown cancels a read waiting on a database lock without waiting for its native deadline", async () => {
    const locker = await pool.connect();
    try {
      await locker.query("BEGIN"); await locker.query("LOCK TABLE search_chunks IN ACCESS EXCLUSIVE MODE");
      const pending = expect(search.read({ workspaceId, sessionId: "session-first" })).rejects.toThrow("search_cancelled");
      await vi.waitFor(async () => {
        const waiting = await pool.query("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%coverage.last_ordinal%'");
        expect(waiting.rows[0]?.count).toBeGreaterThan(0);
      });
      await server.shutdown(); await pending;
      expect(search.capability().state).toBe("closed");
    } finally { await locker.query("ROLLBACK"); locker.release(); }
  });

  it("refresh skips unchanged documents, updates incremental input and rebuild forces rereading while reusing vectors", async () => {
    const embeds = () => fake.requests.filter((r) => r.path === "/api/embed"); const initial = embeds().length;
    await refresh(); expect(embeds()).toHaveLength(initial);
    await appendFile(file, searchJsonl([searchUserEntry("u2", "a1", "New refresh evidence")]));
    await refresh("/refresh", { workspaceId }); expect(embeds()).toHaveLength(initial + 1);
    expect(embeds().at(-1)?.body?.input).toEqual(["User message:\nNew refresh evidence"]);
    await refresh("/rebuild"); expect(embeds()).toHaveLength(initial + 1);
    expect((await status()).indexer?.progress.published).toBe(2);
    expect((await pool.query("SELECT generation::text FROM search_documents WHERE session_id='session-first'")).rows[0]?.generation).toBe("3");
  });
  it("restart with a missing store/provider still serves cached lexical results and honest worker freshness/errors", async () => {
    const old = await status(); await server.shutdown();
    const store = path.dirname(file); await rename(store, `${store}-missing`);
    fake.state.handler = (_request, response) => { response.writeHead(503).end("private provider diagnostic"); };
    await start();
    await vi.waitFor(async () => expect((await status()).state).toBe("ready")); // compatibility only; no successful pass is required
    const result = await (await post("", { query: "assistant evidence", workspaceId })).json();
    expect(result).toMatchObject({ cached: true, mode: "lexical", warnings: ["search_embedding_unavailable"], results: [{ sessionId: "session-first" }] });
    await vi.waitFor(async () => expect((await status()).indexer?.errorCount).toBeGreaterThan(0));
    const stale = await status(); expect(stale.counts?.documents).toBe(2); expect(stale.lastSucceededAt).toBeNull(); expect(old.lastSucceededAt).not.toBeNull();
  });
  it("successful websocket workspace mutations request writer refresh without waiting on search dependencies", async () => {
    const before = (await status()).indexer?.completedAt;
    expect(await command({ type: "workspace.update", workspaceId, name: "RenamedLexicalEvidence" })).toMatchObject({ type: "workspaces" });
    await vi.waitFor(async () => {
      const value = await status(); expect(value.indexer?.state).toBe("idle"); expect(value.indexer?.completedAt).not.toBe(before);
    });
    fake.state.handler = (_request, response) => { response.writeHead(503).end("private diagnostic"); };
    expect((await (await post("", { query: "RenamedLexicalEvidence", workspaceId })).json()).results[0]?.workspaceName).toBe("RenamedLexicalEvidence");
    expect(await command({ type: "workspace.delete", workspaceId })).toMatchObject({ type: "ack" });
    expect((await (await post("", { query: "assistant evidence" })).json()).results).toEqual([]);
    expect((await fetch(`${base}/api/health`)).status).toBe(200); expect(await readFile(file, "utf8")).toContain("Durable saved assistant evidence");
  });
  it("successful websocket conversation deletion asynchronously prunes its cache through the same worker", async () => {
    expect(await command({ type: "conversation.delete", workspaceId, conversationId: "session-first" })).toMatchObject({ type: "ack" });
    await vi.waitFor(async () => expect((await status()).counts?.documents).toBe(1));
    fake.state.handler = (_request, response) => { response.writeHead(503).end("private diagnostic"); };
    expect((await (await post("", { query: "assistant evidence" })).json()).results).toEqual([]);
  });
  it("shutdown cancels active query/indexing provider IO, closes the pool and preserves cached documents", async () => {
    const before = (await pool.query("SELECT count(*)::integer AS count FROM search_documents")).rows[0]?.count;
    const initial = fake.requests.length;
    fake.state.handler = () => {}; // intentionally leave fresh loopback provider requests unanswered
    const query = post("", { query: "blocked query" });
    expect((await post("/rebuild", {})).status).toBe(202);
    await vi.waitFor(() => expect(fake.requests.slice(initial).filter((r) => r.path === "/api/tags").length).toBeGreaterThanOrEqual(2));
    await server.shutdown();
    const response = await query; expect(response.status).toBe(401); expect(await response.json()).toEqual({ error: { code: "authentication_required" } });
    expect(search.capability().state).toBe("closed");
    expect((await pool.query("SELECT count(*)::integer AS count FROM search_documents")).rows[0]?.count).toBe(before);
    expect(server.isShuttingDown).toBe(true);
  });

  it("schema incompatibility is search-only and manual refresh recovers after explicit administrator migrations", async () => {
    await server.shutdown();
    await pool.query("DROP TABLE search_chunks, search_documents, search_workspaces, search_index_runs, search_schema_migrations CASCADE");
    await start(); await vi.waitFor(async () => expect((await status()).errorCode).toBe("search_schema_incompatible"));
    const failed = await post("", { query: "evidence" }); expect(failed.status).toBe(503); expect(await failed.json()).toEqual({ error: { code: "search_schema_incompatible" } });
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ready: true });
    await migrateSearchDatabase(pool, await loadSearchMigrations()); await refresh();
    expect((await (await post("", { query: "assistant evidence" })).json()).results).toHaveLength(2);
  });
});
