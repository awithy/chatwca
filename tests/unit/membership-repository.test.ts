import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountDirectory, MAX_ACCOUNTS } from "../../src/server/auth/accounts.js";
import { openDatabase, type ChatWcaDatabase } from "../../src/server/database.js";
import { MembershipRepository } from "../../src/server/membership-repository.js";
import { WorkspaceRepository } from "../../src/server/workspace-repository.js";
import { ERROR_CODES } from "../../src/shared/errors.js";
import { accountDocument, TEST_PASSWORD_HASH } from "../fixtures/auth.js";

const directories: string[] = [];
const databases: ChatWcaDatabase[] = [];
const ALICE = "member-alice";
const BOB = "member-bob";

function accounts() {
  const document = accountDocument();
  document.users.push({ id: BOB, username: "bob", role: "user", passwordHash: TEST_PASSWORD_HASH });
  return new AccountDirectory(document);
}

function setup(persistent = false) {
  const directory = mkdtempSync(path.join(tmpdir(), "chatwca-memberships-"));
  directories.push(directory);
  const database = openDatabase(directory, persistent ? undefined : ":memory:");
  databases.push(database);
  database.connection.exec(`
    INSERT INTO workspaces (id, name, path, security_profile, created_at, updated_at)
    VALUES ('one', 'One', '/work/one', 'workspace-sandboxed', 1, 2),
           ('two', 'Two', '/work/two', 'workspace-sandboxed', 1, 2),
           ('open', 'Open', '/work/open', 'unrestricted', 1, 2);
  `);
  return { database, directory, repository: new MembershipRepository(database.connection, accounts()) };
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function error(code: string) { return expect.objectContaining({ code }); }

describe("MembershipRepository", () => {
  it("starts empty and persists sorted immutable assignments across restart", () => {
    const { database, repository, directory } = setup(true);
    expect(repository.list("one")).toEqual([]);
    const members = repository.replace("one", [BOB, ALICE]);
    expect(members).toEqual([ALICE, BOB]);
    expect(Object.isFrozen(members)).toBe(true);
    expect(Object.isFrozen(repository.list("one"))).toBe(true);
    expect(repository.has("one", ALICE)).toBe(true);
    expect(repository.has("two", ALICE)).toBe(false);
    expect(repository.has("missing", ALICE)).toBe(false);
    repository.replace("two", [ALICE]);
    expect(repository.workspaceIdsForUser(ALICE)).toEqual(["one", "two"]);
    expect(repository.workspaceIdsForUser(BOB)).toEqual(["one"]);
    database.close();
    const reopened = openDatabase(directory);
    databases.push(reopened);
    expect(new MembershipRepository(reopened.connection, accounts()).list("one")).toEqual([ALICE, BOB]);
  });

  it.each([
    ["unknown account", [ALICE, "missing"]],
    ["admin", [ALICE, "operator"]],
    ["duplicate", [ALICE, ALICE]],
    ["empty identifier", [ALICE, ""]],
    ["case mismatch", ["Member-alice"]],
    ["too many", Array.from({ length: MAX_ACCOUNTS + 1 }, () => ALICE)],
    ["non-string", [ALICE, null]],
    ["non-array", null],
  ])("rejects %s without partial changes or notifications", (_label, invalid) => {
    const { repository } = setup();
    repository.replace("one", [BOB]);
    const listener = vi.fn();
    repository.subscribe(listener);
    expect(() => repository.replace("one", invalid as readonly string[])).toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(repository.list("one")).toEqual([BOB]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("requires an existing workspace, and rejects assignment to unrestricted workspaces", () => {
    const { repository } = setup();
    expect(() => repository.list("missing")).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(() => repository.replace("missing", [])).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(() => repository.replace("open", [ALICE])).toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    expect(repository.replace("open", [])).toEqual([]);
    expect(repository.list("open")).toEqual([]);
  });

  it("rolls back a native insert fault after deletion and an earlier successful insert", () => {
    const { database, repository } = setup();
    repository.replace("one", [BOB]);
    database.connection.exec(`
      CREATE TRIGGER fail_second_member BEFORE INSERT ON workspace_memberships
      WHEN NEW.user_id = 'member-bob' BEGIN SELECT RAISE(ABORT, 'test fault'); END;
    `);
    const listener = vi.fn();
    repository.subscribe(listener);
    expect(() => repository.replace("one", [ALICE, BOB])).toThrow(error(ERROR_CODES.DATABASE_ERROR));
    expect(repository.list("one")).toEqual([BOB]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("reconciles removed/promoted accounts but preserves renamed stable IDs", () => {
    const { database, repository } = setup();
    repository.replace("one", [ALICE, BOB]);
    repository.replace("two", [BOB]);
    // Simulate grants from the previous startup configuration, where these IDs were users.
    database.connection.prepare("INSERT INTO workspace_memberships VALUES (?, ?)").run("one", "operator");
    database.connection.prepare("INSERT INTO workspace_memberships VALUES (?, ?)").run("two", "removed");
    const document = accountDocument();
    document.users[1]!.username = "alice-renamed";
    const current = new MembershipRepository(database.connection, new AccountDirectory(document));
    expect(current.has("one", BOB)).toBe(false);
    expect(current.has("one", "operator")).toBe(false);
    expect(current.has("two", "removed")).toBe(false);
    expect(current.workspaceIdsForUser("operator")).toEqual([]);
    expect(current.workspaceIdsForUser(BOB)).toEqual([]);
    expect(current.list("one")).toEqual([ALICE]);
    const listener = vi.fn();
    current.subscribe(listener);
    expect(current.reconcileAccounts()).toBe(4);
    expect(listener.mock.calls.map(([change]) => change.workspaceId)).toEqual(["one", "two"]);
    expect(database.connection.prepare("SELECT * FROM workspace_memberships").all()).toEqual([
      { workspace_id: "one", user_id: ALICE },
    ]);
    expect(current.reconcileAccounts()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);
    // A later reappearance does not reactivate an old grant.
    expect(new MembershipRepository(database.connection, accounts()).has("one", BOB)).toBe(false);
  });

  it("rolls reconciliation back atomically on a database fault", () => {
    const { database, repository } = setup();
    database.connection.exec(`
      INSERT INTO workspace_memberships VALUES ('one', 'removed-a'), ('two', 'removed-b');
      CREATE TRIGGER fail_reconcile BEFORE DELETE ON workspace_memberships
      WHEN OLD.user_id = 'removed-b' BEGIN SELECT RAISE(ABORT, 'test fault'); END;
    `);
    const listener = vi.fn();
    repository.subscribe(listener);
    expect(() => repository.reconcileAccounts()).toThrow(error(ERROR_CODES.DATABASE_ERROR));
    expect(database.connection.prepare("SELECT * FROM workspace_memberships").all()).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it("notifies only after commit, shares invalidations across instances, and isolates listeners", () => {
    const { database, repository } = setup();
    const other = new MembershipRepository(database.connection, accounts());
    const bad = vi.fn(() => { throw new Error("broken socket"); });
    const unsubscribeBad = other.subscribe(bad);
    const observed: unknown[] = [];
    const unsubscribe = repository.subscribe((change) => {
      observed.push({
        inTransaction: database.connection.inTransaction,
        frozen: Object.isFrozen(change),
        members: other.list(change.workspaceId),
      });
    });
    repository.replace("one", [BOB, ALICE]);
    repository.replace("one", [ALICE, BOB]); // order-only replacement is a no-op
    other.replace("one", [ALICE]);
    expect(observed).toEqual([
      { inTransaction: false, frozen: true, members: [ALICE, BOB] },
      { inTransaction: false, frozen: true, members: [ALICE] },
    ]);
    expect(bad).toHaveBeenCalledTimes(2);
    unsubscribe(); unsubscribe(); unsubscribeBad();
    repository.replace("one", []);
    expect(observed).toHaveLength(2);
  });

  it("refuses nested mutations so rolled-back outer transactions cannot publish changes", () => {
    const { database, repository } = setup();
    const listener = vi.fn();
    repository.subscribe(listener);
    database.connection.transaction(() => {
      expect(() => repository.replace("one", [ALICE])).toThrow(/top-level commit/);
      expect(() => repository.reconcileAccounts()).toThrow(/top-level commit/);
      expect(() => new WorkspaceRepository(database.connection).delete("one")).toThrow(/top-level commit/);
    })();
    expect(repository.list("one")).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("cascades workspace deletion and invalidates subscribers after commit", () => {
    const { database, repository } = setup();
    repository.replace("one", [ALICE]);
    repository.replace("two", [ALICE]);
    const observations: unknown[] = [];
    const listener = vi.fn((change) => {
      observations.push({ inTransaction: database.connection.inTransaction, hasAccess: repository.has(change.workspaceId, ALICE) });
    });
    repository.subscribe(listener);
    const workspaces = new WorkspaceRepository(database.connection);
    workspaces.delete("one");
    expect(repository.workspaceIdsForUser(ALICE)).toEqual(["two"]);
    expect(listener).toHaveBeenCalledExactlyOnceWith({ workspaceId: "one" });
    expect(observations).toEqual([{ inTransaction: false, hasAccess: false }]);
    expect(() => workspaces.delete("missing")).toThrow(error(ERROR_CODES.WORKSPACE_NOT_FOUND));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("rejects profile downgrade without partially updating workspace settings", () => {
    const { database, repository } = setup();
    repository.replace("one", [ALICE]);
    const workspaces = new WorkspaceRepository(database.connection);
    expect(() => workspaces.update("one", {
      name: "Changed", securityProfile: "unrestricted", acknowledgeSecurityDowngrade: true,
    })).toThrow(error(ERROR_CODES.INVALID_COMMAND));
    expect(workspaces.get("one")).toMatchObject({ name: "One", securityProfile: "workspace-sandboxed" });
    repository.replace("one", []);
    expect(workspaces.update("one", {
      securityProfile: "unrestricted", acknowledgeSecurityDowngrade: true,
    }).securityProfile).toBe("unrestricted");
    expect(() => repository.replace("one", [ALICE])).toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
  });

  it("enforces keys, cascade, and profile invariants at the SQLite boundary", () => {
    const { database, repository } = setup();
    const insert = database.connection.prepare("INSERT INTO workspace_memberships VALUES (?, ?)");
    expect(() => insert.run("missing", ALICE)).toThrow(/FOREIGN KEY/);
    expect(() => insert.run("open", ALICE)).toThrow(/require sandboxing/);
    repository.replace("one", [ALICE]);
    expect(() => insert.run("one", ALICE)).toThrow(/UNIQUE/);
    expect(() => insert.run("one", null)).toThrow(/NOT NULL/);
    expect(() => database.connection.prepare(
      "UPDATE workspace_memberships SET workspace_id = 'open' WHERE workspace_id = 'one'",
    ).run()).toThrow(/require sandboxing/);
    expect(() => database.connection.prepare(
      "UPDATE workspaces SET security_profile = 'unrestricted' WHERE id = 'one'",
    ).run()).toThrow(/Remove workspace memberships/);
    expect(repository.has("one", ALICE)).toBe(true);
    database.connection.prepare("DELETE FROM workspaces WHERE id = 'one'").run();
    expect(repository.has("one", ALICE)).toBe(false);
  });

  it("serializes profile/assignment writes across SQLite connections", () => {
    const { database, repository, directory } = setup(true);
    const other = openDatabase(directory);
    databases.push(other);
    database.connection.pragma("busy_timeout = 1");
    const secondRepository = new MembershipRepository(other.connection, accounts());
    other.connection.exec("BEGIN IMMEDIATE; UPDATE workspaces SET security_profile = 'unrestricted' WHERE id = 'one';");
    try {
      expect(() => repository.replace("one", [ALICE])).toThrow(error(ERROR_CODES.DATABASE_ERROR));
    } finally {
      other.connection.exec("COMMIT");
    }
    expect(() => repository.replace("one", [ALICE])).toThrow(error(ERROR_CODES.SANDBOX_WORKSPACE_REJECTED));
    secondRepository.replace("two", [ALICE]);
    expect(() => database.connection.prepare(
      "UPDATE workspaces SET security_profile = 'unrestricted' WHERE id = 'two'",
    ).run()).toThrow(/Remove workspace memberships/);
    expect(repository.list("two")).toEqual([ALICE]);
  });
});
