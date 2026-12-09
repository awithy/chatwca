import * as React from "react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import type { SearchResponse } from "../../../shared/search.js";
import { browserAuth } from "../api/auth.js";
import { Icon } from "./ui/icons.js";

export interface ScopedUserSearchProps {
  readonly workspaceId: string;
  readonly onOpenResult: (workspaceId: string, conversationId: string, entryId: string) => Promise<boolean>;
  /** `bar`: a top-bar field with a results popover. `sheet`: inline in the ≤720px `⋮` sheet. */
  readonly variant?: "bar" | "sheet";
}

/** Ordinary users search only an explicitly selected assigned workspace (design doc §6.9). */
export function ScopedUserSearch({ workspaceId, onOpenResult, variant = "bar" }: ScopedUserSearchProps) {
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!open || variant !== "bar") return;
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      setOpen(false);
      input.current?.focus();
    }
    function closeOnOutsidePress(event: PointerEvent): void {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    window.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOnOutsidePress);
    };
  }, [open, variant]);

  async function search(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (query.trim().length === 0) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setPending(true);
    setError(null);
    setResponse(null);
    setOpen(true);
    try {
      const result = await browserAuth.json("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim(), workspaceId, rerank: false }),
        signal: current.signal,
      });
      if (!current.signal.aborted) {
        const response = result as SearchResponse;
        if (response.results.some((item) => item.workspaceId !== workspaceId)) throw new Error("Search scope changed. Refresh before searching again.");
        setResponse(response);
      }
    } catch (cause) {
      if (!current.signal.aborted) setError(cause instanceof Error ? cause.message : "Search unavailable.");
    } finally {
      if (!current.signal.aborted) setPending(false);
    }
  }

  const showResults = open && (pending || error !== null || response !== null);

  return (
    <div ref={root} className={`user-search is-${variant}`}>
      <form className="user-search-form" role="search" aria-label="Search this workspace" onSubmit={(event) => void search(event)}>
        <Icon name="search" size={13} />
        <input
          ref={input}
          type="search"
          aria-label="Search query"
          placeholder="Search this workspace…"
          value={query}
          maxLength={2048}
          required
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => { if (response !== null || error !== null) setOpen(true); }}
        />
        <button className="visually-hidden" type="submit" disabled={pending}>{pending ? "Searching…" : "Search"}</button>
      </form>
      {showResults && (
        <section className="user-search-results" aria-label="Workspace search results" aria-busy={pending}>
          {pending && <p className="user-search-state" role="status">Searching…</p>}
          {error !== null && <p className="page-error" role="alert">{error}</p>}
          {response !== null && response.results.length === 0 && <p className="user-search-state">No results.</p>}
          {response?.results.map((result) => (
            <article key={result.sessionId} className="user-search-result">
              <h3>{result.title || "Untitled conversation"}</h3>
              {result.excerpts.map((excerpt) => (
                <div key={excerpt.entryId} className="user-search-excerpt">
                  <p className="user-search-role">{excerpt.role === "user" ? "Unknown user" : "Assistant"}</p>
                  <p className="user-search-text">{excerpt.text}</p>
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => {
                      void onOpenResult(result.workspaceId, result.sessionId, excerpt.entryId).then((opened) => {
                        if (opened) setOpen(false);
                        else setError("This result is no longer accessible. Refresh search and try again.");
                      });
                    }}
                  >
                    Open conversation at this excerpt
                  </button>
                </div>
              ))}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
