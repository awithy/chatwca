import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { ServerMessage, UserMessage } from "../../src/shared/protocol.js";
import { barrier, builtMatrixFixture, CANARY, PNG, PASSWORD_HASH, PRINCIPALS, type Client, type Input, type Principal } from "../fixtures/auth-built-matrix.js";

type Fixture = Awaited<ReturnType<typeof builtMatrixFixture>>;
type State = Extract<ServerMessage, { type: "state" | "user.state" }>;
function state(message: ServerMessage): State {
  if (message.type !== "state" && message.type !== "user.state") throw new Error(`Expected actual state: ${JSON.stringify(message)}`);
  return message;
}
function userMessages(messages: State["conversation"]["messages"]): UserMessage[] {
  const users: UserMessage[] = []; for (const message of messages) if (message.role === "user") users.push(message); return users;
}
function json(bytes: Buffer): Record<string, unknown> { return JSON.parse(bytes.toString()) as Record<string, unknown>; }
const enabled = process.env.CHATWCA_BUILT_MATRIX === "1";

/** No source implementation is mounted: the fixture imports dist's production
 * entrypoint. Explicit opt-in avoids misrepresenting missing build/pg/sandbox as
 * acceptance. Run with Node22, isolated HOME/PI, a complete build and fresh pgvector. */
describe.runIf(enabled)("production BUILT five-principal authorization matrix", () => {
  let f: Fixture;
  const clients = {} as Record<Principal, Client>;
  const credentials = {} as Record<Principal, { cookie: string; csrfToken: string }>;
  const workspaces = {} as Record<"alice" | "bob", string>;
  const seeds = {} as Record<"alice" | "bob", { id: string; entryId: string; imageEntry: string }>;
  let jobId: string; let runId: string;
  const owner = (principal: Principal): "alice" | "bob" => principal === "bob" ? "bob" : "alice";
  const post = (principal: Principal, route: string, body: unknown) => f.http(route, credentials[principal].cookie, "POST", body,
    { "X-CSRF-Token": credentials[principal].csrfToken });
  const idle = async (client: Client, id: string) => {
    await vi.waitFor(async () => expect(state(await f.command(client, { type: "conversation.state", conversationId: id })).conversation.status).toBe("idle"),
      { timeout: 20_000, interval: 10 });
  };
  const prompt = async (client: Client, id: string, text: string, answer: string) => {
    const start = f.providerInputs.length;
    f.respond(fauxAssistantMessage(answer));
    expect(await f.command(client, { type: "prompt.submit", conversationId: id, text, images: [] })).toMatchObject({ type: "ack" });
    await idle(client, id);
    expect(f.providerInputs.length).toBeGreaterThan(start);
    const inputs = f.providerInputs.slice(start).join("\n");
    expect(inputs).toContain(text); expect(inputs).not.toContain(PASSWORD_HASH);
    expect(inputs).not.toContain(CANARY[owner(client.principal) === "alice" ? "bob" : "alice"]);
    expect(inputs).not.toContain('"customType"');
  };

  beforeAll(async () => {
    f = await builtMatrixFixture(process.env.CHATWCA_BUILT_MATRIX_NETWORK === "managed-egress" ? "managed-egress" : "isolated");
    for (const principal of PRINCIPALS) { credentials[principal] = await f.login(principal); clients[principal] = await f.socket(principal, credentials[principal].cookie); }
    for (const account of ["alice", "bob"] as const) {
      const name = `${CANARY[account]} workspace`;
      const created = await f.command(clients.admin, { type: "workspace.create", name, path: f.directories[account],
        sessionStorage: "workspace", securityProfile: "workspace-sandboxed",
        networkPolicy: process.env.CHATWCA_BUILT_MATRIX_NETWORK === "managed-egress" ? "managed-egress" : "isolated", conversationToolsEnabled: true });
      if (created.type !== "workspaces") throw new Error(JSON.stringify(created));
      const workspace = created.workspaces.find((candidate) => candidate.name === name); if (!workspace) throw new Error("No native workspace");
      workspaces[account] = workspace.id;
      expect(await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspace.id,
        userIds: account === "alice" ? ["alice", "peer"] : ["bob"] })).toMatchObject({ type: "workspace.members" });
      const createdConversation = state(await f.command(clients[account], { type: "conversation.create", workspaceId: workspace.id }));
      const id = createdConversation.conversation.id;
      await prompt(clients[account], id, CANARY[account], `${CANARY[account]} response`);
      f.respond(fauxAssistantMessage(fauxToolCall("read", { path: "safe.png" }), { stopReason: "toolUse" }), fauxAssistantMessage(`${CANARY[account]} tool image`));
      expect(await f.command(clients[account], { type: "prompt.submit", conversationId: id, text: "Read safe.png", images: [] })).toMatchObject({ type: "ack" });
      await idle(clients[account], id);
      const entries = f.entries(account);
      const imageEntry = entries.find((entry) => entry.message?.role === "toolResult" && entry.message.toolName === "read" && JSON.stringify(entry).includes('"type":"image"'))?.id;
      const first = state(await f.command(clients[account], { type: "conversation.state", conversationId: id })).conversation.messages.find((m) => m.role === "user");
      if (!first || !imageEntry) throw new Error("Missing real native image/user entries");
      seeds[account] = { id, entryId: first.entryId, imageEntry };
    }
    const createdJob = await f.command(clients.admin, { type: "job.create", name: CANARY.admin, workspaceId: workspaces.alice,
      prompt: `${CANARY.alice} job prompt`, schedule: { kind: "interval", intervalMinutes: 60 }, enabled: true });
    if (createdJob.type !== "jobs" || !createdJob.jobs[0]) throw new Error("Missing actual job");
    jobId = createdJob.jobs[0].id;
    f.respond(fauxAssistantMessage(`${CANARY.alice} job response`));
    const run = await f.command(clients.admin, { type: "job.run", jobId });
    if (run.type !== "job.run.state") throw new Error(JSON.stringify(run)); runId = run.run.id;
    await vi.waitFor(async () => {
      const current = await f.command(clients.admin, { type: "job.run.state", jobId, runId });
      expect(current.type === "job.run.state" ? current.run.status : current.type).toBe("succeeded");
    }, { timeout: 20_000, interval: 10 });
  }, 120_000);
  afterAll(async () => { if (f) await f.cleanup(); }, 30_000);

  it("serves real built readiness/static/auth/config/directory routes and denies anonymous every protected route family", async () => {
    expect(f.built).toContain("dist/server/server");
    expect((await f.http("/api/health")).status).toBe(200);
    expect(json((await f.http("/api/health")).bytes)).toEqual({ ready: true });
    expect((await f.http("/")).status).toBe(200);
    const routes: Array<[string, string, unknown?]> = [
      ["/api/auth/session", "GET"], ["/api/auth/logout", "POST"], ["/api/config", "GET"], ["/api/admin/accounts", "GET"],
      ["/api/search/status", "GET"], ["/api/search", "POST", { query: "evidence" }],
      ["/api/search/read", "POST", { workspaceId: workspaces.alice, sessionId: seeds.alice.id }],
      ["/api/search/refresh", "POST", {}], ["/api/search/rebuild", "POST", {}],
      [`/api/conversations/${seeds.alice.id}/workspace-images?path=safe.png`, "GET"],
      [`/api/conversations/${seeds.alice.id}/messages/${seeds.alice.imageEntry}/images/0`, "GET"], ["/api/unknown", "GET"],
    ];
    for (const [route, method, body] of routes) {
      const denied = await f.http(route, "", method, body); expect(denied.status, route).toBe(401);
      expect(denied.bytes.toString()).not.toMatch(new RegExp(`${CANARY.alice}|${CANARY.bob}|argon2id`));
    }
    for (const principal of PRINCIPALS) {
      expect((await f.http("/api/auth/session", credentials[principal].cookie)).status).toBe(200);
      const config = await f.http("/api/config", credentials[principal].cookie); expect(config.status).toBe(200);
      expect(json(config.bytes)).toMatchObject({ role: principal === "admin" ? "admin" : "user" });
      const directory = await f.http("/api/admin/accounts", credentials[principal].cookie);
      expect(directory.status).toBe(principal === "admin" ? 200 : 403);
      expect(directory.bytes.toString()).not.toContain(PASSWORD_HASH);
      if (principal !== "admin") { expect(config.bytes.toString()).not.toContain(f.root); expect(directory.bytes.toString()).not.toContain('"username"'); }
      expect((await f.http("/api/unknown", credentials[principal].cookie)).status).toBe(404);
      expect((await f.http("/api/search/refresh", credentials[principal].cookie, "POST", {})).status).toBe(403);
    }
    const wrong = await f.http("/api/auth/login", "", "POST", { username: "alice", password: "wrong" });
    const unknown = await f.http("/api/auth/login", "", "POST", { username: "not-configured", password: "wrong" });
    expect(wrong.status).toBe(401); expect(unknown.bytes).toEqual(wrong.bytes);
    expect((await f.http("/api/config", credentials.admin.cookie, "GET", undefined, { Origin: "https://evil.invalid" })).status).toBe(403);
  });

  it.each(["alice", "bob", "peer", "zero"] as const)("%s gets real role denials for all13 admin commands and scope denials for all13 workspace commands", async (principal) => {
    const client = clients[principal];
    const adminCommands: Input[] = [
      { type: "workspace.create", name: CANARY.zero, path: f.directories.spare, sessionStorage: "workspace", securityProfile: "workspace-sandboxed" },
      { type: "workspace.update", workspaceId: workspaces.alice, name: CANARY.zero }, { type: "workspace.delete", workspaceId: workspaces.alice },
      { type: "workspace.members.list", workspaceId: workspaces.alice }, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: [principal] },
      { type: "job.list" }, { type: "job.create", name: CANARY.zero, workspaceId: workspaces.alice, prompt: CANARY.zero,
        schedule: { kind: "interval", intervalMinutes: 60 }, enabled: false },
      { type: "job.update", jobId, name: CANARY.zero }, { type: "job.delete", jobId }, { type: "job.run", jobId },
      { type: "job.abort", jobId, runId }, { type: "job.runs", jobId }, { type: "job.run.state", jobId, runId },
    ];
    const target = principal === "bob" ? "alice" : "bob";
    const { id: conversationId, entryId } = seeds[target]; const workspaceId = workspaces[target];
    const workspaceCommands: Input[] = [
      { type: "history.list", workspaceId }, { type: "conversation.create", workspaceId }, { type: "conversation.open", workspaceId, conversationId },
      { type: "conversation.state", conversationId }, { type: "conversation.rename", conversationId, title: CANARY.zero },
      { type: "conversation.close", conversationId }, { type: "conversation.delete", workspaceId, conversationId },
      { type: "conversation.fork", conversationId, entryId }, { type: "conversation.rewind", conversationId, entryId }, { type: "conversation.abort", conversationId },
      ...(["prompt.submit", "prompt.steer", "prompt.followUp"] as const).map((type) => ({ type, conversationId, text: CANARY.zero, images: [] })),
    ];
    const before = { provider: f.providerInputs.length, read: f.reads.mock.calls.length, exec: f.execs.mock.calls.length,
      native: f.entries(target).map((entry) => JSON.stringify(entry)).join("\n") };
    for (const command of [...adminCommands, ...workspaceCommands]) {
      const denied = await f.command(client, command);
      const code = adminCommands.includes(command) ? "forbidden" :
        command.type === "history.list" || command.type === "conversation.create" ? "workspace_not_found" : "conversation_not_found";
      expect(denied, command.type).toMatchObject({ type: "error", code });
      expect(JSON.stringify(denied)).not.toContain(CANARY[target]);
    }
    expect(f.providerInputs).toHaveLength(before.provider); expect(f.reads.mock.calls).toHaveLength(before.read); expect(f.execs.mock.calls).toHaveLength(before.exec);
    expect(f.entries(target).map((entry) => JSON.stringify(entry)).join("\n")).toBe(before.native);
    const list = await f.command(client, { type: "workspace.list" });
    expect(list.type).toBe("user.workspaces");
    if (list.type !== "user.workspaces") throw new Error("Expected safe list");
    expect(list.workspaces.map((w) => w.id)).toEqual(principal === "zero" ? [] : [workspaces[owner(principal)]]);
    expect(JSON.stringify(list)).not.toContain(f.root);
  }, 30_000);

  it.each(["admin", "alice", "bob", "peer"] as const)("%s has successful native controls for all14 nonadministrative commands, including active queues/fork/rewind/shared delete", async (principal) => {
    const client = clients[principal]; const workspaceId = workspaces[owner(principal)];
    const created = state(await f.command(client, { type: "conversation.create", workspaceId })); let id = created.conversation.id;
    await prompt(client, id, `${CANARY[owner(principal)]} ${principal} first`, `answer first ${principal}`);
    const entered = barrier(); const release = barrier();
    try {
      f.respond(async () => { entered.resolve(); await release.promise; return fauxAssistantMessage(`queue head ${principal}`); },
        fauxAssistantMessage(`steering consumed ${principal}`), fauxAssistantMessage(`followup consumed ${principal}`));
      expect(await f.command(client, { type: "prompt.submit", conversationId: id, text: `queue head ${principal}`, images: [] })).toMatchObject({ type: "ack" });
      await entered.promise;
      expect(await f.command(client, { type: "prompt.steer", conversationId: id, text: `steer ${principal}`, images: [] })).toMatchObject({ type: "ack" });
      expect(await f.command(client, { type: "prompt.followUp", conversationId: id, text: `follow ${principal}`, images: [] })).toMatchObject({ type: "ack" });
      release.resolve(); await idle(client, id);
    } finally { release.resolve(); }
    const queued = state(await f.command(client, { type: "conversation.state", conversationId: id }));
    expect(JSON.stringify(queued)).toContain(`steer ${principal}`); expect(JSON.stringify(queued)).toContain(`follow ${principal}`);
    const users = userMessages(queued.conversation.messages);
    expect(users.length).toBe(4); expect(users.map((m) => m.author)).toEqual(Array.from({ length: 4 }, () => ({ kind: "user", userId: principal, username: principal })));
    const entryId = users.at(-1)?.entryId; if (!entryId) throw new Error("No native rewind target");
    const fork = state(await f.command(client, { type: "conversation.fork", conversationId: id, entryId }));
    expect(fork.editorText).toBe(`follow ${principal}`);
    const rewind = state(await f.command(client, { type: "conversation.rewind", conversationId: id, entryId })); expect(rewind.editorText).toBe(`follow ${principal}`);
    id = rewind.conversation.id; // Native rewind intentionally forks/removes the old identity.
    expect(await f.command(client, { type: "conversation.rename", conversationId: id, title: `${principal} renamed` })).toMatchObject({ conversation: { title: `${principal} renamed` } });
    expect(await f.command(client, { type: "conversation.abort", conversationId: id })).toMatchObject({ type: "ack" });
    expect(await f.command(client, { type: "conversation.close", conversationId: id })).toMatchObject({ type: "ack" });
    const reopened = state(await f.command(client, { type: "conversation.open", workspaceId, conversationId: id }));
    expect(userMessages(reopened.conversation.messages).every((m) => m.author?.kind === "user" && m.author.userId === principal)).toBe(true);
    expect(await f.command(client, { type: "history.list", workspaceId })).toMatchObject({ type: principal === "admin" ? "history" : "user.history" });
    expect(await f.command(client, { type: "workspace.list" })).toMatchObject({ type: principal === "admin" ? "workspaces" : "user.workspaces" });
    // Another current member may delete this author's conversation.
    const deleter = principal === "alice" ? clients.peer : client;
    expect(await f.command(deleter, { type: "conversation.close", conversationId: fork.conversation.id })).toMatchObject({ type: "ack" });
    expect(await f.command(deleter, { type: "conversation.delete", workspaceId, conversationId: fork.conversation.id })).toMatchObject({ type: "ack" });
    expect(await f.command(client, { type: "conversation.close", conversationId: id })).toMatchObject({ type: "ack" });
    expect(await f.command(client, { type: "conversation.delete", workspaceId, conversationId: id })).toMatchObject({ type: "ack" });
  }, 60_000);

  it("admin executes all workspace/membership/job controls, active abort and real worker job ownership, with private definition events", async () => {
    const created = await f.command(clients.admin, { type: "workspace.create", name: CANARY.admin, path: f.directories.spare,
      sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
    if (created.type !== "workspaces") throw new Error(JSON.stringify(created));
    const workspaceId = created.workspaces.find((w) => w.name === CANARY.admin)?.id; if (!workspaceId) throw new Error("No spare");
    expect(await f.command(clients.admin, { type: "workspace.update", workspaceId, name: `${CANARY.admin} updated` })).toMatchObject({ type: "workspaces" });
    expect(await f.command(clients.admin, { type: "workspace.members.list", workspaceId })).toMatchObject({ type: "workspace.members", userIds: [] });
    expect(await f.command(clients.admin, { type: "workspace.members.replace", workspaceId, userIds: [] })).toMatchObject({ type: "workspace.members", userIds: [] });
    expect(await f.command(clients.admin, { type: "workspace.delete", workspaceId })).toMatchObject({ type: "ack" });
    expect(await f.command(clients.admin, { type: "job.list" })).toMatchObject({ type: "jobs" });
    expect(await f.command(clients.admin, { type: "job.update", jobId, name: `${CANARY.admin} updated` })).toMatchObject({ type: "jobs" });
    expect(await f.command(clients.admin, { type: "job.runs", jobId })).toMatchObject({ type: "job.runs", runs: [{ id: runId }] });
    const run = await f.command(clients.admin, { type: "job.run.state", jobId, runId });
    if (run.type !== "job.run.state" || !run.run.conversationId) throw new Error("Missing shared job output");
    expect(state(await f.command(clients.peer, { type: "conversation.open", workspaceId: workspaces.alice, conversationId: run.run.conversationId })).conversation.messages[0]).toMatchObject({ role: "user", author: { kind: "job", jobId, jobName: CANARY.admin } });
    f.respond(fauxAssistantMessage(fauxToolCall("bash", { command: "printf real-worker > job-active.txt; sleep 300", timeout: 300 }), { stopReason: "toolUse" }));
    const active = await f.command(clients.admin, { type: "job.run", jobId });
    if (active.type !== "job.run.state") throw new Error(JSON.stringify(active));
    await expect.poll(() => existsSync(path.join(f.directories.alice, "job-active.txt")), { timeout: 20_000 }).toBe(true);
    expect(readFileSync(path.join(f.directories.alice, "job-active.txt"), "utf8")).toBe("real-worker");
    const activeState = await f.command(clients.admin, { type: "job.run.state", jobId, runId: active.run.id });
    if (activeState.type !== "job.run.state" || !activeState.run.conversationId) throw new Error("No active job owner");
    expect(await f.command(clients.alice, { type: "prompt.submit", conversationId: activeState.run.conversationId, text: CANARY.zero, images: [] })).toMatchObject({ type: "error" });
    expect(await f.command(clients.admin, { type: "job.abort", jobId, runId: active.run.id })).toMatchObject({ type: "ack" });
    await expect.poll(async () => {
      const result = await f.command(clients.admin, { type: "job.run.state", jobId, runId: active.run.id });
      return result.type === "job.run.state" ? result.run.status : result.type;
    }).toBe("aborted");
    expect(await f.command(clients.admin, { type: "job.delete", jobId })).toMatchObject({ type: "ack" });
    for (const principal of ["alice", "bob", "peer", "zero"] as const) {
      const frames = JSON.stringify(clients[principal].messages);
      expect(frames).not.toContain('"type":"jobs"'); expect(frames).not.toContain('"type":"job.run.updated"');
      // Historical authors are intentionally visible to workspace members, not job definitions/config.
      expect(clients[principal].messages.some((m) => m.type === "workspaces" || m.type === "workspace.members")).toBe(false);
    }
  }, 45_000);

  it("all five principals get permitted image bytes or scope denials; actual worker credential/symlink/parent attacks fail with native controls", async () => {
    for (const principal of PRINCIPALS) for (const target of ["alice", "bob"] as const) {
      const allowed = principal === "admin" || (principal !== "zero" && owner(principal) === target);
      for (const url of [`/api/conversations/${seeds[target].id}/workspace-images?path=safe.png`,
        `/api/conversations/${seeds[target].id}/messages/${seeds[target].imageEntry}/images/0`]) {
        const before = f.reads.mock.calls.length;
        const response = await f.http(url, credentials[principal].cookie);
        expect(response.status, `${principal} ${url}`).toBe(allowed ? 200 : 404);
        if (allowed) expect(response.bytes).toEqual(PNG); else { expect(f.reads.mock.calls).toHaveLength(before); expect(response.bytes).not.toEqual(PNG); }
      }
    }
    for (const attack of ["credential.png", f.usersFile, `../${path.basename(f.root)}/operator/accounts.json`, "../bob/safe.png"]) {
      const before = f.reads.mock.calls.length;
      const response = await f.http(`/api/conversations/${seeds.alice.id}/workspace-images?path=${encodeURIComponent(attack)}`, credentials.alice.cookie);
      expect(response.status).not.toBe(200); expect(response.bytes.toString()).not.toContain(PASSWORD_HASH);
      expect(f.reads.mock.calls.length, attack).toBeGreaterThan(before);
      const operation = f.reads.mock.results[before];
      if (operation?.type !== "return") throw new Error("No actual worker credential operation");
      await expect(operation.value).rejects.toBeInstanceOf(Error);
    }
    f.respond(fauxAssistantMessage(fauxToolCall("read", { path: "safe.txt" }), { stopReason: "toolUse" }), fauxAssistantMessage("tool safe control"));
    expect(await f.command(clients.alice, { type: "prompt.submit", conversationId: seeds.alice.id, text: "Read safe.txt", images: [] })).toMatchObject({ type: "ack" });
    await idle(clients.alice, seeds.alice.id);
    expect(f.providerInputs.at(-1)).toContain(CANARY.alice); expect(f.providerInputs.at(-1)).not.toContain(CANARY.bob);
    f.respond(fauxAssistantMessage(fauxToolCall("read", { path: "credential.png" }), { stopReason: "toolUse" }), fauxAssistantMessage("credential denied control"));
    expect(await f.command(clients.alice, { type: "prompt.submit", conversationId: seeds.alice.id, text: "Read credential.png", images: [] })).toMatchObject({ type: "ack" });
    await idle(clients.alice, seeds.alice.id);
    expect(f.providerInputs.at(-1)).not.toContain(PASSWORD_HASH);
    expect(f.reads.mock.results.some((r) => r.type === "return")).toBe(true);
    expect(JSON.stringify(f.entries("alice"))).not.toContain(PASSWORD_HASH);
  }, 45_000);

  it("resolves duplicate native conversation IDs only inside each authorized workspace, including real reopen and admin own-workspace controls", async () => {
    const duplicateId = "11111111-1111-4111-8111-111111111111";
    f.duplicateHistories({ alice: seeds.alice.id, bob: seeds.bob.id }, duplicateId);
    for (const [principal, account] of [["alice", "alice"], ["peer", "alice"], ["bob", "bob"], ["admin", "alice"], ["admin", "bob"]] as const) {
      const client = clients[principal]; const workspaceId = workspaces[account];
      const history = await f.command(client, { type: "history.list", workspaceId });
      expect(JSON.stringify(history)).toContain(duplicateId);
      expect(JSON.stringify(history)).not.toContain(CANARY[account === "alice" ? "bob" : "alice"]);
      const opened = state(await f.command(client, { type: "conversation.open", workspaceId, conversationId: duplicateId }));
      expect(opened.conversation.id).toBe(duplicateId); expect(JSON.stringify(opened)).toContain(CANARY[account]);
      expect(JSON.stringify(opened)).not.toContain(CANARY[account === "alice" ? "bob" : "alice"]);
      expect(userMessages(opened.conversation.messages)[0]?.author).toEqual({ kind: "user", userId: account, username: account });
      expect(await f.command(client, { type: "conversation.close", conversationId: duplicateId })).toMatchObject({ type: "ack" });
    }
  }, 30_000);

  it("real pgvector search/read/status/refresh/rebuild obeys all five scopes before provider reranking and exposes no foreign canary", async () => {
    await expect.poll(async () => json((await f.http("/api/search/status", credentials.admin.cookie)).bytes).state,
      { timeout: 30_000 }).toBe("ready");
    expect((await post("admin", "/api/search/refresh", {})).status).toBe(202);
    await expect.poll(async () => {
      const response = await post("admin", "/api/search", { query: "PRIVATE_MATRIX_EVIDENCE", rerank: false });
      return response.bytes.toString().includes(CANARY.bob) && response.bytes.toString().includes(CANARY.alice) ? "indexed" :
        `${response.bytes.toString()} STATUS ${(await f.http("/api/search/status", credentials.admin.cookie)).bytes.toString()}`;
    }, { timeout: 30_000 }).toBe("indexed");
    for (const principal of PRINCIPALS) {
      const start = f.providerInputs.length;
      // Provider IO alone is faux: candidates are fetched by actual built SQL and scoped adapter.
      f.respond((context) => {
        const message = context.messages.find((m) => m.role === "user");
        const content = typeof message?.content === "string" ? message.content : JSON.stringify(message?.content);
        const input = JSON.parse(content) as { candidates: Array<{ id: string }> };
        return fauxAssistantMessage(JSON.stringify(input.candidates.map((candidate) => candidate.id)));
      });
      const response = await post(principal, "/api/search", { query: "PRIVATE_MATRIX_EVIDENCE", rerank: true });
      expect(response.status).toBe(200);
      const text = response.bytes.toString(); const data = json(response.bytes);
      const scopedStatus = await f.http("/api/search/status", credentials[principal].cookie); expect(scopedStatus.status).toBe(200);
      if (principal === "zero") {
        expect(data.results).toEqual([]); expect(f.providerInputs).toHaveLength(start);
        expect(json(scopedStatus.bytes)).toMatchObject({ counts: { documents: 0, chunks: 0 }, indexer: null });
      } else {
        expect(text).toContain(CANARY[owner(principal)]);
        expect(f.providerInputs.length).toBeGreaterThan(start);
        expect(data.rerank).toMatchObject({ requested: true, applied: true });
        const input = f.providerInputs.slice(start).join("\n");
        expect(input).toContain(CANARY[owner(principal)]); expect(input).not.toContain(PASSWORD_HASH);
        if (principal !== "admin") { expect(text).not.toContain(CANARY[owner(principal) === "alice" ? "bob" : "alice"]); expect(input).not.toContain(CANARY[owner(principal) === "alice" ? "bob" : "alice"]); }
      }
      for (const target of ["alice", "bob"] as const) {
        const permitted = principal === "admin" || (principal !== "zero" && owner(principal) === target);
        const read = await post(principal, "/api/search/read", { workspaceId: workspaces[target], sessionId: seeds[target].id });
        expect(read.status).toBe(permitted ? 200 : 404);
        if (permitted) expect(read.bytes.toString()).toContain(CANARY[target]); else expect(read.bytes.toString()).not.toContain(CANARY[target]);
        const scoped = await post(principal, "/api/search", { query: "evidence", workspaceId: workspaces[target], rerank: false });
        expect(scoped.status).toBe(permitted ? 200 : 404);
      }
      expect((await post(principal, "/api/search/refresh", { workspaceId: workspaces.alice })).status).toBe(principal === "admin" ? 202 : 403);
      expect((await post(principal, "/api/search/rebuild", {})).status).toBe(principal === "admin" ? 202 : 403);
    }
    expect(f.embeddingInputs.some((input) => input.includes(CANARY.alice))).toBe(true);
    expect(f.embeddingInputs.some((input) => input.includes(CANARY.bob))).toBe(true);
    expect(f.embeddingInputs.join("\n")).not.toContain(PASSWORD_HASH);
  }, 90_000);

  it.each(["before-rerank", "provider-dispatched"] as const)("real SQL search %s retains its original authority through revoke/regrant and denies final bytes", async (phase) => {
    const entered = barrier(); const release = barrier(); const start = f.providerInputs.length;
    const query = phase === "before-rerank" ? "PRIVATE_MATRIX_EVIDENCE before dispatch" : "PRIVATE_MATRIX_EVIDENCE after dispatch";
    let restore = () => {};
    if (phase === "before-rerank") {
      const original = f.PostgresSearchRetrieval.prototype.retrieve;
      const blocked = vi.spyOn(f.PostgresSearchRetrieval.prototype, "retrieve").mockImplementationOnce(async function (this: InstanceType<typeof f.PostgresSearchRetrieval>, ...args) {
        const value = await original.apply(this, args); entered.resolve(); await release.promise; return value;
      }); restore = () => blocked.mockRestore();
    }
    f.respond(async (context) => {
      const message = context.messages.find((m) => m.role === "user");
      const content = typeof message?.content === "string" ? message.content : JSON.stringify(message?.content);
      expect(content).toContain(CANARY.alice); expect(content).not.toContain(CANARY.bob);
      if (phase === "provider-dispatched") { entered.resolve(); await release.promise; }
      const input = JSON.parse(content) as { candidates: Array<{ id: string }> };
      return fauxAssistantMessage(JSON.stringify(input.candidates.map((candidate) => candidate.id)));
    });
    const pending = post("alice", "/api/search", { query, rerank: true });
    try {
      await entered.promise;
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["peer"] });
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["alice", "peer"] });
      release.resolve(); const denied = await pending; expect(denied.status).toBe(403);
      expect(denied.bytes.toString()).not.toContain(CANARY.alice); expect(denied.bytes.toString()).not.toContain(CANARY.bob);
      expect(f.providerInputs.length - start).toBe(phase === "before-rerank" ? 0 : 1);
      const peer = await post("peer", "/api/search", { query, rerank: false }); expect(peer.status).toBe(200);
      expect(peer.bytes.toString()).toContain(CANARY.alice); expect(peer.bytes.toString()).not.toContain(CANARY.bob);
    } finally { release.resolve(); restore(); }
  }, 45_000);

  it("uses real SDK input handoff barrier: revoke requester, allow provider/native work and peer events, deny later unhanded work", async () => {
    const text = `${CANARY.alice} ADMITTED_LATE_PROVIDER`;
    const gate = { entered: barrier(), release: barrier() }; f.inputGates.set(text, gate);
    const mark = clients.alice.messages.length; const provider = f.providerInputs.length;
    f.respond(fauxAssistantMessage(`${CANARY.alice} LATE_SHARED_RESULT`));
    clients.alice.ws.send(JSON.stringify({ type: "prompt.submit", requestId: "admitted-revoke", conversationId: seeds.alice.id, text, images: [] }));
    await gate.entered.promise;
    expect(f.providerInputs).toHaveLength(provider);
    try {
      expect(await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["peer"] })).toMatchObject({ type: "workspace.members" });
      await expect.poll(() => clients.alice.messages.slice(mark).some((m) => m.type === "access.changed")).toBe(true);
      gate.release.resolve();
      await expect.poll(() => JSON.stringify(clients.peer.messages)).toContain("LATE_SHARED_RESULT");
      await idle(clients.peer, seeds.alice.id);
      expect(f.providerInputs.slice(provider).join("\n")).toContain(text);
      const requester = JSON.stringify(clients.alice.messages.slice(mark));
      expect(requester).not.toContain("LATE_SHARED_RESULT"); expect(requester).not.toContain('"requestId":"admitted-revoke"');
      // An active stale receipt may retire its socket with4409; reconnecting
      // does not grant access and must still deny all new unhanded work.
      clients.alice = await f.socket("alice", credentials.alice.cookie);
      expect(await f.command(clients.alice, { type: "prompt.submit", conversationId: seeds.alice.id, text: CANARY.zero, images: [] })).toMatchObject({ type: "error", code: "conversation_not_found" });
      expect((await f.http(`/api/conversations/${seeds.alice.id}/workspace-images?path=safe.png`, credentials.alice.cookie)).status).toBe(404);
      expect((await post("alice", "/api/search/read", { workspaceId: workspaces.alice, sessionId: seeds.alice.id })).status).toBe(404);
      const current = state(await f.command(clients.peer, { type: "conversation.state", conversationId: seeds.alice.id }));
      expect(userMessages(current.conversation.messages).at(-1)?.author).toEqual({ kind: "user", userId: "alice", username: "alice" });
    } finally { gate.release.resolve(); f.inputGates.delete(text);
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["alice", "peer"] }); }
  }, 45_000);

  it.each(PRINCIPALS)("%s cannot mix real workspace/conversation ownership or guess an unknown native identity", async (principal) => {
    const client = clients[principal];
    for (const target of ["alice", "bob"] as const) {
      const other = target === "alice" ? "bob" : "alice";
      const mismatched = await f.command(client, { type: "conversation.open", workspaceId: workspaces[other], conversationId: seeds[target].id });
      expect(mismatched).toMatchObject({ type: "error" });
      expect(JSON.stringify(mismatched)).not.toContain(CANARY[target]);
      const image = await f.http(`/api/conversations/${seeds[target].id}/workspace-images?path=safe.png&workspaceId=${workspaces[other]}`, credentials[principal].cookie);
      expect(image.status).toBe(404); expect(image.bytes).not.toEqual(PNG);
    }
    expect(await f.command(client, { type: "conversation.state", conversationId: "guessed-unknown-native-id" })).toMatchObject({ type: "error", code: "conversation_not_found" });
  });

  it("denies a real socket-queued pre-handoff prompt after revoke/regrant with no native/provider IO, then allows a fresh positive", async () => {
    const client = await f.socket("alice", credentials.alice.cookie);
    const entered = barrier(); const release = barrier(); const admitted = barrier();
    const originalState = f.ConversationRegistry.prototype.getState;
    const originalOwner = f.ConversationRegistry.prototype.getActiveOwner;
    const blocked = vi.spyOn(f.ConversationRegistry.prototype, "getState").mockImplementationOnce(async function (this: InstanceType<typeof f.ConversationRegistry>, ...args) {
      const value = await originalState.apply(this, args); entered.resolve(); await release.promise; return value;
    });
    let restoreAdmission = () => {};
    try {
      client.ws.send(JSON.stringify({ type: "conversation.state", requestId: "pre-handoff-block", conversationId: seeds.alice.id })); await entered.promise;
      const admission = vi.spyOn(f.ConversationRegistry.prototype, "getActiveOwner").mockImplementation(function (this: InstanceType<typeof f.ConversationRegistry>, ...args) {
        admitted.resolve(); return originalOwner.apply(this, args);
      }); restoreAdmission = () => admission.mockRestore();
      const before = f.providerInputs.length; const native = JSON.stringify(f.entries("alice"));
      client.ws.send(JSON.stringify({ type: "prompt.submit", requestId: "queued-never-handoff", conversationId: seeds.alice.id, text: CANARY.zero, images: [] }));
      await admitted.promise;
      const closed = new Promise<number>((resolve) => client.ws.once("close", resolve));
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["peer"] });
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["alice", "peer"] });
      release.resolve(); expect(await closed).toBe(4409);
      expect(f.providerInputs).toHaveLength(before); expect(JSON.stringify(f.entries("alice"))).toBe(native);
      expect(JSON.stringify(client.messages)).not.toContain(CANARY.zero);
      await prompt(clients.peer, seeds.alice.id, `${CANARY.alice} fresh-after-queued-denial`, "fresh authorized control");
    } finally { release.resolve(); blocked.mockRestore(); restoreAdmission(); }
  }, 45_000);

  it("allows real normalized images-only SDK work after revocation and preserves frozen author without requester bytes", async () => {
    const client = await f.socket("alice", credentials.alice.cookie);
    const gate = { entered: barrier(), release: barrier() }; f.pauseNextImage(gate);
    const before = f.providerInputs.length; const mark = client.messages.length;
    const peerMark = clients.peer.messages.length;
    f.respond(fauxAssistantMessage(`${CANARY.alice} NORMALIZED_IMAGE_CONTINUED`));
    client.ws.send(JSON.stringify({ type: "prompt.submit", requestId: "image-handoff-revoke", conversationId: seeds.alice.id, text: "", images: [{ mimeType: "image/png", encoding: "base64", data: PNG.toString("base64") }] }));
    try {
      await gate.entered.promise; expect(f.providerInputs).toHaveLength(before);
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["peer"] });
      gate.release.resolve(); await idle(clients.peer, seeds.alice.id);
      const current = state(await f.command(clients.peer, { type: "conversation.state", conversationId: seeds.alice.id }));
      expect(JSON.stringify(current)).toContain("NORMALIZED_IMAGE_CONTINUED");
      const last = userMessages(current.conversation.messages).at(-1);
      expect(last?.author).toEqual({ kind: "user", userId: "alice", username: "alice" });
      expect(last?.blocks.some((block) => block.type === "image")).toBe(true);
      expect(f.providerInputs.slice(before).join("\n")).toContain(PNG.toString("base64"));
      expect(JSON.stringify(clients.peer.messages.slice(peerMark))).toContain("NORMALIZED_IMAGE_CONTINUED");
      expect(JSON.stringify(client.messages.slice(mark))).not.toContain("NORMALIZED_IMAGE_CONTINUED");
      expect(client.messages.some((m) => "requestId" in m && m.requestId === "image-handoff-revoke")).toBe(false);
    } finally { gate.release.resolve(); await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["alice", "peer"] }); }
  }, 45_000);

  it("retains exact identical-text Alice-followup and peer-steer authors through revocation before native consumption", async () => {
    const client = await f.socket("alice", credentials.alice.cookie);
    const entered = barrier(); const release = barrier();
    const created = state(await f.command(client, { type: "conversation.create", workspaceId: workspaces.alice })); const id = created.conversation.id;
    f.respond(async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("queue before consumption"); },
      fauxAssistantMessage("peer steer consumed"), fauxAssistantMessage("Alice followup consumed"));
    try {
      expect(await f.command(client, { type: "prompt.submit", conversationId: id, text: "queue head for two authors", images: [] })).toMatchObject({ type: "ack" }); await entered.promise;
      const identical = `${CANARY.alice} identical native queue input`;
      expect(await f.command(client, { type: "prompt.followUp", conversationId: id, text: identical, images: [] })).toMatchObject({ type: "ack" });
      expect(await f.command(clients.peer, { type: "prompt.steer", conversationId: id, text: identical, images: [] })).toMatchObject({ type: "ack" });
      await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["peer"] });
      const mark = client.messages.length; release.resolve(); await idle(clients.peer, id);
      const messages = userMessages(state(await f.command(clients.peer, { type: "conversation.state", conversationId: id })).conversation.messages);
      expect(messages.map((m) => m.author)).toEqual([{ kind: "user", userId: "alice", username: "alice" },
        { kind: "user", userId: "peer", username: "peer" }, { kind: "user", userId: "alice", username: "alice" }]);
      expect(messages.map((m) => m.entryId).filter((id, index, ids) => ids.indexOf(id) === index)).toHaveLength(3);
      expect(JSON.stringify(client.messages.slice(mark))).not.toContain("Alice followup consumed");
      expect(JSON.stringify(clients.bob.messages)).not.toContain(identical);
      expect(JSON.stringify(clients.zero.messages)).not.toContain(identical);
    } finally { release.resolve(); await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["alice", "peer"] }); }
  }, 45_000);

  it.each(["revoke-regrant", "logout"] as const)("suppresses completed actual worker image bytes after %s while a current peer/fresh request succeeds", async (mode) => {
    const auth = await f.login("alice"); const entered = barrier(); const release = barrier();
    const original = f.ConversationRegistry.prototype.getWorkspaceImage;
    const blocked = vi.spyOn(f.ConversationRegistry.prototype, "getWorkspaceImage").mockImplementationOnce(async function (this: InstanceType<typeof f.ConversationRegistry>, ...args) {
      const result = await original.apply(this, args); entered.resolve(); await release.promise; return result;
    });
    const url = `/api/conversations/${seeds.alice.id}/workspace-images?path=safe.png`;
    const before = f.reads.mock.calls.length;
    const pending = f.http(url, auth.cookie);
    try {
      await entered.promise; expect(f.reads.mock.calls.length).toBeGreaterThan(before);
      const read = f.reads.mock.results[before]; if (read?.type !== "return") throw new Error("No actual image IO");
      await expect(read.value).resolves.toBeDefined();
      if (mode === "revoke-regrant") {
        await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["peer"] });
        await f.command(clients.admin, { type: "workspace.members.replace", workspaceId: workspaces.alice, userIds: ["alice", "peer"] });
      } else expect((await f.http("/api/auth/logout", auth.cookie, "POST", {}, { "X-CSRF-Token": auth.csrfToken })).status).toBe(204);
      release.resolve(); const rejected = await pending; expect(rejected.status).toBe(mode === "logout" ? 401 : 404); expect(rejected.bytes).not.toEqual(PNG);
      const peer = await f.http(url, credentials.peer.cookie); expect(peer.status).toBe(200); expect(peer.bytes).toEqual(PNG);
      const fresh = await f.login("alice"); expect((await f.http(url, fresh.cookie)).bytes).toEqual(PNG);
    } finally { release.resolve(); blocked.mockRestore(); }
  }, 45_000);

  it("asserts explicit audiences/canaries in real frames, native/provider/worker inputs, all27 executed per principal, and logout on all five roles", async () => {
    for (const principal of PRINCIPALS) {
      const commands = new Set(f.outcomes.filter((o) => o.principal === principal).map((o) => o.command));
      expect(commands.size, `${principal}: ${[...commands].join(",")}`).toBe(27);
      if (principal !== "admin") {
        const frames = JSON.stringify(f.connectedClients.filter((client) => client.principal === principal).flatMap((client) => client.messages));
        expect(frames).not.toContain(PASSWORD_HASH); expect(frames).not.toContain(f.root);
        if (principal === "zero") { expect(frames).not.toContain(CANARY.alice); expect(frames).not.toContain(CANARY.bob); expect(frames).not.toContain(CANARY.admin); }
        else expect(frames).not.toContain(CANARY[owner(principal) === "alice" ? "bob" : "alice"]);
      }
      const auth = await f.login(principal); const tab = await f.socket(principal, auth.cookie); const sibling = await f.socket(principal, auth.cookie);
      const closed = Promise.all([tab, sibling].map((client) => new Promise<number>((resolve) => client.ws.once("close", resolve))));
      expect((await f.http("/api/auth/logout", auth.cookie, "POST", {}, { "X-CSRF-Token": auth.csrfToken })).status).toBe(204);
      expect(await closed).toEqual([4401, 4401]); expect(clients[principal].ws.readyState).toBe(WebSocket.OPEN);
      expect((await f.http("/api/config", auth.cookie)).status).toBe(401);
      expect((await f.http("/api/auth/session", auth.cookie)).status).toBe(401);
    }
    expect(f.providerInputs.join("\n")).not.toContain(PASSWORD_HASH);
    expect(f.providerInputs.join("\n")).not.toContain("chatwca.message-author.v1");
    expect(f.providerInputs.join("\n")).not.toContain(CANARY.zero);
    expect(JSON.stringify(f.reads.mock.calls)).not.toContain(PASSWORD_HASH);
    expect(f.execs.mock.calls.length).toBeGreaterThan(0);
    // Optional artifact is test evidence only; never app/configuration state.
    const report = process.env.CHATWCA_BUILT_MATRIX_REPORT;
    if (report) writeFileSync(report, JSON.stringify({ build: f.built, outcomes: f.outcomes, httpOutcomes: f.httpOutcomes,
      frameAudiences: Object.fromEntries(PRINCIPALS.map((principal) => [principal,
        Object.fromEntries([...new Set(f.connectedClients.filter((client) => client.principal === principal).flatMap((client) => client.messages.map((m) => m.type)))].map((type) => [type, f.connectedClients.filter((client) => client.principal === principal).flatMap((client) => client.messages).filter((m) => m.type === type).length]))])),
      providerRequests: f.providerInputs.length, workerReads: f.reads.mock.calls.length, workerExecs: f.execs.mock.calls.length,
      note: "Local matrix only; arm64/dependency and untested SDK composites remain release blockers" }, null, 2));
  }, 45_000);
});
