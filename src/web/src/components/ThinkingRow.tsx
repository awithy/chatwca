import * as React from "react";

export interface ThinkingRowProps {
  readonly text: string;
}

/** Model reasoning is visible on demand, but never expanded unexpectedly. */
export function ThinkingRow({ text }: ThinkingRowProps) {
  return (
    <details className="thinking-block">
      <summary className="rail-summary">
        <span className="thinking-label">Thinking</span>
      </summary>
      <div className="thinking-content">{text || "No thinking content yet."}</div>
    </details>
  );
}
