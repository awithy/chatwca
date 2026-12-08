import * as React from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { Icon } from "./ui/icons.js";

export const PROPERTIES_PANEL_STORAGE_KEY = "chatwca.ui.propertiesPanel";
const PANEL_ID = "conversation-properties";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

function readStoredOpen(): boolean {
  try {
    return window.localStorage.getItem(PROPERTIES_PANEL_STORAGE_KEY) !== "closed";
  } catch {
    return true;
  }
}

/**
 * `docked` above 1050px (open state persisted), `drawer` at 721–1050px (transient overlay),
 * `sheet` at ≤720px, where the cards render in the top bar's `⋮` sheet instead (design doc D2, D3).
 */
export type PanelMode = "docked" | "drawer" | "sheet";

export interface PropertiesPanelState {
  readonly mode: PanelMode;
  readonly open: boolean;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly toggleRef: RefObject<HTMLButtonElement | null>;
}

export function usePropertiesPanel(conversationId: string | null): PropertiesPanelState {
  const narrow = useMediaQuery("(max-width: 1050px)");
  const mobile = useMediaQuery("(max-width: 720px)");
  const mode: PanelMode = mobile ? "sheet" : narrow ? "drawer" : "docked";
  const [docked, setDocked] = useState(readStoredOpen);
  const [drawer, setDrawer] = useState(false);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const open = mode === "docked" ? docked : mode === "drawer" && drawer;

  useEffect(() => {
    setDrawer(false);
  }, [conversationId, mode]);

  const close = useCallback(() => {
    if (mode === "drawer") setDrawer(false);
  }, [mode]);

  const toggle = useCallback(() => {
    if (mode === "drawer") {
      setDrawer((current) => !current);
      return;
    }
    if (mode !== "docked") return;
    setDocked((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(PROPERTIES_PANEL_STORAGE_KEY, next ? "open" : "closed");
      } catch {
        // Storage can be unavailable (private mode); the toggle still works for this page.
      }
      return next;
    });
  }, [mode]);

  useEffect(() => {
    if (mode !== "drawer" || !drawer) return;
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape" || document.querySelector("[role='dialog'][aria-modal='true']") !== null) return;
      setDrawer(false);
      toggleRef.current?.focus();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mode, drawer]);

  return { mode, open, toggle, close, toggleRef };
}

export function PropertiesPanelToggle({ panel }: { readonly panel: PropertiesPanelState }) {
  return (
    <button
      ref={panel.toggleRef}
      className="icon-only panel-toggle"
      type="button"
      aria-label="Toggle conversation details"
      aria-expanded={panel.open}
      {...(panel.open ? { "aria-controls": PANEL_ID } : {})}
      title={panel.open ? "Hide details" : "Show details"}
      onClick={panel.toggle}
    >
      <Icon name="panel" />
    </button>
  );
}

/** The 300px properties column, or an overlay drawer at ≤1050px. */
export function PropertiesPanel({ panel, children }: { readonly panel: PropertiesPanelState; readonly children: ReactNode }) {
  if (!panel.open) return null;
  return (
    <>
      {panel.mode === "drawer" && (
        <button
          className="conversation-panel-backdrop"
          type="button"
          aria-label="Close conversation details"
          onClick={() => {
            panel.close();
            panel.toggleRef.current?.focus();
          }}
        />
      )}
      <aside
        id={PANEL_ID}
        className={`conversation-panel${panel.mode === "drawer" ? " is-drawer" : ""}`}
        aria-label="Conversation details"
      >
        {children}
      </aside>
    </>
  );
}
