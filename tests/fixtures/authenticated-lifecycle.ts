import path from "node:path";

import NodeWebSocket from "ws";

import { loadAccountsFile } from "../../src/server/auth/accounts.js";
import { LoginVerifier } from "../../src/server/auth/login.js";
import { SessionService } from "../../src/server/auth/sessions.js";
import { loadConfig } from "../../src/server/config.js";
import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { openDatabase } from "../../src/server/database.js";
import { createChatWcaServer } from "../../src/server/index.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import type { PiRuntimeFactoryPort } from "../../src/server/pi-runtime.js";
import { SessionHistory } from "../../src/server/session-history.js";
import { WorkspaceRepository, type RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import type { ClientCommand, ServerMessage, UiImage } from "../../src/shared/protocol.js";
import { createStartupAuth, loginStartupAdmin } from "./auth-startup.js";
import { waitUntil, type Cleanup } from "./authenticated-transport.js";

type CommandInput<T = ClientCommand> = T extends ClientCommand ? Omit<T, "requestId"> : never;

/** Admin-only unrestricted native lifecycle regression: real SQLite/security/HTTP/WS,
 * original caller-owned Pi factory and faux model. This does not exercise a sandbox. */
export async function authenticatedLifecycle(
  cleanups: Cleanup[], factory: PiRuntimeFactoryPort, sessionDir: string,
  options: { readonly maxLiveConversations?: number; readonly now?: () => number } = {},
) {
  const root = path.dirname(sessionDir);
  const config = loadConfig({ CHATWCA_DATA_DIR: path.join(root, "data"),
    CHATWCA_SANDBOX_MODE: "disabled", CHATWCA_SHUTDOWN_GRACE_MS: "100" }, root);
  const authConfig = createStartupAuth(root);
  const accounts = (await loadAccountsFile(authConfig.usersFile)).directory;
  const database = openDatabase(config.dataDir);
  cleanups.push(() => database.close());
  const sessions = new SessionService(accounts);
  cleanups.push(() => sessions.dispose());
  const memberships = new MembershipRepository(database.connection, accounts);
  const workspaces = new WorkspaceRepository(database.connection, { policy: {
    mode: "disabled", workspaceRoots: [], dataDirectory: config.dataDir,
    piAgentDirectory: path.join(root, "agent"), readOnlyMounts: [],
  } });
  if (workspaces.list().length === 0) {
    for (const name of ["workspace-a", "workspace-b"]) {
      workspaces.create({ name, path: path.join(root, name), sessionStorage: "pi-default", securityProfile: "unrestricted" });
    }
  }
  let registry: ConversationRegistry;
  const history = new SessionHistory({ sessionDir, getLiveStatus: (identity) => {
    const record = registry.getBySessionFile(identity.sessionFile);
    return record === undefined ? undefined : { workspaceId: record.workspaceId, status: record.status };
  } });
  registry = new ConversationRegistry({ runtimeFactory: factory, ...options,
    refreshHistory: (workspaceId) => history.refresh(workspaces.requireAvailable(workspaceId)).then(() => undefined),
  });
  cleanups.push(() => registry.dispose());
  const server = createChatWcaServer(config, "authenticated-native-lifecycle", {
    registry, history, workspaces, images: registry, shutdown: registry,
    security: { config: authConfig, accounts, sessions, memberships, login: await LoginVerifier.create(accounts) },
  });
  cleanups.push(() => server.shutdown());
  await new Promise<void>((resolve, reject) => {
    server.httpServer.once("error", reject);
    server.httpServer.listen(0, "127.0.0.1", () => { server.httpServer.off("error", reject); resolve(); });
  });
  const address = server.httpServer.address();
  if (address === null || typeof address === "string") throw new Error("Lifecycle server is not listening");
  const socketUrl = `ws://127.0.0.1:${address.port}/ws`;
  const headers = await loginStartupAdmin(server.httpServer);
  const socket = new NodeWebSocket(socketUrl, { headers });
  cleanups.push(() => socket.terminate());
  const messages: ServerMessage[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(data.toString()) as ServerMessage));
  await waitUntil(() => messages.some((message) => message.type === "ready"));
  let sequence = 0;
  const command = async (input: CommandInput): Promise<ServerMessage> => {
    const requestId = `lifecycle-command-${++sequence}`;
    socket.send(JSON.stringify({ ...input, requestId }));
    // Shared access/list/history/events are not completions of this request.
    await waitUntil(() => messages.some((message) => "requestId" in message && message.requestId === requestId));
    const response = messages.find((message) => "requestId" in message && message.requestId === requestId);
    if (response === undefined) throw new Error("Missing exactly correlated lifecycle response");
    return response;
  };
  const create = async (workspace: RuntimeWorkspacePolicy) => {
    const response = await command({ type: "conversation.create", workspaceId: workspace.workspaceId });
    if (response.type !== "state") throw new Error(`Lifecycle create failed: ${JSON.stringify(response)}`);
    const record = registry.get(response.conversation.id);
    if (record === undefined) throw new Error("Guarded create did not register a runtime");
    return record;
  };
  const prompt = async (conversationId: string, text: string, images: readonly UiImage[], mode?: "steer" | "followUp") => {
    const response = await command({ type: mode === "steer" ? "prompt.steer" : mode === "followUp" ? "prompt.followUp" : "prompt.submit",
      conversationId, text, images: [...images] });
    if (response.type !== "ack") throw new Error(`Lifecycle prompt failed: ${JSON.stringify(response)}`);
  };
  return { registry, history, workspaces, server, headers, socketUrl, socket, messages, command, create, prompt };
}

/** A real ws transport with a typed DOM surface for the actual browser client.
 * No fake socket/port or assertion cast conceals interface diagnostics. */
export class AuthenticatedLifecycleSocket extends EventTarget implements WebSocket {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  readonly #socket: NodeWebSocket;
  constructor(url: string, headers: Readonly<Record<string, string>>) {
    super();
    this.#socket = new NodeWebSocket(url, { headers });
    this.#socket.on("open", () => {
      const event = new Event("open"); this.dispatchEvent(event); this.onopen?.call(this, event);
    });
    this.#socket.on("message", (data) => {
      const event = new MessageEvent<string>("message", { data: data.toString() });
      this.dispatchEvent(event); this.onmessage?.call(this, event);
    });
    this.#socket.on("close", (code, reason) => {
      // Node 22 has Event/MessageEvent but no global CloseEvent constructor.
      const event: CloseEvent = Object.assign(new Event("close"), { code, reason: reason.toString(), wasClean: code === 1000 });
      this.dispatchEvent(event); this.onclose?.call(this, event);
    });
    this.#socket.on("error", () => {
      const event = new Event("error"); this.dispatchEvent(event); this.onerror?.call(this, event);
    });
  }
  get bufferedAmount() { return this.#socket.bufferedAmount; }
  get extensions() { return this.#socket.extensions; }
  get protocol() { return this.#socket.protocol; }
  get readyState() { return this.#socket.readyState; }
  get url() { return this.#socket.url; }
  close(code?: number, reason?: string) { this.#socket.close(code, reason); }
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (data instanceof Blob) {
      void data.arrayBuffer().then((bytes) => this.#socket.send(bytes));
    } else this.#socket.send(data);
  }
}
