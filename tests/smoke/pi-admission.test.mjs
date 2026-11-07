// @ts-check
// Characterization only: method instrumentation below is not a production adapter.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
  ModelRuntime, parseSessionEntries, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";

/** @typedef {import('@earendil-works/pi-coding-agent').AgentSession} AgentSession */
/** @typedef {import('@earendil-works/pi-coding-agent').ExtensionFactory} ExtensionFactory */
/** @typedef {import('@earendil-works/pi-agent-core').AgentMessage} AgentMessage */
/** @typedef {import('@earendil-works/pi-coding-agent').SessionMessageEntry} MessageEntry */

function barrier() {
  /** @type {() => void} */
  let release = () => { throw new Error("barrier not initialized"); };
  /** @type {Promise<void>} */
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

/** @param {ExtensionFactory[]} [extensions] */
async function fixture(extensions = []) {
  const root = await mkdtemp(join(tmpdir(), "chatwca-pi-admission-"));
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  const sessionDir = join(root, "sessions");
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(sessionDir)]);
  const faux = fauxProvider({ tokensPerSecond: 1_000_000, models: [{ id: "vision", input: ["text", "image"] }] });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(), modelsPath: null,
    modelsStorePath: join(root, "models-store.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);
  /** @type {import('@earendil-works/pi-coding-agent').CreateAgentSessionRuntimeFactory} */
  const createRuntime = async ({ sessionManager, sessionStartEvent }) => {
    const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false, reserveTokens: 64, keepRecentTokens: 32 } });
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime, settingsManager,
      resourceLoaderOptions: {
        extensionFactories: extensions, noSkills: true, noPromptTemplates: true,
        noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"],
      },
    });
    return { ...(await createAgentSessionFromServices({
      services, sessionManager, sessionStartEvent, model: faux.getModel(), noTools: "all",
    })), services, diagnostics: services.diagnostics };
  };
  const runtime = await createAgentSessionRuntime(createRuntime, {
    cwd, agentDir, sessionManager: SessionManager.create(cwd, sessionDir),
  });
  return {
    root, faux, runtime,
    async close() { await runtime.session.abort(); await runtime.dispose(); await rm(root, { recursive: true, force: true }); },
  };
}

/** @param {SessionManager} manager */
function users(manager) {
  return manager.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "user");
}

/** @param {string | undefined} path */
async function rows(path) {
  assert.ok(path);
  return (await readFile(path, "utf8")).trim().split("\n").map((line) => /** @type {unknown} */ (JSON.parse(line)));
}

// The typed probe deliberately wraps public core insertion and canonical persistence,
// not text/timestamps or Pi's string-only UI queue. ALS distinguishes overlapping calls.
/** @param {AgentSession} session */
function identityProbe(session) {
  /** @type {AsyncLocalStorage<string>} */
  const context = new AsyncLocalStorage();
  /** @type {WeakMap<AgentMessage, string>} */
  const tokens = new WeakMap();
  /** @type {Map<string, AgentMessage>} */
  const objects = new Map();
  /** @type {Map<string, string>} */
  const entries = new Map();
  const agent = session.agent;
  const prompt = agent.prompt.bind(agent);
  const steer = agent.steer.bind(agent);
  const followUp = agent.followUp.bind(agent);
  const append = session.sessionManager.appendMessage.bind(session.sessionManager);
  /** @param {AgentMessage} message */
  function remember(message) {
    const token = context.getStore();
    if (message.role === "user" && token) { tokens.set(message, token); objects.set(token, message); }
  }
  /** @type {typeof agent.prompt} */
  const wrappedPrompt = async (/** @type {string | AgentMessage | AgentMessage[]} */ input, /** @type {import('@earendil-works/pi-ai').ImageContent[]} */ images = []) => {
    if (Array.isArray(input)) input.forEach(remember);
    else if (typeof input !== "string") remember(input);
    return typeof input === "string" ? prompt(input, images) : prompt(input);
  };
  agent.prompt = wrappedPrompt;
  agent.steer = (message) => { remember(message); steer(message); };
  agent.followUp = (message) => { remember(message); followUp(message); };
  session.sessionManager.appendMessage = (message) => {
    const id = append(message);
    const token = tokens.get(message);
    if (token) entries.set(token, id);
    return id;
  };
  return { context, objects, entries };
}

const image = { type: /** @type {const} */ ("image"), mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==" };

test("SDK characterization is pinned to coding-agent 1.5.0", async () => {
  const packageFile = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "../package.json");
  const manifest = /** @type {{ version: string }} */ (JSON.parse(await readFile(packageFile, "utf8")));
  assert.equal(manifest.version, "1.5.0");
});

test("pinned Pi: ordinary async input, started callback, events, append, dispatch order", { timeout: 10_000 }, async () => {
  /** @type {string[]} */
  const order = [];
  const entered = barrier();
  const release = barrier();
  const f = await fixture([(pi) => { pi.on("input", async () => {
    order.push("input:enter"); entered.release(); await release.promise;
    order.push("input:exit"); return { action: "continue" };
  }); }]);
  try {
    const session = f.runtime.session;
    const append = session.sessionManager.appendMessage.bind(session.sessionManager);
    session.sessionManager.appendMessage = (message) => {
      if (message.role === "user") order.push("append:user");
      return append(message);
    };
    session.subscribe((event) => {
      if (event.type === "message_start" || event.type === "message_end") order.push(`${event.type}:${event.message.role}`);
      else if (event.type === "agent_start") order.push(event.type);
    });
    f.faux.setResponses([() => { order.push("provider"); return fauxAssistantMessage("ok"); }]);
    const completion = session.prompt("ordinary", { preflightResult: (result) => { order.push(`preflight:${result}`); } });
    await entered.promise;
    assert.deepEqual(order, ["input:enter"]);
    assert.equal(users(session.sessionManager).length, 0);
    release.release();
    await completion;
    assert.deepEqual(order.filter((s) => !s.endsWith(":system") && !s.endsWith(":assistant")), [
      "input:enter", "input:exit", "preflight:started", "agent_start",
      "message_start:user", "message_end:user", "append:user", "provider",
    ]);
    assert.equal((await rows(session.sessionFile)).length, session.sessionManager.getEntries().length + 1);
  } finally { release.release(); await f.close(); }
});

// Controlled provider IO: no timers, sockets, credentials or paid inference.
/** @param {Awaited<ReturnType<typeof fixture>>} f */
function holdProvider(f) {
  const entered = barrier();
  const release = barrier();
  f.faux.setResponses([
    async () => { entered.release(); await release.promise; return fauxAssistantMessage("first"); },
    fauxAssistantMessage("second"), fauxAssistantMessage("third"), fauxAssistantMessage("fourth"),
  ]);
  return { entered, release };
}

test("pinned Pi: pre-prompt automatic compaction can dispatch a provider request before started", { timeout: 10_000 }, async () => {
  const f = await fixture();
  try {
    const session = f.runtime.session;
    const manager = session.sessionManager;
    const model = f.faux.getModel();
    const old = fauxAssistantMessage("old synthetic context ".repeat(100));
    Object.assign(old, { api: model.api, model: model.id, provider: model.provider });
    manager.appendMessage({ role: "user", content: "old prompt", timestamp: Date.now() - 1000 });
    manager.appendMessage(old);
    manager.appendMessage({ role: "user", content: "recent prompt", timestamp: Date.now() });
    const latest = fauxAssistantMessage("recent response", { stopReason: "aborted" });
    Object.assign(latest, { api: model.api, model: model.id, provider: model.provider });
    latest.usage.input = model.contextWindow;
    latest.usage.totalTokens = model.contextWindow;
    manager.appendMessage(latest);
    session.refreshContext();
    session.settingsManager.setCompactionEnabled(true);
    /** @type {string[]} */
    const order = [];
    f.faux.setResponses([
      () => { order.push("provider:compaction"); return fauxAssistantMessage("synthetic summary"); },
      () => { order.push("provider:prompt"); return fauxAssistantMessage("ok"); },
    ]);
    await session.prompt("new prompt", { preflightResult: (r) => { order.push(`preflight:${r}`); } });
    assert.deepEqual(order, ["provider:compaction", "preflight:started", "provider:prompt"]);
    assert.ok(manager.getBranch().some((entry) => entry.type === "compaction"));
  } finally { await f.close(); }
});

test("pinned Pi: started is after before_agent_start side effects; input-handler throws are not vetoes", { timeout: 10_000 }, async () => {
  /** @type {string[]} */
  const order = [];
  const f = await fixture([(pi) => {
    pi.on("input", () => { order.push("input:throw"); throw new Error("synthetic denial"); });
    pi.on("before_agent_start", () => { pi.appendEntry("test.preflight-side-effect", { synthetic: true }); order.push("extension:append"); });
  }]);
  try {
    f.faux.setResponses([() => { order.push("provider"); return fauxAssistantMessage("ok"); }]);
    await f.runtime.session.prompt("must characterize, not assume veto", {
      preflightResult: (result) => { order.push(`preflight:${result}`); },
    });
    assert.deepEqual(order, ["input:throw", "extension:append", "preflight:started", "provider"]);
    assert.equal(users(f.runtime.session.sessionManager).length, 1);
    assert.ok(f.runtime.session.sessionManager.getBranch().some((e) => e.type === "custom" && e.customType === "test.preflight-side-effect"));
  } finally { await f.close(); }
});

test("pinned Pi: handled input is not a submission; missing synthetic auth rejects without a preflight callback", { timeout: 10_000 }, async () => {
  const f = await fixture([(pi) => { pi.on("input", (event) => event.text === "handled" ? { action: "handled" } : { action: "continue" }); }]);
  try {
    /** @type {string[]} */
    const results = [];
    await f.runtime.session.prompt("handled", { preflightResult: (r) => { results.push(r); } });
    assert.deepEqual(results, ["handled"]);
    assert.equal(users(f.runtime.session.sessionManager).length, 0);
    // Only in-memory credentials exist; this synthetic provider has none.
    f.runtime.session.agent.state.model = { ...f.faux.getModel(), provider: "chatwca-synthetic-unconfigured" };
    await assert.rejects(f.runtime.session.prompt("rejected", { preflightResult: (r) => { results.push(r); } }), /[Nn]o API key/);
    assert.deepEqual(results, ["handled"], "rejected preflight does not report false or invoke a callback");
    assert.equal(f.faux.state.callCount, 0);
    assert.equal(users(f.runtime.session.sessionManager).length, 0);
  } finally { await f.close(); }
});

test("pinned Pi: duplicate follow-up A and steering B retain exact object-to-entry identity while overtaking", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const session = f.runtime.session;
    const probe = identityProbe(session);
    /** @type {string[]} */
    const order = [];
    const append = session.sessionManager.appendMessage.bind(session.sessionManager);
    session.sessionManager.appendMessage = (message) => {
      const id = append(message);
      if (message.role === "user") order.push(`persist:${probe.entries.get("B") === id ? "B" : probe.entries.get("A") === id ? "A" : "root"}`);
      return id;
    };
    session.subscribe((event) => { if (event.type === "queue_update") order.push(`queue:${event.steering.length}/${event.followUp.length}`); });
    const completion = probe.context.run("root", () => session.prompt("start"));
    await hold.entered.promise;
    await probe.context.run("A", () => session.prompt("same", { streamingBehavior: "followUp", preflightResult: (r) => { order.push(`A:${r}`); } }));
    await probe.context.run("B", () => session.prompt("same", { streamingBehavior: "steer", preflightResult: (r) => { order.push(`B:${r}`); } }));
    assert.notEqual(probe.objects.get("A"), probe.objects.get("B"));
    assert.deepEqual(order, ["persist:root", "queue:0/1", "A:queued", "queue:1/1", "B:queued"]);
    hold.release.release();
    await completion;
    const persisted = users(session.sessionManager);
    assert.deepEqual(persisted.map((e) => e.id), [probe.entries.get("root"), probe.entries.get("B"), probe.entries.get("A")]);
    for (const token of ["root", "A", "B"]) {
      const entry = session.sessionManager.getEntry(probe.entries.get(token) ?? "");
      assert.ok(entry && entry.type === "message");
      assert.equal(entry.message, probe.objects.get(token), "canonical append preserves the identical message object");
    }
    assert.equal(session.pendingMessageCount, 0);
    const reopened = SessionManager.open(session.sessionFile ?? "");
    assert.deepEqual(users(reopened).map((e) => e.id), persisted.map((e) => e.id));
  } finally { hold.release.release(); await f.close(); }
});

test("pinned Pi: wrapping public core enqueue is too late to veto the session queue mutation", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const session = f.runtime.session;
    const completion = session.prompt("start");
    await hold.entered.promise;
    const steer = session.agent.steer.bind(session.agent);
    session.agent.steer = () => { throw new Error("synthetic guard rejected"); };
    await assert.rejects(session.steer("denied"), /synthetic guard rejected/);
    assert.deepEqual(session.getSteeringMessages(), ["denied"], "session queue was already mutated");
    assert.equal(session.agent.hasQueuedMessages(), false, "core guard stopped actual core insertion only");
    session.agent.steer = steer;
    session.clearQueue();
    hold.release.release(); await completion;
    assert.equal(users(session.sessionManager).length, 1);
  } finally { hold.release.release(); await f.close(); }
});

test("pinned Pi: abort while asynchronous before_agent_start is blocked does not retract the prepared user", { timeout: 10_000 }, async () => {
  const entered = barrier(); const release = barrier();
  const f = await fixture([(pi) => { pi.on("before_agent_start", async () => { entered.release(); await release.promise; }); }]);
  try {
    const session = f.runtime.session;
    const completion = session.prompt("cancel during preparation");
    await entered.promise;
    assert.equal(users(session.sessionManager).length, 0);
    const aborted = session.abort();
    release.release(); await Promise.all([completion, aborted]);
    assert.equal(users(session.sessionManager).length, 1, "abort is not an admission veto");
    assert.equal(f.faux.state.callCount, 0);
    assert.equal(session.isIdle, true);
  } finally { release.release(); await f.close(); }
});

test("pinned Pi: queued callback rejection cannot undo queue insertion", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const session = f.runtime.session;
    const completion = session.prompt("start");
    await hold.entered.promise;
    await assert.rejects(session.prompt("already inserted", { streamingBehavior: "followUp", preflightResult: () => { throw new Error("too late"); } }), /too late/);
    assert.deepEqual(session.getFollowUpMessages(), ["already inserted"]);
    assert.equal(session.agent.hasQueuedMessages(), true);
    hold.release.release(); await completion;
    assert.equal(users(session.sessionManager).length, 2);
  } finally { hold.release.release(); await f.close(); }
});

test("pinned Pi: clear abandons A's exact object, identical B is a distinct object and entry", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const session = f.runtime.session;
    const probe = identityProbe(session);
    const completion = session.prompt("start");
    await hold.entered.promise;
    await probe.context.run("A", () => session.followUp("same"));
    const abandoned = probe.objects.get("A");
    assert.deepEqual(session.clearQueue(), { steering: [], followUp: ["same"] });
    assert.equal(session.agent.hasQueuedMessages(), false);
    await probe.context.run("B", () => session.steer("same"));
    assert.notEqual(probe.objects.get("B"), abandoned);
    hold.release.release(); await completion;
    assert.equal(probe.entries.has("A"), false);
    assert.ok(probe.entries.has("B"));
    assert.equal(users(session.sessionManager).length, 2);
  } finally { hold.release.release(); await f.close(); }
});

test("pinned Pi: abort retains unconsumed native queues; clear is separately required", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const session = f.runtime.session;
    const probe = identityProbe(session);
    const completion = session.prompt("start");
    await hold.entered.promise;
    await probe.context.run("A", () => session.followUp("same"));
    const aborted = session.abort();
    hold.release.release(); await Promise.all([completion, aborted]);
    assert.equal(session.isIdle, true);
    assert.equal(probe.entries.has("A"), false);
    assert.deepEqual(session.getFollowUpMessages(), ["same"]);
    assert.equal(session.agent.hasQueuedMessages(), true);
    session.clearQueue();
    await probe.context.run("B", () => session.prompt("same"));
    assert.notEqual(probe.objects.get("A"), probe.objects.get("B"));
    assert.equal(probe.entries.has("A"), false);
    assert.ok(probe.entries.has("B"));
    assert.equal(session.pendingMessageCount, 0);
  } finally { hold.release.release(); await f.close(); }
});

for (const mode of ["ordinary", "steer", "followUp"]) {
  test(`pinned Pi: image-only ${mode} object survives into canonical persistence`, { timeout: 10_000 }, async () => {
    const f = await fixture();
    const hold = holdProvider(f);
    try {
      const session = f.runtime.session;
      const probe = identityProbe(session);
      let completion;
      if (mode === "ordinary") {
        hold.release.release();
        completion = probe.context.run("image", () => session.prompt("", { images: [image] }));
      } else {
        completion = session.prompt("start");
        await hold.entered.promise;
        await probe.context.run("image", () => mode === "steer" ? session.steer("", [image]) : session.followUp("", [image]));
        hold.release.release();
      }
      await completion;
      const entry = session.sessionManager.getEntry(probe.entries.get("image") ?? "");
      assert.ok(entry && entry.type === "message" && entry.message.role === "user");
      assert.equal(entry.message, probe.objects.get("image"));
      assert.ok(Array.isArray(entry.message.content));
      assert.equal(entry.message.content.filter((part) => part.type === "image").length, 1);
      // SDK UI queue cleanup matches non-empty text: image-only queues leave ghost labels.
      assert.equal(session.pendingMessageCount, mode === "ordinary" ? 0 : 1);
      assert.equal(session.agent.hasQueuedMessages(), false);
      session.clearQueue();
    } finally { hold.release.release(); await f.close(); }
  });
}

test("pinned Pi: malformed ordinary images become model-visible hints, queued images are not normalized", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const session = f.runtime.session;
    const bad = { ...image, data: Buffer.from("not an image").toString("base64") };
    const completion = session.prompt("", { images: [bad] });
    await hold.entered.promise;
    await session.steer("", [bad]);
    hold.release.release(); await completion;
    const entries = users(session.sessionManager);
    assert.equal(entries.length, 2);
    const first = entries[0]; const second = entries[1];
    assert.ok(first?.type === "message" && first.message.role === "user" && second?.type === "message" && second.message.role === "user");
    assert.ok(Array.isArray(first.message.content) && Array.isArray(second.message.content));
    assert.equal(first.message.content.some((p) => p.type === "image"), false);
    assert.ok(first.message.content.some((p) => p.type === "text" && p.text.length > 0));
    assert.ok(second.message.content.some((p) => p.type === "image" && p.data === bad.data));
    session.clearQueue();
  } finally { hold.release.release(); await f.close(); }
});

test("pinned Pi: append IO failure happens after browser-relevant user events and before provider IO", { timeout: 10_000 }, async () => {
  const f = await fixture();
  try {
    const session = f.runtime.session;
    assert.ok(session.sessionFile);
    // A directory at the reserved file path causes a real first-flush open failure.
    await mkdir(session.sessionFile);
    /** @type {string[]} */
    const events = [];
    session.subscribe((event) => { if (event.type === "message_end") events.push(event.message.role); });
    await assert.rejects(session.prompt("append fault"), /EEXIST/);
    assert.ok(events.includes("user"));
    assert.equal(f.faux.state.callCount, 0);
    assert.equal(users(session.sessionManager).length, 0, "Pi 1.5 rolls back the failed entry instead of retaining an unpersisted user");
    assert.equal(session.isIdle, true);
  } finally { await f.close(); }
});

test("pinned Pi: native metadata append failure is swallowed by core as assistant error; do not treat prompt resolution as success", { timeout: 10_000 }, async () => {
  const f = await fixture();
  try {
    const session = f.runtime.session;
    const manager = session.sessionManager;
    const file = session.sessionFile;
    assert.ok(file);
    const probe = identityProbe(session);
    const append = manager.appendMessage.bind(manager);
    let metadataFailed = false;
    manager.appendMessage = (message) => {
      const id = append(message);
      if (message.role === "user") {
        // User append succeeds; fail only metadata append using real filesystem IO.
        renameSync(file, `${file}.saved`); mkdirSync(file);
        try { manager.appendCustomEntry("test.failed-attribution", { targetEntryId: id }); }
        catch (error) { metadataFailed = true; throw error; }
        finally { rmdirSync(file); renameSync(`${file}.saved`, file); }
      }
      return id;
    };
    await probe.context.run("A", () => session.prompt("same"));
    assert.equal(metadataFailed, true);
    assert.equal(f.faux.state.callCount, 0);
    const native = parseSessionEntries(await readFile(file, "utf8"));
    assert.ok(native.some((e) => e.type === "message" && e.message.role === "user"));
    assert.equal(native.some((e) => e.type === "custom" && e.customType === "test.failed-attribution"), false);
    assert.ok(native.some((e) => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "error"));
    assert.equal(manager.getBranch().some((e) => e.type === "custom" && e.customType === "test.failed-attribution"), false, "Pi 1.5 rolls back failed metadata rather than leaving a phantom parent");
    assert.deepEqual(manager.getBranch().map((e) => e.id), native.filter((e) => e.type !== "session").map((e) => e.id), "the native in-memory branch and durable entry chain remain aligned");
    manager.appendMessage = append;
    f.faux.setResponses([fauxAssistantMessage("ok")]);
    await probe.context.run("B", () => session.prompt("same"));
    assert.notEqual(probe.objects.get("A"), probe.objects.get("B"));
    assert.ok(probe.entries.has("A") && probe.entries.has("B"));
    assert.notEqual(probe.entries.get("A"), probe.entries.get("B"), "even after a fault the exact object identity does not transfer");
  } finally { await f.close(); }
});

test("pinned Pi: custom metadata stays out of actual provider requests; custom messages do not; reload and CLI export parse native rows", { timeout: 10_000 }, async () => {
  const f = await fixture();
  try {
    const session = f.runtime.session;
    const manager = session.sessionManager;
    const id = manager.appendCustomEntry("chatwca.test.attribution.v1", { secretCanary: "metadata-only-canary" });
    await session.sendCustomMessage({ customType: "test.visible", content: "model-visible-custom-canary", display: false }, { triggerTurn: false });
    f.faux.setResponses([(context) => {
      assert.equal(JSON.stringify(context).includes("metadata-only-canary"), false);
      assert.equal(JSON.stringify(context).includes("model-visible-custom-canary"), true);
      return fauxAssistantMessage("ok");
    }]);
    await session.prompt("persist and inspect provider context");
    assert.equal(f.faux.state.callCount, 1);
    const file = session.sessionFile;
    assert.ok(file);
    const reopened = SessionManager.open(file);
    assert.deepEqual(reopened.getEntry(id), manager.getEntry(id));
    assert.ok(parseSessionEntries(await readFile(file, "utf8")).some((e) => e.type === "custom" && e.id === id));
    // Run the actual supported CLI export path, with an empty isolated HOME/config.
    const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle/cli.js");
    const output = join(f.root, "export.html");
    const result = await promisify(execFile)(process.execPath, [cli, "--export", file, output], {
      cwd: f.root, timeout: 10_000,
      env: { HOME: f.root, PI_CODING_AGENT_DIR: join(f.root, "cli-agent"), PI_OFFLINE: "1", PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    assert.match(result.stdout, /Exported to:/);
    const encoded = (await readFile(output, "utf8")).match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/)?.[1];
    assert.ok(encoded);
    const exported = Buffer.from(encoded, "base64").toString("utf8");
    assert.ok(exported.includes("model-visible-custom-canary"));
    assert.ok(exported.includes("metadata-only-canary"), "CLI accepts and retains native custom metadata");
  } finally { await f.close(); }
});

test("pinned Pi: fork at retained user omits later attribution row; re-materialization restores it without changing source", { timeout: 10_000 }, async () => {
  const f = await fixture();
  try {
    const session = f.runtime.session;
    const manager = session.sessionManager;
    f.faux.setResponses([fauxAssistantMessage("ok")]);
    await session.prompt("retained");
    const target = users(manager)[0];
    assert.ok(target);
    const data = { version: 1, submissionId: "synthetic-A", targetEntryId: target.id, author: { kind: "user", userId: "A", username: "alice" } };
    const metadataId = manager.appendCustomEntry("chatwca.test.attribution.v1", data);
    const sourceFile = session.sessionFile;
    assert.ok(sourceFile);
    const original = await readFile(sourceFile, "utf8");
    const result = await f.runtime.fork(target.id, { position: "at" });
    assert.equal(result.cancelled, false);
    const fork = f.runtime.session;
    assert.notEqual(fork, session);
    assert.notEqual(fork.sessionFile, sourceFile);
    const file = fork.sessionFile;
    assert.ok(file);
    const actual = parseSessionEntries(await readFile(file, "utf8"));
    assert.ok(actual.some((e) => e.type === "message" && e.id === target.id));
    assert.equal(actual.some((e) => e.type === "custom" && e.id === metadataId), false);
    const copyId = fork.sessionManager.appendCustomEntry("chatwca.test.attribution.v1", data);
    assert.notEqual(copyId, metadataId);
    assert.deepEqual(SessionManager.open(file).getEntry(copyId), fork.sessionManager.getEntry(copyId));
    assert.equal(await readFile(sourceFile, "utf8"), original);
  } finally { await f.close(); }
});

test("pinned Pi: runtime replacement abandons queues; same-text new input cannot reuse an old exact object", { timeout: 10_000 }, async () => {
  const f = await fixture();
  const hold = holdProvider(f);
  try {
    const old = f.runtime.session;
    const probe = identityProbe(old);
    const completion = old.prompt("start");
    await hold.entered.promise;
    await probe.context.run("A", () => old.followUp("same"));
    const replacement = f.runtime.newSession();
    hold.release.release(); await completion; await replacement;
    const fresh = f.runtime.session;
    assert.notEqual(old, fresh);
    assert.equal(fresh.pendingMessageCount, 0);
    assert.equal(fresh.agent.hasQueuedMessages(), false);
    const freshProbe = identityProbe(fresh);
    await freshProbe.context.run("B", () => fresh.prompt("same"));
    assert.notEqual(probe.objects.get("A"), freshProbe.objects.get("B"));
    assert.equal(probe.entries.has("A"), false);
    assert.ok(freshProbe.entries.has("B"));
    assert.equal(users(fresh.sessionManager).length, 1);
  } finally { hold.release.release(); await f.close(); }
});
