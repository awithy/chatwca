import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type ChatWcaDatabase } from "../../src/server/database.js";
import { startChatWcaServer } from "../../src/server/index.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import type { ClientCommand, JobRunState, ServerMessage } from "../../src/shared/protocol.js";
import { AUTH_STARTUP_ORIGIN, createStartupAuth, loginStartupAdmin } from "../fixtures/auth-startup.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });
function barrier() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }
type Input<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;

async function start() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-jobs-auth-protocol-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work"); const hookRoot = path.join(root, "trusted-hooks"); const agentDir = path.join(root, "pi"); const sessionDir = path.join(root, "sessions");
  for (const directory of [work, hookRoot, agentDir, sessionDir]) mkdirSync(directory);
  const hook = path.join(hookRoot, "pre.sh"); writeFileSync(hook, "printf admin-only-hook-canary", { mode: 0o700 });
  const config = loadConfig({ CHATWCA_HOST: "127.0.0.1", CHATWCA_DATA_DIR: path.join(root, "data"),
    CHATWCA_SANDBOX_MODE: "disabled", PI_CODING_AGENT_DIR: agentDir, CHATWCA_JOB_SCRIPT_ROOTS: JSON.stringify([hookRoot]), CHATWCA_SHUTDOWN_GRACE_MS: "1000" }, root);
  const authConfig = createStartupAuth(root);
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  const faux = fauxProvider({ tokensPerSecond: 100_000 }); modelRuntime.registerNativeProvider(faux.provider);
  const factory = await PiRuntimeFactory.create({ modelRuntime, strictModelRuntime: modelRuntime, agentDir, sessionDir,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
      resourceLoaderOptions: { noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
    sessionOptions: () => ({ model: faux.getModel(), noTools: "all" }) });
  let database!: ChatWcaDatabase;
  const server = await startChatWcaServer({ loadAuthConfiguration: () => authConfig, loadConfiguration: () => config,
    openDatabase: (directory) => { database = openDatabase(directory); return database; },
    createRuntimeFactory: async () => factory, serverVersion: "jobs-auth-protocol",
    listen: async (created) => { await new Promise<void>((resolve) => created.httpServer.listen(0, "127.0.0.1", resolve)); } });
  cleanups.push(() => server.shutdown());
  const address = server.httpServer.address(); if (!address || typeof address === "string") throw new Error("server not listening");
  const url = `ws://127.0.0.1:${address.port}/ws`;
  const connect = async (role: "admin" | "alice" = "admin") => {
    let headers: Readonly<Record<string, string>>;
    if (role === "admin") headers = await loginStartupAdmin(server.httpServer);
    else {
      const cookie = await new Promise<string>((resolve, reject) => {
        const login = request({ hostname: "127.0.0.1", port: address.port, path: "/api/auth/login", method: "POST",
          headers: { Host: new URL(AUTH_STARTUP_ORIGIN).host, Origin: AUTH_STARTUP_ORIGIN, "Content-Type": "application/json" } }, (response) => {
          response.resume(); response.once("end", () => {
            const value = response.headers["set-cookie"]?.[0]?.split(";")[0];
            if (response.statusCode !== 200 || !value) reject(new Error("synthetic member login failed")); else resolve(value);
          }); response.once("error", reject);
        }); login.once("error", reject); login.end(JSON.stringify({ username: "alice", password: "test-password" }));
      });
      headers = { Host: new URL(AUTH_STARTUP_ORIGIN).host, Origin: AUTH_STARTUP_ORIGIN, Cookie: cookie };
    }
    const socket = new WebSocket(url, { headers }); const messages: ServerMessage[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
    cleanups.push(() => socket.terminate());
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({ type: "ready" })));
    return { socket, messages };
  };
  let serial = 0;
  const command = async (client: Awaited<ReturnType<typeof connect>>, input: Input | object) => {
    const requestId = `command-${++serial}`;
    client.socket.send(JSON.stringify({ ...input, requestId }));
    await vi.waitFor(() => expect(client.messages.some((message) => "requestId" in message && message.requestId === requestId)).toBe(true));
    return client.messages.find((message) => "requestId" in message && message.requestId === requestId)!;
  };
  const admin = await connect();
  const created = await command(admin, { type: "workspace.create", name: "Job workspace", path: work, sessionStorage: "workspace", securityProfile: "unrestricted" });
  if (created.type !== "workspaces" || !created.workspaces[0]) throw new Error("workspace not created");
  const workspace = created.workspaces[0];
  const createJob = async (withHook = false) => {
    const result = await command(admin, { type: "job.create", name: "Transport job", workspaceId: workspace.id,
      prompt: "Deterministic private job prompt", schedule: { kind: "interval", intervalMinutes: 60 }, enabled: true,
      ...(withHook ? { preRunScript: hook, acknowledgeHostHooks: true } : {}) });
    if (result.type !== "jobs" || !result.jobs[0]) throw new Error("job not created");
    return result.jobs[0];
  };
  const terminal = async (jobId: string, runId: string) => {
    let state!: JobRunState;
    await vi.waitFor(async () => {
      const response = await command(admin, { type: "job.run.state", jobId, runId });
      expect(response.type).toBe("job.run.state"); if (response.type !== "job.run.state") return;
      state = response.run; expect(["queued", "running"]).not.toContain(state.status);
    }, { timeout: 5000 }); return state;
  };
  return { server, database, root, faux, connect, command, admin, workspace, createJob, terminal };
}

describe("scheduled jobs over authenticated production WebSocket", () => {
  it("correlates durable admission, broadcasts summary-only revisions to admins, and continues after disconnect", async () => {
    const f = await start(); const observer = await f.connect(); const member = await f.connect("alice");
    const job = await f.createJob(true);
    await vi.waitFor(() => expect(observer.messages).toContainEqual(expect.objectContaining({ type: "jobs", jobs: [expect.objectContaining({ id: job.id })] })));
    const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("detached completed output"); }]);
    const accepted = await f.command(f.admin, { type: "job.run", jobId: job.id });
    expect(accepted).toMatchObject({ type: "job.run.state", run: { status: "queued", trigger: "manual" } });
    if (accepted.type !== "job.run.state") throw new Error("expected accepted run");
    await entered.promise; f.admin.socket.close();
    await vi.waitFor(() => expect(f.server.webSocketServer.clients.size).toBe(2));
    release.resolve();
    await vi.waitFor(() => expect(observer.messages).toContainEqual(expect.objectContaining({ type: "job.run.updated", run: expect.objectContaining({ id: accepted.run.id, status: "succeeded" }) })));
    const summaries = observer.messages.filter((message) => message.type === "job.run.updated");
    expect(JSON.stringify(summaries)).not.toContain("admin-only-hook-canary");
    expect(JSON.stringify(member.messages)).not.toContain(job.id);
    expect(JSON.stringify(member.messages)).not.toContain("admin-only-hook-canary");
    const detail = await f.command(observer, { type: "job.run.state", jobId: job.id, runId: accepted.run.id });
    expect(detail).toMatchObject({ type: "job.run.state", run: { status: "succeeded", preStdout: "admin-only-hook-canary" } });
    const history = await f.command(observer, { type: "job.runs", jobId: job.id });
    expect(history).toMatchObject({ type: "job.runs", runs: [expect.objectContaining({ id: accepted.run.id, status: "succeeded" })] });
    expect(JSON.stringify(history)).not.toContain("admin-only-hook-canary");
  });

  it("admin job.abort cancels the real owning runner while a forged member abort cannot", async () => {
    const f = await start(); const member = await f.connect("alice"); const job = await f.createJob();
    const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    f.faux.setResponses([async (_context, options) => {
      entered.resolve(); const signal = options?.signal;
      signal?.addEventListener("abort", release.resolve, { once: true });
      if (signal?.aborted) release.resolve();
      await release.promise; signal?.removeEventListener("abort", release.resolve);
      return fauxAssistantMessage("aborted shared execution");
    }]);
    const accepted = await f.command(f.admin, { type: "job.run", jobId: job.id });
    if (accepted.type !== "job.run.state") throw new Error("expected queued run");
    await entered.promise;
    expect(await f.command(member, { type: "job.abort", jobId: job.id, runId: accepted.run.id })).toMatchObject({ type: "error", code: "forbidden" });
    expect(f.database.connection.prepare("SELECT status FROM job_runs WHERE id = ?").get(accepted.run.id)).toEqual({ status: "running" });
    expect(await f.command(f.admin, { type: "job.abort", jobId: job.id, runId: accepted.run.id })).toMatchObject({ type: "ack", command: "job.abort" });
    expect(await f.terminal(job.id, accepted.run.id)).toMatchObject({ status: "aborted", errorCode: "job_aborted" });
  });

  it("denies every ordinary-user job command before state/action and retains strict inputs and job-reference deletion", async () => {
    const f = await start(); const member = await f.connect("alice"); const observer = await f.connect(); const job = await f.createJob();
    expect(await f.command(f.admin, { type: "job.list" })).toMatchObject({ type: "jobs", jobs: [expect.objectContaining({ id: job.id })] });
    expect(await f.command(f.admin, { type: "job.update", jobId: job.id, prompt: "Updated private prompt" })).toMatchObject({ type: "jobs", jobs: [expect.objectContaining({ prompt: "Updated private prompt" })] });
    const commands: Input[] = [
      { type: "job.list" }, { type: "job.create", name: "Forged", workspaceId: f.workspace.id, prompt: "forged", enabled: true, schedule: { kind: "interval", intervalMinutes: 1 } },
      { type: "job.update", jobId: job.id, name: "Forged" }, { type: "job.delete", jobId: job.id },
      { type: "job.run", jobId: job.id }, { type: "job.abort", jobId: job.id, runId: "guess" },
      { type: "job.runs", jobId: job.id }, { type: "job.run.state", jobId: job.id, runId: "guess" },
    ];
    for (const command of commands) expect(await f.command(member, command)).toMatchObject({ type: "error", code: "forbidden" });
    expect(f.database.connection.prepare("SELECT name FROM jobs").all()).toEqual([{ name: "Transport job" }]);
    expect(f.database.connection.prepare("SELECT * FROM job_runs").all()).toEqual([]); expect(f.faux.state.callCount).toBe(0);
    // Malformed commands have no valid admission; their safe generic error may
    // be uncorrelated. Valid command completions above always match request IDs.
    f.admin.socket.send(JSON.stringify({ type: "job.list", requestId: "malformed", policy: {} }));
    await vi.waitFor(() => expect(f.admin.messages).toContainEqual(expect.objectContaining({ type: "error", code: "invalid_command" })));
    expect(await f.command(f.admin, { type: "workspace.delete", workspaceId: f.workspace.id })).toMatchObject({ type: "error", code: "workspace_busy" });
    expect(f.database.connection.prepare("SELECT id FROM workspaces WHERE id = ?").get(f.workspace.id)).toEqual({ id: f.workspace.id });
    const deletion = await f.command(f.admin, { type: "job.delete", jobId: job.id });
    expect(deletion).toEqual({ type: "ack", command: "job.delete", requestId: expect.any(String) });
    await vi.waitFor(() => expect(observer.messages).toContainEqual({ type: "jobs", jobs: [] }));
    expect(f.admin.messages.filter((message) => "requestId" in message && "requestId" in deletion && message.requestId === deletion.requestId)).toEqual([deletion]);
    expect(member.messages.filter((message) => message.type === "jobs")).toEqual([]);
    expect(f.database.connection.prepare("SELECT id FROM jobs").all()).toEqual([]);
    expect(await f.command(f.admin, { type: "workspace.delete", workspaceId: f.workspace.id })).toMatchObject({ type: "ack" });
  });
});
