import * as React from "react";

import type { ToolCallBlock, ToolResultBlock } from "../../../shared/protocol.js";
import { Icon } from "./ui/icons.js";
import { outputLines, toolArgsSummary, toolBadges } from "./tool-summary.js";

export interface ToolRowProps {
  readonly call: ToolCallBlock | undefined;
  readonly result: ToolResultBlock | undefined;
}

export type ToolDisplayStatus = ToolCallBlock["status"];

const statusLabels: Record<ToolDisplayStatus, string> = {
  pending: "Pending",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
};

export function toolDisplayStatus(
  call: ToolCallBlock | undefined,
  result: ToolResultBlock | undefined,
): ToolDisplayStatus {
  if (call?.status === "pending" || call?.status === "running") return call.status;
  if (result !== undefined) return result.isError ? "failed" : "succeeded";
  return call?.status ?? "pending";
}

export function toolStatusLabel(status: ToolDisplayStatus): string {
  return statusLabels[status];
}

function formatArguments(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatBytes(bytes: number): string {
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(bytes);
}

/** One rail line per tool call (name, argument summary, badges); expands to arguments and output. */
export function ToolRow({ call, result }: ToolRowProps) {
  const status = toolDisplayStatus(call, result);
  const toolName = call?.toolName ?? result?.toolName ?? "Tool";
  const label = statusLabels[status];
  const summary = call === undefined ? { text: "", complete: true } : toolArgsSummary(toolName, call.arguments);
  const badges = toolBadges(call, result);
  const showArguments = call !== undefined && !summary.complete;

  return (
    <details
      className={`tool-call-card tool-status-${status}`}
      aria-label={`${toolName} tool call: ${label}`}
    >
      <summary className="rail-summary">
        <span className="tool-name">{toolName}</span>
        <span className="visually-hidden">{label}</span>
        {summary.text !== "" && <span className="tool-args" title={summary.text}>{summary.text}</span>}
        {badges.map((badge) => (
          <span className={`tool-badge tool-badge-${badge.kind}`} key={badge.kind}>{badge.label}</span>
        ))}
        <Icon name="chevron" className="rail-chevron" size={12} />
      </summary>
      <div className="tool-card-body">
        {showArguments && (
          <pre className="tool-arguments"><code>{formatArguments(call.arguments)}</code></pre>
        )}
        {result !== undefined && (
          <>
            <pre className={`tool-output${result.isError ? " is-error" : ""}`}>
              <code>
                {result.content === ""
                  ? "(No textual output)"
                  : outputLines(result.content, result.isError).map((line, index) => (
                    <span className={line.bad ? "out-line is-bad" : "out-line"} key={index}>{line.text}{"\n"}</span>
                  ))}
              </code>
            </pre>
            {result.truncated && (
              <p className="tool-truncation" role="note">
                Output truncated for browser display
                {result.originalBytes === undefined
                  ? "."
                  : ` (original size ${formatBytes(result.originalBytes)} bytes).`}
              </p>
            )}
          </>
        )}
        {result === undefined && !showArguments && (
          <p className="tool-pending-note">{status === "running" ? "Running…" : "No output yet."}</p>
        )}
      </div>
    </details>
  );
}
