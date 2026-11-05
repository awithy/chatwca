import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  LoginThrottledError, LoginVerifier, MAX_LOGIN_ATTEMPTS_PER_MINUTE,
} from "../../src/server/auth/login.js";
import { hashPassword, isSupportedPasswordHash, verifyPassword } from "../../src/server/auth/passwords.js";
import { TEST_PASSWORD_HASH, testAccounts } from "../fixtures/auth.js";

vi.mock("../../src/server/auth/passwords.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/server/auth/passwords.js")>();
  return { ...original, hashPassword: vi.fn(), verifyPassword: vi.fn() };
});

let now: number;
let verifier: LoginVerifier;
beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(hashPassword).mockResolvedValue(TEST_PASSWORD_HASH);
  vi.mocked(verifyPassword).mockResolvedValue(false);
  now = 0;
  verifier = await LoginVerifier.create(testAccounts(), () => now);
});

describe("bounded login verification", () => {
  it("uses a valid dummy hash for unknown usernames and returns the same failure", async () => {
    expect(await verifier.authenticate("admin", "incorrect")).toBeNull();
    expect(await verifier.authenticate("unknown", "incorrect")).toBeNull();
    expect(verifyPassword).toHaveBeenCalledTimes(2);
    for (const [hash] of vi.mocked(verifyPassword).mock.calls) expect(isSupportedPasswordHash(hash)).toBe(true);
    expect(hashPassword).toHaveBeenCalledOnce();
  });

  it("returns only the safe server-owned principal, with no username normalization", async () => {
    vi.mocked(verifyPassword).mockResolvedValue(true);
    expect(await verifier.authenticate("admin", "exact-password")).toEqual({ id: "operator", username: "admin", role: "admin" });
    expect(await verifier.authenticate("Admin", "exact-password")).toBeNull();
    expect(await verifier.authenticate(" admin", "exact-password")).toBeNull();
  });

  it("backoffs both existing and unknown accounts and recovers without permanent lockout", async () => {
    for (const username of ["admin", "unknown"]) {
      expect(await verifier.authenticate(username, "wrong")).toBeNull();
      await expect(verifier.authenticate(username, "wrong")).rejects.toBeInstanceOf(LoginThrottledError);
    }
    now += 1000;
    expect(await verifier.authenticate("admin", "wrong")).toBeNull();
    now += 1000;
    await expect(verifier.authenticate("admin", "wrong")).rejects.toBeInstanceOf(LoginThrottledError);
    now += 1000;
    vi.mocked(verifyPassword).mockResolvedValue(true);
    expect(await verifier.authenticate("admin", "right")).not.toBeNull();
    expect(await verifier.authenticate("admin", "right")).not.toBeNull();
  });

  it("admits at most two native operations and does not queue excess work", async () => {
    const resolvers: ((value: boolean) => void)[] = [];
    vi.mocked(verifyPassword).mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve); }));
    const first = verifier.authenticate("admin", "password");
    const second = verifier.authenticate("alice", "password");
    await expect(verifier.authenticate("third", "password")).rejects.toBeInstanceOf(LoginThrottledError);
    expect(verifyPassword).toHaveBeenCalledTimes(2);
    for (const resolve of resolvers) resolve(false);
    await Promise.all([first, second]);
    vi.mocked(verifyPassword).mockResolvedValue(false);
    expect(await verifier.authenticate("third", "password")).toBeNull();
  });

  it("rejects concurrent attempts for the same key before native work", async () => {
    let complete!: (value: boolean) => void;
    vi.mocked(verifyPassword).mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    const first = verifier.authenticate("admin", "password");
    await expect(verifier.authenticate("admin", "password")).rejects.toBeInstanceOf(LoginThrottledError);
    expect(verifyPassword).toHaveBeenCalledOnce();
    complete(false);
    await first;
  });

  it("bounds global admission even when every attempt uses a different account key", async () => {
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS_PER_MINUTE; i++) {
      expect(await verifier.authenticate(`unknown-${i}`, "password")).toBeNull();
    }
    await expect(verifier.authenticate("another", "password")).rejects.toBeInstanceOf(LoginThrottledError);
    expect(verifyPassword).toHaveBeenCalledTimes(MAX_LOGIN_ATTEMPTS_PER_MINUTE);
    now += 60_000;
    expect(await verifier.authenticate("another", "password")).toBeNull();
  });

  it("releases concurrency on verifier failure and retains temporary backoff", async () => {
    vi.mocked(verifyPassword).mockRejectedValue(new Error("native failure"));
    await expect(verifier.authenticate("admin", "password")).rejects.toThrow("native failure");
    now += 1000;
    vi.mocked(verifyPassword).mockResolvedValue(true);
    expect(await verifier.authenticate("admin", "password")).not.toBeNull();
  });

  it("rejects oversized/malformed credentials before expensive work", async () => {
    for (const [username, password] of [["x".repeat(1000), "p"], ["admin", "x".repeat(1025)], [null, {}], ["admin", ""]]) {
      expect(await verifier.authenticate(username, password)).toBeNull();
    }
    expect(verifyPassword).not.toHaveBeenCalled();
  });
});
