import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { AbortCommandExecutor } from "../../src/server/auth/abort-command.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { JobCommandExecutor } from "../../src/server/auth/job-commands.js";
import { SessionService } from "../../src/server/auth/sessions.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import { JobScheduler } from "../../src/server/job-scheduler.js";
import { JobService } from "../../src/server/job-service.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { AUTHOR_CUSTOM_TYPE, resolveMessageAuthors } from "../../src/server/message-attribution.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { ERROR_CODES } from "../../src/shared/errors.js";
import type { JobRunState } from "../../src/shared/jobs.js";
import type { ConversationEvent } from "../../src/shared/protocol.js";
import { accountDocument } from "../fixtures/auth.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });
async function fixture(extensions: ExtensionFactory[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-job-auth-runtime-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, "data"); const agentDir = path.join(root, "agent"); const sessionDir = path.join(root, "sessions"); const work = path.join(root, "work");
  for (const directory of [data, agentDir, sessionDir, work]) mkdirSync(directory);
  const database = openDatabase(data); cleanups.push(() => database.close());
  const workspaces = new WorkspaceRepository(database.connection, { policy: {
    mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: agentDir, readOnlyMounts: [],
  } });
  const workspace = workspaces.create({ name: "Reports", path: work, securityProfile: "unrestricted" });
  const faux = fauxProvider({ tokensPerSecond: 100_000, tokenSize: { min: 16, max: 16 } });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  modelRuntime.registerNativeProvider(faux.provider);
  const runtimeFactory = await PiRuntimeFactory.create({ modelRuntime, strictModelRuntime: modelRuntime, agentDir, sessionDir,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
      resourceLoaderOptions: { extensionFactories: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
    sessionOptions: () => ({ model: faux.getModel(), noTools: "all" }) });
  const history = new SessionHistory({ sessionDir });
  const registry = new ConversationRegistry({ runtimeFactory, maxLiveConversations: 4,
    refreshHistory: async () => { await history.refresh(workspaces.requireAvailable(workspace.id)); } });
  cleanups.push(() => registry.dispose());
  const events: ConversationEvent[] = [];
  registry.subscribe((event) => { if (event.type === "conversation.event") events.push(event.event); });
  const accounts = new AccountDirectory(accountDocument()); const sessions = new SessionService(accounts);
  cleanups.push(() => sessions.dispose());
  const admin = sessions.issue("operator"); const alice = sessions.issue("member-alice");
  const memberships = new MembershipRepository(database.connection, accounts);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, registry, history, sandboxReady: () => true });
  cleanups.push(() => authorization.dispose());
  const commands = new CommandAuthorization({ authorization, registry });
  let now = 1000;
  const repository = new JobRepository(database.connection, { clock: () => now });
  const job = repository.create({ name: "Original report", workspaceId: workspace.id, prompt: "Write report", enabled: true, schedule: { kind: "interval", intervalMinutes: 1 } });
  const runner = new JobRunner({ repository, workspaces, registry,
    hookPaths: { validateForRun: () => { throw new Error("no hooks"); } }, hooks: { run: async () => { throw new Error("no hooks"); } } });
  let timer: (() => void) | undefined;
  const scheduler = new JobScheduler({ repository, runner, clock: () => now,
    timers: { setTimeout: (callback) => { timer = callback; return callback; }, clearTimeout: () => { timer = undefined; } } });
  cleanups.push(async () => { scheduler.beginShutdown(); await runner.dispose(); });
  const service = new JobService({ repository, scheduler, runner, workspaces, history });
  const executor = new JobCommandExecutor({ commands, jobs: service });
  await scheduler.start();
  const terminal = async () => {
    let state: JobRunState | undefined;
    await vi.waitFor(() => {
      const summary = repository.listRuns(job.id).runs[0];
      expect(summary).toBeDefined(); expect(summary?.status).not.toBe("queued"); expect(summary?.status).not.toBe("running");
      if (summary) state = repository.getRun(job.id, summary.id);
      expect(runner.activeCount).toBe(0);
    }, { timeout: 5000 });
    if (!state) throw new Error("no run"); return state;
  };
  const scheduled = () => { now = job.nextRunAt!; if (!timer) throw new Error("no scheduler timer"); timer(); };
  const manual = async () => executor.execute(await commands.admit(admin.session.id, { type: "job.run", requestId: "manual", jobId: job.id }));
  const stored = async (state: JobRunState) => {
    const resolved = await history.resolve(workspaces.requireAvailable(workspace.id), state.conversationId!);
    const text = await readFile(resolved.summary.sessionFile, "utf8");
    const rows: unknown[] = text.trim().split("\n").map((line) => JSON.parse(line) as unknown);
    return { rows, resolved, authors: resolveMessageAuthors(rows) };
  };
  return { root, workspaces, workspace, registry, history, events, sessions, admin, alice, memberships, authorization, commands, repository, job, runner, scheduler, service, executor, faux, terminal, scheduled, manual, stored };
}

describe("job prompt identity through real SQLite, runner and pinned Pi", () => {
  it.each(["scheduled", "manual"] as const)("persists %s author in live/reopened history independently of admin logout and definition rename/delete", async (trigger) => {
    const f = await fixture(); f.faux.setResponses([fauxAssistantMessage("Report ready")]);
    if (trigger === "scheduled") f.scheduled(); else {
      const result = await f.manual(); f.sessions.logout(f.admin.token);
      expect(() => result.recheck()).toThrow(expect.objectContaining({ code: ERROR_CODES.AUTHENTICATION_REQUIRED }));
    }
    const state = await f.terminal(); expect(state).toMatchObject({ status: "succeeded", trigger });
    f.repository.update(f.job.id, { name: "Renamed report" }); f.repository.delete(f.job.id);
    const expected = { kind: "job", jobId: f.job.id, jobName: "Original report" };
    const stored = await f.stored(state);
    expect([...stored.authors.values()].map((metadata) => metadata.author)).toEqual([expected]);
    expect(f.events).toContainEqual(expect.objectContaining({ type: "message.completed", payload: expect.objectContaining({ message: expect.objectContaining({ role: "user", author: expected }) }) }));
    const opened = await f.registry.open(await f.workspaces.requireUsable(f.workspace.id), stored.resolved.summary.sessionFile);
    const reopened = await f.registry.getState(opened.id);
    expect(reopened.messages.filter((message) => message.role === "user")).toEqual([expect.objectContaining({ author: expected })]);
    await f.registry.close(opened.id);
    // Read authorization requires a user-safe workspace. No sandbox execution is
    // claimed here: profile/membership change occurs only after trusted job exits.
    f.workspaces.update(f.workspace.id, { securityProfile: "workspace-sandboxed" });
    f.memberships.replace(f.workspace.id, ["member-alice"]);
    const access = await f.authorization.requireConversationAccess(f.alice.session.id, state.conversationId!, f.workspace.id);
    expect(access.workspaceId).toBe(f.workspace.id);
    await expect(f.commands.admit(f.alice.session.id, { type: "job.runs", requestId: "deny", jobId: f.job.id })).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
  });

  it("continues trusted job SDK input preparation after logout without origin-session reauthorization", async () => {
    let entered!: () => void; let release!: () => void;
    const preparing = new Promise<void>((resolve) => { entered = resolve; });
    const resume = new Promise<void>((resolve) => { release = resolve; });
    const f = await fixture([(pi) => { pi.on("input", async () => { entered(); await resume; return { action: "continue" }; }); }]);
    cleanups.push(() => release()); f.faux.setResponses([fauxAssistantMessage("shared job success")]);
    const result = await f.manual(); await preparing; f.sessions.logout(f.admin.token);
    release(); const state = await f.terminal(); expect(state.status).toBe("succeeded");
    expect(() => result.recheck()).toThrow(expect.objectContaining({ code: ERROR_CODES.AUTHENTICATION_REQUIRED }));
    expect([...(await f.stored(state)).authors.values()][0]?.author).toEqual({ kind: "job", jobId: f.job.id, jobName: "Original report" });
  });

  it("records handled SDK input as a failed run without false durable attribution", async () => {
    const f = await fixture([(pi) => { pi.on("input", async () => ({ action: "handled" })); }]);
    f.faux.setResponses([fauxAssistantMessage("must not run")]);
    await f.manual(); const state = await f.terminal();
    expect(state).toMatchObject({ status: "failed", errorCode: ERROR_CODES.JOB_PROMPT_FAILED });
    expect(f.faux.state.callCount).toBe(0);
    expect(f.events.filter((event) => event.type === "message.completed" && event.payload.message.role === "user")).toEqual([]);
    expect(f.registry.size).toBe(0);
  });

  it("keeps job metadata after provider failure following user-message persistence", async () => {
    const f = await fixture(); f.faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "private provider detail" })]);
    await f.manual(); const state = await f.terminal();
    expect(state).toMatchObject({ status: "failed", errorCode: ERROR_CODES.JOB_PROMPT_FAILED });
    const stored = await f.stored(state);
    expect([...stored.authors.values()].map((metadata) => metadata.author)).toEqual([{ kind: "job", jobId: f.job.id, jobName: "Original report" }]);
    expect(state.errorMessage).not.toContain("private");
  });

  it("fails the durable run on native metadata failure without false attribution or success", async () => {
    const f = await fixture(); f.faux.setResponses([fauxAssistantMessage("must not be successful")]);
    f.registry.subscribe((event) => {
      if (event.type !== "conversation.registered") return;
      const manager = event.record.session.sessionManager;
      const append = manager.appendCustomEntry.bind(manager);
      vi.spyOn(manager, "appendCustomEntry").mockImplementation((type, data) => {
        if (type === AUTHOR_CUSTOM_TYPE) throw new Error("private metadata IO failure");
        return append(type, data);
      });
    });
    await f.manual(); const state = await f.terminal();
    expect(state.status).toBe("failed"); expect(f.registry.size).toBe(0);
    expect(f.events.filter((event) => event.type === "message.completed" && event.payload.message.role === "user")).toEqual([]);
    const stored = await f.stored(state); expect(stored.authors.size).toBe(0);
  });

  it("admin conversation.abort notifies the exact owning runner while a user is denied", async () => {
    const f = await fixture(); f.faux.setResponses([fauxAssistantMessage("long response ".repeat(50_000))]);
    await f.manual(); let state!: JobRunState;
    await vi.waitFor(() => {
      const run = f.repository.get(f.job.id).activeRun; expect(run?.conversationId).toBeTruthy();
      if (!run) throw new Error("run absent"); state = f.repository.getRun(f.job.id, run.id);
      expect(f.registry.get(state.conversationId!)?.status).toBe("streaming");
    });
    await expect(f.commands.admit(f.alice.session.id, { type: "conversation.abort", requestId: "deny", conversationId: state.conversationId! })).rejects.toMatchObject({ code: ERROR_CODES.CONVERSATION_NOT_FOUND });
    const abort = new AbortCommandExecutor({ commands: f.commands, registry: f.registry });
    const admission = await f.commands.admit(f.admin.session.id, { type: "conversation.abort", requestId: "abort", conversationId: state.conversationId! });
    await abort.execute(admission);
    expect(await f.terminal()).toMatchObject({ status: "aborted", errorCode: ERROR_CODES.JOB_ABORTED });
    expect(f.registry.size).toBe(0);
  });
});
