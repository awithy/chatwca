import type { SearchResponse } from "../../shared/search.js";
import type { AuthorizationService, WorkspaceListAccess } from "../auth/authorization.js";
import type { SearchRepositoryOptions } from "./database.js";
import { SearchQueryError } from "./errors.js";
import type { SearchAccessScope } from "./access-scope.js";
import { MAX_SEARCH_RESPONSE_BYTES, validateSearchQueryRequest, type SearchQueryRequest } from "./query.js";
import { validateConversationReadRequest, type ConversationReadRequest } from "./read-page.js";
import type { SearchServicePort } from "./service.js";

/** Call recheck immediately before transport delivery, not just on promise completion. */
export interface BrowserSearchResult<T> {
  readonly response: T;
  recheck(): void;
}

/**
 * Parent-owned browser retrieval boundary. Every operation requires an admitted
 * session digest handle from AuthTransport, never browser-supplied scope/identity.
 * Unlike the runtime workspace adapter, this captures a fresh authorized set for
 * each request. A cursor/cache hit never supplies authority. Not production-mounted
 * until HTTP, command and outbound authentication/RBAC integration is complete.
 */
export class BrowserConversationHistory {
  readonly #service: Pick<SearchServicePort, "search" | "read" | "status" | "freshness">;
  readonly #authorization: Pick<AuthorizationService, "requireWorkspaceListAccess" | "recheckWorkspaceList">;

  constructor(
    service: Pick<SearchServicePort, "search" | "read" | "status" | "freshness">,
    authorization: Pick<AuthorizationService, "requireWorkspaceListAccess" | "recheckWorkspaceList">,
  ) {
    this.#service = service;
    this.#authorization = authorization;
  }

  #admit(sessionId: string): { access: WorkspaceListAccess; scope: SearchAccessScope } {
    const access = this.#authorization.requireWorkspaceListAccess(sessionId);
    return { access, scope: Object.freeze({ workspaceIds: access.workspaceIds,
      recheck: () => this.#authorization.recheckWorkspaceList(access) }) };
  }

  async #run<T>(scope: SearchAccessScope, action: () => Promise<T>): Promise<BrowserSearchResult<T>> {
    try {
      scope.recheck();
      const response = await action();
      scope.recheck();
      return Object.freeze({ response, recheck: scope.recheck });
    } catch (error) {
      // Logout/expiry/revocation supersede even failed IO; no stale success/error
      // body may be delivered using the old authorization snapshot.
      scope.recheck();
      throw error;
    }
  }

  async search(sessionId: string, input: SearchQueryRequest, options: SearchRepositoryOptions = {}) {
    const { scope } = this.#admit(sessionId);
    const request = validateSearchQueryRequest(input);
    if (request.workspaceId !== null && !scope.workspaceIds.includes(request.workspaceId)) throw new SearchQueryError("search_scope_unavailable");
    return this.#run(scope, async (): Promise<SearchResponse> => {
      const response = await this.#service.search(request, { ...options, scope });
      scope.recheck();
      if (response.results.some((group) => !scope.workspaceIds.includes(group.workspaceId) ||
        (request.workspaceId !== null && group.workspaceId !== request.workspaceId))) throw new SearchQueryError("search_scope_unavailable");
      // Lifecycle only: do not consult the global indexer for ordinary users.
      const freshness = this.#service.freshness("");
      const results = [...response.results];
      const result = { ...response, results, freshness: { state: freshness.state, indexing: false,
        lastSucceededAt: null, errorCode: null, errorCount: 0 } };
      while (Buffer.byteLength(JSON.stringify(result)) > MAX_SEARCH_RESPONSE_BYTES && results.length) results.pop();
      return result;
    });
  }

  async read(sessionId: string, input: ConversationReadRequest, options: SearchRepositoryOptions = {}) {
    const { scope } = this.#admit(sessionId);
    const request = validateConversationReadRequest(input);
    if (!scope.workspaceIds.includes(request.workspaceId)) throw new SearchQueryError("search_scope_unavailable");
    return this.#run(scope, async () => {
      const response = await this.#service.read(request, { ...options, scope });
      scope.recheck();
      if (response.workspaceId !== request.workspaceId || response.sessionId !== request.sessionId) throw new SearchQueryError("search_scope_unavailable");
      const { state } = this.#service.freshness(request.workspaceId);
      return { ...response, freshness: { state, indexing: false, lastSucceededAt: null, errorCode: null, errorCount: 0 } };
    });
  }

  async status(sessionId: string, options: SearchRepositoryOptions = {}) {
    const { access, scope } = this.#admit(sessionId);
    // Admins may inspect global diagnostics, but still recheck the session/set
    // after counts IO and before delivery. Users never call global status.
    return this.#run(scope, () => this.#service.status({ ...options, ...(access.principal.role === "admin" ? {} : { scope }) }));
  }
}
