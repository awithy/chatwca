import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

import express, { type ErrorRequestHandler, type Request, type Response, type Router } from "express";
import WebSocket from "ws";

import type { AccountDirectoryResponse, AuthHttpErrorCode, AuthSessionResponse } from "../../shared/auth.js";
import type { AccountDirectory } from "./accounts.js";
import type { AuthConfig } from "./config.js";
import { LoginThrottledError, type LoginVerifier } from "./login.js";
import { SESSION_LIFETIME_MS, SessionCapacityError, type AuthenticatedSession, type SessionService } from "./sessions.js";

export const MAX_LOGIN_BODY_BYTES = 8192;
export const MAX_COOKIE_HEADER_BYTES = 8192;
export const AUTH_SOCKET_CLOSE_CODE = 4401;
const TOKEN = /^[A-Za-z0-9_-]{43}(?![\s\S])/;

/** Public, deliberately value-free transport failure. Never attach credentials or parser causes. */
export class AuthTransportError extends Error {
  override readonly name = "AuthTransportError";
  constructor(readonly status: number, readonly code: AuthHttpErrorCode) { super(code); }
}

function fail(response: Response, status: number, code: AuthHttpErrorCode): void {
  response.status(status).json({ error: { code } });
}

/** Reject duplicates even for headers Node would otherwise discard or join. */
function header(request: IncomingMessage, name: string): string | null {
  let value: string | null = null;
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i]!.toLowerCase() !== name) continue;
    if (value !== null) return null;
    value = request.rawHeaders[i + 1] ?? null;
  }
  return value;
}

function safeAccount(account: AuthenticatedSession["principal"]) {
  return { id: account.id, username: account.username, role: account.role };
}

function projection(session: AuthenticatedSession): AuthSessionResponse {
  return {
    user: safeAccount(session.principal), expiresAt: session.expiresAt, csrfToken: session.csrfToken,
    capabilities: { canAdminister: session.principal.role === "admin" },
  };
}

export interface AuthTransportOptions {
  readonly config: Readonly<AuthConfig>;
  readonly accounts: AccountDirectory;
  readonly sessions: SessionService;
  readonly login: Pick<LoginVerifier, "authenticate">;
  readonly ready: () => boolean;
}

/**
 * Production session transport. Workspace RBAC is supplied by the required
 * shared authorization graph, not by this authentication-only adapter.
 * Mount api at /api BEFORE every data route/parser, errors AFTER protected routes,
 * and static assets afterward.
 * Only GET /health and POST /auth/login bypass session admission. There is no
 * absent-service/default-principal mode. The caller owns service shutdown.
 */
export class AuthTransport {
  readonly api: Router;
  /** Mount after protected routes too, to sanitize errors from post-IO rechecks. */
  readonly errors: ErrorRequestHandler;
  readonly #options: AuthTransportOptions;
  readonly #host: string;
  readonly #origin: string;
  readonly #cookieName: string;
  readonly #secure: boolean;
  readonly #requests = new WeakMap<Request, string>();
  readonly #sockets = new WeakMap<WebSocket, string>();

  constructor(options: AuthTransportOptions) {
    this.#options = Object.freeze({ ...options });
    this.#origin = options.config.publicOrigin;
    this.#host = new URL(this.#origin).host;
    this.#secure = options.config.cookieSecure;
    this.#cookieName = this.#secure ? "__Host-chatwca_session" : "chatwca_session";
    const router = express.Router({ caseSensitive: true, strict: true });
    this.api = router;
    router.use((_request, response, next) => {
      response.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      next();
    });
    router.get("/health", (_request, response) => { response.json({ ready: options.ready() }); });
    router.post("/auth/login", (request, response, next) => {
      if (!this.#sameOrigin(request)) { fail(response, 403, "forbidden"); return; }
      if (!options.ready()) { fail(response, 503, "auth_unavailable"); return; }
      const contentType = header(request, "content-type");
      if (!contentType || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType) ||
        (this.#hasHeader(request, "content-encoding") && header(request, "content-encoding") !== "identity")) {
        fail(response, 415, "unsupported_media_type"); return;
      }
      next();
    }, express.json({ limit: MAX_LOGIN_BODY_BYTES, strict: true, inflate: false }), async (request, response) => {
      const body: unknown = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 2 ||
        !Object.hasOwn(body, "username") || !Object.hasOwn(body, "password")) {
        fail(response, 400, "invalid_request"); return;
      }
      const input = body as Record<string, unknown>;
      try {
        const principal = await options.login.authenticate(input.username, input.password);
        if (request.aborted || response.destroyed) return;
        if (!options.ready()) { fail(response, 503, "auth_unavailable"); return; }
        if (!principal) { fail(response, 401, "invalid_credentials"); return; }
        const issued = options.sessions.issue(principal.id, this.#token(request));
        response.setHeader("Set-Cookie", this.#cookie(issued.token, issued.session.expiresAt));
        response.json(projection(issued.session));
      } catch (error) {
        if (request.aborted || response.destroyed) return;
        if (error instanceof LoginThrottledError) {
          response.setHeader("Retry-After", String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
          fail(response, 429, "login_throttled");
        } else {
          // Includes capacity/shutdown/verifier failures; never expose native diagnostics.
          if (error instanceof SessionCapacityError) response.setHeader("Retry-After", "60");
          fail(response, 503, "auth_unavailable");
        }
      }
    });
    // Every following API route, including unknown paths/verbs, requires a session.
    router.use((request, response, next) => {
      try {
        if (!this.#sameHost(request)) throw new AuthTransportError(403, "forbidden");
        const session = options.sessions.lookup(this.#token(request));
        if (!session) throw new AuthTransportError(401, "authentication_required");
        // No permissive CORS. Reads may omit Origin (e.g. same-origin fetch), but
        // any supplied Origin must be exact. All mutations require Origin + CSRF.
        const origin = header(request, "origin");
        if (((origin !== null || this.#hasHeader(request, "origin")) && origin !== this.#origin) ||
          header(request, "sec-fetch-site") === "cross-site") {
          throw new AuthTransportError(403, "forbidden");
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
          const csrf = header(request, "x-csrf-token");
          if (!this.#sameOrigin(request) || !csrf || !TOKEN.test(csrf) ||
            !timingSafeEqual(Buffer.from(csrf), Buffer.from(session.csrfToken))) {
            throw new AuthTransportError(403, "forbidden");
          }
          // Empty operations (e.g. logout) need no Content-Type. A supplied type
          // or a body must be JSON; downstream routes retain their own size/schema bounds.
          const contentType = header(request, "content-type");
          const hasBody = (header(request, "content-length") ?? "0") !== "0" || this.#hasHeader(request, "transfer-encoding");
          if ((hasBody || this.#hasHeader(request, "content-type")) &&
            (!contentType || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType))) {
            throw new AuthTransportError(415, "unsupported_media_type");
          }
          if (this.#hasHeader(request, "content-encoding") && header(request, "content-encoding") !== "identity") {
            throw new AuthTransportError(415, "unsupported_media_type");
          }
        }
        if (!options.ready()) throw new AuthTransportError(503, "auth_unavailable");
        this.#requests.set(request, session.id);
        next();
      } catch (error) {
        if (!(error instanceof AuthTransportError)) throw error;
        fail(response, error.status, error.code);
      }
    });
    router.get("/auth/session", (request, response) => {
      response.json(projection(this.requireRequestSession(request)));
    });
    router.post("/auth/logout", (request, response) => {
      this.requireRequestSession(request);
      options.sessions.logout(this.#token(request));
      response.setHeader("Set-Cookie", this.#cookie("", 0));
      response.status(204).end();
    });
    router.get("/admin/accounts", (request, response) => {
      const session = this.requireRequestSession(request);
      if (session.principal.role !== "admin") { fail(response, 403, "forbidden"); return; }
      const result: AccountDirectoryResponse = { accounts: options.accounts.list().map(safeAccount) };
      response.json(result);
    });
    // Body-parser errors can contain passwords or source snippets. Do not forward
    // the error to Express's HTML handler or to logs, even in development.
    this.errors = (error: unknown, _request: Request, response: Response, next: express.NextFunction) => {
      if (response.headersSent) { response.destroy(); return; }
      if (!error) { next(); return; }
      response.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      const type = error && typeof error === "object" && "type" in error ? error.type : undefined;
      if (type === "entity.too.large") fail(response, 413, "request_too_large");
      else if (type === "encoding.unsupported" || type === "charset.unsupported") fail(response, 415, "unsupported_media_type");
      else if (error instanceof AuthTransportError) fail(response, error.status, error.code);
      else if (type === "entity.parse.failed" || type === "request.aborted" || type === "request.size.invalid") fail(response, 400, "invalid_request");
      else fail(response, 503, "auth_unavailable");
    };
    router.use(this.errors);
  }

  /** Call again after asynchronous work and immediately before HTTP delivery. */
  requireRequestSession(request: Request): AuthenticatedSession {
    const id = this.#requests.get(request);
    const session = id ? this.#options.sessions.active(id) : null;
    if (!session) throw new AuthTransportError(401, "authentication_required");
    return session;
  }

  /** Call before handleUpgrade. Tokens in query strings and missing Origin are never accepted. */
  admitUpgrade(request: IncomingMessage): AuthenticatedSession {
    if (request.url !== "/ws") throw new AuthTransportError(403, "forbidden");
    if (!this.#sameOrigin(request)) throw new AuthTransportError(403, "forbidden");
    const session = this.#options.sessions.lookup(this.#token(request));
    if (!session) throw new AuthTransportError(401, "authentication_required");
    if (!this.#options.ready()) throw new AuthTransportError(503, "auth_unavailable");
    return session;
  }

  /**
   * Recheck in the upgrade callback, before protocol registration/initial delivery.
   * Revocation closes idle sockets too; protocol queues still MUST reauthorize.
   */
  bindSocket(socket: WebSocket, session: AuthenticatedSession): boolean {
    if (socket.readyState !== WebSocket.OPEN || this.#sockets.has(socket) ||
      this.#options.sessions.active(session.id) !== session) {
      socket.terminate(); return false;
    }
    this.#sockets.set(socket, session.id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = this.#options.sessions.subscribe(session.id, () => {
      this.#sockets.delete(socket);
      socket.close(AUTH_SOCKET_CLOSE_CODE, "Authentication required");
      // Bound uncooperative peers; final-delivery checks must stop app writes now.
      timer = setTimeout(() => socket.terminate(), 1000);
      timer.unref();
    });
    socket.once("close", () => {
      this.#sockets.delete(socket);
      unsubscribe?.();
      if (timer) clearTimeout(timer);
    });
    if (!unsubscribe) { this.#sockets.delete(socket); socket.terminate(); return false; }
    return true;
  }

  /** Required at command execution AND final outbound delivery, not just upgrade. */
  requireSocketSession(socket: WebSocket): AuthenticatedSession {
    const id = this.#sockets.get(socket);
    const session = id ? this.#options.sessions.active(id) : null;
    if (!session) throw new AuthTransportError(401, "authentication_required");
    return session;
  }

  #hasHeader(request: IncomingMessage, name: string): boolean {
    return request.rawHeaders.some((value, index) => index % 2 === 0 && value.toLowerCase() === name);
  }

  #sameHost(request: IncomingMessage): boolean {
    // The proxy must preserve browser-facing Host. No forwarded metadata is trusted.
    return header(request, "host")?.toLowerCase() === this.#host;
  }

  #sameOrigin(request: IncomingMessage): boolean {
    return this.#sameHost(request) && header(request, "origin") === this.#origin &&
      header(request, "sec-fetch-site") !== "cross-site";
  }

  #token(request: IncomingMessage): string | null {
    const cookie = header(request, "cookie");
    if (!cookie || Buffer.byteLength(cookie) > MAX_COOKIE_HEADER_BYTES) return null;
    let token: string | null = null;
    let found = false;
    for (const part of cookie.split(";")) {
      const equals = part.indexOf("=");
      if (part.slice(0, equals).trim() !== this.#cookieName || equals === -1) continue;
      if (found) return null;
      found = true;
      const candidate = part.slice(equals + 1).trim();
      token = TOKEN.test(candidate) ? candidate : null;
    }
    return token;
  }

  #cookie(token: string, expiresAt: number): string {
    const maxAge = token ? SESSION_LIFETIME_MS / 1000 : 0;
    return `${this.#cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}; Expires=${new Date(expiresAt).toUTCString()}${this.#secure ? "; Secure" : ""}`;
  }
}
