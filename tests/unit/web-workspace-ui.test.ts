import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  PublicManagedEgressConfig,
  PublicSandboxConfig,
  PublicHttpTool,
  WorkspaceSummary,
} from "../../src/shared/protocol.js";
import { WorkspaceForm } from "../../src/web/src/components/WorkspaceForm.js";
import { conversationHistoryAvailability } from "../../src/web/src/components/conversation-history.js";
import {
  WorkspaceList,
  networkPolicyIssueLabel,
  workspaceUpdatePlan,
  securityDowngradeConfirmation,
  sortWorkspacesByMostRecentlyUsed,
  workspacePolicyIssueLabel,
  workspaceRemovalConfirmation,
} from "../../src/web/src/components/WorkspaceList.js";

const optionalConfig: PublicSandboxConfig = {
  mode: "optional",
  selectableProfiles: ["unrestricted", "workspace-sandboxed"],
  remoteProviderWarning: "Workspace content may still be sent to the configured model provider.",
  functionalProbeSucceeded: true,
};

const managedConfig: PublicManagedEgressConfig = {
  mode: "optional",
  selectablePolicies: ["isolated", "managed-egress"],
  policySets: [
    { id: "default", label: "Package registries", allowedDomainPatterns: ["registry.npmjs.org"], allowedPorts: [443] },
    { id: "web", label: "Example web", allowedDomainPatterns: ["**.example.com"], allowedPorts: [80, 443] },
  ],
  allowedDomainPatterns: ["**.example.com"],
  deniedDomainPatterns: ["blocked.example.com"],
  allowedPorts: [80, 443],
  supportedProtocols: ["http", "https-connect", "websocket", "websocket-secure", "socks5-tcp"],
  denyNonPublicAddresses: true,
  tlsInterception: false,
  disclosureWarning: "Tools may transmit workspace content to configured destinations.",
  functionalProbeSucceeded: true,
};

const httpTools: readonly PublicHttpTool[] = [{
  name: "network_brain_search",
  label: "Network Brain Search",
  description: "Search indexed infrastructure documentation.",
  method: "POST",
  url: "http://127.0.0.1:53147/v1/search",
}];

const workspace: WorkspaceSummary = {
  id: "workspace-1",
  name: "Deep Project",
  path: "/srv/projects/a/very/long/full/path/to/deep-project",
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
  updatedAt: 2,
  available: true,
  usable: true,
  policyIssue: null,
};

function sidebar(
  workspaces: readonly WorkspaceSummary[],
  selectedWorkspaceId: string | null,
  counts?: Readonly<Record<string, number>>,
): string {
  return renderToStaticMarkup(createElement(WorkspaceList, {
    workspaces,
    selectedWorkspaceId,
    ...(counts === undefined ? {} : { counts }),
    liveWorkspaceIds: new Set<string>(),
    connected: true,
    actionPending: false,
    publicSandboxConfig: optionalConfig,
    publicManagedEgressConfig: managedConfig,
    publicHttpTools: httpTools,
    onSelectWorkspace: () => undefined,
    onCreateWorkspace: async () => undefined,
    onUpdateWorkspace: async () => undefined,
    onRemoveWorkspace: async () => undefined,
  }));
}

function renderForm(
  publicSandboxConfig: PublicSandboxConfig,
  overrides: Partial<Parameters<typeof WorkspaceForm>[0]> = {},
): string {
  return renderToStaticMarkup(createElement(WorkspaceForm, {
    mode: "create",
    publicSandboxConfig,
    publicManagedEgressConfig: managedConfig,
    publicHttpTools: httpTools,
    publicSearchConfig: { mode: "optional", state: "ready", available: true, rerankAvailable: true },
    securityControlsLocked: false,
    submitting: false,
    error: null,
    onSubmit: async () => undefined,
    onCancel: () => undefined,
    ...overrides,
  }));
}

/** Text of each row's select button, skipping aria-hidden content: its accessible name. */
function rowNames(html: string): string[] {
  return [...html.matchAll(/<button class="workspace-select-button"[^>]*>([\s\S]*?)<\/button>/g)].map((match) =>
    (match[1] ?? "")
      .replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim());
}

describe("workspace list", () => {
  it("shows a known persisted conversation count without changing the row's accessible name", () => {
    const other = { ...workspace, id: "workspace-2", name: "Other", path: "/srv/other" };
    const without = sidebar([workspace, other], null);
    expect(without).not.toContain('class="count');
    const names = rowNames(without);
    expect(names).toEqual([`Deep Project ${workspace.path}`, "Other /srv/other"]);

    const html = sidebar([workspace, other], null, { "workspace-1": 7 });
    expect(html.match(/class="count workspace-count"/g)).toHaveLength(1);
    expect(html).toMatch(/<span class="visually-hidden"> \/srv\/projects[^<]*<\/span><span class="count workspace-count" aria-hidden="true">7<\/span><\/button>/);
    expect(rowNames(html)).toEqual(names);

    const unavailable = { ...workspace, available: false, usable: false };
    const zero = sidebar([unavailable], null, { "workspace-1": 0, toString: 3 });
    expect(zero).toContain('<small class="workspace-unavailable">Unavailable</small><span class="count workspace-count" aria-hidden="true">0</span>');
    expect(rowNames(zero)).toEqual(rowNames(sidebar([unavailable], null)));
    expect(sidebar([{ ...workspace, id: "constructor" }], null, {})).not.toContain('class="count');
  });


  it("labels management actions, keeps the path accessible, and shows no healthy-status badge", () => {
    const html = sidebar([workspace], workspace.id);

    expect(html).toContain('aria-labelledby="workspace-list-heading"');
    expect(html).toContain('aria-label="Add workspace"');
    expect(html).toContain(`title="${workspace.path}"`);
    expect(html).toMatch(new RegExp(`<span class="visually-hidden">\\s*${workspace.path}</span>`));
    expect(html).toContain('aria-label="Workspace actions for Deep Project"');
    expect(html).toContain('aria-label="Workspace info Deep Project"');
    expect(html).toContain('aria-label="Edit workspace Deep Project"');
    expect(html).toContain('aria-label="Remove workspace Deep Project"');
    expect(html).toMatch(/<button class="workspace-select-button"[^>]*aria-current="true"/);
    expect(html).not.toContain('class="workspace-usable"');
    expect(html).not.toContain(">Usable<");
    expect(html).not.toContain("workspace-unavailable");
    expect(html).not.toContain("workspace-policy-blocked");
  });

  it("marks only the selected row current", () => {
    const other = { ...workspace, id: "workspace-2", name: "Other" };
    const html = sidebar([workspace, other], other.id);
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="true" title="[^"]*"[^>]*>(?:(?!<\/button>).)*Other/s);
  });

  it("onboards when there are no workspaces", () => {
    const empty = sidebar([], null);
    expect(empty).toContain("Add your first workspace");
    expect(empty).not.toContain("workspace-select-button");
  });

  it("marks unavailable workspaces", () => {
    const html = sidebar([{ ...workspace, available: false, usable: false }], workspace.id);
    expect(html).toContain('<small class="workspace-unavailable">Unavailable</small>');
    expect(html).not.toContain("Policy blocked");
  });

  it("distinguishes policy blocks with redacted, actionable reasons", () => {
    const blocked = {
      ...workspace,
      usable: false,
      effectiveSecurityProfile: null,
      policyIssue: "outside_workspace_roots" as const,
    };
    const html = sidebar([blocked], blocked.id);

    expect(html).toContain(
      `<small class="workspace-policy-blocked" title="${workspacePolicyIssueLabel(blocked.policyIssue)}">Policy blocked</small>`,
    );
    expect(html).not.toContain(">Unavailable<");
    expect(workspacePolicyIssueLabel(blocked.policyIssue)).toContain("administrator-approved workspace roots");
    expect(networkPolicyIssueLabel("managed_egress_disabled")).toContain("disabled by the administrator");

    const networkBlocked = sidebar([{ ...blocked, policyIssue: null, networkPolicyIssue: "managed_egress_disabled" }], null);
    expect(networkBlocked).toContain(`title="${networkPolicyIssueLabel("managed_egress_disabled")}">Policy blocked`);
  });

  it("sorts workspaces by most recent use without disturbing unseen order", () => {
    const workspaces = [
      { ...workspace, id: "workspace-a", name: "A" },
      { ...workspace, id: "workspace-b", name: "B" },
      { ...workspace, id: "workspace-c", name: "C" },
    ];
    expect(sortWorkspacesByMostRecentlyUsed(workspaces, ["workspace-c", "workspace-a"])
      .map(({ id }) => id)).toEqual(["workspace-c", "workspace-a", "workspace-b"]);
    expect(workspaces.map(({ id }) => id)).toEqual(["workspace-a", "workspace-b", "workspace-c"]);
  });

  it("states retention and downgrade consequences explicitly", () => {
    expect(workspaceRemovalConfirmation(workspace)).toContain("will not be deleted");
    const warning = securityDowngradeConfirmation({
      ...workspace,
      securityProfile: "workspace-sandboxed",
      effectiveSecurityProfile: "workspace-sandboxed",
    });
    expect(warning).toContain("Workspace sandbox to Unrestricted");
    expect(warning).toContain("reduces protection");
  });
});

describe("workspace form", () => {
  it("renders accessible optional-mode controls defaulted to unrestricted", () => {
    const html = renderForm(optionalConfig, {
      error: "That workspace path is already registered.",
    });

    expect(html).toContain('aria-label="Create workspace"');
    expect(html).toContain("Directory path");
    expect(html).toContain("Security profile");
    expect(html).toContain("Workspace sandbox");
    expect(html).toContain('value="unrestricted" selected=""');
    expect(html).toContain("Store sessions in this workspace");
    expect(html).toContain('role="alert"');
  });

  it("renders the modal frame: header h2, scrolling body, error box and footer actions", () => {
    const html = renderForm(optionalConfig, { titleId: "workspace-title", error: "That workspace path is already registered." });

    expect(html).toMatch(/^<form class="workspace-form modal-frame" aria-label="Create workspace" aria-describedby="[^"]+-error">/);
    expect(html).toContain('<header class="modal-header"><h2 id="workspace-title">Add workspace</h2></header><div class="modal-body">');
    expect(html).not.toContain("<h3");
    expect(html).toMatch(/<div class="field"><label for="[^"]+-name">Name<\/label><input [^>]*data-initial-focus="true"[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<p class="field-help" id="[^"]+-path-help">The server must be able to read and search this directory\.<\/p>/);
    expect(html).toMatch(/<\/fieldset><label class="check-row workspace-storage-option"[\s\S]*<\/label><\/div><p class="error-box/);
    expect(html).toMatch(/<p class="error-box workspace-form-error" id="[^"]+-error" role="alert">That workspace path is already registered\.<\/p><footer class="modal-actions">/);
    expect(html).toMatch(/<footer class="modal-actions"><button class="btn" type="button">Cancel<\/button><button class="btn primary" type="submit">Add workspace<\/button><\/footer><\/form>$/);
    expect(html).toMatch(/<label class="check-row workspace-storage-option" for="[^"]+-storage"><input [^>]*type="checkbox"/);
    expect(html).not.toContain("primary-button");
    expect(html).not.toContain("eyebrow");
  });

  it("renders warnings as callouts, the destination disclosure as a fact grid and the edit summary with a wide issue row", () => {
    const html = renderForm({ ...optionalConfig, mode: "disabled", selectableProfiles: ["unrestricted"] }, {
      mode: "edit",
      initialValues: {
        ...workspace,
        securityProfile: "workspace-sandboxed",
        effectiveSecurityProfile: null,
      },
      securityControlsLocked: true,
    });
    expect(html).toContain('<p class="callout warn">Sandboxing is disabled.');
    expect(html).toContain('<p class="callout warn">Close this workspace’s live conversations before changing HTTP tool access.</p>');
    expect(html).toMatch(/<div class="workspace-fixed-value" aria-labelledby="[^"]+-security-label">Unrestricted<\/div>/);
    expect(html).toContain('<dl class="fact-grid workspace-profile-summary">');
    expect(html).toContain('<div class="is-wide"><dt>Network policy issue</dt>');
    expect(html).toContain('<button class="btn primary" type="submit">Save changes</button>');

    const managed = renderForm(optionalConfig, {
      mode: "edit",
      initialValues: {
        ...workspace,
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
        networkPolicySetId: "web",
        effectiveSecurityProfile: "workspace-sandboxed",
        effectiveNetworkPolicy: "managed-egress",
        effectiveNetworkPolicySetId: "web",
      },
    });
    expect(managed).toContain('<section class="field destination-policy-control">');
    expect(managed).toContain('<dl class="fact-grid destination-policy-disclosure"><div><dt>Allowed domains</dt><dd><code>**.example.com</code></dd></div>');
    expect(managed).toContain('<fieldset class="field-group workspace-mounts-control">');
    expect(managed).toContain('<div class="workspace-mounts-empty">No additional directories mounted.</div>');
    expect(managed).toContain('<button type="button" class="btn workspace-mount-add">');
  });

  it("renders each mount as one compact row with labelled controls and its guest path", () => {
    const html = renderForm(optionalConfig, {
      mode: "edit",
      initialValues: {
        ...workspace,
        securityProfile: "workspace-sandboxed",
        effectiveSecurityProfile: "workspace-sandboxed",
        effectiveNetworkPolicy: "isolated",
        mounts: [{ name: "shared-data", source: "/srv/shared", access: "read-write" }],
      },
    });
    expect(html).toContain('<div class="workspace-mounts-list"><div class="workspace-mount-columns" aria-hidden="true">');
    expect(html).toMatch(/<label class="visually-hidden" for="[^"]+-mount-source-0">Server directory<\/label>/);
    expect(html).toMatch(/<label class="visually-hidden" for="[^"]+-mount-name-0">Mount point name<\/label><div class="workspace-mount-name-input"><span aria-hidden="true">\/mounts\/<\/span><input [^>]*aria-describedby="([^"]+-mount-name-help)"/);
    expect(html).toMatch(/<label class="visually-hidden" for="[^"]+-mount-access-0">Access<\/label>/);
    expect(html).toContain('aria-label="Remove /mounts/shared-data"');
    expect(html).toContain('<code class="workspace-mount-path">/mounts/shared-data</code>');
    expect(html).toMatch(/<p class="field-help workspace-mount-name-help" id="[^"]+-mount-name-help">/);
    expect(html).toContain('<p class="callout warn workspace-mount-warning">Read-write mounts');
  });

  it("shows stored/effective values and locks path/profile while live", () => {
    const html = renderForm(optionalConfig, {
      mode: "edit",
      initialValues: {
        name: workspace.name,
        path: workspace.path,
        sessionStorage: workspace.sessionStorage,
        securityProfile: "unrestricted",
        networkPolicy: "isolated",
        networkPolicySetId: "default",
        effectiveSecurityProfile: "workspace-sandboxed",
        effectiveNetworkPolicy: "isolated",
        effectiveNetworkPolicySetId: null,
        networkPolicyIssue: null,
      },
      securityControlsLocked: true,
      submitting: true,
    });

    expect(html).toContain('aria-label="Edit workspace"');
    expect(html).toContain("Stored profile");
    expect(html).toContain("Effective profile");
    expect(html).toContain("Stored network type");
    expect(html).toContain("Effective network type");
    expect(html).toContain("Stored destination policy");
    expect(html).toContain("Effective destination policy");
    expect(html).toContain("Network policy issue");
    expect(html).toContain("Sandbox network");
    expect(html).toContain("Close this workspace’s live conversations");
    expect(html).toContain("Workspace sandbox");
    expect(html).not.toContain("Store sessions in this workspace");
  });

  it("shows stored managed policy and its separate issue while offering only server-selectable recovery", () => {
    const html = renderForm(optionalConfig, {
      mode: "edit",
      initialValues: {
        name: workspace.name,
        path: workspace.path,
        sessionStorage: workspace.sessionStorage,
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
        networkPolicySetId: "retired",
        effectiveSecurityProfile: "workspace-sandboxed",
        effectiveNetworkPolicy: null,
        effectiveNetworkPolicySetId: null,
        networkPolicyIssue: "managed_egress_policy_set_unavailable",
      },
      publicManagedEgressConfig: {
        ...managedConfig,
        mode: "disabled",
        selectablePolicies: ["isolated"],
        allowedDomainPatterns: [],
        functionalProbeSucceeded: false,
      },
    });

    expect(html).toContain("Managed egress — unavailable");
    expect(html).toContain("retired — unavailable");
    expect(html).toContain("stored destination policy is no longer available");
    expect(html).toContain('<option value="isolated">Isolated</option>');
    expect(html).not.toContain('<option value="managed-egress">Managed egress</option>');
  });

  it("shows only named destination sets and read-only normalized disclosures for managed egress", () => {
    const html = renderForm(optionalConfig, {
      mode: "edit",
      initialValues: {
        name: workspace.name,
        path: workspace.path,
        sessionStorage: workspace.sessionStorage,
        securityProfile: "workspace-sandboxed",
        networkPolicy: "managed-egress",
        networkPolicySetId: "web",
        effectiveSecurityProfile: "workspace-sandboxed",
        effectiveNetworkPolicy: "managed-egress",
        effectiveNetworkPolicySetId: "web",
        networkPolicyIssue: null,
      },
    });

    expect(html).toContain("Destination policy");
    expect(html).toContain("Package registries (default)");
    expect(html).toContain("Example web (web)");
    expect(html).toContain("**.example.com");
    expect(html).toContain("80, 443");
    expect(html).not.toContain('name="allowedDomains"');
    expect(html).not.toContain('name="allowedPorts"');
  });

  it("builds exact set-change and acknowledgement updates without destination rules", () => {
    const managed = {
      ...workspace,
      securityProfile: "workspace-sandboxed" as const,
      networkPolicy: "managed-egress" as const,
      effectiveSecurityProfile: "workspace-sandboxed" as const,
      effectiveNetworkPolicy: "managed-egress" as const,
      effectiveNetworkPolicySetId: "default",
    };
    const plan = workspaceUpdatePlan(managed, {
      name: managed.name,
      path: managed.path,
      sessionStorage: managed.sessionStorage,
      securityProfile: "workspace-sandboxed",
      mounts: [],
      networkPolicy: "managed-egress",
      networkPolicySetId: "web",
      enabledHttpTools: [],
    });

    expect(plan.addsNetworkExposure).toBe(true);
    expect(plan.changes).toEqual({
      name: managed.name,
      networkPolicySetId: "web",
      acknowledgeNetworkExposure: true,
    });
    expect(plan.changes).not.toHaveProperty("allowedDomains");
    expect(plan.changes).not.toHaveProperty("allowedPorts");
  });

  it("plans mount updates and acknowledges newly writable host directories", () => {
    const sandboxed = {
      ...workspace,
      securityProfile: "workspace-sandboxed" as const,
      effectiveSecurityProfile: "workspace-sandboxed" as const,
      effectiveNetworkPolicy: "isolated" as const,
      mounts: [{ name: "shared", source: "/srv/shared", access: "read-only" as const }],
    };
    const plan = workspaceUpdatePlan(sandboxed, {
      name: sandboxed.name,
      path: sandboxed.path,
      sessionStorage: sandboxed.sessionStorage,
      securityProfile: sandboxed.securityProfile,
      mounts: [{ name: "shared", source: "/srv/shared", access: "read-write" }],
      networkPolicy: sandboxed.networkPolicy,
      networkPolicySetId: sandboxed.networkPolicySetId,
      enabledHttpTools: [],
    });

    expect(plan.addsWritableMounts).toBe(true);
    expect(plan.changes).toMatchObject({
      mounts: [{ name: "shared", source: "/srv/shared", access: "read-write" }],
      acknowledgeWritableMounts: true,
    });
  });

  it("discloses fixed parent-owned HTTP tools and defaults them off", () => {
    const html = renderForm(optionalConfig);

    expect(html).toContain("Parent-owned HTTP tools");
    expect(html).toContain("Network Brain Search");
    expect(html).toContain("Search indexed infrastructure documentation.");
    expect(html).toContain("POST http://127.0.0.1:53147/v1/search");
    expect(html).toContain("outside workspace sandbox networking");
    expect(html).not.toMatch(/type="checkbox" checked=""[^>]*\/?>\s*<span[^>]*><strong>Network Brain Search/);
    expect(html).toMatch(/<label class="check-row workspace-option"><input type="checkbox"\/><span class="workspace-option-text"><strong>Network Brain Search/);
  });

  it("plans changed HTTP tool authority but omits an unchanged selection", () => {
    const selected = { ...workspace, enabledHttpTools: ["network_brain_search"] };
    const baseValues = {
      name: selected.name,
      path: selected.path,
      sessionStorage: selected.sessionStorage,
      securityProfile: selected.securityProfile,
      mounts: selected.mounts,
      networkPolicy: selected.networkPolicy,
      networkPolicySetId: selected.networkPolicySetId,
    };

    expect(workspaceUpdatePlan(selected, {
      ...baseValues,
      enabledHttpTools: ["network_brain_search"],
    }).changes).not.toHaveProperty("enabledHttpTools");
    expect(workspaceUpdatePlan(selected, {
      ...baseValues,
      enabledHttpTools: [],
    }).changes).toMatchObject({ enabledHttpTools: [] });
  });

  it("shows unavailable stored selections and locks tool authority while live", () => {
    const html = renderForm(optionalConfig, {
      mode: "edit",
      initialValues: {
        name: workspace.name,
        path: workspace.path,
        sessionStorage: workspace.sessionStorage,
        securityProfile: workspace.securityProfile,
        mounts: [],
        networkPolicy: workspace.networkPolicy,
        networkPolicySetId: workspace.networkPolicySetId,
        effectiveSecurityProfile: workspace.effectiveSecurityProfile,
        effectiveNetworkPolicy: workspace.effectiveNetworkPolicy,
        effectiveNetworkPolicySetId: workspace.effectiveNetworkPolicySetId,
        networkPolicyIssue: null,
        enabledHttpTools: ["retired_search"],
        effectiveHttpTools: [],
      },
      securityControlsLocked: true,
    });

    expect(html).toContain("retired_search — unavailable");
    expect(html).toContain("Uncheck it to remove the selection");
    expect(html).toContain("Close this workspace’s live conversations before changing HTTP tool access");
    expect(html).toMatch(/<fieldset[^>]*class="field-group workspace-http-tools-control"[^>]*disabled=""/);
  });

  it("defaults history off and discloses global cached dialogue, parent execution and provider use", () => {
    const html = renderForm(optionalConfig);
    expect(html).toMatch(/type="checkbox" aria-label="Enable conversation history"\s*\/>/);
    expect(html).toContain("cached user/assistant dialogue only from this conversation’s own workspace");
    expect(html).toContain("outside workspace sandboxing");
    expect(html).toContain("model provider; search may also use optional provider reranking");
    expect(html).toContain("conversation_search");
    expect(html).toContain("conversation_read");
  });

  it("locks history authority while live without dropping the stored/effective selection", () => {
    const html = renderForm(optionalConfig, {
      mode: "edit", initialValues: { ...workspace, conversationToolsEnabled: true,
        effectiveConversationTools: ["conversation_search", "conversation_read"] },
      securityControlsLocked: true,
    });
    expect(html).toMatch(/class="field-group workspace-conversation-tools-control"[^>]*disabled=""/);
    expect(html).toContain('aria-label="Enable conversation history" checked=""');
    expect(html).toContain("before changing conversation history access");
    expect(html).toContain("Stored conversation history</dt><dd>Enabled");
    expect(html).toContain("Effective conversation tools</dt><dd>conversation_search, conversation_read");
  });

  it("preserves an unavailable selection and permits removal, but not a new disabled-mode grant", () => {
    const publicSearchConfig = { mode: "disabled", state: "disabled", available: false, rerankAvailable: false } as const;
    const html = renderForm(optionalConfig, { mode: "edit", publicSearchConfig,
      initialValues: { ...workspace, conversationToolsEnabled: true } });
    expect(html).toContain('aria-label="Enable conversation history" checked=""');
    expect(html).not.toMatch(/aria-label="Enable conversation history"[^>]*disabled/);
    expect(html).toContain("stored selection is retained");
    expect(html).toContain("Uncheck to remove the stored selection");
    expect(html).toContain("Effective conversation tools</dt><dd>None");
    expect(renderForm(optionalConfig, { publicSearchConfig })).toMatch(/aria-label="Enable conversation history" disabled=""/);
    expect(renderForm(optionalConfig, { publicSearchConfig: undefined })).toContain("search configuration unavailable");
  });

  it.each(["initializing", "unavailable", "closed"] as const)("keeps history selectable in optional %s state", (state) => {
    const publicSearchConfig = { mode: "optional", state, available: false, rerankAvailable: false } as const;
    const html = renderForm(optionalConfig, { publicSearchConfig });
    expect(html).not.toMatch(/aria-label="Enable conversation history"[^>]*disabled/);
    expect(conversationHistoryAvailability(publicSearchConfig)).toContain("selected tools remain granted but calls may fail");
  });

  it("sends true/false history changes and omits unchanged authority for live name-only edits", () => {
    const selected = { ...workspace, conversationToolsEnabled: true };
    expect(workspaceUpdatePlan(workspace, { ...workspace, conversationToolsEnabled: true }).changes)
      .toStrictEqual({ name: workspace.name, conversationToolsEnabled: true });
    expect(workspaceUpdatePlan(selected, { ...selected, conversationToolsEnabled: false }).changes)
      .toStrictEqual({ name: workspace.name, conversationToolsEnabled: false });
    expect(workspaceUpdatePlan(selected, { ...selected, name: "Renamed" }).changes)
      .toStrictEqual({ name: "Renamed" });
  });

  it("implements disabled, optional, and required profile semantics", () => {
    const disabled = renderForm({
      ...optionalConfig,
      mode: "disabled",
      selectableProfiles: ["unrestricted"],
      functionalProbeSucceeded: false,
    });
    expect(disabled).toContain("Unrestricted");
    expect(disabled).not.toContain("<select");

    const required = renderForm({
      ...optionalConfig,
      mode: "required",
      selectableProfiles: ["workspace-sandboxed"],
    });
    expect(required).toContain("Workspace sandbox");
    expect(required).toContain("server requires Workspace sandbox");
    expect(required).toContain("Sandbox network");
    expect(required).toContain("Managed egress");
    expect(required.match(/<select/g)).toHaveLength(1);
  });
});
