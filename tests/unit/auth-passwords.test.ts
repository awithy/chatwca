import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  hashPassword, isSupportedPasswordHash, isValidPasswordInput, verifyPassword,
} from "../../src/server/auth/passwords.js";
import { LoginVerifier } from "../../src/server/auth/login.js";
import { TEST_PASSWORD_HASH, testAccounts } from "../fixtures/auth.js";

describe("Argon2id password handling (native)", () => {
  it("generates unique salts using the supported profile and compares passwords exactly", async () => {
    const first = await hashPassword(" secret é ");
    const second = await hashPassword(" secret é ");
    expect(first).not.toBe(second);
    expect(isSupportedPasswordHash(first)).toBe(true);
    expect(await verifyPassword(first, " secret é ")).toBe(true);
    expect(await verifyPassword(first, "secret é")).toBe(false);
    expect(await verifyPassword(first, " secret e\u0301 ")).toBe(false);
    expect(await verifyPassword(TEST_PASSWORD_HASH, "test-password")).toBe(true);
  });

  it.each([
    "<placeholder>", TEST_PASSWORD_HASH.replace("argon2id", "argon2i"), TEST_PASSWORD_HASH.replace("v=19", "v=16"),
    TEST_PASSWORD_HASH.replace("t=3", "t=1000000"), TEST_PASSWORD_HASH.replace("p=1", "p=8"),
    TEST_PASSWORD_HASH.replace("m=65536", "m=999999999"), `${TEST_PASSWORD_HASH}=`,
    TEST_PASSWORD_HASH.replace("row0A$", "row0B$"), `${TEST_PASSWORD_HASH}\n`,
  ])("rejects unsupported or noncanonical PHC values before native work (%s)", async (value) => {
    expect(isSupportedPasswordHash(value)).toBe(false);
    expect(await verifyPassword(value, "test-password")).toBe(false);
  });

  it("bounds UTF-8 input, without silently trimming or normalizing", async () => {
    expect(isValidPasswordInput(" ")).toBe(true);
    expect(isValidPasswordInput("é".repeat(512))).toBe(true);
    for (const password of ["", "x".repeat(1025), "é".repeat(513), "\ud800", "\udfff"]) {
      expect(isValidPasswordInput(password)).toBe(false);
      await expect(hashPassword(password)).rejects.toThrow(/UTF-8 bytes/);
    }
  });

  it("uses real verification for successful, incorrect, and unknown-account logins", async () => {
    const verifier = await LoginVerifier.create(testAccounts());
    expect(await verifier.authenticate("admin", "test-password")).toEqual({ id: "operator", username: "admin", role: "admin" });
    expect(await verifier.authenticate("alice", "wrong-password")).toBeNull();
    expect(await verifier.authenticate("unknown", "test-password")).toBeNull();
  });

  it("the local helper refuses noninteractive input and password arguments", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/hash-password.mjs", "do-not-print-this"], {
      encoding: "utf8", input: "also-do-not-print-this\n",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("interactive terminal");
    expect(result.stderr).not.toContain("do-not-print-this");
  });
});
