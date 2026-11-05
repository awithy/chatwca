import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { BrowserConversationHistory } from "../../src/server/search/browser-service.js";
import { loadSearchConfig } from "../../src/server/search/config.js";
import { SearchQueryService, type SearchQueryReranker } from "../../src/server/search/query.js";
import { SearchQueryError } from "../../src/server/search/errors.js";
import { SearchService, type SearchServiceResources } from "../../src/server/search/service.js";
import { assembleConversationReadPage, encodeConversationReadCursor } from "../../src/server/search/read-page.js";
import type { ConversationReadRepository } from "../../src/server/search/read-repository.js";
import type { SearchRetrievalRepository } from "../../src/server/search/retrieval.js";
import type { SearchIndexerStatus } from "../../src/server/search/indexer.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";
import { REPOSITORY_SPACE } from "../fixtures/search-repository.js";
import { fakeSearchVector } from "../fixtures/search-ollama.js";
import { searchCandidate } from "../fixtures/search-retrieval.js";
import { READ_DOCUMENT, readChunks } from "../fixtures/search-read.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-browser-search-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  for (const directory of ["work/one", "work/two", "work/open", "data", "pi"]) mkdirSync(path.join(root, directory), { recursive: true });
  const database = openDatabase(path.join(root, "data"), ":memory:");
  cleanups.push(() => database.close());
  const document = accountDocument();
  document.users.push({ id: "member-bob", username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH });
  const accounts = new AccountDirectory(document);
  let now = 1;
  const sessions = new SessionService(accounts, () => now);
  cleanups.push(() => sessions.dispose());
  const admin = sessions.issue("operator"); const alice = sessions.issue("member-alice"); const bob = sessions.issue("member-bob");
  let id = 0;
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [path.join(root, "work")], dataDirectory: path.join(root, "data"), piAgentDirectory: path.join(root, "pi"), readOnlyMounts: [] },
    sandboxAdmission: { admit: async () => {}, admitMount: async () => {} },
  });
  const one = workspaces.create({ name: "One", path: path.join(root, "work/one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(root, "work/two"), securityProfile: "workspace-sandboxed" });
  const open = workspaces.create({ name: "Open", path: path.join(root, "work/open"), securityProfile: "unrestricted" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, ["member-alice"]); memberships.replace(two.id, ["member-bob"]);
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, sandboxReady,
    registry: { get: () => undefined }, history: { resolve: vi.fn() } });
  cleanups.push(() => authorization.dispose());
  const registrations = { list: () => workspaces.list().map((workspace) => workspaces.requireAvailable(workspace.id)) };
  const repository = { retrieve: vi.fn<SearchRetrievalRepository["retrieve"]>(async (request) => ({ lexical: request.scopes.flatMap((scope, index) => [
    searchCandidate(index * 2 + 1, { ...scope, sessionId: "same-id", text: `Private ${scope.workspaceId} alpha` }),
    searchCandidate(index * 2 + 2, { ...scope, sessionId: "same-id", text: `Private ${scope.workspaceId} beta` }),
  ]), vector: [] })) };
  const embeddings = { embedSearchQuery: vi.fn(async () => ({ space: REPOSITORY_SPACE, embedding: fakeSearchVector() })) };
  const rerank = vi.fn<SearchQueryReranker["rerank"]>(async (_query, candidates) => ({ candidates, applied: true, reason: "applied" }));
  const queries = new SearchQueryService({ repository, registrations, embeddings, piAgentDirectory: path.join(root, "pi"), reranker: { rerank } });
  const reads = { read: vi.fn<ConversationReadRepository["read"]>(async (scope, request) => assembleConversationReadPage({
    document: { ...READ_DOCUMENT, workspaceId: scope.workspaceId, sessionId: request.sessionId }, chunks: readChunks([`Private ${scope.workspaceId}`]), hasMore: false,
  }, request)) };
  const privateStatus: SearchIndexerStatus = { state: "unavailable", pending: true, workspaceId: two.id, startedAt: 1, completedAt: 2, lastSucceededAt: 2,
    progress: { workspaces: 999, discovered: 999, published: 0, unchanged: 0, failed: 999, deleted: 0, removedWorkspaces: 0 }, errorCount: 9,
    errors: [{ workspaceId: two.id, code: "search_source_changed" }] };
  const indexer = { status: vi.fn(() => privateStatus), requestRefresh: vi.fn(), close: async () => {} };
  const readCounts = vi.fn<SearchServiceResources["readCounts"]>(async (scopes) => ({ documents: scopes.length, chunks: scopes.length * 2 }));
  const service = new SearchService({ config: loadSearchConfig({ CHATWCA_SEARCH_MODE: "optional", CHATWCA_SEARCH_DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/search" }),
    registrations, piAgentDirectory: path.join(root, "pi"), createResources: () => ({ indexer, queries, reads, readCounts, checkSchema: async () => {}, close: async () => { queries.close(); } }) });
  cleanups.push(() => service.close());
  service.start(); await vi.waitFor(() => expect(service.freshness(one.id).state).toBe("ready"));
  const browser = new BrowserConversationHistory(service, authorization);
  return { one, two, open, memberships, sessions, alice, bob, admin, authorization, sandboxReady, workspaces,
    service, browser, repository, embeddings, rerank, reads, readCounts, indexer, expire: () => { now += SESSION_LIFETIME_MS; } };
}

describe("browser history server-owned authorization", () => {
  it("limits lexical/vector retrieval and reranking for disjoint users, including duplicate session IDs", async () => {
    const f = await fixture();
    for (const [session, workspace] of [[f.alice, f.one], [f.bob, f.two]] as const) {
      const result = await f.browser.search(session.session.id, { query: "Private" });
      result.recheck();
      expect(result.response.results.map((group) => group.workspaceId)).toEqual([workspace.id]);
      expect(f.repository.retrieve.mock.calls.at(-1)?.[0].scopes.map((scope) => scope.workspaceId)).toEqual([workspace.id]);
      expect(f.rerank.mock.calls.at(-1)?.[1].every((candidate) => candidate.workspaceId === workspace.id)).toBe(true);
      expect(f.rerank.mock.calls.at(-1)?.[2]?.recheck).toBeTypeOf("function");
      expect(JSON.stringify(result.response.freshness)).not.toMatch(/999|workspace-|unavailable/u);
    }
    const admin = await f.browser.search(f.admin.session.id, { query: "Private" });
    expect(admin.response.results.map((group) => group.workspaceId).sort()).toEqual([f.one.id, f.two.id, f.open.id]);
  });

  it("returns no results/counts with no grants, without database/provider or global diagnostic IO", async () => {
    const f = await fixture(); f.memberships.replace(f.one.id, []);
    const result = await f.browser.search(f.alice.session.id, { query: "Private" });
    expect(result.response.results).toEqual([]);
    expect(f.embeddings.embedSearchQuery).not.toHaveBeenCalled(); expect(f.repository.retrieve).not.toHaveBeenCalled(); expect(f.rerank).not.toHaveBeenCalled();
    const status = await f.browser.status(f.alice.session.id);
    expect(status.response).toMatchObject({ counts: { documents: 0, chunks: 0 }, indexer: null, errorCount: 0 });
    expect(f.readCounts).not.toHaveBeenCalled(); expect(f.indexer.status).not.toHaveBeenCalled();
    f.memberships.replace(f.one.id, ["member-alice"]);
    expect(() => result.recheck()).toThrow(expect.objectContaining({ code: "access_changed" }));
  });

  it("rejects foreign filters and injected client scopes before cache/provider IO", async () => {
    const f = await fixture();
    for (const workspaceId of [f.two.id, f.open.id, "missing"]) {
      await expect(f.browser.search(f.alice.session.id, { query: "Private", workspaceId })).rejects.toThrow("search_scope_unavailable");
      await expect(f.browser.read(f.alice.session.id, { workspaceId, sessionId: "same-id" })).rejects.toThrow("search_scope_unavailable");
    }
    await expect(f.browser.search(f.alice.session.id, { query: "Private", scope: { workspaceIds: [f.two.id] } } as never)).rejects.toThrow("search_query_invalid");
    expect(f.repository.retrieve).not.toHaveBeenCalled(); expect(f.reads.read).not.toHaveBeenCalled(); expect(f.embeddings.embedSearchQuery).not.toHaveBeenCalled();
  });

  it("accepts no raw token or client-selected principal as a session handle", async () => {
    const f = await fixture();
    for (const handle of ["missing", f.admin.token, { id: "operator", role: "admin" }]) {
      await expect(f.browser.search(handle as string, { query: "Private" })).rejects.toThrow(expect.objectContaining({ code: "authentication_required" }));
    }
    expect(f.embeddings.embedSearchQuery).not.toHaveBeenCalled();
  });

  it("limits counts and removes global status while preserving admin diagnostics", async () => {
    const f = await fixture();
    const status = await f.browser.status(f.alice.session.id);
    expect(status.response).toMatchObject({ counts: { documents: 1, chunks: 2 }, indexer: null, errorCount: 0, errorCode: null, lastSucceededAt: null, state: "ready" });
    expect(f.readCounts.mock.calls[0]?.[0].map((scope) => scope.workspaceId)).toEqual([f.one.id]);
    expect(f.indexer.status).not.toHaveBeenCalled();
    const admin = await f.browser.status(f.admin.session.id);
    expect(admin.response).toMatchObject({ counts: { documents: 3, chunks: 6 }, indexer: { progress: { workspaces: 999 } } });
  });

  it("reauthorizes cached reads and cursors for every request", async () => {
    const f = await fixture();
    const own = await f.browser.read(f.alice.session.id, { workspaceId: f.one.id, sessionId: "same-id" });
    expect(own.response).toMatchObject({ workspaceId: f.one.id, sessionId: "same-id", freshness: { errorCount: 0, lastSucceededAt: null } });
    own.recheck();
    const cursor = encodeConversationReadCursor({ version: 1, workspaceId: f.one.id, sessionId: "same-id",
      documentId: READ_DOCUMENT.documentId, generation: READ_DOCUMENT.generation, ordinal: 0, entryId: "entry-1", byteOffset: 0 });
    f.memberships.replace(f.one.id, []);
    await expect(f.browser.read(f.alice.session.id, { workspaceId: f.one.id, sessionId: "same-id", cursor })).rejects.toThrow("search_scope_unavailable");
    expect(f.reads.read).toHaveBeenCalledTimes(1);
    expect(() => own.recheck()).toThrow(expect.objectContaining({ code: "access_changed" }));
  });

  it.each(["embedding", "retrieval", "rerank", "read", "counts"] as const)("suppresses revoke/regrant while waiting for %s", async (stage) => {
    const f = await fixture(); const gate = deferred(); const entered = deferred();
    const delay = async () => { entered.resolve(); await gate.promise; };
    if (stage === "embedding") {
      f.embeddings.embedSearchQuery.mockImplementationOnce(async () => { await delay(); return { space: REPOSITORY_SPACE, embedding: fakeSearchVector() }; });
    } else if (stage === "retrieval") {
      const original = f.repository.retrieve.getMockImplementation()!;
      f.repository.retrieve.mockImplementationOnce(async (...args) => { await delay(); return original(...args); });
    } else if (stage === "rerank") {
      f.rerank.mockImplementationOnce(async (_query, candidates) => { await delay(); return { candidates, applied: true, reason: "applied" }; });
    } else if (stage === "read") {
      const original = f.reads.read.getMockImplementation()!;
      f.reads.read.mockImplementationOnce(async (...args) => { await delay(); return original(...args); });
    } else f.readCounts.mockImplementationOnce(async () => { await delay(); return { documents: 1, chunks: 2 }; });
    const pending = (stage === "read" ? f.browser.read(f.alice.session.id, { workspaceId: f.one.id, sessionId: "same-id" }) :
      stage === "counts" ? f.browser.status(f.alice.session.id) : f.browser.search(f.alice.session.id, { query: "Private" })).catch((error: unknown) => error);
    await entered.promise;
    f.memberships.replace(f.one.id, []); f.memberships.replace(f.one.id, ["member-alice"]);
    gate.resolve();
    expect(await pending).toMatchObject({ code: "access_changed" });
    if (stage === "embedding") expect(f.repository.retrieve).not.toHaveBeenCalled();
    if (stage === "embedding" || stage === "retrieval") expect(f.rerank).not.toHaveBeenCalled();
    if (stage === "counts") expect(f.indexer.status).not.toHaveBeenCalled();
  });

  it.each(["logout", "expiry", "outage", "policy"] as const)("invalidates completion and final delivery after %s", async (change) => {
    const f = await fixture();
    const first = await f.browser.search(f.alice.session.id, { query: "Private" });
    const gate = deferred(); const entered = deferred();
    f.rerank.mockImplementationOnce(async (_query, candidates) => { entered.resolve(); await gate.promise; return { candidates, applied: true, reason: "applied" }; });
    const pending = f.browser.search(f.alice.session.id, { query: "Private" }).catch((error: unknown) => error);
    await entered.promise;
    if (change === "logout") f.sessions.logout(f.alice.token);
    if (change === "expiry") f.expire();
    if (change === "outage") f.sandboxReady.mockReturnValue(false);
    if (change === "policy") f.workspaces.update(f.one.id, { name: "Changed policy fingerprint" });
    gate.resolve();
    const code = change === "logout" || change === "expiry" ? "authentication_required" : "access_changed";
    expect(await pending).toMatchObject({ code });
    expect(() => first.recheck()).toThrow(expect.objectContaining({ code }));
  });

  it("rejects foreign repository candidates before reranking", async () => {
    const f = await fixture();
    f.repository.retrieve.mockResolvedValueOnce({ lexical: [searchCandidate(1, { workspaceId: f.two.id })], vector: [] });
    await expect(f.browser.search(f.alice.session.id, { query: "Private" })).rejects.toThrow("search_scope_unavailable");
    expect(f.rerank).not.toHaveBeenCalled();
  });

  it("rejects stale source revisions before reranking", async () => {
    const f = await fixture();
    f.repository.retrieve.mockResolvedValueOnce({ lexical: [searchCandidate(1, { workspaceId: f.one.id, sourceRevision: "0".repeat(64) })], vector: [] });
    await expect(f.browser.search(f.alice.session.id, { query: "Private" })).rejects.toThrow("search_scope_unavailable");
    expect(f.rerank).not.toHaveBeenCalled();
  });

  it("rejects a reranker that introduces unsubmitted objects", async () => {
    const f = await fixture();
    f.rerank.mockResolvedValueOnce({ candidates: [searchCandidate(99, { workspaceId: f.two.id })], applied: true, reason: "applied" });
    await expect(f.browser.search(f.alice.session.id, { query: "Private" })).rejects.toThrow("search_scope_unavailable");
  });

  it("rejects mismatched cached-read identities", async () => {
    const f = await fixture();
    const foreign = assembleConversationReadPage({ document: { ...READ_DOCUMENT, workspaceId: f.two.id, sessionId: "same-id" },
      chunks: readChunks(["Foreign cached text"]), hasMore: false }, { workspaceId: f.two.id, sessionId: "same-id" });
    f.reads.read.mockResolvedValueOnce(foreign);
    await expect(f.browser.read(f.alice.session.id, { workspaceId: f.one.id, sessionId: "same-id" })).rejects.toThrow("search_scope_unavailable");
  });

  it("handles an explicit authorized filter, reranking opt-out, and count failures without corpus diagnostics", async () => {
    const f = await fixture();
    const result = await f.browser.search(f.admin.session.id, { query: "Private", workspaceId: f.two.id, rerank: false });
    expect(result.response.results.map((group) => group.workspaceId)).toEqual([f.two.id]);
    expect(f.repository.retrieve.mock.calls[0]?.[0].scopes.map((scope) => scope.workspaceId)).toEqual([f.two.id]);
    expect(f.rerank).not.toHaveBeenCalled();
    f.readCounts.mockRejectedValueOnce(new Error("private database diagnostic"));
    const status = await f.browser.status(f.alice.session.id);
    expect(status.response).toMatchObject({ state: "unavailable", counts: null, indexer: null, errorCode: "search_database_unavailable", errorCount: 0 });
    expect(JSON.stringify(status.response)).not.toMatch(/private|999/u);
    expect(f.indexer.status).not.toHaveBeenCalled();
  });

  it("does not disguise revoked failed IO as a database failure", async () => {
    const f = await fixture();
    f.repository.retrieve.mockImplementationOnce(async () => { f.memberships.replace(f.one.id, []); throw new Error("private database diagnostic"); });
    await expect(f.browser.search(f.alice.session.id, { query: "Private" })).rejects.toThrow(expect.objectContaining({ code: "access_changed" }));
    expect(f.service.freshness(f.one.id).state).toBe("ready");
    expect(f.rerank).not.toHaveBeenCalled();
  });

  it("uses current authorization on every call, not the most recent browser scope", async () => {
    const f = await fixture();
    f.memberships.replace(f.one.id, []); f.memberships.replace(f.two.id, ["member-alice", "member-bob"]);
    const result = await f.browser.search(f.alice.session.id, { query: "Private" });
    expect(result.response.results.map((group) => group.workspaceId)).toEqual([f.two.id]);
    expect(f.repository.retrieve.mock.calls[0]?.[0].scopes.map((scope) => scope.workspaceId)).toEqual([f.two.id]);
  });

  it("keeps cancellation and native scoped failures intact", async () => {
    const f = await fixture(); const controller = new AbortController(); controller.abort();
    await expect(f.browser.search(f.alice.session.id, { query: "Private" }, { signal: controller.signal })).rejects.toThrow("search_cancelled");
    f.repository.retrieve.mockRejectedValueOnce(new SearchQueryError("search_timeout"));
    await expect(f.browser.search(f.alice.session.id, { query: "Private" })).rejects.toThrow("search_timeout");
  });
});
