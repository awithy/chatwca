import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SearchResponse } from "../../../shared/search.js";
import { browserAuth } from "../api/auth.js";

/** Ordinary users search only an explicitly selected assigned workspace. */
export function ScopedUserSearch({ workspaceId, onOpenResult }: {
  readonly workspaceId: string;
  readonly onOpenResult: (workspaceId: string, conversationId: string, entryId: string) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function search(event: FormEvent): Promise<void> {
    event.preventDefault(); controller.current?.abort();
    const current = new AbortController(); controller.current = current;
    setPending(true); setError(null); setResponse(null);
    try {
      const result = await browserAuth.json("/api/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: query.trim(), workspaceId, rerank: false }), signal: current.signal });
      if (!current.signal.aborted) {
        const response = result as SearchResponse;
        if (response.results.some((item) => item.workspaceId !== workspaceId)) throw new Error("Search scope changed. Refresh before searching again.");
        setResponse(response);
      }
    } catch (cause) { if (!current.signal.aborted) setError(cause instanceof Error ? cause.message : "Search unavailable."); }
    finally { if (!current.signal.aborted) setPending(false); }
  }
  return <details className="user-search"><summary>Search this workspace</summary>
    <form onSubmit={(event) => void search(event)}><label>Search query<input value={query} maxLength={2048} onChange={(event) => setQuery(event.target.value)} required /></label><button disabled={pending}>{pending ? "Searching…" : "Search"}</button></form>
    {error && <p role="alert">{error}</p>}
    {response && <section aria-label="Workspace search results">{response.results.length === 0 && <p>No results.</p>}{response.results.map((result) => <article key={result.sessionId}><h3>{result.title || "Untitled conversation"}</h3>{result.excerpts.map((excerpt) => <div key={excerpt.entryId}><p>{excerpt.role === "user" ? "Unknown user" : "Assistant"}</p><p>{excerpt.text}</p><button onClick={() => { void onOpenResult(result.workspaceId, result.sessionId, excerpt.entryId).then((opened) => { if (!opened) setError("This result is no longer accessible. Refresh search and try again."); }); }}>Open conversation at this excerpt</button></div>)}</article>)}</section>}
  </details>;
}
