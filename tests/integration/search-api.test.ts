import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/server/config.js";
import { startAuthenticatedSearch } from "../fixtures/authenticated-search.js";
import { SearchQueryError } from "../../src/server/search/errors.js";
import { MAX_SEARCH_RESPONSE_BYTES } from "../../src/server/search/query.js";
import type { SearchServicePort } from "../../src/server/search/service.js";

const cleanup: Array<() => Promise<unknown>> = [];
async function fixture(enabled = true) {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-search-api-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig({ CHATWCA_DATA_DIR: path.join(root, "data"), PI_CODING_AGENT_DIR: path.join(root, "agent"), CHATWCA_SHUTDOWN_GRACE_MS: "100",
    ...(enabled ? { CHATWCA_SEARCH_MODE: "optional", CHATWCA_SEARCH_DATABASE_URL: "postgresql://synthetic:private-credential@127.0.0.1:1/cache" } : {}) });
  const search = {
    start: vi.fn(), capability: vi.fn(() => ({ mode: "optional" as const, state: "ready" as const, available: true, rerankAvailable: false })),
    freshness: vi.fn(() => ({ state: "ready" as const, indexing: false, lastSucceededAt: 123, errorCode: null, errorCount: 0 })),
    status: vi.fn(async () => ({ mode: "optional" as const, state: "ready" as const, available: true, indexing: false, lastSucceededAt: 123,
      errorCode: null, errorCount: 0, counts: { documents: 1, chunks: 2 }, indexer: null })),
    search: vi.fn<SearchServicePort["search"]>(async (request) => ({ cached: true, mode: "lexical", warnings: [], rerank: { requested: request.rerank !== false, applied: false, reason: request.rerank === false ? "not_requested" : "unavailable" }, results: [{ workspaceId: "one", workspaceName: "Synthetic workspace",
      sessionId: "synthetic-session", title: "Synthetic title", modifiedAt: 123, excerpts: [{ entryId: "entry-one", role: "user", timestamp: 123, text: "<script>plain source</script>", truncated: false, indexedAt: 124 }] }] })),
    read: vi.fn<SearchServicePort["read"]>(async () => { throw new Error("Unexpected cached read HTTP call"); }),
    requestRefresh: vi.fn<SearchServicePort["requestRefresh"]>(), close: vi.fn(async () => {}),
  };
  const f = await startAuthenticatedSearch(config, { uuid: () => "one", ...(enabled ? { createSearchService: () => search } : {}) });
  cleanup.push(() => f.server.shutdown());
  f.workspaces.create({ name: "Synthetic workspace", path: f.work, sessionStorage: "workspace", securityProfile: "unrestricted" });
  const post = (route: string, body: unknown, headers: Record<string, string> = {}) => f.http(`/api/search${route}`, { method: "POST", headers, body });
  return { ...f, search, post };
}
afterEach(async () => { for (const action of cleanup.splice(0).reverse()) await action(); });

// Route/error adapter coverage uses a synthetic SearchServicePort; the separate
// search-server suite exercises the same authenticated composition with real pgvector.
describe("authenticated local search HTTP routes", () => {
  it("advertises actual capability, cached grouped results, freshness and forwarded reranking fallback without credentials", async () => {
    const f = await fixture(); const envelope = await (await f.http("/api/config")).json();
    expect(envelope.role).toBe("admin"); const config = envelope.config;
    expect(config.search).toEqual({ mode: "optional", state: "ready", available: true, rerankAvailable: false });
    const response = await f.post("", { query: "synthetic query", workspaceId: "one", limit: 2, rerank: true });
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    const result = await response.json();
    expect(result).toMatchObject({ cached: true, mode: "lexical", freshness: { lastSucceededAt: null, indexing: false, errorCode: null }, rerank: { requested: true, applied: false, reason: "unavailable" },
      results: [{ sessionId: "synthetic-session", excerpts: [{ entryId: "entry-one", text: "<script>plain source</script>" }] }] });
    expect(f.search.search).toHaveBeenCalledWith({ query: "synthetic query", workspaceId: "one", limit: 2, rerank: true }, expect.objectContaining({ signal: expect.any(AbortSignal), scope: { workspaceIds: ["one"], recheck: expect.any(Function) } }));
    expect(JSON.stringify(config) + JSON.stringify(result)).not.toMatch(/private-credential|databaseUrl|sourcePath|sourceRevision|ollamaUrl/u);
  });
  it("returns count/progress status without caching it", async () => {
    const f = await fixture(); const response = await f.http("/api/search/status");
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ counts: { documents: 1, chunks: 2 }, lastSucceededAt: 123 });
  });
  it.each(["refresh", "rebuild"])("accepts %s immediately with a coalescible worker request", async (action) => {
    const f = await fixture(); const response = await f.post(`/${action}`, { workspaceId: "one" });
    expect(response.status).toBe(202); expect(await response.json()).toEqual({ accepted: true });
    expect(f.search.requestRefresh).toHaveBeenCalledWith({ workspaceId: "one", rebuild: action === "rebuild" });
  });
  it("All/omitted selections map to null and reranking defaults on with explicit opt-out", async () => {
    const f = await fixture(); await f.post("", { query: "evidence" }); await f.post("/refresh", {});
    expect(f.search.search.mock.calls[0]?.[0]).toEqual({ query: "evidence", workspaceId: null, limit: 10, rerank: true });
    const response = await f.post("", { query: "evidence", rerank: false });
    expect(f.search.search.mock.calls[1]?.[0]).toEqual({ query: "evidence", workspaceId: null, limit: 10, rerank: false });
    expect((await response.json()).rerank).toEqual({ requested: false, applied: false, reason: "not_requested" });
    expect(f.search.requestRefresh).toHaveBeenCalledWith({ workspaceId: null, rebuild: false });
  });
  it("disabled routes/status are useful without constructing optional search dependencies", async () => {
    const f = await fixture(false);
    expect((await (await f.http("/api/config")).json()).config.search).toMatchObject({ mode: "disabled", available: false });
    expect(await (await f.http("/api/search/status")).json()).toMatchObject({ state: "disabled", counts: null });
    for (const route of ["", "/refresh", "/rebuild"]) {
      const response = await f.post(route, route ? {} : { query: "evidence" }); expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: { code: "search_disabled" } });
    }
    expect(f.search.search).not.toHaveBeenCalled();
  });
  it.each([
    { query: "evidence", sourcePath: "/private" }, { query: "evidence", workspaceId: "../invalid" }, { query: "evidence", limit: null },
    { query: "evidence", limit: 21 }, { query: "evidence", rerank: "yes" }, { query: 42 }, ["evidence"],
  ])("rejects malformed/unknown query fields before search IO (%#)", async (input) => {
    const f = await fixture(); const response = await f.post("", input); expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "search_query_invalid" } }); expect(f.search.search).not.toHaveBeenCalled();
  });
  it("rejects malformed JSON and oversized request bodies with safe errors", async () => {
    const f = await fixture();
    for (const body of ['{"query":"private input"', JSON.stringify({ query: "private input".repeat(4000) })]) {
      const response = await f.http("/api/search", { method: "POST", rawBody: body });
      expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: { code: "search_query_invalid" } });
    }
    expect(f.search.search).not.toHaveBeenCalled();
  });
  it("requires the authenticated exact Origin and per-session CSRF, rejecting spoofed authority/fetch metadata", async () => {
    const f = await fixture(); expect((await f.post("", { query: "evidence" })).status).toBe(200);
    for (const headers of [{ Origin: "https://untrusted.invalid" }, { Origin: "null" }, { Origin: "" },
      { "Sec-Fetch-Site": "cross-site" }, { Host: "untrusted.invalid" }, { "X-CSRF-Token": "" }]) {
      const response = await f.post("/rebuild", {}, headers); expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: { code: "forbidden" } });
    }
    const anonymous = await f.post("", { query: "evidence" }, { Cookie: "", "X-User": "admin" });
    expect(anonymous.status).toBe(401); expect(await anonymous.json()).toEqual({ error: { code: "authentication_required" } });
    expect(f.search.search).toHaveBeenCalledTimes(1); expect(f.search.requestRefresh).not.toHaveBeenCalled();
  });
  it.each([
    ["search_query_invalid", 400], ["search_scope_unavailable", 404], ["search_busy", 429], ["search_timeout", 504],
    ["search_initializing", 503], ["search_schema_incompatible", 503], ["search_database_unavailable", 503],
  ] as const)("maps safe %s to %i without breaking chat health", async (code, status) => {
    const f = await fixture(); f.search.search.mockRejectedValue(new SearchQueryError(code));
    const response = await f.post("", { query: "evidence" }); expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code } }); expect((await f.http("/api/health")).status).toBe(200);
  });
  it("never exposes unexpected dependency diagnostics", async () => {
    const f = await fixture(); f.search.search.mockRejectedValue(new Error("private credential query excerpt"));
    const response = await f.post("", { query: "evidence" }); expect(await response.json()).toEqual({ error: { code: "search_database_unavailable" } });
    f.search.requestRefresh.mockImplementation(() => { throw new SearchQueryError("search_scope_unavailable"); });
    expect((await f.post("/refresh", { workspaceId: "missing" })).status).toBe(404);
  });
  it("accounts for freshness metadata in the hard serialized response cap", async () => {
    const f = await fixture(); const one = (await f.search.search({ query: "evidence" })).results[0]!;
    f.search.search.mockResolvedValue({ cached: true, mode: "lexical", warnings: [], rerank: { requested: true, applied: true, reason: "applied" }, results: Array.from({ length: 20 }, (_, index) => ({ ...one, sessionId: `session-${index}`,
      excerpts: Array.from({ length: 3 }, () => ({ ...one.excerpts[0]!, text: "\u0001".repeat(1200) })) })) });
    const response = await f.post("", { query: "evidence" }); const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_SEARCH_RESPONSE_BYTES); expect(JSON.parse(text).results.length).toBeGreaterThan(0);
  });
  it("request disconnect cancels search IO and shutdown seals search synchronously", async () => {
    const f = await fixture(); let signal: AbortSignal | undefined;
    f.search.search.mockImplementation((_request, options) => {
      signal = options?.signal;
      return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new SearchQueryError("search_cancelled")), { once: true }));
    });
    const controller = new AbortController();
    const result = f.http("/api/search", { method: "POST", body: { query: "evidence" }, signal: controller.signal }).catch(() => null);
    await vi.waitFor(() => expect(signal).toBeDefined()); controller.abort(); await result;
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await f.server.shutdown(); expect(f.search.close).toHaveBeenCalled();
  });
});
