import { createHash, randomBytes } from "node:crypto";

import type { AccountDirectory, Principal } from "./accounts.js";

export const SESSION_LIFETIME_MS = 72 * 60 * 60_000;
export const MAX_SESSIONS = 10_000;
export const MAX_SESSIONS_PER_ACCOUNT = 20;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface AuthenticatedSession {
  /** Server-only digest handle; never a bearer credential or browser identity input. */
  readonly id: string;
  readonly principal: Principal;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly csrfToken: string;
}
export type SessionRevocationReason = "logout" | "expired" | "replaced" | "shutdown";
type RevocationListener = (reason: SessionRevocationReason) => void;
interface SessionRecord {
  readonly session: AuthenticatedSession;
  readonly listeners: Set<RevocationListener>;
}

export class SessionCapacityError extends Error {
  override readonly name = "SessionCapacityError";
  constructor() { super("Login session capacity reached"); }
}

function tokenDigest(token: unknown): string | null {
  if (typeof token !== "string" || token.length !== 43 || !TOKEN_PATTERN.test(token)) return null;
  return createHash("sha256").update(token).digest("hex");
}

/** In-memory only. Every admission and final delivery must call active(), not cache a view. */
export class SessionService {
  readonly #accounts: AccountDirectory;
  readonly #now: () => number;
  readonly #records = new Map<string, SessionRecord>();
  readonly #counts = new Map<string, number>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(accounts: AccountDirectory, now: () => number = Date.now) {
    this.#accounts = accounts;
    this.#now = now;
  }

  issue(userId: string, replacingToken?: unknown): { readonly token: string; readonly session: AuthenticatedSession } {
    if (this.#disposed) throw new Error("Session service is closed");
    const principal = this.#accounts.findById(userId);
    if (!principal) throw new Error("Cannot issue a session for an unconfigured account");
    this.#expire();
    const previousId = tokenDigest(replacingToken);
    const previous = previousId ? this.#records.get(previousId) : undefined;
    const userCount = (this.#counts.get(userId) ?? 0) - (previous?.session.principal.id === userId ? 1 : 0);
    if (this.#records.size - (previous ? 1 : 0) >= MAX_SESSIONS || userCount >= MAX_SESSIONS_PER_ACCOUNT) {
      throw new SessionCapacityError();
    }
    const token = randomBytes(32).toString("base64url");
    const id = tokenDigest(token)!;
    const createdAt = this.#now();
    const session: AuthenticatedSession = Object.freeze({
      id, principal, createdAt, expiresAt: createdAt + SESSION_LIFETIME_MS,
      csrfToken: randomBytes(32).toString("base64url"),
    });
    if (previousId) this.#remove(previousId, "replaced");
    this.#records.set(id, { session, listeners: new Set() });
    this.#counts.set(userId, (this.#counts.get(userId) ?? 0) + 1);
    this.#schedule();
    return Object.freeze({ token, session });
  }

  lookup(token: unknown): AuthenticatedSession | null {
    const id = tokenDigest(token);
    return id ? this.active(id) : null;
  }

  active(sessionId: string): AuthenticatedSession | null {
    const record = this.#records.get(sessionId);
    if (!record) return null;
    if (record.session.expiresAt <= this.#now()) {
      this.#remove(sessionId, "expired");
      this.#schedule();
      return null;
    }
    return record.session;
  }

  /** Bind sockets to revocation, including absolute expiry while otherwise idle. */
  subscribe(sessionId: string, listener: RevocationListener): (() => void) | null {
    if (!this.active(sessionId)) return null;
    const record = this.#records.get(sessionId)!;
    record.listeners.add(listener);
    return () => { record.listeners.delete(listener); };
  }

  logout(token: unknown): void {
    const id = tokenDigest(token);
    if (id) this.#remove(id, "logout");
    this.#schedule();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const id of [...this.#records.keys()]) this.#remove(id, "shutdown");
  }

  #remove(id: string, reason: SessionRevocationReason): void {
    const record = this.#records.get(id);
    if (!record) return;
    this.#records.delete(id);
    const userId = record.session.principal.id;
    const count = (this.#counts.get(userId) ?? 1) - 1;
    if (count === 0) this.#counts.delete(userId);
    else this.#counts.set(userId, count);
    for (const listener of [...record.listeners]) {
      // One broken socket must not prevent revocation of other tabs/devices.
      try { listener(reason); } catch { /* transport teardown is best-effort */ }
    }
    record.listeners.clear();
  }

  #expire(): void {
    const now = this.#now();
    for (const [id, record] of this.#records) {
      if (record.session.expiresAt <= now) this.#remove(id, "expired");
    }
  }

  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#disposed || this.#records.size === 0) return;
    let next = Infinity;
    for (const record of this.#records.values()) next = Math.min(next, record.session.expiresAt);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#expire();
      this.#schedule();
    }, Math.max(1, Math.min(2_147_483_647, next - this.#now())));
    this.#timer.unref();
  }
}
