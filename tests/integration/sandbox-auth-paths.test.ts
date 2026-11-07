import { randomUUID } from "node:crypto";
import { symlinkSync, unlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthConfigurationError } from "../../src/server/auth/accounts.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type ChatWcaDatabase } from "../../src/server/database.js";
import { validateNetworkHelper } from "../../src/server/network/helper.js";
import { PiRuntimeFactory, type PiConversationRuntimePort } from "../../src/server/pi-runtime.js";
import { validateBwrapAndToolchain } from "../../src/server/sandbox/bwrap.js";
import { loadSandboxWorkerArtifact } from "../../src/server/sandbox/probe.js";
import { SandboxWorkerClient } from "../../src/server/sandbox/worker-client.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const roots: string[] = [];
const runtimes: PiConversationRuntimePort[] = [];
const databases: ChatWcaDatabase[] = [];
afterEach(async () => {
  try {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  } finally {
    databases.splice(0).forEach((database) => database.close());
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  }
});

// All filesystem policy, Pi sessions, workers, namespaces, and network helpers are
// real. Only the model provider is synthetic. Never use operator credentials.
async function fixture(networkPolicy: "isolated" | "managed-egress") {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-auth-sandbox-"));
  // Global RO mount destinations cannot be under /tmp. Keep this isolated from
  // actual project/home contents and remove it even after a failed test.
  const globalMount = await mkdtemp(path.join(homedir(), ".chatwca-auth-sandbox-"));
  roots.push(root, globalMount);
  const workspace = path.join(root, "workspace");
  const reference = path.join(root, "reference");
  const operator = path.join(root, "operator");
  const aliases = path.join(root, "aliases");
  const dataDir = path.join(root, "data");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  await Promise.all([workspace, reference, operator, aliases, dataDir, agentDir, sessionDir]
    .map((directory) => mkdir(directory)));
  const accountsFile = path.join(operator, "accounts.json");
  const accountText = JSON.stringify(accountDocument());
  await writeFile(accountsFile, accountText);
  const leafAlias = path.join(aliases, "users.json");
  await symlink(accountsFile, leafAlias);
  const directoryAlias = path.join(root, "alias-directory");
  await symlink(aliases, directoryAlias);
  const configuredFile = path.join(directoryAlias, "users.json");
  vi.stubEnv("CHATWCA_USERS_FILE", configuredFile);
  vi.stubEnv("CHATWCA_AUTH_TEST_HASH", TEST_PASSWORD_HASH);
  vi.stubEnv("CHATWCA_AUTH_TEST_COOKIE", "synthetic-cookie-must-stay-in-parent");
  vi.stubEnv("CHATWCA_AUTH_TEST_CSRF", "synthetic-csrf-must-stay-in-parent");
  for (const directory of [workspace, reference, globalMount]) {
    await writeFile(path.join(directory, "safe.txt"), "safe-mounted-content");
    await symlink(accountsFile, path.join(directory, "auth-file"));
    await symlink(operator, path.join(directory, "auth-directory"));
    await symlink(configuredFile, path.join(directory, "auth-alias"));
    await symlink(path.relative(directory, accountsFile), path.join(directory, "auth-relative"));
  }

  const config = loadConfig({
    CHATWCA_USERS_FILE: configuredFile,
    CHATWCA_SANDBOX_MODE: "optional",
    CHATWCA_WORKSPACE_ROOTS: JSON.stringify([root]),
    CHATWCA_SANDBOX_RO_MOUNTS: JSON.stringify([globalMount]),
    CHATWCA_DATA_DIR: dataDir,
    PI_CODING_AGENT_DIR: agentDir,
    CHATWCA_MANAGED_EGRESS_MODE: "optional",
    CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.invalid"]',
  });
  const protection = config.authFileProtection!;
  const database = openDatabase(root, ":memory:"); databases.push(database);
  const repository = new WorkspaceRepository(database.connection, {
    policy: {
      mode: config.sandbox.mode, workspaceRoots: config.sandbox.workspaceRoots,
      dataDirectory: dataDir, piAgentDirectory: agentDir,
      readOnlyMounts: config.sandbox.readOnlyMounts.map((mount) => mount.source),
      authFileProtection: protection,
      managedEgressMode: config.managedNetwork.mode,
      networkHelperPath: config.managedNetwork.helperPath,
      networkHelperDirectory: config.managedNetwork.helperDirectory,
      networkPolicySets: config.managedNetwork.policySets,
    },
  });
  const summary = repository.create({ name: "Auth boundary", path: workspace,
    securityProfile: "workspace-sandboxed", networkPolicy,
    mounts: [{ name: "reference", source: reference, access: "read-only" }],
  });
  const policy = { ...await repository.requireUsable(summary.id), sessionDirectory: sessionDir };
  const faux = fauxProvider({ provider: `auth-sandbox-${randomUUID()}`, tokensPerSecond: 100_000 });
  const models = async (filename: string) => {
    const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(),
      modelsPath: null, modelsStorePath: path.join(root, filename) });
    modelRuntime.registerNativeProvider(faux.provider);
    return modelRuntime;
  };
  // Same parent-only pre/post-worker admission as production index.ts. Spying on
  // this hook allows a deterministic path change at the post-handshake boundary.
  const validatePaths = vi.fn((exposedPaths: readonly string[]) => {
    protection.assertSandboxSafe(config.sandbox, config.managedNetwork.mode === "optional");
    protection.assertNoExposure(exposedPaths);
  });
  const factory = await PiRuntimeFactory.create({
    agentDir, modelRuntime: await models("models.json"), strictModelRuntime: await models("strict-models.json"),
    serviceOptions: () => ({ settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }) }),
    sessionOptions: () => ({ model: faux.getModel() }),
    sandbox: {
      config: config.sandbox, host: validateBwrapAndToolchain(config.sandbox), worker: await loadSandboxWorkerArtifact(),
      hiddenPaths: [dataDir, agentDir, sessionDir, ...protection.paths()], validatePaths,
      ...(networkPolicy !== "managed-egress" ? {} : { managedNetwork: {
        config: config.managedNetwork,
        helper: validateNetworkHelper({ helperPath: config.managedNetwork.helperPath,
          manifestPath: config.managedNetwork.helperManifestPath,
          protectedPaths: [workspace, dataDir, agentDir, ...protection.paths()] }),
        dataDir: path.join(dataDir, "network"), diagnosticSink: () => undefined,
      } }),
    },
  });
  const create = async () => {
    const runtime = await factory.createPersistent(policy); runtimes.push(runtime); return runtime;
  };
  return { root, workspace, reference, globalMount, operator, accountsFile, accountText,
    configuredFile, leafAlias, protection, repository, policy, factory, faux, validatePaths, create };
}

async function probe(f: Awaited<ReturnType<typeof fixture>>, runtime: PiConversationRuntimePort) {
  const forbidden = [...f.protection.paths(),
    ...["/workspace", "/mounts/reference", f.globalMount].flatMap((directory) =>
      ["auth-file", "auth-directory/accounts.json", "auth-alias", "auth-relative"].map((name) => `${directory}/${name}`)),
  ];
  // Exercise the same worker-backed file reader used by sandbox image delivery.
  expect(runtime.sandboxFileReader).toBeDefined();
  for (const target of forbidden) {
    await expect(runtime.sandboxFileReader!.readFile({ path: target, maxBytes: 4096, detectMime: false }))
      .rejects.toBeInstanceOf(Error);
  }
  // Test native Bash reads separately from the worker file-operation boundary.
  const script = `const fs = require('node:fs'); console.log(JSON.stringify({
    blocked: ${JSON.stringify(forbidden)}.every(p => { try { fs.readFileSync(p); return false; } catch { return true; } }),
    safe: ['/workspace/safe.txt', '/mounts/reference/safe.txt', ${JSON.stringify(`${f.globalMount}/safe.txt`)}]
      .every(p => fs.readFileSync(p, 'utf8') === 'safe-mounted-content'),
    noAuthEnvironment: !Object.keys(process.env).some(k => /USERS_FILE|PUBLIC_ORIGIN|COOKIE|CSRF|SESSION_TOKEN|CHATWCA_AUTH_TEST_/.test(k)),
    namespace: fs.readlinkSync('/proc/self/ns/net')
  }));`;
  const command = `node -e '${script.replaceAll("'", "'\\''")}'`;
  f.faux.setResponses([
    ...["/workspace/auth-file", "/mounts/reference/auth-alias", `${f.globalMount}/auth-relative`].map((target) =>
      fauxAssistantMessage(fauxToolCall("read", { path: target }), { stopReason: "toolUse" })),
    fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Boundary checked"),
  ]);
  await runtime.prompt("Check the synthetic credential boundary.");
  const readResults = runtime.session.messages.filter((message) => message.role === "toolResult" && message.toolName === "read").slice(-3);
  expect(readResults).toHaveLength(3);
  readResults.forEach((message) => expect(message).toMatchObject({ isError: true }));
  const result = runtime.session.messages.findLast((message) => message.role === "toolResult" && message.toolName === "bash");
  if (result?.role !== "toolResult" || result.content[0]?.type !== "text") throw new Error("Missing sandbox probe result");
  expect(result.isError).toBe(false);
  const output = JSON.parse(result.content[0].text) as { blocked: boolean; safe: boolean; noAuthEnvironment: boolean; namespace: string };
  expect(output).toMatchObject({ blocked: true, safe: true, noAuthEnvironment: true });
  expect(JSON.stringify(runtime.session.messages)).not.toContain(TEST_PASSWORD_HASH);
  expect(runtime.session.systemPrompt).not.toContain(TEST_PASSWORD_HASH);
  expect(JSON.stringify(runtime.session.messages)).not.toContain("synthetic-cookie-must-stay-in-parent");
  expect(JSON.stringify(runtime.session.messages)).not.toContain("synthetic-csrf-must-stay-in-parent");
  expect(await readFile(f.accountsFile, "utf8")).toBe(f.accountText);
  return output.namespace;
}

async function expectTerminalWithoutNewIO(f: Awaited<ReturnType<typeof fixture>>, runtime: PiConversationRuntimePort, text: string) {
  const start = vi.spyOn(SandboxWorkerClient, "start");
  const read = vi.spyOn(SandboxWorkerClient.prototype, "readFile");
  const started = start.mock.calls.length; const reads = read.mock.calls.length;
  const calls = f.faux.state.callCount;
  const entries = runtime.session.sessionManager.getEntries().length;
  for (const prompt of [text, "Retry must not revive a terminal worker"]) {
    await expect(runtime.prompt(prompt)).rejects.toMatchObject({ code: "sandbox_worker_failed" });
  }
  expect(start.mock.calls).toHaveLength(started);
  expect(read.mock.calls).toHaveLength(reads);
  expect(f.faux.state.callCount).toBe(calls);
  expect(runtime.session.sessionManager.getEntries()).toHaveLength(entries);
}

const realSandbox = describe.skipIf(process.env.CHATWCA_SANDBOX_CAPABLE !== "1");
realSandbox.each(["isolated", "managed-egress"] as const)("real %s authentication paths", (networkPolicy) => {
  it("denies direct and symlink credential reads through workspace, relocated and global mounts, including after replacement", async () => {
    const f = await fixture(networkPolicy);
    const runtime = await f.create();
    const before = await probe(f, runtime);
    expect(f.validatePaths).toHaveBeenCalledTimes(2);
    // An operator's atomic same-filename replacement must not remove masking.
    const replacement = path.join(f.operator, "replacement.json");
    await writeFile(replacement, f.accountText);
    await rename(replacement, f.accountsFile);
    await runtime.abort();
    expect(f.validatePaths).toHaveBeenCalledTimes(4);
    expect(await probe(f, runtime)).not.toBe(before);
  }, 30_000);

  it("rejects credential-containing workspace roots and relocated RO/RW grants, including forged runtime policies", async () => {
    const f = await fixture(networkPolicy);
    // First demonstrate the fixture's normal policy really starts a worker.
    await f.create();
    for (const source of [f.root, f.operator, path.dirname(f.configuredFile)]) {
      expect(() => f.repository.create({ name: "Unsafe root", path: source, securityProfile: "workspace-sandboxed" }))
        .toThrow(expect.objectContaining({ code: "sandbox_workspace_rejected" }));
      await expect(f.factory.createPersistent({ ...f.policy, cwd: source })).rejects.toThrow();
      for (const access of ["read-only", "read-write"] as const) {
        expect(() => f.repository.update(f.policy.workspaceId, { mounts: [{ name: "stolen", source, access }] }))
          .toThrow(expect.objectContaining({ code: "invalid_workspace_mount" }));
        await expect(f.factory.createPersistent({ ...f.policy, mounts: [{ name: "stolen", source, access }] }))
          .rejects.toThrow();
      }
    }
    expect(await readFile(f.accountsFile, "utf8")).toBe(f.accountText);
  }, 30_000);

  it("rejects credential-containing global mounts and their aliases during configuration", async () => {
    const f = await fixture(networkPolicy);
    const credentials = path.join(f.globalMount, "operator");
    await mkdir(credentials);
    const filename = path.join(credentials, "accounts.json");
    await writeFile(filename, f.accountText);
    const alias = path.join(f.globalMount, "operator-alias");
    await symlink(credentials, alias);
    for (const mount of [credentials, f.globalMount, alias]) {
      expect(() => loadConfig({
        CHATWCA_USERS_FILE: filename, CHATWCA_SANDBOX_MODE: "optional",
        CHATWCA_SANDBOX_RO_MOUNTS: JSON.stringify([mount]),
        CHATWCA_MANAGED_EGRESS_MODE: networkPolicy === "managed-egress" ? "optional" : "disabled",
        CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.invalid"]',
      })).toThrow(AuthConfigurationError);
    }
  }, 30_000);

  it.each(["reference", "globalMount"] as const)("rejects a %s source retargeted to credentials before replacement", async (mount) => {
    const f = await fixture(networkPolicy);
    const runtime = await f.create();
    const source = f[mount];
    await rename(source, `${source}-saved`);
    // The global mount's saved directory is outside root; clean it separately.
    if (mount === "globalMount") roots.push(`${source}-saved`);
    await symlink(f.operator, source);
    // An existing bind retains its original safe directory; new admissions must
    // reject the changed host source rather than binding the credential directory.
    await probe(f, runtime);
    await expect(runtime.abort()).rejects.toMatchObject({ code: "sandbox_worker_start_failed" });
    await expectTerminalWithoutNewIO(f, runtime, "Do not fall back to host tools");
    expect(await readFile(f.accountsFile, "utf8")).toBe(f.accountText);
  }, 30_000);

  it("rejects configured credential alias changes before replacement and never revives the failed runtime", async () => {
    const f = await fixture(networkPolicy);
    const runtime = await f.create();
    const replacement = path.join(f.operator, "other.json");
    await writeFile(replacement, f.accountText);
    await unlink(f.leafAlias); await symlink(replacement, f.leafAlias);
    await expect(runtime.abort()).rejects.toMatchObject({ code: "sandbox_worker_start_failed" });
    await unlink(f.leafAlias); await symlink(f.accountsFile, f.leafAlias);
    await expectTerminalWithoutNewIO(f, runtime, "Restoring a path cannot revive a terminal worker");
    // A fresh admitted runtime can use the restored identity, still sandboxed.
    expect((await f.create()).securityProfile).toBe("workspace-sandboxed");
  }, 30_000);

  it.each(["initial", "replacement"] as const)("closes a real %s worker when credential identity changes after its handshake", async (stage) => {
    const f = await fixture(networkPolicy);
    const runtime = stage === "replacement" ? await f.create() : undefined;
    const close = vi.spyOn(SandboxWorkerClient.prototype, "close");
    // Pre-start admission succeeds; mutate only at the post-start recheck. The
    // asynchronous worker launch and handshake between these calls are real.
    f.validatePaths.mockImplementationOnce((paths) => f.protection.assertNoExposure(paths));
    f.validatePaths.mockImplementationOnce((paths) => {
      // Synchronous filesystem mutation reproduces the race exactly at final admission.
      unlinkSync(f.leafAlias);
      symlinkSync(path.join(f.operator, "missing.json"), f.leafAlias);
      f.protection.assertNoExposure(paths);
    });
    if (runtime) {
      await expect(runtime.abort()).rejects.toMatchObject({ code: "sandbox_worker_start_failed" });
      await expectTerminalWithoutNewIO(f, runtime, "No tool execution after failed final admission");
    } else {
      await expect(f.create()).rejects.toThrow();
    }
    expect(close).toHaveBeenCalledOnce();
  }, 30_000);
});
