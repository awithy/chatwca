import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Type } from "@sinclair/typebox";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  ModelRuntime,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationRegistry } from "../../src/server/conversation-registry.js";
import { loadManagedNetworkConfig } from "../../src/server/network/config.js";
import {
  PiRuntimeFactory,
  type PiConversationRuntime,
  type PiRuntimeReplacement,
} from "../../src/server/pi-runtime.js";

const temporaryRoots: string[] = [];

const HTTP_TOOL = Object.freeze({
  name: "network_brain_search",
  label: "Network Brain Search",
  description: "Search local infrastructure documentation.",
  method: "POST" as const,
  url: "http://127.0.0.1:53147/v1/search",
  parameters: Type.Object({ query: Type.String() }, { additionalProperties: false }),
  timeoutMs: 1_000,
  maxResponseBytes: 64 * 1024,
});

function policy(
  cwd: string,
  sessionDirectory: string | null = null,
  effectiveHttpTools: readonly typeof HTTP_TOOL[] = [],
) {
  return {
    workspaceId: "workspace-runtime",
    cwd,
    sessionDirectory,
    securityProfile: "unrestricted" as const,
    networkPolicy: null, networkPolicySetId: "default", effectiveNetworkPolicySetId: null, networkPolicySet: null,
    effectiveHttpTools, effectiveConversationTools: [],
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { recursive: true, force: true }),
    ),
  );
});

async function isolatedFactory(options: {
  readonly webSearch?: {
    readonly apiKey: string;
    readonly timeoutMs: number;
    readonly fetch: typeof globalThis.fetch;
  };
  readonly httpTool?: {
    readonly fetch: typeof globalThis.fetch;
    readonly granted?: boolean;
  };
  readonly enableTools?: boolean;
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "chatwca-runtime-"));
  temporaryRoots.push(root);
  const cwd = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(sessionDir)]);

  const faux = fauxProvider({ tokensPerSecond: 10_000 });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: path.join(root, "models-store.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const strictFaux = fauxProvider({ provider: "strict-faux", tokensPerSecond: 10_000 });
  const strictModelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: path.join(root, "strict-models-store.json"),
  });
  strictModelRuntime.registerNativeProvider(strictFaux.provider);

  const serviceCwds: string[] = [];
  const factory = await PiRuntimeFactory.create({
    modelRuntime,
    strictModelRuntime,
    agentDir,
    sessionDir,
    serviceOptions: (runtimeCwd) => {
      serviceCwds.push(runtimeCwd);
      return {
        settingsManager: SettingsManager.inMemory({
          retry: { enabled: false },
        }),
      };
    },
    sessionOptions: () => ({
      model: faux.getModel(),
      ...(options.enableTools === true ? {} : { noTools: "all" as const }),
    }),
    ...(options.webSearch === undefined ? {} : { webSearch: options.webSearch }),
    ...(options.httpTool === undefined ? {} : {
      httpToolOptions: { fetch: options.httpTool.fetch },
    }),
  });

  return { root, cwd, agentDir, sessionDir, factory, faux, strictFaux, serviceCwds };
}

describe("PiRuntimeFactory", () => {
  it("creates and reopens persistent sessions with model capability metadata", async () => {
    const { cwd, factory, faux } = await isolatedFactory();
    faux.setResponses([fauxAssistantMessage("Persisted response")]);

    let runtime: PiConversationRuntime | undefined;
    let reopened: PiConversationRuntime | undefined;
    try {
      runtime = await factory.createPersistent(policy(cwd));
      const initialIdentity = runtime.identity;

      expect(initialIdentity.cwd).toBe(cwd);
      expect(initialIdentity.sessionFile).toContain("sessions");
      expect(existsSync(initialIdentity.sessionFile)).toBe(false);
      expect(runtime.model).toMatchObject({
        provider: "faux",
        id: "faux-1",
        supportsImages: true,
      });
      expect(runtime.supportsImages).toBe(true);
      await expect(factory.listAvailableModels()).resolves.toContainEqual(
        expect.objectContaining({ id: "faux-1", supportsImages: true }),
      );

      await runtime.prompt("Make this session durable.");
      expect(existsSync(initialIdentity.sessionFile)).toBe(true);
      await runtime.dispose();
      runtime = undefined;

      reopened = await factory.openPersistent(policy(cwd), initialIdentity.sessionFile);
      expect(reopened.identity).toEqual(initialIdentity);
      expect(
        reopened.session.sessionManager
          .getBranch()
          .filter((entry) => entry.type === "message" && entry.message.role !== "system"),
      ).toHaveLength(2);
    } finally {
      await runtime?.dispose();
      await reopened?.dispose();
    }
  });

  it("fails closed on missing managed destination-set ownership before Pi construction", async () => {
    const { cwd, factory, serviceCwds } = await isolatedFactory();
    await expect(factory.createPersistent({
      workspaceId: "managed-workspace",
      cwd,
      sessionDirectory: null,
      securityProfile: "workspace-sandboxed",
      networkPolicy: "managed-egress",
      networkPolicySetId: "default",
      effectiveNetworkPolicySetId: "default",
      networkPolicySet: null,
      effectiveHttpTools: [], effectiveConversationTools: [],
    })).rejects.toMatchObject({ code: "network_policy_invalid" });
    expect(serviceCwds).toEqual([]);
  });

  it("rejects a proxy runtime with different compiled policy bytes before sandbox/Pi startup", async () => {
    const base = await isolatedFactory();
    const config = loadManagedNetworkConfig({
      CHATWCA_MANAGED_EGRESS_MODE: "optional",
      CHATWCA_NETWORK_ALLOWED_DOMAINS: '["example.com","other.example"]',
      CHATWCA_NETWORK_ALLOWED_PORTS: "[443]",
      CHATWCA_NETWORK_POLICY_SETS: JSON.stringify([
        { id: "default", label: "Default", allowedDomains: ["example.com"], allowedPorts: [443] },
        { id: "other", label: "Other", allowedDomains: ["other.example"], allowedPorts: [443] },
      ]),
      CHATWCA_NETWORK_HELPER_PATH: "/unused/helper",
    }, "optional");
    const selected = config.policySets.get("default")!;
    const wrong = Object.freeze({ ...config.policySets.get("other")!, id: "default" });
    const close = vi.fn(async () => undefined);
    const startRuntime = vi.fn(async () => ({
      httpSocketPath: "/private/http.sock",
      socksSocketPath: "/private/socks.sock",
      policySetId: "default",
      policySet: wrong,
      subscribeBlocked: () => () => undefined,
      onFatal: () => () => undefined,
      close,
      forceClose: () => undefined,
    }));
    const factory = await PiRuntimeFactory.create({
      modelRuntime: base.factory.modelRuntime,
      strictModelRuntime: base.factory.strictModelRuntime,
      agentDir: base.agentDir,
      sessionDir: base.sessionDir,
      sandbox: {
        config: {} as never,
        host: {} as never,
        worker: {} as never,
        hiddenPaths: [],
        managedNetwork: {
          config,
          helper: {} as never,
          dataDir: path.join(base.root, "network"),
          startRuntime,
        },
      },
    });

    await expect(factory.createPersistent({
      workspaceId: "managed-workspace",
      cwd: base.cwd,
      sessionDirectory: null,
      securityProfile: "workspace-sandboxed",
      networkPolicy: "managed-egress",
      networkPolicySetId: "default",
      effectiveNetworkPolicySetId: "default",
      networkPolicySet: selected,
      effectiveHttpTools: [], effectiveConversationTools: [],
    })).rejects.toMatchObject({ code: "network_policy_invalid" });
    expect(startRuntime).toHaveBeenCalledWith(expect.objectContaining({
      policySetId: "default",
      policySet: selected,
    }));
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    { queries: ["current topic"] },
    { queries: ["current topic"], count: null },
    { queries: ["current topic"], count: 3 },
    { queries: ["current topic", "related topic"], count: 3 },
  ])("adds the parent-owned web_search tool and validates provider arguments (%j)", async (arguments_) => {
    const fetch = vi.fn(async () => Response.json({
      web: {
        results: [{
          title: "Current result",
          url: "https://example.com/current",
          description: "A current snippet",
        }],
      },
    }));
    const { cwd, factory, faux } = await isolatedFactory({
      enableTools: true,
      webSearch: {
        apiKey: "server-secret",
        timeoutMs: 1_000,
        fetch: fetch as typeof globalThis.fetch,
      },
    });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("web_search", arguments_), { stopReason: "toolUse" }),
      fauxAssistantMessage("Search complete"),
    ]);
    const runtime = await factory.createPersistent(policy(cwd));

    try {
      expect(runtime.session.getActiveToolNames()).toContain("web_search");
      const searchTool = runtime.session.agent.state.tools.find((tool) => tool.name === "web_search");
      expect(searchTool).toMatchObject({
        constrainedSampling: { type: "json_schema", strict: "prefer" },
        parameters: { required: ["queries"] },
      });
      expect(searchTool?.parameters).not.toHaveProperty("properties.query");
      await runtime.prompt("Search for the current topic.");
      expect(fetch).toHaveBeenCalledTimes(arguments_.queries.length);
      expect(runtime.session.messages).toContainEqual(expect.objectContaining({
        role: "toolResult",
        toolName: "web_search",
        content: [expect.objectContaining({ text: expect.stringContaining("Current result") })],
      }));
    } finally {
      await runtime.dispose();
    }
  });

  it.each([
    { queries: null }, { queries: "search" }, { queries: false }, { queries: 42 },
    { queries: [null] }, { queries: [42] }, { queries: [false] },
    { query: "legacy" }, { queries: ["search"], query: "ambiguous" },
  ])("rejects malformed raw web_search arguments before SDK coercion or provider IO (%j)", async (arguments_) => {
    const fetch = vi.fn(async () => Response.json({}));
    const { cwd, factory, faux } = await isolatedFactory({
      enableTools: true, webSearch: { apiKey: "synthetic-only", timeoutMs: 1_000, fetch },
    });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("web_search", arguments_), { stopReason: "toolUse" }),
      fauxAssistantMessage("Invalid tool input was rejected"),
    ]);
    const runtime = await factory.createPersistent(policy(cwd));
    try {
      await runtime.prompt("Exercise raw tool argument validation without external IO.");
      expect(fetch).not.toHaveBeenCalled();
      expect(runtime.session.messages).toContainEqual(expect.objectContaining({
        role: "toolResult", toolName: "web_search", isError: true,
        content: [expect.objectContaining({ text: expect.stringContaining("Validation failed") })],
      }));
    } finally { await runtime.dispose(); }
  });

  it("enables only the parent-owned HTTP tools captured in the workspace policy", async () => {
    const fetch = vi.fn(async () => Response.json({
      results: [{ citation: "network.md#router", content: "Router documentation" }],
    }));
    const enabled = await isolatedFactory({
      enableTools: true,
      httpTool: { fetch: fetch as typeof globalThis.fetch },
    });
    enabled.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("network_brain_search", { query: "router" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Local search complete"),
    ]);
    const enabledRuntime = await enabled.factory.createPersistent(policy(enabled.cwd, null, [HTTP_TOOL]));

    const disabled = await isolatedFactory({
      enableTools: true,
      httpTool: { fetch: fetch as typeof globalThis.fetch, granted: false },
    });
    const disabledRuntime = await disabled.factory.createPersistent(policy(disabled.cwd));

    try {
      expect(enabledRuntime.session.getActiveToolNames()).toContain("network_brain_search");
      expect(disabledRuntime.session.getActiveToolNames()).not.toContain("network_brain_search");
      await enabledRuntime.prompt("Search Network Brain for router documentation.");
      expect(fetch).toHaveBeenCalledOnce();
      expect(enabledRuntime.session.messages).toContainEqual(expect.objectContaining({
        role: "toolResult",
        toolName: "network_brain_search",
        content: [expect.objectContaining({ text: expect.stringContaining("Router documentation") })],
      }));
    } finally {
      await Promise.all([enabledRuntime.dispose(), disabledRuntime.dispose()]);
    }
  });

  it("selects the isolated model catalog by effective profile", async () => {
    const { factory } = await isolatedFactory();
    await expect(factory.listAvailableModels("unrestricted")).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ provider: "faux" })]),
    );
    await expect(factory.listAvailableModels("workspace-sandboxed")).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ provider: "strict-faux" })]),
    );
    expect((await factory.listAvailableModels("workspace-sandboxed")).some((model) => model.provider === "faux")).toBe(false);
    expect(factory.modelRuntime).not.toBe(factory.strictModelRuntime);
  });

  it("uses a workspace-local session directory without creating ignore files", async () => {
    const { cwd, factory } = await isolatedFactory();
    const localSessionDirectory = path.join(cwd, ".chatwca", "sessions");
    const runtime = await factory.createPersistent(policy(cwd, localSessionDirectory));

    try {
      expect(path.dirname(runtime.identity.sessionFile)).toBe(localSessionDirectory);
      expect(existsSync(localSessionDirectory)).toBe(true);
      expect(existsSync(path.join(cwd, ".gitignore"))).toBe(false);
      expect(existsSync(path.join(cwd, ".chatwca", ".gitignore"))).toBe(false);
      expect(existsSync(path.join(localSessionDirectory, ".gitignore"))).toBe(false);
    } finally {
      await runtime.dispose();
    }
  });

  it("validates image prompts and persists Pi image content for reopening", async () => {
    const { cwd, factory, faux } = await isolatedFactory();
    faux.setResponses([fauxAssistantMessage("I received the image")]);
    const registry = new ConversationRegistry({
      runtimeFactory: factory,
      imageLimits: {
        maxImages: 1,
        maxImageBytes: 128,
        maxTotalImageBytes: 128,
      },
    });
    let reopened: PiConversationRuntime | undefined;

    try {
      const record = await registry.create(policy(cwd));
      const identity = record.runtime.identity;
      // A complete 1x1 RGBA PNG: Pi now decodes images before persisting them.
      const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
      await registry.prompt(record.id, "Describe this image", [
        { mimeType: "image/png", encoding: "base64", data },
      ]);
      await vi.waitFor(() => {
        expect(record.status).toBe("idle");
        expect(record.durable).toBe(true);
      });

      await registry.dispose();
      reopened = await factory.openPersistent(policy(cwd), identity.sessionFile);
      const userEntry = reopened.session.sessionManager
        .getBranch()
        .find(
          (entry) => entry.type === "message" && entry.message.role === "user",
        );
      expect(userEntry).toMatchObject({
        message: {
          content: [
            { type: "text", text: "Describe this image" },
            { type: "image", mimeType: "image/png", data },
          ],
        },
      });
    } finally {
      await registry.dispose();
      await reopened?.dispose();
    }
  });

  it("creates and promotes a fork without mutating the live source", async () => {
    const { cwd, factory, faux } = await isolatedFactory();
    faux.setResponses([
      fauxAssistantMessage("First response"),
      fauxAssistantMessage("Second response"),
    ]);
    const registry = new ConversationRegistry({
      runtimeFactory: factory,
      maxLiveConversations: 2,
    });

    try {
      const source = await registry.create(policy(cwd));
      await registry.prompt(source.id, "Keep this earlier turn.", []);
      await vi.waitFor(() => {
        expect(source.status).toBe("idle");
        expect(source.session.isStreaming).toBe(false);
      });
      await registry.prompt(source.id, "Copy this prompt into the editor.", []);
      await vi.waitFor(() => {
        expect(source.status).toBe("idle");
        expect(source.session.isStreaming).toBe(false);
        expect(
          source.session.sessionManager
            .getBranch()
            .filter((entry) => entry.type === "message" && entry.message.role !== "system"),
        ).toHaveLength(4);
      });

      const sourceRuntime = source.runtime;
      const sourceSession = source.session;
      const sourceIdentity = source.runtime.identity;
      const sourceRevision = source.revision;
      const sourceBranchIds = source.session.sessionManager
        .getBranch()
        .map((entry) => entry.id);
      const sourceBytes = await readFile(sourceIdentity.sessionFile);
      const target = source.session.sessionManager
        .getBranch()
        .filter(
          (entry) => entry.type === "message" && entry.message.role === "user",
        )[1];
      expect(target).toBeDefined();

      const result = await registry.fork(source.id, target!.id, policy(cwd));

      expect(result.editorText).toBe("Copy this prompt into the editor.");
      expect(result.conversation).toMatchObject({
        cwd,
        status: "idle",
        durable: true,
        model: {
          id: sourceRuntime.model?.id,
          provider: sourceRuntime.model?.provider,
        },
      });
      expect(result.conversation.id).not.toBe(sourceIdentity.sessionId);
      expect(result.conversation.sessionFile).not.toBe(sourceIdentity.sessionFile);
      expect(result.conversation.messages).toHaveLength(2);
      expect(result.conversation.messages[0]).toMatchObject({
        role: "user",
        blocks: [{ type: "text", text: "Keep this earlier turn." }],
      });

      expect(registry.get(source.id)).toBe(source);
      expect(source.runtime).toBe(sourceRuntime);
      expect(source.session).toBe(sourceSession);
      expect(source.runtime.identity).toEqual(sourceIdentity);
      expect(source.revision).toBe(sourceRevision);
      expect(source.session.sessionManager.getBranch().map((entry) => entry.id))
        .toEqual(sourceBranchIds);
      expect(await readFile(sourceIdentity.sessionFile)).toEqual(sourceBytes);
    } finally {
      await registry.dispose();
    }
  });

  it("rebinds its single event bridge and refreshes identity after a fork", async () => {
    const { cwd, factory, faux, serviceCwds } = await isolatedFactory();
    faux.setResponses([
      fauxAssistantMessage("Original response"),
      fauxAssistantMessage("Fork response"),
    ]);

    const runtime = await factory.createPersistent(policy(cwd));
    const eventTypes: string[] = [];
    const replacements: PiRuntimeReplacement[] = [];
    const unsubscribe = runtime.subscribe((event) => {
      eventTypes.push(event.type);
    });
    const unsubscribeReplacement = runtime.onSessionReplaced((replacement) => {
      replacements.push(replacement);
    });

    try {
      await runtime.prompt("Prompt copied into the fork editor.");
      const sourceIdentity = runtime.identity;
      const userEntry = runtime.session.sessionManager
        .getBranch()
        .find(
          (entry) =>
            entry.type === "message" && entry.message.role === "user",
        );
      expect(userEntry).toBeDefined();

      const result = await runtime.fork(userEntry!.id);
      expect(result).toEqual({
        cancelled: false,
        editorText: "Prompt copied into the fork editor.",
      });
      expect(runtime.identity.sessionId).not.toBe(sourceIdentity.sessionId);
      expect(runtime.identity.sessionFile).not.toBe(sourceIdentity.sessionFile);
      expect(replacements).toEqual([
        { previous: sourceIdentity, current: runtime.identity },
      ]);
      expect(serviceCwds).toEqual([cwd, cwd]);

      await runtime.prompt("Continue in the fork.");
      expect(eventTypes.filter((type) => type === "agent_start")).toHaveLength(2);
      expect(existsSync(sourceIdentity.sessionFile)).toBe(true);
    } finally {
      unsubscribe();
      unsubscribeReplacement();
      await runtime.dispose();
    }
  });
});
