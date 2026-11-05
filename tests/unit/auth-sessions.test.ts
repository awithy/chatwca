import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MAX_SESSIONS_PER_ACCOUNT, SESSION_LIFETIME_MS, SessionCapacityError, SessionService,
} from "../../src/server/auth/sessions.js";
import { testAccounts } from "../fixtures/auth.js";

let service: SessionService;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01")); service = new SessionService(testAccounts()); });
afterEach(() => { service.dispose(); vi.useRealTimers(); });

describe("in-memory authentication sessions", () => {
  it("issues opaque random tokens and independent CSRF material without storing raw bearer credentials", () => {
    const { token, session } = service.issue("operator");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(session.id).not.toBe(token);
    expect(session.csrfToken).not.toBe(token);
    expect(session.expiresAt - session.createdAt).toBe(SESSION_LIFETIME_MS);
    expect(service.lookup(token)).toEqual(session);
    expect(JSON.stringify(service)).toBe("{}");
    expect(Object.isFrozen(session)).toBe(true);
    expect(service.lookup(session.id)).toBeNull();
    expect(service.lookup("client-selected-token")).toBeNull();
    expect(() => service.issue("unconfigured")).toThrow(/unconfigured/);
  });

  it("expires at 72 hours absolutely, despite activity, and notifies idle transports", () => {
    const { token, session } = service.issue("operator");
    const close = vi.fn();
    service.subscribe(session.id, close);
    vi.advanceTimersByTime(SESSION_LIFETIME_MS - 1);
    expect(service.lookup(token)).toEqual(session);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledExactlyOnceWith("expired");
    expect(service.lookup(token)).toBeNull();
    expect(service.active(session.id)).toBeNull();
  });

  it("checks expiry on admission even if the expiry timer has not run", () => {
    const { token } = service.issue("operator");
    vi.setSystemTime(Date.now() + SESSION_LIFETIME_MS);
    expect(service.lookup(token)).toBeNull();
  });

  it("rotates an existing browser session and closes every associated tab, not another device", () => {
    const first = service.issue("operator");
    const otherDevice = service.issue("operator");
    const tab1 = vi.fn();
    const tab2 = vi.fn();
    const device = vi.fn();
    service.subscribe(first.session.id, tab1);
    service.subscribe(first.session.id, tab2);
    service.subscribe(otherDevice.session.id, device);
    const replacement = service.issue("member-alice", first.token);
    expect(replacement.token).not.toBe(first.token);
    expect(service.lookup(first.token)).toBeNull();
    expect(service.lookup(replacement.token)?.principal.username).toBe("alice");
    expect(service.lookup(otherDevice.token)).not.toBeNull();
    expect(tab1).toHaveBeenCalledExactlyOnceWith("replaced");
    expect(tab2).toHaveBeenCalledExactlyOnceWith("replaced");
    expect(device).not.toHaveBeenCalled();
  });

  it("logout is token-scoped and listener exceptions cannot prevent revocation", () => {
    const first = service.issue("operator");
    const other = service.issue("operator");
    service.subscribe(first.session.id, () => { throw new Error("transport failed"); });
    const close = vi.fn();
    service.subscribe(first.session.id, close);
    service.logout(first.token);
    service.logout(first.token);
    expect(close).toHaveBeenCalledExactlyOnceWith("logout");
    expect(service.lookup(first.token)).toBeNull();
    expect(service.lookup(other.token)).not.toBeNull();
    expect(service.subscribe(first.session.id, vi.fn())).toBeNull();
  });

  it("bounds account sessions while allowing rotation at capacity and cleanup after logout", () => {
    const issued = Array.from({ length: MAX_SESSIONS_PER_ACCOUNT }, () => service.issue("operator"));
    expect(() => service.issue("operator")).toThrow(SessionCapacityError);
    const rotated = service.issue("operator", issued[0]!.token);
    expect(service.lookup(rotated.token)).not.toBeNull();
    service.logout(rotated.token);
    expect(() => service.issue("operator")).not.toThrow();
    vi.advanceTimersByTime(SESSION_LIFETIME_MS);
    expect(() => service.issue("operator")).not.toThrow();
  });

  it("supports unsubscribe and destroys all state on shutdown/restart", () => {
    const { token, session } = service.issue("operator");
    const close = vi.fn();
    service.subscribe(session.id, close)!();
    const stillAttached = vi.fn();
    service.subscribe(session.id, stillAttached);
    service.dispose();
    service.dispose();
    expect(close).not.toHaveBeenCalled();
    expect(stillAttached).toHaveBeenCalledExactlyOnceWith("shutdown");
    expect(service.lookup(token)).toBeNull();
    expect(() => service.issue("operator")).toThrow(/closed/);
    const restarted = new SessionService(testAccounts());
    expect(restarted.lookup(token)).toBeNull();
    restarted.dispose();
  });
});
