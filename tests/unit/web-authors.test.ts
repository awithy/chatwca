import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageTimeline } from "../../src/web/src/components/MessageTimeline.js";

describe("persisted shared author labels", () => {
  it("renders server user, legacy unknown and escaped job labels as text, never as You", () => {
    const html = renderToStaticMarkup(createElement(MessageTimeline, { messages: [
      { role: "user", entryId: "a", forkEligible: false, blocks: [{ type: "text", text: "same" }], author: { kind: "user", userId: "alice", username: "Alice" } },
      { role: "user", entryId: "b", forkEligible: false, blocks: [{ type: "text", text: "same" }] },
      { role: "user", entryId: "c", forkEligible: false, blocks: [{ type: "text", text: "same" }], author: { kind: "job", jobId: "job-1", jobName: "<img src=x onerror=alert(1)>" } },
    ], notices: [], queue: { steering: [], followUp: [] }, streaming: false, cwd: "" }));
    expect(html).toContain("Alice"); expect(html).toContain("Unknown user");
    expect(html).toContain("Scheduled job: &lt;img"); expect(html).not.toContain("<img"); expect(html).not.toContain(">You<");
  });
  it("labels identical queued inputs by their frozen author", () => {
    const html = renderToStaticMarkup(createElement(MessageTimeline, { messages: [], notices: [], streaming: false, cwd: "", queue: { steering: [{ text: "same", imageCount: 0, author: { kind: "user", userId: "bob", username: "Bob" } }], followUp: [{ text: "same", imageCount: 0, author: { kind: "user", userId: "alice", username: "Alice" } }] } }));
    expect([...html.matchAll(/class="queued-author">([^<]+)</g)].map((match) => match[1])).toEqual(["Bob", "Alice"]);
  });
});
