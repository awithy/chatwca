import { describe, expect, it, vi } from "vitest";
import { BrowserAuth, StaleSessionError } from "../../src/web/src/api/auth.js";

const session = (id: string) => ({ user: { id, username: id, role: "user" as const }, expiresAt: Date.now() + 100_000, csrfToken: "x".repeat(43), capabilities: { canAdminister: false } });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("browser authentication boundary", () => {
  it("does not let a stale session check replace a newer login and treats absolute expiry as signed out", async () => {
    let release!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; })).mockResolvedValueOnce(json(session("bob"))).mockResolvedValueOnce(json({ ...session("bob"), expiresAt: 1 }));
    const auth = new BrowserAuth(fetcher);
    const checking = auth.check(); await auth.login("bob", "secret");
    release(json(session("alice"))); await checking;
    expect(auth.getState().session?.user.id).toBe("bob");
    await auth.check(); expect(auth.getState().status).toBe("anonymous"); expect(auth.getState().session).toBeNull();
  });
  it("checks session before any protected request and never retries mutations", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(json(session("alice"))).mockResolvedValueOnce(json({}, 401));
    const auth = new BrowserAuth(fetcher);
    await expect(auth.request("/api/config")).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await auth.check();
    expect(auth.getState().status).toBe("anonymous");
    await auth.login("alice", "secret");
    await expect(auth.request("/api/search", { method: "POST", body: "{}" })).rejects.toThrow();
    expect(auth.getState().status).toBe("anonymous");
    expect(fetcher).toHaveBeenCalledTimes(3);
    const init = fetcher.mock.calls[2]?.[1];
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("x".repeat(43));
    expect(init?.credentials).toBe("same-origin");
    expect(init?.cache).toBe("no-store");
  });

  it("withholds a late response after logout and account switch, even if fetch ignores abort", async () => {
    let release!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(session("alice"))).mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; })).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(json(session("bob")));
    const auth = new BrowserAuth(fetcher);
    await auth.login("alice", "secret");
    const pending = auth.request("/api/config");
    await auth.logout();
    await auth.login("bob", "other");
    release(json({ private: "alice" }));
    await expect(pending).rejects.toBeInstanceOf(StaleSessionError);
    expect(auth.getState().session?.user.id).toBe("bob");
  });

  it("invalidates protected JSON decoding on access epoch change", async () => {
    let decode!: (value: unknown) => void;
    const response = json({});
    response.json = () => new Promise<unknown>((resolve) => { decode = resolve; });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(session("alice"))).mockResolvedValueOnce(response);
    const auth = new BrowserAuth(fetcher);
    await auth.login("alice", "secret");
    const pending = auth.json("/api/config");
    await Promise.resolve(); await Promise.resolve();
    auth.accessChanged(); decode({ private: "old" });
    await expect(pending).rejects.toBeInstanceOf(StaleSessionError);
  });

  it("keeps failed logout locally signed out and retries only on a new explicit call using memory-only CSRF", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(session("alice"))).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const auth = new BrowserAuth(fetcher); await auth.login("alice", "secret");
    await expect(auth.logout()).rejects.toThrow("could not be confirmed");
    expect(auth.getState().status).toBe("anonymous"); expect(fetcher).toHaveBeenCalledTimes(2);
    await auth.logout(); expect(fetcher).toHaveBeenCalledTimes(3);
    expect(new Headers(fetcher.mock.calls[2]?.[1]?.headers).get("X-CSRF-Token")).toBe("x".repeat(43));
  });

  it("uses generic credential errors and bounded throttle guidance", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "Retry-After": "999999" } }));
    const auth = new BrowserAuth(fetcher);
    await expect(auth.login("unknown", "bad")).rejects.toThrow("Invalid username or password.");
    await expect(auth.login("alice", "bad")).rejects.toThrow("Try again in 300 seconds.");
    expect(auth.getState().session).toBeNull();
  });
});
