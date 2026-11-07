import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect, vi } from "vitest";
import WebSocket from "ws";

import { loadConfig } from "../../src/server/config.js";
import { startChatWcaServer } from "../../src/server/index.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "./auth.js";
import { AUTH_STARTUP_ORIGIN, createStartupAuth, loginStartupAdmin } from "./auth-startup.js";

export const SAFE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
export const SAFE_TEXT = "ordinary-member-safe-worker-canary\n";
export const MEMBER_IDS = ["member-alice", "member-peer"];
export function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

type CommandInput<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
export interface MemberSocket { readonly ws: WebSocket; readonly messages: ServerMessage[] }
let sequence = 0;
export async function command(client: MemberSocket, input: CommandInput): Promise<ServerMessage> {
  const requestId = `sandbox-member-${++sequence}`;
  client.ws.send(JSON.stringify({ ...input, requestId }));
  await expect.poll(() => client.messages.some((message) => "requestId" in message && message.requestId === requestId), { timeout: 15_000 }).toBe(true);
  const response = client.messages.find((message) => "requestId" in message && message.requestId === requestId);
  if (!response) throw new Error("Missing correlated response");
  return response;
}

/** Default startup composition, host validation, functional probe, path admission,
 * native SQLite/Pi, auth, namespaces and managed helper. ONLY provider IO is faux.
 * No ambient process environment/config/accounts or shared ModelRuntime are loaded. */
export async function authenticatedSandboxMembers(networkPolicy: "isolated" | "managed-egress") {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-auth-members-"));
  const work = path.join(root, "work");
  const alicePath = path.join(work, "alice");
  const bobPath = path.join(work, "bob");
  const reference = path.join(root, "reference");
  const pi = path.join(root, "pi");
  for (const directory of [work, alicePath, bobPath, reference, pi]) mkdirSync(directory, { recursive: true });
  const auth = createStartupAuth(root);
  writeFileSync(auth.usersFile, JSON.stringify({ ...accountDocument(), users: [...accountDocument().users,
    ...([["member-bob", "bob"], ["member-peer", "peer"], ["member-zero", "zero"]] as const).map(([id, username]) => ({ id, username, role: "user", passwordHash: TEST_PASSWORD_HASH })),
  ] }), { mode: 0o600 });
  for (const directory of [alicePath, bobPath, reference]) {
    writeFileSync(path.join(directory, "safe.png"), SAFE_PNG);
    writeFileSync(path.join(directory, "safe.txt"), SAFE_TEXT);
    symlinkSync(auth.usersFile, path.join(directory, "credential.png"));
    symlinkSync(path.dirname(auth.usersFile), path.join(directory, "operator"));
  }
  const faux = fauxProvider({ provider: `auth-members-${randomUUID()}`, tokensPerSecond: 100_000 });
  const models = async (filename: string) => {
    const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, filename) });
    runtime.registerNativeProvider(faux.provider);
    return runtime;
  };
  const originalCreate = PiRuntimeFactory.create.bind(PiRuntimeFactory);
  const create = vi.spyOn(PiRuntimeFactory, "create").mockImplementation(async (options) => originalCreate({
    ...options,
    modelRuntime: await models("models.json"), strictModelRuntime: await models("strict-models.json"),
    sessionOptions: () => ({ model: faux.getModel() }),
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }) }),
  }));
  const config = loadConfig({
    CHATWCA_HOST: "127.0.0.1", CHATWCA_PORT: "8787", CHATWCA_DATA_DIR: path.join(root, "data"),
    PI_CODING_AGENT_DIR: pi, CHATWCA_SANDBOX_MODE: "required", CHATWCA_WORKSPACE_ROOTS: JSON.stringify([work]),
    CHATWCA_MANAGED_EGRESS_MODE: networkPolicy === "managed-egress" ? "optional" : "disabled",
    CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.invalid"]', CHATWCA_SEARCH_MODE: "disabled",
  });
  const sockets: WebSocket[] = [];
  let server: Awaited<ReturnType<typeof startChatWcaServer>>;
  try {
    server = await startChatWcaServer({
      loadConfiguration: () => config, loadAuthConfiguration: () => auth, serverVersion: "real-auth-members-test",
      listen: (created) => new Promise<void>((resolve, reject) => {
        created.httpServer.once("error", reject);
        created.httpServer.listen(0, "127.0.0.1", () => { created.httpServer.off("error", reject); resolve(); });
      }),
    });
  } catch (error) { create.mockRestore(); rmSync(root, { recursive: true, force: true }); throw error; }
  const address = server.httpServer.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const headers = { Host: new URL(AUTH_STARTUP_ORIGIN).host, Origin: AUTH_STARTUP_ORIGIN };
  const http = async (pathname: string, cookie: string, method = "GET", body?: unknown, extraHeaders: Record<string, string> = {}) => new Promise<{
    status: number; bytes: Buffer; headers: import("node:http").IncomingHttpHeaders;
  }>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: address.port, path: pathname, method,
      headers: { ...headers, Cookie: cookie, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...extraHeaders } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({ status: response.statusCode ?? 0, bytes: Buffer.concat(chunks), headers: response.headers }));
    });
    req.once("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const login = async (username: string) => {
    const response = await http("/api/auth/login", "", "POST", { username, password: "test-password" });
    expect(response.status).toBe(200);
    const cookie = response.headers["set-cookie"]?.[0]?.split(";")[0];
    const data = JSON.parse(response.bytes.toString("utf8")) as { csrfToken: string };
    if (!cookie || typeof data.csrfToken !== "string") throw new Error("Missing native login credentials");
    return { cookie, csrfToken: data.csrfToken };
  };
  const socket = async (cookie: string): Promise<MemberSocket> => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, { headers: { ...headers, Cookie: cookie } });
    sockets.push(ws);
    const messages: ServerMessage[] = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    await expect.poll(() => messages.some((message) => message.type === "ready")).toBe(true);
    return { ws, messages };
  };
  const cleanup = async () => {
    for (const ws of sockets) ws.terminate();
    try { await server.shutdown(); }
    finally { create.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  };
  try {
    const adminHeaders = await loginStartupAdmin(server.httpServer);
    const adminCookie = adminHeaders.Cookie;
    if (!adminCookie) throw new Error("Missing startup administrator cookie");
    const admin = await socket(adminCookie);
    const workspace = async (name: string, directory: string, userIds: string[]) => {
      const created = await command(admin, { type: "workspace.create", name, path: directory,
        sessionStorage: "workspace", securityProfile: "workspace-sandboxed", networkPolicy,
        mounts: [{ name: "reference", source: reference, access: "read-only" }] });
      if (created.type !== "workspaces") throw new Error(`Workspace create failed: ${JSON.stringify(created)}`);
      const summary = created.workspaces.find((candidate) => candidate.name === name);
      if (!summary) throw new Error("Missing workspace");
      expect(await command(admin, { type: "workspace.members.replace", workspaceId: summary.id, userIds })).toMatchObject({ type: "workspace.members" });
      return summary;
    };
    const aliceWorkspace = await workspace("Alice worker canary", alicePath, MEMBER_IDS);
    const bobWorkspace = await workspace("Bob private canary", bobPath, ["member-bob"]);
    const entries = () => {
      const directory = path.join(alicePath, ".chatwca", "sessions");
      return readdirSync(directory).filter((name) => name.endsWith(".jsonl")).flatMap((name) => readFileSync(path.join(directory, name), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { id?: string; type: string; customType?: string; data?: unknown; message?: { role: string; content: unknown; toolName?: string; isError?: boolean } }));
    };
    return { root, auth, alicePath, reference, server, config, create, faux, admin, aliceWorkspace, bobWorkspace, http, login, socket, entries, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
