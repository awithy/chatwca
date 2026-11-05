import { request as httpRequest, createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { Value } from "@sinclair/typebox/value";
import express, { type Request } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import { AccountDirectoryResponseSchema, AuthSessionResponseSchema, AuthHttpErrorResponseSchema, LoginRequestSchema } from "../../src/shared/auth.js";
import { loadAuthConfig } from "../../src/server/auth/config.js";
import { LoginThrottledError, LoginVerifier } from "../../src/server/auth/login.js";
import { MAX_SESSIONS_PER_ACCOUNT, SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { AUTH_SOCKET_CLOSE_CODE, AuthTransport, AuthTransportError, MAX_COOKIE_HEADER_BYTES, MAX_LOGIN_BODY_BYTES } from "../../src/server/auth/transport.js";
import { testAccounts } from "../fixtures/auth.js";

const PUBLIC_ORIGIN = "https://chat.example.test";
const HOST = "chat.example.test";
const cleanups: Array<() => Promise<void>> = [];

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: any;
}

async function setup(options: { realLogin?: boolean; local?: boolean } = {}) {
  const accounts = testAccounts();
  let now = Date.now();
  let ready = true;
  const sessions = new SessionService(accounts, () => now);
  const authenticate = vi.fn(async (username: unknown, password: unknown) =>
    password === "test-password" ? accounts.findByUsername(String(username)) ?? null : null);
  const login = options.realLogin ? await LoginVerifier.create(accounts) : { authenticate };
  const publicOrigin = options.local ? "http://localhost:8787" : PUBLIC_ORIGIN;
  const host = new URL(publicOrigin).host;
  const config = loadAuthConfig({ CHATWCA_USERS_FILE: "/operator/users.json", CHATWCA_PUBLIC_ORIGIN: publicOrigin });
  const auth = new AuthTransport({ config, accounts, sessions, login, ready: () => ready });
  const app = express();
  app.use("/api", auth.api);
  let delivered = 0;
  let admittedRequest: Request | undefined;
  let finish: (() => void) | undefined;
  app.get("/api/private", (request, response) => {
    admittedRequest = request;
    const session = auth.requireRequestSession(request);
    delivered++;
    response.json({ userId: session.principal.id });
  });
  app.get("/api/delayed", async (request, response) => {
    admittedRequest = request;
    await new Promise<void>((resolve) => { finish = resolve; });
    auth.requireRequestSession(request);
    delivered++;
    response.json({ privateData: true });
  });
  app.post("/api/mutate", (request, response) => {
    auth.requireRequestSession(request);
    delivered++;
    response.json({ changed: true });
  });
  app.get("/api/internal-failure", () => { throw new Error("private diagnostic material"); });
  app.use("/api", auth.errors);
  app.use("/api", (_request, response) => { response.status(404).json({ error: { code: "not_found" } }); });
  app.get("/", (_request, response) => { response.send("public login assets"); });
  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const sockets: WebSocket[] = [];
  let beforeBind: (() => void) | undefined;
  const rejectedBindings: WebSocket[] = [];
  server.on("upgrade", (request, socket, head) => {
    try {
      const session = auth.admitUpgrade(request);
      wss.handleUpgrade(request, socket, head, (client) => {
        beforeBind?.();
        if (!auth.bindSocket(client, session)) { rejectedBindings.push(client); return; }
        sockets.push(client);
        client.send(JSON.stringify({ userId: auth.requireSocketSession(client).principal.id }));
      });
    } catch (error) {
      const status = error instanceof AuthTransportError ? error.status : 500;
      socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(async () => {
    finish?.();
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    sessions.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function send(path: string, method = "GET", headers: Record<string, string | string[]> = {}, body?: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const request = httpRequest({ hostname: "127.0.0.1", port, path, method, headers: { Host: host, ...headers } }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown;
          try { json = JSON.parse(text); } catch { /* Static/204 response. */ }
          resolve({ status: response.statusCode!, headers: response.headers, text, json });
        });
      });
      request.on("error", reject);
      request.end(body);
    });
  }
  const loginRequest = (input: unknown = { username: "admin", password: "test-password" }, headers: Record<string, string | string[]> = {}) =>
    send("/api/auth/login", "POST", { Origin: publicOrigin, "Content-Type": "application/json", ...headers }, JSON.stringify(input));
  const browser = (userId = "operator") => {
    const issued = sessions.issue(userId);
    return { ...issued, cookie: `${config.cookieSecure ? "__Host-chatwca_session" : "chatwca_session"}=${issued.token}` };
  };
  const connect = (cookie?: string, origin: string | null = publicOrigin, path = "/ws", extra: Record<string, string> = {}) => new Promise<{ client: WebSocket; first?: any; status?: number; closed?: number }>((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
      headers: { Host: host, ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}), ...extra },
    });
    client.once("error", reject);
    client.once("unexpected-response", (_request, response) => {
      response.resume();
      // An unexpected-response listener takes ownership of handshake cleanup.
      response.once("end", () => { client.removeListener("error", reject); client.on("error", () => {}); client.terminate(); resolve({ client, status: response.statusCode! }); });
    });
    client.once("message", (data) => resolve({ client, first: JSON.parse(String(data)) }));
    client.once("close", (code) => resolve({ client, closed: code }));
  });
  return { accounts, auth, sessions, authenticate, server, sockets, send, loginRequest, browser, connect, rejectedBindings,
    setBeforeBind: (callback: () => void) => { beforeBind = callback; },
    origin: publicOrigin, host, get delivered() { return delivered; }, get admittedRequest() { return admittedRequest; },
    advance: (ms: number) => { now += ms; }, setReady: (value: boolean) => { ready = value; },
    release: () => finish?.(), get waiting() { return finish !== undefined; },
  };
}

afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function cookie(reply: Reply): string { return reply.headers["set-cookie"]![0]!.split(";")[0]!; }
function closed(client: WebSocket): Promise<number> { return new Promise((resolve) => client.once("close", (code) => resolve(code))); }

// Real HTTP requests with a browser-facing Host/Origin and an HTTP backend. No
// trust-proxy or synthetic anonymous principal is involved in these fixtures.
describe("HTTP authentication boundary", () => {
  it("only exposes minimal readiness and login assets publicly; all other API paths/verbs require a session", async () => {
    const s = await setup();
    expect((await s.send("/")).text).toBe("public login assets");
    expect((await s.send("/api/health")).json).toEqual({ ready: true });
    s.setReady(false);
    expect((await s.send("/api/health")).json).toEqual({ ready: false });
    for (const [path, method] of [["/api/private", "GET"], ["/api/missing", "GET"], ["/api/health/extra", "GET"],
      ["/api/health/", "GET"], ["/api/HEALTH", "GET"], ["/api/health", "POST"], ["/api/auth/login", "GET"],
      ["/api/auth/session", "GET"], ["/api/admin/accounts", "GET"], ["/api/private", "OPTIONS"]]) {
      const response = await s.send(path!, method!);
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(Value.Check(AuthHttpErrorResponseSchema, response.json)).toBe(true);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    }
    expect(s.delivered).toBe(0);
  });

  it("uses real native verification and safe session/account projections behind an HTTPS proxy", async () => {
    const s = await setup({ realLogin: true });
    const reply = await s.loginRequest();
    expect(reply.status).toBe(200);
    expect(Value.Check(AuthSessionResponseSchema, reply.json)).toBe(true);
    expect(reply.json.user).toEqual({ id: "operator", username: "admin", role: "admin" });
    const set = reply.headers["set-cookie"]![0]!;
    expect(set).toContain("__Host-chatwca_session=");
    for (const flag of ["Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=259200", "Secure", "Expires="]) expect(set).toContain(flag);
    expect(set).not.toMatch(/Domain=/i);
    expect(reply.text).not.toContain(cookie(reply).split("=")[1]);
    expect(reply.text).not.toMatch(/passwordHash|argon2|createdAt|"id":"[a-f0-9]{64}"/);
    const headers = { Cookie: cookie(reply) };
    expect((await s.send("/api/auth/session", "GET", headers)).json).toEqual(reply.json);
    const directory = await s.send("/api/admin/accounts", "GET", headers);
    expect(directory.status).toBe(200);
    expect(Value.Check(AccountDirectoryResponseSchema, directory.json)).toBe(true);
    expect(directory.text).not.toContain("argon2");
    expect(directory.json.accounts).toHaveLength(2);
  });

  it("returns identical wrong-password and unknown-username failures", async () => {
    const s = await setup({ realLogin: true });
    const wrong = await s.loginRequest({ username: "admin", password: "wrong-password" });
    const unknown = await s.loginRequest({ username: "missing", password: "wrong-password" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.json).toEqual({ error: { code: "invalid_credentials" } });
    expect(unknown.json).toEqual(wrong.json);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    expect(unknown.headers["set-cookie"]).toBeUndefined();
  });

  it("uses a non-Secure host-only cookie only in explicitly configured local HTTP development", async () => {
    const s = await setup({ local: true });
    const reply = await s.loginRequest();
    expect(reply.status).toBe(200);
    expect(reply.headers["set-cookie"]![0]).toMatch(/^chatwca_session=/);
    expect(reply.headers["set-cookie"]![0]).not.toContain("Secure");
    expect((await s.send("/api/private", "GET", { Cookie: cookie(reply) })).status).toBe(200);
  });

  it.each([undefined, "null", "https://evil.example", `${PUBLIC_ORIGIN}/`, "https://CHAT.EXAMPLE.TEST", `${PUBLIC_ORIGIN}:443`])(
    "rejects missing/non-exact login Origin %s before verification", async (origin) => {
      const s = await setup();
      const response = await s.send("/api/auth/login", "POST", { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, '{"username":"admin","password":"test-password"}');
      expect(response.status).toBe(403);
      expect(s.authenticate).not.toHaveBeenCalled();
    });

  it("rejects Host/Origin spoofing, duplicate origins and cross-site login, ignoring forwarding headers", async () => {
    const s = await setup();
    for (const headers of [
      { Host: "evil.example", "X-Forwarded-Host": HOST },
      { Origin: "https://evil.example", Host: "evil.example", "X-Forwarded-Host": HOST, "X-Forwarded-Proto": "https" },
      { Origin: [PUBLIC_ORIGIN, PUBLIC_ORIGIN] },
      { "Sec-Fetch-Site": "cross-site" },
    ]) expect((await s.loginRequest(undefined, headers)).status).toBe(403);
    expect(s.authenticate).not.toHaveBeenCalled();
  });

  it("bounds JSON and returns sanitized malformed/content-type errors without cookies", async () => {
    const s = await setup();
    const secret = "do-not-echo-this-password";
    for (const [body, headers, status] of [
      [`{\"password\":\"${secret}\",`, {}, 400],
      [JSON.stringify({ username: "admin", password: "x".repeat(MAX_LOGIN_BODY_BYTES) }), {}, 413],
      [secret, { "Content-Type": "text/plain" }, 415],
      [secret, { "Content-Type": "application/json; charset=latin1" }, 415],
      [secret, { "Content-Encoding": "gzip" }, 415],
      ["[]", {}, 400],
      ["null", {}, 400],
      ['{"username":"admin","password":"test-password","role":"admin"}', {}, 400],
    ] as const) {
      const response = await s.send("/api/auth/login", "POST", { Origin: PUBLIC_ORIGIN, "Content-Type": "application/json", ...headers }, body);
      expect(response.status).toBe(status);
      expect(Value.Check(AuthHttpErrorResponseSchema, response.json)).toBe(true);
      expect(response.text).not.toContain(secret);
      expect(response.text).not.toMatch(/SyntaxError|stack|argon2/);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    expect(s.authenticate).not.toHaveBeenCalled();
  });

  it("preserves exact login inputs and rejects extra fields rather than adopting client identity", async () => {
    const s = await setup();
    await s.loginRequest({ username: "Alice", password: " p\u00e4ss " });
    expect(s.authenticate).toHaveBeenCalledExactlyOnceWith("Alice", " p\u00e4ss ");
    for (const extra of ["userId", "author", "principal", "role", "csrfToken"]) {
      expect((await s.loginRequest({ username: "admin", password: "test-password", [extra]: "operator" })).status).toBe(400);
    }
    expect(s.authenticate).toHaveBeenCalledTimes(1);
    expect(Value.Check(LoginRequestSchema, { username: "admin", password: "test-password", role: "admin" })).toBe(false);
    expect(Value.Check(LoginRequestSchema, { username: "admin\n", password: "test-password" })).toBe(false);
  });

  it("maps verifier admission, internal faults and session capacity to bounded safe responses", async () => {
    const s = await setup();
    s.authenticate.mockRejectedValueOnce(new LoginThrottledError(1001));
    const throttle = await s.loginRequest();
    expect(throttle.status).toBe(429);
    expect(throttle.headers["retry-after"]).toBe("2");
    expect(throttle.json).toEqual({ error: { code: "login_throttled" } });
    s.authenticate.mockRejectedValueOnce(new Error("native secret diagnostic"));
    const failure = await s.loginRequest();
    expect(failure.status).toBe(503);
    expect(failure.text).not.toContain("secret");
    for (let i = 0; i < MAX_SESSIONS_PER_ACCOUNT; i++) s.browser();
    const capacity = await s.loginRequest();
    expect(capacity.status).toBe(503);
    expect(capacity.headers["retry-after"]).toBe("60");
    expect(capacity.headers["set-cookie"]).toBeUndefined();
  });

  it("does not issue sessions if readiness changes while native verification is pending", async () => {
    const s = await setup();
    let release!: (principal: NonNullable<ReturnType<typeof s.accounts.findById>> | null) => void;
    s.authenticate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const response = s.loginRequest();
    await vi.waitFor(() => expect(s.authenticate).toHaveBeenCalled());
    s.setReady(false);
    release(s.accounts.findById("operator")!);
    const result = await response;
    expect(result.status).toBe(503);
    expect(result.headers["set-cookie"]).toBeUndefined();
  });

  it("does not create a session for a disconnected login request", async () => {
    const s = await setup();
    let release!: (principal: NonNullable<ReturnType<typeof s.accounts.findById>>) => void;
    s.authenticate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const issue = vi.spyOn(s.sessions, "issue");
    const port = (s.server.address() as AddressInfo).port;
    const request = httpRequest({ hostname: "127.0.0.1", port, path: "/api/auth/login", method: "POST",
      headers: { Host: HOST, Origin: PUBLIC_ORIGIN, "Content-Type": "application/json" } });
    request.on("error", () => {});
    request.end('{"username":"admin","password":"test-password"}');
    await vi.waitFor(() => expect(s.authenticate).toHaveBeenCalled());
    request.destroy();
    await vi.waitFor(async () => {
      const count = await new Promise<number>((resolve, reject) => s.server.getConnections((error, count) => error ? reject(error) : resolve(count)));
      expect(count).toBe(0);
    });
    release(s.accounts.findById("operator")!);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(issue).not.toHaveBeenCalled();
  });

  it("requires CSRF plus exact Origin for logout and every downstream mutation", async () => {
    const s = await setup();
    const b = s.browser();
    for (const path of ["/api/auth/logout", "/api/mutate"]) {
      for (const headers of [
        {}, { Origin: PUBLIC_ORIGIN }, { "X-CSRF-Token": b.session.csrfToken },
        { Origin: PUBLIC_ORIGIN, "X-CSRF-Token": "x".repeat(43) },
        { Origin: "https://evil.example", "X-CSRF-Token": b.session.csrfToken },
        { Origin: PUBLIC_ORIGIN, "X-CSRF-Token": [b.session.csrfToken, b.session.csrfToken] },
      ]) expect((await s.send(path, "POST", { Cookie: b.cookie, ...headers })).status).toBe(403);
    }
    expect(s.delivered).toBe(0);
    expect(s.sessions.lookup(b.token)).not.toBeNull();
    const headers = { Cookie: b.cookie, Origin: PUBLIC_ORIGIN, "X-CSRF-Token": b.session.csrfToken };
    for (const contentHeaders of [{ "Content-Type": "text/plain" }, {}, { "Content-Type": "application/json", "Content-Encoding": "gzip" }]) {
      expect((await s.send("/api/mutate", "POST", { ...headers, ...contentHeaders }, "{}")).status).toBe(415);
    }
    expect((await s.send("/api/mutate", "POST", headers)).status).toBe(200);
    expect(s.delivered).toBe(1);
    const logout = await s.send("/api/auth/logout", "POST", headers);
    expect(logout.status).toBe(204);
    expect(logout.headers["set-cookie"]![0]).toContain("Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure");
    expect(s.sessions.lookup(b.token)).toBeNull();
    expect((await s.send("/api/private", "GET", { Cookie: b.cookie })).status).toBe(401);
  });

  it("does not admit bearer query/header credentials, duplicate/malformed/oversized cookies, or identity headers", async () => {
    const s = await setup();
    const b = s.browser();
    for (const headers of [
      { Authorization: `Bearer ${b.token}` }, { "X-User": "admin", "X-Role": "admin" },
      { Cookie: `${b.cookie}; ${b.cookie}` }, { Cookie: [b.cookie, b.cookie] },
      { Cookie: `__Host-chatwca_session=%${b.token}` }, { Cookie: `chatwca_session=${b.token}` },
      { Cookie: `${b.cookie}; unrelated=${"x".repeat(MAX_COOKIE_HEADER_BYTES)}` },
    ]) expect((await s.send(`/api/private?token=${b.token}`, "GET", headers)).status).toBe(401);
    expect(s.delivered).toBe(0);
    expect((await s.send("/api/private", "GET", { Cookie: `unrelated=x; ${b.cookie}` })).status).toBe(200);
  });

  it("lets users read only their own identity, not the directory, regardless of claimed role", async () => {
    const s = await setup();
    const b = s.browser("member-alice");
    const headers = { Cookie: b.cookie, "X-Role": "admin", "X-User": "admin" };
    const reply = await s.send("/api/auth/session", "GET", headers);
    expect(reply.json.user).toEqual({ id: "member-alice", username: "alice", role: "user" });
    expect(reply.json.capabilities).toEqual({ canAdminister: false });
    expect((await s.send("/api/admin/accounts", "GET", headers)).status).toBe(403);
    expect((await s.send("/api/auth/session", "GET", { ...headers, Origin: "https://evil.example" })).status).toBe(403);
  });

  it("rotates the presented browser token across accounts, without revoking a separate device", async () => {
    const s = await setup();
    const old = s.browser();
    const device = s.browser();
    const reply = await s.loginRequest({ username: "alice", password: "test-password" }, { Cookie: old.cookie });
    expect(reply.status).toBe(200);
    expect(s.sessions.lookup(old.token)).toBeNull();
    expect(s.sessions.lookup(device.token)).not.toBeNull();
    expect((await s.send("/api/auth/session", "GET", { Cookie: cookie(reply) })).json.user.username).toBe("alice");
  });

  it("failed login preserves the presented session, while rotation invalidates its old CSRF token", async () => {
    const s = await setup();
    const b = s.browser();
    const failed = await s.loginRequest({ username: "admin", password: "wrong" }, { Cookie: b.cookie });
    expect(failed.status).toBe(401);
    expect(s.sessions.lookup(b.token)).not.toBeNull();
    const rotated = await s.loginRequest(undefined, { Cookie: b.cookie });
    expect(rotated.status).toBe(200);
    expect(rotated.json.csrfToken).not.toBe(b.session.csrfToken);
    expect((await s.send("/api/mutate", "POST", { Cookie: cookie(rotated), Origin: PUBLIC_ORIGIN, "X-CSRF-Token": b.session.csrfToken })).status).toBe(403);
    expect(s.delivered).toBe(0);
  });

  it("sanitizes downstream faults and post-IO admission errors through its final API error handler", async () => {
    const s = await setup();
    const response = await s.send("/api/internal-failure", "GET", { Cookie: s.browser().cookie });
    expect(response.status).toBe(503);
    expect(response.json).toEqual({ error: { code: "auth_unavailable" } });
    expect(response.text).not.toMatch(/private diagnostic|stack|Error:/);
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("does not accept copied request objects as previously admitted sessions", async () => {
    const s = await setup();
    const b = s.browser();
    expect((await s.send("/api/private", "GET", { Cookie: b.cookie })).status).toBe(200);
    expect(() => s.auth.requireRequestSession(Object.create(s.admittedRequest!))).toThrow(AuthTransportError);
  });

  it("rechecks expiry without sliding it and suppresses an in-flight HTTP result after logout", async () => {
    const s = await setup();
    const b = s.browser();
    s.advance(SESSION_LIFETIME_MS - 1);
    expect((await s.send("/api/private", "GET", { Cookie: b.cookie })).status).toBe(200);
    expect(s.sessions.lookup(b.token)?.expiresAt).toBe(b.session.expiresAt);
    s.advance(1);
    expect((await s.send("/api/private", "GET", { Cookie: b.cookie })).status).toBe(401);
    const next = s.browser();
    const pending = s.send("/api/delayed", "GET", { Cookie: next.cookie });
    await vi.waitFor(() => expect(s.waiting).toBe(true));
    s.sessions.logout(next.token);
    expect(() => s.auth.requireRequestSession(s.admittedRequest!)).toThrow(AuthTransportError);
    s.release();
    expect((await pending).status).toBe(401);
    expect(s.delivered).toBe(1);
  });
});

describe("authenticated WebSocket admission and session binding", () => {
  it("requires an exact configured Origin, correct Host and a cookie, with no query-token bypass", async () => {
    const s = await setup();
    const b = s.browser();
    for (const [cookie, origin, path, extra, status] of [
      [undefined, PUBLIC_ORIGIN, "/ws", {}, 401],
      [b.cookie, null, "/ws", {}, 403],
      [b.cookie, "https://evil.example", "/ws", {}, 403],
      [b.cookie, `${PUBLIC_ORIGIN}/`, "/ws", {}, 403],
      [b.cookie, PUBLIC_ORIGIN, "/ws", { Host: "evil.example", "X-Forwarded-Host": HOST }, 403],
      [undefined, PUBLIC_ORIGIN, `/ws?token=${b.token}`, {}, 403],
      [b.cookie, PUBLIC_ORIGIN, "/ws?ignored=true", {}, 403],
    ] as const) expect((await s.connect(cookie, origin, path, extra)).status).toBe(status);
    expect(s.sockets).toHaveLength(0);
    const connected = await s.connect(b.cookie);
    expect(connected.first).toEqual({ userId: "operator" });
    expect(s.auth.requireSocketSession(s.sockets[0]!).id).toBe(b.session.id);
    connected.client.terminate();
  });

  it("logs out all tabs of one session and suppresses queued command/delivery access, not another device", async () => {
    const s = await setup();
    const b = s.browser();
    const device = s.browser();
    const tab1 = await s.connect(b.cookie);
    const tab2 = await s.connect(b.cookie);
    const other = await s.connect(device.cookie);
    const closes = [closed(tab1.client), closed(tab2.client)];
    const logout = await s.send("/api/auth/logout", "POST", { Cookie: b.cookie, Origin: PUBLIC_ORIGIN, "X-CSRF-Token": b.session.csrfToken });
    expect(logout.status).toBe(204);
    expect(() => s.auth.requireSocketSession(s.sockets[0]!)).toThrow(AuthTransportError);
    expect(() => s.auth.requireSocketSession(s.sockets[1]!)).toThrow(AuthTransportError);
    expect(s.auth.requireSocketSession(s.sockets[2]!).id).toBe(device.session.id);
    expect(await Promise.all(closes)).toEqual([AUTH_SOCKET_CLOSE_CODE, AUTH_SOCKET_CLOSE_CODE]);
    other.client.terminate();
  });

  it("rotating the cookie closes existing tabs, even when switching account", async () => {
    const s = await setup();
    const b = s.browser();
    const tab = await s.connect(b.cookie);
    const close = closed(tab.client);
    const reply = await s.loginRequest({ username: "alice", password: "test-password" }, { Cookie: b.cookie });
    expect(await close).toBe(AUTH_SOCKET_CLOSE_CODE);
    expect(() => s.auth.requireSocketSession(s.sockets[0]!)).toThrow(AuthTransportError);
    const next = await s.connect(cookie(reply));
    expect(next.first).toEqual({ userId: "member-alice" });
    next.client.terminate();
  });

  it("rejects a retained upgrade view if logout wins before socket binding", async () => {
    const s = await setup();
    const b = s.browser();
    // Revoke after successful admission but before binding the new real socket.
    s.setBeforeBind(() => s.sessions.logout(b.token));
    const connected = await s.connect(b.cookie);
    expect(connected.closed).toBe(1006);
    expect(s.sockets).toHaveLength(0);
    expect(s.rejectedBindings).toHaveLength(1);
    expect(() => s.auth.requireSocketSession(s.rejectedBindings[0]!)).toThrow(AuthTransportError);
  });

  it("idle sockets close at absolute expiry through the session scheduler", async () => {
    const s = await setup();
    const b = s.browser();
    const tab = await s.connect(b.cookie);
    const close = closed(tab.client);
    // Move only the service clock; run just its expiry timer with fake timers.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // Reissue schedules the service timer under the fake clock.
      const replacement = s.sessions.issue("operator", b.token);
      expect(await close).toBe(AUTH_SOCKET_CLOSE_CODE);
      const next = await s.connect(`__Host-chatwca_session=${replacement.token}`);
      const expires = closed(next.client);
      s.advance(SESSION_LIFETIME_MS);
      vi.advanceTimersByTime(SESSION_LIFETIME_MS);
      expect(await expires).toBe(AUTH_SOCKET_CLOSE_CODE);
      expect(() => s.auth.requireSocketSession(s.sockets[1]!)).toThrow(AuthTransportError);
    } finally { vi.useRealTimers(); }
  });

  it("shutdown revokes socket admissions and closes current connections", async () => {
    const s = await setup();
    const tab = await s.connect(s.browser().cookie);
    const close = closed(tab.client);
    s.sessions.dispose();
    expect(await close).toBe(AUTH_SOCKET_CLOSE_CODE);
    expect(() => s.auth.requireSocketSession(s.sockets[0]!)).toThrow(AuthTransportError);
  });
});
