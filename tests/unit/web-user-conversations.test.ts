import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AccountSummary } from "../../src/shared/auth.js";
import type { UserConfig, UserConversationSummary, UserWorkspaceSummary } from "../../src/shared/protocol.js";
import type { ChatSocketClient } from "../../src/web/src/api/client.js";
import { createInitialChatClientState, type BrowserUserConversation, type ChatClientState } from "../../src/web/src/api/state.js";
import type { ChatViewState } from "../../src/web/src/api/view-state.js";
import { ScopedUserSearch } from "../../src/web/src/components/ScopedUserSearch.js";
import { UserConversationsPage } from "../../src/web/src/components/UserConversationsPage.js";
import { UserWorkspaceList, userNetworkLabel } from "../../src/web/src/components/UserWorkspaceList.js";

function workspace(id: string, name: string, overrides: Partial<UserWorkspaceSummary> = {}): UserWorkspaceSummary {
  return {
    id,
    name,
    available: true,
    usable: true,
    securityProfile: "workspace-sandboxed",
    networkPolicy: "managed-egress",
    capabilities: { httpTools: true, conversationHistory: false },
    disclosures: [],
    ...overrides,
  };
}

function summary(id: string, workspaceId: string, overrides: Partial<UserConversationSummary> = {}): UserConversationSummary {
  return {
    id,
    workspaceId,
    title: `Conversation ${id}`,
    createdAt: 1,
    modifiedAt: 10,
    messageCount: 2,
    status: "closed",
    runnable: true,
    mutationLocked: false,
    ...overrides,
  };
}

function liveConversation(id: string, workspaceId: string, overrides: Partial<BrowserUserConversation> = {}): BrowserUserConversation {
  return {
    id,
    workspaceId,
    title: "Quarterly planning",
    model: null,
    status: "idle",
    createdAt: 1,
    lastActiveAt: 20,
    revision: 1,
    durable: true,
    contextUsage: null,
    messages: [{ entryId: "m1", role: "user", blocks: [{ type: "text", text: "Hello there" }], forkEligible: true }],
    queue: { steering: [], followUp: [] },
    mutationLocked: false,
    securityProfile: "workspace-sandboxed",
    networkPolicy: "managed-egress",
    capabilities: { httpTools: true, conversationHistory: false },
    disclosures: [],
    ...overrides,
  };
}

const user: AccountSummary = { id: "u1", username: "alice", role: "user" };
const config: UserConfig = { maxImages: 4, maxImageBytes: 1_000_000, maxTotalImageBytes: 4_000_000, disclosures: [] };

function view(overrides: Partial<ChatClientState> = {}): { state: ChatClientState; chat: ChatViewState } {
  const state: ChatClientState = { ...createInitialChatClientState(), connection: "connected", ...overrides };
  const { drafts: _drafts, ...chat } = state;
  return { state, chat };
}

/** Only the methods the page touches while rendering; anything else would throw. */
function fakeClient(state: ChatClientState): ChatSocketClient {
  return {
    getState: () => state,
    subscribe: () => () => undefined,
    setDraft: () => undefined,
    clearDraft: () => undefined,
    selectConversation: () => undefined,
    selectWorkspace: async () => undefined,
    send: async () => { throw new Error("not expected during render"); },
    openGeneratedConversation: async () => false,
    forkConversation: async () => { throw new Error("not expected during render"); },
    rewindConversation: async () => { throw new Error("not expected during render"); },
  } as unknown as ChatSocketClient;
}

function renderPage(overrides: Partial<ChatClientState> = {}): string {
  const { state, chat } = view(overrides);
  return renderToStaticMarkup(createElement(UserConversationsPage, {
    client: fakeClient(state),
    chat,
    config,
    error: undefined,
    user,
    onSignOut: () => undefined,
  }));
}

function renderList(
  workspaces: readonly UserWorkspaceSummary[],
  selectedWorkspaceId: string | null = null,
  counts?: Readonly<Record<string, number>>,
): string {
  return renderToStaticMarkup(createElement(UserWorkspaceList, {
    workspaces,
    selectedWorkspaceId,
    ...(counts === undefined ? {} : { counts }),
    disabled: false,
    onSelectWorkspace: () => undefined,
  }));
}

/** Button accessible texts (aria-label, else inner text). */
function buttonNames(html: string): string[] {
  return [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((match) => {
    const label = /aria-label="([^"]*)"/.exec(match[1] ?? "")?.[1];
    return label ?? (match[2] ?? "").replace(/<[^>]+>/g, "").trim();
  });
}

describe("UserWorkspaceList", () => {
  it("renders each workspace by its exact name with an info button", () => {
    const html = renderList([workspace("ws-1", "Research & Dev"), workspace("ws-2", "Ops")]);
    expect(html).toContain('<strong class="workspace-name" title="Research &amp; Dev">Research &amp; Dev</strong>');
    expect(html).toContain('aria-label="Workspace info Research &amp; Dev"');
    expect(html).toContain('aria-label="Workspace info Ops"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('class="workspace-info"');
  });

  it("shows a known conversation count without changing the exact-name accessible name", () => {
    const rowNames = (html: string) => [...html.matchAll(/<button class="workspace-select-button"[^>]*>([\s\S]*?)<\/button>/g)]
      .map((match) => (match[1] ?? "").replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "").trim());
    const workspaces = [workspace("ws-1", "Research & Dev"), workspace("ws-2", "Ops")];
    const without = renderList(workspaces);
    expect(without).not.toContain('class="count');
    expect(rowNames(without)).toEqual(["Research &amp; Dev", "Ops"]);

    const html = renderList(workspaces, null, { "ws-2": 12 });
    expect(html.match(/class="count workspace-count"/g)).toHaveLength(1);
    expect(html).toContain('<strong class="workspace-name" title="Ops">Ops</strong><span class="count workspace-count" aria-hidden="true">12</span></button>');
    expect(rowNames(html)).toEqual(["Research &amp; Dev", "Ops"]);

    const blocked = renderList([workspace("ws-1", "Blocked", { usable: false })], null, { "ws-1": 0 });
    expect(blocked).toMatch(/Policy blocked<\/small><span class="count workspace-count" aria-hidden="true">0<\/span>/);
  });

  it("marks unavailable and policy-blocked workspaces", () => {
    const html = renderList([
      workspace("ws-1", "Gone", { available: false }),
      workspace("ws-2", "Blocked", { usable: false }),
      workspace("ws-3", "Fine"),
    ]);
    expect(html.match(/workspace-unavailable">Unavailable</g)).toHaveLength(1);
    expect(html.match(/workspace-policy-blocked"[^>]*>Policy blocked</g)).toHaveLength(1);
  });

  it("marks only the selected row as current", () => {
    const html = renderList([workspace("ws-1", "One"), workspace("ws-2", "Two")], "ws-2");
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toMatch(/<li class="workspace-item is-selected"><button class="workspace-select-button"[^>]*aria-current="true"[\s\S]*?Two/);
  });

  it("shows an empty state and no admin workspace controls", () => {
    const html = renderList([]);
    expect(html).toContain("No assigned workspaces.");
    const populated = renderList([workspace("ws-1", "One")]);
    for (const markup of [html, populated]) {
      expect(markup).not.toContain("Add workspace");
      expect(markup).not.toContain("Workspace actions");
    }
  });

  it("labels the network policy", () => {
    expect(userNetworkLabel({ networkPolicy: "managed-egress" })).toBe("Managed egress");
    expect(userNetworkLabel({ networkPolicy: "isolated" })).toBe("Network isolated");
    expect(userNetworkLabel({ networkPolicy: null })).toBe("Unavailable");
  });
});

describe("ScopedUserSearch", () => {
  const render = (variant?: "bar" | "sheet") => renderToStaticMarkup(createElement(ScopedUserSearch, {
    workspaceId: "ws-1",
    onOpenResult: async () => false,
    ...(variant === undefined ? {} : { variant }),
  }));

  it("renders a labelled search form without results", () => {
    const html = render();
    expect(html).toMatch(/<form[^>]*role="search"[^>]*aria-label="Search this workspace"/);
    expect(html).toMatch(/<input[^>]*aria-label="Search query"/);
    expect(html).not.toContain("Workspace search results");
    expect(html).toContain('class="user-search is-bar"');
  });

  it("adds is-sheet for the sheet variant", () => {
    expect(render("sheet")).toContain('class="user-search is-sheet"');
  });
});

describe("UserConversationsPage", () => {
  it("explains when no workspaces are assigned and has no Jobs nav", () => {
    const html = renderPage();
    expect(html).toContain("No workspaces assigned; contact an administrator");
    expect(html).not.toContain("Jobs");
    expect(html).toContain("No assigned workspaces.");
  });

  it("shows the picker and a New conversation button for a selected workspace", () => {
    const html = renderPage({
      userWorkspaces: [workspace("ws-1", "Research")],
      selectedWorkspaceId: "ws-1",
      historyWorkspaceId: "ws-1",
      userHistory: [summary("c1", "ws-1", { title: "Budget review" }), summary("c2", "ws-1", { title: "Hiring plan", status: "idle" })],
    });
    expect(html).toContain('class="conversation-page user-conversation-page"');
    expect(html.match(/<button[^>]*class="workspace-picker-row"/g)).toHaveLength(2);
    expect(html).toContain("Budget review");
    expect(html).toContain("Hiring plan");
    expect(html).not.toContain("workspace-picker-path");
    expect(buttonNames(html)).toContain("New conversation");
    expect(html).not.toContain("Close session");
  });

  it("renders the shared user Recent independently of the selected picker, live activity, and workspace counts", () => {
    const html = renderPage({
      userWorkspaces: [workspace("ws-1", "Research"), workspace("ws-2", "Ops")],
      selectedWorkspaceId: "ws-1",
      historyWorkspaceId: "ws-1",
      userHistory: [summary("c1", "ws-1", { title: "Picker title", modifiedAt: 60 }), summary("picker-only", "ws-1")],
      userConversations: {
        c1: liveConversation("c1", "ws-1", { lastActiveAt: 70, status: "streaming" }),
        "live-only": liveConversation("live-only", "ws-1", { lastActiveAt: 100, durable: false, messages: [] }),
      },
      userRecent: {
        conversations: [summary("c2", "ws-2", { title: "Ops runbook", modifiedAt: 40 }), summary("c1", "ws-1", { title: "Shared title", modifiedAt: 20 })],
        counts: { "ws-1": 1, "ws-2": 5 },
      },
    });
    expect(html).toContain('id="recent-title-c2"');
    expect(html).toContain("Ops runbook");
    expect(html).toContain('id="recent-title-c1">Shared title');
    expect(html).toContain("Picker title");
    expect(html).not.toContain('id="recent-title-picker-only"');
    expect(html).not.toContain('id="recent-title-live-only"');
    expect(html.indexOf('id="recent-title-c2"')).toBeLessThan(html.indexOf('id="recent-title-c1"'));
    expect(html).toContain('<span class="count workspace-count" aria-hidden="true">5</span>');
    expect(html).toContain('<span class="count workspace-count" aria-hidden="true">1</span>');
  });

  it("renders a live conversation without host paths or admin tool names", () => {
    const html = renderPage({
      userWorkspaces: [workspace("ws-1", "Research")],
      selectedWorkspaceId: "ws-1",
      historyWorkspaceId: "ws-1",
      userHistory: [summary("c1", "ws-1", { title: "Quarterly planning", status: "idle" })],
      userConversations: { c1: liveConversation("c1", "ws-1") },
      selectedConversationId: "c1",
    });
    expect(html).toContain("Quarterly planning");
    expect(html).toContain('aria-label="Edit conversation title"');
    const names = buttonNames(html);
    expect(names).toContain("Close session");
    expect(names).toContain("Delete");
    expect(html).toContain('aria-label="Conversation security: Sandboxed · Managed egress"');
    expect(html).toContain("Hello there");

    // Privacy: user projections carry no host paths, and capabilities render as Enabled/Disabled.
    expect(html).not.toContain("/srv/");
    expect(html).not.toMatch(/\/(?:home|work|sessions)\//);
    expect(html).toContain('<dd class="prop-pills prop-http-tools">Enabled</dd>');
    expect(html).toContain('<dd class="prop-pills prop-history-tools">Disabled</dd>');
    const pills = [...html.matchAll(/<span class="pill"><i[^>]*><\/i>([^<]*)<\/span>/g)].map((match) => match[1]);
    for (const tool of ["read", "bash", "edit", "write", "web_search"]) expect(pills).not.toContain(tool);
  });
});
