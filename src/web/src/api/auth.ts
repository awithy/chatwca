import { Value } from "@sinclair/typebox/value";
import { AuthSessionResponseSchema, type AuthSessionResponse } from "../../../shared/auth.js";

export class StaleSessionError extends Error {
  override readonly name = "StaleSessionError";
  constructor() { super("Access changed. Refresh the view; do not repeat an uncertain action automatically."); }
}
export interface BrowserAuthState {
  readonly status: "checking" | "anonymous" | "authenticated" | "unavailable";
  readonly session: AuthSessionResponse | null;
  readonly epoch: number;
}

/** Cookie and CSRF authority stays in memory. No storage, query tokens, or mutation retries. */
export class BrowserAuth {
  readonly #fetch: typeof fetch;
  readonly #listeners = new Set<() => void>();
  #state: BrowserAuthState = { status: "checking", session: null, epoch: 0 };
  #controller = new AbortController();
  #operation = 0;
  #logoutCsrf: string | null = null;
  constructor(fetcher: typeof fetch = (...args) => fetch(...args)) { this.#fetch = fetcher; }
  getState = (): BrowserAuthState => this.#state;
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => this.#listeners.delete(listener); };
  #emit(): void { for (const listener of this.#listeners) listener(); }
  #replace(status: BrowserAuthState["status"], session: AuthSessionResponse | null): void {
    this.#controller.abort(); this.#controller = new AbortController();
    this.#state = { status, session, epoch: this.#state.epoch + 1 }; this.#emit();
  }
  invalidate = (): void => { this.#operation += 1; this.#replace("anonymous", null); };
  accessChanged = (): void => { this.#replace(this.#state.status, this.#state.session); };
  #assert(epoch: number): void { if (epoch !== this.#state.epoch) throw new StaleSessionError(); }
  async check(): Promise<void> {
    const operation = ++this.#operation;
    try {
      const response = await this.#fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
      const value: unknown = response.ok ? await response.json() : null;
      if (operation !== this.#operation) return;
      if (response.status === 401) { this.#replace("anonymous", null); return; }
      if (!response.ok || !Value.Check(AuthSessionResponseSchema, value)) throw new Error("Session unavailable");
      if (value.expiresAt <= Date.now()) { this.#replace("anonymous", null); return; }
      const previous = this.#state.session;
      if (previous?.user.id === value.user.id && previous.user.role === value.user.role && previous.csrfToken === value.csrfToken) return;
      this.#replace("authenticated", value);
    } catch {
      if (operation === this.#operation) this.#replace("unavailable", null);
    }
  }
  async login(username: string, password: string): Promise<void> {
    const operation = ++this.#operation;
    const response = await this.#fetch("/api/auth/login", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
    if (operation !== this.#operation) throw new StaleSessionError();
    if (response.status === 401) throw new Error("Invalid username or password.");
    if (response.status === 429) {
      const seconds = Math.min(300, Math.max(1, Number(response.headers.get("Retry-After")) || 60));
      throw new Error(`Too many login attempts. Try again in ${String(Math.ceil(seconds))} seconds.`);
    }
    const value: unknown = response.ok ? await response.json() : null;
    if (operation !== this.#operation) throw new StaleSessionError();
    if (!response.ok || !Value.Check(AuthSessionResponseSchema, value) || value.expiresAt <= Date.now()) throw new Error("Sign in is unavailable. Try again later.");
    this.#logoutCsrf = null;
    this.#replace("authenticated", value);
  }
  async logout(): Promise<void> {
    const csrfToken = this.#state.session?.csrfToken ?? this.#logoutCsrf;
    this.#logoutCsrf = csrfToken;
    // Evict synchronously, even when the network fails. Do not silently resume it.
    this.invalidate();
    if (!csrfToken) return;
    try {
      const response = await this.#fetch("/api/auth/logout", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "X-CSRF-Token": csrfToken } });
      if (!response.ok && response.status !== 401) throw new Error();
      this.#logoutCsrf = null;
    } catch {
      throw new Error("Sign out could not be confirmed by the server. Close this browser or retry sign out before leaving it unattended.");
    }
  }
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const session = this.#state.session;
    if (this.#state.status !== "authenticated" || !session) throw new Error("Authentication required.");
    if (session.expiresAt <= Date.now()) { this.invalidate(); throw new Error("Authentication required."); }
    const epoch = this.#state.epoch;
    const headers = new Headers(init.headers);
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") headers.set("X-CSRF-Token", session.csrfToken);
    const response = await this.#fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store", signal: init.signal ? AbortSignal.any([init.signal, this.#controller.signal]) : this.#controller.signal });
    this.#assert(epoch);
    if (response.status === 401) { this.invalidate(); throw new Error("Authentication required."); }
    return response;
  }
  async json(path: string, init?: RequestInit): Promise<unknown> {
    const epoch = this.#state.epoch;
    const response = await this.request(path, init);
    if (!response.ok) throw new Error("The server returned an error.");
    const value: unknown = await response.json(); this.#assert(epoch); return value;
  }
}
export const browserAuth = new BrowserAuth();
