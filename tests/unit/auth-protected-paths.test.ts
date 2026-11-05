import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthConfigurationError } from "../../src/server/auth/accounts.js";
import { AuthFileProtection } from "../../src/server/auth/protected-paths.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type ChatWcaDatabase } from "../../src/server/database.js";
import { JobHookPathAdmission } from "../../src/server/job-hook-path.js";
import { loadSandboxConfig } from "../../src/server/sandbox/config.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";

const roots: string[] = [];
const databases: ChatWcaDatabase[] = [];
function setup() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "chatwca-auth-paths-")));
  roots.push(root);
  const directory = (name: string) => {
    const result = path.join(root, name);
    mkdirSync(result, { recursive: true });
    return result;
  };
  const credentials = directory("operator");
  const filename = path.join(credentials, "accounts.json");
  writeFileSync(filename, "sensitive credential fixture");
  return { root, directory, credentials, filename, protection: new AuthFileProtection(filename) };
}
function repository(protection?: AuthFileProtection, mode: "disabled" | "optional" = "disabled", sandboxAdmission?: { admit: () => Promise<void>; admitMount: () => Promise<void> }) {
  const db = openDatabase("/tmp", ":memory:");
  databases.push(db);
  const options = {
    uuid: () => "workspace",
    policy: {
      mode, workspaceRoots: [], dataDirectory: "/not-mounted/chatwca-data", piAgentDirectory: "/not-mounted/pi-agent", readOnlyMounts: [],
      ...(protection === undefined ? {} : { authFileProtection: protection }),
    },
    ...(sandboxAdmission === undefined ? {} : { sandboxAdmission }),
  };
  return { db, repo: new WorkspaceRepository(db.connection, options), options };
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("authentication file path protection", () => {
  it("keeps absolute configured, canonical and canonical-parent alias names private and immutable", () => {
    const { root, directory, filename } = setup();
    const aliases = directory("aliases");
    symlinkSync(filename, path.join(aliases, "users.json"));
    symlinkSync(aliases, path.join(root, "directory-alias"));
    const protection = new AuthFileProtection("directory-alias/users.json", root);
    expect(protection.paths()).toEqual([
      path.join(root, "directory-alias/users.json"), path.join(aliases, "users.json"), filename,
    ]);
    expect(Object.isFrozen(protection.paths())).toBe(true);
    expect(JSON.stringify(protection)).toBe("{}");
  });

  it.each(["", " missing ", "missing", "operator", "null\0byte"])("rejects invalid/non-file input without path diagnostics: %j", (name) => {
    const { root } = setup();
    expect(() => new AuthFileProtection(name, root)).toThrow(AuthConfigurationError);
    try { new AuthFileProtection(name, root); } catch (error) {
      expect(String(error)).not.toContain(root);
      expect(error).not.toHaveProperty("cause");
    }
  });

  it("rejects exact, parent, descendant, symlink, and nonexistent-descendant grants but allows sibling prefixes", () => {
    const { root, directory, credentials, filename, protection } = setup();
    const alias = path.join(root, "credential-alias");
    symlinkSync(credentials, alias);
    for (const exposed of [root, credentials, filename, `${filename}/child`, alias, path.join(alias, "accounts.json")]) {
      expect(() => protection.assertNoExposure([exposed])).toThrow(AuthConfigurationError);
    }
    expect(() => protection.assertNoExposure([directory("operator-other"), `${filename}.backup`])).not.toThrow();
  });

  it("protects a leaf alias in the canonical parent as well as its target", () => {
    const { root, directory, filename } = setup();
    const aliases = directory("aliases");
    symlinkSync(filename, path.join(aliases, "users.json"));
    symlinkSync(aliases, path.join(root, "parent-alias"));
    const protection = new AuthFileProtection(path.join(root, "parent-alias/users.json"));
    expect(() => protection.assertNoExposure([aliases])).toThrow(AuthConfigurationError);
  });

  it("permits atomic replacement at the same filename, but fails closed on deletion or alias retargeting", () => {
    const { root, filename, protection } = setup();
    const replacement = path.join(root, "replacement");
    writeFileSync(replacement, "new credential fixture");
    renameSync(replacement, filename);
    expect(() => protection.paths()).not.toThrow();
    const alias = path.join(root, "alias");
    symlinkSync(filename, alias);
    const aliased = new AuthFileProtection(alias);
    writeFileSync(replacement, "other credentials");
    unlinkSync(alias);
    symlinkSync(replacement, alias);
    expect(() => aliased.paths()).toThrow(AuthConfigurationError);
    expect(() => aliased.assertNoExposure(["/unrelated"])).toThrow(AuthConfigurationError);
    unlinkSync(filename);
    expect(() => protection.paths()).toThrow(AuthConfigurationError);
  });

  it("revalidates global mount identity and rejects configured parent mounts", () => {
    const { root, directory, filename, protection } = setup();
    const safe = directory("runtime");
    // /tmp destinations are independently forbidden by the sandbox config
    // parser. Use the already-parsed shape to exercise auth admission itself.
    const config = { ...loadSandboxConfig({ CHATWCA_SANDBOX_MODE: "optional" }), readOnlyMounts: [{ source: safe, destination: safe, kind: "directory" as const }] };
    expect(() => protection.assertSandboxSafe(config)).not.toThrow();
    expect(() => protection.assertSandboxSafe({ ...config, readOnlyMounts: [{ source: root, destination: root, kind: "directory" }] })).toThrow(AuthConfigurationError);
    rmSync(safe, { recursive: true });
    symlinkSync(path.dirname(filename), safe);
    expect(() => protection.assertSandboxSafe(config)).toThrow(AuthConfigurationError);
  });

  it("checks implicit /usr and managed CA bindings as well as mount destinations", () => {
    const { root } = setup();
    const usrAlias = path.join(root, "usr-alias");
    symlinkSync("/usr/bin/env", usrAlias);
    const protection = new AuthFileProtection(usrAlias);
    expect(() => protection.assertSandboxSafe(loadSandboxConfig({ CHATWCA_SANDBOX_MODE: "optional" }))).toThrow(AuthConfigurationError);
    expect(() => protection.assertSandboxSafe(loadSandboxConfig({}))).not.toThrow();
    const caFile = path.join(root, "cert.pem");
    writeFileSync(caFile, "credentials");
    const caProtection = new AuthFileProtection(caFile);
    // A destination overlap is forbidden even when source names do not overlap.
    const config = loadSandboxConfig({ CHATWCA_SANDBOX_MODE: "optional" });
    const check = vi.spyOn(caProtection, "assertNoExposure");
    caProtection.assertSandboxSafe(config, true);
    expect(check).toHaveBeenCalledWith(["/usr", "/etc/ssl/certs"]);
    expect(() => caProtection.assertSandboxSafe({ ...config, readOnlyMounts: [{ source: "/usr", destination: root, kind: "directory" }] }, true)).toThrow(AuthConfigurationError);
  });

  it("parses optional path protection in server configuration without enabling authentication", () => {
    const { root, filename } = setup();
    expect(loadConfig({}, root).authFileProtection).toBeUndefined();
    const config = loadConfig({ CHATWCA_USERS_FILE: "operator/accounts.json" }, root);
    expect(config.authFileProtection?.paths()).toContain(filename);
    expect(() => loadConfig({ CHATWCA_USERS_FILE: "/usr/bin/env", CHATWCA_SANDBOX_MODE: "optional" }, root)).toThrow(AuthConfigurationError);
  });

  it.each(["unrestricted", "workspace-sandboxed"] as const)("rejects workspace roots and workspace mounts containing credentials for %s", (securityProfile) => {
    const { root, directory, credentials, protection } = setup();
    const { repo } = repository(protection, "optional");
    const alias = path.join(root, "operator-alias");
    symlinkSync(credentials, alias);
    for (const target of [root, credentials, alias]) {
      expect(() => repo.create({ name: "Unsafe", path: target, securityProfile })).toThrow(expect.objectContaining({ code: "sandbox_workspace_rejected" }));
    }
    const project = directory("project");
    expect(() => repo.create({ name: "Unsafe mount", path: project, securityProfile, mounts: [{ name: "credentials", source: alias, access: "read-only" }] })).toThrow(expect.objectContaining({ code: "invalid_workspace_mount" }));
    const workspace = repo.create({ name: "Safe", path: project, securityProfile });
    expect(() => repo.update(workspace.id, { path: credentials })).toThrow(expect.objectContaining({ code: "sandbox_workspace_rejected" }));
    expect(repo.get(workspace.id)).toMatchObject({ path: project, usable: true });
  });

  it("marks persisted unrestricted overlaps unusable and rejects history admission after restart", async () => {
    const { credentials, protection } = setup();
    const { db, repo, options } = repository();
    repo.create({ name: "Existing", path: credentials });
    const restarted = new WorkspaceRepository(db.connection, { ...options, policy: { ...options.policy, authFileProtection: protection } });
    expect(restarted.get("workspace")).toMatchObject({ available: true, usable: false, policyIssue: "protected_path_overlap" });
    expect(() => restarted.requireAvailable("workspace")).toThrow(expect.objectContaining({ code: "workspace_unavailable" }));
    await expect(restarted.requireUsable("workspace")).rejects.toMatchObject({ code: "workspace_unavailable" });
  });

  it("invalidates even unrelated workspace admission when the configured credential alias moves", async () => {
    const { root, directory, filename } = setup();
    const alias = path.join(root, "users.json");
    symlinkSync(filename, alias);
    const protection = new AuthFileProtection(alias);
    const { repo } = repository(protection);
    repo.create({ name: "Safe", path: directory("project") });
    unlinkSync(alias);
    symlinkSync(path.join(root, "missing"), alias);
    expect(repo.get("workspace")).toMatchObject({ usable: false, policyIssue: "protected_path_overlap" });
    await expect(repo.requireUsable("workspace")).rejects.toMatchObject({ code: "workspace_unavailable" });
  });

  it("rechecks credential identity after asynchronous runtime path admission", async () => {
    const { directory, filename, protection } = setup();
    const admission = { admit: vi.fn(async () => { unlinkSync(filename); }), admitMount: vi.fn(async () => {}) };
    const { repo } = repository(protection, "optional", admission);
    repo.create({ name: "Safe", path: directory("project"), securityProfile: "workspace-sandboxed" });
    await expect(repo.requireUsable("workspace")).rejects.toMatchObject({ code: "sandbox_workspace_rejected" });
    expect(admission.admit).toHaveBeenCalledOnce();
  });

  it("revalidates authentication state at the existing hook configuration/run admission boundary", () => {
    const { directory, filename, protection } = setup();
    const scripts = directory("scripts");
    const script = path.join(scripts, "hook.sh");
    writeFileSync(script, "true\n");
    const hooks = new JobHookPathAdmission({ scriptRoots: [scripts], protectedPaths: [], additionalProtectedPaths: () => protection.paths() });
    const workspace = { cwd: directory("project") };
    expect(hooks.validateForConfiguration(script, workspace)).toBe(script);
    unlinkSync(filename);
    expect(() => hooks.validateForRun(script, workspace)).toThrow(expect.objectContaining({ code: "job_script_unavailable" }));
  });
});
