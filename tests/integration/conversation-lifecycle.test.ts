import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxProviderHandle,
} from "@earendil-works/pi-ai/providers/faux";
import {
  ModelRuntime,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import NodeWebSocket from "ws";

import type {
  ConversationRecord,
  ConversationRegistryEvent,
} from "../../src/server/conversation-registry.js";
import {
  PiRuntimeFactory,
  type PiRuntimeFactoryPort,
} from "../../src/server/pi-runtime.js";
import type { RuntimeWorkspacePolicy } from "../../src/server/workspace-repository.js";
import type { SessionHistoryWorkspace } from "../../src/server/session-history.js";
import { AUTHOR_CUSTOM_TYPE } from "../../src/server/message-attribution.js";
import {
  authenticatedLifecycle,
  AuthenticatedLifecycleSocket,
} from "../fixtures/authenticated-lifecycle.js";
import type { Cleanup } from "../fixtures/authenticated-transport.js";
import { ERROR_CODES } from "../../src/shared/errors.js";
import type {
  NormalizedMessage,
  ServerMessage,
} from "../../src/shared/protocol.js";
import { ChatSocketClient } from "../../src/web/src/api/client.js";

interface IsolatedPi {
  readonly cwd: string;
  readonly secondCwd: string;
  readonly sessionDir: string;
  readonly factory: PiRuntimeFactory;
  readonly faux: FauxProviderHandle;
}

// Cache genuine repository-resolved policies so external directory removal can
// still exercise native history/open failure paths with the original identity.
const workspacePolicies = new Map<string, RuntimeWorkspacePolicy & SessionHistoryWorkspace>();
function historyWorkspace(cwd: string) {
  const workspace = workspacePolicies.get(cwd);
  if (workspace === undefined) throw new Error("Workspace was not registered in real SQLite");
  return workspace;
}

const temporaryRoots: string[] = [];
const cleanups: Cleanup[] = [];
const clients: ChatSocketClient[] = [];
const adminAuthor = { kind: "user", userId: "operator", username: "admin" } as const;

async function isolatedPi(tokensPerSecond = 10_000): Promise<IsolatedPi> {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-lifecycle-integration-"));
  temporaryRoots.push(root);
  const cwd = path.join(root, "workspace-a");
  const secondCwd = path.join(root, "workspace-b");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  await Promise.all([
    mkdir(cwd),
    mkdir(secondCwd),
    mkdir(agentDir),
    mkdir(sessionDir),
  ]);

  const faux = fauxProvider({
    tokensPerSecond,
    // Fixed chunk sizes keep event counts and timing deterministic.
    tokenSize: { min: 4, max: 4 },
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: path.join(root, "models-store.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);

  const factory = await PiRuntimeFactory.create({
    modelRuntime,
    agentDir,
    sessionDir,
    serviceOptions: () => ({
      settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
    }),
    sessionOptions: () => ({ model: faux.getModel(), noTools: "all" }),
  });

  return { cwd, secondCwd, sessionDir, factory, faux };
}

async function createServices(
  factory: PiRuntimeFactoryPort,
  sessionDir: string,
  options: {
    readonly maxLiveConversations?: number;
    readonly now?: () => number;
  } = {},
) {
  const services = await authenticatedLifecycle(cleanups, factory, sessionDir, options);
  for (const workspace of services.workspaces.list()) {
    workspacePolicies.set(workspace.path, {
      ...services.workspaces.requireAvailable(workspace.id),
      ...await services.workspaces.requireUsable(workspace.id),
    });
  }
  return services;
}

function textOf(message: NormalizedMessage): string {
  return message.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
}

async function expectNativeAuthors(state: { readonly sessionFile: string; readonly messages: readonly NormalizedMessage[] }): Promise<void> {
  const entries: unknown[] = (await readFile(state.sessionFile, "utf8")).trim().split("\n").map((line): unknown => JSON.parse(line));
  const metadata = entries.flatMap((entry) => typeof entry === "object" && entry !== null &&
    "type" in entry && entry.type === "custom" && "customType" in entry && entry.customType === AUTHOR_CUSTOM_TYPE && "data" in entry ? [entry.data] : []);
  const users = state.messages.filter((message) => message.role === "user");
  expect(metadata).toHaveLength(users.length);
  for (const user of users) {
    expect(user.author).toEqual(adminAuthor);
    expect(metadata).toContainEqual({ version: 1, targetEntryId: user.entryId, author: adminAuthor,
      submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/u) });
  }
  const submissions = metadata.flatMap((data) => typeof data === "object" && data !== null && "submissionId" in data ? [data.submissionId] : []);
  expect(new Set(submissions).size).toBe(users.length);
}

async function waitForIdle(record: ConversationRecord): Promise<void> {
  await vi.waitFor(
    () => {
      expect(record.status).toBe("idle");
      expect(record.session.isStreaming).toBe(false);
    },
    { timeout: 5_000 },
  );
}

function nextSocketMessage(
  socket: NodeWebSocket,
  matches: (message: ServerMessage) => boolean,
): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timeout);
      socket.off("message", receive);
      socket.off("error", fail);
    };
    const fail = (error: Error) => { finish(); reject(error); };
    const timeout = setTimeout(() => fail(new Error("Missing lifecycle frame")), 5_000);
    const receive = (data: NodeWebSocket.RawData) => {
      try {
        const message = JSON.parse(data.toString()) as ServerMessage;
        if (matches(message)) {
          finish();
          resolve(message);
        }
      } catch (error) {
        finish();
        reject(error);
      }
    };
    socket.on("message", receive);
    socket.once("error", fail);
  });
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  workspacePolicies.clear();
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { recursive: true, force: true }),
    ),
  );
});

describe("complete conversation lifecycle integration", () => {
  it("creates, prompts, persists, disposes, reopens, and guardedly deletes a Pi session", async () => {
    const { cwd, sessionDir, factory, faux } = await isolatedPi();
    let providerContext: unknown;
    faux.setResponses([(context) => {
      providerContext = context;
      return fauxAssistantMessage("Persisted deterministic response");
    }]);
    const firstServices = await createServices(factory, sessionDir);

    const created = await firstServices.create(historyWorkspace(cwd));
    const initial = await firstServices.registry.getState(created.id);
    expect(initial).toMatchObject({ durable: false, messages: [] });

    await firstServices.prompt(created.id, "Persist this conversation", []);
    await waitForIdle(created);
    const persisted = await firstServices.registry.getState(created.id);
    expect(persisted).toMatchObject({
      durable: true,
      title: "Persist this conversation",
      messages: [
        { role: "user", forkEligible: true, author: adminAuthor },
        { role: "assistant", stopReason: "stop" },
      ],
    });
    expect(persisted.messages.map(textOf)).toEqual([
      "Persist this conversation",
      "Persisted deterministic response",
    ]);
    expect(persisted.contextUsage).toEqual({
      tokens: expect.any(Number),
      contextWindow: expect.any(Number),
      percent: expect.any(Number),
    });
    expect(existsSync(persisted.sessionFile)).toBe(true);
    await expectNativeAuthors(persisted);
    expect(JSON.stringify(providerContext)).not.toContain(AUTHOR_CUSTOM_TYPE);
    expect(JSON.stringify(providerContext)).not.toContain("submissionId");
    expect(JSON.stringify(providerContext)).not.toContain("targetEntryId");

    await expect(firstServices.command({ type: "conversation.rename", conversationId: created.id,
      title: "Persistent custom title" })).resolves.toMatchObject({ type: "state", conversation: { title: "Persistent custom title" } });

    await expect(
      firstServices.history.delete(historyWorkspace(cwd), created.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.LIVE_SESSION_DELETE });

    const entryIds = persisted.messages.map(({ entryId }) => entryId);
    await firstServices.server.shutdown();
    expect(created.runtime.disposed).toBe(true);

    const secondServices = await createServices(factory, sessionDir);
    const listed = await secondServices.history.list(historyWorkspace(cwd));
    expect(listed).toContainEqual(
      expect.objectContaining({
        id: created.id,
        sessionFile: persisted.sessionFile,
        title: "Persistent custom title",
        status: "closed",
        runnable: true,
        // Native listing includes the attribution entry in its message count.
        messageCount: 3,
      }),
    );

    const openResponse = await secondServices.command({ type: "conversation.open", workspaceId: created.workspaceId, conversationId: created.id });
    expect(openResponse.type).toBe("state");
    const reopened = secondServices.registry.get(created.id);
    if (reopened === undefined) throw new Error("Guarded open did not register the runtime");
    const recovered = await secondServices.registry.getState(reopened.id);
    expect(recovered.messages.filter((message) => message.role === "user")).toMatchObject([{ author: adminAuthor }]);
    expect(recovered.id).toBe(created.id);
    expect(recovered.workspaceId).toBe(created.workspaceId);
    expect(recovered.workspaceId).not.toBe(cwd);
    expect(recovered.title).toBe("Persistent custom title");
    expect(recovered.messages.map(({ entryId }) => entryId)).toEqual(entryIds);
    expect(recovered.messages.map(textOf)).toEqual(persisted.messages.map(textOf));
    await expectNativeAuthors(recovered);

    await expect(
      secondServices.history.delete(historyWorkspace(cwd), reopened.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.LIVE_SESSION_DELETE });
    await expect(secondServices.command({ type: "conversation.close", conversationId: reopened.id })).resolves.toMatchObject({ type: "ack" });
    await expect(secondServices.command({ type: "conversation.delete", workspaceId: reopened.workspaceId, conversationId: reopened.id })).resolves.toMatchObject({ type: "ack", command: "conversation.delete" });
    await expect(secondServices.history.list(historyWorkspace(cwd))).resolves.toEqual([]);
    expect(existsSync(persisted.sessionFile)).toBe(false);
  });

  it("isolates real Pi listing, fresh resolution, and deletion across workspaces", async () => {
    const { cwd, secondCwd, sessionDir, factory, faux } = await isolatedPi();
    faux.setResponses([
      fauxAssistantMessage("Workspace A response"),
      fauxAssistantMessage("Workspace B response"),
    ]);
    const { history, create, prompt, command } = await createServices(factory, sessionDir);

    const first = await create(historyWorkspace(cwd));
    await prompt(first.id, "Workspace A prompt", []);
    await waitForIdle(first);
    const firstFile = first.sessionFile;
    await expect(command({ type: "conversation.close", conversationId: first.id })).resolves.toMatchObject({ type: "ack" });

    const second = await create(historyWorkspace(secondCwd));
    await prompt(second.id, "Workspace B prompt", []);
    await waitForIdle(second);
    const secondFile = second.sessionFile;
    await expect(command({ type: "conversation.close", conversationId: second.id })).resolves.toMatchObject({ type: "ack" });

    await expect(history.list(historyWorkspace(cwd))).resolves.toMatchObject([
      { id: first.id, workspaceId: first.workspaceId, cwd },
    ]);
    await expect(history.list(historyWorkspace(secondCwd))).resolves.toMatchObject([
      { id: second.id, workspaceId: second.workspaceId, cwd: secondCwd },
    ]);
    await expect(command({ type: "conversation.open", workspaceId: first.workspaceId, conversationId: second.id })).resolves.toMatchObject({ type: "error" });
    await expect(command({ type: "conversation.delete", workspaceId: first.workspaceId, conversationId: second.id })).resolves.toMatchObject({ type: "error" });
    await expect(
      history.resolve(historyWorkspace(cwd), second.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.SESSION_NOT_LISTED });
    await expect(
      history.resolve(historyWorkspace(secondCwd), first.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.SESSION_NOT_LISTED });
    await expect(
      history.delete(historyWorkspace(cwd), second.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.SESSION_NOT_LISTED });
    expect(existsSync(firstFile)).toBe(true);
    expect(existsSync(secondFile)).toBe(true);
  });

  it("keeps a fresh conversation's WebSocket revisions contiguous while its first response streams", async () => {
    const { cwd, sessionDir, factory, faux } = await isolatedPi(40);
    faux.setResponses([
      fauxAssistantMessage("Incremental first response. ".repeat(12)),
    ]);
    const services = await createServices(factory, sessionDir);
    const record = await services.create(historyWorkspace(cwd));
    const socket = new NodeWebSocket(services.socketUrl, { headers: services.headers });
    cleanups.push(() => socket.terminate());
    await expect(nextSocketMessage(socket, (message) => message.type === "ready")).resolves.toMatchObject({ type: "ready" });

    const stateResponse = nextSocketMessage(socket, (message) => "requestId" in message && message.requestId === "initial-state");
    socket.send(JSON.stringify({
      type: "conversation.state",
      requestId: "initial-state",
      conversationId: record.id,
    }));
    await expect(stateResponse).resolves.toMatchObject({
      type: "state", requestId: "initial-state",
      conversation: { id: record.id, revision: 0 },
    });

    const received: ServerMessage[] = [];
    const firstRun = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for the first streamed response")),
        5_000,
      );
      socket.on("message", (data) => {
        try {
          const message = JSON.parse(data.toString()) as ServerMessage;
          received.push(message);
          if (
            message.type === "conversation.status" &&
            message.conversationId === record.id &&
            message.payload.status === "idle"
          ) {
            clearTimeout(timeout);
            resolve();
          }
        } catch (error) {
          clearTimeout(timeout);
          reject(error);
        }
      });
    });
    const promptResponse = nextSocketMessage(socket, (message) => "requestId" in message && message.requestId === "first-prompt");
    socket.send(JSON.stringify({
      type: "prompt.submit",
      requestId: "first-prompt",
      conversationId: record.id,
      text: "First prompt title",
      images: [],
    }));
    await expect(promptResponse).resolves.toMatchObject({ type: "ack", requestId: "first-prompt", command: "prompt.submit" });
    await firstRun;

    const events = received.filter(
      (message): message is Extract<ServerMessage, { conversationId: string }> =>
        "conversationId" in message && message.conversationId === record.id,
    );
    const lastEvent = events.at(-1);
    if (lastEvent === undefined) throw new Error("No streamed conversation events received");
    expect(events.map(({ revision }) => revision)).toEqual(
      Array.from({ length: lastEvent.revision }, (_, index) => index + 1),
    );
    const metadataIndex = events.findIndex(
      (event) => event.type === "conversation.metadata" &&
        event.payload.title === "First prompt title",
    );
    const assistantStartIndex = events.findIndex(
      (event) => event.type === "message.started" &&
        event.payload.message.role === "assistant",
    );
    const assistantCompleteIndex = events.findIndex(
      (event) => event.type === "message.completed" &&
        event.payload.message.role === "assistant",
    );
    expect(events.filter((event) => event.type === "message.completed" && event.payload.message.role === "user")).toMatchObject([
      { payload: { message: { author: adminAuthor } } },
    ]);
    expect(metadataIndex).toBeGreaterThanOrEqual(0);
    expect(assistantStartIndex).toBeGreaterThan(metadataIndex);
    expect(assistantCompleteIndex).toBeGreaterThan(assistantStartIndex);
    expect(events.slice(assistantStartIndex + 1, assistantCompleteIndex)).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "message.delta" })]),
    );
    socket.close();
  });

  it("runs independent conversations concurrently while switching away from a background stream", async () => {
    const { cwd, secondCwd, sessionDir, factory, faux } = await isolatedPi();
    let releaseFirst: (() => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    faux.setResponses([
      async () => {
        await firstGate;
        return fauxAssistantMessage("First background result");
      },
      async () => {
        await secondGate;
        return fauxAssistantMessage("Second foreground result");
      },
    ]);
    const { registry, create, prompt } = await createServices(factory, sessionDir);
    const first = await create(historyWorkspace(cwd));
    const second = await create(historyWorkspace(secondCwd));

    await prompt(first.id, "Run in the background", []);
    await vi.waitFor(() => {
      expect(first.status).toBe("streaming");
      // No assistant response yet: the user message already made the session durable.
      // Inspect the event-updated record before getState() can reconcile disk state.
      expect(first.durable).toBe(true);
      expect(existsSync(first.sessionFile)).toBe(true);
    });
    await prompt(second.id, "Run in the foreground", []);
    await vi.waitFor(() => expect(second.status).toBe("streaming"));

    // Equivalent to switching selection: asking for the second authoritative
    // state must not pause or replace the first conversation's writer.
    await expect(registry.getState(second.id)).resolves.toMatchObject({
      id: second.id,
      cwd: secondCwd,
      status: "streaming",
    });
    expect(first.status).toBe("streaming");
    expect(first.session).not.toBe(second.session);
    expect(first.sessionFile).not.toBe(second.sessionFile);

    releaseSecond?.();
    await waitForIdle(second);
    expect(first.status).toBe("streaming");
    const secondState = await registry.getState(second.id);
    expect(secondState.messages.map(textOf)).toEqual([
      "Run in the foreground",
      "Second foreground result",
    ]);
    expect(
      first.session.sessionManager
        .getBranch()
        .filter((entry) => entry.type === "message" && entry.message.role !== "system"),
    ).toHaveLength(1);

    releaseFirst?.();
    await waitForIdle(first);
    const firstState = await registry.getState(first.id);
    expect(firstState.messages.map(textOf)).toEqual([
      "Run in the background",
      "First background result",
    ]);
    expect(faux.state.callCount).toBe(2);
  });

  it("delivers real Pi steering and follow-up queues in deterministic order", async () => {
    const { cwd, sessionDir, factory, faux } = await isolatedPi();
    let releaseInitial: (() => void) | undefined;
    const initialGate = new Promise<void>((resolve) => {
      releaseInitial = resolve;
    });
    faux.setResponses([
      async () => {
        await initialGate;
        return fauxAssistantMessage("Initial answer");
      },
      fauxAssistantMessage("Answer after steering"),
      fauxAssistantMessage("Answer after follow-up"),
    ]);
    const { registry, create, prompt } = await createServices(factory, sessionDir);
    const record = await create(historyWorkspace(cwd));
    const queueEvents: Extract<ConversationRegistryEvent, { type: "conversation.event" }>[] = [];
    registry.subscribe((event) => {
      if (
        event.type === "conversation.event" &&
        event.event.type === "conversation.queue"
      ) {
        queueEvents.push(event);
      }
    });

    await prompt(record.id, "Initial prompt", []);
    await vi.waitFor(() => expect(record.status).toBe("streaming"));
    await prompt(record.id, "Steer this run", [], "steer");
    await prompt(record.id, "Then follow up", [], "followUp");

    const queued = await registry.getState(record.id);
    expect(queued.queue).toEqual({
      steering: [{ text: "Steer this run", imageCount: 0, author: adminAuthor }],
      followUp: [{ text: "Then follow up", imageCount: 0, author: adminAuthor }],
    });
    expect(queueEvents.map(({ event }) => event.payload)).toContainEqual({
      steering: [{ text: "Steer this run", imageCount: 0, author: adminAuthor }],
      followUp: [{ text: "Then follow up", imageCount: 0, author: adminAuthor }],
    });

    releaseInitial?.();
    await vi.waitFor(() => expect(faux.state.callCount).toBe(3), {
      timeout: 5_000,
    });
    await waitForIdle(record);
    const completed = await registry.getState(record.id);
    expect(completed.queue).toEqual({ steering: [], followUp: [] });
    await expectNativeAuthors(completed);
    expect(completed.messages.filter((message) => message.role === "user")).toMatchObject([
      { author: adminAuthor }, { author: adminAuthor }, { author: adminAuthor },
    ]);
    expect(new Set(completed.messages.map(({ entryId }) => entryId)).size).toBe(completed.messages.length);
    expect(completed.messages.map(textOf)).toEqual([
      "Initial prompt",
      "Initial answer",
      "Steer this run",
      "Answer after steering",
      "Then follow up",
      "Answer after follow-up",
    ]);
    expect(queueEvents.at(-1)?.event.payload).toEqual({
      steering: [],
      followUp: [],
    });
  });

  it("reconciles aborts and accepted model failures through persisted state", async () => {
    const { cwd, sessionDir, factory, faux } = await isolatedPi(40);
    faux.setResponses([
      fauxAssistantMessage("A response long enough to still be streaming. ".repeat(40)),
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "private fake provider failure detail",
      }),
    ]);
    const { registry, create, prompt, command } = await createServices(factory, sessionDir);
    const record = await create(historyWorkspace(cwd));
    const statuses: string[] = [];
    registry.subscribe((event) => {
      if (
        event.type === "conversation.event" &&
        event.event.type === "conversation.status"
      ) {
        statuses.push(event.event.payload.status);
      }
    });

    await prompt(record.id, "Abort this response", []);
    await vi.waitFor(() => {
      expect(record.status).toBe("streaming");
      expect(
        record.session.sessionManager
          .getBranch()
          .filter((entry) => entry.type === "message" && entry.message.role !== "system"),
      ).toHaveLength(1);
    });
    await expect(command({ type: "conversation.abort", conversationId: record.id })).resolves.toMatchObject({ type: "ack" });
    await waitForIdle(record);
    const aborted = await registry.getState(record.id);
    expect(aborted.messages.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "aborted",
    });
    expect(statuses).toContain("aborting");
    expect(statuses.at(-1)).toBe("idle");

    await prompt(record.id, "Produce a model failure", []);
    await waitForIdle(record);
    const failed = await registry.getState(record.id);
    expect(failed.status).toBe("idle");
    expect(failed.messages.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "error",
      error: {
        code: ERROR_CODES.MODEL_FAILED,
        message: "The model failed while processing the prompt.",
      },
    });
    await expectNativeAuthors(failed);
    expect(JSON.stringify(failed)).not.toContain("private fake provider failure detail");
    expect(existsSync(failed.sessionFile)).toBe(true);
  });

  it("reconnects during a real background stream and replaces missed events from a snapshot", async () => {
    const { cwd, sessionDir, factory, faux } = await isolatedPi();
    faux.setResponses([fauxAssistantMessage("Baseline response")]);
    const services = await createServices(factory, sessionDir);
    const record = await services.create(historyWorkspace(cwd));
    await services.prompt(record.id, "Baseline prompt", []);
    await waitForIdle(record);

    let releaseBackground: (() => void) | undefined;
    const backgroundGate = new Promise<void>((resolve) => {
      releaseBackground = resolve;
    });
    faux.appendResponses([
      async () => {
        await backgroundGate;
        return fauxAssistantMessage("Recovered background response");
      },
    ]);

    const server = services.server;
    let request = 0;
    const client = new ChatSocketClient({
      url: services.socketUrl,
      webSocketFactory: (url) => new AuthenticatedLifecycleSocket(url, services.headers),
      initialReconnectDelayMs: 10,
      maxReconnectDelayMs: 20,
      requestId: () => `lifecycle-${String(++request)}`,
    });
    clients.push(client);
    const connectionStates: string[] = [];
    client.subscribe(() => {
      connectionStates.push(client.getState().connection);
    });
    client.connect();
    await vi.waitFor(() => {
      expect(client.getState().connection).toBe("connected");
    });
    await client.selectWorkspace(record.workspaceId);
    expect(client.getState().history.some(({ id }) => id === record.id)).toBe(true);
    await client.send({
      type: "conversation.state",
      conversationId: record.id,
    });
    client.selectConversation(record.id);

    await client.send({
      type: "prompt.submit",
      conversationId: record.id,
      text: "Continue while disconnected",
      images: [],
    });
    await vi.waitFor(() => expect(record.status).toBe("streaming"));

    for (const socket of server.webSocketServer.clients) socket.terminate();
    await vi.waitFor(() => expect(connectionStates).toContain("reconnecting"));
    releaseBackground?.();
    await waitForIdle(record);

    await vi.waitFor(
      () => {
        const state = client.getState();
        expect(state.connection).toBe("connected");
        const recovered = state.conversations[record.id]?.conversation;
        expect(recovered?.status).toBe("idle");
        expect(recovered?.messages.map(textOf)).toEqual([
          "Baseline prompt",
          "Baseline response",
          "Continue while disconnected",
          "Recovered background response",
        ]);
        expect(recovered?.revision).toBe(record.revision);
        expect(state.resyncConversationIds).not.toContain(record.id);
      },
      { timeout: 5_000 },
    );
    // Reconnect restores snapshots only; it must never replay a prompt or a
    // destructive close/delete that could replace the surviving shared writer.
    expect(services.registry.get(record.id)).toBe(record);
    expect(record.runtime.disposed).toBe(false);
    expect(faux.state.callCount).toBe(2);
    await expectNativeAuthors(await services.registry.getState(record.id));
  });

  it("evicts the actual idle LRU and rejects capacity when every remaining Pi runtime is active", async () => {
    const { cwd, secondCwd, sessionDir, factory, faux } = await isolatedPi();
    let clock = 1_000;
    const { registry, create, prompt, command } = await createServices(factory, sessionDir, {
      maxLiveConversations: 2,
      now: () => ++clock,
    });

    const first = await create(historyWorkspace(cwd));
    const second = await create(historyWorkspace(secondCwd));
    await registry.getState(first.id);
    const third = await create(historyWorkspace(cwd));

    expect(registry.records).toEqual([first, third]);
    expect(first.runtime.disposed).toBe(false);
    expect(second.runtime.disposed).toBe(true);
    expect(third.runtime.disposed).toBe(false);

    let releaseFirst: (() => void) | undefined;
    let releaseThird: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const thirdGate = new Promise<void>((resolve) => {
      releaseThird = resolve;
    });
    faux.setResponses([
      async () => {
        await firstGate;
        return fauxAssistantMessage("First active result");
      },
      async () => {
        await thirdGate;
        return fauxAssistantMessage("Third active result");
      },
    ]);
    await prompt(first.id, "Keep first active", []);
    await prompt(third.id, "Keep third active", []);
    await vi.waitFor(() => {
      expect(first.status).toBe("streaming");
      expect(third.status).toBe("streaming");
    });

    await expect(command({ type: "conversation.create", workspaceId: second.workspaceId })).resolves.toMatchObject({
      type: "error", code: ERROR_CODES.LIVE_RUNTIME_LIMIT,
    });
    expect(registry.records).toEqual([first, third]);
    expect(first.runtime.disposed).toBe(false);
    expect(third.runtime.disposed).toBe(false);

    releaseFirst?.();
    releaseThird?.();
    await Promise.all([waitForIdle(first), waitForIdle(third)]);
  });

  it("reports missing workspaces and session files using real Pi listings and open paths", async () => {
    const { cwd, secondCwd, sessionDir, factory, faux } = await isolatedPi();
    faux.setResponses([
      fauxAssistantMessage("Workspace response"),
      fauxAssistantMessage("Session response"),
    ]);
    const { registry, history, create, prompt, command } = await createServices(factory, sessionDir);

    const missingWorkspace = await create(historyWorkspace(cwd));
    await prompt(missingWorkspace.id, "Stored in removed workspace", []);
    await waitForIdle(missingWorkspace);
    const missingWorkspaceFile = missingWorkspace.sessionFile;
    await expect(command({ type: "conversation.close", conversationId: missingWorkspace.id })).resolves.toMatchObject({ type: "ack" });

    const missingSession = await create(historyWorkspace(secondCwd));
    await prompt(missingSession.id, "Session file will disappear", []);
    await waitForIdle(missingSession);
    const missingSessionFile = missingSession.sessionFile;
    await expect(command({ type: "conversation.close", conversationId: missingSession.id })).resolves.toMatchObject({ type: "ack" });

    await rm(cwd, { recursive: true });
    await expect(history.list(historyWorkspace(cwd))).rejects.toMatchObject({
      code: ERROR_CODES.WORKSPACE_UNAVAILABLE,
    });
    await expect(registry.open(historyWorkspace(cwd), missingWorkspaceFile)).rejects.toMatchObject({
      code: ERROR_CODES.CWD_NOT_FOUND,
    });

    const beforeExternalRemoval = await history.list(historyWorkspace(secondCwd));
    expect(beforeExternalRemoval).toContainEqual(
      expect.objectContaining({
        id: missingSession.id,
        sessionFile: missingSessionFile,
      }),
    );
    await unlink(missingSessionFile);
    await expect(registry.open(historyWorkspace(secondCwd), missingSessionFile)).rejects.toMatchObject({
      code: ERROR_CODES.SESSION_FILE_MISSING,
    });
    await expect(
      history.resolve(historyWorkspace(secondCwd), missingSession.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.SESSION_NOT_LISTED });
    expect(existsSync(missingWorkspaceFile)).toBe(true);
  });
});
