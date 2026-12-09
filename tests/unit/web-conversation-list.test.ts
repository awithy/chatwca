import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConversationSummary, WorkspaceSummary } from "../../src/shared/protocol.js";
import { RecentConversations } from "../../src/web/src/components/RecentConversations.js";
import {
  conversationTitle,
  orderConversations,
} from "../../src/web/src/components/conversation-list.js";
import type { RecentConversation } from "../../src/web/src/components/recent-conversations.js";

function summary(
  id: string,
  workspaceId: string,
  modifiedAt: number,
  title = id,
): ConversationSummary {
  return {
    id,
    workspaceId,
    sessionFile: `/sessions/${id}.jsonl`,
    title,
    cwd: `/work/${workspaceId}`,
    modifiedAt,
    messageCount: 0,
    status: "closed",
    runnable: true,
  };
}

const workspace: WorkspaceSummary = {
  id: "workspace-one",
  name: "One",
  path: "/full/path/to/one",
  sessionStorage: "pi-default",
  sessionDirectory: null,
  securityProfile: "unrestricted",
  mounts: [],
  networkPolicy: "isolated",
  effectiveSecurityProfile: "unrestricted",
  effectiveNetworkPolicy: null,
  networkPolicySetId: "default",
  effectiveNetworkPolicySetId: null,
  networkPolicyIssue: null,
  enabledHttpTools: [],
  effectiveHttpTools: [],
  conversationToolsEnabled: false,
  effectiveConversationTools: [],
  createdAt: 1,
  updatedAt: 1,
  available: true,
  usable: true,
  policyIssue: null,
};

function recent(id: string, overrides: Partial<RecentConversation> = {}): RecentConversation {
  const base = summary(id, workspace.id, Date.now() - 2 * 60 * 60 * 1000);
  return {
    id,
    workspaceId: base.workspaceId,
    title: base.title,
    status: base.status,
    modifiedAt: base.modifiedAt,
    scheduledJob: false,
    runnable: true,
    summary: base,
    ...overrides,
  };
}

function renderRecent(overrides: Partial<Parameters<typeof RecentConversations>[0]> = {}): string {
  return renderToStaticMarkup(createElement(RecentConversations, {
    conversations: [],
    workspaces: [workspace],
    selectedConversationId: null,
    selectedWorkspace: null,
    disabled: false,
    onOpen: () => undefined,
    onShowAll: () => undefined,
    ...overrides,
  })).replaceAll("<!-- -->", "");
}

function row(html: string, id: string): string {
  const match = new RegExp(`<li class="recent-item[^"]*"><button class="recent-row[^"]*"[^>]*aria-labelledby="recent-title-${id}"[\\s\\S]*?</li>`)
    .exec(html);
  expect(match).not.toBeNull();
  return match?.[0] ?? "";
}

describe("conversation list helpers", () => {
  it("orders selected-workspace conversations newest first without mutating source", () => {
    const conversations = [
      summary("older", workspace.id, 10),
      summary("newer", workspace.id, 20),
    ] as const;

    expect(orderConversations(conversations).map((item) => item.id)).toEqual(["newer", "older"]);
    expect(conversations.map((item) => item.id)).toEqual(["older", "newer"]);
  });

  it("provides a useful title for blank Pi session names", () => {
    expect(conversationTitle(summary("one", workspace.id, 1, "  "))).toBe("Untitled conversation");
  });
});

describe("recent conversations", () => {
  it("falls back to an untitled label for blank titles", () => {
    const html = renderRecent({ conversations: [recent("blank", { title: "   " })] });
    expect(row(html, "blank")).toContain('<span class="recent-title" id="recent-title-blank">Untitled conversation</span>');
  });

  it("marks only the selected row current", () => {
    const html = renderRecent({
      conversations: [recent("first"), recent("second")],
      selectedConversationId: "second",
    });
    expect(row(html, "second")).toContain('aria-current="true"');
    expect(row(html, "first")).not.toContain("aria-current");
  });

  it("disables unrunnable rows and the whole list while disabled", () => {
    const html = renderRecent({ conversations: [recent("ok"), recent("broken", { runnable: false })] });
    expect(row(html, "broken")).toMatch(/disabled=""/);
    expect(row(html, "broken")).toContain('title="This conversation is unavailable"');
    expect(row(html, "ok")).not.toMatch(/disabled=""/);

    expect(row(renderRecent({ conversations: [recent("ok")], disabled: true }), "ok")).toMatch(/disabled=""/);
  });

  it("describes each row with its workspace and relative time", () => {
    const html = renderRecent({
      conversations: [recent("here"), recent("elsewhere", { workspaceId: "workspace-gone" })],
    });
    expect(row(html, "here")).toContain('aria-describedby="recent-meta-here"');
    // The meta line is a sibling of the button, so the button's name holds all of its visible text.
    expect(row(html, "here")).toMatch(/<\/button><small class="recent-meta" id="recent-meta-here">.*One · <time dateTime="[^"]+">2h<\/time><\/small><\/li>$/);
    expect(row(html, "elsewhere")).toContain("Unknown workspace · <time");
  });

  it("uses the scheduled ring for live scheduled-job rows", () => {
    const html = renderRecent({
      conversations: [
        recent("job", { status: "streaming", scheduledJob: true }),
        recent("chat", { status: "streaming" }),
      ],
    });
    expect(row(html, "job")).toContain("status-ring-scheduled");
    expect(row(html, "chat")).not.toContain("status-ring-scheduled");
    expect(row(html, "chat")).toContain("status-ring-running");
  });

  it("offers Show all only when a workspace is selected", () => {
    expect(renderRecent()).not.toContain("recent-show-all");
    expect(renderRecent({ selectedWorkspace: workspace })).toContain(">Show all in One</button>");
  });
});
