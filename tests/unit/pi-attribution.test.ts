import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { AUTHOR_CUSTOM_TYPE, authorMetadata, resolveMessageAuthors } from "../../src/server/message-attribution.js";
import { chunkMessages } from "../../src/server/search/chunk.js";
import { extractSession } from "../../src/server/search/extract.js";
import { serializeActiveBranch } from "../../src/server/serialize.js";
import { PiEventNormalizer, type NormalizedPiEvent } from "../../src/server/normalize-events.js";
import type { RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import type { ConversationEvent } from "../../src/shared/protocol.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });
function barrier() { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; }
const alice = { kind: "user" as const, userId: "alice", username: "Alice" };
const bob = { kind: "user" as const, userId: "bob", username: "Bob" };
async function fixture(extensions: ExtensionFactory[] = []) {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-attribution-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, "workspace"); const agentDir = path.join(root, "agent"); const sessionDirectory = path.join(root, "sessions");
  await Promise.all([cwd, agentDir, sessionDirectory].map((directory) => mkdir(directory)));
  const faux = fauxProvider({ tokensPerSecond: 1_000_000, models: [{ id: "vision", input: ["text", "image"] }] });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
  modelRuntime.registerNativeProvider(faux.provider);
  const factory = await PiRuntimeFactory.create({ modelRuntime, strictModelRuntime: modelRuntime, agentDir,
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }), resourceLoaderOptions: { extensionFactories: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }),
    sessionOptions: () => ({ model: faux.getModel(), noTools: "all" }),
  });
  const policy: RuntimeWorkspacePolicy = { workspaceId: "one", cwd, sessionDirectory, securityProfile: "unrestricted", networkPolicy: null, networkPolicySetId: "default", effectiveNetworkPolicySetId: null, networkPolicySet: null, effectiveHttpTools: [], effectiveConversationTools: [] };
  const events: ConversationEvent[] = [];
  const registry = new ConversationRegistry({ runtimeFactory: factory });
  registry.subscribe((event) => { if (event.type === "conversation.event") events.push(event.event); });
  cleanups.push(() => registry.dispose());
  const record = await registry.create(policy);
  faux.setResponses(Array.from({ length: 15 }, () => fauxAssistantMessage("ok")));
  const idle = () => record.session.waitForIdle();
  return { root, factory, registry, record, faux, policy, events, idle };
}
const image = { type: "image" as const, mimeType: "image/png" as const, encoding: "base64" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==" };

describe("real pinned Pi attribution adapter", () => {
  it("overlapping native queue preparation can overtake without mixing frozen identities", async () => {
    const enteredInput = barrier(); const releaseInput = barrier(); cleanups.push(async () => releaseInput.resolve());
    let inputs = 0;
    const f = await fixture([(pi) => { pi.on("input", async (event) => {
      if (event.text === "same" && inputs++ === 0) { enteredInput.resolve(); await releaseInput.promise; }
      return { action: "continue" };
    }); }]);
    const providerEntered = barrier(); const releaseProvider = barrier(); cleanups.push(async () => releaseProvider.resolve());
    f.faux.setResponses([async () => { providerEntered.resolve(); await releaseProvider.promise; return fauxAssistantMessage("root"); }, fauxAssistantMessage("steer"), fauxAssistantMessage("follow")]);
    await f.registry.prompt(f.record.id, "root", [], undefined, { author: bob, recheck() {} }); await providerEntered.promise;
    let revoked = false;
    const follow = f.registry.prompt(f.record.id, "same", [], "followUp", { author: alice, recheck() { if (revoked) throw new Error("stale original"); } });
    await enteredInput.promise; revoked = true;
    await f.registry.prompt(f.record.id, "same", [], "steer", { author: bob, recheck() {} });
    expect((await f.registry.getState(f.record.id)).queue).toMatchObject({ steering: [{ author: bob }], followUp: [] });
    releaseInput.resolve(); await follow;
    expect((await f.registry.getState(f.record.id)).queue).toMatchObject({ steering: [{ author: bob }], followUp: [{ author: alice }] });
    releaseProvider.resolve(); await f.idle();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).filter((m) => m.role === "user").map((m) => m.author)).toEqual([bob, bob, alice]);
  });
  it("explicit close retires actual blocked SDK preparation without untracked late provider/persistence work", async () => {
    const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    const f = await fixture([(pi) => { pi.on("input", async () => { entered.resolve(); await release.promise; return { action: "continue" }; }); }]);
    const submission = f.registry.prompt(f.record.id, "pending close", [], undefined, { author: alice, recheck() {} });
    const failed = expect(submission).rejects.toBeDefined();
    await entered.promise;
    await f.registry.close(f.record.id); release.resolve(); await failed;
    expect(f.faux.state.callCount).toBe(0);
    expect(f.registry.get(f.record.id)).toBeUndefined();
  });
  it.each(["steer", "followUp"] as const)("image-only %s retains exact author and does not expose Pi's ghost queue labels", async (mode) => {
    const f = await fixture(); const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("root"); }, fauxAssistantMessage("image reply")]);
    await f.registry.prompt(f.record.id, "root", [], undefined, { author: bob, recheck() {} }); await entered.promise;
    await f.registry.prompt(f.record.id, "", [image], mode, { author: alice, recheck() {} });
    const key = mode === "steer" ? "steering" : "followUp";
    expect((await f.registry.getState(f.record.id)).queue[key][0]).toMatchObject({ text: "", imageCount: 1, author: alice });
    release.resolve(); await f.idle();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).filter((m) => m.role === "user").at(-1)).toMatchObject({ author: alice, blocks: [expect.objectContaining({ type: "text" }), expect.objectContaining({ type: "image" })] });
    expect((await f.registry.getState(f.record.id)).queue[key]).toEqual([]);
    expect(f.events.findLast((event) => event.type === "conversation.queue")?.payload).toEqual({ steering: [], followUp: [] });
    // Pinned Pi's UI string queue leaves image-only ghost labels. Our exact map must not.
    expect(f.record.session.pendingMessageCount).toBe(1);
  });
  it("native abort retains queued identities until explicit clear and cannot transfer authors to a new input", async () => {
    const f = await fixture(); const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("root"); }, fauxAssistantMessage("next")]);
    await f.registry.prompt(f.record.id, "root", [], undefined, { author: bob, recheck() {} }); await entered.promise;
    await f.registry.prompt(f.record.id, "same", [], "followUp", { author: alice, recheck() {} });
    const aborted = f.registry.abort(f.record.id); release.resolve(); await aborted; await f.idle();
    expect((await f.registry.getState(f.record.id)).queue.followUp[0]?.author).toEqual(alice);
    expect(f.events.findLast((event) => event.type === "conversation.queue")?.payload).toEqual({ steering: [], followUp: [{ text: "same", imageCount: 0, author: alice }] });
    f.record.session.clearQueue();
    await Promise.resolve();
    expect(f.events.findLast((event) => event.type === "conversation.queue")?.payload).toEqual({ steering: [], followUp: [] });
    await f.registry.prompt(f.record.id, "same", [], undefined, { author: bob, recheck() {} }); await f.idle();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).filter((m) => m.role === "user").map((m) => m.author)).toEqual([bob, bob]);
  });
  it("native clear abandons Alice's object without transferring her author to identical Bob input", async () => {
    const f = await fixture(); const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("root"); }, fauxAssistantMessage("next")]);
    await f.registry.prompt(f.record.id, "root", [], undefined, { author: bob, recheck() {} }); await entered.promise;
    await f.registry.prompt(f.record.id, "same", [], "followUp", { author: alice, recheck() {} });
    f.record.session.clearQueue();
    expect((await f.registry.getState(f.record.id)).queue.followUp).toEqual([]);
    await f.registry.prompt(f.record.id, "same", [], "followUp", { author: bob, recheck() {} });
    release.resolve(); await f.idle();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).filter((m) => m.role === "user").map((m) => m.author)).toEqual([bob, bob]);
  });
  it("handled/native preflight/image-validation failures leave no association for the next valid submission", async () => {
    const f = await fixture([(pi) => { pi.on("input", (event) => event.text === "handled" ? { action: "handled" } : { action: "continue" }); }]);
    await expect(f.registry.prompt(f.record.id, "handled", [], undefined, { author: alice, recheck() {} })).rejects.toBeDefined();
    expect(f.record.session.sessionManager.getEntries().filter((e) => e.type === "custom" && e.customType === AUTHOR_CUSTOM_TYPE)).toHaveLength(0);
    await expect(f.registry.prompt(f.record.id, "invalid image", [{ mimeType: "image/png", encoding: "base64", data: "invalid!" }], undefined, { author: alice, recheck() {} })).rejects.toBeDefined();
    const model = f.record.session.agent.state.model;
    f.record.session.agent.state.model = { ...f.faux.getModel(), provider: "synthetic-no-credentials" };
    await expect(f.registry.prompt(f.record.id, "no auth", [], undefined, { author: alice, recheck() {} })).rejects.toBeDefined();
    f.record.session.agent.state.model = model;
    await f.registry.prompt(f.record.id, "same", [], undefined, { author: bob, recheck() {} }); await f.idle();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).filter((m) => m.role === "user").map((m) => m.author)).toEqual([bob]);
  });
  it("metadata does not enter actual provider context, extracted dialogue or embedding chunks", async () => {
    const f = await fixture(); let providerContext: unknown;
    f.faux.setResponses([(context) => { providerContext = context; return fauxAssistantMessage("reply"); }]);
    await f.registry.prompt(f.record.id, "search text", [], undefined, { author: alice, recheck() {} }); await f.idle();
    expect(JSON.stringify(providerContext)).not.toContain(AUTHOR_CUSTOM_TYPE);
    expect(JSON.stringify(providerContext)).not.toContain('"username":"Alice"');
    const manager = SessionManager.open(f.record.sessionFile);
    const entries = manager.getEntries();
    const parents = new Map(entries.filter((e) => e.type === "custom" && e.customType === AUTHOR_CUSTOM_TYPE).map((e) => [e.id, e.parentId]));
    const plain = entries.filter((e) => !parents.has(e.id)).map((entry) => {
      let parentId = entry.parentId; while (parentId !== null && parents.has(parentId)) parentId = parents.get(parentId)!;
      return { ...entry, parentId };
    });
    const withAuthors = extractSession([manager.getHeader(), ...entries]);
    const withoutAuthors = extractSession([manager.getHeader(), ...plain]);
    expect(withAuthors.messages).toEqual(withoutAuthors.messages);
    expect(withAuthors.extractedContentHash).toBe(withoutAuthors.extractedContentHash);
    expect(chunkMessages(withAuthors.messages)).toEqual(chunkMessages(withoutAuthors.messages));
  });
  it("provider failures after native user persistence preserve durable job authors", async () => {
    const f = await fixture();
    const owner = { kind: "scheduled-job" as const, jobId: "job-one", runId: "run-one" };
    const record = await f.registry.createJobConversation(f.policy, owner, await f.registry.reserveRuntimeCapacity());
    f.faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "synthetic provider failure" })]);
    const result = await f.registry.runJobPrompt(record.id, owner, "saved job text", { jobId: "job-one", jobName: "Dispatch snapshot" });
    expect(result.kind).toBe("failed");
    expect(serializeActiveBranch(SessionManager.open(record.sessionFile)).find((m) => m.role === "user")).toMatchObject({ author: { kind: "job", jobId: "job-one", jobName: "Dispatch snapshot" } });
    await expect(f.registry.runJobPrompt(record.id, owner, "bad owner", { jobId: "other", jobName: "Other" })).rejects.toBeDefined();
  });
  it.each(["text", "images-only", "text-image"])("persists exact author before live publication/ack and reloads %s", async (kind) => {
    const f = await fixture();
    await f.registry.prompt(f.record.id, kind === "images-only" ? "" : "same", kind === "text" ? [] : [image], undefined, { author: alice, recheck() {} });
    const file = await readFile(f.record.sessionFile, "utf8");
    expect(file).toContain(AUTHOR_CUSTOM_TYPE);
    await f.idle();
    const live = f.events.filter((e) => e.type === "message.completed").map((e) => e.payload.message).find((m) => m.role === "user");
    expect(live).toMatchObject({ role: "user", author: alice });
    const reopened = SessionManager.open(f.record.sessionFile);
    const persisted = serializeActiveBranch(reopened).find((m) => m.role === "user");
    expect(persisted).toEqual(live);
    expect(resolveMessageAuthors(reopened.getEntries()).get(persisted!.entryId)?.submissionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(f.record.session.agent.state.messages)).not.toContain(AUTHOR_CUSTOM_TYPE);
  });
  it("allows revocation during real SDK input preparation; no originating recheck inside admitted work", async () => {
    const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    const f = await fixture([(pi) => { pi.on("input", async () => { entered.resolve(); await release.promise; return { action: "continue" }; }); }]);
    let revoked = false;
    const recheck = () => { if (revoked) throw new Error("revoked original receipt"); };
    const operation = f.registry.prompt(f.record.id, "shared admitted", [], undefined, { author: alice, recheck });
    await entered.promise; revoked = true; release.resolve(); await operation; await f.idle();
    expect(f.faux.state.callCount).toBe(1);
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile))).toContainEqual(expect.objectContaining({ role: "user", author: alice }));
    await expect(f.registry.prompt(f.record.id, "new denied", [], undefined, { author: bob, recheck })).rejects.toThrow("revoked");
    expect(f.faux.state.callCount).toBe(1);
  });
  it("steering overtakes identical follow-ups with frozen exact object authors and pending views", async () => {
    const f = await fixture(); const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    f.faux.setResponses([async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("root"); }, fauxAssistantMessage("steer"), fauxAssistantMessage("follow")]);
    await f.registry.prompt(f.record.id, "root", [], undefined, { author: bob, recheck() {} });
    await entered.promise;
    await f.registry.prompt(f.record.id, "same", [], "followUp", { author: alice, recheck() {} });
    await f.registry.prompt(f.record.id, "same", [], "steer", { author: bob, recheck() {} });
    const pending = await f.registry.getState(f.record.id);
    expect(pending.queue.followUp[0]?.author).toEqual(alice); expect(pending.queue.steering[0]?.author).toEqual(bob);
    release.resolve(); await f.idle();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).filter((m) => m.role === "user").map((m) => m.author)).toEqual([bob, bob, alice]);
  });
  it("publishes exact pending queues at native insertion and durable consumption, not Pi's early string events", async () => {
    const f = await fixture(); const entered = barrier(); const release = barrier(); cleanups.push(async () => release.resolve());
    const lastQueue = () => f.events.findLast((event) => event.type === "conversation.queue")?.payload;
    const consumedQueues: ReturnType<typeof lastQueue>[] = [];
    f.faux.setResponses([
      async () => { entered.resolve(); await release.promise; return fauxAssistantMessage("root reply"); },
      () => { consumedQueues.push(lastQueue()); return fauxAssistantMessage("steer reply"); },
      () => { consumedQueues.push(lastQueue()); return fauxAssistantMessage("follow reply"); },
    ]);
    await f.registry.prompt(f.record.id, "root", [], undefined, { author: bob, recheck() {} }); await entered.promise;
    await f.registry.prompt(f.record.id, "same", [], "followUp", { author: alice, recheck() {} });
    expect(lastQueue()).toEqual({ steering: [], followUp: [{ text: "same", imageCount: 0, author: alice }] });
    await f.registry.prompt(f.record.id, "same", [], "steer", { author: bob, recheck() {} });
    expect(lastQueue()).toEqual({ steering: [{ text: "same", imageCount: 0, author: bob }], followUp: [{ text: "same", imageCount: 0, author: alice }] });
    release.resolve(); await f.idle();
    expect(consumedQueues).toEqual([
      { steering: [], followUp: [{ text: "same", imageCount: 0, author: alice }] },
      { steering: [], followUp: [] },
    ]);
    expect(lastQueue()).toEqual((await f.registry.getState(f.record.id)).queue);
    const messages = serializeActiveBranch(SessionManager.open(f.record.sessionFile));
    expect(messages).toHaveLength(6);
    expect(messages.filter((message) => message.role === "user").map((message) => message.author)).toEqual([bob, bob, alice]);
  });
  it("detaches exact queue notifications on normalizer disposal, including a notification already scheduled", async () => {
    const f = await fixture();
    const emitted: NormalizedPiEvent[] = [];
    const normalizer = new PiEventNormalizer({ sessionId: f.record.id, getSession: () => f.record.session, emit: (event) => emitted.push(event) });
    f.record.session.agent.followUp({ role: "user", content: "pending", timestamp: 1 });
    normalizer.dispose();
    await Promise.resolve();
    expect(emitted).toEqual([]);
    expect(f.events.findLast((event) => event.type === "conversation.queue")?.payload).toEqual({ steering: [], followUp: [{ text: "pending", imageCount: 0, author: { kind: "unknown" } }] });
    f.record.session.clearQueue();
    await Promise.resolve();
    expect(emitted).toEqual([]);
    expect(f.events.findLast((event) => event.type === "conversation.queue")?.payload).toEqual({ steering: [], followUp: [] });
  });
  it("metadata failure emits no attributed success, returns failure and retires the dirty writer", async () => {
    const f = await fixture();
    const manager = f.record.session.sessionManager;
    const append = manager.appendCustomEntry.bind(manager);
    vi.spyOn(manager, "appendCustomEntry").mockImplementation((...args) => {
      const directory = path.dirname(f.record.sessionFile); const moved = `${directory}-fault`;
      renameSync(directory, moved);
      try { return append(...args); } finally { renameSync(moved, directory); }
    });
    await expect(f.registry.prompt(f.record.id, "failed", [], undefined, { author: alice, recheck() {} })).rejects.toBeDefined();
    await f.idle();
    expect(f.events.some((e) => e.type === "message.completed" && e.payload.message.role === "user")).toBe(false);
    // Pi 1.5 rolls back the failed metadata append; our adapter must still
    // reject success and retire the writer after the user/metadata split fails.
    expect(manager.getEntries().some((e) => e.type === "custom" && e.customType === AUTHOR_CUSTOM_TYPE)).toBe(false);
    expect((await f.registry.getState(f.record.id)).messages.find((m) => m.role === "user")).toMatchObject({ author: { kind: "unknown" } });
    expect(await readFile(f.record.sessionFile, "utf8")).not.toContain(AUTHOR_CUSTOM_TYPE);
    await expect(f.record.runtime.prompt("next", { submission: { submissionId: randomUUID(), author: bob } })).rejects.toBeDefined();
    expect(serializeActiveBranch(SessionManager.open(f.record.sessionFile)).find((m) => m.role === "user")).toMatchObject({ author: { kind: "unknown" } });
  });
  it.each([false, true])("re-materializes late native metadata before fork registration and fails closed on persistence fault (fault=%s)", async (fault) => {
    const f = await fixture();
    await f.record.runtime.prompt("inherited legacy object"); await f.idle();
    await f.record.runtime.prompt("selected editor text"); await f.idle();
    const users = serializeActiveBranch(f.record.session.sessionManager).filter((m) => m.role === "user");
    const metadata = authorMetadata(randomUUID(), users[0]!.entryId, alice);
    f.record.session.sessionManager.appendCustomEntry(AUTHOR_CUSTOM_TYPE, metadata);
    const source = await readFile(f.record.sessionFile, "utf8");
    let registeredAuthor: unknown; let registered = false;
    f.registry.subscribe((event) => {
      if (event.type === "conversation.registered" && event.source === "fork") {
        registered = true;
        registeredAuthor = serializeActiveBranch(event.record.session.sessionManager).find((m) => m.role === "user")?.author;
      }
    });
    if (fault) {
      const append = SessionManager.prototype.appendCustomEntry;
      vi.spyOn(SessionManager.prototype, "appendCustomEntry").mockImplementation(function (this: SessionManager, ...args) {
        const directory = path.dirname(this.getSessionFile()!); const moved = `${directory}-fault`;
        renameSync(directory, moved); try { return append.call(this, ...args); } finally { renameSync(moved, directory); }
      });
      await expect(f.registry.fork(f.record.id, users[1]!.entryId, f.policy)).rejects.toBeDefined();
      expect(registered).toBe(false); expect(f.registry.size).toBe(1);
    } else {
      const fork = await f.registry.fork(f.record.id, users[1]!.entryId, f.policy);
      expect(registeredAuthor).toEqual(alice);
      const manager = SessionManager.open(fork.conversation.sessionFile);
      expect(resolveMessageAuthors(manager.getEntries()).get(users[0]!.entryId)).toEqual(metadata);
      expect(resolveMessageAuthors(manager.getEntries()).has(users[1]!.entryId)).toBe(false);
    }
    expect(await readFile(f.record.sessionFile, "utf8")).toBe(source);
  });
  it("re-materializes retained authors before fork registration and excludes selected editor text", async () => {
    const f = await fixture();
    await f.registry.prompt(f.record.id, "inherited", [], undefined, { author: alice, recheck() {} }); await f.idle();
    await f.registry.prompt(f.record.id, "editor", [], undefined, { author: bob, recheck() {} }); await f.idle();
    const selected = serializeActiveBranch(f.record.session.sessionManager).filter((m) => m.role === "user")[1]!;
    const result = await f.registry.fork(f.record.id, selected.entryId, f.policy);
    expect(result.editorText).toBe("editor");
    const forkUsers = result.conversation.messages.filter((m) => m.role === "user");
    expect(forkUsers).toHaveLength(1); expect(forkUsers[0]?.author).toEqual(alice);
    expect(serializeActiveBranch(SessionManager.open(result.conversation.sessionFile)).filter((m) => m.role === "user")).toEqual(forkUsers);
  });
});
