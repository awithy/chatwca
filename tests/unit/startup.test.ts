import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ERROR_CODES } from "../../src/shared/errors.js";
import { loadConfig, type ServerConfig } from "../../src/server/config.js";
import {
  openDatabase,
  type ChatWcaDatabase,
} from "../../src/server/database.js";
import {
  startChatWcaServer as startProductionServer,
  type ChatWcaServer,
  type ChatWcaStartupOptions,
} from "../../src/server/index.js";
import { PiRuntimeFactory, type PiRuntimeFactoryPort } from "../../src/server/pi-runtime.js";
import { AuthFileProtection } from "../../src/server/auth/protected-paths.js";
import { loadAuthConfig } from "../../src/server/auth/config.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";
import { AUTH_STARTUP_ORIGIN, createStartupAuth, loginStartupAdmin, startupHttpResponse } from "../fixtures/auth-startup.js";
import { JobRepository } from "../../src/server/job-repository.js";
import { JobRunner } from "../../src/server/job-runner.js";
import { JobScheduler } from "../../src/server/job-scheduler.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { SearchService, type SearchServicePort } from "../../src/server/search/service.js";
import { createConversationSearchTool } from "../../src/server/search/tools.js";
import { WorkspaceConversationHistory } from "../../src/server/search/workspace-service.js";
import type {
  SandboxWorkerArtifact,
  ValidatedSandboxHost,
} from "../../src/server/sandbox/bwrap.js";

const temporaryDirectories: string[] = [];
const runningServers: ChatWcaServer[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "chatwca-startup-"));
  temporaryDirectories.push(directory);
  return directory;
}

/** Test-only composition uses the real required account loader and login transport. */
function startChatWcaServer(options: ChatWcaStartupOptions): Promise<ChatWcaServer> {
  const authentication = createStartupAuth(temporaryDirectory());
  return startProductionServer({ loadAuthConfiguration: () => authentication, ...options });
}

async function authenticatedConfig(server: ChatWcaServer): Promise<Response> {
  return startupHttpResponse(server.httpServer, "/api/config", await loginStartupAdmin(server.httpServer));
}

function config(root: string): Readonly<ServerConfig> {
  return loadConfig(
    {
      CHATWCA_HOST: "127.0.0.1",
      CHATWCA_PORT: "8787",
      CHATWCA_DATA_DIR: path.join(root, "data"),
      CHATWCA_SHUTDOWN_GRACE_MS: "25",
    },
    root,
  );
}

const workerArtifact: SandboxWorkerArtifact = {
  source: Buffer.from("worker"), sha256: "a".repeat(64), version: "1",
};
const validatedHost: ValidatedSandboxHost = {
  bwrapPath: "/usr/bin/bwrap",
  bwrapVersion: "bubblewrap 0.6.1",
  nodeVersion: "v22.19.0",
  rgPath: "/usr/bin/rg",
  rgVersion: "ripgrep 14.0.0",
  compatibilityLinks: { bin: true, sbin: true, lib: true, lib64: true },
};

function fakeRuntimeFactory(): PiRuntimeFactoryPort {
  return {
    modelRuntime: {} as PiRuntimeFactoryPort["modelRuntime"],
    strictModelRuntime: {} as PiRuntimeFactoryPort["strictModelRuntime"],
    listAvailableModels: vi.fn(async () => []),
    createPersistent: vi.fn(async () => {
      throw new Error("Unexpected runtime creation during startup");
    }),
    openPersistent: vi.fn(async () => {
      throw new Error("Unexpected runtime open during startup");
    }),
  };
}

async function bindEphemeral(server: ChatWcaServer): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.httpServer.once("error", reject);
    server.httpServer.listen(0, "127.0.0.1", () => {
      server.httpServer.off("error", reject);
      resolve();
    });
  });
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.shutdown()));
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("production startup wiring", () => {
  it("propagates configured/canonical credential paths to probes and every worker admission without public projection", async () => {
    const root = realpathSync(temporaryDirectory());
    const credential = path.join(root, "users.json");
    const alias = path.join(root, "users-alias.json");
    writeFileSync(credential, JSON.stringify(accountDocument()), { mode: 0o600 });
    symlinkSync(credential, alias);
    const loaded = loadConfig({
      CHATWCA_DATA_DIR: path.join(root, "data"),
      CHATWCA_USERS_FILE: alias,
      CHATWCA_SANDBOX_MODE: "optional",
      CHATWCA_SHUTDOWN_GRACE_MS: "25",
    }, root);
    const createFactory = vi.spyOn(PiRuntimeFactory, "create").mockResolvedValue(fakeRuntimeFactory() as PiRuntimeFactory);
    try {
      const probe = vi.fn(async (_input: unknown) => ({ succeeded: true as const, managedEgressSucceeded: false, bwrapVersion: "test", nodeVersion: "test", rgVersion: "test", workerSha256: workerArtifact.sha256 }));
      const server = await startChatWcaServer({
        loadAuthConfiguration: () => loadAuthConfig({ CHATWCA_USERS_FILE: alias, CHATWCA_PUBLIC_ORIGIN: AUTH_STARTUP_ORIGIN }),
        loadConfiguration: () => loaded,
        loadSandboxWorkerArtifact: async () => workerArtifact,
        validateSandboxHost: () => validatedHost,
        runSandboxStartupProbe: probe,
        listen: bindEphemeral,
      });
      runningServers.push(server);
      expect(probe).toHaveBeenCalledWith(expect.objectContaining({ protectedPaths: expect.arrayContaining([alias, credential]) }));
      const sandbox = createFactory.mock.calls[0]?.[0]?.sandbox;
      expect(sandbox?.hiddenPaths).toEqual(expect.arrayContaining([alias, credential]));
      expect(sandbox?.validatePaths).toBeTypeOf("function");
      expect(() => sandbox?.validatePaths?.([root])).toThrow();
      expect(() => sandbox?.validatePaths?.([path.join(root, "safe-missing-project")])).not.toThrow();
      const response = await authenticatedConfig(server);
      const body = await response.text();
      expect(body).not.toContain(credential);
      expect(response.status).toBe(200);
      expect(body).not.toContain(TEST_PASSWORD_HASH);
      unlinkSync(alias);
      symlinkSync(path.join(root, "missing"), alias);
      expect(() => sandbox?.validatePaths?.(["/unrelated"])).toThrow();
    } finally {
      createFactory.mockRestore();
    }
  });

  it("rejects unsafe authentication exposure before opening SQLite even with injected configuration", async () => {
    const root = temporaryDirectory();
    const credential = path.join(root, "users.json");
    writeFileSync(credential, JSON.stringify(accountDocument()), { mode: 0o600 });
    const base = config(root);
    const loaded = { ...base, authFileProtection: new AuthFileProtection(credential), sandbox: {
      ...base.sandbox, mode: "optional" as const,
      readOnlyMounts: [{ source: root, destination: root, kind: "directory" as const }],
    } };
    const open = vi.fn(() => { throw new Error("must not open storage"); });
    await expect(startChatWcaServer({
      loadAuthConfiguration: () => loadAuthConfig({ CHATWCA_USERS_FILE: credential, CHATWCA_PUBLIC_ORIGIN: AUTH_STARTUP_ORIGIN }),
      loadConfiguration: () => loaded, openDatabase: open,
    })).rejects.toThrow("Authentication file path protection failed");
    expect(open).not.toHaveBeenCalled();
  });

  it("disabled startup never invokes the optional search factory", async () => {
    const root = temporaryDirectory(); const createSearchService = vi.fn(() => { throw new Error("Unexpected search construction"); });
    const runtimeFactory = fakeRuntimeFactory(); const readDefaults = vi.fn(() => { throw new Error("Unexpected search defaults read"); });
    Object.defineProperty(runtimeFactory, "globalModelDefaults", { get: readDefaults });
    const server = await startChatWcaServer({ loadConfiguration: () => config(root), createRuntimeFactory: async () => runtimeFactory, createSearchService, listen: bindEphemeral });
    runningServers.push(server); expect(createSearchService).not.toHaveBeenCalled(); expect(readDefaults).not.toHaveBeenCalled();
    const response = await authenticatedConfig(server);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ role: "admin", config: { search: { mode: "disabled", available: false } } });
  });

  it("optional search checks dependencies only after listener readiness and cannot delay startup on schema/database failure", async () => {
    const root = temporaryDirectory(); const base = config(root); const loaded = { ...base, search: { ...base.search, mode: "optional" as const, databaseUrl: "postgresql://synthetic:private@127.0.0.1:1/cache" } };
    const checkSchema = vi.fn(() => new Promise<void>(() => {})); let service: SearchService | undefined;
    const runtimeFactory = fakeRuntimeFactory(); const defaults = { defaultProvider: "openai", defaultModel: "configured" };
    const readDefaults = vi.fn(() => defaults); Object.defineProperty(runtimeFactory, "globalModelDefaults", { get: readDefaults });
    let getContext: import("../../src/server/search/service.js").SearchServiceOptions["getRerankContext"];
    const resources = { indexer: { requestRefresh: vi.fn(), status: vi.fn(() => { throw new Error("status is not needed"); }), close: vi.fn(async () => {}) },
      queries: { search: vi.fn(async () => { throw new Error("uninitialized"); }), close: vi.fn() },
      reads: { read: vi.fn(async () => { throw new Error("uninitialized"); }) }, checkSchema, readCounts: vi.fn(async () => ({ documents: 0, chunks: 0 })), close: vi.fn(async () => {}) };
    const server = await startChatWcaServer({ loadConfiguration: () => loaded, createRuntimeFactory: async () => runtimeFactory,
      createSearchService: (settings) => { getContext = settings.getRerankContext; expect(readDefaults).not.toHaveBeenCalled(); service = new SearchService({ ...settings, createResources: () => resources }); return service; },
      listen: async (created) => { expect(checkSchema).not.toHaveBeenCalled(); expect(readDefaults).not.toHaveBeenCalled(); await bindEphemeral(created); } });
    runningServers.push(server); await vi.waitFor(() => expect(checkSchema).toHaveBeenCalled());
    expect(readDefaults).toHaveBeenCalledTimes(1);
    expect(getContext?.()).toEqual({ runtime: runtimeFactory.modelRuntime, globalDefaults: defaults });
    const address = server.httpServer.address() as AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${address.port}/api/health`)).json()).toMatchObject({ ready: true });
    await server.shutdown(); expect(service).toBeDefined(); expect(resources.close).toHaveBeenCalledTimes(1);
  });

  it("composes search before catch-up runtimes without starting dependency IO or gating readiness", async () => {
    const root = temporaryDirectory(); const workspacePath = path.join(root, "workspace"); mkdirSync(workspacePath);
    const base = config(root); const loaded = { ...base, search: { ...base.search, mode: "optional" as const, databaseUrl: "postgresql://synthetic:private@127.0.0.1:1/cache" } };
    const createResources = vi.fn(() => { throw new Error("Synthetic dependency outage"); });
    let search: SearchServicePort | undefined;
    const runtimeFactory = fakeRuntimeFactory();
    vi.mocked(runtimeFactory.createPersistent).mockImplementation(async (policy) => {
      expect(policy.effectiveConversationTools).toEqual(["conversation_search", "conversation_read"]);
      expect(createResources).not.toHaveBeenCalled();
      const tool = createConversationSearchTool(new WorkspaceConversationHistory(search!, policy.workspaceId));
      await expect(tool.execute("catch-up", { query: "earlier decision" }, undefined, undefined, {} as never)).rejects.toThrow("search_initializing");
      throw new Error("Synthetic runtime stops after verifying selected tool");
    });
    const server = await startChatWcaServer({
      loadConfiguration: () => loaded,
      openDatabase: (dataDir) => {
        const database = openDatabase(dataDir);
        database.connection.prepare(`INSERT INTO workspaces (id, name, path, conversation_tools_enabled, created_at, updated_at)
          VALUES ('workspace', 'Workspace', ?, 1, 0, 0)`).run(realpathSync(workspacePath));
        database.connection.exec(`INSERT INTO jobs (id, name, workspace_id, prompt, schedule_kind, interval_minutes,
          anchor_at, enabled, next_run_at, created_at, updated_at)
          VALUES ('job', 'Job', 'workspace', 'run', 'interval', 60, 0, 1, 0, 0, 0)`);
        return database;
      },
      createSearchService: (settings) => { search = new SearchService({ ...settings, createResources }); return search; },
      createRuntimeFactory: async (_config, service) => { expect(service).toBe(search); expect(service).toBeDefined(); return runtimeFactory; },
      listen: async (created) => {
        await vi.waitFor(() => expect(runtimeFactory.createPersistent).toHaveBeenCalledOnce());
        expect(createResources).not.toHaveBeenCalled(); await bindEphemeral(created);
      },
    });
    runningServers.push(server);
    await vi.waitFor(() => expect(search?.capability().state).toBe("unavailable"));
    const address = server.httpServer.address() as AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${address.port}/api/health`)).json()).toMatchObject({ ready: true });
  });

  it("bind failure closes optional search before starting any probes", async () => {
    const root = temporaryDirectory(); const base = config(root); const loaded = { ...base, search: { ...base.search, mode: "optional" as const, databaseUrl: "postgresql://synthetic:private@127.0.0.1:1/cache" } };
    const factory = vi.fn(); let service: SearchService | undefined;
    await expect(startChatWcaServer({ loadConfiguration: () => loaded, createRuntimeFactory: async () => fakeRuntimeFactory(),
      createSearchService: (settings) => { service = new SearchService({ ...settings, createResources: factory }); return service; },
      listen: async () => { throw new Error("bind failure"); } })).rejects.toThrow("bind failure");
    expect(factory).not.toHaveBeenCalled(); expect(service?.capability()).toMatchObject({ state: "closed" });
  });

  it("initializes config, SQLite/repository, Pi services, scoped services, then listeners without listing history", async () => {
    const root = temporaryDirectory();
    const loadedConfig = config(root);
    const calls: string[] = [];
    const listSessions = vi.fn(async () => []);
    let database: ChatWcaDatabase | undefined;

    const server = await startChatWcaServer({
      loadConfiguration: () => {
        calls.push("config");
        return loadedConfig;
      },
      openDatabase: (dataDir) => {
        calls.push("sqlite");
        database = openDatabase(dataDir);
        return database;
      },
      createWorkspaceRepository: (connection) => {
        calls.push("workspace-repository");
        return new WorkspaceRepository(connection);
      },
      createJobRepository: (connection) => {
        calls.push("job-repository");
        return new JobRepository(connection);
      },
      createRuntimeFactory: async () => {
        calls.push("pi-services");
        return fakeRuntimeFactory();
      },
      createJobRunner: (runnerOptions) => {
        calls.push("job-runner");
        return new JobRunner(runnerOptions);
      },
      createJobScheduler: (schedulerOptions) => {
        calls.push("scheduler");
        return new JobScheduler(schedulerOptions);
      },
      listSessions,
      serverVersion: "startup-test",
      listen: async (created) => {
        calls.push("listeners");
        await bindEphemeral(created);
      },
    });
    runningServers.push(server);

    expect(calls).toEqual([
      "config",
      "sqlite",
      "workspace-repository",
      "job-repository",
      "pi-services",
      "job-runner",
      "scheduler",
      "listeners",
    ]);
    expect(listSessions).not.toHaveBeenCalled();

    const address = server.httpServer.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${String(address.port)}/api/health`,
    );
    expect(await response.json()).toEqual({ ready: true });

    await server.shutdown();
    expect(database?.closed).toBe(true);
  });

  it("recovers interrupted runs and claims one overdue catch-up before listener readiness", async () => {
    const root = temporaryDirectory();
    const workspacePath = path.join(root, "workspace");
    mkdirSync(workspacePath);
    const loadedConfig = config(root);
    let database: ChatWcaDatabase | undefined;
    const listSessions = vi.fn(async () => []);

    const server = await startChatWcaServer({
      loadConfiguration: () => loadedConfig,
      openDatabase: (dataDir) => {
        database = openDatabase(dataDir);
        database.connection.prepare(`
          INSERT INTO workspaces (
            id, name, path, session_storage, security_profile, network_policy,
            network_policy_set_id, created_at, updated_at
          ) VALUES ('workspace', 'Workspace', ?, 'pi-default', 'unrestricted',
            'isolated', 'default', 0, 0)
        `).run(realpathSync(workspacePath));
        database.connection.prepare(`
          INSERT INTO jobs (
            id, name, workspace_id, prompt, schedule_kind, interval_minutes,
            anchor_at, enabled, next_run_at, created_at, updated_at
          ) VALUES ('job', 'Job', 'workspace', 'run', 'interval', 1,
            0, 1, 0, 0, 0)
        `).run();
        database.connection.prepare(`
          INSERT INTO job_runs (
            id, job_id, trigger, scheduled_for, started_at, status, revision,
            created_at, updated_at
          ) VALUES ('old-run', 'job', 'scheduled', 0, 0, 'running', 1, 0, 0)
        `).run();
        return database;
      },
      createRuntimeFactory: async () => fakeRuntimeFactory(),
      listSessions,
      serverVersion: "job-recovery-test",
      listen: async (created) => {
        const old = database!.connection.prepare("SELECT status, error_code FROM job_runs WHERE id = 'old-run'").get();
        expect(old).toEqual({ status: "interrupted", error_code: ERROR_CODES.JOB_INTERRUPTED });
        const catches = database!.connection.prepare("SELECT trigger, scheduled_for FROM job_runs WHERE job_id = 'job' AND id != 'old-run'").all();
        expect(catches).toEqual([{ trigger: "catch-up", scheduled_for: 0 }]);
        const next = database!.connection.prepare("SELECT next_run_at FROM jobs WHERE id = 'job'").get() as { next_run_at: number };
        expect(next.next_run_at).toBeGreaterThan(Date.now());
        await bindEphemeral(created);
      },
    });
    runningServers.push(server);
    expect(listSessions).not.toHaveBeenCalled();
  });

  it("runs enabled sandbox loading, validation, and functional probing before Pi services and listeners", async () => {
    const root = temporaryDirectory();
    const hookRoot = path.join(root, "trusted-hooks");
    mkdirSync(hookRoot);
    const loadedConfig = loadConfig({
      CHATWCA_HOST: "127.0.0.1",
      CHATWCA_PORT: "8787",
      CHATWCA_DATA_DIR: path.join(root, "data"),
      CHATWCA_SANDBOX_MODE: "optional",
      CHATWCA_WORKSPACE_ROOTS: "[]",
      CHATWCA_MANAGED_EGRESS_MODE: "optional",
      CHATWCA_NETWORK_ALLOWED_DOMAINS: '["EXAMPLE.com."]',
      CHATWCA_JOB_SCRIPT_ROOTS: JSON.stringify([hookRoot]),
      CHATWCA_NETWORK_POLICY_SETS: JSON.stringify([{
        id: "default",
        label: "Example destinations",
        allowedDomains: ["example.com"],
        allowedPorts: [443],
      }]),
      CHATWCA_SHUTDOWN_GRACE_MS: "25",
    }, root);
    const calls: string[] = [];
    let database: ChatWcaDatabase | undefined;
    const server = await startChatWcaServer({
      loadConfiguration: () => { calls.push("config"); return loadedConfig; },
      openDatabase: (dataDir) => {
        calls.push("sqlite");
        database = openDatabase(dataDir);
        return database;
      },
      loadSandboxWorkerArtifact: async () => { calls.push("worker"); return workerArtifact; },
      validateNetworkHelper: (input) => {
        calls.push("network-helper");
        expect(input.protectedPaths).toContain(realpathSync(hookRoot));
        return {
          path: loadedConfig.managedNetwork.helperPath,
          directory: loadedConfig.managedNetwork.helperDirectory,
          manifestPath: loadedConfig.managedNetwork.helperManifestPath,
          architecture: "x64",
          buildVersion: "1.0.0",
          protocolVersion: 1,
          sha256: "0".repeat(64),
        };
      },
      validateSandboxHost: () => { calls.push("validate"); return validatedHost; },
      runSandboxStartupProbe: async (input) => {
        calls.push("probe");
        expect(input.protectedPaths).toEqual(expect.arrayContaining([realpathSync(hookRoot)]));
        expect(input.protectedPaths?.some((value) => value.endsWith("accounts.json"))).toBe(true);
        return { succeeded: true, managedEgressSucceeded: true, bwrapVersion: "bubblewrap 0.6.1", nodeVersion: "v22.19.0", rgVersion: "ripgrep 14.0.0", workerSha256: workerArtifact.sha256 };
      },
      createWorkspaceRepository: (connection) => {
        calls.push("workspace-repository");
        return new WorkspaceRepository(connection);
      },
      createRuntimeFactory: async () => { calls.push("pi-services"); return fakeRuntimeFactory(); },
      serverVersion: "sandbox-startup-test",
      listen: async (created) => { calls.push("listeners"); await bindEphemeral(created); },
    });
    runningServers.push(server);
    expect(calls).toEqual([
      "config", "sqlite", "network-helper", "worker", "validate", "probe",
      "workspace-repository", "pi-services", "listeners",
    ]);
    const response = await authenticatedConfig(server);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      role: "admin",
      config: {
        sandbox: { mode: "optional", functionalProbeSucceeded: true },
        managedEgress: {
          mode: "optional",
          selectablePolicies: ["isolated", "managed-egress"],
          policySets: [{
            id: "default",
            label: "Example destinations",
            allowedDomainPatterns: ["example.com"],
            allowedPorts: [443],
          }],
          allowedDomainPatterns: ["example.com"],
          functionalProbeSucceeded: true,
        },
        jobs: {
          schedulerAvailable: true,
          hooksAvailable: true,
          scriptRoots: [realpathSync(hookRoot)],
          minIntervalMinutes: 1,
          maxIntervalMinutes: 525_600,
        },
      },
    });
    await server.shutdown();
    expect(database?.closed).toBe(true);
  });

  it("refuses to listen when the optional managed startup probe is incomplete", async () => {
    const root = temporaryDirectory();
    const loadedConfig = loadConfig({
      CHATWCA_DATA_DIR: path.join(root, "data"),
      CHATWCA_SANDBOX_MODE: "optional",
      CHATWCA_WORKSPACE_ROOTS: "[]",
      CHATWCA_MANAGED_EGRESS_MODE: "optional",
      CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.com"]',
    }, root);
    let database: ChatWcaDatabase | undefined;
    const createPi = vi.fn(async () => fakeRuntimeFactory());
    const bind = vi.fn(bindEphemeral);
    await expect(startChatWcaServer({
      loadConfiguration: () => loadedConfig,
      openDatabase: (dataDir) => { database = openDatabase(dataDir); return database; },
      loadSandboxWorkerArtifact: async () => workerArtifact,
      validateNetworkHelper: () => ({
        path: loadedConfig.managedNetwork.helperPath,
        directory: loadedConfig.managedNetwork.helperDirectory,
        manifestPath: loadedConfig.managedNetwork.helperManifestPath,
        architecture: "x64", buildVersion: "1.0.0", protocolVersion: 1, sha256: "0".repeat(64),
      }),
      validateSandboxHost: () => validatedHost,
      runSandboxStartupProbe: async () => ({
        succeeded: true, managedEgressSucceeded: false,
        bwrapVersion: "bubblewrap 0.6.1", nodeVersion: "v22.19.0",
        rgVersion: "ripgrep 14.0.0", workerSha256: workerArtifact.sha256,
      }),
      createRuntimeFactory: createPi,
      listen: bind,
    })).rejects.toMatchObject({ code: "network_helper_unavailable" });
    expect(database?.closed).toBe(true);
    expect(createPi).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
  });

  it("fails before storage when managed egress conflicts with disabled sandboxing", async () => {
    const open = vi.fn(() => openDatabase(temporaryDirectory()));
    await expect(startChatWcaServer({
      loadConfiguration: () => loadConfig({
        CHATWCA_SANDBOX_MODE: "disabled",
        CHATWCA_MANAGED_EGRESS_MODE: "optional",
        CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.com"]',
      }, temporaryDirectory()),
      openDatabase: open,
      createRuntimeFactory: async () => fakeRuntimeFactory(),
    })).rejects.toThrow(/requires CHATWCA_SANDBOX_MODE/);
    expect(open).not.toHaveBeenCalled();
  });

  it("disabled mode never loads, validates, or probes Bubblewrap", async () => {
    const root = temporaryDirectory();
    const loadWorker = vi.fn(async () => workerArtifact);
    const validateNetwork = vi.fn();
    const validateHost = vi.fn(() => validatedHost);
    const probe = vi.fn(async () => ({ succeeded: true as const, bwrapVersion: "", nodeVersion: "", rgVersion: "", workerSha256: "" }));
    const server = await startChatWcaServer({
      loadConfiguration: () => config(root),
      loadSandboxWorkerArtifact: loadWorker,
      validateNetworkHelper: validateNetwork,
      validateSandboxHost: validateHost,
      runSandboxStartupProbe: probe,
      createRuntimeFactory: async () => fakeRuntimeFactory(),
      serverVersion: "disabled-test",
      listen: bindEphemeral,
    });
    runningServers.push(server);
    expect(loadWorker).not.toHaveBeenCalled();
    expect(validateNetwork).not.toHaveBeenCalled();
    expect(validateHost).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it("fails closed and closes SQLite when the functional probe fails before Pi/listen", async () => {
    const root = temporaryDirectory();
    const loadedConfig = loadConfig({
      CHATWCA_DATA_DIR: path.join(root, "data"),
      CHATWCA_SANDBOX_MODE: "optional",
      CHATWCA_WORKSPACE_ROOTS: "[]",
    }, root);
    const failure = new Error("probe failed");
    let database: ChatWcaDatabase | undefined;
    const createPi = vi.fn(async () => fakeRuntimeFactory());
    const bind = vi.fn(bindEphemeral);
    await expect(startChatWcaServer({
      loadConfiguration: () => loadedConfig,
      openDatabase: (dataDir) => { database = openDatabase(dataDir); return database; },
      loadSandboxWorkerArtifact: async () => workerArtifact,
      validateSandboxHost: () => validatedHost,
      runSandboxStartupProbe: async () => { throw failure; },
      createRuntimeFactory: createPi,
      listen: bind,
    })).rejects.toBe(failure);
    expect(database?.closed).toBe(true);
    expect(createPi).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
  });

  it("unwinds runtimes and SQLite without listening when scheduler recovery fails", async () => {
    const root = temporaryDirectory();
    const failure = new Error("scheduler recovery failed");
    let database: ChatWcaDatabase | undefined;
    const bind = vi.fn(bindEphemeral);

    await expect(startChatWcaServer({
      loadConfiguration: () => config(root),
      openDatabase: (dataDir) => {
        database = openDatabase(dataDir);
        return database;
      },
      createRuntimeFactory: async () => fakeRuntimeFactory(),
      createJobScheduler: (schedulerOptions) => {
        const scheduler = new JobScheduler(schedulerOptions);
        vi.spyOn(scheduler, "start").mockRejectedValue(failure);
        return scheduler;
      },
      listen: bind,
    })).rejects.toBe(failure);

    expect(bind).not.toHaveBeenCalled();
    expect(database?.closed).toBe(true);
  });

  it("closes SQLite when required Pi initialization fails", async () => {
    const root = temporaryDirectory();
    const failure = new Error("Pi initialization failed");
    let database: ChatWcaDatabase | undefined;

    await expect(startChatWcaServer({
      loadConfiguration: () => config(root),
      openDatabase: (dataDir) => {
        database = openDatabase(dataDir);
        return database;
      },
      createRuntimeFactory: async () => { throw failure; },
      serverVersion: "unused",
    })).rejects.toBe(failure);

    expect(database?.closed).toBe(true);
  });

  it("preserves initialization errors while reporting a one-shot SQLite close failure", async () => {
    const root = temporaryDirectory();
    const initializationFailure = new Error("Pi initialization failed");
    const closeFailure = new Error("SQLite close failed");
    const reportError = vi.fn();
    let database: ChatWcaDatabase | undefined;
    let nativeClose: ReturnType<typeof vi.spyOn> | undefined;

    await expect(startChatWcaServer({
      loadConfiguration: () => config(root),
      openDatabase: (dataDir) => {
        database = openDatabase(dataDir);
        nativeClose = vi.spyOn(database.connection, "close").mockImplementation(() => {
          throw closeFailure;
        });
        return database;
      },
      createRuntimeFactory: async () => { throw initializationFailure; },
      serverVersion: "unused",
      onInternalError: reportError,
    })).rejects.toBe(initializationFailure);

    expect(database?.closed).toBe(true);
    expect(nativeClose).toHaveBeenCalledOnce();
    expect(reportError).toHaveBeenCalledExactlyOnceWith(closeFailure);

    nativeClose?.mockRestore();
    database?.connection.close();
  });

  it("cleans protocol, runtimes, and SQLite when listener initialization fails", async () => {
    const root = temporaryDirectory();
    const listenerFailure = new Error("listen failed");
    let database: ChatWcaDatabase | undefined;

    await expect(startChatWcaServer({
      loadConfiguration: () => config(root),
      openDatabase: (dataDir) => {
        database = openDatabase(dataDir);
        return database;
      },
      createRuntimeFactory: async () => fakeRuntimeFactory(),
      serverVersion: "unused",
      listen: async () => { throw listenerFailure; },
    })).rejects.toBe(listenerFailure);

    expect(database?.closed).toBe(true);
  });
});
