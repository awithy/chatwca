import * as React from "react";
import { useEffect, useRef, type ReactNode } from "react";

import { useShell } from "./AppShell.js";
import { StatusRing, ringLabel, type RingState } from "./ui/StatusRing.js";

export interface TopBarCrumb {
  readonly label: string;
  readonly onSelect: () => void;
}

export interface TopBarSheet {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Sheet contents; rendered only while open. */
  readonly content: ReactNode;
}

export interface TopBarProps {
  readonly title: string;
  /** Parent segment, e.g. the workspace; `←` and the segment both select it. */
  readonly crumb?: TopBarCrumb;
  /** Compact status shown with the title at ≤720px. */
  readonly status?: RingState;
  /** Extra compact facts shown under the title at ≤720px. */
  readonly mobileDetail?: ReactNode;
  readonly connected: boolean;
  /** Right-hand actions (hidden at ≤720px when a sheet is supplied). */
  readonly actions?: ReactNode;
  /** The `⋮` sheet used at ≤720px. */
  readonly sheet?: TopBarSheet;
}

/** 46px top bar with breadcrumb and actions; compacts to `☰ title ⋮` at ≤720px (§6.3). */
export function TopBar({ title, crumb, status, mobileDetail, connected, actions, sheet }: TopBarProps) {
  const { sidebarOpen, openSidebar } = useShell();
  const sheetTrigger = useRef<HTMLButtonElement>(null);
  const sheetOpen = sheet?.open ?? false;
  const onSheetOpenChange = sheet?.onOpenChange;

  useEffect(() => {
    if (!sheetOpen || onSheetOpenChange === undefined) return;
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape" || document.querySelector("[role='dialog'][aria-modal='true']") !== null) return;
      onSheetOpenChange?.(false);
      window.requestAnimationFrame(() => sheetTrigger.current?.focus());
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [sheetOpen, onSheetOpenChange]);

  // When the sheet closes with focus lost inside it, return focus to the trigger.
  const wasSheetOpen = useRef(false);
  useEffect(() => {
    if (wasSheetOpen.current && !sheetOpen) {
      const active = document.activeElement;
      if (active === null || active === document.body) sheetTrigger.current?.focus();
    }
    wasSheetOpen.current = sheetOpen;
  }, [sheetOpen]);

  return (
    <header className={`top-bar${sheet === undefined ? "" : " has-sheet"}`}>
      <button
        className="top-bar-menu icon-only"
        type="button"
        aria-label="Open workspaces and conversations"
        aria-expanded={sidebarOpen}
        onClick={(event) => {
          sheet?.onOpenChange(false);
          openSidebar(event.currentTarget);
        }}
      >
        <span aria-hidden="true">☰</span>
      </button>
      <nav className="crumb" aria-label="Breadcrumb">
        {crumb !== undefined && (
          <>
            <button className="crumb-back" type="button" aria-label={`Back to ${crumb.label}`} onClick={crumb.onSelect}>
              <span aria-hidden="true">←</span>
            </button>
            <button className="crumb-link" type="button" title={crumb.label} onClick={crumb.onSelect}>{crumb.label}</button>
            <span className="crumb-sep" aria-hidden="true">/</span>
          </>
        )}
        <span className="crumb-title" title={title} aria-current="page">
          {status !== undefined && <StatusRing state={status} className="crumb-status" />}
          <strong>{title}</strong>
          {status !== undefined && <span className="visually-hidden"> · {ringLabel(status)}</span>}
        </span>
        {mobileDetail !== undefined && <small className="crumb-detail">{mobileDetail}</small>}
      </nav>
      <span
        className={`top-bar-connection connection-dot${connected ? " is-connected" : ""}`}
        title={connected ? "Connected" : "Disconnected"}
        aria-hidden="true"
      />
      {actions !== undefined && <div className="top-bar-actions">{actions}</div>}
      {sheet !== undefined && (
        <button
          ref={sheetTrigger}
          className="top-bar-sheet-trigger icon-only"
          type="button"
          aria-label="Open conversation actions"
          aria-expanded={sheet.open}
          onClick={() => sheet.onOpenChange(!sheet.open)}
        >
          <span aria-hidden="true">⋮</span>
        </button>
      )}
      {sheet?.open === true && (
        <>
          <button
            className="top-bar-sheet-backdrop"
            type="button"
            aria-label="Close conversation actions"
            onClick={() => {
              sheet.onOpenChange(false);
              sheetTrigger.current?.focus();
            }}
          />
          <section className="top-bar-sheet" aria-label="Conversation actions">
            {sheet.content}
          </section>
        </>
      )}
    </header>
  );
}
