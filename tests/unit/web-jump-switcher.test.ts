// No DOM environment (jsdom/happy-dom) is installed, so these tests cover the switcher through static
// markup only; keyboard handling, focus and the Modal portal are covered by browser specs.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConversationSummary } from "../../src/shared/protocol.js";
import { AppSidebar, type AppSidebarProps } from "../../src/web/src/components/AppSidebar.js";
import {
  JUMP_SHORTCUT_KEYS,
  JumpSwitcher,
  isJumpShortcut,
  jumpShortcutLabel,
  type JumpSwitcherProps,
} from "../../src/web/src/components/JumpSwitcher.js";
import type { RecentConversation } from "../../src/web/src/components/recent-conversations.js";

// Modal portals into document.body, which does not exist under node; render its dialog inline.
vi.mock("../../src/web/src/components/Modal.js", () => ({
  Modal: ({ labelledBy, className, children }: { labelledBy: string; className?: string; children: ReactNode }) =>
    createElement("div", { className: `modal ${className ?? ""}`, role: "dialog", "aria-modal": "true", "aria-labelledby": labelledBy }, children),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

function key(overrides: Partial<Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">>) {
  return { key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...overrides };
}

describe("isJumpShortcut", () => {
  it("accepts Meta or Control with k or K", () => {
    expect(isJumpShortcut(key({ metaKey: true }))).toBe(true);
    expect(isJumpShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isJumpShortcut(key({ metaKey: true, key: "K" }))).toBe(true);
    expect(isJumpShortcut(key({ ctrlKey: true, key: "K" }))).toBe(true);
    expect(isJumpShortcut(key({ metaKey: true, ctrlKey: true }))).toBe(true);
  });

  it("rejects Alt, Shift, no modifier and other keys", () => {
    expect(isJumpShortcut(key({}))).toBe(false);
    expect(isJumpShortcut(key({ key: "K" }))).toBe(false);
    expect(isJumpShortcut(key({ metaKey: true, altKey: true }))).toBe(false);
    expect(isJumpShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isJumpShortcut(key({ ctrlKey: true, shiftKey: true, key: "K" }))).toBe(false);
    expect(isJumpShortcut(key({ ctrlKey: true, key: "j" }))).toBe(false);
    expect(isJumpShortcut(key({ metaKey: true, key: "Enter" }))).toBe(false);
  });

  it("advertises both chords", () => {
    expect(JUMP_SHORTCUT_KEYS).toBe("Control+K Meta+K");
  });
});

describe("jumpShortcutLabel", () => {
  it("shows ⌘K on Apple platforms and Ctrl K elsewhere", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "" });
    expect(jumpShortcutLabel()).toBe("⌘K");
    vi.stubGlobal("navigator", { platform: "", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" });
    expect(jumpShortcutLabel()).toBe("⌘K");
    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "" });
    expect(jumpShortcutLabel()).toBe("Ctrl K");
    vi.stubGlobal("navigator", undefined);
    expect(jumpShortcutLabel()).toBe("Ctrl K");
  });
});

describe("AppSidebar Jump to… button", () => {
  function renderSidebar(overrides: Partial<AppSidebarProps> = {}): string {
    return renderToStaticMarkup(createElement(AppSidebar, {
      user: { id: "operator", username: "admin", role: "admin" },
      connection: "connected",
      section: "conversations",
      jobCount: 2,
      searchEnabled: true,
      onNavigate: () => undefined,
      onSignOut: () => undefined,
      children: createElement("section", null, "Recent"),
      ...overrides,
    }));
  }

  it("is hidden without onJump", () => {
    const markup = renderSidebar();
    expect(markup).not.toContain("sidebar-jump");
    expect(markup).not.toContain("Jump to");
    expect(markup).not.toContain("aria-keyshortcuts");
  });

  it("renders above the section nav with its name, shortcut and hidden key hint", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "" });
    const markup = renderSidebar({ onJump: () => undefined });
    const button = /<button class="sidebar-jump"[^>]*>(.*?)<\/button>/.exec(markup);
    expect(button).not.toBeNull();
    expect(button![0]).toContain('type="button"');
    expect(button![0]).toContain('aria-keyshortcuts="Control+K Meta+K"');
    expect(button![0]).not.toContain("aria-label");
    // Accessible name comes from the visible text; the kbd is hidden from assistive technology.
    expect(button![1]).toContain("<span>Jump to…</span>");
    expect(button![1]).toContain('<kbd aria-hidden="true">⌘K</kbd>');
    expect(markup.indexOf("sidebar-jump")).toBeLessThan(markup.indexOf('aria-label="Application sections"'));
  });

  it("shows Ctrl K off Apple platforms", () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "" });
    expect(renderSidebar({ onJump: () => undefined })).toContain('<kbd aria-hidden="true">Ctrl K</kbd>');
  });
});

function conversation(id: string, title: string, overrides: Partial<RecentConversation> = {}): RecentConversation {
  const workspaceId = overrides.workspaceId ?? "ws-1";
  const modifiedAt = overrides.modifiedAt ?? Date.now() - 2 * 60 * 60 * 1000;
  const summary: ConversationSummary = {
    id,
    workspaceId,
    sessionFile: `/sessions/${id}.jsonl`,
    title,
    cwd: `/work/${workspaceId}`,
    modifiedAt,
    messageCount: 1,
    status: "idle",
    runnable: true,
  };
  return { id, workspaceId, title, status: "idle", modifiedAt, scheduledJob: false, runnable: true, summary, ...overrides };
}

function renderSwitcher(overrides: Partial<JumpSwitcherProps<ConversationSummary>> = {}): string {
  return renderToStaticMarkup(createElement(JumpSwitcher<ConversationSummary>, {
    conversations: [conversation("c1", "Deploy plan"), conversation("c2", "Notes", { workspaceId: "ws-2", status: "streaming", scheduledJob: true })],
    workspaces: [{ id: "ws-1", name: "Alpha" }, { id: "ws-2", name: "Beta" }],
    sections: [{ id: "conversations", label: "Conversations" }, { id: "jobs", label: "Jobs" }],
    searchEnabled: true,
    returnFocusRef: { current: null },
    onSelect: () => undefined,
    onClose: () => undefined,
    ...overrides,
  }));
}

function attribute(markup: string, name: string): string | undefined {
  return new RegExp(`${name}="([^"]*)"`).exec(markup)?.[1];
}

function options(markup: string): string[] {
  return [...markup.matchAll(/<div[^>]*role="option"[^>]*>.*?<\/div>/g)].map((match) => match[0]);
}

describe("JumpSwitcher markup", () => {
  it("labels the dialog, combobox and listbox", () => {
    const markup = renderSwitcher();
    expect(markup).toMatch(/^<div class="modal jump-switcher" role="dialog" aria-modal="true" aria-labelledby="([^"]+)"><h2 id="\1" class="visually-hidden">Jump to<\/h2>/);

    const input = /<input[^>]*>/.exec(markup)![0];
    expect(input).toContain('role="combobox"');
    expect(input).toContain('aria-label="Jump to conversation, workspace or section"');
    expect(input).toContain('aria-expanded="true"');
    expect(input).toContain('aria-autocomplete="list"');
    expect(input).toContain('value=""');
    const listbox = /<div id="([^"]+)" role="listbox" aria-label="Jump destinations">/.exec(markup);
    expect(listbox).not.toBeNull();
    expect(attribute(input, "aria-controls")).toBe(listbox![1]);
    expect(markup).toContain('<kbd aria-hidden="true">Esc</kbd>');
  });

  it("groups options under labelled groups and activates the first option", () => {
    const markup = renderSwitcher();
    const groups = [...markup.matchAll(/role="group" aria-labelledby="([^"]+)"><div class="jump-group-label" id="([^"]+)" role="presentation">([^<]+)</g)];
    expect(groups.map((group) => group[3])).toEqual(["Recent", "Workspaces", "Go to"]);
    for (const group of groups) expect(group[1]).toBe(group[2]);

    const rendered = options(markup);
    expect(rendered).toHaveLength(6);
    expect(rendered.map((option) => /class="([^"]+)"/.exec(option)![1])).toEqual([
      "jump-option jump-option-conversation is-active",
      "jump-option jump-option-conversation",
      "jump-option jump-option-workspace",
      "jump-option jump-option-workspace",
      "jump-option jump-option-section",
      "jump-option jump-option-section",
    ]);
    expect(rendered.map((option) => attribute(option, "aria-selected"))).toEqual(["true", "false", "false", "false", "false", "false"]);
    const input = /<input[^>]*>/.exec(markup)![0];
    expect(attribute(input, "aria-activedescendant")).toBe(attribute(rendered[0]!, "id"));
    // No search option without a query.
    expect(markup).not.toContain("Search messages");
  });

  it("names options by their content: the label, then any visible detail", () => {
    const markup = renderSwitcher();
    const [first, second, workspace, , section] = options(markup);
    // The name holds all visible text (WCAG 2.5.3 label in name), so there is no label or description.
    for (const option of options(markup)) {
      expect(option).not.toContain("aria-labelledby");
      expect(option).not.toContain("aria-describedby");
    }
    expect(first).toContain('<span class="jump-option-label">Deploy plan</span> <small><span class="visually-hidden">Idle · </span>Alpha · 2h</small>');
    expect(second).toContain('<small><span class="visually-hidden">Scheduled run · </span>Beta · 2h</small>');
    // Workspaces and sections show their label alone; the group heading says what they are.
    expect(workspace).not.toContain("<small");
    expect(section).not.toContain("<small");
  });

  it("falls back to Unknown workspace for an unlisted workspace", () => {
    const markup = renderSwitcher({ conversations: [conversation("c1", "Orphan", { workspaceId: "gone" })] });
    expect(markup).toContain("</span>Unknown workspace · 2h</small>");
  });

  it("announces the result count", () => {
    expect(renderSwitcher()).toContain('<p class="visually-hidden" role="status">6 results</p>');
    expect(renderSwitcher({ conversations: [], workspaces: [], sections: [{ id: "jobs", label: "Jobs" }] }))
      .toContain('<p class="visually-hidden" role="status">1 result</p>');
  });

  it("shows No matches with no options and no active descendant", () => {
    const markup = renderSwitcher({ conversations: [], workspaces: [], sections: [] });
    expect(markup).toContain('<p class="jump-empty">No matches</p>');
    expect(markup).toContain('<p class="visually-hidden" role="status">No matches</p>');
    expect(options(markup)).toEqual([]);
    expect(/<input[^>]*>/.exec(markup)![0]).not.toContain("aria-activedescendant");
    expect(renderSwitcher()).not.toContain("jump-empty");
  });

  it("varies the placeholder with search", () => {
    expect(renderSwitcher()).toContain('placeholder="Jump to a conversation, workspace or section, or search messages…"');
    expect(renderSwitcher({ searchEnabled: false })).toContain('placeholder="Jump to a conversation, workspace or section…"');
  });

  it("hides the key hints footer", () => {
    expect(renderSwitcher()).toContain('<div class="jump-footer" aria-hidden="true">');
  });
});
