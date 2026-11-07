import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import WebSocket from "ws";
import { loadAccountsFile } from "../../src/server/auth/accounts.js";
import { LoginVerifier } from "../../src/server/auth/login.js";
import { SessionService } from "../../src/server/auth/sessions.js";
import { loadConfig } from "../../src/server/config.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { createChatWcaServer } from "../../src/server/index.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import { JobScheduler } from "../../src/server/job-scheduler.js";
import { JobService } from "../../src/server/job-service.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import type { OutboundFlowOptions } from "../../src/server/outbound-flow.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import type { ClientCommand, ServerMessage } from "../../src/shared/protocol.js";
import { AUTH_STARTUP_ORIGIN, createStartupAuth, loginStartupAdmin } from "./auth-startup.js";

export const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
export type Cleanup = () => void | Promise<void>;
export interface TransportClient { readonly socket: WebSocket; readonly messages: ServerMessage[] }
type CommandInput<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;

export async function waitUntil(predicate: () => boolean, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Authenticated transport expectation timed out");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}
export function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Real application services, synthetic on-disk accounts, native HTTP Argon2 login.
 * Only model responses are faux; neither authority nor concrete service ports are faked. */
export async function authenticatedTransport(cleanups: Cleanup[], options: {
  readonly env?: Readonly<Record<string, string>>;
  readonly maxInboundMessageBytes?: number;
  readonly outboundFlow?: OutboundFlowOptions;
  readonly onRegistry?: (registry: ConversationRegistry) => void;
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-auth-transport-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work"); const agentDir = path.join(root, "pi");
  mkdirSync(work); mkdirSync(agentDir);
  const authConfig = createStartupAuth(root);
  const accounts = (await loadAccountsFile(authConfig.usersFile)).directory;
  const config = loadConfig({ CHATWCA_DATA_DIR: path.join(root, "data"), CHATWCA_SANDBOX_MODE: "disabled",
    PI_CODING_AGENT_DIR: agentDir, CHATWCA_SHUTDOWN_GRACE_MS: "500", ...options.env }, root);
  const database = openDatabase(config.dataDir, ":memory:");
  cleanups.push(() => database.close());
  const sessions = new SessionService(accounts); cleanups.push(() => sessions.dispose());
  const memberships = new MembershipRepository(database.connection, accounts);
  const workspaces = new WorkspaceRepository(database.connection, { policy: {
    mode: "disabled", workspaceRoots: [], dataDirectory: config.dataDir, piAgentDirectory: agentDir, readOnlyMounts: [],
  } });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  const faux = fauxProvider({ tokensPerSecond: 100_000 }); modelRuntime.registerNativeProvider(faux.provider);
  const factory = await PiRuntimeFactory.create({ modelRuntime, strictModelRuntime: modelRuntime, agentDir, sessionDir: path.join(root, "sessions"),
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
      resourceLoaderOptions: { noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
    sessionOptions: () => ({ model: faux.getModel(), noTools: "all" }) });
  const registry = new ConversationRegistry({ runtimeFactory: factory, imageLimits: {
    maxImages: config.maxImages, maxImageBytes: config.maxImageBytes, maxTotalImageBytes: config.maxTotalImageBytes,
  },
    protectedImagePaths: () => [authConfig.usersFile, config.dataDir, agentDir] });
  cleanups.push(() => registry.dispose()); options.onRegistry?.(registry);
  const history = new SessionHistory({ getLiveStatus: (identity) => {
    const byFile = registry.getBySessionFile(identity.sessionFile); const byId = registry.get(identity.id);
    const record = byFile ?? (byId?.sessionFile === identity.sessionFile ? byId : undefined);
    return record === undefined ? undefined : { workspaceId: record.workspaceId, status: record.status,
      ...(record.owner === undefined ? {} : { owner: record.owner }) };
  } });
  const repository = new JobRepository(database.connection, { conversationAvailable: (id) => registry.get(id) !== undefined });
  let jobs: JobService | undefined;
  const runner = new JobRunner({ repository, workspaces, registry,
    hookPaths: { validateForRun() { throw new Error("No synthetic hooks configured"); } },
    hooks: { async run() { throw new Error("No synthetic hooks configured"); } },
    onRunUpdated: (run) => jobs?.publishRunUpdated(run), onJobsChanged: () => jobs?.publishJobsChanged() });
  const scheduler = new JobScheduler({ repository, runner }); await scheduler.start();
  jobs = new JobService({ repository, scheduler, runner, workspaces, history });
  cleanups.push(async () => { await scheduler.dispose(); await runner.dispose(); });
  const closeStorage = () => database.close();
  const server = createChatWcaServer(config, "authenticated-transport-test", { registry, history, workspaces, jobs, images: registry,
    security: { config: authConfig, accounts, sessions, memberships, login: await LoginVerifier.create(accounts) },
    shutdown: { beginShutdown: () => { registry.beginShutdown(); scheduler.beginShutdown(); runner.beginShutdown(); },
      abortActive: async () => { await registry.abortActive(); },
      dispose: async () => { await Promise.all([registry.dispose(), scheduler.dispose(), runner.dispose()]); } }, closeStorage,
    ...(options.maxInboundMessageBytes === undefined ? {} : { maxInboundMessageBytes: options.maxInboundMessageBytes }),
    ...(options.outboundFlow === undefined ? {} : { outboundFlow: options.outboundFlow }),
    onInternalError: () => undefined });
  cleanups.push(() => server.shutdown());
  await new Promise<void>((resolve, reject) => {
    server.httpServer.once("error", reject);
    server.httpServer.listen(0, "127.0.0.1", () => { server.httpServer.off("error", reject); resolve(); });
  });
  const address = server.httpServer.address();
  if (!address || typeof address === "string") throw new Error("Synthetic server not listening");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const socketUrl = baseUrl.replace(/^http/u, "ws") + "/ws";
  const authority = { Host: new URL(AUTH_STARTUP_ORIGIN).host, Origin: AUTH_STARTUP_ORIGIN };
  const headers = await loginStartupAdmin(server.httpServer);
  const http = async (pathname: string, suppliedHeaders: Readonly<Record<string, string>> = headers, method = "GET"): Promise<Response> => {
    return new Promise((resolve, reject) => {
      const read = request(baseUrl + pathname, { headers: suppliedHeaders, method }, (response) => {
        const chunks: Buffer[] = []; response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("end", () => {
          const resultHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (value !== undefined) resultHeaders.set(name, Array.isArray(value) ? value.join(",") : value);
          }
          resolve(new Response(response.statusCode === 204 ? null : Buffer.concat(chunks), { status: response.statusCode ?? 500, headers: resultHeaders }));
        }); response.once("error", reject);
      }); read.once("error", reject); read.end();
    });
  };
  const logout = async () => {
    const session = await (await http("/api/auth/session")).json() as { csrfToken: string };
    return http("/api/auth/logout", { ...headers, "X-CSRF-Token": session.csrfToken }, "POST");
  };
  const connect = async (suppliedHeaders: Readonly<Record<string, string>> = headers): Promise<TransportClient> => {
    const socket = new WebSocket(socketUrl, { headers: suppliedHeaders });
    const messages: ServerMessage[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
    cleanups.push(() => socket.terminate());
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    await waitUntil(() => messages.some((message) => message.type === "ready"));
    return { socket, messages };
  };
  let sequence = 0;
  const command = async (client: TransportClient, input: CommandInput): Promise<ServerMessage> => {
    const requestId = `transport-${++sequence}`;
    client.socket.send(JSON.stringify({ ...input, requestId }));
    await waitUntil(() => client.messages.some((message) => "requestId" in message && message.requestId === requestId));
    const response = client.messages.find((message) => "requestId" in message && message.requestId === requestId);
    if (!response) throw new Error("Missing exact correlated response");
    return response;
  };
  const createWorkspace = (name = "Workspace") => {
    const directory = path.join(work, `workspace-${workspaces.list().length}`); mkdirSync(directory);
    return workspaces.create({ name, path: directory, sessionStorage: "workspace", securityProfile: "unrestricted" });
  };
  const createConversation = async (client: TransportClient, workspaceId: string) => {
    const response = await command(client, { type: "conversation.create", workspaceId });
    if (response.type !== "state") throw new Error(`Expected real conversation, got ${response.type}`);
    return response.conversation;
  };
  return { root, work, config, authConfig, server, database, sessions, memberships, registry, history, workspaces, jobs, faux,
    headers, authority, baseUrl, socketUrl, http, logout, connect, command, createWorkspace, createConversation };
}
