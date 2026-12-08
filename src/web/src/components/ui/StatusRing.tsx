import * as React from "react";

import type { LiveConversationStatus, ToolCallBlock } from "../../../../shared/protocol.js";

export type RingState =
  | "closed" | "idle" | "running" | "stopping" | "error"
  | "scheduled" | "pending" | "succeeded" | "failed" | "thinking";

export type ConversationStatus = LiveConversationStatus | "closed";
export type ToolStatus = ToolCallBlock["status"];

export function conversationRingState(status: ConversationStatus, scheduledJob: boolean): RingState {
  if (status === "closed") return "closed";
  if (scheduledJob) return "scheduled";
  switch (status) {
    case "idle": return "idle";
    case "streaming": return "running";
    case "aborting": return "stopping";
    case "error": return "error";
  }
}

export function toolRingState(status: ToolStatus): RingState {
  return status;
}

const labels: Record<RingState, string> = {
  closed: "Closed",
  idle: "Idle",
  running: "Running",
  stopping: "Stopping",
  error: "Error",
  scheduled: "Scheduled run",
  pending: "Pending",
  succeeded: "Succeeded",
  failed: "Failed",
  thinking: "Thinking",
};

export function ringLabel(state: RingState): string {
  return labels[state];
}

const ring = (color: string, extra: object = {}) => (
  <circle cx="8" cy="8" r="6" fill="none" stroke={color} strokeWidth="1.6" {...extra} />
);
const check = <path d="m5.5 8 1.8 1.8L10.8 6.3" stroke="var(--background)" strokeWidth="1.6" fill="none" />;
const arc = (color: string) => (
  <>
    {ring(color, { strokeOpacity: ".3" })}
    <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
  </>
);
const alert = (
  <>
    {ring("var(--red)")}
    <path d="M8 5v3.5M8 11h.01" stroke="var(--red)" strokeWidth="1.6" strokeLinecap="round" />
  </>
);
const dashed = ring("var(--faint)", { strokeDasharray: "2 2" });

// Arcs use the blue ring as the faint track per the mockup; stopping tints both amber.
const drawings: Record<RingState, React.ReactNode> = {
  closed: <><circle cx="8" cy="8" r="6" fill="var(--faint)" />{check}</>,
  idle: <>{ring("var(--green)")}<circle cx="8" cy="8" r="2.5" fill="var(--green)" /></>,
  running: arc("var(--blue)"),
  stopping: arc("var(--amber)"),
  error: alert,
  failed: alert,
  scheduled: (
    <>
      {ring("var(--violet)")}
      <path d="M8 5v3l2 1.3" stroke="var(--violet)" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    </>
  ),
  pending: dashed,
  thinking: dashed,
  succeeded: <><circle cx="8" cy="8" r="6" fill="var(--green)" />{check}</>,
};

export interface StatusRingProps {
  readonly state: RingState;
  readonly label?: string;
  readonly size?: number;
  readonly className?: string;
}

export function StatusRing({ state, label, size = 14, className }: StatusRingProps) {
  const spinning = state === "running" || state === "stopping";
  const classes = ["status-ring", `status-ring-${state}`, spinning && "is-spinning", className]
    .filter(Boolean).join(" ");
  const a11y = label === undefined
    ? { "aria-hidden": true as const }
    : { role: "img", "aria-label": label };
  return (
    <svg className={classes} viewBox="0 0 16 16" width={size} height={size} focusable="false" {...a11y}>
      {drawings[state]}
    </svg>
  );
}
