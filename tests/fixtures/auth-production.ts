import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { request as httpRequest } from "node:http";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import WebSocket from "ws";
import { expect, vi } from "vitest";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import type { ServerMessage } from "../../src/shared/protocol.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import { JobScheduler } from "../../src/server/job-scheduler.js";
import { JobService } from "../../src/server/job-service.js";
import { loadAccountsFile } from "../../src/server/auth/accounts.js";
import { LoginVerifier } from "../../src/server/auth/login.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { loadConfig } from "../../src/server/config.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { createChatWcaServer } from "../../src/server/index.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { RecentConversationIndex } from "../../src/server/recent-index.js";
import { RecentConversationRepository } from "../../src/server/recent-repository.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { accountDocument, TEST_PASSWORD_HASH } from "./auth.js";

export async function authHttpRequest(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown>; bytes(): Promise<Buffer> }>((resolve, reject) => {
    const request = httpRequest(url, { method: options.method ?? "GET", headers: options.headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0,
        headers: { get(name) { const value = response.headers[name]; return Array.isArray(value) ? value.join(",") : value ?? null; } },
        async json() { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }, async bytes() { return Buffer.concat(chunks); } }));
    });
    request.on("error", reject); if (options.body) request.write(options.body); request.end();
  });
}

interface AuthenticatedProductionFixtureOptions {
  readonly recentRefreshDelayMs?: number;
  readonly legacySessions?: readonly {
    readonly workspace: "admin" | "member" | "foreign";
    readonly text: string;
    readonly timestamp: number;
  }[];
}

/** Actual production composition; native SQLite/Pi/HTTP/WS and real Argon2.
 * Only worker startup and model IO are synthetic, NOT real sandbox acceptance. */
export async function authenticatedProductionFixture(members = false, now: () => number = Date.now, extensions: ExtensionFactory[] = [],
  options: AuthenticatedProductionFixtureOptions = {}) {
  const cleanup: Array<() => unknown> = [];
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-auth-production-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work"); mkdirSync(work);
  const pi = path.join(root, "pi"); mkdirSync(pi);
  const usersFile = path.join(root, "accounts.json");
  writeFileSync(usersFile, JSON.stringify({ ...accountDocument(), users: [...accountDocument().users,
    { id: "empty", username: "empty", role: "user", passwordHash: TEST_PASSWORD_HASH },
    { id: "member-bob", username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH }] }), { mode: 0o600 });
  const accounts = (await loadAccountsFile(usersFile)).directory;
  const config = loadConfig({ CHATWCA_USERS_FILE: usersFile, CHATWCA_DATA_DIR: path.join(root, "data"), CHATWCA_SANDBOX_MODE: members ? "optional" : "disabled", CHATWCA_WORKSPACE_ROOTS: JSON.stringify([work]) }, root);
  const db = openDatabase(config.dataDir, ":memory:"); cleanup.push(() => db.close());
  const sessions = new SessionService(accounts, now); cleanup.push(() => sessions.dispose());
  const memberships = new MembershipRepository(db.connection, accounts);
  const workspaces = new WorkspaceRepository(db.connection, {
    policy: { mode: members ? "optional" : "disabled", workspaceRoots: [work], dataDirectory: config.dataDir, piAgentDirectory: pi, readOnlyMounts: [], ...(config.authFileProtection === undefined ? {} : { authFileProtection: config.authFileProtection }) },
    sandboxAdmission: { admit: async () => undefined, admitMount: async () => undefined },
  });
  const adminWork = path.join(work, "admin"); mkdirSync(adminWork);
  const memberWork = path.join(work, "member"); mkdirSync(memberWork);
  const foreignWork = path.join(work, "foreign"); mkdirSync(foreignWork);
  const adminWorkspace = workspaces.create({ name: "Private administrative workspace", path: adminWork, sessionStorage: "workspace", securityProfile: "unrestricted" });
  const memberWorkspace = workspaces.create({ name: "Shared member workspace", path: memberWork, sessionStorage: "workspace", securityProfile: members ? "workspace-sandboxed" : "unrestricted" });
  const foreignWorkspace = workspaces.create({ name: "Foreign workspace", path: foreignWork, sessionStorage: "workspace", securityProfile: members ? "workspace-sandboxed" : "unrestricted" });
  if (members) { memberships.replace(memberWorkspace.id, ["member-alice"]); memberships.replace(foreignWorkspace.id, ["member-bob"]); }
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  const faux = fauxProvider({ provider: "auth-production-faux", tokensPerSecond: 100_000 });
  modelRuntime.registerNativeProvider(faux.provider);
  if (members) vi.spyOn(SandboxController, "start").mockResolvedValue({ state: "healthy", onFatalFailure: () => () => {}, close: async () => {} } as unknown as SandboxController);
  const factory = await PiRuntimeFactory.create({ modelRuntime, strictModelRuntime: modelRuntime, agentDir: pi,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
      resourceLoaderOptions: { extensionFactories: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
    sessionOptions: () => ({ model: faux.getModel() }),
    ...(members ? { sandbox: { config: config.sandbox, host: {} as never, worker: {} as never, hiddenPaths: [pi, config.dataDir] } } : {}),
  });
  const registry = new ConversationRegistry({ runtimeFactory: factory, protectedImagePaths: () => [pi, config.dataDir, ...(config.authFileProtection?.paths() ?? [])] }); cleanup.push(() => registry.dispose());
  const history = new SessionHistory();
  const recentRepository = new RecentConversationRepository(db.connection);
  const recent = new RecentConversationIndex({ repository: recentRepository, workspaces, registry, history, piAgentDirectory: pi });
  cleanup.push(() => recent.close());
  const jobRepository = new JobRepository(db.connection, { conversationAvailable: (id) => registry.get(id) !== undefined });
  let jobs: JobService | undefined;
  const runner = new JobRunner({ repository: jobRepository, workspaces, registry,
    hookPaths: { validateForRun() { throw new Error("No fixture hooks"); } }, hooks: { async run() { throw new Error("No fixture hooks"); } },
    onRunUpdated: (run) => jobs?.publishRunUpdated(run), onJobsChanged: () => jobs?.publishJobsChanged(),
  });
  const scheduler = new JobScheduler({ repository: jobRepository, runner });
  await scheduler.start();
  jobs = new JobService({ repository: jobRepository, scheduler, runner, workspaces, history });
  cleanup.push(async () => { await scheduler.dispose(); await runner.dispose(); });
  const origin = "http://localhost:12345";
  const security = { config: { usersFile: path.join(root, "accounts.json"), publicOrigin: origin, cookieSecure: false }, accounts, sessions, memberships, login: await LoginVerifier.create(accounts) };
  const server = createChatWcaServer(config, "test", { registry, history, images: registry, workspaces, security, jobs, recent, sandboxFunctionalProbeSucceeded: members, outboundFlow: { highWaterBytes: 100, pollIntervalMs: 5 },
    ...(options.recentRefreshDelayMs === undefined ? {} : { recentRefreshDelayMs: options.recentRefreshDelayMs }) });
  cleanup.push(() => server.shutdown());
  // Native Pi files that predate the listener exercise startup discovery, not live index writes.
  const seedWorkspaces = { admin: adminWorkspace, member: memberWorkspace, foreign: foreignWorkspace };
  const legacySessionIds = (options.legacySessions ?? []).map(({ workspace, text, timestamp }) => {
    const scope = seedWorkspaces[workspace];
    const manager = SessionManager.create(scope.path, scope.sessionDirectory!);
    manager.appendMessage({ role: "user", content: text, timestamp });
    // Backfill ranks by the native append timestamp, not the model message clock.
    const file = manager.getSessionFile()!;
    const rows = readFileSync(file, "utf8").trimEnd().split("\n");
    writeFileSync(file, rows.map((row) => JSON.stringify({ ...JSON.parse(row), timestamp: new Date(timestamp).toISOString() })).join("\n") + "\n");
    return manager.getSessionId();
  });
  await new Promise<void>((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
  const address = server.httpServer.address(); if (!address || typeof address === "string") throw new Error("listen failed");
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Host: "localhost:12345", Origin: origin };
  const login = async (username: string) => {
    const response = await authHttpRequest(`${base}/api/auth/login`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "test-password" }) });
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie")?.split(";")[0]; if (!cookie) throw new Error("missing cookie");
    const body = await response.json() as { csrfToken: string };
    return { cookie, csrfToken: body.csrfToken };
  };
  const socket = (cookie: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, { headers: { ...headers, Cookie: cookie } });
    cleanup.push(() => ws.terminate());
    const messages: ServerMessage[] = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
    return { ws, messages };
  };
  return { server, base, headers, login, socket, memberships, memberWorkspace, foreignWorkspace, adminWorkspace, registry, history, recentRepository, legacySessionIds, faux, root, workspaces, jobRepository, sessions, config, async cleanup() { for (const action of cleanup.splice(0).reverse()) await action(); } };
}

