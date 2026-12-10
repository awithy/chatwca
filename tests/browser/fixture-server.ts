import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream, InMemoryCredentialStore, type AssistantMessageEventStream, type TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { loadConfig } from "../../src/server/config.js";
import { startChatWcaServer, type ChatWcaServer } from "../../src/server/index.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { validateBwrapAndToolchain } from "../../src/server/sandbox/bwrap.js";
import { loadSandboxWorkerArtifact } from "../../src/server/sandbox/probe.js";
import { validateNetworkHelper } from "../../src/server/network/helper.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { accountDocument } from "../fixtures/auth.js";

/** Real mandatory startup, SQLite, registry/history/jobs, Pi JSONL and sandbox.
 * Only provider IO is faux. All accounts/files are disposable synthetic data;
 * no test-login route, anonymous principal, probe override or security bypass. */
const root = mkdtempSync(path.join(tmpdir(), "chatwca-browser-legacy-"));
const controls = process.env.CHATWCA_BROWSER_CONTROL_DIR;
if (!controls) throw new Error("Disposable browser control directory required");
mkdirSync(controls, { recursive: true });
const pi = path.join(root, "pi");
process.env.PI_CODING_AGENT_DIR = pi;
const cwd = "/tmp/chatwca-browser-workspace";
const hookRoot = "/tmp/chatwca-browser-hooks";
const usersFile = path.join(root, "synthetic-accounts.json");
const catalog = path.join(root, "http-tools.json");
writeFileSync(usersFile, JSON.stringify(accountDocument()), { mode: 0o600 });
writeFileSync(catalog, JSON.stringify({ version: 1, tools: [{ name: "network_brain_search", label: "Network Brain Search", description: "Search indexed infrastructure documentation.", method: "POST", url: "http://127.0.0.1:53147/v1/search", parameters: Type.Object({ query: Type.String() }, { additionalProperties: false }), timeoutMs: 30_000, maxResponseBytes: 1024 * 1024 }] }));
// Legacy layout scenarios use stable synthetic paths. Materialize their actual
// directories rather than claiming missing paths are available in a fake port.
const directories = new Set<string>([cwd, pi, hookRoot, "/tmp/chatwca-browser-mount-source", "/tmp/chatwca-browser-sidebar/" + "long-directory-name/".repeat(8) + "project", "/tmp/chatwca-browser-History-unrestricted", "/tmp/chatwca-browser-History-workspace-sandboxed", "/tmp/chatwca-browser-History-disabled-default", "/tmp/chatwca-browser-history-retained"]);
for (const file of readdirSync(path.join(process.cwd(), "tests/browser"))) {
  if (!file.endsWith(".spec.ts") || file === "auth-lifecycle.spec.ts") continue;
  const source = readFileSync(path.join(process.cwd(), "tests/browser", file), "utf8");
  for (const match of source.matchAll(/["'`](\/tmp\/chatwca-[a-zA-Z0-9_./-]+)["'`]/g)) {
    if (!match[1] || match[1].endsWith(".sh") || match[1].includes("fixture-unavailable")) continue;
    directories.add(match[1]);
  }
}
for (const directory of directories) mkdirSync(directory, { recursive: true });
writeFileSync(path.join(hookRoot, "pre.sh"), "#!/bin/sh\nprintf '%s\\n' \"<script>alert('not html')</script>\" 'fixture pre output'\n", { mode: 0o700 });
writeFileSync(path.join(cwd, "generated.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
const faux = fauxProvider({ provider: "browser-fixture", models: [{ id: "deterministic-vision", name: "Deterministic vision model", input: ["text", "image"], contextWindow: 272_000 }], tokensPerSecond: 20, tokenSize: { min: 2, max: 3 } });
const reply: FauxResponseFactory = async (context, options) => {
  const latest = context.messages.findLast((message) => message.role === "user");
  const text = latest?.role === "user" ? typeof latest.content === "string" ? latest.content : latest.content.filter((block) => block.type === "text").map((block) => block.text).join("") : "";
  const job = text.startsWith("Prompt for ");
  if (/reconnect/i.test(text)) setTimeout(() => { for (const client of server.webSocketServer.clients) client.terminate(); }, 150);
  // Blocked notices come from the actual managed-egress helper and bash tool,
  // never from injected conversation events.
  if (/blocked network/i.test(text) && context.messages.at(-1)?.role !== "toolResult") {
    return fauxAssistantMessage({ type: "toolCall", id: `network-${String(faux.state.callCount)}`, name: "bash", arguments: { command: "for i in 1 2 3; do curl --max-time 2 https://blocked.example.com/ >/dev/null 2>&1; done; true" } }, { stopReason: "toolUse" });
  }
  await delay(job ? 15_000 : /background|reconnect|stream slowly/i.test(text) ? 650 : 120, undefined, options?.signal ? { signal: options.signal } : {});
  return fauxAssistantMessage(`Deterministic response to: ${text || "the attached image"}`);
};
faux.setResponses(Array.from({ length: 2_000 }, () => reply));

// A provider-output barrier proves background status without timing the real
// history/runtime open. It pauses actual faux-model deltas, not app events.
function relay(input: AssistantMessageEventStream, context: TranscriptContext, signal?: AbortSignal): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  const held = context.messages.some((message) => message.role === "user" && (typeof message.content === "string" ? message.content : message.content.filter((block) => block.type === "text").map((block) => block.text).join("")) === "Keep streaming in background");
  void (async () => {
    let paused = false;
    for await (const event of input) {
      output.push(event);
      if (held && !paused && event.type === "text_delta" && event.partial.content.some((block) => block.type === "text" && block.text.includes("Deterministic response"))) {
        paused = true;
        await new Promise<void>((resolve) => {
          const release = path.join(controls!, "background-release");
          const finish = () => { watcher.close(); clearTimeout(timer); signal?.removeEventListener("abort", finish); resolve(); };
          const watcher = watch(controls!, () => { if (existsSync(release)) finish(); });
          const timer = setTimeout(finish, 15_000);
          signal?.addEventListener("abort", finish, { once: true });
          if (existsSync(release) || signal?.aborted) finish();
        });
      }
    }
    output.end(await input.result());
  })();
  return output;
}
const provider: typeof faux.provider = { ...faux.provider, stream: (model, context, options) => relay(faux.provider.stream(model, context, options), context, options?.signal), streamSimple: (model, context, options) => relay(faux.provider.streamSimple(model, context, options), context, options?.signal) };

// Seed valid native JSONL, not protocol-shaped snapshots. Real history discovery,
// runtime reopen, normalization, image admission and forks consume these files.
function seed(id: string, title: string, rich = false): void {
  const manager = SessionManager.create(cwd, undefined, { id });
  const file = manager.getSessionFile();
  if (!file) throw new Error("Native seed path missing");
  const timestamp = new Date().toISOString();
  const rows: unknown[] = [{ type: "session", version: 3, id, timestamp, cwd }, { type: "session_info", id: `${id}-name`, parentId: null, timestamp, name: title }];
  // Seed a durable user turn in both fixtures; a title-only draft is not Recent.
  rows.push({ type: "message", id: `${id}-user`, parentId: `${id}-name`, timestamp,
    message: { role: "user", content: rich ? "Inspect the fixture workspace" : "Image fixture", timestamp: Date.now() } });
  if (rich) rows.push(
    { type: "message", id: "rich-assistant-1", parentId: `${id}-user`, timestamp, message: fauxAssistantMessage([{ type: "thinking", thinking: "Private deterministic reasoning for the browser fixture." }, { type: "toolCall", id: "rich-tool-1", name: "read", arguments: { path: "fixture.txt" } }], { stopReason: "toolUse" }) },
    { type: "message", id: "rich-tool-result", parentId: "rich-assistant-1", timestamp, message: { role: "toolResult", toolCallId: "rich-tool-1", toolName: "read", content: [{ type: "text", text: "deterministic tool output" }], isError: false, timestamp: Date.now() } },
    { type: "message", id: "rich-final", parentId: "rich-tool-result", timestamp, message: fauxAssistantMessage('The fixture inspection is complete. Inline `code` stays inline.\n\n```typescript\nconst message = "<hello> & goodbye";\n  console.log(message);\n```\n\n```\nsecond block\n```\n\n![Generated fixture](generated.png)') },
  );
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}
seed("browser-image-conversation", "Image behavior");
seed("browser-rich-conversation", "Thinking and tools", true);
const port = Number(process.env.CHATWCA_BROWSER_TEST_PORT ?? 28787);
const config = loadConfig({ CHATWCA_HOST: "127.0.0.1", CHATWCA_PORT: String(port), CHATWCA_DATA_DIR: path.join(root, "data"), PI_CODING_AGENT_DIR: pi, CHATWCA_MAX_LIVE_CONVERSATIONS: "128", CHATWCA_MAX_IMAGES: "4", CHATWCA_MAX_IMAGE_BYTES: String(2 * 1024 * 1024), CHATWCA_MAX_TOTAL_IMAGE_BYTES: String(4 * 1024 * 1024), CHATWCA_SANDBOX_MODE: "optional", CHATWCA_WORKSPACE_ROOTS: JSON.stringify([...directories].filter((directory) => directory !== pi && directory !== hookRoot && !directory.includes("fixture-policy-blocked"))), CHATWCA_TOOL_CATALOG: catalog, CHATWCA_MANAGED_EGRESS_MODE: "optional", CHATWCA_NETWORK_ALLOWED_DOMAINS: '["**.example.com","registry.npmjs.org"]', CHATWCA_NETWORK_DENIED_DOMAINS: '["blocked.example.com"]', CHATWCA_NETWORK_ALLOWED_PORTS: "[80,443]", CHATWCA_NETWORK_POLICY_SETS: '[{"id":"default","label":"Package registries","allowedDomains":["registry.npmjs.org"],"allowedPorts":[443]},{"id":"web","label":"Example web","allowedDomains":["**.example.com"],"allowedPorts":[80,443]}]', CHATWCA_JOB_SCRIPT_ROOTS: JSON.stringify([hookRoot]), ...(process.env.CHATWCA_BROWSER_HISTORY_MODE === "optional" ? { CHATWCA_SEARCH_MODE: "optional", CHATWCA_SEARCH_DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/cache" } : {}) });
let server: ChatWcaServer;
server = await startChatWcaServer({
  loadConfiguration: () => config,
  loadAuthConfiguration: () => ({ usersFile, publicOrigin: `http://127.0.0.1:${String(port)}`, cookieSecure: false }),
  serverVersion: "browser-fixture",
  createWorkspaceRepository: (connection, loaded) => {
    const repository = new WorkspaceRepository(connection, { policy: { mode: loaded.sandbox.mode, workspaceRoots: loaded.sandbox.workspaceRoots, dataDirectory: loaded.dataDir, piAgentDirectory: pi, readOnlyMounts: [], jobScriptRoots: loaded.jobs.scriptRoots, ...(loaded.authFileProtection ? { authFileProtection: loaded.authFileProtection } : {}), managedEgressMode: loaded.managedNetwork.mode, networkHelperPath: loaded.managedNetwork.helperPath, networkHelperDirectory: loaded.managedNetwork.helperDirectory, networkPolicySets: loaded.managedNetwork.policySets }, httpTools: loaded.httpTools, searchMode: loaded.search.mode });
    const workspace = repository.create({ name: "Browser workspace", path: cwd, sessionStorage: "pi-default", securityProfile: "unrestricted" });
    connection.prepare("UPDATE workspaces SET id = ? WHERE id = ?").run("browser-workspace", workspace.id);
    writeFileSync(path.join(controls, "fixture.json"), JSON.stringify({ root, dataDir: loaded.dataDir, pi, cwd }));
    return repository;
  },
  createRuntimeFactory: async (loaded, search) => {
    const models = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
    models.registerNativeProvider(provider);
    return PiRuntimeFactory.create({ modelRuntime: models, strictModelRuntime: models, agentDir: pi, ...(search ? { search } : {}), sessionOptions: () => ({ model: faux.getModel() }), serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }), resourceLoaderOptions: { noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } }), sandbox: { config: loaded.sandbox, host: validateBwrapAndToolchain(loaded.sandbox), worker: await loadSandboxWorkerArtifact(), hiddenPaths: [loaded.dataDir, pi, usersFile, hookRoot], managedNetwork: { config: loaded.managedNetwork, helper: validateNetworkHelper({ helperPath: loaded.managedNetwork.helperPath, manifestPath: loaded.managedNetwork.helperManifestPath, protectedPaths: [loaded.dataDir, pi, usersFile] }), dataDir: path.join(loaded.dataDir, "network") } } });
  },
  onInternalError: (error) => console.error("Legacy browser fixture", error),
});
// A second real startup has its own exact configured LAN origin, database and
// login sessions. Do not relax the primary origin check to test LAN transport.
const lanHost = Object.values(networkInterfaces()).flat().find((address) => address?.family === "IPv4" && !address.internal)?.address;
let lanServer: ChatWcaServer | undefined;
if (lanHost) {
  const lanConfig = loadConfig({ CHATWCA_HOST: lanHost, CHATWCA_PORT: String(port), CHATWCA_DATA_DIR: path.join(root, "lan-data"), PI_CODING_AGENT_DIR: pi, CHATWCA_SANDBOX_MODE: "disabled" });
  lanServer = await startChatWcaServer({ loadConfiguration: () => lanConfig, loadAuthConfiguration: () => ({ usersFile, publicOrigin: `http://${lanHost}:${String(port)}`, cookieSecure: false }), serverVersion: "browser-fixture", createRuntimeFactory: async () => PiRuntimeFactory.create({ modelRuntime: await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "lan-models.json") }), agentDir: pi }), createWorkspaceRepository: (connection, loaded) => { const repository = new WorkspaceRepository(connection, { policy: { mode: loaded.sandbox.mode, workspaceRoots: [], dataDirectory: loaded.dataDir, piAgentDirectory: pi, readOnlyMounts: [], ...(loaded.authFileProtection ? { authFileProtection: loaded.authFileProtection } : {}) } }); repository.create({ name: "Browser workspace", path: cwd, securityProfile: "unrestricted" }); return repository; } });
}
console.log(`Real authenticated legacy browser fixture listening on http://127.0.0.1:${String(port)}`);
let stopping = false;
async function stop(): Promise<void> { if (stopping) return; stopping = true; await Promise.all([server.shutdown(), lanServer?.shutdown()]); rmSync(root, { recursive: true, force: true }); }
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void stop().then(() => process.exit(0)); });
