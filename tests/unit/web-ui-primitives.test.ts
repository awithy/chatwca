import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Avatar, WorkspaceTile } from "../../src/web/src/components/ui/Avatar.js";
import { Icon, iconNames } from "../../src/web/src/components/ui/icons.js";
import {
  type RingState,
  StatusRing,
  conversationRingState,
  ringLabel,
  toolRingState,
} from "../../src/web/src/components/ui/StatusRing.js";
import { stableHue } from "../../src/web/src/components/ui/hues.js";

const allStates: RingState[] = [
  "closed", "idle", "running", "stopping", "error", "scheduled", "pending", "succeeded", "failed", "thinking",
];

describe("status ring mappings", () => {
  it("maps conversation status", () => {
    expect(conversationRingState("closed", false)).toBe("closed");
    expect(conversationRingState("idle", false)).toBe("idle");
    expect(conversationRingState("streaming", false)).toBe("running");
    expect(conversationRingState("aborting", false)).toBe("stopping");
    expect(conversationRingState("error", false)).toBe("error");
  });
  it("prefers scheduled for live states, but closed wins", () => {
    for (const status of ["idle", "streaming", "aborting", "error"] as const) {
      expect(conversationRingState(status, true)).toBe("scheduled");
    }
    expect(conversationRingState("closed", true)).toBe("closed");
  });
  it("maps tool status", () => {
    for (const status of ["pending", "running", "succeeded", "failed"] as const) {
      expect(toolRingState(status)).toBe(status);
    }
  });
  it("labels every state", () => {
    expect(allStates.map(ringLabel)).toEqual([
      "Closed", "Idle", "Running", "Stopping", "Error", "Scheduled run", "Pending", "Succeeded", "Failed", "Thinking",
    ]);
  });
});

describe("StatusRing", () => {
  it("is aria-hidden without a label", () => {
    const html = renderToStaticMarkup(createElement(StatusRing, { state: "idle" }));
    expect(html).toContain('class="status-ring status-ring-idle"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("role=");
    expect(html).toContain('width="14"');
    expect(html).toContain("var(--green)");
  });
  it("is a labelled image with a label", () => {
    const html = renderToStaticMarkup(createElement(StatusRing, { state: "running", label: "Running", size: 16 }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Running"');
    expect(html).not.toContain("aria-hidden");
    expect(html).toContain("is-spinning");
    expect(html).toContain('width="16"');
  });
  it("spins only running and stopping, and never uses hex colours", () => {
    for (const state of allStates) {
      const html = renderToStaticMarkup(createElement(StatusRing, { state }));
      expect(html.includes("is-spinning")).toBe(state === "running" || state === "stopping");
      expect(html).not.toMatch(/#[0-9a-f]{3,6}/i);
    }
  });
  it("draws dashed rings for pending and thinking", () => {
    expect(renderToStaticMarkup(createElement(StatusRing, { state: "thinking" }))).toContain('stroke-dasharray="2 2"');
  });
});

describe("Icon", () => {
  it("renders every icon as a hidden svg", () => {
    for (const name of iconNames) {
      const html = renderToStaticMarkup(createElement(Icon, { name }));
      expect(html).toMatch(/^<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">/);
    }
    expect(iconNames).toHaveLength(14);
  });
  it("accepts className and size", () => {
    const html = renderToStaticMarkup(createElement(Icon, { name: "panel", className: "x", size: 18 }));
    expect(html).toContain('class="icon x"');
    expect(html).toContain('width="18" height="18"');
  });
});

describe("Avatar", () => {
  it("renders initial on the stable hue", () => {
    const html = renderToStaticMarkup(createElement(Avatar, { name: "alice", hueKey: "user:u1" }));
    expect(html).toBe(`<span class="avatar" aria-hidden="true" style="background-color:${stableHue("user:u1")}">A</span>`);
  });
  it("applies size", () => {
    const html = renderToStaticMarkup(createElement(Avatar, { name: "bob", hueKey: "k", size: 20, className: "sm" }));
    expect(html).toContain('class="avatar sm"');
    expect(html).toContain("width:20px;height:20px");
  });
  it("renders a workspace tile hued from the id", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceTile, { name: "project", id: "workspace-1" }));
    expect(html).toBe(`<span class="workspace-tile" aria-hidden="true" style="background-color:${stableHue("workspace-1")}">P</span>`);
  });
});
