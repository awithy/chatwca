import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { LiveConversationStatus, QueueState } from "../../src/shared/protocol.js";
import { Composer, type ComposerProps } from "../../src/web/src/components/Composer.js";

const emptyQueue: QueueState = { steering: [], followUp: [] };

function render(
  status: LiveConversationStatus,
  overrides: Partial<ComposerProps> = {},
): string {
  return renderToStaticMarkup(createElement(Composer, {
    status,
    draft: "",
    queue: emptyQueue,
    connected: true,
    onDraftChange: () => undefined,
    onPrompt: async () => undefined,
    onAbort: async () => undefined,
    onError: () => undefined,
    ...overrides,
  }));
}

/** Opening tags of all buttons, with their inner markup. */
function buttons(html: string): { readonly attrs: string; readonly inner: string }[] {
  return [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((match) => ({
    attrs: match[1] ?? "",
    inner: match[2] ?? "",
  }));
}

function text(inner: string): string {
  return inner.replace(/<kbd[^>]*>[\s\S]*?<\/kbd>/g, "").replace(/<[^>]+>/g, "").trim();
}

function primaryButtons(html: string) {
  return buttons(html).filter((button) => /class="[^"]*\bcomposer-submit\b/.test(button.attrs));
}

function abortButtons(html: string) {
  return buttons(html).filter((button) => /class="[^"]*\bcomposer-abort\b/.test(button.attrs));
}

function statusRegion(html: string): string | undefined {
  return /<div[^>]*role="status"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1];
}

function hintSpoken(html: string): string | undefined {
  const hint = /<span id="composer-hint"[^>]*>([\s\S]*?)<\/span><span id="attachment-limits"/.exec(html)?.[1];
  return hint === undefined ? undefined : /<span class="visually-hidden">([^<]*)<\/span>/.exec(hint)?.[1];
}

function attachButton(html: string) {
  return buttons(html).find((button) => button.attrs.includes('aria-label="Attach images"'));
}

describe("Composer", () => {
  it("renders a single Send button and no streaming controls while idle", () => {
    const html = render("idle");
    const primary = primaryButtons(html);
    expect(primary).toHaveLength(1);
    expect(primary[0]?.attrs).toMatch(/class="btn primary composer-submit"/);
    expect(text(primary[0]?.inner ?? "")).toBe("Send");
    expect(primary[0]?.inner).toContain('<kbd aria-hidden="true">↵</kbd>');

    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain('role="radio"');
    expect(abortButtons(html)).toHaveLength(0);
    expect(html).not.toContain("Abort");
    expect(html).not.toContain("queue-summary");
    expect(hintSpoken(html)).toMatch(/^Enter to send/);
    expect(statusRegion(html)).toBe("");
    expect(html).toContain('id="conversation-composer"');
    expect(html).toContain('aria-describedby="composer-hint attachment-limits"');
    expect(attachButton(html)?.attrs).not.toContain("disabled");
  });

  it("renders the delivery radiogroup, Steer action and Abort while streaming", () => {
    const html = render("streaming");
    const group = /<div[^>]*role="radiogroup"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    expect(group?.[0]).toContain('aria-label="Prompt delivery"');
    const radios = buttons(group?.[1] ?? "");
    expect(radios).toHaveLength(2);
    expect(text(radios[0]?.inner ?? "")).toBe("Steer");
    expect(radios[0]?.attrs).toContain('role="radio"');
    expect(radios[0]?.attrs).toContain('aria-checked="true"');
    expect(radios[0]?.attrs).toContain('tabindex="0"');
    expect(text(radios[1]?.inner ?? "")).toBe("Follow up");
    expect(radios[1]?.attrs).toContain('role="radio"');
    expect(radios[1]?.attrs).toContain('aria-checked="false"');
    expect(radios[1]?.attrs).toContain('tabindex="-1"');

    const primary = primaryButtons(html);
    expect(primary).toHaveLength(1);
    expect(text(primary[0]?.inner ?? "")).toBe("Steer");

    const abort = abortButtons(html);
    expect(abort).toHaveLength(1);
    expect(text(abort[0]?.inner ?? "")).toBe("Abort");
    expect(abort[0]?.attrs).not.toContain("disabled");

    expect(html).toContain('placeholder="Add guidance or queue the next prompt…"');
    expect(hintSpoken(html)).toMatch(/^Enter to steer/);
    expect(statusRegion(html)).toBe("");
  });

  it("announces the queue in the status region", () => {
    const html = render("streaming", {
      queue: {
        steering: [{ text: "steer", imageCount: 0 }],
        followUp: [
          { text: "next", imageCount: 0 },
          { text: "after", imageCount: 1 },
        ],
      },
    });
    expect(statusRegion(html)).toBe("1 steering and 2 follow-up prompts queued");
    expect(html).not.toContain("queue-summary");
  });

  it("keeps Abort but hides Send when idle and mutation-locked", () => {
    const html = render("idle", { mutationLocked: true });
    expect(primaryButtons(html)).toHaveLength(0);
    expect(html).not.toContain(">Send<");
    const abort = abortButtons(html);
    expect(abort).toHaveLength(1);
    expect(text(abort[0]?.inner ?? "")).toBe("Abort");
    expect(abort[0]?.attrs).not.toContain("disabled");
    expect(attachButton(html)?.attrs).toContain('disabled=""');
    expect(html).not.toContain('role="radiogroup"');
  });

  it("shows a disabled Stopping… button and no primary action while aborting", () => {
    const html = render("aborting");
    expect(primaryButtons(html)).toHaveLength(0);
    const abort = abortButtons(html);
    expect(abort).toHaveLength(1);
    expect(text(abort[0]?.inner ?? "")).toBe("Stopping…");
    expect(abort[0]?.attrs).toContain('disabled=""');
    expect(html).not.toContain('role="radiogroup"');
    expect(hintSpoken(html)).toBeUndefined();
  });

  it("renders neither primary nor Abort button in the error state", () => {
    const html = render("error");
    expect(primaryButtons(html)).toHaveLength(0);
    expect(abortButtons(html)).toHaveLength(0);
    expect(html).not.toContain('role="radiogroup"');
    expect(hintSpoken(html)).toBeUndefined();
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
  });
});
