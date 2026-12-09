import * as React from "react";
import type { ReactNode } from "react";

import type { AccountSummary } from "../../../shared/auth.js";
import type { ConnectionStatus } from "../api/state.js";
import { useShell } from "./AppShell.js";
import { JUMP_SHORTCUT_KEYS, jumpShortcutLabel } from "./JumpSwitcher.js";
import { Avatar } from "./ui/Avatar.js";
import { Icon, type IconName } from "./ui/icons.js";

export type AppSection = "conversations" | "jobs" | "search";

export interface AppSidebarProps {
  readonly user: AccountSummary;
  readonly connection: ConnectionStatus;
  readonly section: AppSection;
  /** Omit to hide the Jobs entry (user role). */
  readonly jobCount?: number;
  readonly searchEnabled: boolean;
  readonly onNavigate: (section: AppSection) => void;
  readonly onSignOut: () => void;
  /** Opens Jump to…; omit to hide the button. */
  readonly onJump?: (trigger: HTMLElement) => void;
  /** Recent and Workspaces sections; they share the scroll region. */
  readonly children: ReactNode;
}

function connectionLabel(connection: ConnectionStatus): string {
  switch (connection) {
    case "connected": return "Connected";
    case "reconnecting": return "Reconnecting…";
    default: return "Connecting…";
  }
}

/** Brand, section nav, Recent, Workspaces and the account footer (design doc §6.2). */
export function AppSidebar({
  user,
  connection,
  section,
  jobCount,
  searchEnabled,
  onNavigate,
  onSignOut,
  onJump,
  children,
}: AppSidebarProps) {
  const { sidebarOpen, closeSidebar } = useShell();
  const items: { readonly id: AppSection; readonly label: string; readonly icon: IconName; readonly count?: number }[] = [
    { id: "conversations", label: "Conversations", icon: "chat" },
    ...(jobCount === undefined ? [] : [{ id: "jobs" as const, label: "Jobs", icon: "clock" as const, count: jobCount }]),
    ...(searchEnabled ? [{ id: "search" as const, label: "Search", icon: "search" as const }] : []),
  ];

  return (
    <aside className={`app-sidebar${sidebarOpen ? " is-open" : ""}`} aria-label="Workspaces and conversations">
      <div className="sidebar-brand-row">
        <span className="brand-mark" aria-hidden="true">W</span>
        <strong>chatwca</strong>
        <Avatar name={user.username} hueKey={user.id} />
      </div>

      {onJump !== undefined && (
        <button
          className="sidebar-jump"
          type="button"
          aria-keyshortcuts={JUMP_SHORTCUT_KEYS}
          onClick={(event) => onJump(event.currentTarget)}
        >
          <Icon name="search" />
          <span>Jump to…</span>
          <kbd aria-hidden="true">{jumpShortcutLabel()}</kbd>
        </button>
      )}

      <nav className="sidebar-nav" aria-label="Application sections">
        {items.map((item) => (
          <button
            key={item.id}
            className={`sidebar-nav-item${section === item.id ? " is-current" : ""}`}
            type="button"
            aria-current={section === item.id ? "page" : undefined}
            onClick={() => {
              closeSidebar();
              onNavigate(item.id);
            }}
          >
            <Icon name={item.icon} />
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && (
              <span className="sidebar-nav-count" aria-hidden="true">{item.count}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="sidebar-scroll">{children}</div>

      <footer className="sidebar-footer">
        <span className="sidebar-connection" role="status" title={connectionLabel(connection)}>
          <span className={`connection-dot${connection === "connected" ? " is-connected" : ""}${connection === "reconnecting" ? " is-reconnecting" : ""}`} aria-hidden="true" />
          <span className="visually-hidden">{connectionLabel(connection)}</span>
        </span>
        <span className="sidebar-account" title={`${user.username} · ${user.role}`}>{user.username} · {user.role}</span>
        <button className="btn ghost sidebar-sign-out" type="button" onClick={onSignOut}>Sign out</button>
      </footer>
    </aside>
  );
}
