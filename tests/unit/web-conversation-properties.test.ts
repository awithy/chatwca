import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  ContextUsage,
  ConversationState,
  ConversationSummary,
  UserConversationState,
  UserWorkspaceSummary,
  WorkspaceSummary,
} from "../../src/shared/protocol.js";
import { ContextMeter } from "../../src/web/src/components/ContextMeter.js";
import { ConversationProperties } from "../../src/web/src/components/ConversationProperties.js";
import { conversationFacts, type ConversationFacts } from "../../src/web/src/components/conversation-facts.js";

const workspace: WorkspaceSummary = {
  id: "workspace-1",
  name: "Project",
  path: "/workspace",
  sessionStorage: "pi-default",
  sessionDirectory: null,
  securityProfile: "unrestricted",
  networkPolicy: "isolated",
  effectiveSecurityProfile: "unrestricted",
  effectiveNetworkPolicy: null,
  networkPolicyIssue: null,
  createdAt: 1,
  updatedAt: 1,
  available: true,
  usable: true,
  policyIssue: null,
};

const summary: ConversationSummary = {
  id: "conversation-1",
  workspaceId: workspace.id,
  sessionFile: "/sessions/one.jsonl",
  title: "Context metrics",
  cwd: workspace.path,
  modifiedAt: 2,
  messageCount: 7,
  status: "idle",
  runnable: true,
};

function conversation(overrides: Partial<ConversationState> = {}): ConversationState {
  return {
    id: summary.id,
    workspaceId: workspace.id,
    sessionFile: summary.sessionFile,
    title: summary.title,
    cwd: workspace.path,
    model: { id: "model-1", provider: "test", supportsImages: false },
    status: "idle",
    createdAt: 1,
    lastActiveAt: 2,
    revision: 1,
    durable: true,
    contextUsage: null,
    messages: [],
    queue: { steering: [], followUp: [] },
    securityProfile: "unrestricted",
    networkPolicy: null,
    effectiveHttpTools: [],
    effectiveConversationTools: [],
    ...overrides,
  };
}

const adminFacts = (overrides: Partial<ConversationState> = {}): ConversationFacts =>
  conversationFacts({ role: "admin", conversation: conversation(overrides), summary, workspace });

const render = (facts: ConversationFacts, onOpenJobRun?: (jobId: string, runId: string) => void): string =>
  renderToStaticMarkup(createElement(ConversationProperties, { facts, ...(onOpenJobRun ? { onOpenJobRun } : {}) }));

const meter = (usage: ContextUsage | null): string => renderToStaticMarkup(createElement(ContextMeter, { usage }));

/** Text content of the `<dd>` carrying `className`. */
function cell(html: string, className: string): string {
  const match = new RegExp(`<dd class="[^"]*\\b${className}\\b[^"]*"[^>]*>(.*?)</dd>`).exec(html);
  if (match?.[1] === undefined) throw new Error(`No ${className} cell`);
  return match[1];
}

describe("conversation properties security card", () => {
  it("names the card after the captured security profile", () => {
    const unrestricted = render(adminFacts());
    expect(unrestricted).toContain('aria-label="Conversation security: Unrestricted"');
    expect(unrestricted).toContain('<span class="pill warn">Unrestricted</span>');

    const isolated = render(adminFacts({ securityProfile: "workspace-sandboxed", networkPolicy: "isolated" }));
    expect(isolated).toContain('aria-label="Conversation security: Sandboxed · Network isolated"');
    expect(isolated).toContain("Sandboxed</span>");
    expect(isolated).toContain(">Isolated<");
    expect(isolated).not.toContain("Conversation security: Unrestricted");

    const managed = render(adminFacts({ securityProfile: "workspace-sandboxed", networkPolicy: "managed-egress" }));
    expect(managed).toContain('aria-label="Conversation security: Sandboxed · Managed egress"');
  });

  it("lists captured HTTP and history tools as pills with their disclosures", () => {
    const html = render(adminFacts({
      effectiveHttpTools: ["weather"],
      effectiveConversationTools: ["conversation_search", "conversation_read"],
    }));
    expect(cell(html, "prop-http-tools")).toContain("weather");
    const history = cell(html, "prop-history-tools");
    expect(history.match(/class="pill"/g)).toHaveLength(2);
    expect(history).toContain("conversation_search");
    expect(history).toContain("conversation_read");
    expect(html).toContain("HTTP tools run outside sandbox networking");
    expect(html).toContain("only from this conversation’s own workspace");
    expect(html).toContain("outside workspace sandboxing");
    expect(html).toContain("model provider");
  });

  it("shows None without tools and no disclosures", () => {
    const html = render(adminFacts({ effectiveHttpTools: [], effectiveConversationTools: [] }));
    expect(cell(html, "prop-http-tools")).toBe("None");
    expect(cell(html, "prop-history-tools")).toBe("None");
    expect(html).not.toContain("card-note\">HTTP tools");
    expect(html).not.toContain("own workspace");
  });

  it("shows user capability grants without tool names", () => {
    const userWorkspace: UserWorkspaceSummary = {
      id: workspace.id,
      name: workspace.name,
      available: true,
      usable: true,
      securityProfile: "workspace-sandboxed",
      networkPolicy: "managed-egress",
      capabilities: { httpTools: true, conversationHistory: false },
      disclosures: ["managed_egress"],
    };
    const state: UserConversationState = {
      id: summary.id,
      workspaceId: workspace.id,
      title: summary.title,
      model: null,
      status: "idle",
      createdAt: 1,
      lastActiveAt: 2,
      revision: 1,
      durable: true,
      contextUsage: null,
      messages: [],
      queue: { steering: [], followUp: [] },
      mutationLocked: false,
      securityProfile: "workspace-sandboxed",
      networkPolicy: "managed-egress",
      capabilities: { httpTools: true, conversationHistory: false },
      disclosures: ["managed_egress"],
    };
    const html = render(conversationFacts({ role: "user", conversation: state, summary: undefined, workspace: userWorkspace }));
    expect(html).toContain('aria-label="Conversation security: Sandboxed · Managed egress"');
    expect(cell(html, "prop-http-tools")).toBe("Enabled");
    expect(cell(html, "prop-history-tools")).toBe("Disabled");
    expect(html).not.toContain('class="pill"');
    expect(html).toContain("administrator-approved external destinations");
  });
});

describe("conversation properties usage card", () => {
  const assistant = (totalCost?: number): ConversationState["messages"][number] => ({
    id: `assistant-${totalCost ?? "free"}`,
    role: "assistant",
    content: [],
    usage: { inputTokens: 12_400, outputTokens: 800, ...(totalCost === undefined ? {} : { totalCost }) },
  } as ConversationState["messages"][number]);

  it("shows totals and a dash for unknown cost", () => {
    const free = render(adminFacts({ messages: [assistant()] }));
    expect(free).toContain('title="Totals for the loaded branch"');
    expect(free).toContain("<b>—</b><span>Cost</span>");
    expect(free).toContain("<b>1</b><span>Messages</span>");
    expect(free).toContain("<b>12k</b><span>Input tokens</span>");
    expect(free).toContain("<b>800</b><span>Output tokens</span>");

    const paid = render(adminFacts({ messages: [assistant(0.0159)] }));
    expect(paid).toContain("<b>$0.0159</b><span>Cost</span>");
  });

  it("shows created and updated dates", () => {
    const now = Date.now();
    const html = render({ ...adminFacts(), createdAt: now - 3 * 86_400_000, updatedAt: now - 5 * 60_000 });
    expect(html).toMatch(/<p class="card-note">Created [^<]+ · Updated 5m ago<\/p>/);
    expect(render({ ...adminFacts(), createdAt: null, updatedAt: now })).toContain('<p class="card-note">Updated now</p>');
  });

  it("replaces usage and security with closed placeholders", () => {
    const html = render(conversationFacts({
      role: "admin", conversation: undefined, summary: { ...summary, status: "closed" }, workspace,
    }));
    expect(html).toContain("Conversation closed — select it again to reopen.");
    expect(html).not.toContain('class="stats"');
    expect(html).toContain("<dt>Messages</dt><dd>7</dd>");
    expect(html).not.toContain("Conversation security:");
    expect(cell(html, "prop-http-tools")).toBe("—");
    expect(cell(html, "prop-history-tools")).toBe("—");
    expect(html).toContain("<dt>Profile</dt><dd>—</dd>");
    expect(html).toContain('<span class="context-meter is-empty">—</span>');
  });
});

describe("conversation properties rows", () => {
  it("links the owning scheduled run only when a handler is given", () => {
    const facts = adminFacts();
    const owned: ConversationFacts = { ...facts, status: { ...facts.status, ring: "scheduled", job: { jobId: "j", runId: "r" } } };
    expect(render(owned, () => undefined)).toContain(">View run</button>");
    expect(render(owned)).not.toContain("View run");
    expect(render(facts, () => undefined)).not.toContain("View run");
    expect(render(owned)).toContain("prop-status-scheduled");
  });

  it("shows elapsed time while running", () => {
    const facts = adminFacts();
    const html = render({ ...facts, status: { ...facts.status, ring: "running", label: "Running", active: true, since: Date.now() - 41_000 } });
    expect(html).toMatch(/Running · 4[12]s/);
  });

  it("lists participants with job avatars", () => {
    const html = render({
      ...adminFacts(),
      participants: [
        { key: "user:1", kind: "user", label: "alice" },
        { key: "job:2", kind: "job", label: "Nightly" },
      ],
    });
    expect(html).toContain('title="alice, Nightly">alice, Nightly</span>');
    expect(html).toContain('class="avatar is-job"');
    expect(render(adminFacts())).toContain('<dd class="prop-participants">—</dd>');
  });
});

describe("context meter", () => {
  it("shows compact legend, meter value and full-precision title", () => {
    const html = meter({ tokens: 14_144, contextWindow: 272_000, percent: 5.2 });
    expect(html).toContain("<span>14.1k / 272k</span><span>5.2%</span>");
    expect(html).toContain('role="meter"');
    expect(html).toContain('aria-valuenow="5.2"');
    expect(html).toContain('title="14,144 of 272,000 context tokens"');
    expect(html).toContain("width:5.2%");
    expect(html).toContain('class="context-meter"');
    expect(meter({ tokens: 111_000, contextWindow: 272_000, percent: 40.8 })).toContain("<span>41%</span>");
  });

  it("shows unknown usage after compaction", () => {
    const html = meter({ tokens: null, contextWindow: 272_000, percent: null });
    expect(html).toContain("<span>? / 272k</span><span>Unknown</span>");
    expect(html).toContain('title="Context usage unknown · 272,000 token window"');
    expect(html).not.toContain('role="meter"');
    expect(html).not.toContain("context-meter-fill");
  });

  it("warns at 70% and flags danger above 90%", () => {
    expect(meter({ tokens: 204_000, contextWindow: 272_000, percent: 75 })).toContain('class="context-meter is-warn"');
    expect(meter({ tokens: 258_400, contextWindow: 272_000, percent: 95 })).toContain('class="context-meter is-danger"');
  });
});
