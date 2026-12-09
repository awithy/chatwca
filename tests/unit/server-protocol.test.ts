import { Buffer } from "node:buffer";

import { describe, expect, it, vi } from "vitest";

import { AppError, ERROR_CODES } from "../../src/shared/errors.js";
import type {
  ClientCommand,
  ConversationState,
  ConversationSummary,
  WorkspaceSummary,
} from "../../src/shared/protocol.js";
import {
  decodeClientCommand,
  dispatchClientCommand,
  type ProtocolHistory,
  type ProtocolRegistry,
  type ProtocolWorkspaceRepository,
} from "../../src/server/protocol.js";

const workspace: WorkspaceSummary = {
  id: "workspace-1",
  name: "Workspace",
  path: "/workspace",
  sessionStorage: "pi-default",
  sessionDirectory: null,
  securityProfile: "unrestricted",
  effectiveSecurityProfile: "unrestricted",
  mounts: [], networkPolicy: "isolated", effectiveNetworkPolicy: "isolated",
  networkPolicySetId: "default", effectiveNetworkPolicySetId: null, networkPolicyIssue: null,
  enabledHttpTools: [], effectiveHttpTools: [], conversationToolsEnabled: false, effectiveConversationTools: [],
  createdAt: 1,
  updatedAt: 1,
  available: true,
  usable: true,
  policyIssue: null,
};
const state: ConversationState = {
  id: "conversation-1",
  workspaceId: workspace.id,
  sessionFile: "/sessions/conversation-1.jsonl",
  title: "Test",
  cwd: workspace.path,
  model: null,
  status: "idle",
  createdAt: 1,
  lastActiveAt: 2,
  revision: 0,
  durable: true,
  contextUsage: null,
  messages: [],
  queue: { steering: [], followUp: [] },
  securityProfile: "unrestricted", networkPolicy: "isolated", networkPolicySetId: "default", effectiveNetworkPolicySetId: null, effectiveHttpTools: [], effectiveConversationTools: [],
};
const summary: ConversationSummary = {
  id: state.id,
  workspaceId: workspace.id,
  sessionFile: state.sessionFile,
  title: state.title,
  cwd: state.cwd,
  createdAt: state.createdAt,
  modifiedAt: state.lastActiveAt,
  messageCount: 0,
  status: "idle",
  runnable: true,
};

const runtimePolicyFields = { networkPolicy: "isolated" as const, networkPolicySetId: "default", effectiveNetworkPolicySetId: null, networkPolicySet: null, effectiveHttpTools: [], effectiveConversationTools: [] };

function services() {
  const create = vi.fn(async () => ({ id: state.id }));
  const open = vi.fn(async () => ({ id: state.id }));
  const close = vi.fn(async () => undefined);
  const rename = vi.fn(async (_conversationId: string, title: string) => ({
    ...state,
    title,
    revision: state.revision + 1,
  }));
  const fork = vi.fn(async () => ({ conversation: state, editorText: "copied prompt" }));
  const prompt = vi.fn(async () => undefined);
  const abort = vi.fn(async () => undefined);
  const deleteSession = vi.fn(async () => [summary]);
  const busy = vi.fn(() => false);
  let authoritative = [workspace];

  const registry: ProtocolRegistry = {
    create,
    open,
    getState: vi.fn(async () => state),
    rename,
    close,
    fork,
    prompt,
    abort,
    hasLiveWorkspace: busy,
    subscribe: vi.fn(() => () => undefined),
  };
  const history: ProtocolHistory = {
    list: vi.fn(async () => [summary]),
    resolve: vi.fn(async () => ({ summary })),
    delete: deleteSession,
  };
  const workspaces: ProtocolWorkspaceRepository = {
    list: vi.fn(() => authoritative),
    requireAvailable: vi.fn(() => workspace),
    requireUsable: vi.fn(() => ({
      workspaceId: workspace.id,
      cwd: workspace.path,
      sessionDirectory: workspace.sessionDirectory,
      securityProfile: "unrestricted" as const,
      ...runtimePolicyFields,
    })),
    create: vi.fn((input) => {
      authoritative = [{ ...workspace, name: input.name, path: input.path }];
      return authoritative[0]!;
    }),
    update: vi.fn((_id, changes) => {
      authoritative = [{ ...workspace, ...changes }];
      return authoritative[0]!;
    }),
    delete: vi.fn(() => { authoritative = []; }),
  };
  return {
    registry,
    history,
    workspaces,
    calls: { create, open, rename, close, fork, prompt, abort, delete: deleteSession, busy },
  };
}

function command(value: object): ClientCommand {
  return value as ClientCommand;
}

describe("server WebSocket protocol", () => {
  it.each(["workspace.members.list", "workspace.members.replace"] as const)("does not expose %s through the unguarded legacy dispatcher", async (type) => {
    const s = services();
    const input: ClientCommand = type === "workspace.members.list"
      ? { type, requestId: "r", workspaceId: workspace.id }
      : { type, requestId: "r", workspaceId: workspace.id, userIds: [] };
    await expect(dispatchClientCommand(input, s.registry, s.history, s.workspaces, false))
      .rejects.toThrow(expect.objectContaining({ code: ERROR_CODES.INVALID_COMMAND }));
    expect(s.workspaces.list).not.toHaveBeenCalled();
    expect(s.workspaces.requireAvailable).not.toHaveBeenCalled();
    expect(s.workspaces.requireUsable).not.toHaveBeenCalled();
  });
  it("does not expose cross-workspace history.recent through the unguarded legacy dispatcher", async () => {
    const s = services();
    await expect(dispatchClientCommand({ type: "history.recent", requestId: "r", limit: 10 }, s.registry, s.history, s.workspaces, false))
      .rejects.toThrow(expect.objectContaining({ code: ERROR_CODES.INVALID_COMMAND }));
    expect(s.workspaces.list).not.toHaveBeenCalled();
    expect(s.workspaces.requireAvailable).not.toHaveBeenCalled();
    expect(s.history.list).not.toHaveBeenCalled();
  });
  it.each([
    { type: "workspace.create", name: "New", path: "/new", sessionStorage: "pi-default", securityProfile: "unrestricted" },
    { type: "workspace.update", workspaceId: workspace.id, name: "Renamed" },
    { type: "workspace.delete", workspaceId: workspace.id },
    { type: "conversation.delete", workspaceId: workspace.id, conversationId: state.id },
    { type: "conversation.rename", conversationId: state.id, title: "Renamed" },
    { type: "conversation.rewind", conversationId: state.id, entryId: "entry-one" },
  ])("requests eventual search refresh only after successful $type and ignores search outage", async (input) => {
    const s = services(); const refresh = vi.fn(() => { throw new Error("search unavailable"); });
    const result = await dispatchClientCommand(command({ ...input, requestId: "mutation" }), s.registry, s.history, s.workspaces, false, undefined, refresh);
    expect(result.response).not.toHaveProperty("type", "error"); expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(input.type === "workspace.create" || input.type === "workspace.delete" ? {} : { workspaceId: workspace.id });
  });

  it("failed source mutations and non-mutating commands never request search refresh", async () => {
    const s = services(); const refresh = vi.fn(); s.calls.delete.mockRejectedValue(new Error("source delete failed"));
    await expect(dispatchClientCommand(command({ type: "conversation.delete", requestId: "delete", workspaceId: workspace.id, conversationId: state.id }), s.registry, s.history, s.workspaces, false, undefined, refresh)).rejects.toThrow("source delete failed");
    await dispatchClientCommand(command({ type: "workspace.list", requestId: "list" }), s.registry, s.history, s.workspaces, false, undefined, refresh);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("decodes closed workspace-aware commands and rejects invalid frames", () => {
    const valid = Buffer.from(JSON.stringify({
      type: "history.list",
      requestId: "request-1",
      workspaceId: workspace.id,
    }));
    expect(decodeClientCommand(valid, false)).toEqual({
      type: "history.list",
      requestId: "request-1",
      workspaceId: workspace.id,
    });
    for (const operation of [
      () => decodeClientCommand(valid, true),
      () => decodeClientCommand(valid, false, valid.byteLength - 1),
      () => decodeClientCommand(Buffer.from("{"), false),
      () => decodeClientCommand(Buffer.from(JSON.stringify({
        type: "history.list",
        requestId: "request-1",
        workspaceId: workspace.id,
        extra: true,
      })), false),
    ]) expect(operation).toThrow(AppError);
  });

  it.each([true, false])("forwards history selection %s on create/update, rejects live edits and permits rename", async (enabled) => {
    const { registry, history, workspaces, calls } = services();
    await dispatchClientCommand(command({
      type: "workspace.create", requestId: "create-history", name: "History", path: "/history",
      sessionStorage: "pi-default", securityProfile: "unrestricted", conversationToolsEnabled: enabled,
    }), registry, history, workspaces);
    expect(workspaces.create).toHaveBeenCalledWith(expect.objectContaining({ conversationToolsEnabled: enabled }));
    await dispatchClientCommand(command({
      type: "workspace.update", requestId: "update-history", workspaceId: workspace.id,
      conversationToolsEnabled: enabled,
    }), registry, history, workspaces);
    expect(workspaces.update).toHaveBeenLastCalledWith(workspace.id, { conversationToolsEnabled: enabled });
    calls.busy.mockReturnValue(true);
    vi.mocked(workspaces.update).mockClear();
    await expect(dispatchClientCommand(command({
      type: "workspace.update", requestId: "live-history", workspaceId: workspace.id,
      conversationToolsEnabled: enabled,
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
    expect(workspaces.update).not.toHaveBeenCalled();
    await dispatchClientCommand(command({
      type: "workspace.update", requestId: "live-rename", workspaceId: workspace.id, name: "Renamed",
    }), registry, history, workspaces);
    expect(workspaces.update).toHaveBeenLastCalledWith(workspace.id, { name: "Renamed" });
  });

  it("dispatches scoped history and lifecycle commands with exact correlated responses", async () => {
    const { registry, history, workspaces, calls } = services();
    await expect(dispatchClientCommand(command({
      type: "history.list",
      requestId: "history",
      workspaceId: workspace.id,
    }), registry, history, workspaces)).resolves.toEqual({
      response: {
        type: "history",
        requestId: "history",
        workspaceId: workspace.id,
        conversations: [summary],
      },
    });
    expect(history.list).toHaveBeenCalledWith(workspace);

    await expect(dispatchClientCommand(command({
      type: "conversation.create",
      requestId: "create",
      workspaceId: workspace.id,
    }), registry, history, workspaces)).resolves.toMatchObject({
      response: { type: "state", requestId: "create", conversation: state },
      affectedWorkspaceId: workspace.id,
    });
    expect(calls.create).toHaveBeenCalledWith({
      ...runtimePolicyFields,
      workspaceId: workspace.id,
      cwd: workspace.path,
      sessionDirectory: null,
      securityProfile: "unrestricted",
    });

    await dispatchClientCommand(command({
      type: "conversation.open",
      requestId: "open",
      workspaceId: workspace.id,
      conversationId: state.id,
    }), registry, history, workspaces);
    expect(history.resolve).toHaveBeenCalledWith(workspace, state.id);
    expect(calls.open).toHaveBeenCalledWith({
      ...runtimePolicyFields,
      workspaceId: workspace.id,
      cwd: workspace.path,
      sessionDirectory: null,
      securityProfile: "unrestricted",
    }, state.sessionFile);

    await expect(dispatchClientCommand(command({
      type: "conversation.rename",
      requestId: "rename-conversation",
      conversationId: state.id,
      title: "Renamed conversation",
    }), registry, history, workspaces)).resolves.toMatchObject({
      response: {
        type: "state",
        requestId: "rename-conversation",
        conversation: { title: "Renamed conversation" },
      },
      affectedWorkspaceId: workspace.id,
    });
    expect(calls.rename).toHaveBeenCalledWith(state.id, "Renamed conversation");

    await expect(dispatchClientCommand(command({
      type: "conversation.delete",
      requestId: "delete",
      workspaceId: workspace.id,
      conversationId: state.id,
    }), registry, history, workspaces)).resolves.toEqual({
      response: { type: "ack", requestId: "delete", command: "conversation.delete" },
      affectedWorkspaceId: workspace.id,
      history: [summary],
    });
    expect(calls.delete).toHaveBeenCalledWith(workspace, state.id);
  });

  it("dispatches workspace CRUD, permits live rename, and guards path/delete while live", async () => {
    const { registry, history, workspaces, calls } = services();
    await expect(dispatchClientCommand(command({
      type: "workspace.list", requestId: "list",
    }), registry, history, workspaces)).resolves.toEqual({
      response: { type: "workspaces", requestId: "list", workspaces: [workspace] },
    });

    await dispatchClientCommand(command({
      type: "workspace.create",
      requestId: "create-workspace",
      name: "Managed",
      path: "/managed",
      sessionStorage: "pi-default",
      securityProfile: "workspace-sandboxed",
      networkPolicy: "managed-egress",
      networkPolicySetId: "github",
      enabledHttpTools: ["network_brain_search"],
    }), registry, history, workspaces);
    expect(workspaces.create).toHaveBeenCalledWith({
      name: "Managed",
      path: "/managed",
      sessionStorage: "pi-default",
      securityProfile: "workspace-sandboxed",
      networkPolicy: "managed-egress",
      networkPolicySetId: "github",
      enabledHttpTools: ["network_brain_search"],
    });

    const renamed = await dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "rename",
      workspaceId: workspace.id,
      name: "Renamed",
    }), registry, history, workspaces);
    expect(renamed).toMatchObject({
      response: { type: "workspaces", requestId: "rename" },
      workspaces: [{ name: "Renamed" }],
    });

    calls.busy.mockReturnValue(true);
    await expect(dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "path",
      workspaceId: workspace.id,
      path: "/other",
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
    await expect(dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "profile",
      workspaceId: workspace.id,
      securityProfile: "workspace-sandboxed",
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
    await expect(dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "network",
      workspaceId: workspace.id,
      networkPolicy: "managed-egress",
      acknowledgeNetworkExposure: true,
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
    await expect(dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "set",
      workspaceId: workspace.id,
      networkPolicySetId: "github",
      acknowledgeNetworkExposure: true,
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
    await expect(dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "http-tools",
      workspaceId: workspace.id,
      enabledHttpTools: ["network_brain_search"],
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
    await expect(dispatchClientCommand(command({
      type: "workspace.delete",
      requestId: "delete",
      workspaceId: workspace.id,
    }), registry, history, workspaces)).rejects.toMatchObject({ code: ERROR_CODES.WORKSPACE_BUSY });
  });

  it("forwards network exposure acknowledgement only to repository validation", async () => {
    const { registry, history, workspaces } = services();
    await dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "network",
      workspaceId: workspace.id,
      networkPolicy: "managed-egress",
      acknowledgeNetworkExposure: true,
    }), registry, history, workspaces);
    expect(workspaces.update).toHaveBeenCalledWith(workspace.id, {
      networkPolicy: "managed-egress",
      acknowledgeNetworkExposure: true,
    });
  });

  it("forwards destination-set changes and acknowledgement only to repository validation", async () => {
    const { registry, history, workspaces } = services();
    await dispatchClientCommand(command({
      type: "workspace.update",
      requestId: "set",
      workspaceId: workspace.id,
      networkPolicySetId: "github",
      acknowledgeNetworkExposure: true,
    }), registry, history, workspaces);
    expect(workspaces.update).toHaveBeenCalledWith(workspace.id, {
      networkPolicySetId: "github",
      acknowledgeNetworkExposure: true,
    });
  });

  it("rejects all protocol admission during shutdown, including workspace writes and abort", async () => {
    const { registry, history, workspaces, calls } = services();
    for (const shuttingDownCommand of [
      {
        type: "conversation.create",
        requestId: "create",
        workspaceId: workspace.id,
      },
      {
        type: "workspace.create",
        requestId: "workspace-create",
        name: "Blocked",
        path: "/blocked",
      },
      {
        type: "conversation.abort",
        requestId: "abort",
        conversationId: state.id,
      },
    ]) {
      await expect(dispatchClientCommand(
        command(shuttingDownCommand),
        registry,
        history,
        workspaces,
        true,
      )).rejects.toMatchObject({ code: ERROR_CODES.SHUTTING_DOWN });
    }
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.abort).not.toHaveBeenCalled();
    expect(workspaces.create).not.toHaveBeenCalled();
  });

  it("routes prompt behaviors and source-preserving fork", async () => {
    const { registry, history, workspaces, calls } = services();
    for (const [type, behavior] of [
      ["prompt.submit", undefined],
      ["prompt.steer", "steer"],
      ["prompt.followUp", "followUp"],
    ] as const) {
      await dispatchClientCommand(command({
        type,
        requestId: type,
        conversationId: state.id,
        text: "hello",
        images: [],
      }), registry, history, workspaces);
      expect(calls.prompt).toHaveBeenLastCalledWith(
        state.id, "hello", [], ...(behavior === undefined ? [] : [behavior]),
      );
    }
    await expect(dispatchClientCommand(command({
      type: "conversation.fork",
      requestId: "fork",
      conversationId: state.id,
      entryId: "entry-1",
    }), registry, history, workspaces)).resolves.toEqual({
      response: {
        type: "state",
        requestId: "fork",
        conversation: state,
        editorText: "copied prompt",
      },
      affectedWorkspaceId: workspace.id,
    });
    expect(workspaces.requireUsable).toHaveBeenCalledWith(workspace.id);
    expect(calls.fork).toHaveBeenCalledWith(state.id, "entry-1", {
      ...runtimePolicyFields,
      workspaceId: workspace.id,
      cwd: workspace.path,
      sessionDirectory: null,
      securityProfile: "unrestricted",
    });
  });

  it("rewinds by creating a fork before closing and deleting its source", async () => {
    const { registry, history, workspaces, calls } = services();
    const forked = {
      ...state,
      id: "conversation-2",
      sessionFile: "/sessions/conversation-2.jsonl",
      title: "Rewound",
    };
    calls.fork.mockResolvedValueOnce({
      conversation: forked,
      editorText: "copied prompt",
    });
    calls.delete.mockResolvedValueOnce([{
      ...summary,
      id: forked.id,
      sessionFile: forked.sessionFile,
      title: forked.title,
    }]);

    await expect(dispatchClientCommand(command({
      type: "conversation.rewind",
      requestId: "rewind",
      conversationId: state.id,
      entryId: "entry-1",
    }), registry, history, workspaces)).resolves.toMatchObject({
      response: {
        type: "state",
        requestId: "rewind",
        conversation: forked,
        editorText: "copied prompt",
      },
      affectedWorkspaceId: workspace.id,
      history: [{ id: forked.id }],
    });

    expect(workspaces.requireAvailable).toHaveBeenCalledWith(workspace.id);
    expect(history.resolve).toHaveBeenCalledWith(workspace, state.id);
    expect(calls.fork).toHaveBeenCalledWith(state.id, "entry-1", {
      ...runtimePolicyFields,
      workspaceId: workspace.id,
      cwd: workspace.path,
      sessionDirectory: null,
      securityProfile: "unrestricted",
    });
    expect(calls.close).toHaveBeenCalledWith(state.id);
    expect(calls.delete).toHaveBeenCalledWith(workspace, state.id);
    expect(calls.fork.mock.invocationCallOrder[0]).toBeLessThan(
      calls.close.mock.invocationCallOrder[0]!,
    );
    expect(calls.close.mock.invocationCallOrder[0]).toBeLessThan(
      calls.delete.mock.invocationCallOrder[0]!,
    );
  });
});
