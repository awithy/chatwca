import { SearchQueryError } from "./errors.js";
import type { SearchRepositoryOptions } from "./database.js";

/** Parent-only policy input, separate from the closed browser/model request schema.
 * This is not a durable grant: recheck must consult the issuing authorization service.
 * Absence is reserved for existing trusted parent callers, never authenticated browsers.
 */
export interface SearchAccessScope {
  readonly workspaceIds: readonly string[];
  recheck(): void;
}
export interface ScopedSearchOptions extends SearchRepositoryOptions {
  readonly scope?: SearchAccessScope;
}

/** Snapshot caller arrays/callbacks before IO, and redact private policy failures. */
export function captureSearchScope(input: SearchAccessScope | undefined): SearchAccessScope | undefined {
  if (input === undefined) return undefined;
  if (!input || !Array.isArray(input.workspaceIds) || typeof input.recheck !== "function" ||
    Array.from(input.workspaceIds).some((id) => typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$(?![\s\S])/u.test(id)) ||
    new Set(input.workspaceIds).size !== input.workspaceIds.length) {
    throw new SearchQueryError("search_scope_unavailable");
  }
  const recheck = input.recheck.bind(input);
  const scope = Object.freeze({
    workspaceIds: Object.freeze([...input.workspaceIds]),
    recheck: () => {
      try { recheck(); } catch { throw new SearchQueryError("search_scope_unavailable"); }
    },
  });
  scope.recheck();
  return scope;
}
