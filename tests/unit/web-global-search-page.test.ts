// Static markup only (no DOM environment); interaction is covered by tests/browser/global-search.spec.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkspaceSummary } from "../../src/shared/protocol.js";
import type { SearchResponse, SearchStatus } from "../../src/shared/search.js";
import type { GlobalSearchState } from "../../src/web/src/api/search.js";
import { GlobalSearchPage } from "../../src/web/src/components/GlobalSearchPage.js";

const now = Date.now();

function status(overrides: Partial<SearchStatus> = {}): SearchStatus {
  return { mode: "optional", state: "ready", available: true, indexing: false, lastSucceededAt: now,
    errorCode: null, errorCount: 0, counts: { documents: 12, chunks: 34 }, indexer: null, ...overrides };
}

const excerpt = { role: "user" as const, timestamp: now - 3_600_000, indexedAt: now - 60_000, truncated: false };
const response: SearchResponse = {
  cached: true, mode: "hybrid", warnings: [], freshness: status(),
  rerank: { requested: true, applied: true, reason: "applied" },
  results: [
    { workspaceId: "one", workspaceName: "Alpha workspace", sessionId: "s1", title: "Deploy pipeline notes", modifiedAt: now - 7_200_000,
      excerpts: [
        { ...excerpt, entryId: "e1", text: "How do we Deploy the <b>pipeline</b>?" },
        { ...excerpt, entryId: "e2", role: "assistant", text: "Deployment runs nightly.", truncated: true },
      ] },
    { workspaceId: "two", workspaceName: "Beta workspace", sessionId: "s2", title: "", modifiedAt: now - 86_400_000 * 30,
      excerpts: [{ ...excerpt, entryId: "e3", text: "Unrelated text" }] },
  ],
};

function state(overrides: Partial<GlobalSearchState> = {}): GlobalSearchState {
  const noop = () => undefined;
  return {
    query: "deploy pipeline", setQuery: noop, workspaceId: null, setWorkspaceId: noop, rerank: true, setRerank: noop,
    response, submitted: { query: "deploy pipeline", workspaceId: null, rerank: true }, status: status(), statusError: null,
    error: null, notice: null, searching: false, maintaining: false, cancel: noop, submit: async () => undefined,
    maintain: async () => undefined, ...overrides,
  } as unknown as GlobalSearchState;
}

const workspaces = [
  { id: "one", name: "Alpha workspace" },
  { id: "two", name: "Beta workspace" },
] as unknown as WorkspaceSummary[];

function render(search: GlobalSearchState, rerankAvailable = true): string {
  return renderToStaticMarkup(createElement(GlobalSearchPage, {
    search, rerankAvailable, workspaces, connected: true, onOpenResult: async () => true,
  }));
}

function titles(markup: string): string[] {
  return [...markup.matchAll(/<article class="search-result">.*?<h3[^>]*>(.*?)<\/h3>/gs)].map((match) => match[1]!);
}

describe("GlobalSearchPage", () => {
  it("renders the page intro, toolbar and index status", () => {
    const markup = render(state());
    expect(markup).toContain('<main class="page-scroll search-page">');
    expect(markup).toContain("<h1>Global Search</h1>");
    expect(markup).not.toContain("eyebrow");
    expect(markup).toMatch(/<form class="search-form" aria-label="Search conversations">/);
    expect(markup).toMatch(/<label class="chip search-chip[^"]*">.*<span>Query<\/span><input type="search"/s);
    expect(markup).toMatch(/<label class="visually-hidden" for="global-search-workspace">Workspace<\/label><select id="global-search-workspace" class="chip"/);
    expect(markup).toContain('<button type="submit" class="btn primary">Search</button>');
    expect(markup).toMatch(/<input type="checkbox" aria-describedby="search-rerank-help" checked=""\/> Pi reranking/);
    expect(markup).toContain('id="search-rerank-help" class="field-help');
    expect(markup).toContain('<section class="search-status" aria-label="Search index status"><div role="status"');
    expect(markup).toContain("<strong>Local search ready</strong>");
    expect(markup).toContain("12 conversations · 34 chunks cached across registered workspaces");
    expect(markup).toContain('class="btn ghost">Refresh index</button>');
    expect(markup).toContain('class="btn ghost">Rebuild index</button>');
  });

  it("renders state lines for initializing, unavailable and unknown status", () => {
    expect(render(state({ status: status({ state: "initializing" }) }))).toMatch(/is-spinning.*<strong>Search initializing…<\/strong>/s);
    const unavailable = render(state({ status: status({ state: "unavailable", errorCount: 2 }), statusError: "Freshness status is unavailable. You can still try cached search." }));
    expect(unavailable).toContain('search-state-dot');
    expect(unavailable).toContain("<strong>Search unavailable — cached queries may still work</strong>");
    expect(unavailable).toContain("2 indexing/dependency errors. Previous cached excerpts may remain.");
    expect(unavailable).toContain("Freshness status is unavailable. You can still try cached search.");
    expect(render(state({ status: null }))).toContain("<strong>Checking search status…</strong>");
    expect(render(state({ status: null }))).toContain("Last successful reconciliation: Not yet reconciled");
  });

  it("renders results in order with workspaces, excerpt metadata and highlighted terms", () => {
    const markup = render(state());
    expect(markup).toContain('<section class="search-results" aria-label="Search results">');
    expect(markup).toContain("Results for “deploy pipeline”");
    expect(markup).toContain('<p role="status" class="search-results-meta">Pi reranking applied</p>');
    expect(markup).toContain("Local hybrid search");
    expect(titles(markup)).toEqual(["Deploy pipeline notes", "Untitled conversation"]);
    expect(markup).toContain('<span class="search-result-workspace">Alpha workspace</span>');
    expect(markup).toContain('<span class="search-result-workspace">Beta workspace</span>');
    expect(markup).toContain('class="search-table-columns" aria-hidden="true"');
    expect(markup).toContain("Unknown user · <time");
    expect(markup).toContain("Assistant · <time");
    expect(markup).toContain("<span class=\"visually-hidden\">Modified </span><time");
    // Excerpt text is escaped, never parsed as HTML; terms are marked case-insensitively.
    expect(markup).toContain("How do we <mark>Deploy</mark> the &lt;b&gt;<mark>pipeline</mark>&lt;/b&gt;?");
    expect(markup).toContain("<mark>Deploy</mark>ment runs nightly.<span aria-label=\"Excerpt truncated\">…</span>");
    expect(markup).toContain('<p class="search-excerpt-text">Unrelated text</p>');
    expect(markup.match(/>Open matching message<\/button>/g)).toHaveLength(3);
  });

  it("shows an empty state, warnings and fallback ordering", () => {
    const markup = render(state({ response: { ...response, results: [], mode: "lexical", warnings: ["search_embedding_unavailable"],
      rerank: { requested: true, applied: false, reason: "timeout" } } }));
    expect(markup).toContain('class="empty-state"');
    expect(markup).toContain("No matching saved conversations.");
    expect(markup).not.toContain("search-result-list");
    expect(markup).toContain("Lexical search only");
    expect(markup).toContain("Semantic search unavailable; showing local lexical results.");
    expect(markup).toContain(">Local fallback — Pi reranking timed out</p>");
  });

  it("alerts about a removed workspace and disables search and maintenance", () => {
    const markup = render(state({ workspaceId: "gone", submitted: { query: "deploy pipeline", workspaceId: "gone", rerank: true } } as Partial<GlobalSearchState>), false);
    expect(markup).toContain('<p role="alert" class="error-box">This workspace was removed. Select All or another workspace.</p>');
    expect(markup).toContain('<option value="gone" selected="">Removed workspace</option>');
    expect(markup).toContain('class="chip is-set"');
    expect(markup).toContain('<button type="submit" class="btn primary" disabled="">Search</button>');
    expect(markup).toContain('disabled="">Refresh index</button>');
    expect(markup).toContain("Removed workspace · Local hybrid search");
    expect(markup).toContain("Currently unavailable; local results remain usable.");
  });

  it("shows search progress, cancel and errors", () => {
    const markup = render(state({ searching: true, error: "Search is unavailable. Conversations and jobs are unaffected.", notice: "Refresh queued." }));
    expect(markup).toContain(">Search again</button>");
    expect(markup).toContain('class="btn">Cancel search</button>');
    expect(markup).toContain("Searching saved conversations…");
    expect(markup).toContain('<p role="alert" class="error-box">Search is unavailable. Conversations and jobs are unaffected.</p>');
    expect(markup).toContain('<p role="status" class="search-notice">Refresh queued.</p>');
  });
});
