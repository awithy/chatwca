import * as React from "react";
import { useState } from "react";
import type { WorkspaceSummary } from "../../../shared/protocol.js";
import type { SearchConversationResult, SearchExcerpt, SearchResponse, SearchStatus } from "../../../shared/search.js";
import type { GlobalSearchState } from "../api/search.js";
import { highlightParts } from "./jump-items.js";
import { searchTermRanges } from "./search-highlight.js";
import { TopBar } from "./TopBar.js";
import { formatRelativeTime } from "./ui/format.js";
import { Icon } from "./ui/icons.js";
import { StatusRing } from "./ui/StatusRing.js";

export interface GlobalSearchPageProps {
  readonly search: GlobalSearchState;
  readonly rerankAvailable: boolean;
  readonly workspaces: readonly WorkspaceSummary[];
  readonly connected: boolean;
  readonly onOpenResult: (result: SearchConversationResult, excerpt: SearchExcerpt) => Promise<boolean>;
}
function date(timestamp: number | null): string {
  return timestamp === null ? "Not yet reconciled" : new Date(timestamp).toLocaleString();
}

const rerankReasons: Readonly<Record<string, string>> = {
  unsupported_model: "configured model is unsupported",
  unavailable: "Pi reranking is unavailable",
  input_limit: "excerpts exceed reranking limits",
  invalid_response: "Pi returned an invalid ordering",
  timeout: "Pi reranking timed out",
};
function rerankLabel(rerank: SearchResponse["rerank"]): string {
  if (rerank.applied) return "Pi reranking applied";
  if (!rerank.requested) return "Local ordering — Pi reranking off";
  if (rerank.reason === "too_few_candidates") return "Local ordering — too few matches to rerank";
  return `Local fallback — ${rerankReasons[rerank.reason] ?? "Pi reranking was not applied"}`;
}

export function GlobalSearchPage({ search, rerankAvailable, workspaces, connected, onOpenResult }: GlobalSearchPageProps) {
  const [opening, setOpening] = useState(false);
  const [stale, setStale] = useState(false);
  const { status, response, submitted } = search;
  const workspaceMissing = search.workspaceId !== null && !workspaces.some((workspace) => workspace.id === search.workspaceId);
  async function open(result: SearchConversationResult, excerpt: SearchExcerpt): Promise<void> {
    setOpening(true); setStale(false);
    try { if (!await onOpenResult(result, excerpt)) setStale(true); }
    finally { setOpening(false); }
  }
  const stateLine = status === null ? "Checking search status…" : status.state === "ready" ? "Local search ready" : status.state === "initializing" ? "Search initializing…" : "Search unavailable — cached queries may still work";
  return (
    <div className="section-page">
    <TopBar title="Search" connected={connected} />
    <main className="page-scroll search-page">
      <header className="page-intro">
        <div>
          <h1>Global Search</h1>
          <p>Search saved user and assistant text. Results are cached; sources may have changed since indexing.</p>
        </div>
      </header>
      <form className="search-form" aria-label="Search conversations" onSubmit={(event) => { event.preventDefault(); void search.submit(); }}>
        <div className="filter-bar search-toolbar">
          <label className="chip search-chip search-query-chip">
            <Icon name="search" />
            <span>Query</span>
            <input type="search" value={search.query} onChange={(event) => search.setQuery(event.target.value)} placeholder="Find a message or topic" />
          </label>
          <label className="visually-hidden" htmlFor="global-search-workspace">Workspace</label>
          <select id="global-search-workspace" className={search.workspaceId === null ? "chip" : "chip is-set"} value={search.workspaceId ?? ""} onChange={(event) => search.setWorkspaceId(event.target.value || null)}>
            <option value="">All workspaces</option>
            {workspaceMissing && <option value={search.workspaceId!}>Removed workspace</option>}
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
          <div className="search-toolbar-actions">
            <button type="submit" className="btn primary" disabled={!search.query.trim() || workspaceMissing}>{search.searching ? "Search again" : "Search"}</button>
            {search.searching && <button type="button" className="btn" onClick={search.cancel}>Cancel search</button>}
          </div>
          <label className="check-row search-rerank-toggle"><input type="checkbox" checked={search.rerank} onChange={(event) => search.setRerank(event.target.checked)} aria-describedby="search-rerank-help" /> Pi reranking</label>
        </div>
        <p id="search-rerank-help" className="field-help search-rerank-help">{rerankAvailable ? "When on, sends the query and selected excerpts to the configured Pi provider." : "Currently unavailable; local results remain usable. When available and on, sends the query and selected excerpts to the configured Pi provider."}</p>
      </form>
      <section className="search-status" aria-label="Search index status">
        <div role="status" className="search-status-lines">
          <p className="search-state">
            <StateMark state={status?.state ?? null} />
            <strong>{stateLine}</strong>
          </p>
          <p>Last successful reconciliation: {date(status?.lastSucceededAt ?? null)}</p>
          {status?.counts && <p>{status.counts.documents} conversations · {status.counts.chunks} chunks cached across registered workspaces</p>}
          {status?.indexing && status.indexer && <p>Indexing: {status.indexer.progress.discovered} discovered · {status.indexer.progress.published} updated · {status.indexer.progress.unchanged} unchanged · {status.indexer.progress.failed} failed</p>}
          {status?.indexer?.pending && <p>Another indexing pass is queued.</p>}
          {(status?.errorCount ?? 0) > 0 && <p className="is-warning">{status!.errorCount} indexing/dependency errors. Previous cached excerpts may remain. Refresh retries failed work.</p>}
          {status?.errorCode === "search_schema_incompatible" && <p className="is-warning">The search cache needs an administrator's migration.</p>}
          {search.statusError && <p className="is-warning">{search.statusError}</p>}
        </div>
        <div className="search-maintenance">
          <button type="button" className="btn ghost" disabled={search.maintaining || workspaceMissing} onClick={() => void search.maintain("refresh")}>Refresh index</button>
          <button type="button" className="btn ghost" disabled={search.maintaining || workspaceMissing} onClick={() => {
            const scope = workspaces.find((workspace) => workspace.id === search.workspaceId)?.name ?? "all registered workspaces";
            if (window.confirm(`Rebuild the search cache for ${scope}? Saved conversations are not changed. Existing results remain available while files are reread.`)) void search.maintain("rebuild");
          }}>Rebuild index</button>
        </div>
      </section>
      <div className="search-messages">
        {workspaceMissing && <p role="alert" className="error-box">This workspace was removed. Select All or another workspace.</p>}
        {search.error && <p role="alert" className="error-box">{search.error}</p>}
        {search.notice && <p role="status" className="search-notice">{search.notice}</p>}
        {stale && <p role="alert" className="error-box">Conversation unavailable. This cached result may be stale or deleted. Refresh the index or try another result.</p>}
        {search.searching && <p role="status" className="search-notice"><span className="loading-spinner" aria-hidden="true" />Searching saved conversations…</p>}
      </div>
      {response && submitted && (
        <section className="search-results" aria-label="Search results">
          <header className="search-results-head">
            <h2>Results for “{submitted.query}”</h2>
            <p className="search-results-meta">{submitted.workspaceId === null ? "All workspaces" : workspaces.find((workspace) => workspace.id === submitted.workspaceId)?.name ?? "Removed workspace"} · {response.mode === "hybrid" ? "Local hybrid search" : "Lexical search only"} · Cached results</p>
            <p role="status" className="search-results-meta">{rerankLabel(response.rerank)}</p>
            {response.warnings.length > 0 && <p role="status" className="search-results-meta is-warning">Semantic search unavailable; showing local lexical results.</p>}
            <p className="search-results-meta is-faint">At query time: last successful reconciliation {date(response.freshness.lastSucceededAt)}{response.freshness.errorCount > 0 ? ` · ${response.freshness.errorCount} indexing/dependency errors` : ""}.</p>
          </header>
          {!response.results.length && (
            <div className="empty-state">
              <span className="empty-icon"><Icon name="search" /></span>
              <p>No matching saved conversations. Try different words, All workspaces, or refresh the index.</p>
            </div>
          )}
          {response.results.length > 0 && (
            <div className="search-table">
              <div className="search-table-columns" aria-hidden="true">
                <span>Conversation</span><span>Workspace</span><span>Modified</span>
              </div>
              <ol className="search-result-list">
                {response.results.map((result) => (
                  <li key={JSON.stringify([result.workspaceId, result.sessionId])}>
                    <article className="search-result">
                      <div className="search-result-row">
                        <h3 className="search-result-title">{result.title || "Untitled conversation"}</h3>
                        <span className="search-result-workspace">{result.workspaceName}</span>
                        <span className="search-result-modified"><span className="visually-hidden">Modified </span><Timestamp value={result.modifiedAt} /></span>
                      </div>
                      {result.excerpts.map((excerpt, index) => (
                        <div className="search-excerpt" key={`${excerpt.entryId}-${index}`}>
                          <div className="search-excerpt-body">
                            <p className="search-excerpt-meta">{excerpt.role === "user" ? "Unknown user" : "Assistant"} · <Timestamp value={excerpt.timestamp} /> · Indexed <Timestamp value={excerpt.indexedAt} /></p>
                            <p className="search-excerpt-text"><Highlighted text={excerpt.text} query={submitted.query} />{excerpt.truncated && <span aria-label="Excerpt truncated">…</span>}</p>
                          </div>
                          <button type="button" className="btn ghost search-open" disabled={opening} onClick={() => void open(result, excerpt)}>Open matching message</button>
                        </div>
                      ))}
                    </article>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>
      )}
    </main>
    </div>
  );
}

function StateMark({ state }: { readonly state: SearchStatus["state"] | null }) {
  if (state === "ready") return <StatusRing state="idle" />;
  if (state === "initializing") return <StatusRing state="running" />;
  if (state === null) return <StatusRing state="pending" />;
  return <span className="search-state-dot" aria-hidden="true" />;
}

function Timestamp({ value }: { readonly value: number }) {
  return <time dateTime={new Date(value).toISOString()} title={date(value)}>{formatRelativeTime(value)}</time>;
}

function Highlighted({ text, query }: { readonly text: string; readonly query: string }) {
  return <>{highlightParts(text, searchTermRanges(text, query)).map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}</>;
}
