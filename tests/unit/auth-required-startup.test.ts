import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAuthConfig } from "../../src/server/auth/config.js";
import { loadConfig } from "../../src/server/config.js";
import { startChatWcaServer } from "../../src/server/index.js";
import { accountDocument } from "../fixtures/auth.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const action of cleanup.splice(0).reverse()) action(); });
function root() { const directory = mkdtempSync(path.join(tmpdir(), "chatwca-required-auth-")); cleanup.push(() => rmSync(directory, { recursive: true, force: true })); return directory; }

describe("mandatory production startup security before side effects", () => {
  it.each([
    {}, { CHATWCA_USERS_FILE: "synthetic.json" }, { CHATWCA_PUBLIC_ORIGIN: "http://localhost:8787" },
    { CHATWCA_USERS_FILE: "synthetic.json", CHATWCA_PUBLIC_ORIGIN: "http://foreign.invalid" },
  ])("rejects missing/invalid explicit security environment %j before storage/config/runtime/listen", async (environment) => {
    const configuration = vi.fn(() => loadConfig({})); const openDatabase = vi.fn(); const runtime = vi.fn(); const listen = vi.fn();
    await expect(startChatWcaServer({ loadAuthConfiguration: () => loadAuthConfig(environment), loadConfiguration: configuration, openDatabase, createRuntimeFactory: runtime, listen })).rejects.toThrow();
    expect(configuration).not.toHaveBeenCalled(); expect(openDatabase).not.toHaveBeenCalled(); expect(runtime).not.toHaveBeenCalled(); expect(listen).not.toHaveBeenCalled();
  });
  it.each(["absent", "invalid-json", "no-admin", "unsupported-hash"] as const)("rejects %s accounts before storage/runtime/listen with value-free errors", async (kind) => {
    const directory = root(); const usersFile = path.join(directory, "accounts.json");
    const canary = "DO_NOT_LEAK_ACCOUNT_VALUE";
    const document = accountDocument();
    if (kind === "no-admin") document.users = document.users.filter((account) => account.role !== "admin");
    if (kind === "unsupported-hash") document.users[0]!.passwordHash = canary;
    if (kind !== "absent") writeFileSync(usersFile, kind === "invalid-json" ? canary : JSON.stringify(document), { mode: 0o600 });
    const openDatabase = vi.fn(); const runtime = vi.fn(); const listen = vi.fn();
    let failure: unknown;
    try { await startChatWcaServer({ loadAuthConfiguration: () => ({ usersFile, publicOrigin: "http://localhost:8787", cookieSecure: false }), loadConfiguration: () => loadConfig({ CHATWCA_DATA_DIR: path.join(directory, "data") }), openDatabase, createRuntimeFactory: runtime, listen }); }
    catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain(canary); expect(String(failure)).not.toContain(usersFile);
    expect(openDatabase).not.toHaveBeenCalled(); expect(runtime).not.toHaveBeenCalled(); expect(listen).not.toHaveBeenCalled();
  });
  it("rejects a credential parent mount before storage or sandbox probe admission", async () => {
    const directory = root(); const usersFile = path.join(directory, "accounts.json"); writeFileSync(usersFile, JSON.stringify(accountDocument()), { mode: 0o600 });
    const config = loadConfig({ CHATWCA_DATA_DIR: path.join(directory, "data"), CHATWCA_SANDBOX_MODE: "optional" });
    const unsafe = { ...config, sandbox: { ...config.sandbox, readOnlyMounts: [{ source: directory, destination: "/credentials", kind: "directory" as const }] } };
    const openDatabase = vi.fn(); const probe = vi.fn();
    await expect(startChatWcaServer({ loadAuthConfiguration: () => ({ usersFile, publicOrigin: "http://localhost:8787", cookieSecure: false }), loadConfiguration: () => unsafe, openDatabase, runSandboxStartupProbe: probe })).rejects.toThrow("Authentication file path protection failed");
    expect(openDatabase).not.toHaveBeenCalled(); expect(probe).not.toHaveBeenCalled();
  });
});
