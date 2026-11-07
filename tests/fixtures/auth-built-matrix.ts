import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { AgentSession, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect, vi } from "vitest";
import WebSocket from "ws";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";

export const PASSWORD_HASH = "$argon2id$v=19$m=65536,t=3,p=1$3QeRXnJNFCOBJli+mrow0A$xmebM56lTM1EytfoOMb+M7q/gJnRfKWg9740T4WzNDo";
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
export const CANARY = { alice: "ALPHA_PRIVATE_MATRIX_EVIDENCE", bob: "BRAVO_PRIVATE_MATRIX_EVIDENCE", admin: "ADMIN_PRIVATE_MATRIX_DEFINITION", zero: "ZERO_DENIED_MATRIX_INPUT" };
export const PRINCIPALS = ["admin", "alice", "bob", "peer", "zero"] as const;
export type Principal = typeof PRINCIPALS[number];
export type Input<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
export interface Client { readonly ws: WebSocket; readonly messages: ServerMessage[]; readonly principal: Principal }
export function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Intentionally imports compiled JS, not an alternate security composition. The
 * opt-in suite requires an existing complete production build and a disposable DB.
 * Native startup/probes/repositories/ownership are unmodified. Only provider IO
 * and the public Pi factory's credential/model options are selected for offline IO. */
export async function builtMatrixFixture(networkPolicy: "isolated" | "managed-egress" = "isolated") {
  const built = path.resolve(process.env.CHATWCA_BUILT_MATRIX_DIST ?? "dist/server/server");
  const load = (name: string): Promise<unknown> => import(/* @vite-ignore */ pathToFileURL(path.join(built, name)).href);
  const { startChatWcaServer } = await load("index.js") as typeof import("../../src/server/index.js");
  const { loadConfig } = await load("config.js") as typeof import("../../src/server/config.js");
  const { loadAuthConfig } = await load("auth/config.js") as typeof import("../../src/server/auth/config.js");
  const { PiRuntimeFactory } = await load("pi-runtime.js") as typeof import("../../src/server/pi-runtime.js");
  const { SandboxWorkerClient } = await load("sandbox/worker-client.js") as typeof import("../../src/server/sandbox/worker-client.js");
  const { ConversationRegistry } = await load("conversation-registry.js") as typeof import("../../src/server/conversation-registry.js");
  const { PostgresSearchRetrieval } = await load("search/retrieval.js") as typeof import("../../src/server/search/retrieval.js");
  const databaseUrl = process.env.CHATWCA_BUILT_MATRIX_DATABASE_URL;
  if (!databaseUrl) throw new Error("Built matrix requires an explicit disposable pgvector URL");
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-built-matrix-"));
  const work = path.join(root, "work"); const pi = path.join(root, "pi");
  const directories = { alice: path.join(work, "alice"), bob: path.join(work, "bob"), spare: path.join(work, "spare") };
  for (const directory of [work, pi, ...Object.values(directories)]) mkdirSync(directory, { recursive: true });
  const usersFile = path.join(root, "operator", "accounts.json"); mkdirSync(path.dirname(usersFile), { mode: 0o700 });
  writeFileSync(usersFile, JSON.stringify({ version: 1, users: PRINCIPALS.map((username) => ({ id: username, username,
    role: username === "admin" ? "admin" : "user", passwordHash: PASSWORD_HASH })) }), { mode: 0o600 });
  for (const owner of ["alice", "bob"] as const) {
    writeFileSync(path.join(directories[owner], "safe.txt"), CANARY[owner]);
    writeFileSync(path.join(directories[owner], "safe.png"), PNG);
    symlinkSync(usersFile, path.join(directories[owner], "credential.png"));
  }
  const embeddingInputs: string[] = [];
  const ollama = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as { input?: string[] } : {};
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/tags") res.end(JSON.stringify({ models: [{ name: "matrix:latest", model: "matrix:latest", digest: "a".repeat(64) }] }));
      else if (req.url === "/api/show") res.end(JSON.stringify({ capabilities: ["embedding"] }));
      else if (req.url === "/api/embed") { const input = body.input ?? []; embeddingInputs.push(...input);
        res.end(JSON.stringify({ model: "matrix:latest", embeddings: input.map(() => [1, ...Array<number>(1023).fill(0)]) })); }
      else res.writeHead(404).end();
    })().catch(() => res.destroy());
  });
  await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  const oa = ollama.address(); if (!oa || typeof oa === "string") throw new Error("No faux embedding listener");
  const faux = fauxProvider({ provider: "openai", api: "openai-responses", tokensPerSecond: 100_000,
    models: [{ id: "matrix-offline", input: ["text", "image"], contextWindow: 128_000, maxTokens: 4096 }] });
  const providerInputs: string[] = [];
  const inputGates = new Map<string, { entered: ReturnType<typeof barrier>; release: ReturnType<typeof barrier> }>();
  // Pinned native SDK preparation seam, not an authority/preflight substitute.
  // Strict sandbox correctly disables extension loading. Execute the ORIGINAL SDK
  // input handler first, then pause its real await continuation for deterministic IO races.
  const nativeInput = AgentSession.prototype as unknown as { _runInputHandlers(...args: unknown[]): Promise<unknown> };
  const originalInput = nativeInput._runInputHandlers;
  const sdkInputs = vi.spyOn(nativeInput, "_runInputHandlers").mockImplementation(async function (this: typeof nativeInput, ...args: unknown[]) {
    const result = await originalInput.apply(this, args);
    const gate = typeof args[0] === "string" ? inputGates.get(args[0]) : undefined;
    if (gate) { gate.entered.resolve(); await gate.release.promise; }
    return result;
  });
  const nativeImages = AgentSession.prototype as unknown as { _normalizePromptImages(...args: unknown[]): Promise<unknown> };
  const originalImages = nativeImages._normalizePromptImages;
  let imageGate: { entered: ReturnType<typeof barrier>; release: ReturnType<typeof barrier> } | undefined;
  const sdkImages = vi.spyOn(nativeImages, "_normalizePromptImages").mockImplementation(async function (this: typeof nativeImages, ...args: unknown[]) {
    const result = await originalImages.apply(this, args);
    if (imageGate && Array.isArray(args[0]) && args[0].length > 0) {
      const gate = imageGate; imageGate = undefined; gate.entered.resolve(); await gate.release.promise;
    }
    return result;
  });
  const models = async () => {
    const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null,
      modelsStorePath: path.join(root, `${randomUUID()}.json`), refreshOnCreate: false });
    runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false }); return runtime;
  };
  const originalCreate = PiRuntimeFactory.create.bind(PiRuntimeFactory);
  const factory = vi.spyOn(PiRuntimeFactory, "create").mockImplementation(async (options) => originalCreate({ ...options,
    modelRuntime: await models(), strictModelRuntime: await models(), sessionOptions: () => ({ model: faux.getModel() }),
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
      resourceLoaderOptions: { noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
  }));
  // Observation only: no worker or authority operation is stubbed.
  const reads = vi.spyOn(SandboxWorkerClient.prototype, "readFile");
  const execs = vi.spyOn(SandboxWorkerClient.prototype, "exec");
  const origin = "http://localhost:12345";
  const config = loadConfig({ CHATWCA_DATA_DIR: path.join(root, "data"), PI_CODING_AGENT_DIR: pi,
    CHATWCA_SANDBOX_MODE: "required", CHATWCA_WORKSPACE_ROOTS: JSON.stringify([work]),
    CHATWCA_MANAGED_EGRESS_MODE: networkPolicy === "managed-egress" ? "optional" : "disabled",
    CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.invalid"]',
    CHATWCA_SEARCH_MODE: "optional", CHATWCA_SEARCH_DATABASE_URL: databaseUrl,
    CHATWCA_SEARCH_OLLAMA_URL: `http://127.0.0.1:${oa.port}`, CHATWCA_SEARCH_EMBEDDING_MODEL: "matrix:latest",
    CHATWCA_SEARCH_RERANK_PROVIDER: "openai", CHATWCA_SEARCH_RERANK_MODEL: "matrix-offline",
    CHATWCA_SEARCH_INDEX_INTERVAL_MS: "86400000", CHATWCA_SHUTDOWN_GRACE_MS: "1000", CHATWCA_MAX_LIVE_CONVERSATIONS: "32" });
  const auth = loadAuthConfig({ CHATWCA_USERS_FILE: usersFile, CHATWCA_PUBLIC_ORIGIN: origin });
  const sockets: WebSocket[] = [];
  const connectedClients: Client[] = [];
  let server: Awaited<ReturnType<typeof startChatWcaServer>>;
  try {
    server = await startChatWcaServer({ loadConfiguration: () => config, loadAuthConfiguration: () => auth,
      listen: (created) => new Promise<void>((resolve, reject) => { created.httpServer.once("error", reject); created.httpServer.listen(0, "127.0.0.1", resolve); }) });
  } catch (error) { factory.mockRestore(); sdkInputs.mockRestore(); sdkImages.mockRestore(); reads.mockRestore(); execs.mockRestore(); ollama.close(); rmSync(root, { recursive: true, force: true }); throw error; }
  const address = server.httpServer.address(); if (!address || typeof address === "string") throw new Error("No built listener");
  const httpOutcomes: Array<{ method: string; pathname: string; status: number }> = [];
  const http = (pathname: string, cookie = "", method = "GET", body?: unknown, headers: Record<string, string> = {}) => new Promise<{
    status: number; bytes: Buffer; headers: import("node:http").IncomingHttpHeaders;
  }>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: address.port, path: pathname, method,
      headers: { Host: new URL(origin).host, Origin: origin, Cookie: cookie, "Content-Type": "application/json", ...headers } }, (res) => {
      const chunks: Buffer[] = []; res.on("data", (chunk: Buffer) => chunks.push(chunk)); res.once("error", reject);
      res.once("end", () => {
        httpOutcomes.push({ method, pathname, status: res.statusCode ?? 0 });
        resolve({ status: res.statusCode ?? 0, bytes: Buffer.concat(chunks), headers: res.headers });
      });
    }); req.once("error", reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const login = async (principal: Principal) => {
    const response = await http("/api/auth/login", "", "POST", { username: principal, password: "test-password" });
    expect(response.status).toBe(200);
    const cookie = response.headers["set-cookie"]?.[0]?.split(";")[0];
    const data = JSON.parse(response.bytes.toString()) as { csrfToken: string };
    if (!cookie || !data.csrfToken) throw new Error("Built native login failed");
    return { cookie, csrfToken: data.csrfToken };
  };
  const socket = async (principal: Principal, cookie: string): Promise<Client> => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, { headers: { Host: new URL(origin).host, Origin: origin, Cookie: cookie } });
    sockets.push(ws); const messages: ServerMessage[] = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    await vi.waitFor(() => expect(messages.some((message) => message.type === "ready")).toBe(true));
    const client = { ws, messages, principal }; connectedClients.push(client); return client;
  };
  let sequence = 0;
  const outcomes: Array<{ principal: Principal; command: ClientCommand["type"]; outcome: string }> = [];
  const command = async (client: Client, input: Input) => {
    const requestId = `built-matrix-${++sequence}`; client.ws.send(JSON.stringify({ ...input, requestId }));
    await vi.waitFor(() => expect(client.messages.some((m) => "requestId" in m && m.requestId === requestId)).toBe(true), { timeout: 20_000, interval: 5 });
    const response = client.messages.find((m) => "requestId" in m && m.requestId === requestId);
    if (!response) throw new Error("No correlated built response");
    outcomes.push({ principal: client.principal, command: input.type, outcome: response.type === "error" ? response.code : response.type });
    return response;
  };
  const entries = (owner: "alice" | "bob") => {
    const directory = path.join(directories[owner], ".chatwca", "sessions");
    return readdirSync(directory).filter((name) => name.endsWith(".jsonl")).flatMap((name) => readFileSync(path.join(directory, name), "utf8").trim().split("\n").map((line) => JSON.parse(line) as {
      type: string; id?: string; customType?: string; data?: unknown; message?: { role: string; content: unknown; toolName?: string };
    }));
  };
  return { built, server, root, usersFile, directories, http, login, socket, command, outcomes, entries, faux, reads, execs,
    providerInputs, embeddingInputs, inputGates, httpOutcomes, connectedClients, ConversationRegistry, PostgresSearchRetrieval,
    duplicateHistories(sourceIds: Record<"alice" | "bob", string>, duplicateId: string) {
      for (const account of ["alice", "bob"] as const) {
        const directory = path.join(directories[account], ".chatwca", "sessions");
        let copied = false;
        for (const filename of readdirSync(directory).filter((name) => name.endsWith(".jsonl"))) {
          const lines = readFileSync(path.join(directory, filename), "utf8").trim().split("\n");
          const header = JSON.parse(lines[0] ?? "{}") as { type?: string; id?: string };
          if (header.type !== "session" || header.id !== sourceIds[account]) continue;
          // Preserve actual native message/custom rows. Only the supported native
          // session header ID is duplicated, emulating independently copied histories.
          lines[0] = JSON.stringify({ ...header, id: duplicateId });
          writeFileSync(path.join(directory, `matrix-duplicate-${duplicateId}.jsonl`), `${lines.join("\n")}\n`, { mode: 0o600 });
          copied = true; break;
        }
        if (!copied) throw new Error("Missing actual native source for duplicate-ID history");
      }
    },
    pauseNextImage(gate: NonNullable<typeof imageGate>) { imageGate = gate; },
    respond(...steps: FauxResponseStep[]) { faux.setResponses(steps.map((step) => async (context, options, state, model) => {
      providerInputs.push(JSON.stringify(context)); return typeof step === "function" ? step(context, options, state, model) : step;
    })); },
    async cleanup() {
      for (const gate of inputGates.values()) gate.release.resolve();
      for (const ws of sockets) ws.terminate();
      try { await server.shutdown(); } finally { factory.mockRestore(); sdkInputs.mockRestore(); sdkImages.mockRestore(); reads.mockRestore(); execs.mockRestore();
        await new Promise<void>((resolve) => { ollama.closeAllConnections(); ollama.close(() => resolve()); }); rmSync(root, { recursive: true, force: true }); }
    },
  };
}
