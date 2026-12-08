import * as React from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";

export interface ShellControls {
  /** Off-canvas sidebar state; only meaningful at ≤720px. */
  readonly sidebarOpen: boolean;
  readonly openSidebar: (trigger?: HTMLElement | null) => void;
  readonly closeSidebar: () => void;
}

const ShellContext = createContext<ShellControls>({
  sidebarOpen: false,
  openSidebar: () => undefined,
  closeSidebar: () => undefined,
});

export function useShell(): ShellControls {
  return useContext(ShellContext);
}

export interface AppShellProps {
  readonly sidebar: ReactNode;
  readonly sidebarOpen: boolean;
  readonly onSidebarOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}

/** Sidebar plus main grid shared by every section (design doc §6.1). */
export function AppShell({ sidebar, sidebarOpen, onSidebarOpenChange: setSidebarOpen, children }: AppShellProps) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const openSidebar = useCallback((trigger?: HTMLElement | null) => {
    returnFocus.current = trigger ?? null;
    setSidebarOpen(true);
  }, [setSidebarOpen]);
  const closeSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const controls = useMemo(() => ({ sidebarOpen, openSidebar, closeSidebar }), [sidebarOpen, openSidebar, closeSidebar]);

  useEffect(() => {
    if (!sidebarOpen) return;
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape" || document.querySelector("[role='dialog'][aria-modal='true']") !== null) return;
      setSidebarOpen(false);
      returnFocus.current?.focus();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [sidebarOpen, setSidebarOpen]);

  return (
    <ShellContext.Provider value={controls}>
      <div className={`shell${sidebarOpen ? " is-sidebar-open" : ""}`}>
        {sidebar}
        {sidebarOpen && (
          <button
            className="shell-backdrop"
            type="button"
            aria-label="Close workspaces and conversations"
            onClick={() => {
              setSidebarOpen(false);
              returnFocus.current?.focus();
            }}
          />
        )}
        <div className="shell-main">{children}</div>
      </div>
    </ShellContext.Provider>
  );
}
