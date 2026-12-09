import { Fragment, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import type { AuthSessionResponse } from "../../../shared/auth.js";
import { browserAuth } from "../api/auth.js";

export interface AuthenticatedContext {
  readonly session: AuthSessionResponse;
  /** Signs out this tab and broadcasts to the others; failures surface on the sign-in page. */
  readonly signOut: () => void;
}

export function AuthShell({ children }: { readonly children: (auth: AuthenticatedContext) => ReactNode }) {
  const state = useSyncExternalStore(browserAuth.subscribe, browserAuth.getState, browserAuth.getState);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [channel, setChannel] = useState<BroadcastChannel | null>(null);
  useEffect(() => {
    void browserAuth.check();
    const messages = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("chatwca-auth-change");
    setChannel(messages);
    if (messages) messages.onmessage = (event: MessageEvent<unknown>) => {
      browserAuth.invalidate();
      if (event.data && typeof event.data === "object" && "type" in event.data && event.data.type === "login") void browserAuth.check();
    };
    const check = () => {
      const status = browserAuth.getState().status;
      // Logout/401 is sticky until explicit sign-in, not undone by a stale cookie.
      if (document.visibilityState === "visible" && status !== "anonymous") void browserAuth.check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const timer = setInterval(check, 60_000);
    return () => { messages?.close(); clearInterval(timer); window.removeEventListener("focus", check); document.removeEventListener("visibilitychange", check); };
  }, []);
  useEffect(() => {
    if (!state.session) return;
    const timer = setTimeout(browserAuth.invalidate, Math.max(0, state.session.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [state.session]);
  async function login(event: FormEvent): Promise<void> {
    event.preventDefault(); if (pending) return;
    setPending(true); setError(null);
    try { await browserAuth.login(username, password); setUsername(""); setLogoutFailed(false); channel?.postMessage({ type: "login" }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Sign in is unavailable."); }
    finally { setPassword(""); setPending(false); }
  }
  async function logout(): Promise<void> {
    setError(null); setLogoutFailed(false);
    const operation = browserAuth.logout();
    channel?.postMessage({ type: "logout" });
    try { await operation; } catch (cause) { setLogoutFailed(true); setError(cause instanceof Error ? cause.message : "Sign out failed."); }
  }
  if (state.status === "checking") return <LoginPage><p className="login-status" role="status"><span className="loading-spinner" aria-hidden="true" />Checking session…</p></LoginPage>;
  if (state.status === "unavailable") return (
    <LoginPage>
      <h1>Unable to check your session</h1>
      <p>No private data has been loaded.</p>
      <button className="btn primary" type="button" onClick={() => void browserAuth.check()}>Retry session check</button>
    </LoginPage>
  );
  if (state.status !== "authenticated" || !state.session) return (
    <LoginPage>
      <h1>Sign in to ChatWCA</h1>
      <p>Use your ChatWCA account to continue.</p>
      <form onSubmit={(event) => void login(event)}>
        <label className="field">Username<input name="username" autoComplete="username" required maxLength={64} value={username} onChange={(event) => setUsername(event.target.value)} /></label>
        <label className="field">Password<input name="password" type="password" autoComplete="current-password" required maxLength={1024} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {error && <p className="error-box" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        {logoutFailed && <button className="btn" type="button" onClick={() => void logout()}>Retry sign out</button>}
      </form>
    </LoginPage>
  );
  return <Fragment key={state.epoch}>
    {children({ session: state.session, signOut: () => void logout() })}
  </Fragment>;
}

/** Issues-style login card; also hosts the session check and its failure. */
function LoginPage({ children }: { readonly children: ReactNode }) {
  return (
    <main className="login-page">
      <section className="login-card">
        <div className="login-brand"><span className="brand-mark" aria-hidden="true">W</span>ChatWCA</div>
        {children}
      </section>
    </main>
  );
}
