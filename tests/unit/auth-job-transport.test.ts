import { unlinkSync } from "node:fs";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { SessionHistory } from "../../src/server/session-history.js";
import { CommandAuthorization } from "../../src/server/auth/commands.js";
import { SandboxController } from "../../src/server/sandbox/worker-controller.js";
import type { ClientCommand } from "../../src/shared/protocol.js";
import { authenticatedProductionFixture, authHttpRequest } from "../fixtures/auth-production.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });
function barrier() { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; }
type Fixture = Awaited<ReturnType<typeof authenticatedProductionFixture>>;
type Client = ReturnType<Fixture["socket"]>;
type Input<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;
let serial = 0;
async function command(client: Client, input: Input) {
  const requestId = `job-transport-${++serial}`;
  client.ws.send(JSON.stringify({ ...input, requestId }));
  await vi.waitFor(() => expect(client.messages.some((message) => "requestId" in message && message.requestId === requestId)).toBe(true));
  return client.messages.find((message) => "requestId" in message && message.requestId === requestId)!;
}
async function connect(f: Fixture, username = "admin") {
  const credentials = await f.login(username); const client = f.socket(credentials.cookie);
  await vi.waitFor(() => expect(client.messages.some((message) => message.type === "ready")).toBe(true));
  return { ...client, credentials };
}
async function fixture(members = false) {
  const f = await authenticatedProductionFixture(members); cleanups.push(() => f.cleanup()); return f;
}
async function logout(f: Fixture, client: Awaited<ReturnType<typeof connect>>) {
  const closed = new Promise<number>((resolve) => client.ws.once("close", resolve));
  expect((await authHttpRequest(`${f.base}/api/auth/logout`, { method: "POST", headers: { ...f.headers,
    Cookie: client.credentials.cookie, "X-CSRF-Token": client.credentials.csrfToken } })).status).toBe(204);
  expect(await closed).toBe(4401);
}
const diagnostic = "private-completed-hook-diagnostic-canary";
async function completedDiagnostic(f: Fixture, admin: Client) {
  const created = await command(admin, { type: "job.create", name: "Diagnostic job", workspaceId: f.adminWorkspace.id,
    prompt: "Native persisted output", schedule: { kind: "interval", intervalMinutes: 60 }, enabled: true });
  if (created.type !== "jobs" || !created.jobs[0]) throw new Error("job missing");
  const jobId = created.jobs[0].id;
  f.faux.setResponses([fauxAssistantMessage("Native diagnostic history")]);
  const accepted = await command(admin, { type: "job.run", jobId });
  if (accepted.type !== "job.run.state") throw new Error("run missing");
  await vi.waitFor(() => expect(f.jobRepository.getRun(jobId, accepted.run.id).status).toBe("succeeded"));
  await vi.waitFor(() => expect(f.registry.size).toBe(0));
  const conversationId = f.jobRepository.getRun(jobId, accepted.run.id).conversationId;
  if (!conversationId) throw new Error("native conversation missing");
  // Seed diagnostic bytes via real repository transitions, not a mocked response.
  // Reuse the genuinely produced native session so runState exercises actual IO.
  const claimed = f.jobRepository.claimManual(jobId);
  f.jobRepository.startRun(jobId, claimed.run.id, "pre-hook");
  f.jobRepository.recordHookResult(jobId, claimed.run.id, "pre", { exitCode: 0, stdout: diagnostic, stderr: "private-hook-path" });
  f.jobRepository.attachConversation(jobId, claimed.run.id, conversationId);
  f.jobRepository.finishRun(jobId, claimed.run.id, { status: "succeeded" });
  const detail = await command(admin, { type: "job.run.state", jobId, runId: claimed.run.id });
  expect(detail).toMatchObject({ type: "job.run.state", run: { preStdout: diagnostic, conversationAvailable: true } });
  return { jobId, runId: claimed.run.id, conversationId };
}

describe("guarded jobs at production HTTP/WS delivery boundaries", () => {
  it("indexes a durable scheduled run in Recent after its runtime closes", async () => {
    const f = await fixture();
    const admin = await connect(f);
    const { conversationId } = await completedDiagnostic(f, admin);
    const recent = await command(admin, { type: "history.recent", limit: 12 });
    if (recent.type !== "history.recent") throw new Error("expected indexed job output");
    expect(recent.counts).toContainEqual({ workspaceId: f.adminWorkspace.id, conversations: 1 });
    expect(recent.conversations).toMatchObject([{ id: conversationId, status: "closed", title: expect.stringContaining("[Job] Diagnostic job") }]);
    expect(recent.conversations[0]!.messageCount).toBeGreaterThanOrEqual(2);
  });

  it.each([false, true])("withholds diagnostic completion after real HTTP logout during native history IO (missing file=%s)", async (missing) => {
    const f = await fixture(); const admin = await connect(f); const peer = await connect(f);
    const { jobId, runId, conversationId } = await completedDiagnostic(f, admin);
    const history = new SessionHistory();
    const resolved = await history.resolve(f.workspaces.requireAvailable(f.adminWorkspace.id), conversationId);
    const entered = barrier(); const release = barrier(); const finished = barrier(); cleanups.push(() => release.resolve());
    const original = SessionHistory.prototype.resolve; let outcome: "resolved" | "failed" | undefined;
    vi.spyOn(SessionHistory.prototype, "resolve").mockImplementationOnce(async function (this: SessionHistory, ...args: Parameters<SessionHistory["resolve"]>) {
      entered.resolve(); await release.promise;
      try { const value = await original.apply(this, args); outcome = "resolved"; return value; }
      catch (error) { outcome = "failed"; throw error; }
      finally { finished.resolve(); }
    });
    const before = admin.messages.length;
    admin.ws.send(JSON.stringify({ type: "job.run.state", requestId: "stale-diagnostic-io", jobId, runId }));
    await entered.promise;
    await logout(f, admin);
    if (missing) unlinkSync(resolved.summary.sessionFile);
    release.resolve(); await finished.promise;
    expect(outcome).toBe(missing ? "failed" : "resolved");
    expect(admin.messages.slice(before).some((message) => "requestId" in message && message.requestId === "stale-diagnostic-io")).toBe(false);
    expect(JSON.stringify(admin.messages.slice(before))).not.toContain(diagnostic);
    // A separate current session can still read diagnostics, including the safe
    // unavailable-history fallback after an actual file disappearance.
    expect(await command(peer, { type: "job.run.state", jobId, runId })).toMatchObject({ type: "job.run.state",
      run: { preStdout: diagnostic, conversationAvailable: !missing } });
  });

  it.each([false, true])("releases backpressured native diagnostics only to a current admin (logout=%s)", async (revoke) => {
    const f = await fixture(); const admin = await connect(f);
    const serverSocket = [...f.server.webSocketServer.clients][0];
    if (!serverSocket) throw new Error("server socket missing");
    const peer = await connect(f); const member = await connect(f, "alice");
    const { jobId, runId } = await completedDiagnostic(f, admin);
    const blocked = barrier(); let buffered = 100;
    vi.spyOn(serverSocket, "bufferedAmount", "get").mockImplementation(() => { blocked.resolve(); return buffered; });
    const written: string[] = []; const originalSend = serverSocket.send.bind(serverSocket);
    vi.spyOn(serverSocket, "send").mockImplementation((...args: Parameters<WebSocket["send"]>) => { written.push(String(args[0])); originalSend(...args); });
    const before = admin.messages.length;
    admin.ws.send(JSON.stringify({ type: "job.run.state", requestId: "backpressured-diagnostic", jobId, runId }));
    await blocked.promise;
    expect(written).toEqual([]);
    expect(admin.messages.slice(before)).toEqual([]);
    if (revoke) await logout(f, admin);
    buffered = 0;
    if (!revoke) await vi.waitFor(() => expect(admin.messages.slice(before)).toContainEqual(expect.objectContaining({ type: "job.run.state", requestId: "backpressured-diagnostic", run: expect.objectContaining({ preStdout: diagnostic }) })));
    // A successful peer read is an observable transport progress barrier; no
    // arbitrary sleep is used to infer that withheld bytes stayed withheld.
    expect(await command(peer, { type: "job.run.state", jobId, runId })).toMatchObject({ type: "job.run.state", run: { preStdout: diagnostic } });
    if (revoke) {
      expect(written.join("")).not.toContain(diagnostic);
      expect(admin.messages.slice(before)).toEqual([]);
    }
    expect(JSON.stringify(member.messages)).not.toContain(diagnostic);
    expect(await command(member, { type: "job.run.state", jobId, runId })).toMatchObject({ type: "error", code: "forbidden" });
  });

  it.each(["run", "abort"] as const)("denies a genuinely admitted job.%s queued behind history IO after HTTP logout", async (operation) => {
    const f = await fixture(); const admin = await connect(f); const peer = await connect(f);
    const { jobId, runId } = await completedDiagnostic(f, admin);
    const providerEntered = barrier(); const providerRelease = barrier(); cleanups.push(() => providerRelease.resolve());
    f.faux.setResponses([async (_context, options) => {
      providerEntered.resolve(); const signal = options?.signal;
      signal?.addEventListener("abort", providerRelease.resolve, { once: true });
      if (signal?.aborted) providerRelease.resolve();
      await providerRelease.promise; signal?.removeEventListener("abort", providerRelease.resolve);
      return fauxAssistantMessage("Queued-action positive control");
    }]);
    let activeRunId: string | undefined;
    if (operation === "abort") {
      const accepted = await command(peer, { type: "job.run", jobId });
      if (accepted.type !== "job.run.state") throw new Error("active run missing");
      activeRunId = accepted.run.id; await providerEntered.promise;
    }
    const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    const resolve = SessionHistory.prototype.resolve;
    vi.spyOn(SessionHistory.prototype, "resolve").mockImplementationOnce(async function (this: SessionHistory, ...args: Parameters<SessionHistory["resolve"]>) {
      entered.resolve(); await release.promise; return resolve.apply(this, args);
    });
    admin.ws.send(JSON.stringify({ type: "job.run.state", requestId: "queue-blocker", jobId, runId })); await entered.promise;
    const admitted = barrier(); const admit = CommandAuthorization.prototype.admit;
    vi.spyOn(CommandAuthorization.prototype, "admit").mockImplementation(async function (this: CommandAuthorization, ...args: Parameters<CommandAuthorization["admit"]>) {
      const admission = await admit.apply(this, args);
      if (admission.command.requestId === "queued-job-action") admitted.resolve();
      return admission;
    });
    const before = f.jobRepository.listRuns(jobId).runs.length;
    admin.ws.send(JSON.stringify({ type: `job.${operation}`, requestId: "queued-job-action", jobId,
      ...(operation === "abort" ? { runId: activeRunId } : {}) }));
    await admitted.promise; await logout(f, admin); release.resolve();
    expect(await command(peer, { type: "job.list" })).toMatchObject({ type: "jobs" });
    expect(f.jobRepository.listRuns(jobId).runs).toHaveLength(before);
    expect(admin.messages.some((message) => "requestId" in message && message.requestId === "queued-job-action")).toBe(false);
    if (activeRunId) {
      expect(f.jobRepository.getRun(jobId, activeRunId).status).toBe("running");
      expect(await command(peer, { type: "job.abort", jobId, runId: activeRunId })).toMatchObject({ type: "ack", command: "job.abort" });
      await vi.waitFor(() => expect(f.jobRepository.getRun(jobId, activeRunId!).status).toBe("aborted"));
    } else {
      const accepted = await command(peer, { type: "job.run", jobId });
      if (accepted.type !== "job.run.state") throw new Error("positive-control run missing");
      await providerEntered.promise; providerRelease.resolve();
      await vi.waitFor(() => expect(f.jobRepository.getRun(jobId, accepted.run.id).status).toBe("succeeded"));
    }
  });

  it("routes admin conversation.abort to the actual owning job runner but denies the workspace member", async () => {
    const f = await fixture(true);
    const closing = barrier(); const releaseClose = barrier(); cleanups.push(() => releaseClose.resolve());
    // The shared fixture substitutes only worker startup. Supply its missing
    // abort seam locally, delegating to the actual native Pi cancellation callback.
    // This is not evidence of real sandbox replacement/platform acceptance.
    const start = vi.mocked(SandboxController.start).getMockImplementation();
    if (!start) throw new Error("expected synthetic worker startup");
    vi.mocked(SandboxController.start).mockImplementation(async (options) => Object.assign(await start(options), {
      abort: async () => { await options.abortActiveRun(); await closing.promise; },
    }));
    const admin = await connect(f); const member = await connect(f, "alice");
    const created = await command(admin, { type: "job.create", name: "Abort ownership", workspaceId: f.memberWorkspace.id,
      prompt: "Controlled job turn", schedule: { kind: "interval", intervalMinutes: 60 }, enabled: true });
    if (created.type !== "jobs" || !created.jobs[0]) throw new Error("job missing");
    const jobId = created.jobs[0].id; const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    f.faux.setResponses([async (_context, options) => {
      entered.resolve(); const signal = options?.signal;
      signal?.addEventListener("abort", release.resolve, { once: true });
      if (signal?.aborted) release.resolve();
      await release.promise; signal?.removeEventListener("abort", release.resolve);
      return fauxAssistantMessage("Cancelled owning job turn");
    }]);
    const accepted = await command(admin, { type: "job.run", jobId });
    if (accepted.type !== "job.run.state") throw new Error("run missing");
    await entered.promise;
    const conversationId = f.jobRepository.getRun(jobId, accepted.run.id).conversationId;
    if (!conversationId) throw new Error("conversation missing");
    const runtime = f.registry.get(conversationId)?.runtime;
    if (!runtime) throw new Error("job runtime missing");
    const dispose = runtime.dispose.bind(runtime);
    // Hold the ACTUAL release/disposal boundary so requester completion sees
    // exactly the pending-close state, rather than depending on teardown timing.
    vi.spyOn(runtime, "dispose").mockImplementation(async () => { closing.resolve(); await releaseClose.promise; await dispose(); });
    expect(await command(member, { type: "conversation.abort", conversationId })).toMatchObject({ type: "error", code: "conversation_busy" });
    expect(f.jobRepository.getRun(jobId, accepted.run.id).status).toBe("running");
    const aborted = await command(admin, { type: "conversation.abort", conversationId });
    // Cancellation is shared after admission. The runner immediately starts
    // closing its runtime, so the executor's ORIGINAL live-completion guard
    // correctly refuses an ACK while that close is pending. Do not retire this
    // guard just to manufacture requester success; prove the admitted effect.
    expect(aborted).toEqual({ type: "error", requestId: expect.any(String), code: "conversation_busy", message: "The conversation is busy." });
    releaseClose.resolve();
    await vi.waitFor(() => expect(f.jobRepository.getRun(jobId, accepted.run.id)).toMatchObject({ status: "aborted", errorCode: "job_aborted" }));
    await vi.waitFor(() => expect(f.registry.size).toBe(0));
  });
});
