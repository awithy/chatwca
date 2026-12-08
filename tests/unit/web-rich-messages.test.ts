import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { NormalizedMessage } from "../../src/shared/protocol.js";
import {
  MarkdownContent,
  markdownUrl,
} from "../../src/web/src/components/MarkdownContent.js";
import { MessageTimeline } from "../../src/web/src/components/MessageTimeline.js";
import { ThinkingRow } from "../../src/web/src/components/ThinkingRow.js";
import { ToolRow } from "../../src/web/src/components/ToolRow.js";

function render(component: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(component);
}

describe("rich message rendering", () => {
  it("rewrites local Markdown image paths through the conversation image endpoint", () => {
    expect(markdownUrl("penguin.png", "conversation one")).toBe(
      "/api/conversations/conversation%20one/workspace-images?path=penguin.png",
    );
    expect(markdownUrl("file:///workspace/generated image.webp", "one")).toBe(
      "/api/conversations/one/workspace-images?path=%2Fworkspace%2Fgenerated%20image.webp",
    );
    expect(markdownUrl("https://example.test/image.png", "one")).toBe(
      "https://example.test/image.png",
    );

    const html = render(createElement(MarkdownContent, {
      text: "![Penguin](penguin.png)",
      conversationId: "one",
    }));
    expect(html).toContain(
      'src="/api/conversations/one/workspace-images?path=penguin.png"',
    );
  });

  it("keeps thinking collapsed by default and renders it as untrusted text", () => {
    const html = render(createElement(ThinkingRow, {
      text: '<script data-secret="yes">inspect()</script>',
    }));

    expect(html).toContain('<details class="thinking-block">');
    expect(html).not.toContain("<details open");
    expect(html).toContain("&lt;script data-secret=&quot;yes&quot;&gt;");
    expect(html).not.toContain("<script");
  });

  it.each([
    ["running", { isError: false }, "Running"],
    ["succeeded", { isError: false }, "Succeeded"],
    ["failed", { isError: true }, "Failed"],
  ] as const)("distinguishes a %s tool", (status, outcome, label) => {
    const result = outcome === undefined ? undefined : {
      type: "tool-result" as const,
      toolCallId: "call-1",
      toolName: "bash",
      content: "done",
      isError: outcome.isError,
      truncated: false,
    };
    const html = render(createElement(ToolRow, {
      call: {
        type: "tool-call",
        toolCallId: "call-1",
        toolName: "bash",
        arguments: { command: "pwd" },
        status,
      },
      result,
    }));

    expect(html).toContain(`tool-status-${status}`);
    expect(html).toContain(`aria-label="bash tool call: ${label}"`);
    expect(html).toContain('<span class="tool-args" title="pwd">pwd</span>');
    // The summary already shows the whole command, so the body does not repeat the arguments.
    expect(html).not.toContain("tool-arguments");
  });

  it("summarises edits with line-count badges and keeps the full arguments in the body", () => {
    const html = render(createElement(ToolRow, {
      call: {
        type: "tool-call",
        toolCallId: "call-edit",
        toolName: "edit",
        arguments: { path: "unit.service", edits: [{ oldText: "a", newText: "b\nc\nd" }] },
        status: "succeeded",
      },
      result: undefined,
    }));
    expect(html).toContain('<span class="tool-args" title="unit.service">unit.service</span>');
    expect(html).toContain('<span class="tool-badge tool-badge-added">+3</span>');
    expect(html).toContain('<span class="tool-badge tool-badge-removed">−1</span>');
    expect(html).toContain('class="tool-arguments"');
  });

  it("tints failing output lines and marks error results red", () => {
    const result = (isError: boolean) => ({
      type: "tool-result" as const, toolCallId: "c", toolName: "bash",
      content: "Active: failed\nall good", isError, truncated: false,
    });
    const hint = render(createElement(ToolRow, { call: undefined, result: result(false) }));
    expect(hint).toContain('<span class="out-line is-bad">Active: failed\n</span><span class="out-line">all good\n</span>');
    expect(hint).toContain('class="tool-output"');
    const failed = render(createElement(ToolRow, { call: undefined, result: result(true) }));
    expect(failed).toContain('class="tool-output is-error"');
  });

  it("shows bounded-output truncation metadata and escapes tool content", () => {
    const html = render(createElement(ToolRow, {
      call: undefined,
      result: {
        type: "tool-result",
        toolCallId: "call-1",
        toolName: "read",
        content: "<img onerror=alert(1)>",
        isError: false,
        truncated: true,
        originalBytes: 70_000,
      },
    }));

    expect(html).toContain('class="tool-output"');
    expect(html).toContain('<span class="tool-badge tool-badge-truncated">truncated</span>');
    expect(html).toContain("&lt;img onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("Output truncated for browser display");
    expect(html).toContain("original size");
  });

  it("links a persisted tool result to its call and does not render a duplicate message", () => {
    const messages: NormalizedMessage[] = [
      {
        entryId: "assistant-1",
        role: "assistant",
        blocks: [
          { type: "thinking", text: "Check the workspace." },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            arguments: { command: "pwd" },
            status: "succeeded",
          },
        ],
      },
      {
        entryId: "result-1",
        role: "assistant",
        blocks: [{
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "bash",
          content: "/workspace",
          isError: false,
          truncated: false,
        }],
      },
    ];
    const html = render(createElement(MessageTimeline, {
      messages,
      notices: [],
      queue: { steering: [], followUp: [] },
      streaming: false,
      cwd: "/workspace",
    }));

    expect(html.match(/class="tool-call-card/g)).toHaveLength(1);
    expect(html).toContain("/workspace");
    expect(html).not.toContain('data-entry-id="result-1"');
    expect(html).toContain('class="thinking-block"');
  });

  it("renders referenced tool-result images inline and keeps the full image link", () => {
    const messages: NormalizedMessage[] = [
      {
        entryId: "assistant-image-call",
        role: "assistant",
        blocks: [{
          type: "tool-call",
          toolCallId: "call-image",
          toolName: "read",
          arguments: { path: "penguin.png" },
          status: "succeeded",
        }],
      },
      {
        entryId: "tool-image-entry",
        role: "assistant",
        blocks: [
          {
            type: "tool-result",
            toolCallId: "call-image",
            toolName: "read",
            content: "Read image file [image/png]",
            isError: false,
            truncated: false,
          },
          {
            type: "image",
            image: {
              mimeType: "image/png",
              url: "/api/conversations/one/messages/tool-image-entry/images/0",
            },
            alt: "Generated image",
          },
        ],
      },
    ];
    const html = render(createElement(MessageTimeline, {
      messages,
      notices: [],
      queue: { steering: [], followUp: [] },
      streaming: false,
      cwd: "/workspace",
    }));

    expect(html).toContain('class="message-image"');
    expect(html).toContain('src="/api/conversations/one/messages/tool-image-entry/images/0"');
    expect(html).toContain('alt="Generated image"');
    expect(html).toContain('aria-label="Open Generated image"');
  });

  it("ends a run with one metadata line summed over its messages, after the failure alert", () => {
    const messages: NormalizedMessage[] = [
      {
        entryId: "assistant-usage",
        role: "assistant",
        blocks: [{ type: "text", text: "Partial" }],
        stopReason: "tool-use",
        usage: {
          inputTokens: 1_234,
          outputTokens: 56,
          cacheReadTokens: 700,
          cacheWriteTokens: 12,
          totalCost: 0.012345,
        },
      },
      {
        entryId: "assistant-error",
        role: "assistant",
        blocks: [],
        stopReason: "error",
        usage: { inputTokens: 1_000, outputTokens: 4 },
        error: {
          code: "model_failed",
          message: "Provider <failed>",
        },
      },
    ];
    const html = render(createElement(MessageTimeline, {
      messages,
      notices: [],
      queue: { steering: [], followUp: [] },
      streaming: false,
      cwd: "/workspace",
    }));

    expect(html.match(/aria-label="Run metadata"/g)).toHaveLength(1);
    expect(html).toContain('<span class="run-stop tone-error"><i aria-hidden="true"></i>Error</span>');
    expect(html).toContain("<span>2,234 in</span><span>60 out</span><span>700 cached</span><span>$0.0123</span>");
    expect(html).toContain("12 cache-write tokens");
    expect(html).toContain("$0.012345 cost");
    expect(html).not.toContain("Tool use");
    expect(html).toContain("Run failed");
    expect(html).toContain("Provider &lt;failed&gt;");
    expect(html).not.toContain("Provider <failed>");
    expect(html.indexOf("Run failed")).toBeLessThan(html.indexOf("Run metadata"));
    // The final message owns the metadata line; both messages keep their entry anchors.
    expect(html).toContain('data-entry-id="assistant-usage"');
    expect(html.indexOf('data-entry-id="assistant-error"')).toBeLessThan(html.indexOf("Run metadata"));
  });

  it("shows Pi and the time once per run, with compact continuation segments", () => {
    const html = render(createElement(MessageTimeline, {
      messages: [
        { entryId: "u", role: "user", blocks: [{ type: "text", text: "Go" }], forkEligible: false, timestamp: 1_000 },
        {
          entryId: "a1", role: "assistant", timestamp: 2_000, stopReason: "tool-use",
          blocks: [{ type: "text", text: "First" }, { type: "tool-call", toolCallId: "t", toolName: "bash", arguments: { command: "ls" }, status: "succeeded" }],
        },
        { entryId: "a2", role: "assistant", timestamp: 3_000, blocks: [{ type: "text", text: "Second" }], stopReason: "stop" },
      ],
      notices: [],
      queue: { steering: [], followUp: [] },
      streaming: false,
      cwd: "/workspace",
    }));
    expect(html.match(/<strong>Pi<\/strong>/g)).toHaveLength(1);
    expect(html.match(/class="pi-node"/g)).toHaveLength(1);
    expect(html.match(/<time /g)).toHaveLength(2);
    expect(html).toContain("rail-assistant is-continued");
    expect(html.match(/class="chat-message message-assistant"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Assistant message"');
  });

  it("keeps run notices inline at their event position and queued prompts at the end", () => {
    const html = render(createElement(MessageTimeline, {
      messages: [
        {
          entryId: "assistant-1",
          role: "assistant",
          blocks: [{ type: "text", text: "Model prose" }],
          stopReason: "stop",
        },
        {
          entryId: "user-2",
          role: "user",
          blocks: [{ type: "text", text: "A later prompt" }],
          forkEligible: true,
        },
      ],
      notices: [
        {
          afterMessageCount: 1,
          notice: {
            kind: "retry",
            phase: "scheduled",
            message: "A model retry has been scheduled.",
            attempt: 2,
            maxAttempts: 3,
            delayMs: 1_500,
          },
        },
        {
          afterMessageCount: 1,
          notice: {
            kind: "compaction",
            phase: "completed",
            message: "Conversation compaction completed.",
          },
        },
        {
          afterMessageCount: 1,
          notice: {
            kind: "runtime",
            level: "warning",
            message: "Runtime needs attention.",
          },
        },
      ],
      queue: {
        steering: [{ text: "Use the focused test", imageCount: 0 }],
        followUp: [{ text: "", imageCount: 2 }],
      },
      streaming: false,
      cwd: "/workspace",
    }));

    expect(html).toContain("rail-event run-notice notice-retry notice-scheduled");
    expect(html).toContain("Retry scheduled");
    expect(html).toContain("Attempt 2 of 3 · retry delay 1.5 s");
    expect(html).toContain("Compaction completed");
    expect(html).toContain("Runtime warning");
    expect(html).toContain("Steering prompt queued");
    expect(html).toContain("“Use the focused test”");
    expect(html).toContain("Follow-up prompt queued");
    expect(html).toContain("2 images");
    expect(html.indexOf("run-notice")).toBeGreaterThan(html.indexOf('data-entry-id="assistant-1"'));
    expect(html.lastIndexOf("run-notice")).toBeLessThan(html.indexOf('data-entry-id="user-2"'));
    expect(html.indexOf("rail-queued")).toBeGreaterThan(html.indexOf('data-entry-id="user-2"'));
  });

  it("does not expose provisional run metadata while the last assistant is streaming", () => {
    const html = render(createElement(MessageTimeline, {
      messages: [{
        entryId: "stream:one:1",
        role: "assistant",
        blocks: [{ type: "text", text: "Working" }],
        stopReason: "unknown",
        usage: { inputTokens: 0, outputTokens: 0 },
      }],
      notices: [],
      queue: { steering: [], followUp: [] },
      streaming: true,
      cwd: "/workspace",
    }));

    expect(html).not.toContain('aria-label="Run metadata"');
    expect(html).not.toContain("0 in");
    expect(html).toContain('<span class="working-tag">Working…</span>');
    expect(html).toContain("rail-assistant has-caret");
    expect(html).toContain("chat-message message-assistant is-streaming");
  });

  it("shows a Working row while Pi has not written text for the latest prompt", () => {
    const html = render(createElement(MessageTimeline, {
      messages: [{ entryId: "u", role: "user", blocks: [{ type: "text", text: "Go" }], forkEligible: false }],
      notices: [],
      queue: { steering: [], followUp: [] },
      streaming: true,
      cwd: "/workspace",
    }));
    expect(html).toContain("rail-working");
    expect(html).not.toContain("message-assistant");
  });
});
