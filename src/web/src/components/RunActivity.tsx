import type { StatusNotice } from "../../../shared/protocol.js";

/** Run lifecycle notices (retry, compaction, runtime) render as rail items, separate from model prose. */

export function retryDetails(notice: Extract<StatusNotice, { kind: "retry" }>): string | null {
  const details: string[] = [];
  if (notice.attempt !== undefined) {
    details.push(
      notice.maxAttempts === undefined
        ? `Attempt ${notice.attempt}`
        : `Attempt ${notice.attempt} of ${notice.maxAttempts}`,
    );
  }
  if (notice.delayMs !== undefined) {
    const delay = notice.delayMs >= 1000
      ? `${(notice.delayMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`
      : `${notice.delayMs} ms`;
    details.push(`retry delay ${delay}`);
  }
  return details.length === 0 ? null : details.join(" · ");
}

export function noticeLabel(notice: StatusNotice): string {
  switch (notice.kind) {
    case "retry":
      return notice.phase === "scheduled"
        ? "Retry scheduled"
        : notice.phase === "started"
          ? "Retry started"
          : "Retry completed";
    case "compaction":
      return `Compaction ${notice.phase}`;
    case "runtime":
      return `Runtime ${notice.level}`;
  }
}

export function noticeMark(notice: StatusNotice): string {
  return notice.kind === "retry" ? "↻" : notice.kind === "compaction" ? "◇" : "!";
}

export function noticeVariant(notice: StatusNotice): string {
  return notice.kind === "runtime" ? notice.level : notice.phase;
}
