import { describe, expect, it, vi } from "vitest";
import type { SearchFreshness } from "../../src/shared/search.js";
import { SearchEmbeddingError } from "../../src/server/search/errors.js";
import { SearchQueryService, type SearchQueryReranker, type SearchQueryResponse } from "../../src/server/search/query.js";
import { assembleConversationReadPage } from "../../src/server/search/read-page.js";
import type { SearchRetrievalRepository } from "../../src/server/search/retrieval.js";
import { WorkspaceConversationHistory, type ConversationHistoryService } from "../../src/server/search/workspace-service.js";
import { READ_DOCUMENT, READ_IDENTITY, readChunks } from "../fixtures/search-read.js";
import { searchCandidate } from "../fixtures/search-retrieval.js";

const globalFreshness: SearchFreshness = { state: "ready", indexing: true, lastSucceededAt: 987654, errorCode: "search_source_changed", errorCount: 42 };
const scopedFreshness: SearchFreshness = { state: "ready", indexing: false, lastSucceededAt: null, errorCode: null, errorCount: 0 };
const response: SearchQueryResponse = { cached: true, mode: "lexical", warnings: [], results: [], rerank: { requested: true, applied: false, reason: "too_few_candidates" } };
const page = assembleConversationReadPage({ document: READ_DOCUMENT, chunks: readChunks(), hasMore: false }, { ...READ_IDENTITY, limit: 1 });
function fixture(workspaceId = READ_IDENTITY.workspaceId) {
  const service = {
    search: vi.fn<ConversationHistoryService["search"]>(async () => response),
    read: vi.fn<ConversationHistoryService["read"]>(async () => ({ ...page, freshness: globalFreshness })),
    freshness: vi.fn<ConversationHistoryService["freshness"]>(() => globalFreshness),
  };
  return { service, history: new WorkspaceConversationHistory(service, workspaceId) };
}

describe("runtime workspace-bound history", () => {
  it.each([undefined, null, "", "../private", "other\n", "a".repeat(257)])("requires an exact parent-selected workspace ID (%#)", (workspaceId) => {
    const { service } = fixture();
    expect(() => new WorkspaceConversationHistory(service, workspaceId as string)).toThrow("search_scope_unavailable");
    expect(service.search).not.toHaveBeenCalled(); expect(service.read).not.toHaveBeenCalled();
  });

  it("uses the captured scope on every search, independent of account-like input or request mutation", async () => {
    const { service, history } = fixture();
    const input = { query: "earlier decision", limit: 5 };
    const signal = new AbortController().signal;
    const pending = history.search(input, { signal }); input.query = "changed after admission";
    await pending;
    await history.search({ query: "same workspace", workspaceId: READ_IDENTITY.workspaceId, rerank: false });
    expect(service.search.mock.calls).toEqual([
      [{ query: "earlier decision", workspaceId: READ_IDENTITY.workspaceId, limit: 5, rerank: true }, { signal }],
      [{ query: "same workspace", workspaceId: READ_IDENTITY.workspaceId, limit: 10, rerank: false }, {}],
    ]);
    await expect(history.search({ query: "evidence", userId: "admin" } as never)).rejects.toThrow("search_query_invalid");
    expect(service.search).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(history)).toBe("{}");
  });

  it("rejects foreign workspace search and read before any service IO, including valid cursors", async () => {
    const { service, history } = fixture("other-workspace");
    await expect(history.search({ query: "evidence", workspaceId: READ_IDENTITY.workspaceId })).rejects.toThrow("search_scope_unavailable");
    await expect(history.read(READ_IDENTITY)).rejects.toThrow("search_scope_unavailable");
    expect(page.nextCursor).not.toBeNull();
    await expect(history.read({ ...READ_IDENTITY, cursor: page.nextCursor! })).rejects.toThrow("search_scope_unavailable");
    expect(service.search).not.toHaveBeenCalled(); expect(service.read).not.toHaveBeenCalled(); expect(service.freshness).not.toHaveBeenCalled();
  });

  it("never accepts missing read scope or an injected scope array as global authority", async () => {
    const { service, history } = fixture();
    await expect(history.read({ sessionId: READ_IDENTITY.sessionId } as never)).rejects.toThrow("search_query_invalid");
    await expect(history.search({ query: "evidence", workspaceIds: [READ_IDENTITY.workspaceId, "other"] } as never)).rejects.toThrow("search_query_invalid");
    expect(service.search).not.toHaveBeenCalled(); expect(service.read).not.toHaveBeenCalled();
  });

  it("forwards exact read identity, cursor and internal budget but replaces aggregate freshness", async () => {
    const { service, history } = fixture();
    const request = { ...READ_IDENTITY, cursor: page.nextCursor!, limit: 1 };
    const options = { signal: new AbortController().signal, maximumPageBytes: 22 * 1024 };
    const result = await history.read(request, options);
    expect(service.read).toHaveBeenCalledWith(request, options);
    expect(result).toEqual({ ...page, freshness: scopedFreshness });
    expect(service.freshness).toHaveBeenCalledWith(READ_IDENTITY.workspaceId);
    expect(history.freshness()).toEqual(scopedFreshness);
    expect(globalFreshness).toMatchObject({ errorCount: 42, indexing: true, lastSucceededAt: 987654 });
  });

  it("rejects out-of-scope dependency results rather than relaying their text or metadata", async () => {
    const { service, history } = fixture();
    service.search.mockResolvedValue({ ...response, results: [{ workspaceId: "foreign", workspaceName: "Private name", sessionId: "same", title: "Private title", modifiedAt: 1, excerpts: [] }] });
    await expect(history.search({ query: "evidence" })).rejects.toThrow("search_scope_unavailable");
    service.read.mockResolvedValue({ ...page, workspaceId: "foreign", freshness: globalFreshness });
    await expect(history.read(READ_IDENTITY)).rejects.toThrow("search_scope_unavailable");
    service.read.mockResolvedValue({ ...page, sessionId: "another-session", freshness: globalFreshness });
    await expect(history.read(READ_IDENTITY)).rejects.toThrow("search_scope_unavailable");
    expect(service.freshness).not.toHaveBeenCalled();
  });

  it("constrains both retrieval channels before provider reranking for two disjoint runtime scopes", async () => {
    const ids = ["workspace-a", "workspace-b"];
    const registrations = { list: () => ids.map((id) => ({ id, name: id, path: `/synthetic/${id}`, sessionDirectory: null })) };
    const retrieve = vi.fn<SearchRetrievalRepository["retrieve"]>(async ({ scopes }) => {
      const candidates = scopes.flatMap((scope, index) => [1, 2].map((item) => searchCandidate(index * 10 + item, {
        ...scope, sessionId: "same-session-id", text: `Evidence for ${scope.workspaceId} message ${item}`,
      })));
      return { lexical: candidates, vector: [...candidates].reverse() };
    });
    const rerank = vi.fn<SearchQueryReranker["rerank"]>(async (_query, candidates) => ({ candidates, applied: true, reason: "applied" }));
    const queries = new SearchQueryService({ registrations, repository: { retrieve }, reranker: { rerank }, piAgentDirectory: "/synthetic/agent",
      embeddings: { embedSearchQuery: async () => { throw new SearchEmbeddingError("search_embedding_unavailable"); } } });
    try {
      const base = fixture().service;
      const service = { ...base, search: queries.search.bind(queries) };
      const a = new WorkspaceConversationHistory(service, ids[0]!);
      const b = new WorkspaceConversationHistory(service, ids[1]!);
      const first = await a.search({ query: "evidence" });
      const second = await b.search({ query: "evidence", workspaceId: ids[1]! });
      expect(first.results.map((group) => group.workspaceId)).toEqual([ids[0]]);
      expect(second.results.map((group) => group.workspaceId)).toEqual([ids[1]]);
      for (const [index, id] of ids.entries()) {
        expect(retrieve.mock.calls[index]?.[0].scopes).toEqual([expect.objectContaining({ workspaceId: id })]);
        const candidates = rerank.mock.calls[index]?.[1];
        expect(candidates).toHaveLength(2);
        expect(candidates?.every((candidate) => candidate.workspaceId === id && candidate.text.includes(id))).toBe(true);
      }
      await expect(a.search({ query: "evidence", workspaceId: ids[1]! })).rejects.toThrow("search_scope_unavailable");
      expect(retrieve).toHaveBeenCalledTimes(2); expect(rerank).toHaveBeenCalledTimes(2);
    } finally { queries.close(); }
  });
});
