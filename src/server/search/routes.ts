import express, { type Express, type Request, type Response } from "express";
import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { AuthorizationService } from "../auth/authorization.js";
import { AuthTransportError, type AuthTransport } from "../auth/transport.js";
import { ConversationReadError, SearchQueryError, type SearchQueryErrorCode } from "./errors.js";
import type { BrowserConversationHistory, BrowserSearchResult } from "./browser-service.js";
import { validateConversationReadRequest } from "./read-page.js";
import type { SearchServicePort } from "./service.js";

function body(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new SearchQueryError("search_query_invalid");
  return value as Record<string, unknown>;
}
function workspace(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(value)) throw new SearchQueryError("search_query_invalid");
  return value;
}
function failure(response: Response, code: SearchQueryErrorCode): void {
  const status = code === "search_query_invalid" ? 400 : code === "search_scope_unavailable" ? 404 :
    code === "search_busy" ? 429 : code === "search_timeout" ? 504 : 503;
  response.status(status).json({ error: { code } });
}
function safeFailure(response: Response, error: unknown): void {
  if (error instanceof AuthTransportError) { response.status(error.status).json({ error: { code: error.code } }); return; }
  if (error instanceof AppError && [ERROR_CODES.AUTHENTICATION_REQUIRED, ERROR_CODES.FORBIDDEN, ERROR_CODES.ACCESS_CHANGED].some((code) => code === error.code)) {
    response.status(error.code === ERROR_CODES.AUTHENTICATION_REQUIRED ? 401 : 403).json({ error: { code: error.code } }); return;
  }
  if (error instanceof ConversationReadError) {
    response.status(error.code === "conversation_not_indexed" || error.code === "conversation_entry_not_indexed" ? 404 : 400).json({ error: { code: error.code } }); return;
  }
  failure(response, error instanceof SearchQueryError ? error.code : "search_database_unavailable");
}

/** Required authenticated adapter: never expose the raw global retrieval service. */
export function mountSearchRoutes(
  app: Express,
  browser: BrowserConversationHistory,
  transport: AuthTransport,
  authorization: AuthorizationService,
  service: SearchServicePort,
  accepting: () => boolean,
): void {
  const router = express.Router();
  router.use((request, response, next) => {
    response.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    try {
      transport.requireRequestSession(request);
      if (!accepting()) { failure(response, "search_cancelled"); return; }
      next();
    } catch (error) { safeFailure(response, error); }
  });
  router.use(express.json({ limit: "32kb", strict: true, inflate: false, type: "application/json" }));
  const run = async (request: Request, response: Response,
    action: (sessionId: string, signal: AbortSignal) => Promise<BrowserSearchResult<unknown>>): Promise<void> => {
    const controller = new AbortController();
    const abort = (): void => { if (!response.writableEnded) controller.abort(); };
    request.once("aborted", abort); response.once("close", abort);
    let originalRecheck: (() => void) | undefined;
    try {
      const session = transport.requireRequestSession(request);
      // Retain the original collection even when parsing/adapter/IO fails.
      const access = authorization.requireWorkspaceListAccess(session.id);
      originalRecheck = () => { transport.requireRequestSession(request); authorization.recheckWorkspaceList(access); };
      const result = await action(session.id, controller.signal);
      if (!controller.signal.aborted && !response.destroyed) {
        originalRecheck();
        result.recheck();
        response.json(result.response);
      }
    } catch (error) {
      if (!controller.signal.aborted && !response.destroyed) {
        try { transport.requireRequestSession(request); originalRecheck?.(); }
        catch (changed) { error = changed; }
        safeFailure(response, error);
      }
    } finally { request.off("aborted", abort); response.off("close", abort); }
  };
  router.get("/status", (request, response) => run(request, response, (sessionId, signal) => browser.status(sessionId, { signal })));
  router.post("/", (request, response) => run(request, response, (sessionId, signal) => {
    const input = body(request.body, ["query", "workspaceId", "limit", "rerank"]);
    if (typeof input.query !== "string" || (input.limit !== undefined && (typeof input.limit !== "number" || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 20)) ||
        (input.rerank !== undefined && typeof input.rerank !== "boolean")) throw new SearchQueryError("search_query_invalid");
    return browser.search(sessionId, { query: input.query, workspaceId: workspace(input.workspaceId), ...(input.limit === undefined ? {} : { limit: input.limit as number }),
      rerank: input.rerank !== false }, { signal });
  }));
  router.post("/read", (request, response) => run(request, response, (sessionId, signal) =>
    browser.read(sessionId, validateConversationReadRequest(request.body), { signal })));
  for (const action of ["refresh", "rebuild"] as const) {
    router.post(`/${action}`, (request, response) => {
      let recheck: (() => void) | undefined;
      try {
        const session = transport.requireRequestSession(request);
        recheck = () => { transport.requireRequestSession(request); authorization.requireAdmin(session.id); };
        recheck();
        const input = body(request.body, ["workspaceId"]);
        const refresh = { workspaceId: workspace(input.workspaceId), rebuild: action === "rebuild" };
        // No await between final admin check and shared indexer admission.
        recheck();
        service.requestRefresh(refresh);
        recheck();
        response.status(202).json({ accepted: true });
      } catch (error) {
        try { transport.requireRequestSession(request); recheck?.(); } catch (changed) { error = changed; }
        safeFailure(response, error);
      }
    });
  }
  // Parser diagnostics can include source input; never use Express's HTML handler.
  router.use((_error: unknown, request: Request, response: Response, _next: express.NextFunction) => {
    try { transport.requireRequestSession(request); failure(response, "search_query_invalid"); }
    catch (error) { safeFailure(response, error); }
  });
  app.use("/api/search", router);
}
