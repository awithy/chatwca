import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testAccounts } from "../fixtures/auth.js";
import { AuthorizationService, type AuthorizationOptions } from "../../src/server/auth/authorization.js";
import { SessionService, SESSION_LIFETIME_MS } from "../../src/server/auth/sessions.js";
import { AuthTransport } from "../../src/server/auth/transport.js";
import { loadAuthConfig } from "../../src/server/auth/config.js";
import { mountAuthorizedImageRoutes } from "../../src/server/auth/http-images.js";
import type { ConversationImageOwner } from "../../src/server/conversation-images.js";
import type { WorkspaceSummary } from "../../src/shared/protocol.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import type { PiConversationRuntimePort, PiRuntimeFactoryPort } from "../../src/server/pi-runtime.js";

const origin = "https://chat.example.test";
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function deferred() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }
async function setup(mountTransport = true, source?: ConversationRegistry) {
  const accounts = testAccounts(); let now = Date.now();
  const sessions = new SessionService(accounts, () => now); cleanups.push(() => sessions.dispose());
  let assigned = true; let listener: (() => void) | undefined;
  const summary = { id: "one", name: "One", securityProfile: "workspace-sandboxed", effectiveSecurityProfile: "workspace-sandboxed", usable: true } as WorkspaceSummary;
  const records = new Map<string, { workspaceId: string; securityProfile: "workspace-sandboxed"; session: object }>([
    ["live", { workspaceId: "one", securityProfile: "workspace-sandboxed", session: {} }],
    ["foreign", { workspaceId: "two", securityProfile: "workspace-sandboxed", session: {} }],
  ]);
  const authorization = new AuthorizationService({ accounts, sessions,
    workspaces: { list: () => [summary], get: () => summary, requireAvailable: vi.fn(), requireUsable: vi.fn() },
    memberships: { has: (workspace, user) => assigned && workspace === "one" && user === "member-alice", subscribe: (fn) => { listener = fn as () => void; return () => {}; } } as AuthorizationOptions["memberships"],
    registry: source ?? { get: (id) => records.get(id) }, history: { resolve: vi.fn() }, sandboxReady: () => true });
  cleanups.push(() => authorization.dispose());
  const image = { mimeType: "image/png" as const, data: Buffer.from("safe-image-canary") };
  const images = { getImage: vi.fn(() => image), getWorkspaceImage: vi.fn(async () => image) } satisfies ConversationImageOwner;
  const config = loadAuthConfig({ CHATWCA_USERS_FILE: "/operator/users.json", CHATWCA_PUBLIC_ORIGIN: origin });
  const transport = new AuthTransport({ accounts, sessions, config, ready: () => true,
    login: { authenticate: async (username, password) => password === "test-password" ? accounts.findByUsername(String(username)) ?? null : null } });
  const app = express(); if (mountTransport) app.use("/api", transport.api);
  mountAuthorizedImageRoutes(app, { transport, authorization, images: source ?? images }); app.use("/api", transport.errors);
  const server = createServer(app); await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const port = (server.address() as AddressInfo).port;
  function send(url: string, method = "GET", headers: Record<string, string> = {}, body?: string) {
    return new Promise<{ status: number; text: string; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
      const req = httpRequest({ hostname: "127.0.0.1", port, path: url, method, headers: { Host: "chat.example.test", ...headers } }, (res) => {
        const chunks: Buffer[] = []; res.on("data", (chunk: Buffer) => chunks.push(chunk)); res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(chunks).toString(), headers: res.headers }));
      }); req.on("error", reject); req.end(body);
    });
  }
  const login = await send("/api/auth/login", "POST", { Origin: origin, "Content-Type": "application/json" }, JSON.stringify({ username: source === undefined ? "alice" : "admin", password: "test-password" }));
  const cookie = login.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
  return { images, image, authorization, records, send, sessions,
    get: (url: string) => send(url, "GET", { Cookie: cookie }),
    logout: () => sessions.logout(cookie.slice(cookie.indexOf("=") + 1)),
    expire: () => { now += SESSION_LIFETIME_MS; },
    revokeRegrant: () => { assigned = false; listener?.(); assigned = true; listener?.(); } };
}
async function realRegistry(sandbox = false) {
  const root = await mkdtemp(path.join(tmpdir(), "auth-http-real-images-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, "workspace"); await mkdir(cwd);
  const sessionFile = path.join(root, "session.jsonl"); await writeFile(sessionFile, "synthetic session");
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const branch = [{ type: "message", id: "entry", message: { role: "toolResult", toolCallId: "call", toolName: "read", isError: false,
    content: [{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }] } }];
  const reader = { readFile: vi.fn(async () => ({ data: bytes, mimeType: "image/png" as const })) };
  const runtime = {
    identity: { sessionId: "live", sessionFile, cwd }, securityProfile: sandbox ? "workspace-sandboxed" : "unrestricted",
    networkPolicy: sandbox ? "isolated" : null, networkPolicySetId: null, networkPolicySet: null, effectiveHttpTools: [], effectiveConversationTools: [],
    disposed: false, sandboxFileReader: sandbox ? reader : undefined,
    session: { isStreaming: false, sessionManager: { getHeader: () => ({ timestamp: new Date(0).toISOString() }), getSessionName: () => "Images", getBranch: () => branch } },
    subscribe: () => () => {}, onSessionReplaced: () => () => {}, onFatalFailure: () => () => {}, onNetworkBlocked: () => () => {},
  } as unknown as PiConversationRuntimePort;
  const credential = path.join(cwd, "credential.png");
  const state = path.join(cwd, ".state"); await mkdir(state);
  await Promise.all([writeFile(credential, bytes), writeFile(path.join(state, "session.png"), bytes), writeFile(path.join(cwd, "safe.png"), bytes)]);
  await symlink(credential, path.join(cwd, "alias.png")); await symlink(state, path.join(cwd, "relocated-state"));
  const registry = new ConversationRegistry({ runtimeFactory: { createPersistent: async () => runtime } as unknown as PiRuntimeFactoryPort,
    protectedImagePaths: () => [credential, state] });
  await registry.create({ workspaceId: "one", cwd, sessionDirectory: null, securityProfile: sandbox ? "workspace-sandboxed" : "unrestricted",
    networkPolicy: sandbox ? "isolated" : null, networkPolicySetId: "default", effectiveNetworkPolicySetId: null, networkPolicySet: null,
    effectiveHttpTools: [], effectiveConversationTools: [] });
  return { registry, reader, runtime, credential, bytes, cwd };
}

const workspaceUrl = (id = "live", extra = "") => `/api/conversations/${id}/workspace-images?path=safe.png${extra}`;
const messageUrl = (id = "live", index = "0") => `/api/conversations/${id}/messages/entry/images/${index}`;

describe("authenticated image HTTP admission", () => {
  it("fails closed without mounted transport admission", async () => {
    const s = await setup(false);
    expect((await s.get(workspaceUrl())).status).toBe(401);
    expect((await s.get(messageUrl())).status).toBe(401);
    expect(s.images.getImage).not.toHaveBeenCalled(); expect(s.images.getWorkspaceImage).not.toHaveBeenCalled();
  });

  it("owner-admits both image routes and forwards the original internal guard", async () => {
    const s = await setup();
    for (const url of [workspaceUrl(), messageUrl()]) {
      const reply = await s.get(url); expect(reply.status).toBe(200); expect(reply.text).toBe("safe-image-canary");
      expect(reply.headers["cache-control"]).toBe("private, no-store"); expect(reply.headers["x-content-type-options"]).toBe("nosniff");
      expect(reply.headers["content-type"]).toBe("image/png"); expect(reply.headers["content-disposition"]).toBe("inline");
    }
    const workspaceArgs = s.images.getWorkspaceImage.mock.calls[0] as unknown as unknown[];
    const messageArgs = s.images.getImage.mock.calls[0] as unknown as unknown[];
    expect(workspaceArgs.slice(0, 2)).toEqual(["live", "safe.png"]); expect(messageArgs.slice(0, 3)).toEqual(["live", "entry", 0]);
    const guard = workspaceArgs[2] as { recheck(): void }; const messageGuard = messageArgs[3] as { recheck(): void };
    guard.recheck(); messageGuard.recheck(); s.revokeRegrant();
    expect(() => guard.recheck()).toThrow(); expect(() => messageGuard.recheck()).toThrow();
  });

  it("gives identical generic 404s for missing/foreign/forged ownership before image IO", async () => {
    const s = await setup(); const replies = [];
    for (const url of [workspaceUrl("foreign"), workspaceUrl("missing"), workspaceUrl("live", "&workspaceId=two"), messageUrl("foreign"), messageUrl("missing")]) replies.push(await s.get(url));
    expect(replies.map((reply) => reply.status)).toEqual([404, 404, 404, 404, 404]);
    expect(new Set(replies.map((reply) => reply.text)).size).toBe(1);
    expect(s.images.getImage).not.toHaveBeenCalled(); expect(s.images.getWorkspaceImage).not.toHaveBeenCalled();
  });

  it("bounds identifiers, index and path, rejects duplicate paths and unsafe MIME", async () => {
    const s = await setup();
    for (const url of [messageUrl("live", "9007199254740992"), messageUrl("live", "-1"), messageUrl("live", "01"), workspaceUrl("live", "&path=other.png"), `/api/conversations/live/workspace-images?path=${"x".repeat(4097)}`, workspaceUrl("bad%00id")]) expect((await s.get(url)).status).toBe(404);
    expect(s.images.getImage).not.toHaveBeenCalled(); expect(s.images.getWorkspaceImage).not.toHaveBeenCalled();
    s.images.getWorkspaceImage.mockResolvedValueOnce({ mimeType: "text/html" as never, data: Buffer.from("private bytes") });
    const reply = await s.get(workspaceUrl()); expect(reply.status).toBe(404); expect(reply.text).not.toContain("private bytes");
  });

  it.each(["revoke", "logout", "expiry", "replace"] as const)("suppresses successful and failed workspace IO after %s", async (change) => {
    for (const failed of [false, true]) {
      const s = await setup(); const entered = deferred(); const release = deferred();
      s.images.getWorkspaceImage.mockImplementationOnce(async () => { entered.resolve(); await release.promise; if (failed) throw new Error("private /operator/credential.png"); return s.image; });
      const pending = s.get(workspaceUrl()); await entered.promise;
      if (change === "revoke") s.revokeRegrant(); else if (change === "logout") s.logout(); else if (change === "expiry") s.expire(); else s.records.get("live")!.session = {};
      release.resolve(); const reply = await pending;
      expect(reply.status).toBe(change === "logout" || change === "expiry" ? 401 : 404); expect(reply.text).not.toMatch(/canary|credential|operator/);
    }
  });

  it("serves real canonical registry images and blocks direct, aliased, relocated and parent protected paths over HTTP", async () => {
    const actual = await realRegistry(); const s = await setup(true, actual.registry);
    for (const target of ["credential.png", actual.credential, "alias.png", ".state/session.png", "relocated-state/session.png", ".state", "..", "safe.png/../credential.png"]) {
      const reply = await s.get(`/api/conversations/live/workspace-images?path=${encodeURIComponent(target)}`);
      expect(reply.status, target).toBe(404); expect(reply.text).not.toContain(actual.cwd);
    }
    const safe = await s.get(workspaceUrl()); expect(safe.status).toBe(200); expect(Buffer.from(safe.text, "utf8").length).toBeGreaterThan(0);
    const message = await s.get(messageUrl()); expect(message.status).toBe(200); expect(message.headers["content-length"]).toBe(String(actual.bytes.length));
  });

  it.each([false, true])("pins real registry worker identity and session after pending IO (failure=%s)", async (failed) => {
    const actual = await realRegistry(true); const s = await setup(true, actual.registry);
    const entered = deferred(); const release = deferred();
    actual.reader.readFile.mockImplementationOnce(async () => { entered.resolve(); await release.promise; if (failed) throw new Error("private worker error"); return { data: actual.bytes, mimeType: "image/png" }; });
    const pending = s.get(workspaceUrl()); await entered.promise;
    const record = actual.registry.get("live")!; record.session = Object.create(record.session) as typeof record.session;
    release.resolve(); const reply = await pending; expect(reply.status).toBe(404); expect(reply.text).not.toMatch(/worker|private/);
    expect(actual.reader.readFile).toHaveBeenCalledOnce();
  });

  it("rechecks synchronous message image lookup before sending bytes and sanitizes exceptions", async () => {
    const s = await setup();
    s.images.getImage.mockImplementationOnce(() => { s.revokeRegrant(); return s.image; });
    const stale = await s.get(messageUrl()); expect(stale.status).toBe(404); expect(stale.text).not.toContain("canary");
    s.images.getImage.mockImplementationOnce(() => { throw new Error("private filename"); });
    const failed = await s.get(messageUrl()); expect(failed.status).toBe(404); expect(failed.text).toBe(stale.text);
  });
});
