import * as React from "react";
import { Value } from "@sinclair/typebox/value";
import { useEffect, useState } from "react";
import { AccountDirectoryResponseSchema, type AccountSummary } from "../../../shared/auth.js";
import type { WorkspaceSummary } from "../../../shared/protocol.js";
import { browserAuth } from "../api/auth.js";
import type { ChatSocketClient } from "../api/client.js";

/** Atomic, correlated server replacement. A failed replacement is refetched, not fabricated. */
export function MembershipEditor({ client, workspace }: { readonly client: ChatSocketClient; readonly workspace: WorkspaceSummary }) {
  const [accounts, setAccounts] = useState<readonly AccountSummary[]>([]);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [original, setOriginal] = useState<readonly string[]>([]);
  const [pending, setPending] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canAdd = workspace.securityProfile === "workspace-sandboxed" && workspace.usable;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void Promise.all([browserAuth.json("/api/admin/accounts", { signal: controller.signal }), client.send<"workspace.members.list">({ type: "workspace.members.list", workspaceId: workspace.id })]).then(([directory, members]) => {
      if (!active) return;
      if (!Value.Check(AccountDirectoryResponseSchema, directory)) throw new Error("The account directory is unavailable.");
      setAccounts(directory.accounts.filter((account) => account.role === "user")); setSelected(members.userIds); setOriginal(members.userIds); setLoaded(true);
    }).catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load members."); }).finally(() => { if (active) setPending(false); });
    return () => { active = false; controller.abort(); };
  }, [client, workspace.id]);
  async function save(userIds: readonly string[]): Promise<void> {
    if (pending || !loaded) return;
    setPending(true); setError(null); setNotice(null);
    try {
      const result = await client.send<"workspace.members.replace">({ type: "workspace.members.replace", workspaceId: workspace.id, userIds: [...userIds] });
      setSelected(result.userIds); setOriginal(result.userIds); setNotice("Workspace members saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Membership update failed.");
      setLoaded(false);
      try {
        const result = await client.send<"workspace.members.list">({ type: "workspace.members.list", workspaceId: workspace.id });
        setSelected(result.userIds); setOriginal(result.userIds); setLoaded(true);
      } catch { setError("Membership outcome could not be confirmed. Close and reopen the editor to refresh; no update will be retried automatically."); }
    } finally { setPending(false); }
  }
  return <details className="membership-editor"><summary>Workspace members</summary>
    <div className="membership-editor-body">
      <p className="field-help">Administrators already have access. Select configured user accounts; saving replaces all memberships atomically.</p>
      {!canAdd && <p className="callout warn">{workspace.securityProfile === "unrestricted" ? "Unrestricted workspaces cannot have user members. Select a usable workspace sandbox before assigning users." : "Sandbox access is unavailable. Existing members can be removed, but new grants cannot be added."}</p>}
      {error && <p className="error-box" role="alert">{error}</p>}{notice && <p className="callout" role="status">{notice}</p>}
      <form onSubmit={(event) => { event.preventDefault(); void save(selected); }}>
        <fieldset className="field-group" disabled={pending || !loaded}><legend>Configured users</legend>
          {accounts.map((account) => <label className="check-row" key={account.id}>
            <input type="checkbox" checked={selected.includes(account.id)} disabled={!canAdd && !original.includes(account.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, account.id] : selected.filter((id) => id !== account.id))} />{account.username}
          </label>)}
        </fieldset>
        <div className="form-actions">
          <button className="btn primary" type="submit" disabled={pending || !loaded}>{pending ? "Loading…" : "Save members"}</button>
          <button className="btn danger" type="button" disabled={pending || !loaded} onClick={() => void save([])}>Remove all members</button>
        </div>
      </form>
    </div>
  </details>;
}
