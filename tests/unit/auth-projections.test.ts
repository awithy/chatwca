import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory } from "../../src/server/auth/accounts.js";
import { AuthorizationService } from "../../src/server/auth/authorization.js";
import { RoleProjections } from "../../src/server/auth/projections.js";
import { SESSION_LIFETIME_MS, SessionService } from "../../src/server/auth/sessions.js";
import { openDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import {
  RoleConfigResponseSchema, ServerMessageSchema, UserConfigSchema, UserWorkspacesMessageSchema,
  type PublicConfig, type UserWorkspacesMessage,
} from "../../src/shared/protocol.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const ALICE = "member-alice";
const BOB = "member-bob";
const PRIVATE = "private-admin-canary";
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function publicConfig(): PublicConfig {
  return {
    maxImages: 4, maxImageBytes: 1024, maxTotalImageBytes: 4096,
    sandbox: { mode: "optional", selectableProfiles: ["unrestricted", "workspace-sandboxed"],
      remoteProviderWarning: PRIVATE, functionalProbeSucceeded: true },
    managedEgress: { mode: "optional", selectablePolicies: ["isolated", "managed-egress"],
      policySets: [{ id: "default", label: PRIVATE, allowedDomainPatterns: [PRIVATE], allowedPorts: [443] }],
      allowedDomainPatterns: [PRIVATE], deniedDomainPatterns: [PRIVATE], allowedPorts: [443],
      supportedProtocols: ["http"], denyNonPublicAddresses: true, tlsInterception: false,
      disclosureWarning: PRIVATE, functionalProbeSucceeded: true },
    httpTools: [{ name: "private_tool", label: PRIVATE, description: PRIVATE, method: "POST", url: `https://${PRIVATE}` }],
    jobs: { schedulerAvailable: true, hooksAvailable: true, scriptRoots: [`/${PRIVATE}`],
      minIntervalMinutes: 1, maxIntervalMinutes: 525_600, supportedTimeZones: ["UTC"],
      hostAuthorityWarning: PRIVATE, unattendedUsageWarning: PRIVATE },
    search: { mode: "optional", state: "ready", available: true, rerankAvailable: false },
  };
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "chatwca-auth-projections-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, "work");
  const data = path.join(root, "data");
  const pi = path.join(root, "pi");
  for (const directory of [data, pi, ...["one", "two", "open"].map((name) => path.join(work, name))]) {
    mkdirSync(directory, { recursive: true });
  }
  const database = openDatabase(data, ":memory:");
  cleanups.push(() => database.close());
  const document = accountDocument();
  document.users.push({ id: BOB, username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH });
  const accounts = new AccountDirectory(document);
  let now = 1_000;
  const sessions = new SessionService(accounts, () => now);
  cleanups.push(() => sessions.dispose());
  const admin = sessions.issue("operator");
  const alice = sessions.issue(ALICE);
  const bob = sessions.issue(BOB);
  let id = 0;
  const workspaces = new WorkspaceRepository(database.connection, {
    uuid: () => `workspace-${++id}`,
    policy: { mode: "optional", workspaceRoots: [work], dataDirectory: data, piAgentDirectory: pi, readOnlyMounts: [] },
  });
  const one = workspaces.create({ name: "One", path: path.join(work, "one"), securityProfile: "workspace-sandboxed" });
  const two = workspaces.create({ name: "Two", path: path.join(work, "two"), securityProfile: "workspace-sandboxed" });
  const open = workspaces.create({ name: "Open", path: path.join(work, "open"), securityProfile: "unrestricted" });
  const memberships = new MembershipRepository(database.connection, accounts);
  memberships.replace(one.id, [ALICE]);
  memberships.replace(two.id, [BOB]);
  const sandboxReady = vi.fn(() => true);
  const authorization = new AuthorizationService({ accounts, sessions, memberships, workspaces, sandboxReady,
    registry: { get: () => undefined }, history: { resolve: vi.fn() } });
  cleanups.push(() => authorization.dispose());
  const source = publicConfig();
  const config = vi.fn(() => source);
  const projections = new RoleProjections({ authorization, workspaces, config });
  return { root, sessions, admin, alice, bob, workspaces, one, two, open, memberships, sandboxReady, authorization,
    source, config, projections, expire: () => { now += SESSION_LIFETIME_MS; } };
}

const changed = expect.objectContaining({ code: "access_changed" });
const unauthenticated = expect.objectContaining({ code: "authentication_required" });

describe("RoleProjections configuration", () => {
  it("returns detached full admin configuration and an explicit minimal user allowlist", () => {
    const s = setup();
    const admin = s.projections.config(s.admin.session.id);
    const user = s.projections.config(s.alice.session.id);
    expect(admin.response).toEqual({ role: "admin", config: s.source });
    expect(admin.response.config).not.toBe(s.source);
    expect(user.response).toEqual({ role: "user", config: {
      maxImages: 4, maxImageBytes: 1024, maxTotalImageBytes: 4096, search: s.source.search,
      disclosures: ["remote_provider_execution", "administrator_data_grants"],
    } });
    expect(JSON.stringify(user.response)).not.toContain(PRIVATE);
    for (const result of [admin, user]) {
      expect(Value.Check(RoleConfigResponseSchema, result.response)).toBe(true);
      expect(Object.isFrozen(result.response.config.search)).toBe(true);
      expect(Object.isFrozen(result.response.config)).toBe(true);
      result.recheck();
    }
    s.source.search!.state = "unavailable";
    expect(user.response.config.search!.state).toBe("ready");
    expect(admin.response.config.search!.state).toBe("ready");
  });

  it("does not touch admin-only fields or serialize arbitrary settings for a user", () => {
    const s = setup();
    for (const field of ["sandbox", "managedEgress", "httpTools", "jobs", "toJSON"]) {
      Object.defineProperty(s.source, field, { get: () => { throw new Error(PRIVATE); } });
    }
    expect(() => s.projections.config(s.alice.session.id)).not.toThrow();
    expect(() => s.projections.config(s.admin.session.id)).toThrow(expect.objectContaining({ code: "internal_error" }));
  });

  it("strips unexpected nested search fields rather than exposing global diagnostics", () => {
    const s = setup();
    Object.assign(s.source.search!, { databaseUrl: PRIVATE, globalCount: 345, lastError: PRIVATE });
    const user = s.projections.config(s.alice.session.id);
    expect(user.response.config.search).toEqual({ mode: "optional", state: "ready", available: true, rerankAvailable: false });
    expect(JSON.stringify(user.response)).not.toContain(PRIVATE);
  });

  it("keeps disabled/absent optional search capability without consulting corpus counts", () => {
    const s = setup();
    delete s.source.search;
    expect(s.projections.config(s.alice.session.id).response.config).not.toHaveProperty("search");
    s.source.search = { mode: "disabled", state: "disabled", available: false, rerankAvailable: false };
    expect(s.projections.config(s.alice.session.id).response.config.search).toEqual(s.source.search);
  });

  it("rejects invalid session handles before accessing settings", () => {
    const s = setup();
    for (const handle of ["", "guessed", s.alice.token]) {
      expect(() => s.projections.config(handle)).toThrow(unauthenticated);
    }
    expect(s.config).not.toHaveBeenCalled();
  });

  it("rechecks logout during settings production and before final delivery", () => {
    const s = setup();
    const before = s.projections.config(s.alice.session.id);
    s.config.mockImplementation(() => { s.sessions.logout(s.alice.token); return s.source; });
    expect(() => s.projections.config(s.alice.session.id)).toThrow(unauthenticated);
    expect(before.recheck).toThrow(unauthenticated);
    // Another device/account remains active; no shared work is aborted.
    expect(() => s.projections.config(s.bob.session.id)).not.toThrow();
  });

  it("fails safely for malformed projected settings without echoing their values", () => {
    const s = setup();
    Object.assign(s.source, { maxImages: PRIVATE });
    try {
      s.projections.config(s.alice.session.id);
      expect.fail("must reject malformed settings");
    } catch (error) {
      expect(error).toMatchObject({ code: "internal_error" });
      expect(String(error)).not.toContain(PRIVATE);
    }
  });
});

describe("RoleProjections workspace lists", () => {
  it("produces full admin views and disjoint read-only user lists without host configuration", () => {
    const s = setup();
    const admin = s.projections.workspaces(s.admin.session.id, "admin-request");
    expect(admin.response).toEqual({ type: "workspaces", requestId: "admin-request",
      workspaces: s.workspaces.list().sort((a, b) => a.id.localeCompare(b.id)) });
    for (const [login, own, foreign] of [[s.alice, s.one, s.two], [s.bob, s.two, s.one]] as const) {
      const result = s.projections.workspaces(login.session.id, "user-request");
      expect(result.response).toMatchObject({ type: "user.workspaces", requestId: "user-request", workspaces: [{ id: own.id, name: own.name }] });
      expect(result.response.workspaces).toHaveLength(1);
      const json = JSON.stringify(result.response);
      expect(json).not.toContain(foreign.id);
      expect(json).not.toContain(s.open.id);
      expect(json).not.toContain(s.root);
      for (const field of ["mounts", "sessionDirectory", "sessionStorage", "networkPolicySetId", "effectiveHttpTools", "members", "passwordHash"]) {
        expect(json).not.toContain(`"${field}"`);
      }
      expect(Value.Check(UserWorkspacesMessageSchema, result.response)).toBe(true);
      expect(Value.Check(ServerMessageSchema, result.response)).toBe(true);
      expect(Object.isFrozen(result.response.workspaces[0])).toBe(true);
      result.recheck();
    }
  });

  it("reports only effective tool capabilities and static network disclosures", () => {
    const s = setup();
    const summary = s.workspaces.get(s.one.id);
    vi.spyOn(s.workspaces, "get").mockReturnValue({ ...summary,
      effectiveNetworkPolicy: "managed-egress", effectiveHttpTools: ["private_tool"],
      effectiveConversationTools: ["conversation_search", "conversation_read"],
    });
    const result = s.projections.workspaces(s.alice.session.id).response as UserWorkspacesMessage;
    expect(result.workspaces[0]).toEqual({ id: s.one.id, name: "One", available: true, usable: true,
      securityProfile: "workspace-sandboxed", networkPolicy: "managed-egress",
      capabilities: { httpTools: true, conversationHistory: true },
      disclosures: ["remote_provider_execution", "administrator_data_grants", "managed_egress"],
    });
    expect(JSON.stringify(result)).not.toContain("private_tool");
  });

  it("retains the original complete multi-workspace collection receipt across revoke/regrant", () => {
    const s = setup();
    s.memberships.replace(s.two.id, [ALICE, BOB]);
    const result = s.projections.workspaces(s.alice.session.id);
    expect(result.response.workspaces.map((item) => item.id)).toEqual([s.one.id, s.two.id]);
    expect(JSON.stringify(result.response)).not.toContain(s.root);
    s.memberships.replace(s.two.id, [BOB]);
    s.memberships.replace(s.two.id, [ALICE, BOB]);
    expect(result.recheck).toThrow(changed);
    const fresh = s.projections.workspaces(s.alice.session.id);
    expect(fresh.response).toEqual(result.response);
    expect(fresh.recheck).not.toThrow();
  });

  it("captures empty sets without treating no grants as global access", () => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const result = s.projections.workspaces(s.alice.session.id);
    expect(result.response).toEqual({ type: "user.workspaces", workspaces: [] });
    result.recheck();
    s.memberships.replace(s.one.id, [ALICE]);
    expect(result.recheck).toThrow(changed);
  });

  it("excludes grants during sandbox failure and invalidates captured lists", () => {
    const s = setup();
    const result = s.projections.workspaces(s.alice.session.id);
    s.sandboxReady.mockReturnValue(false);
    expect(s.projections.workspaces(s.alice.session.id).response.workspaces).toEqual([]);
    expect(result.recheck).toThrow(changed);
    expect(s.projections.workspaces(s.admin.session.id).response.workspaces).toHaveLength(3);
  });

  it("keeps the original generation through revoke/regrant and unrelated changes", () => {
    const s = setup();
    const user = s.projections.workspaces(s.alice.session.id);
    const admin = s.projections.workspaces(s.admin.session.id);
    s.memberships.replace(s.one.id, []);
    s.memberships.replace(s.one.id, [ALICE]);
    expect(user.recheck).toThrow(changed);
    expect(admin.recheck).not.toThrow();
    const fresh = s.projections.workspaces(s.alice.session.id);
    s.memberships.replace(s.two.id, []);
    expect(fresh.recheck).toThrow(changed);
  });

  it("detects workspace changes even when the minimal visible view would be equal", () => {
    const s = setup();
    const result = s.projections.workspaces(s.alice.session.id);
    const relocated = path.join(s.root, "work", "relocated");
    mkdirSync(relocated);
    s.workspaces.update(s.one.id, { path: relocated });
    expect(s.projections.workspaces(s.alice.session.id).response).toEqual(result.response);
    expect(result.recheck).toThrow(changed);
    expect(Object.isFrozen((result.response as UserWorkspacesMessage).workspaces[0]!.capabilities)).toBe(true);
  });

  it("rechecks after repository projection to catch synchronous access changes", () => {
    const s = setup();
    const projections = new RoleProjections({ authorization: s.authorization, config: s.config, workspaces: { get: (id) => {
      const summary = s.workspaces.get(id);
      s.memberships.replace(s.one.id, []);
      s.memberships.replace(s.one.id, [ALICE]);
      return summary;
    } } });
    expect(() => projections.workspaces(s.alice.session.id)).toThrow(changed);
  });

  it("rejects a mismatched repository identity", () => {
    const s = setup();
    const projections = new RoleProjections({ authorization: s.authorization, config: s.config,
      workspaces: { get: () => s.workspaces.get(s.two.id) } });
    expect(() => projections.workspaces(s.alice.session.id)).toThrow(changed);
  });

  it("expires both config and empty workspace receipts, including after service disposal", () => {
    const s = setup();
    s.memberships.replace(s.one.id, []);
    const config = s.projections.config(s.alice.session.id);
    const list = s.projections.workspaces(s.alice.session.id);
    s.expire();
    expect(config.recheck).toThrow(unauthenticated);
    expect(list.recheck).toThrow(unauthenticated);
    s.authorization.dispose();
    expect(() => s.projections.workspaces(s.admin.session.id)).toThrow(unauthenticated);
  });

  it("requires valid request correlation and never serializes callbacks/receipts", () => {
    const s = setup();
    for (const requestId of ["", "x".repeat(129)]) {
      expect(() => s.projections.workspaces(s.alice.session.id, requestId)).toThrow();
    }
    const result = s.projections.workspaces(s.alice.session.id, "r1");
    expect(JSON.stringify(result.response)).not.toMatch(/recheck|principal|sessionId|workspaceIds/u);
    expect(Object.isFrozen(result.response.workspaces)).toBe(true);
  });
});

describe("closed user projection wire schemas", () => {
  it("rejects full admin config and unexpected nested fields in user views", () => {
    const s = setup();
    expect(Value.Check(UserConfigSchema, s.source)).toBe(false);
    expect(Value.Check(RoleConfigResponseSchema, { role: "user", config: s.source })).toBe(false);
    const config = s.projections.config(s.alice.session.id).response.config;
    expect(Value.Check(UserConfigSchema, { ...config, jobs: s.source.jobs })).toBe(false);
    expect(Value.Check(UserConfigSchema, { ...config, search: { ...config.search, count: 1 } })).toBe(false);
    const message = s.projections.workspaces(s.alice.session.id).response as UserWorkspacesMessage;
    const workspace = message.workspaces[0]!;
    for (const injection of [{ path: "/secret" }, { members: [BOB] }, { capabilities: { ...workspace.capabilities, toolCatalog: PRIVATE } }]) {
      expect(Value.Check(UserWorkspacesMessageSchema, { ...message, workspaces: [{ ...workspace, ...injection }] })).toBe(false);
    }
    expect(Value.Check(UserWorkspacesMessageSchema, { type: "user.workspaces", workspaces: s.workspaces.list() })).toBe(false);
  });
});
