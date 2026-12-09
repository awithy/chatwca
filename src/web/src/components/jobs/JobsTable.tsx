import * as React from "react";

import type { JobRunStatus, JobRunSummary, JobSummary } from "../../../../shared/jobs.js";
import { StatusRing, type RingState } from "../ui/StatusRing.js";

export interface JobsTableProps {
  readonly jobs: readonly JobSummary[];
  readonly connected: boolean;
  readonly pendingJobId: string | null;
  readonly onRun: (job: JobSummary) => void;
  readonly onRuns: (job: JobSummary) => void;
  readonly onEdit: (job: JobSummary) => void;
  readonly onToggle: (job: JobSummary) => void;
  readonly onDelete: (job: JobSummary) => void;
  readonly onAbort: (job: JobSummary) => void;
}

export function statusLabel(status: JobRunStatus): string {
  return ({ queued: "Queued", running: "Running", succeeded: "Succeeded", failed: "Failed", blocked: "Blocked", skipped: "Skipped", aborted: "Aborted", interrupted: "Interrupted" } as const)[status];
}

/** Status ring for one run status. */
export function runRingState(status: JobRunStatus): RingState {
  switch (status) {
    case "queued": return "pending";
    case "running": return "running";
    case "succeeded": return "succeeded";
    case "failed": return "failed";
    case "interrupted":
    case "blocked": return "error";
    case "aborted":
    case "skipped": return "closed";
  }
}

/** The run a job's status column describes: the active run, else the last run. */
export function jobStatusRun(job: JobSummary): JobRunSummary | null {
  return job.activeRun ?? job.lastRun;
}

/** Status ring for a job row: configuration issues are errors; never-run jobs are pending. */
export function jobRingState(job: JobSummary): RingState {
  if (job.configurationIssue !== null) return "error";
  const run = jobStatusRun(job);
  return run === null ? "pending" : runRingState(run.status);
}

export function ExactTime({ value, timeZone, compact = false }: { readonly value: number | null; readonly timeZone?: string | undefined; readonly compact?: boolean }) {
  if (value === null) return <span>—</span>;
  const date = new Date(value);
  const zone = timeZone === undefined ? {} : { timeZone };
  const text = new Intl.DateTimeFormat(undefined, compact
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...zone }
    : { dateStyle: "medium", timeStyle: "short", ...zone }).format(date);
  return <time dateTime={date.toISOString()} title={date.toISOString()} aria-label={`${text}; exact time ${date.toISOString()}`}>{text}</time>;
}

export function scheduleLabel(job: JobSummary): string {
  if (job.schedule.kind === "interval") {
    const minutes = job.schedule.intervalMinutes;
    if (minutes % 1_440 === 0) return `Every ${String(minutes / 1_440)} day${minutes === 1_440 ? "" : "s"}`;
    if (minutes % 60 === 0) return `Every ${String(minutes / 60)} hour${minutes === 60 ? "" : "s"}`;
    return `Every ${String(minutes)} minute${minutes === 1 ? "" : "s"}`;
  }
  return `Daily at ${job.schedule.localTime} ${job.schedule.timeZone}`;
}

function JobStatus({ job }: { readonly job: JobSummary }) {
  const ring = <StatusRing state={jobRingState(job)} />;
  if (job.configurationIssue !== null) return <span className="cell-status is-blocked" title={job.configurationIssue.message}>{ring}Blocked · configuration</span>;
  const run = jobStatusRun(job);
  if (run === null) return <span className="cell-status">{ring}Never run</span>;
  return <span className="cell-status">{ring}{statusLabel(run.status)}{run.phase === null ? "" : ` · ${run.phase}`}</span>;
}

export function JobsTable({ jobs, connected, pendingJobId, onRun, onRuns, onEdit, onToggle, onDelete, onAbort }: JobsTableProps) {
  if (jobs.length === 0) return <div className="empty-state"><h2>No matching jobs</h2><p>Create a scheduled prompt or adjust the filters.</p></div>;
  return (
    <div className="table-wrap">
      <table className="data-table jobs-table">
        <caption className="visually-hidden">Scheduled jobs</caption>
        <thead><tr><th className="jobs-col-status">Status</th><th>Name</th><th>Workspace</th><th>Schedule</th><th>Last run</th><th>Next run</th><th>Enabled</th><th className="jobs-col-actions"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{jobs.map((job) => {
          const locked = job.activeRun !== null;
          const pending = pendingJobId === job.id;
          const zone = job.schedule.kind === "daily" ? job.schedule.timeZone : undefined;
          const anchor = job.schedule.kind === "interval" ? `Anchor ${new Date(job.schedule.anchorAt).toISOString()}` : undefined;
          return <tr key={job.id} data-job-id={job.id}>
            <td className="cell-shrink"><JobStatus job={job} /></td>
            <th scope="row" className="cell-grow jobs-name-cell"><span className="cell-text">{job.name}</span>{job.configurationIssue !== null && <span className="cell-sub jobs-issue">{job.configurationIssue.message}</span>}</th>
            <td className="cell-meta jobs-workspace-cell"><span className="cell-text">{job.workspaceName}</span>{!job.workspaceAvailable && <span className="cell-sub jobs-issue">Unavailable</span>}</td>
            <td className="cell-meta jobs-schedule-cell" title={anchor}>{scheduleLabel(job)}</td>
            <td className="cell-meta">{job.lastRun === null ? <span>Never</span> : <><ExactTime value={job.lastRun.finishedAt ?? job.lastRun.scheduledFor} timeZone={zone} compact /><span className="cell-sub">{statusLabel(job.lastRun.status)}</span></>}</td>
            <td className="cell-meta"><ExactTime value={job.nextRunAt} timeZone={zone} compact /></td>
            <td className="cell-shrink"><span className={job.enabled ? "pill safe" : "pill"}>{job.enabled ? "Enabled" : "Disabled"}</span></td>
            <td className="cell-shrink"><div className="row-actions">
              {locked ? <button type="button" className="btn danger" disabled={!connected || pending} onClick={() => onAbort(job)}>Abort</button> : <button type="button" className="btn ghost" disabled={!connected || !job.enabled || pending || job.configurationIssue !== null} onClick={() => onRun(job)}>Run now</button>}
              <button type="button" className="btn ghost" disabled={!connected || pending} onClick={() => onRuns(job)}>View runs</button>
              <button type="button" className="btn ghost" disabled={!connected || locked || pending} title={locked ? "Editing is locked while this job is active" : undefined} onClick={() => onEdit(job)}>Edit</button>
              <button type="button" className="btn ghost" disabled={!connected || pending || (locked && !job.enabled)} title={locked && !job.enabled ? "Re-enabling is locked while this job is active" : undefined} onClick={() => onToggle(job)}>{job.enabled ? "Disable" : "Enable"}</button>
              <button type="button" className="btn danger" disabled={!connected || locked || pending} title={locked ? "Deletion is locked while this job is active" : undefined} onClick={() => onDelete(job)}>Delete</button>
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}
