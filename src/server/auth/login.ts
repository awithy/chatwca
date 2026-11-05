import { createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";

import { ACCOUNT_IDENTIFIER, type AccountDirectory, type Principal } from "./accounts.js";
import { hashPassword, isValidPasswordInput, verifyPassword } from "./passwords.js";

export const MAX_CONCURRENT_PASSWORD_CHECKS = 2;
export const MAX_LOGIN_ATTEMPT_KEYS = 1_024;
export const MAX_LOGIN_ATTEMPTS_PER_MINUTE = 20;
const ATTEMPT_RETENTION_MS = 15 * 60_000;

export class LoginThrottledError extends Error {
  override readonly name = "LoginThrottledError";
  constructor(readonly retryAfterMs: number) { super("Too many login attempts; try again later"); }
}

interface Attempts {
  failures: number;
  nextAttemptAt: number;
  expiresAt: number;
  active: boolean;
}

/** No work queue: reject excess traffic before entering Argon2's native worker pool. */
export class LoginVerifier {
  readonly #accounts: AccountDirectory;
  readonly #dummyHash: string;
  readonly #now: () => number;
  readonly #attempts = new Map<string, Attempts>();
  #inFlight = 0;
  #windowStart: number;
  #windowAttempts = 0;

  private constructor(accounts: AccountDirectory, dummyHash: string, now: () => number) {
    this.#accounts = accounts;
    this.#dummyHash = dummyHash;
    this.#now = now;
    this.#windowStart = now();
  }

  static async create(accounts: AccountDirectory, now: () => number = () => performance.now()): Promise<LoginVerifier> {
    const dummyHash = await hashPassword(randomBytes(32).toString("hex"));
    return new LoginVerifier(accounts, dummyHash, now);
  }

  async authenticate(username: unknown, password: unknown): Promise<Principal | null> {
    const now = this.#now();
    if (now - this.#windowStart >= 60_000) {
      this.#windowStart = now;
      this.#windowAttempts = 0;
    }
    if (this.#windowAttempts >= MAX_LOGIN_ATTEMPTS_PER_MINUTE) {
      throw new LoginThrottledError(Math.max(1, this.#windowStart + 60_000 - now));
    }
    this.#windowAttempts += 1;
    if (this.#inFlight >= MAX_CONCURRENT_PASSWORD_CHECKS) throw new LoginThrottledError(1_000);
    if (typeof username !== "string" || !ACCOUNT_IDENTIFIER.test(username) || !isValidPasswordInput(password)) return null;

    for (const [key, state] of this.#attempts) {
      if (!state.active && state.expiresAt <= now) this.#attempts.delete(key);
    }
    const key = createHash("sha256").update(username).digest("hex");
    let state = this.#attempts.get(key);
    if (state && (state.active || state.nextAttemptAt > now)) {
      throw new LoginThrottledError(Math.max(1_000, state.nextAttemptAt - now));
    }
    if (!state) {
      if (this.#attempts.size >= MAX_LOGIN_ATTEMPT_KEYS) throw new LoginThrottledError(60_000);
      state = { failures: 0, nextAttemptAt: 0, expiresAt: now + ATTEMPT_RETENTION_MS, active: false };
      this.#attempts.set(key, state);
    }
    state.active = true;
    this.#inFlight += 1;
    let accepted = false;
    try {
      const account = this.#accounts.findByUsername(username);
      const matches = await verifyPassword(this.#accounts.passwordHashForUsername(username) ?? this.#dummyHash, password);
      accepted = matches && account !== undefined;
      return accepted ? account! : null;
    } finally {
      this.#inFlight -= 1;
      state.active = false;
      if (accepted) {
        this.#attempts.delete(key);
      } else {
        state.failures = Math.min(7, state.failures + 1);
        state.nextAttemptAt = this.#now() + Math.min(60_000, 1_000 * 2 ** (state.failures - 1));
        state.expiresAt = this.#now() + ATTEMPT_RETENTION_MS;
      }
    }
  }
}
