import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";
import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { openDatabase } from "../../src/server/database.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { SessionService, SESSION_LIFETIME_MS } from "../../src/server/auth/sessions.js";
import { AuthTransport } from "../../src/server/auth/transport.js";
import { loadAuthConfig } from "../../src/server/auth/config.js";
import { BrowserConversationHistory } from "../../src/server/search/browser-service.js";
import { mountSearchRoutes } from "../../src/server/search/routes.js";
import { SearchQueryError } from "../../src/server/search/errors.js";
import type { SearchServicePort } from "../../src/server/search/service.js";
import type { ScopedSearchOptions } from "../../src/server/search/access-scope.js";
import { validateConversationReadRequest } from "../../src/server/search/read-page.js";

const origin = "https://chat.example.test";
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function deferred() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }

async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "auth-search-http-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const document = accountDocument();
  document.users.push({ id: "member-bob", username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH });
  const accounts = new AccountDirectory(document);
  let now = Date.now();
  const sessions = new SessionService(accounts, () => now);
  cleanups.push(() => sessions.dispose());
  const database = openDatabase(root, ":memory:");
  cleanups.push(() => database.close());
  for (const name of ["one", "two", "pi", "data"]) mkdirSync(path.join(root, name));
  let id = 0;
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [root], dataDirectory: path.join(root, "data"), piAgentDirectory: path.join(root, "pi"), readOnlyMounts: [] },
    sandboxAdmission: { admit: async () => {}, admitMount: async () => {} },
  });
  const one = workspaces.create({ name: "One", path: path.join(root, "one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(root, "two"), securityProfile: "workspace-sandboxed" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, ["member-alice"]);
  memberships.replace(two.id, ["member-bob"]);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces,
    registry: { get: () => undefined }, history: { resolve: vi.fn() }, sandboxReady: () => true });
  cleanups.push(() => authorization.dispose());
  const freshness = { state: "ready" as const, indexing: false, lastSucceededAt: null, errorCode: null, errorCount: 0 };
  const service = {
    search: vi.fn(async (_input: Parameters<SearchServicePort["search"]>[0], options?: ScopedSearchOptions) => ({ cached: true as const, mode: "lexical" as const, warnings: [], results: [],
      rerank: { requested: false, applied: false, reason: "not_requested" }, canaryScope: options?.scope?.workspaceIds })),
    read: vi.fn(async (input: Parameters<SearchServicePort["read"]>[0], options?: ScopedSearchOptions) => ({ ...validateConversationReadRequest(input), cached: true as const,
      workspaceName: "One", title: "Canary", titleTruncated: false, modifiedAt: 1, indexedAt: 1, generation: "1", segments: [], nextCursor: null, freshness,
      canaryScope: options?.scope?.workspaceIds })),
    status: vi.fn(async (options?: ScopedSearchOptions) => ({ ...freshness, mode: "optional" as const, available: true,
      counts: { documents: options?.scope?.workspaceIds.length ?? 2, chunks: 0 }, indexer: null })), 
    freshness: vi.fn(() => freshness), requestRefresh: vi.fn(),
  } satisfies Partial<SearchServicePort>;
  const config = loadAuthConfig({ CHATWCA_USERS_FILE: "/operator/users.json", CHATWCA_PUBLIC_ORIGIN: origin });
  const transport = new AuthTransport({ accounts, sessions, config, ready: () => true,
    login: { authenticate: async (username, password) => password === "test-password" ? accounts.findByUsername(String(username)) ?? null : null } });
  const app = express();
  app.use("/api", transport.api);
  let accepting = true;
  const browser = new BrowserConversationHistory(service as unknown as SearchServicePort, authorization);
  mountSearchRoutes(app, browser, transport, authorization, service as unknown as SearchServicePort, () => accepting);
  app.use("/api", transport.errors);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const port = (server.address() as AddressInfo).port;
  function send(url: string, method = "GET", headers: Record<string, string> = {}, body?: string) {
    return new Promise<{ status: number; json: any; text: string; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
      const req = httpRequest({ hostname: "127.0.0.1", port, path: url, method, headers: { Host: "chat.example.test", ...headers } }, (res) => {
        const chunks: Buffer[] = []; res.on("data", (chunk: Buffer) => chunks.push(chunk)); res.on("end", () => {
          const text = Buffer.concat(chunks).toString(); let json: unknown; try { json = JSON.parse(text); } catch { /* not JSON */ }
          resolve({ status: res.statusCode!, json, text, headers: res.headers });
        });
      }); req.on("error", reject); req.end(body);
    });
  }
  async function login(username = "alice") {
    const reply = await send("/api/auth/login", "POST", { Origin: origin, "Content-Type": "application/json" }, JSON.stringify({ username, password: "test-password" }));
    expect(reply.status).toBe(200);
    const headers = { Cookie: reply.headers["set-cookie"]![0]!.split(";")[0]!, Origin: origin, "X-CSRF-Token": reply.json.csrfToken, "Content-Type": "application/json" };
    return { headers, post: (url: string, input: unknown) => send(url, "POST", headers, JSON.stringify(input)), get: (url: string) => send(url, "GET", headers) };
  }
  return { service, browser, authorization, sessions, memberships, one, two, send, login,
    expire: () => { now += SESSION_LIFETIME_MS; }, stop: () => { accepting = false; } };
}

describe("authenticated browser search HTTP routes", () => {
  it("requires transport admission and Origin/CSRF for all POSTs before retrieval", async () => {
    const s = await setup();
    expect((await s.send("/api/search/status")).status).toBe(401);
    const user = await s.login();
    for (const url of ["/api/search", "/api/search/read", "/api/search/refresh", "/api/search/rebuild"]) {
      const reply = await s.send(url, "POST", { Cookie: user.headers.Cookie, "Content-Type": "application/json" }, "{}");
      expect(reply.status).toBe(403);
    }
    expect(s.service.search).not.toHaveBeenCalled(); expect(s.service.read).not.toHaveBeenCalled(); expect(s.service.requestRefresh).not.toHaveBeenCalled();
  });

  it("uses server-owned scopes, scoped status and reads; rejects foreign and forged scope bodies", async () => {
    const s = await setup(); const user = await s.login();
    const result = await user.post("/api/search", { query: "canary" });
    expect(result.status).toBe(200); expect(result.json.canaryScope).toEqual([s.one.id]);
    expect(result.headers["cache-control"]).toBe("private, no-store");
    expect((await user.get("/api/search/status")).json.indexer).toBeNull();
    expect((await user.post("/api/search/read", { workspaceId: s.one.id, sessionId: "persisted" })).json.canaryScope).toEqual([s.one.id]);
    const calls = s.service.search.mock.calls.length;
    expect((await user.post("/api/search", { query: "canary", workspaceId: s.two.id })).status).toBe(404);
    expect((await user.post("/api/search", { query: "canary", scope: { workspaceIds: [s.two.id] } })).status).toBe(400);
    expect(s.service.search).toHaveBeenCalledTimes(calls);
    const readCalls = s.service.read.mock.calls.length;
    expect((await user.post("/api/search/read", { workspaceId: s.two.id, sessionId: "persisted", cursor: "forged" })).status).toBe(400);
    expect((await user.post("/api/search/read", { workspaceId: s.two.id, sessionId: "persisted" })).status).toBe(404);
    expect(s.service.read).toHaveBeenCalledTimes(readCalls);
    const bob = await s.login("bob");
    expect((await bob.post("/api/search", { query: "canary" })).json.canaryScope).toEqual([s.two.id]);
    expect((await bob.post("/api/search/read", { workspaceId: s.one.id, sessionId: "persisted" })).status).toBe(404);
    const admin = await s.login("admin");
    expect((await admin.post("/api/search", { query: "canary" })).json.canaryScope).toEqual([s.one.id, s.two.id]);
    expect((await admin.get("/api/search/status")).json.counts.documents).toBe(2);
    expect(s.service.status.mock.calls.at(-1)?.[0]?.scope).toBeUndefined();
  });

  it("preserves an empty server scope and redacted status instead of global fallback", async () => {
    const s = await setup(); const user = await s.login();
    s.memberships.replace(s.one.id, []);
    const result = await user.post("/api/search", { query: "canary" });
    expect(result.status).toBe(200); expect(result.json.results).toEqual([]); expect(result.json.canaryScope).toEqual([]);
    const status = await user.get("/api/search/status");
    expect(status.json.counts).toEqual({ documents: 0, chunks: 0 }); expect(status.json.indexer).toBeNull();
    expect(s.service.freshness.mock.calls.every((args) => (args as unknown[])[0] !== undefined)).toBe(true);
  });

  it("suppresses admin acknowledgement after logout without undoing admitted shared refresh", async () => {
    const s = await setup(); const admin = await s.login("admin");
    s.service.requestRefresh.mockImplementationOnce(() => {
      s.sessions.logout(admin.headers.Cookie.slice(admin.headers.Cookie.indexOf("=") + 1));
    });
    const reply = await admin.post("/api/search/refresh", {});
    expect(reply.status).toBe(401); expect(reply.text).not.toContain("accepted"); expect(s.service.requestRefresh).toHaveBeenCalledOnce();
  });

  it.each(["refresh", "rebuild"] as const)("admits %s synchronously only for admins", async (action) => {
    const s = await setup(); const user = await s.login();
    expect((await user.post(`/api/search/${action}`, { workspaceId: s.one.id })).status).toBe(403);
    expect(s.service.requestRefresh).not.toHaveBeenCalled();
    const admin = await s.login("admin");
    expect((await admin.post(`/api/search/${action}`, { workspaceId: s.one.id })).status).toBe(202);
    expect(s.service.requestRefresh).toHaveBeenCalledWith({ workspaceId: s.one.id, rebuild: action === "rebuild" });
  });

  it.each(["search", "read", "status"] as const)("suppresses %s success and failed IO after revoke/regrant", async (action) => {
    for (const failed of [false, true]) {
      const s = await setup(); const user = await s.login(); const entered = deferred(); const release = deferred();
      s.service[action].mockImplementationOnce(async () => { entered.resolve(); await release.promise; if (failed) throw new Error("secret native diagnostic"); return { secret: "stale canary" } as never; });
      const pending = action === "status" ? user.get("/api/search/status") : user.post(action === "read" ? "/api/search/read" : "/api/search", action === "read" ? { workspaceId: s.one.id, sessionId: "persisted" } : { query: "canary" });
      await entered.promise; s.memberships.replace(s.one.id, []); s.memberships.replace(s.one.id, ["member-alice"]); release.resolve();
      const reply = await pending; expect(reply.status).toBe(403); expect(reply.json).toEqual({ error: { code: "access_changed" } }); expect(reply.text).not.toMatch(/canary|secret|diagnostic/);
    }
  });

  it("retains the adapter's original final recheck rather than replacing it with a fresh receipt", async () => {
    const s = await setup(); const user = await s.login();
    vi.spyOn(s.browser, "search").mockResolvedValueOnce({ response: { results: [], secret: "canary" } as never, recheck: () => { throw new SearchQueryError("search_scope_unavailable"); } });
    const reply = await user.post("/api/search", { query: "canary" });
    expect(reply.status).toBe(404); expect(reply.text).not.toContain("canary");
  });

  it("rechecks expired sessions on failed retrieval and sanitizes parser/native failures", async () => {
    const s = await setup(); const user = await s.login(); const entered = deferred(); const release = deferred();
    s.service.search.mockImplementationOnce(async () => { entered.resolve(); await release.promise; throw new Error("private filename"); });
    const pending = user.post("/api/search", { query: "canary" }); await entered.promise; s.expire(); release.resolve();
    expect((await pending).status).toBe(401);
    const fresh = await s.login();
    const malformed = await s.send("/api/search", "POST", fresh.headers, '{"private secret":');
    expect(malformed.status).toBe(400); expect(malformed.text).not.toContain("private");
    s.service.search.mockRejectedValueOnce(new SearchQueryError("search_disabled"));
    expect((await fresh.post("/api/search", { query: "canary" })).json).toEqual({ error: { code: "search_disabled" } });
    s.stop(); expect((await fresh.get("/api/search/status")).status).toBe(503);
  });
});
