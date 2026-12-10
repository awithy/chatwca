import express from "express";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";

import { AppError, ERROR_CODES, redactedErrorDiagnostic, toAppError } from "../shared/errors.js";
import {
  ConfigurationError,
  loadConfig,
  type ServerConfig,
} from "./config.js";
import { ConversationRegistry } from "./conversation-registry.js";
import type { ConversationImageOwner } from "./conversation-images.js";
import {
  openDatabase,
  type ChatWcaDatabase,
} from "./database.js";
import {
  PiRuntimeFactory,
  type PiRuntimeFactoryPort,
} from "./pi-runtime.js";
import type { OutboundFlowOptions } from "./outbound-flow.js";
import { RecentConversationIndex } from "./recent-index.js";
import { RecentConversationRepository } from "./recent-repository.js";
import {
  DEFAULT_MAX_INBOUND_MESSAGE_BYTES,
  WebSocketProtocol,
  type ProtocolHistory,
  type ProtocolJobs,
  type ProtocolRegistry,
  type ProtocolWorkspaceRepository,
} from "./protocol.js";
import {
  SessionHistory,
  type SessionHistoryOptions,
} from "./session-history.js";
import {
  GracefulShutdown,
  WEBSOCKET_RESTART_CLOSE_CODE,
  WEBSOCKET_RESTART_CLOSE_REASON,
  type ShutdownRuntimeOwner,
} from "./shutdown.js";
import {
  validateBwrapAndToolchain,
  type SandboxWorkerArtifact,
  type ValidatedSandboxHost,
} from "./sandbox/bwrap.js";
import {
  loadSandboxWorkerArtifact,
  runSandboxStartupProbe,
  type SandboxFunctionalProbeResult,
} from "./sandbox/probe.js";
import { publicSandboxConfig } from "./sandbox/config.js";
import { publicManagedEgressConfig } from "./network/config.js";
import { publicJobConfig } from "./job-config.js";
import { publicHttpTools } from "./http-tool-catalog.js";
import { JobHookPathAdmission } from "./job-hook-path.js";
import { JobHookRunner } from "./job-hook-runner.js";
import { JobRepository } from "./job-repository.js";
import { JobRunner } from "./job-runner.js";
import { JobScheduler } from "./job-scheduler.js";
import { JobService } from "./job-service.js";
import { RuntimeCoordinator } from "./runtime-coordinator.js";
import {
  validateNetworkHelper,
  type ValidatedNetworkHelper,
} from "./network/helper.js";
import { serveWebApp } from "./static.js";
import { hasAllowedWebSocketOrigin } from "./websocket-boundary.js";
import { WorkspaceRepository } from "./workspace-repository.js";
import { SearchService, type SearchServiceOptions, type SearchServicePort } from "./search/service.js";
import { mountSearchRoutes } from "./search/routes.js";
import { BrowserConversationHistory } from "./search/browser-service.js";
import { createAuthorizationGraph, type ServerSecurity } from "./auth/composition.js";
import { loadAuthConfig, type AuthConfig } from "./auth/config.js";
import { loadAccountsFile } from "./auth/accounts.js";
import { LoginVerifier } from "./auth/login.js";
import { SessionService } from "./auth/sessions.js";
import { AuthFileProtection } from "./auth/protected-paths.js";
import { AuthTransport, AuthTransportError } from "./auth/transport.js";
import { mountAuthorizedImageRoutes } from "./auth/http-images.js";
import { MembershipRepository } from "./membership-repository.js";

interface PackageMetadata {
  readonly version?: unknown;
}

export interface ChatWcaServer {
  readonly httpServer: Server;
  readonly webSocketServer: WebSocketServer;
  readonly protocol: WebSocketProtocol;
  readonly isShuttingDown: boolean;
  shutdown(): Promise<void>;
}

export interface ChatWcaProtocolServices {
  readonly security: ServerSecurity;
  readonly registry: ConversationRegistry;
  readonly history: SessionHistory;
  readonly recent?: RecentConversationIndex;
  /** Optional HTTP owner for image blocks retained in live Pi sessions. */
  readonly images?: ConversationImageOwner;
  /** Required authority for every browser workspace and conversation lifecycle command. */
  readonly workspaces: WorkspaceRepository;
  readonly jobs?: JobService;
  readonly search?: SearchServicePort;
  readonly maxInboundMessageBytes?: number;
  readonly outboundFlow?: OutboundFlowOptions;
  /** Debounce for pushed history.recent refreshes; tests may shorten it. */
  readonly recentRefreshDelayMs?: number;
  /** Production supplies the registry here so transport and Pi teardown share one bound. */
  readonly shutdown?: ShutdownRuntimeOwner;
  /** Production supplies the process-wide SQLite owner. */
  readonly closeStorage?: () => void;
  readonly sandboxFunctionalProbeSucceeded?: boolean;
  readonly managedNetworkFunctionalProbeSucceeded?: boolean;
  readonly onInternalError?: (error: unknown) => void;
}

export interface ShutdownSignalTarget {
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  off(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

/** Install coalesced process signal handlers; the returned function removes them. */
export function installShutdownSignalHandlers(
  server: Pick<ChatWcaServer, "shutdown">,
  target: ShutdownSignalTarget = process,
  exit: (code: number) => void = (code) => process.exit(code),
  onError: (error: unknown) => void = (error) =>
    console.error(`ChatWCA shutdown error: ${redactedErrorDiagnostic(error)}`),
): () => void {
  let handled = false;
  const handle = () => {
    if (handled) return;
    handled = true;
    void server.shutdown().then(
      () => exit(0),
      (error: unknown) => {
        onError(error);
        exit(1);
      },
    );
  };

  target.on("SIGINT", handle);
  target.on("SIGTERM", handle);
  return () => {
    target.off("SIGINT", handle);
    target.off("SIGTERM", handle);
  };
}

function readServerVersion(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));

  while (true) {
    try {
      const metadata = JSON.parse(
        readFileSync(path.join(directory, "package.json"), "utf8"),
      ) as PackageMetadata;
      if (typeof metadata.version === "string") {
        return metadata.version;
      }
    } catch (error: unknown) {
      const code =
        error !== null && typeof error === "object" && "code" in error
          ? error.code
          : undefined;
      if (code !== "ENOENT") {
        throw error;
      }
    }

    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error("Unable to locate ChatWCA package metadata");
    }
    directory = parent;
  }
}

function closeHttpServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) reject(error);
      else resolve();
    });
  });
}

function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) reject(error);
      else resolve();
    });
  });
}

/** Build the shared HTTP/WebSocket server without binding a network port. */
export function createChatWcaServer(
  config: Readonly<ServerConfig>,
  serverVersion = readServerVersion(),
  services?: ChatWcaProtocolServices,
): ChatWcaServer {
  if (!services?.security) throw new Error("Authenticated server dependencies required");
  const security = services.security;
  const app = express();
  let accepting = false;
  let protocol: WebSocketProtocol | undefined;
  const maxInboundMessageBytes = services.maxInboundMessageBytes ?? DEFAULT_MAX_INBOUND_MESSAGE_BYTES;
  if (!Number.isSafeInteger(maxInboundMessageBytes) || maxInboundMessageBytes <= 0) throw new RangeError("Invalid inbound byte bound");
  const transport = new AuthTransport({ ...security, ready: () => accepting });
  const search = services.search ?? new SearchService({ config: { ...config.search, mode: "disabled" }, registrations: { list: () => [] }, piAgentDirectory: "/" });
  const refreshSearch = (request: { readonly workspaceId?: string }) => { try { search.requestRefresh(request); } catch { /* Source changes remain durable. */ } };
  const recent = services.recent;
  const graph = createAuthorizationGraph({ security, registry: services.registry, history: services.history, workspaces: services.workspaces,
    ...(recent === undefined ? {} : { recent }),
    ...(services.jobs === undefined ? {} : { jobs: services.jobs }),
    sandboxReady: () => services.sandboxFunctionalProbeSucceeded === true,
    config: () => ({ maxImages: config.maxImages, maxImageBytes: config.maxImageBytes, maxTotalImageBytes: config.maxTotalImageBytes,
      sandbox: publicSandboxConfig(config.sandbox, services.sandboxFunctionalProbeSucceeded === true),
      managedEgress: publicManagedEgressConfig(config.managedNetwork, services.managedNetworkFunctionalProbeSucceeded === true),
      httpTools: [...publicHttpTools(config.httpTools)], jobs: publicJobConfig(config.jobs), search: search.capability() }),
    refreshSearch, onWorkspacesChanged: () => {
      try { recent?.refreshRegistrations(); } finally { protocol?.resync(); }
    },
  });
  app.disable("x-powered-by");
  app.use("/api", transport.api);
  app.get("/api/config", (request, response) => {
    const session = transport.requireRequestSession(request);
    const projection = graph.projections.config(session.id);
    projection.recheck(); transport.requireRequestSession(request);
    response.json(projection.response);
  });
  if (services.images) mountAuthorizedImageRoutes(app, { transport, authorization: graph.authorization, images: services.images });
  mountSearchRoutes(app, new BrowserConversationHistory(search, graph.authorization), transport, graph.authorization, search, () => accepting);
  app.use("/api", (_request, response) => { response.status(404).json({ error: { code: "not_found" } }); });
  app.use(transport.errors);
  serveWebApp(app, undefined, config.authFileProtection);
  const httpServer = createHttpServer(app);
  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: maxInboundMessageBytes });
  protocol = new WebSocketProtocol({ webSocketServer, serverVersion, registry: services.registry,
    ...(services.jobs === undefined ? {} : { jobs: services.jobs }),
    transport, ...graph, sessions: security.sessions, memberships: security.memberships,
    maxInboundMessageBytes, onSearchRefresh: refreshSearch,
    ...(recent === undefined ? {} : { recent }),
    ...(services.outboundFlow === undefined ? {} : { outboundFlow: services.outboundFlow }),
    ...(services.recentRefreshDelayMs === undefined ? {} : { recentRefreshDelayMs: services.recentRefreshDelayMs }),
    ...(services.onInternalError === undefined ? {} : { onInternalError: services.onInternalError }),
  });
  httpServer.on("listening", () => {
    if (!gracefulShutdown.started) { accepting = true; recent?.start(); }
  });
  httpServer.on("upgrade", (request, socket, head) => {
    try {
      const session = transport.admitUpgrade(request);
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        if (transport.bindSocket(client, session)) webSocketServer.emit("connection", client, request);
      });
    } catch (error) {
      const status = error instanceof AuthTransportError ? error.status : 503;
      socket.end("HTTP/1.1 STATUS Service Unavailable\r\nConnection: close\r\n\r\n".replace("STATUS", String(status)));
    }
  });
  const shutdownOwner = services.shutdown;
  const gracefulShutdown = new GracefulShutdown({
    gracePeriodMs: config.shutdownGraceMs,
    beginShutdown: () => { void search.close(); void recent?.stopBackfill(); shutdownOwner?.beginShutdown(); },
    stopAccepting: () => { accepting = false; },
    notifyAndCloseClients: () => { protocol?.beginShutdown(config.shutdownGraceMs); security.sessions.dispose(); },
    closeTransports: async () => { await Promise.all([closeWebSocketServer(webSocketServer), closeHttpServer(httpServer)]); },
    abortActive: async () => { await Promise.all([search.close(), recent?.stopBackfill(), shutdownOwner?.abortActive()]); },
    disposeRuntimes: () => shutdownOwner?.dispose() ?? Promise.resolve(),
    disposeListeners: () => { protocol?.dispose(); graph.authorization.dispose(); void recent?.close(); },
    closeStorage: () => services.closeStorage?.(),
    forceClose: () => { protocol?.terminateClients(); httpServer.closeAllConnections(); },
    onError: services.onInternalError ?? (() => undefined),
  });
  webSocketServer.once("close", () => { protocol?.dispose(); graph.authorization.dispose(); });
  return { httpServer, webSocketServer, protocol, get isShuttingDown() { return gracefulShutdown.started; }, shutdown: () => gracefulShutdown.shutdown() };
}

export interface ChatWcaStartupOptions {
  readonly loadConfiguration?: () => Readonly<ServerConfig>;
  /** Required security config defaults to strict process-environment loading. */
  readonly loadAuthConfiguration?: () => Readonly<AuthConfig>;
  readonly openDatabase?: (dataDir: string) => ChatWcaDatabase;
  readonly createWorkspaceRepository?: (
    connection: ChatWcaDatabase["connection"],
    config: Readonly<ServerConfig>,
  ) => WorkspaceRepository;
  readonly loadSandboxWorkerArtifact?: () => Promise<Readonly<SandboxWorkerArtifact>>;
  readonly validateSandboxHost?: (
    config: Readonly<ServerConfig["sandbox"]>,
  ) => Readonly<ValidatedSandboxHost>;
  readonly validateNetworkHelper?: (input: {
    readonly helperPath: string;
    readonly manifestPath: string;
    readonly protectedPaths: readonly string[];
  }) => Readonly<ValidatedNetworkHelper>;
  readonly runSandboxStartupProbe?: (input: {
    readonly config: Readonly<ServerConfig["sandbox"]>;
    readonly host: Readonly<ValidatedSandboxHost>;
    readonly worker: Readonly<SandboxWorkerArtifact>;
    readonly dataDirectory: string;
    readonly piAgentDirectory: string;
    readonly protectedPaths?: readonly string[];
    readonly managedNetwork?: {
      readonly config: Readonly<ServerConfig["managedNetwork"]>;
      readonly helper: Readonly<ValidatedNetworkHelper>;
    };
  }) => Promise<Readonly<SandboxFunctionalProbeResult>>;
  readonly createRuntimeFactory?: (
    config: Readonly<ServerConfig>,
    search?: SearchServicePort,
  ) => Promise<PiRuntimeFactoryPort>;
  /** Lifecycle seams used by startup ordering/failure tests. */
  readonly createJobRepository?: (
    connection: ChatWcaDatabase["connection"],
    config: Readonly<ServerConfig>,
    workspaces: ProtocolWorkspaceRepository,
    hookPaths: JobHookPathAdmission,
  ) => JobRepository;
  readonly createJobRunner?: (options: ConstructorParameters<typeof JobRunner>[0]) => JobRunner;
  readonly createJobScheduler?: (options: ConstructorParameters<typeof JobScheduler>[0]) => JobScheduler;
  /** Optional search is constructed without IO and started only after listening; disabled mode never calls this factory. */
  readonly createSearchService?: (options: SearchServiceOptions) => SearchServicePort;
  /** Injectable only to assert that startup performs no Pi history listing. */
  readonly listSessions?: SessionHistoryOptions["listSessions"];
  readonly serverVersion?: string;
  readonly listen?: (
    server: ChatWcaServer,
    config: Readonly<ServerConfig>,
  ) => Promise<void>;
  readonly onInternalError?: (error: unknown) => void;
}

function listen(
  server: ChatWcaServer,
  config: Readonly<ServerConfig>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.httpServer.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.httpServer.off("error", onError);
      resolve();
    };
    server.httpServer.once("error", onError);
    server.httpServer.once("listening", onListening);
    try {
      server.httpServer.listen(config.port, config.host);
    } catch (error) {
      server.httpServer.off("error", onError);
      server.httpServer.off("listening", onListening);
      reject(error);
    }
  });
}

function canonicalPathIfPresent(target: string): string {
  const absolute = path.resolve(target);
  const missing: string[] = [];
  let candidate = absolute;
  while (true) {
    try {
      return path.join(realpathSync(candidate), ...missing.reverse());
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
      if (code !== "ENOENT") throw error;
      const parent = path.dirname(candidate);
      if (parent === candidate) throw error;
      missing.push(path.basename(candidate));
      candidate = parent;
    }
  }
}

/**
 * Initialize process-owned services in dependency order and bind listeners last.
 * Any failure after SQLite opens unwinds all ownership before rejecting.
 */
export async function startChatWcaServer(
  options: ChatWcaStartupOptions = {},
): Promise<ChatWcaServer> {
  const reportError = options.onInternalError ?? (() => undefined);
  let database: ChatWcaDatabase | undefined;
  let registry: ConversationRegistry | undefined;
  let coordinator: RuntimeCoordinator | undefined;
  let server: ChatWcaServer | undefined;
  let search: SearchServicePort | undefined;
  let recent: RecentConversationIndex | undefined;
  let sessions: SessionService | undefined;

  try {
    // Validate required origin/accounts before storage, probes, jobs or traffic.
    const authConfig = (options.loadAuthConfiguration ?? loadAuthConfig)();
    const loadedAccounts = await loadAccountsFile(authConfig.usersFile);
    const authFileProtection = new AuthFileProtection(loadedAccounts.configuredPath);
    if (!authFileProtection.paths().includes(loadedAccounts.canonicalPath)) throw new Error("Authentication file identity changed");
    const config = Object.freeze({ ...(options.loadConfiguration ?? loadConfig)(), authFileProtection });
    sessions = new SessionService(loadedAccounts.directory);
    const login = await LoginVerifier.create(loadedAccounts.directory);
    config.authFileProtection?.assertNoExposure([path.resolve(process.cwd(), "dist/web")]);
    config.authFileProtection?.assertSandboxSafe(config.sandbox, config.managedNetwork.mode === "optional");
    const authProtectedPaths = config.authFileProtection?.paths() ?? [];
    database = (options.openDatabase ?? openDatabase)(config.dataDir);
    const memberships = new MembershipRepository(database.connection, loadedAccounts.directory);
    memberships.reconcileAccounts();
    const security: ServerSecurity = { config: authConfig, accounts: loadedAccounts.directory, sessions, login, memberships };
    const dataDirectory = realpathSync(config.dataDir);
    const piAgentDirectory = canonicalPathIfPresent(
      config.piCodingAgentDir ?? path.join(homedir(), ".pi", "agent"),
    );
    let functionalProbeSucceeded = false;
    let managedNetworkFunctionalProbeSucceeded = false;
    let sandboxWorker: Readonly<SandboxWorkerArtifact> | undefined;
    let sandboxHost: Readonly<ValidatedSandboxHost> | undefined;
    let networkHelper: Readonly<ValidatedNetworkHelper> | undefined;
    if (config.managedNetwork.mode === "optional") {
      networkHelper = (options.validateNetworkHelper ?? validateNetworkHelper)({
        helperPath: config.managedNetwork.helperPath,
        manifestPath: config.managedNetwork.helperManifestPath,
        protectedPaths: [
          dataDirectory,
          piAgentDirectory,
          ...authProtectedPaths,
          ...config.sandbox.workspaceRoots,
          ...config.sandbox.readOnlyMounts.map((mount) => mount.source),
          ...config.jobs.scriptRoots,
        ],
      });
    }
    if (config.sandbox.mode !== "disabled") {
      let worker: Readonly<SandboxWorkerArtifact>;
      try {
        worker = await (options.loadSandboxWorkerArtifact ?? loadSandboxWorkerArtifact)();
      } catch (error) {
        throw toAppError(error, { source: "sandbox", phase: "configuration" });
      }
      const host = (options.validateSandboxHost ?? validateBwrapAndToolchain)(config.sandbox);
      sandboxWorker = worker;
      sandboxHost = host;
      const probe = await (options.runSandboxStartupProbe ?? runSandboxStartupProbe)({
        config: config.sandbox,
        host,
        worker,
        dataDirectory,
        piAgentDirectory,
        protectedPaths: [...config.jobs.scriptRoots, ...authProtectedPaths],
        ...(networkHelper === undefined ? {} : {
          managedNetwork: { config: config.managedNetwork, helper: networkHelper },
        }),
      });
      if (networkHelper !== undefined && probe.managedEgressSucceeded !== true) {
        throw new AppError(ERROR_CODES.NETWORK_HELPER_UNAVAILABLE);
      }
      functionalProbeSucceeded = true;
      managedNetworkFunctionalProbeSucceeded = probe.managedEgressSucceeded === true;
    }
    const workspaces = (
      options.createWorkspaceRepository ??
      ((connection, loadedConfig) => new WorkspaceRepository(connection, {
        policy: {
          mode: loadedConfig.sandbox.mode,
          workspaceRoots: loadedConfig.sandbox.workspaceRoots,
          dataDirectory,
          piAgentDirectory,
          readOnlyMounts: loadedConfig.sandbox.readOnlyMounts.map((mount) => mount.source),
          jobScriptRoots: loadedConfig.jobs.scriptRoots,
          ...(loadedConfig.authFileProtection === undefined ? {} : { authFileProtection: loadedConfig.authFileProtection }),
          managedEgressMode: loadedConfig.managedNetwork.mode,
          networkHelperPath: loadedConfig.managedNetwork.helperPath,
          networkHelperDirectory: loadedConfig.managedNetwork.helperDirectory,
          networkPolicySets: loadedConfig.managedNetwork.policySets,
        },
        httpTools: loadedConfig.httpTools,
        searchMode: loadedConfig.search.mode,
      }))
    )(database.connection, config);
    const hookPaths = new JobHookPathAdmission({
      scriptRoots: config.jobs.scriptRoots,
      additionalProtectedPaths: () => config.authFileProtection?.paths() ?? [],
      protectedPaths: [
        dataDirectory,
        piAgentDirectory,
        process.execPath,
        ...authProtectedPaths,
        ...config.sandbox.readOnlyMounts.map((mount) => mount.source),
        ...(sandboxHost === undefined
          ? []
          : [sandboxHost.bwrapPath, sandboxHost.rgPath]),
        ...(networkHelper === undefined
          ? []
          : [networkHelper.path, networkHelper.directory]),
      ],
    });
    const jobs = (options.createJobRepository ?? ((connection) => new JobRepository(connection, {
      workspaceStatus: (workspaceId) => {
        const workspace = workspaces.list().find((candidate) => candidate.id === workspaceId);
        if (workspace === undefined) throw new AppError(ERROR_CODES.WORKSPACE_NOT_FOUND);
        return { name: workspace.name, available: workspace.available };
      },
      hookPathAdmission: hookPaths,
      hookWorkspacePolicy: (workspaceId) => {
        const available = workspaces.requireAvailable(workspaceId);
        const summary = workspaces.list().find((candidate) => candidate.id === workspaceId);
        return { cwd: available.path, mounts: summary?.mounts ?? [] };
      },
      conversationAvailable: (conversationId) => registry?.get(conversationId) !== undefined,
    })))(database.connection, config, workspaces, hookPaths);

    // Construct the IO-free service before any runtime (including scheduler
    // catch-up). Initialization remains deferred until listener readiness. The
    // lazy model callback avoids a service/factory construction dependency cycle.
    let runtimeFactory: PiRuntimeFactoryPort | undefined;
    if (config.search.mode === "optional") {
      search = (options.createSearchService ?? ((settings) => new SearchService(settings)))({
        config: config.search, registrations: { list: () => workspaces.listRegistrations() }, piAgentDirectory,
        getRerankContext: () => {
          if (runtimeFactory === undefined) throw new Error("Pi runtime is not constructed");
          const globalDefaults = runtimeFactory.globalModelDefaults;
          return { runtime: runtimeFactory.modelRuntime, ...(globalDefaults === undefined ? {} : { globalDefaults }) };
        },
      });
    }
    runtimeFactory = await (
      options.createRuntimeFactory ??
      ((loadedConfig, searchService) => PiRuntimeFactory.create({
        ...(searchService === undefined ? {} : { search: searchService }),
        ...(loadedConfig.piCodingAgentDir === undefined
          ? {}
          : { agentDir: loadedConfig.piCodingAgentDir }),
        webSearch: loadedConfig.webSearch,
        ...(sandboxWorker === undefined || sandboxHost === undefined
          ? {}
          : {
              sandbox: {
                config: loadedConfig.sandbox,
                host: sandboxHost,
                worker: sandboxWorker,
                hiddenPaths: [
                  dataDirectory,
                  piAgentDirectory,
                  ...loadedConfig.jobs.scriptRoots,
                  ...authProtectedPaths,
                ],
                validatePaths: (exposedPaths) => {
                  loadedConfig.authFileProtection?.assertSandboxSafe(loadedConfig.sandbox, loadedConfig.managedNetwork.mode === "optional");
                  loadedConfig.authFileProtection?.assertNoExposure(exposedPaths);
                },
                ...(networkHelper === undefined
                  ? {}
                  : {
                      managedNetwork: {
                        config: loadedConfig.managedNetwork,
                        helper: networkHelper,
                        dataDir: path.join(dataDirectory, "network"),
                      },
                    }),
              },
            }),
      }))
    )(config, search);

    const history = new SessionHistory({
      ...(options.listSessions === undefined
        ? {}
        : { listSessions: options.listSessions }),
      getLiveStatus: (identity) => {
        const byFile = registry?.getBySessionFile(identity.sessionFile);
        const byId = registry?.get(identity.id);
        const record =
          byFile ??
          (byId?.sessionFile === identity.sessionFile ? byId : undefined);
        return record === undefined
          ? undefined
          : {
              workspaceId: record.workspaceId,
              status: record.status,
              ...(record.owner === undefined ? {} : { owner: record.owner }),
            };
      },
    });
    registry = new ConversationRegistry({
      runtimeFactory,
      maxLiveConversations: config.maxLiveConversations,
      imageLimits: {
        maxImages: config.maxImages,
        maxImageBytes: config.maxImageBytes,
        maxTotalImageBytes: config.maxTotalImageBytes,
      },
      onListenerError: reportError,
      protectedImagePaths: () => [
        dataDirectory,
        piAgentDirectory,
        ...config.jobs.scriptRoots,
        ...(config.authFileProtection?.paths() ?? []),
      ],
    });

    recent = new RecentConversationIndex({
      repository: new RecentConversationRepository(database.connection),
      registry, history, workspaces, piAgentDirectory, onError: reportError,
    });
    const hookRunner = new JobHookRunner({ config: config.jobs });
    let jobService: JobService | undefined;
    const jobRunner = (options.createJobRunner ?? ((runnerOptions) => new JobRunner(runnerOptions)))({
      repository: jobs,
      workspaces,
      hookPaths,
      hooks: hookRunner,
      registry,
      onRunUpdated: (run) => jobService?.publishRunUpdated(run),
      onJobsChanged: () => jobService?.publishJobsChanged(),
      onInternalError: reportError,
    });
    const scheduler = (options.createJobScheduler ?? ((schedulerOptions) => new JobScheduler(schedulerOptions)))({
      repository: jobs,
      runner: jobRunner,
      onInternalError: reportError,
    });
    jobService = new JobService({
      repository: jobs,
      scheduler,
      runner: jobRunner,
      workspaces,
      history,
      onListenerError: reportError,
    });
    coordinator = new RuntimeCoordinator({
      scheduler,
      jobRunner,
      hookRunner,
      registry,
      repository: jobs,
      onInternalError: reportError,
    });

    // Recovery and catch-up claims complete before any transport can report
    // readiness. Dispatched catch-up work deliberately continues in parallel.
    await scheduler.start();

    server = createChatWcaServer(
      config,
      options.serverVersion ?? readServerVersion(),
      {
        security,
        registry,
        history,
        recent,
        images: registry,
        workspaces,
        jobs: jobService,
        ...(search === undefined ? {} : { search }),
        shutdown: coordinator,
        closeStorage: () => database?.close(),
        sandboxFunctionalProbeSucceeded: functionalProbeSucceeded,
        managedNetworkFunctionalProbeSucceeded,
        onInternalError: reportError,
      },
    );
    await (options.listen ?? listen)(server, config);
    search?.start();
    return server;
  } catch (error) {
    sessions?.dispose();
    if (server !== undefined) {
      // The normal shutdown coordinator owns registry/protocol/database order.
      await server.shutdown().catch(reportError);
    } else {
      // Construction failed before the HTTP shutdown owner existed. Unwind the
      // same jobs/hooks/registry ownership order when available.
      void search?.close();
      await recent?.close().catch(reportError);
      if (coordinator !== undefined) {
        try { coordinator.beginShutdown(); } catch (cleanupError) { reportError(cleanupError); }
        await coordinator.abortActive().catch(reportError);
        await coordinator.dispose().catch(reportError);
      } else {
        registry?.beginShutdown();
        await registry?.dispose().catch(reportError);
      }
      try {
        database?.close();
      } catch (cleanupError) {
        reportError(cleanupError);
      }
    }
    throw error;
  }
}

async function main(): Promise<void> {
  try {
    const environmentFile = path.resolve(process.cwd(), ".env");
    if (existsSync(environmentFile)) {
      loadEnvFile(environmentFile);
    }

    const server = await startChatWcaServer({
      onInternalError: (error) =>
        console.error(`ChatWCA internal error: ${redactedErrorDiagnostic(error)}`),
    });
    installShutdownSignalHandlers(server);
    const address = server.httpServer.address();
    const display =
      typeof address === "object" && address !== null
        ? `${address.address}:${String(address.port)}`
        : String(address);
    console.log(`ChatWCA listening on http://${display}`);
  } catch (error: unknown) {
    if (error instanceof ConfigurationError) {
      console.error(`ChatWCA startup error: ${error.message}`);
    } else {
      console.error(`ChatWCA startup error: ${redactedErrorDiagnostic(error)}`);
    }
    process.exitCode = 1;
  }
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(entryPoint)
) {
  main();
}
