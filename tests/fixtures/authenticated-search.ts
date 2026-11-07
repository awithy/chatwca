import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { Server } from "node:net";
import path from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { loadAccountsFile } from "../../src/server/auth/accounts.js";
import type { AuthConfig } from "../../src/server/auth/config.js";
import type { ServerConfig } from "../../src/server/config.js";
import { startChatWcaServer, type ChatWcaStartupOptions } from "../../src/server/index.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { PiRuntimeFactory } from "../../src/server/pi-runtime.js";
import { validateBwrapAndToolchain } from "../../src/server/sandbox/bwrap.js";
import { loadSandboxWorkerArtifact } from "../../src/server/sandbox/probe.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { accountDocument, TEST_PASSWORD_HASH } from "./auth.js";
import { AUTH_STARTUP_ORIGIN, createStartupAuth } from "./auth-startup.js";

/** Disposable supported accounts; password verification is the genuine Argon2 path. */
export function createSearchAuth(root: string): Readonly<AuthConfig> {
  const config = createStartupAuth(root);
  writeFileSync(config.usersFile, JSON.stringify({ ...accountDocument(), users: [...accountDocument().users,
    { id: "member-bob", username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH },
    { id: "empty", username: "empty", role: "user", passwordHash: TEST_PASSWORD_HASH },
  ] }), { mode: 0o600 });
  return config;
}

export interface SearchHttpOptions {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly signal?: AbortSignal;
}

/** Native HTTP preserves proxy Host/Origin (fetch replaces Host with socket authority). */
export async function searchHttp(server: Server, pathname: string, options: SearchHttpOptions = {}): Promise<Response> {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Synthetic listener is not bound");
  return new Promise((resolve, reject) => {
    const operation = request({ hostname: "127.0.0.1", port: address.port, path: pathname,
      method: options.method ?? "GET", headers: { Host: new URL(AUTH_STARTUP_ORIGIN).host,
        Origin: AUTH_STARTUP_ORIGIN, "Content-Type": "application/json", ...options.headers },
      ...(options.signal ? { signal: options.signal } : {}),
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) for (const item of value) headers.append(key, item);
          else if (value !== undefined) headers.set(key, value);
        }
        resolve(new Response(response.statusCode === 204 ? null : Buffer.concat(chunks).toString("utf8"),
          { status: response.statusCode ?? 500, headers }));
      });
    });
    operation.once("error", reject);
    operation.end(options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)));
  });
}

export async function loginSearch(server: Server, username = "admin"): Promise<Readonly<Record<string, string>>> {
  const response = await searchHttp(server, "/api/auth/login", { method: "POST", body: { username, password: "test-password" } });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  const body = await response.json() as { csrfToken?: string };
  if (response.status !== 200 || !cookie || !body.csrfToken) throw new Error("Synthetic search login failed");
  return Object.freeze({ Host: new URL(AUTH_STARTUP_ORIGIN).host, Origin: AUTH_STARTUP_ORIGIN,
    Cookie: cookie, "X-CSRF-Token": body.csrfToken });
}

/** Real startup, registry/history/SQLite/role graph; never a fake-class cast or auth bypass.
 * Optional sandbox mode uses the unmodified startup artifact validation and functional probe.
 * Model runtime is isolated/in-memory; this fixture performs no paid inference or credential lookup.
 */
export async function startAuthenticatedSearch(config: Readonly<ServerConfig>, options: {
  readonly auth?: Readonly<AuthConfig>;
  readonly createSearchService?: ChatWcaStartupOptions["createSearchService"];
  readonly uuid?: () => string;
} = {}) {
  const root = path.dirname(config.dataDir);
  const auth = options.auth ?? createSearchAuth(root);
  const accounts = (await loadAccountsFile(auth.usersFile)).directory;
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null,
    modelsStorePath: path.join(root, "synthetic-models.json"), refreshOnCreate: false });
  let workspaces!: WorkspaceRepository;
  let memberships!: MembershipRepository;
  let runtimeFactory!: PiRuntimeFactory;
  const server = await startChatWcaServer({ loadConfiguration: () => config, loadAuthConfiguration: () => auth,
    createWorkspaceRepository: (connection, loaded) => {
      memberships = new MembershipRepository(connection, accounts);
      workspaces = new WorkspaceRepository(connection, { ...(options.uuid ? { uuid: options.uuid } : {}),
        policy: { mode: loaded.sandbox.mode, workspaceRoots: loaded.sandbox.workspaceRoots,
          dataDirectory: loaded.dataDir, piAgentDirectory: config.piCodingAgentDir ?? path.join(root, "agent"),
          readOnlyMounts: loaded.sandbox.readOnlyMounts.map((mount) => mount.source),
          ...(loaded.authFileProtection ? { authFileProtection: loaded.authFileProtection } : {}),
        }, searchMode: loaded.search.mode });
      return workspaces;
    },
    createRuntimeFactory: async (loaded, search) => {
      const agentDir = config.piCodingAgentDir ?? path.join(root, "agent");
      runtimeFactory = await PiRuntimeFactory.create({ modelRuntime: runtime, strictModelRuntime: runtime, agentDir,
        ...(search ? { search } : {}),
        ...(loaded.sandbox.mode === "disabled" ? {} : { sandbox: { config: loaded.sandbox,
          host: validateBwrapAndToolchain(loaded.sandbox), worker: await loadSandboxWorkerArtifact(),
          hiddenPaths: [loaded.dataDir, agentDir, ...(loaded.authFileProtection?.paths() ?? [])],
        } }),
      });
      return runtimeFactory;
    },
    ...(options.createSearchService ? { createSearchService: options.createSearchService } : {}),
    listen: async (created) => { await new Promise<void>((resolve) => created.httpServer.listen(0, "127.0.0.1", resolve)); },
  });
  try {
    const work = path.join(root, "work"); mkdirSync(work, { recursive: true });
    const headers = await loginSearch(server.httpServer);
    const http = (pathname: string, request: SearchHttpOptions = {}) => searchHttp(server.httpServer, pathname,
      { ...request, headers: { ...headers, ...request.headers } });
    return { server, workspaces, memberships, runtimeFactory, headers, work, http,
      login: (username: string) => loginSearch(server.httpServer, username) };
  } catch (error) { await server.shutdown(); throw error; }
}
