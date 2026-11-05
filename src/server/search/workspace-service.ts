import type { SearchFreshness } from "../../shared/search.js";
import { SearchQueryError } from "./errors.js";
import { validateSearchQueryRequest, type SearchQueryRequest } from "./query.js";
import { validateConversationReadRequest, type ConversationReadRequest } from "./read-page.js";
import type { ConversationReadOptions } from "./read-repository.js";
import type { SearchRepositoryOptions } from "./database.js";
import type { SearchServicePort } from "./service.js";

export type ConversationHistoryService = Pick<SearchServicePort, "search" | "read" | "freshness">;

/** Parent-only adapter. The captured runtime workspace, never a model/account, owns scope. */
export class WorkspaceConversationHistory {
  readonly #service: ConversationHistoryService;
  readonly #workspaceId: string;

  constructor(service: ConversationHistoryService, workspaceId: string) {
    if (typeof workspaceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$(?![\s\S])/u.test(workspaceId)) {
      throw new SearchQueryError("search_scope_unavailable");
    }
    this.#service = service;
    this.#workspaceId = workspaceId;
  }

  freshness(): SearchFreshness {
    const { state } = this.#service.freshness(this.#workspaceId);
    // The indexer currently tracks whole passes, not per-workspace success. Do not
    // mislabel that aggregate as this workspace's freshness or disclose diagnostics
    // from another workspace. Null/false/zero are deliberately undisclosed here.
    return { state, indexing: false, lastSucceededAt: null, errorCode: null, errorCount: 0 };
  }

  async search(input: SearchQueryRequest, options: SearchRepositoryOptions = {}) {
    const request = validateSearchQueryRequest(input);
    if (request.workspaceId !== null && request.workspaceId !== this.#workspaceId) {
      throw new SearchQueryError("search_scope_unavailable");
    }
    // An omitted scope is always the bound workspace, never global retrieval.
    const response = await this.#service.search({ ...request, workspaceId: this.#workspaceId }, options);
    if (response.results.some((group) => group.workspaceId !== this.#workspaceId)) {
      throw new SearchQueryError("search_scope_unavailable");
    }
    return response;
  }

  async read(input: ConversationReadRequest, options: ConversationReadOptions = {}) {
    const request = validateConversationReadRequest(input);
    if (request.workspaceId !== this.#workspaceId) throw new SearchQueryError("search_scope_unavailable");
    const response = await this.#service.read(request, options);
    if (response.workspaceId !== this.#workspaceId || response.sessionId !== request.sessionId) {
      throw new SearchQueryError("search_scope_unavailable");
    }
    return { ...response, freshness: this.freshness() };
  }
}
