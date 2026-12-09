import type { LiveConversationStatus, QueueState } from "../../../shared/protocol.js";

export type PromptAction = "prompt.submit" | "prompt.steer" | "prompt.followUp";

/** How a prompt written during an active run is delivered (design doc D7). */
export type DeliveryMode = "steer" | "followUp";

export const DEFAULT_DELIVERY_MODE: DeliveryMode = "steer";

export const DELIVERY_MODES: readonly DeliveryMode[] = ["steer", "followUp"];

/**
 * The command the composer's primary button and Enter send: a plain submit while idle,
 * the selected delivery mode while streaming, and nothing otherwise.
 */
export function composerPromptAction(
  status: LiveConversationStatus,
  mode: DeliveryMode,
): PromptAction | null {
  if (status === "idle") return "prompt.submit";
  if (status === "streaming") return mode === "steer" ? "prompt.steer" : "prompt.followUp";
  return null;
}

export function promptActionLabel(action: PromptAction): string {
  switch (action) {
    case "prompt.submit":
      return "Send";
    case "prompt.steer":
      return "Steer";
    case "prompt.followUp":
      return "Follow up";
  }
}

export function promptActionPendingLabel(action: PromptAction): string {
  switch (action) {
    case "prompt.submit":
      return "Sending…";
    case "prompt.steer":
      return "Steering…";
    case "prompt.followUp":
      return "Queueing…";
  }
}

export function deliveryModeLabel(mode: DeliveryMode): string {
  return mode === "steer" ? "Steer" : "Follow up";
}

/** Arrow-key movement inside the delivery radiogroup; wraps like native radios. */
export function nextDeliveryMode(mode: DeliveryMode, key: string): DeliveryMode | null {
  const step = key === "ArrowRight" || key === "ArrowDown"
    ? 1
    : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0;
  if (step === 0) {
    if (key === "Home") return DELIVERY_MODES[0] ?? null;
    if (key === "End") return DELIVERY_MODES[DELIVERY_MODES.length - 1] ?? null;
    return null;
  }
  const index = DELIVERY_MODES.indexOf(mode);
  return DELIVERY_MODES[(index + step + DELIVERY_MODES.length) % DELIVERY_MODES.length] ?? null;
}

/** The composer hint, which names what Enter does (visible text uses ↵ and ⇧↵). */
export function composerHint(action: PromptAction | null): { readonly visible: string; readonly spoken: string } | null {
  switch (action) {
    case null:
      return null;
    case "prompt.submit":
      return { visible: "↵ send · ⇧↵ newline", spoken: "Enter to send · Shift+Enter for a new line" };
    case "prompt.steer":
      return { visible: "↵ steer · ⇧↵ newline", spoken: "Enter to steer the current run · Shift+Enter for a new line" };
    case "prompt.followUp":
      return { visible: "↵ follow up · ⇧↵ newline", spoken: "Enter to queue a follow-up · Shift+Enter for a new line" };
  }
}

/** Text for the composer's polite live region; empty when nothing is queued. */
export function queueAnnouncement(queue: QueueState): string {
  const steering = queue.steering.length;
  const followUp = queue.followUp.length;
  const total = steering + followUp;
  if (total === 0) return "";
  const parts = [
    ...(steering > 0 ? [`${String(steering)} steering`] : []),
    ...(followUp > 0 ? [`${String(followUp)} follow-up`] : []),
  ];
  return `${parts.join(" and ")} ${total === 1 ? "prompt" : "prompts"} queued`;
}

export function canCloseConversation(
  status: LiveConversationStatus,
  hasLiveConversation = true,
): boolean {
  return hasLiveConversation && status !== "streaming" && status !== "aborting";
}

export function canDeleteConversation(
  status: LiveConversationStatus | "closed",
): boolean {
  return status !== "streaming" && status !== "aborting";
}

export function isComposerSubmitKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.isComposing;
}
