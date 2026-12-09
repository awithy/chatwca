import * as React from "react";
import { useEffect, useRef, useState } from "react";

import type { UserWorkspaceSummary } from "../../../shared/protocol.js";
import { recentWorkspaceCount } from "../api/state.js";
import { USER_DISCLOSURES } from "./user-disclosures.js";
import { WorkspaceTile } from "./ui/Avatar.js";
import { Icon } from "./ui/icons.js";

export interface UserWorkspaceListProps {
  readonly workspaces: readonly UserWorkspaceSummary[];
  readonly selectedWorkspaceId: string | null;
  /** Persisted conversation counts by workspace id, from `user.history.recent`. */
  readonly counts?: Readonly<Record<string, number>> | undefined;
  readonly disabled: boolean;
  readonly onSelectWorkspace: (workspaceId: string) => void;
}

export function userNetworkLabel(workspace: Pick<UserWorkspaceSummary, "networkPolicy">): string {
  return workspace.networkPolicy === "managed-egress"
    ? "Managed egress"
    : workspace.networkPolicy === "isolated" ? "Network isolated" : "Unavailable";
}

/**
 * Assigned workspaces for the user role (design doc §6.9): no `+`, no `⋯` menu, and Info opens
 * read-only text built from the user projection only (no paths, mounts or tool names).
 */
export function UserWorkspaceList({ workspaces, selectedWorkspaceId, counts, disabled, onSelectWorkspace }: UserWorkspaceListProps) {
  const [infoId, setInfoId] = useState<string | null>(null);
  const infoTrigger = useRef<HTMLButtonElement | null>(null);
  const info = workspaces.find((workspace) => workspace.id === infoId);

  useEffect(() => {
    if (infoId !== null && info === undefined) setInfoId(null);
  }, [info, infoId]);

  function closeInfo(): void {
    setInfoId(null);
    infoTrigger.current?.focus();
  }

  return (
    <section className="sidebar-section workspace-section" aria-labelledby="workspace-list-heading">
      <div className="sidebar-section-heading">
        <h2 id="workspace-list-heading">Workspaces</h2>
      </div>

      {info !== undefined && (
        <section className="workspace-info" aria-label={`Workspace info for ${info.name}`}>
          <h3>Workspace info</h3>
          <p>Read-only workspace information. Changes are managed by an administrator.</p>
          <dl>
            <div>
              <dt>Name</dt>
              <dd>{info.name}</dd>
            </div>
            <div>
              <dt>Usability</dt>
              <dd>{!info.available ? "Unavailable" : info.usable ? "Usable" : "Blocked by server policy"}</dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>Workspace sandbox · {userNetworkLabel(info)}</dd>
            </div>
            <div>
              <dt>HTTP tools</dt>
              <dd>{info.capabilities.httpTools ? "Enabled" : "Disabled"}</dd>
            </div>
            <div>
              <dt>Conversation history tools</dt>
              <dd>{info.capabilities.conversationHistory ? "Enabled" : "Disabled"}</dd>
            </div>
          </dl>
          {info.disclosures.length > 0 && (
            <div className="workspace-disclosures" role="note" aria-label="Workspace disclosures">
              {info.disclosures.map((disclosure) => <p key={disclosure}>{USER_DISCLOSURES[disclosure]}</p>)}
            </div>
          )}
          <div className="form-actions">
            <button className="btn" type="button" onClick={closeInfo}>Close</button>
          </div>
        </section>
      )}

      {workspaces.length === 0 ? (
        <p className="sidebar-empty">No assigned workspaces.</p>
      ) : (
        <ul className="workspace-list">
          {workspaces.map((workspace) => {
            const selected = workspace.id === selectedWorkspaceId;
            const count = recentWorkspaceCount(counts, workspace.id);
            const infoOpen = workspace.id === infoId;
            return (
              <li className={`workspace-item${selected ? " is-selected" : ""}${infoOpen ? " has-open-menu" : ""}`} key={workspace.id}>
                <button
                  className="workspace-select-button"
                  type="button"
                  disabled={disabled}
                  aria-current={selected ? "true" : undefined}
                  onClick={() => onSelectWorkspace(workspace.id)}
                >
                  <WorkspaceTile name={workspace.name} id={workspace.id} />
                  <strong className="workspace-name" title={workspace.name}>{workspace.name}</strong>
                  {!workspace.available ? (
                    <small className="workspace-unavailable">Unavailable</small>
                  ) : !workspace.usable ? (
                    <small className="workspace-policy-blocked" title="Blocked by server policy">Policy blocked</small>
                  ) : null}
                  {count !== undefined && <span className="count workspace-count" aria-hidden="true">{count}</span>}
                </button>
                <div className="workspace-item-menu">
                  <button
                    className="workspace-menu-trigger"
                    type="button"
                    aria-label={`Workspace info ${workspace.name}`}
                    aria-expanded={infoOpen}
                    title="Workspace info"
                    onClick={(event) => {
                      infoTrigger.current = event.currentTarget;
                      setInfoId(infoOpen ? null : workspace.id);
                    }}
                  >
                    <Icon name="info" size={14} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
