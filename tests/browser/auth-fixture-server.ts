import { existsSync, mkdirSync, mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { loadConfig } from "../../src/server/config.js";
import { startChatWcaServer } from "../../src/server/index.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { validateBwrapAndToolchain } from "../../src/server/sandbox/bwrap.js";
import { loadSandboxWorkerArtifact } from "../../src/server/sandbox/probe.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

// Actual production startup/auth/probe/SQLite/Pi/Bubblewrap. Only paid model IO
// is replaced. No test login route, anonymous principal or fabricated readiness.
// Each test owns fresh production services, including the unmodified real throttler.
export async function startAuthenticatedBrowserFixture(): Promise<{ close(): Promise<void>; readonly workspaceRoot: string }> {
const root = mkdtempSync(path.join(tmpdir(), "chatwca-browser-auth-"));
const work = path.join(root, "work");
const pi = path.join(root, "pi");
const controls = process.env.CHATWCA_AUTH_BROWSER_CONTROL_DIR;
if (!controls) throw new Error("Disposable browser control directory required");
for (const directory of [work, pi, controls, path.join(work, "admin"), path.join(work, "shared"), path.join(work, "bob-private")]) mkdirSync(directory, { recursive: true });
const port = Number(process.env.CHATWCA_AUTH_BROWSER_TEST_PORT ?? 28788);
const origin = `http://127.0.0.1:${String(port)}`;
const usersFile = path.join(root, "synthetic-accounts.json");
const document = { ...accountDocument(), users: [...accountDocument().users,
  { id: "member-bob", username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH },
  { id: "member-empty", username: "empty", role: "user", passwordHash: TEST_PASSWORD_HASH },
] };
writeFileSync(usersFile, JSON.stringify(document));
const accounts = new AccountDirectory(document);
const config = loadConfig({ CHATWCA_HOST: "127.0.0.1", CHATWCA_PORT: String(port), CHATWCA_DATA_DIR: path.join(root, "data"), CHATWCA_SANDBOX_MODE: "optional", CHATWCA_WORKSPACE_ROOTS: JSON.stringify([work]), PI_CODING_AGENT_DIR: pi }, root);
const faux = fauxProvider({ provider: `browser-offline-${randomUUID()}`, tokensPerSecond: 100_000 });
const reply: FauxResponseFactory = async (context) => {
  const latest = context.messages.findLast((message) => message.role === "user");
  if (latest?.role === "user") {
    const text = typeof latest.content === "string" ? latest.content : latest.content.filter((block) => block.type === "text").map((block) => block.text).join("");
    if (text === "Hold provider before revoke") await preparationBarrier();
  }
  return fauxAssistantMessage("Offline shared response.");
};
faux.setResponses(Array.from({ length: 500 }, () => reply));

async function preparationBarrier(): Promise<void> {
  writeFileSync(path.join(controls!, "preparation-entered"), "entered");
  const release = path.join(controls!, "preparation-release");
  if (existsSync(release)) return;
  await new Promise<void>((resolve, reject) => {
    const done = () => { if (existsSync(release)) { watcher.close(); clearTimeout(timer); resolve(); } };
    const watcher = watch(controls!, done);
    const timer = setTimeout(() => { watcher.close(); reject(new Error("Browser preparation barrier not released")); }, 30_000);
    done();
  });
}
const server = await startChatWcaServer({
  loadConfiguration: () => config,
  loadAuthConfiguration: () => ({ usersFile, publicOrigin: origin, cookieSecure: false }),
  serverVersion: "browser-auth-test",
  createWorkspaceRepository: (connection, loaded) => {
    const repository = new WorkspaceRepository(connection, { policy: { mode: loaded.sandbox.mode, workspaceRoots: loaded.sandbox.workspaceRoots, dataDirectory: loaded.dataDir, piAgentDirectory: pi, readOnlyMounts: [], ...(loaded.authFileProtection ? { authFileProtection: loaded.authFileProtection } : {}) } });
    repository.create({ name: "Private administrative workspace", path: path.join(work, "admin"), sessionStorage: "workspace", securityProfile: "unrestricted" });
    const shared = repository.create({ name: "Shared sandbox workspace", path: path.join(work, "shared"), sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
    const privateWorkspace = repository.create({ name: "Bob private workspace", path: path.join(work, "bob-private"), sessionStorage: "workspace", securityProfile: "workspace-sandboxed" });
    const memberships = new MembershipRepository(connection, accounts);
    memberships.replace(shared.id, ["member-alice", "member-bob"]);
    memberships.replace(privateWorkspace.id, ["member-bob"]);
    return repository;
  },
  createRuntimeFactory: async (loaded) => {
    const models = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: path.join(root, "models.json") });
    models.registerNativeProvider(faux.provider);
    return PiRuntimeFactory.create({
      modelRuntime: models, strictModelRuntime: models, agentDir: pi,
      sessionOptions: () => ({ model: faux.getModel() }),
      serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }), resourceLoaderOptions: {
        noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"],
        extensionFactories: [(extension) => { extension.on("input", async (event) => { if (event.text === "Hold preparation before revoke") await preparationBarrier(); return { action: "continue" }; }); }],
      } }),
      sandbox: { config: loaded.sandbox, host: validateBwrapAndToolchain(loaded.sandbox), worker: await loadSandboxWorkerArtifact(), hiddenPaths: [loaded.dataDir, pi, usersFile, controls] },
    });
  },
});
let stopping = false;
async function close(): Promise<void> {
  if (stopping) return; stopping = true;
  writeFileSync(path.join(controls!, "preparation-release"), "release");
  await server.shutdown(); rmSync(root, { recursive: true, force: true }); rmSync(controls!, { recursive: true, force: true });
}
return { close, workspaceRoot: work };
}
