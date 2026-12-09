import * as React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";

import { Modal } from "./Modal.js";
import {
  buildJumpGroups,
  highlightParts,
  type JumpOption,
  type JumpSectionEntry,
  type MatchRange,
} from "./jump-items.js";
import type { RecentConversation } from "./recent-conversations.js";
import { WorkspaceTile } from "./ui/Avatar.js";
import { StatusRing, conversationRingState, ringLabel } from "./ui/StatusRing.js";
import { formatRelativeTime } from "./ui/format.js";
import { Icon, type IconName } from "./ui/icons.js";

/** Only the id and name are read, so admin and user workspace summaries both fit. */
interface NamedWorkspace {
  readonly id: string;
  readonly name: string;
}

export const JUMP_SHORTCUT_KEYS = "Control+K Meta+K";

/** `⌘K` on Apple platforms, `Ctrl K` elsewhere; both chords work everywhere. */
export function jumpShortcutLabel(): string {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent;
  return /Mac|iPhone|iPad|iPod/.test(platform) ? "⌘K" : "Ctrl K";
}

export function isJumpShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
}

export interface JumpSwitcherControls {
  readonly isOpen: boolean;
  /** Opens the switcher; focus returns to `trigger` (default: the focused element) when it closes. */
  readonly open: (trigger?: HTMLElement | null) => void;
  readonly close: () => void;
  readonly returnFocusRef: RefObject<HTMLElement | null>;
}

/** Open state plus the global `⌘K`/`Ctrl+K` toggle. Ignored while another modal dialog is open. */
export function useJumpSwitcher(): JumpSwitcherControls {
  const [isOpen, setIsOpen] = useState(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const open = useCallback((trigger?: HTMLElement | null) => {
    returnFocusRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setIsOpen(true);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (!isJumpShortcut(event) || event.repeat) return;
      if (isOpen) {
        event.preventDefault();
        setIsOpen(false);
        return;
      }
      if (document.querySelector("[role='dialog'][aria-modal='true']") !== null) return;
      event.preventDefault();
      open();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, open]);

  return { isOpen, open, close, returnFocusRef };
}

export interface JumpSwitcherProps<S> {
  /** Newest first. */
  readonly conversations: readonly RecentConversation<S>[];
  readonly workspaces: readonly NamedWorkspace[];
  readonly sections: readonly JumpSectionEntry[];
  readonly searchEnabled: boolean;
  readonly returnFocusRef: RefObject<HTMLElement | null>;
  /** Called after the switcher asks to close; perform the navigation here. */
  readonly onSelect: (option: JumpOption<S>) => void;
  readonly onClose: () => void;
}

const SECTION_ICONS: Readonly<Record<string, IconName>> = {
  conversations: "chat",
  jobs: "clock",
  search: "search",
};

function Highlighted({ text, ranges }: { readonly text: string; readonly ranges: readonly MatchRange[] }) {
  return (
    <>
      {highlightParts(text, ranges).map((part, index) => (part.match ? <mark key={index}>{part.text}</mark> : part.text))}
    </>
  );
}

function resultCount(count: number): string {
  if (count === 0) return "No matches";
  return count === 1 ? "1 result" : `${count} results`;
}

/**
 * Jump to… (design doc D9): a modal combobox over Recent conversations, workspaces and sections,
 * with "Search messages for “…”" last when Global Search is enabled. Not a command palette.
 */
export function JumpSwitcher<S>({
  conversations,
  workspaces,
  sections,
  searchEnabled,
  returnFocusRef,
  onSelect,
  onClose,
}: JumpSwitcherProps<S>) {
  const baseId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const now = useMemo(() => Date.now(), []);
  const workspaceNames = useMemo(() => new Map(workspaces.map((workspace) => [workspace.id, workspace.name])), [workspaces]);
  const groups = useMemo(
    () => buildJumpGroups({ query, conversations, workspaces, sections, searchEnabled }),
    [query, conversations, workspaces, sections, searchEnabled],
  );
  const options = useMemo(() => groups.flatMap((group) => group.options), [groups]);
  const active = options.length === 0 ? -1 : Math.min(activeIndex, options.length - 1);
  const optionId = (option: JumpOption<S>) => `${baseId}-${option.id}`;
  const activeId = active === -1 ? undefined : optionId(options[active]!);

  useEffect(() => {
    if (activeId === undefined) return;
    document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function choose(option: JumpOption<S>): void {
    onClose();
    onSelect(option);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        if (options.length === 0) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex((active + step + options.length) % options.length);
        return;
      }
      case "Enter": {
        event.preventDefault();
        if (active !== -1) choose(options[active]!);
        return;
      }
      default:
    }
  }

  const listboxId = `${baseId}-listbox`;
  const titleId = `${baseId}-title`;
  let index = -1;

  return (
    <Modal
      labelledBy={titleId}
      returnFocusRef={returnFocusRef}
      className="jump-switcher"
      backdropClassName="jump-backdrop"
      closeOnBackdrop
      onClose={onClose}
    >
      <h2 id={titleId} className="visually-hidden">Jump to</h2>
      <div className="jump-input-row">
        <Icon name="search" />
        <input
          type="text"
          role="combobox"
          aria-label="Jump to conversation, workspace or section"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          // Focus at commit, before Modal's frame-delayed focus, so keys typed right after the shortcut land here.
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder={searchEnabled ? "Jump to a conversation, workspace or section, or search messages…" : "Jump to a conversation, workspace or section…"}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
        />
        <kbd aria-hidden="true">Esc</kbd>
      </div>
      <div className="jump-results">
        <div id={listboxId} role="listbox" aria-label="Jump destinations">
          {groups.map((group) => {
            const headingId = `${baseId}-group-${group.id}`;
            return (
              <div key={group.id} className="jump-group" role="group" aria-labelledby={headingId}>
                <div className="jump-group-label" id={headingId} role="presentation">{group.label}</div>
                {group.options.map((option) => {
                  index += 1;
                  const position = index;
                  const id = optionId(option);
                  const labelId = `${id}-label`;
                  const detailId = `${id}-detail`;
                  let leading: React.ReactNode;
                  let detail: React.ReactNode = null;
                  if (option.kind === "conversation") {
                    const conversation = option.conversation;
                    const ring = conversationRingState(conversation.status, conversation.scheduledJob);
                    leading = <StatusRing state={ring} />;
                    detail = (
                      <small id={detailId}>
                        <span className="visually-hidden">{ringLabel(ring)} · </span>
                        {workspaceNames.get(conversation.workspaceId) ?? "Unknown workspace"} · {formatRelativeTime(conversation.modifiedAt, now)}
                      </small>
                    );
                  } else if (option.kind === "workspace") {
                    leading = <WorkspaceTile name={option.workspace.name} id={option.workspace.id} />;
                    detail = <small id={detailId}>Workspace</small>;
                  } else if (option.kind === "section") {
                    leading = <Icon name={SECTION_ICONS[option.section] ?? "chat"} />;
                  } else {
                    leading = <Icon name="search" />;
                  }
                  return (
                    <div
                      key={option.id}
                      id={id}
                      className={`jump-option jump-option-${option.kind}${position === active ? " is-active" : ""}`}
                      role="option"
                      aria-selected={position === active}
                      aria-labelledby={labelId}
                      aria-describedby={detail === null ? undefined : detailId}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => { if (position !== active) setActiveIndex(position); }}
                      onClick={() => choose(option)}
                    >
                      {leading}
                      <span className="jump-option-label" id={labelId}><Highlighted text={option.label} ranges={option.ranges} /></span>
                      {detail}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {options.length === 0 && <p className="jump-empty">No matches</p>}
      </div>
      <div className="jump-footer" aria-hidden="true">
        <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
        <span><kbd>↵</kbd> open</span>
        <span><kbd>esc</kbd> close</span>
      </div>
      <p className="visually-hidden" role="status">{resultCount(options.length)}</p>
    </Modal>
  );
}
