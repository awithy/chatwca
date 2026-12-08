import * as React from "react";

import type { ContextUsage } from "../../../shared/protocol.js";
import { formatTokens } from "./ui/format.js";

/** One decimal up to 100k (`14.1k`, `82.4k`), matching the mockup legend; `formatTokens` rounds from 10k. */
function formatContextTokens(count: number): string {
  return count >= 1_000 && count < 100_000 ? `${(count / 1_000).toFixed(1)}k` : formatTokens(count);
}

function formatPercent(percent: number): string {
  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
}

/** Single-colour context bar (design doc D10): accent < 70%, amber 70–90%, red > 90%. */
export function ContextMeter({ usage }: { readonly usage: ContextUsage | null }) {
  if (usage === null) return <span className="context-meter is-empty">—</span>;

  const window = formatContextTokens(usage.contextWindow);
  if (usage.tokens === null || usage.percent === null) {
    return (
      <span
        className="context-meter is-unknown"
        title={`Context usage unknown · ${usage.contextWindow.toLocaleString()} token window`}
      >
        <span className="context-meter-bar" aria-hidden="true" />
        <span className="context-meter-legend"><span>? / {window}</span><span>Unknown</span></span>
      </span>
    );
  }

  const percent = Math.min(100, Math.max(0, usage.percent));
  const tone = usage.percent > 90 ? " is-danger" : usage.percent >= 70 ? " is-warn" : "";
  const amount = `${formatContextTokens(usage.tokens)} / ${window}`;
  const percentText = formatPercent(usage.percent);
  return (
    <span
      className={`context-meter${tone}`}
      title={`${usage.tokens.toLocaleString()} of ${usage.contextWindow.toLocaleString()} context tokens`}
    >
      <span
        className="context-meter-bar"
        role="meter"
        aria-label="Context usage"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent * 10) / 10}
        aria-valuetext={`${amount} · ${percentText}`}
      >
        <span className="context-meter-fill" style={{ width: `${percent}%` }} />
      </span>
      <span className="context-meter-legend"><span>{amount}</span><span>{percentText}</span></span>
    </span>
  );
}
