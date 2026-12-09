import { describe, expect, it } from "vitest";

import type {
  ConversationState,
  ConversationSummary,
  MessageAuthor,
  NormalizedMessage,
  PublicConfig,
  Usage,
  UserConversationState,
  UserConversationSummary,
  UserWorkspaceSummary,
  WorkspaceSummary,
} from "../../src/shared/protocol.js";
import {
  conversationFacts,
  conversationUsage,
  HTTP_TOOLS_DISCLOSURE,
  participants,
} from "../../src/web/src/components/conversation-facts.js";
import { CONVERSATION_HISTORY_DISCLOSURE } from "../../src/web/src/components/conversation-history.js";
import { USER_DISCLOSURES } from "../../src/web/src/components/user-disclosures.js";

const alice: MessageAuthor = { kind: "user", userId: "u1", username: "alice" };
const bob: MessageAuthor = { kind: "user", userId: "u2", username: "bob" };
const nightly: MessageAuthor = { kind: "job", jobId: "j1", jobName: "Nightly" };

let entry = 0;
function user(author: MessageAuthor | undefined, timestamp?: number): NormalizedMessage {
  return {
    entryId: `e${++entry}`,
    role: "user",
    blocks: [{ type: "text", text: "hi" }],
    forkEligible: true,
    ...(author === undefined ? {} : { author }),
    ...(timestamp === undefined ? {} : { timestamp }),
  };
}
function assistant(usage?: Usage): NormalizedMessage {
  return {
    entryId: `e${++entry}`,
    role: "assistant",
    blocks: [{ type: "text", text: "ok" }],
    ...(usage === undefined ? {} : { usage }),
  };
}

const workspace: WorkspaceSummary = {
  id: "ws1",
  name: "Project",
  path: "/srv/project",
  sessionStorage: "pi-default",
  sessionDirectory: null,
  securityProfile: "workspace-sandboxed",
  mounts: [],
  networkPolicy: "isolated",
  effectiveSecurityProfile: "workspace-sandboxed",
  effectiveNetworkPolicy: "isolated",
  networkPolicySetId: "default",
  effectiveNetworkPolicySetId: "default",
  networkPolicyIssue: null,
  enabledHttpTools: [],
  effectiveHttpTools: [],
  createdAt: 1,
  updatedAt: 2,
  conversationToolsEnabled: false,
  effectiveConversationTools: [],
  available: true,
  usable: true,
  policyIssue: null,
};

function state(overrides: Partial<ConversationState> = {}): ConversationState {
  return {
    id: "c1",
    workspaceId: "ws1",
    sessionFile: "/srv/sessions/c1.jsonl",
    title: "Fix the build",
    cwd: "/srv/project/sub",
    model: { id: "m-1", provider: "acme", name: "Acme One", supportsImages: false },
    status: "idle",
    createdAt: 100,
    lastActiveAt: 500,
    revision: 1,
    durable: true,
    contextUsage: { tokens: 10, contextWindow: 100, percent: 10 },
    messages: [],
    queue: { steering: [], followUp: [] },
    securityProfile: "unrestricted",
    networkPolicy: null,
    networkPolicySetId: "default",
    effectiveNetworkPolicySetId: null,
    effectiveHttpTools: [],
    effectiveConversationTools: [],
    ...overrides,
  };
}

function summary(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: "c1",
    workspaceId: "ws1",
    sessionFile: "/srv/sessions/c1.jsonl",
    title: "Fix the build",
    cwd: "/srv/project/closed",
    createdAt: 50,
    modifiedAt: 400,
    messageCount: 7,
    status: "closed",
    runnable: true,
    ...overrides,
  };
}

const config = {
  managedEgress: { policySets: [{ id: "web", label: "Web access" }, { id: "default", label: "Default" }] },
} as unknown as PublicConfig;

function admin(conversation?: ConversationState, extra: {
  summary?: ConversationSummary;
  workspace?: WorkspaceSummary;
  workspaceUnavailable?: boolean;
  config?: PublicConfig;
} = {}) {
  return conversationFacts({
    role: "admin",
    conversation,
    summary: extra.summary,
    workspace: extra.workspace ?? workspace,
    config: extra.config ?? config,
    ...(extra.workspaceUnavailable === undefined ? {} : { workspaceUnavailable: extra.workspaceUnavailable }),
  });
}

describe("conversationUsage", () => {
  it("sums assistant usage only and skips messages without usage", () => {
    expect(conversationUsage([
      user(alice),
      assistant({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2 }),
      assistant(),
      assistant({ inputTokens: 1, outputTokens: 1 }),
    ])).toEqual({ inputTokens: 11, outputTokens: 6, cacheReadTokens: 3, cacheWriteTokens: 2, totalCost: null });
  });

  it("sums cost when any message reports one, including zero", () => {
    expect(conversationUsage([
      assistant({ inputTokens: 1, outputTokens: 1, totalCost: 0.25 }),
      assistant({ inputTokens: 1, outputTokens: 1 }),
      assistant({ inputTokens: 1, outputTokens: 1, totalCost: 0.5 }),
    ]).totalCost).toBe(0.75);
    expect(conversationUsage([assistant({ inputTokens: 1, outputTokens: 1, totalCost: 0 })]).totalCost).toBe(0);
    expect(conversationUsage([]).totalCost).toBeNull();
  });
});

describe("participants", () => {
  it("lists distinct authors in first-seen order by id", () => {
    const renamed: MessageAuthor = { kind: "user", userId: "u1", username: "alice-renamed" };
    const sameName: MessageAuthor = { kind: "user", userId: "u3", username: "alice" };
    const renamedJob: MessageAuthor = { kind: "job", jobId: "j1", jobName: "Nightly v2" };
    expect(participants([
      user(bob),
      assistant(),
      user(nightly),
      user(undefined),
      user(alice),
      user(renamed),
      user({ kind: "unknown" }),
      user(sameName),
      user(renamedJob),
    ])).toEqual([
      { key: "user:u2", kind: "user", label: "bob" },
      { key: "job:j1", kind: "job", label: "Nightly" },
      { key: "unknown", kind: "unknown", label: "Unknown user" },
      { key: "user:u1", kind: "user", label: "alice" },
      { key: "user:u3", kind: "user", label: "alice" },
    ]);
  });

  it("ignores assistant messages", () => {
    expect(participants([assistant(), assistant()])).toEqual([]);
  });
});

describe("conversationFacts (admin, live)", () => {
  it("maps idle status", () => {
    expect(admin(state()).status).toEqual({ ring: "idle", label: "Idle", active: false, locked: false, since: null, job: null });
  });

  it("maps streaming with the last user message time", () => {
    const facts = admin(state({ status: "streaming", messages: [user(alice, 10), assistant(), user(bob, 20), assistant()] }));
    expect(facts.status).toEqual({ ring: "running", label: "Running", active: true, locked: false, since: 20, job: null });
  });

  it("maps aborting, with since null when the last user message has no timestamp", () => {
    const facts = admin(state({ status: "aborting", messages: [user(alice, 10), user(alice)] }));
    expect(facts.status).toMatchObject({ ring: "stopping", label: "Stopping", active: true, since: null });
  });

  it("shows a scheduled ring for job-owned runs but keeps the real status label", () => {
    const facts = admin(state({ status: "streaming", owner: { kind: "scheduled-job", jobId: "j1", runId: "r1" } }));
    expect(facts.status).toMatchObject({ ring: "scheduled", label: "Running", job: { jobId: "j1", runId: "r1" } });
  });

  it("reports workspace issues", () => {
    expect(admin(state()).workspace).toEqual({ id: "ws1", name: "Project", issue: null });
    expect(admin(state(), { workspace: { ...workspace, available: false } }).workspace.issue).toBe("Unavailable");
    expect(admin(state(), { workspaceUnavailable: true }).workspace.issue).toBe("Unavailable");
    expect(admin(state(), { workspace: { ...workspace, usable: false } }).workspace.issue).toBe("Policy blocked");
  });

  it("uses cwd as location and the first user author as starter", () => {
    const facts = admin(state({ messages: [assistant(), user(bob), user(alice)] }));
    expect(facts.location).toBe("/srv/project/sub");
    expect(facts.startedBy).toBe("bob");
    expect(admin(state({ messages: [user(undefined), user(alice)] })).startedBy).toBeNull();
    expect(admin(state({ messages: [user({ kind: "unknown" })] })).startedBy).toBeNull();
    expect(admin(state()).startedBy).toBeNull();
  });

  it("labels the model", () => {
    expect(admin(state()).model).toEqual({ label: "Acme One", title: "acme/m-1" });
    expect(admin(state({ model: { id: "m-2", provider: "acme", supportsImages: true } })).model)
      .toEqual({ label: "m-2", title: "acme/m-2" });
    expect(admin(state({ model: null })).model).toEqual({ label: "No model available" });
  });

  it("describes unrestricted security", () => {
    expect(admin(state()).security).toEqual({
      label: "Unrestricted",
      profile: "unrestricted",
      network: null,
      httpTools: { kind: "names", names: [] },
      historyTools: { kind: "names", names: [] },
      notes: [],
    });
  });

  it("describes sandboxed isolated security", () => {
    const facts = admin(state({ securityProfile: "workspace-sandboxed", networkPolicy: "isolated" }));
    expect(facts.security).toMatchObject({ label: "Sandboxed · Network isolated", profile: "sandboxed", network: "Isolated" });
  });

  it("labels managed egress with the effective policy set, falling back to the configured one", () => {
    const sandboxed = { securityProfile: "workspace-sandboxed", networkPolicy: "managed-egress" } as const;
    expect(admin(state({ ...sandboxed, networkPolicySetId: "default", effectiveNetworkPolicySetId: "web" })).security)
      .toMatchObject({ label: "Sandboxed · Managed egress", network: "Managed egress · Web access" });
    expect(admin(state({ ...sandboxed, networkPolicySetId: "default", effectiveNetworkPolicySetId: null })).security?.network)
      .toBe("Managed egress · Default");
    expect(admin(state({ ...sandboxed, effectiveNetworkPolicySetId: "missing" })).security?.network)
      .toBe("Managed egress");
  });

  it("lists tool names and only the matching disclosures", () => {
    const http = admin(state({ effectiveHttpTools: ["lookup"] })).security!;
    expect(http.httpTools).toEqual({ kind: "names", names: ["lookup"] });
    expect(http.notes).toEqual([HTTP_TOOLS_DISCLOSURE]);
    const history = admin(state({ effectiveConversationTools: ["conversation_search", "conversation_read"] })).security!;
    expect(history.historyTools).toEqual({ kind: "names", names: ["conversation_search", "conversation_read"] });
    expect(history.notes).toEqual([CONVERSATION_HISTORY_DISCLOSURE]);
  });

  it("totals usage, counts loaded messages and picks the newest update time", () => {
    const facts = admin(state({ messages: [user(alice), assistant({ inputTokens: 4, outputTokens: 2, totalCost: 0.1 })] }), {
      summary: summary({ status: "idle", messageCount: 99, modifiedAt: 900 }),
    });
    expect(facts.live).toBe(true);
    expect(facts.usage).toEqual({ inputTokens: 4, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalCost: 0.1 });
    expect(facts.messageCount).toBe(2);
    expect(facts.updatedAt).toBe(900);
    expect(facts.createdAt).toBe(100);
    expect(facts.context).toEqual({ tokens: 10, contextWindow: 100, percent: 10 });
    expect(admin(state()).updatedAt).toBe(500);
  });
});

describe("conversationFacts (admin, closed)", () => {
  it("builds facts from the summary only", () => {
    const facts = admin(undefined, { summary: summary({ title: "   " }) });
    expect(facts).toMatchObject({
      id: "c1",
      title: "Untitled conversation",
      live: false,
      status: { ring: "closed", label: "Closed", active: false, locked: false, since: null, job: null },
      location: "/srv/project/closed",
      startedBy: null,
      model: null,
      context: null,
      participants: [],
      security: null,
      usage: null,
      messageCount: 7,
      createdAt: 50,
      updatedAt: 400,
    });
  });
});

describe("conversationFacts (user)", () => {
  const userWorkspace: UserWorkspaceSummary = {
    id: "ws1",
    name: "Project",
    available: false,
    usable: false,
    securityProfile: "workspace-sandboxed",
    networkPolicy: "isolated",
    capabilities: { httpTools: true, conversationHistory: false },
    disclosures: [],
  };
  function userState(overrides: Partial<UserConversationState> = {}): UserConversationState {
    return {
      id: "c1",
      workspaceId: "ws1",
      title: "Fix the build",
      model: null,
      status: "idle",
      createdAt: 100,
      lastActiveAt: 500,
      revision: 1,
      durable: true,
      contextUsage: null,
      messages: [{ entryId: "u1", role: "user", author: alice, blocks: [], forkEligible: true }],
      queue: { steering: [], followUp: [] },
      mutationLocked: false,
      securityProfile: "workspace-sandboxed",
      networkPolicy: "isolated",
      capabilities: { httpTools: true, conversationHistory: false },
      disclosures: ["remote_provider_execution", "managed_egress"],
      ...overrides,
    };
  }
  const userSummary: UserConversationSummary = {
    id: "c1",
    workspaceId: "ws1",
    title: "Fix the build",
    modifiedAt: 400,
    messageCount: 3,
    status: "closed",
    runnable: true,
    mutationLocked: false,
  };
  const facts = (conversation?: UserConversationState, summaryValue?: UserConversationSummary) =>
    conversationFacts({ role: "user", conversation, summary: summaryValue, workspace: userWorkspace });

  it("uses the workspace name as location and never exposes host paths or workspace issues", () => {
    const result = facts(userState(), userSummary);
    expect(result.location).toBe("Project");
    expect(result.workspace.issue).toBeNull();
    expect(result.startedBy).toBe("alice");
    expect(JSON.stringify(result)).not.toContain("/srv");
    expect(facts(undefined, userSummary).location).toBe("Project");
  });

  it("shows a scheduled ring without job ids when mutation is locked", () => {
    expect(facts(userState({ mutationLocked: true, status: "streaming" })).status)
      .toMatchObject({ ring: "scheduled", label: "Running", job: null });
    expect(facts(undefined, { ...userSummary, status: "idle", mutationLocked: true }).status.ring).toBe("scheduled");
  });

  it("reports capability grants and disclosures", () => {
    expect(facts(userState()).security).toEqual({
      label: "Sandboxed · Network isolated",
      profile: "sandboxed",
      network: "Isolated",
      httpTools: { kind: "capability", enabled: true },
      historyTools: { kind: "capability", enabled: false },
      notes: [USER_DISCLOSURES.remote_provider_execution, USER_DISCLOSURES.managed_egress],
    });
  });

  it("labels the network per policy", () => {
    expect(facts(userState({ networkPolicy: "managed-egress" })).security)
      .toMatchObject({ label: "Sandboxed · Managed egress", network: "Managed egress" });
    expect(facts(userState({ networkPolicy: null })).security)
      .toMatchObject({ label: "Sandboxed · Network unavailable", network: "Unavailable" });
  });
});

it("throws without a projection or a summary", () => {
  expect(() => conversationFacts({ role: "admin", conversation: undefined, summary: undefined, workspace })).toThrow();
});
