import { describe, expect, it } from "vitest";

import type { QueueState, QueuedPrompt } from "../../src/shared/protocol.js";
import {
  canCloseConversation,
  canDeleteConversation,
  composerHint,
  composerPromptAction,
  DEFAULT_DELIVERY_MODE,
  deliveryModeLabel,
  isComposerSubmitKey,
  nextDeliveryMode,
  promptActionLabel,
  promptActionPendingLabel,
  queueAnnouncement,
} from "../../src/web/src/components/chat-interactions.js";

function prompts(count: number): QueuedPrompt[] {
  return Array.from({ length: count }, (_, index) => ({ text: `prompt ${String(index)}`, imageCount: 0 }));
}

function queue(steering: number, followUp: number): QueueState {
  return { steering: prompts(steering), followUp: prompts(followUp) };
}

describe("web chat interactions", () => {
  it("only uses unmodified Enter outside IME composition as the submit shortcut", () => {
    expect(isComposerSubmitKey({ key: "Enter", shiftKey: false, isComposing: false })).toBe(true);
    expect(isComposerSubmitKey({ key: "Enter", shiftKey: true, isComposing: false })).toBe(false);
    expect(isComposerSubmitKey({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
    expect(isComposerSubmitKey({ key: "Enter", shiftKey: true, isComposing: true })).toBe(false);
    expect(isComposerSubmitKey({ key: "a", shiftKey: false, isComposing: false })).toBe(false);
  });

  it("defaults the delivery mode to steer", () => {
    expect(DEFAULT_DELIVERY_MODE).toBe("steer");
  });

  it("picks the composer prompt action from status and delivery mode", () => {
    expect(composerPromptAction("idle", "steer")).toBe("prompt.submit");
    expect(composerPromptAction("idle", "followUp")).toBe("prompt.submit");
    expect(composerPromptAction("streaming", "steer")).toBe("prompt.steer");
    expect(composerPromptAction("streaming", "followUp")).toBe("prompt.followUp");
    expect(composerPromptAction("aborting", "steer")).toBeNull();
    expect(composerPromptAction("aborting", "followUp")).toBeNull();
    expect(composerPromptAction("error", "steer")).toBeNull();
    expect(composerPromptAction("error", "followUp")).toBeNull();
  });

  it("labels prompt actions and delivery modes", () => {
    expect(promptActionLabel("prompt.submit")).toBe("Send");
    expect(promptActionLabel("prompt.steer")).toBe("Steer");
    expect(promptActionLabel("prompt.followUp")).toBe("Follow up");
    expect(promptActionPendingLabel("prompt.submit")).toBe("Sending…");
    expect(promptActionPendingLabel("prompt.steer")).toBe("Steering…");
    expect(promptActionPendingLabel("prompt.followUp")).toBe("Queueing…");
    expect(deliveryModeLabel("steer")).toBe("Steer");
    expect(deliveryModeLabel("followUp")).toBe("Follow up");
  });

  it("moves between delivery modes with arrow keys, Home and End", () => {
    for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]) {
      expect(nextDeliveryMode("steer", key)).toBe("followUp");
      expect(nextDeliveryMode("followUp", key)).toBe("steer");
    }
    expect(nextDeliveryMode("followUp", "Home")).toBe("steer");
    expect(nextDeliveryMode("steer", "Home")).toBe("steer");
    expect(nextDeliveryMode("steer", "End")).toBe("followUp");
    expect(nextDeliveryMode("followUp", "End")).toBe("followUp");
    for (const key of ["Enter", " ", "Tab", "a", "PageDown"]) {
      expect(nextDeliveryMode("steer", key)).toBeNull();
      expect(nextDeliveryMode("followUp", key)).toBeNull();
    }
  });

  it("describes what Enter does in the composer hint", () => {
    expect(composerHint(null)).toBeNull();

    const send = composerHint("prompt.submit");
    expect(send?.visible).toContain("send");
    expect(send?.spoken).toMatch(/^Enter to send/);
    expect(send?.spoken).toContain("Shift+Enter");

    const steer = composerHint("prompt.steer");
    expect(steer?.visible).toContain("steer");
    expect(steer?.spoken).toMatch(/^Enter to steer/);
    expect(steer?.spoken).toContain("Shift+Enter");

    const followUp = composerHint("prompt.followUp");
    expect(followUp?.visible).toContain("follow up");
    expect(followUp?.spoken).toMatch(/follow-up/);
    expect(followUp?.spoken).toContain("Shift+Enter");
  });

  it("announces queued prompts", () => {
    expect(queueAnnouncement(queue(0, 0))).toBe("");
    expect(queueAnnouncement(queue(1, 0))).toBe("1 steering prompt queued");
    expect(queueAnnouncement(queue(0, 1))).toBe("1 follow-up prompt queued");
    expect(queueAnnouncement(queue(2, 1))).toBe("2 steering and 1 follow-up prompts queued");
    expect(queueAnnouncement(queue(1, 1))).toBe("1 steering and 1 follow-up prompts queued");
    expect(queueAnnouncement(queue(0, 5))).toBe("5 follow-up prompts queued");
  });

  it("guards close and delete while a run is active", () => {
    expect(canCloseConversation("idle")).toBe(true);
    expect(canCloseConversation("error")).toBe(true);
    expect(canCloseConversation("idle", false)).toBe(false);
    expect(canCloseConversation("streaming")).toBe(false);
    expect(canCloseConversation("aborting")).toBe(false);

    expect(canDeleteConversation("closed")).toBe(true);
    expect(canDeleteConversation("idle")).toBe(true);
    expect(canDeleteConversation("error")).toBe(true);
    expect(canDeleteConversation("streaming")).toBe(false);
    expect(canDeleteConversation("aborting")).toBe(false);
  });
});
