// No DOM environment is installed, so these tests cover the Jobs UI through static markup only;
// interaction, focus and the Modal portal are covered by tests/browser/jobs.spec.ts.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { JobRunState, JobRunSummary, JobSummary, PublicJobsConfig } from "../../src/shared/jobs.js";
import type { PublicManagedEgressConfig, WorkspaceSummary } from "../../src/shared/protocol.js";
import { JobForm } from "../../src/web/src/components/jobs/JobForm.js";
import { JobsTable, jobRingState, runRingState, scheduleLabel } from "../../src/web/src/components/jobs/JobsTable.js";
import { RunHistoryDialog } from "../../src/web/src/components/jobs/RunHistoryDialog.js";

// Modal portals into document.body, which does not exist under node; render its dialog inline.
vi.mock("../../src/web/src/components/Modal.js", () => ({
  Modal: ({ labelledBy, className, children }: { labelledBy: string; className?: string; children: ReactNode }) =>
    createElement("div", { className: `modal ${className ?? ""}`, role: "dialog", "aria-modal": "true", "aria-labelledby": labelledBy }, children),
}));

const noop = () => undefined;

function run(overrides: Partial<JobRunSummary> = {}): JobRunSummary {
  return {
    id: "run-1",
    jobId: "job-1",
    trigger: "manual",
    scheduledFor: Date.UTC(2026, 11, 9, 15, 0),
    startedAt: Date.UTC(2026, 11, 9, 15, 0, 1),
    finishedAt: null,
    status: "running",
    phase: "prompt",
    errorCode: null,
    errorMessage: null,
    conversationId: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function job(overrides: Partial<JobSummary> = {}): JobSummary {
  return {
    id: "job-1",
    name: "Nightly digest",
    workspaceId: "ws-1",
    workspaceName: "Browser workspace",
    workspaceAvailable: true,
    prompt: "Summarise the day",
    schedule: { kind: "interval", intervalMinutes: 240, anchorAt: Date.UTC(2026, 0, 1) },
    preRunScript: null,
    postRunScript: null,
    enabled: true,
    nextRunAt: Date.UTC(2026, 11, 10, 9, 0),
    createdAt: 1,
    updatedAt: 1,
    activeRun: null,
    lastRun: null,
    configurationIssue: null,
    ...overrides,
  };
}

function rowFor(markup: string, name: string): string {
  const rows = markup.split("<tr").filter((row) => row.includes(name));
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

function button(row: string, label: string): string {
  const match = new RegExp(`<button[^>]*>${label}</button>`, "u").exec(row);
  expect(match, label).not.toBeNull();
  return match![0];
}

describe("job status rings", () => {
  it("maps run statuses to rings", () => {
    expect(runRingState("queued")).toBe("pending");
    expect(runRingState("running")).toBe("running");
    expect(runRingState("succeeded")).toBe("succeeded");
    expect(runRingState("failed")).toBe("failed");
    expect(runRingState("interrupted")).toBe("error");
    expect(runRingState("blocked")).toBe("error");
    expect(runRingState("aborted")).toBe("closed");
    expect(runRingState("skipped")).toBe("closed");
  });

  it("prefers configuration issues, then the active run, then the last run", () => {
    expect(jobRingState(job())).toBe("pending");
    expect(jobRingState(job({ lastRun: run({ status: "succeeded" }) }))).toBe("succeeded");
    expect(jobRingState(job({ activeRun: run(), lastRun: run({ status: "failed" }) }))).toBe("running");
    expect(jobRingState(job({ activeRun: run(), configurationIssue: { code: "job_invalid", message: "Broken" } }))).toBe("error");
  });
});

describe("scheduleLabel", () => {
  it("describes intervals and daily schedules", () => {
    expect(scheduleLabel(job())).toBe("Every 4 hours");
    expect(scheduleLabel(job({ schedule: { kind: "interval", intervalMinutes: 60, anchorAt: 0 } }))).toBe("Every 1 hour");
    expect(scheduleLabel(job({ schedule: { kind: "interval", intervalMinutes: 2_880, anchorAt: 0 } }))).toBe("Every 2 days");
    expect(scheduleLabel(job({ schedule: { kind: "interval", intervalMinutes: 15, anchorAt: 0 } }))).toBe("Every 15 minutes");
    expect(scheduleLabel(job({ schedule: { kind: "daily", localTime: "07:30", timeZone: "America/New_York" } }))).toBe("Daily at 07:30 America/New_York");
  });
});

describe("JobsTable", () => {
  const jobs = [
    job({ id: "active", name: "Active job", activeRun: run() }),
    job({ id: "idle", name: "Idle job", enabled: false, lastRun: run({ status: "succeeded", phase: null, finishedAt: Date.UTC(2026, 11, 9, 15, 5) }) }),
    job({ id: "broken", name: "Broken job", configurationIssue: { code: "job_invalid", message: "Workspace policy blocks this job" } }),
  ];
  const markup = renderToStaticMarkup(createElement(JobsTable, {
    jobs, connected: true, pendingJobId: null,
    onRun: noop, onRuns: noop, onEdit: noop, onToggle: noop, onDelete: noop, onAbort: noop,
  }));

  it("renders an Issues data table with a caption and one row per job", () => {
    expect(markup).toContain('class="table-wrap"');
    expect(markup).toContain('class="data-table jobs-table"');
    expect(markup).toContain('<caption class="visually-hidden">Scheduled jobs</caption>');
    for (const name of ["Active job", "Idle job", "Broken job"]) expect(markup).toContain(name);
    expect(markup).toContain("Every 4 hours");
  });

  it("locks edit and delete during an active run but keeps abort, runs and disable", () => {
    const row = rowFor(markup, "Active job");
    expect(row).toContain("Running · prompt");
    expect(row).toContain("status-ring-running");
    expect(button(row, "Abort")).not.toContain("disabled");
    expect(button(row, "Abort")).toContain("btn danger");
    expect(row).not.toContain(">Run now<");
    expect(button(row, "View runs")).not.toContain("disabled");
    expect(button(row, "Edit")).toContain("disabled");
    expect(button(row, "Edit")).toContain('title="Editing is locked while this job is active"');
    expect(button(row, "Delete")).toContain("disabled");
    expect(button(row, "Delete")).toContain('title="Deletion is locked while this job is active"');
    expect(button(row, "Disable")).not.toContain("disabled");
  });

  it("shows the enabled pill and disables Run now for disabled jobs", () => {
    expect(rowFor(markup, "Active job")).toContain('<span class="pill safe">Enabled</span>');
    const row = rowFor(markup, "Idle job");
    expect(row).toContain('<span class="pill">Disabled</span>');
    expect(button(row, "Run now")).toContain("disabled");
    expect(button(row, "Enable")).not.toContain("disabled");
    expect(row).toContain("status-ring-succeeded");
  });

  it("marks configuration issues as blocked with the message", () => {
    const row = rowFor(markup, "Broken job");
    expect(row).toContain('title="Workspace policy blocks this job"');
    expect(row).toContain("Blocked · configuration");
    expect(row).toContain('<span class="cell-sub jobs-issue">Workspace policy blocks this job</span>');
    expect(row).toContain("status-ring-error");
    expect(button(row, "Run now")).toContain("disabled");
  });

  it("disables every action while disconnected", () => {
    const offline = renderToStaticMarkup(createElement(JobsTable, {
      jobs: [job()], connected: false, pendingJobId: null,
      onRun: noop, onRuns: noop, onEdit: noop, onToggle: noop, onDelete: noop, onAbort: noop,
    }));
    for (const label of ["Run now", "View runs", "Edit", "Disable", "Delete"]) expect(button(offline, label)).toContain("disabled");
  });

  it("renders an empty state without jobs", () => {
    const empty = renderToStaticMarkup(createElement(JobsTable, {
      jobs: [], connected: true, pendingJobId: null,
      onRun: noop, onRuns: noop, onEdit: noop, onToggle: noop, onDelete: noop, onAbort: noop,
    }));
    expect(empty).toContain('class="empty-state"');
    expect(empty).toContain("No matching jobs");
  });
});

describe("RunHistoryDialog", () => {
  const failed = run({ id: "run-2", status: "failed", phase: "post-hook", finishedAt: Date.UTC(2026, 11, 9, 15, 1, 5), errorCode: "job_post_run_failed", errorMessage: "Post-run hook exited with 2", conversationId: "conv-1" });
  const detail: JobRunState = {
    ...failed,
    preExitCode: 0,
    preStdout: "<script>alert('not html')</script>",
    preStderr: "",
    postExitCode: 2,
    postStdout: null,
    postStderr: "boom",
    conversationAvailable: false,
  };
  const markup = renderToStaticMarkup(createElement(RunHistoryDialog, {
    job: job(), runs: [run(), failed], detail, selectedRunId: "run-2", loading: false, nextCursor: "older", unavailable: false,
    onSelect: noop, onLoadMore: noop, onAbort: noop, onConversation: noop, onClose: noop,
  }));

  it("renders the two-pane run dialog with the job name and close button", () => {
    expect(markup).toContain("modal run-dialog");
    expect(markup).toContain(">Run history</h2><p>Nightly digest</p>");
    expect(markup).toContain('aria-label="Close run history"');
    expect(markup).toContain('<section class="run-list" aria-label="Runs">');
    expect(markup).toContain("Load older runs");
  });

  it("marks the selected run", () => {
    expect(markup).toMatch(/<button type="button" class="run-row is-selected" aria-current="true">.*?Failed/u);
    expect(markup).toContain("manual · prompt");
  });

  it("shows facts, the error, escaped hook output and the conversation fallback", () => {
    expect(markup).toContain('class="fact-grid run-facts"');
    expect(markup).toContain("<dt>Duration</dt><dd>1m 4s</dd>");
    expect(markup).toContain("<dt>Post-hook exit</dt><dd>2</dd>");
    expect(markup).toContain('<div class="callout danger" role="status"><strong>job_post_run_failed</strong><p>Post-run hook exited with 2</p></div>');
    expect(markup).toContain("&lt;script&gt;alert(&#x27;not html&#x27;)&lt;/script&gt;");
    expect(markup).not.toContain("<script>");
    expect(markup).toContain("<h4>Pre-hook stderr</h4><pre>(no output)</pre>");
    expect(markup).not.toContain("Post-hook stdout");
    expect(markup).toContain("Conversation unavailable");
    expect(markup).not.toContain("Open generated conversation");
    expect(markup).not.toContain("Abort run");
  });
});

describe("JobForm", () => {
  const config: PublicJobsConfig = {
    schedulerAvailable: true,
    hooksAvailable: true,
    scriptRoots: ["/srv/hooks"],
    minIntervalMinutes: 5,
    maxIntervalMinutes: 10_080,
    supportedTimeZones: ["America/Los_Angeles", "UTC"],
    hostAuthorityWarning: "Hooks run with the service user's authority.",
    unattendedUsageWarning: "Jobs use the model without supervision.",
  } as PublicJobsConfig;
  const workspace = {
    id: "ws-1",
    name: "Browser workspace",
    available: true,
    usable: true,
    effectiveSecurityProfile: "workspace-sandboxed",
    effectiveNetworkPolicy: null,
    effectiveNetworkPolicySetId: null,
  } as unknown as WorkspaceSummary;
  const managedEgress = { policySets: [] } as unknown as PublicManagedEgressConfig;

  function render(existing?: JobSummary): string {
    return renderToStaticMarkup(createElement(JobForm, {
      ...(existing === undefined ? {} : { job: existing }),
      workspaces: [workspace], config, managedEgressConfig: managedEgress, submitting: false, error: "Server said no", titleId: "job-title",
      onSubmit: async () => undefined, onCancel: noop,
    }));
  }

  it("renders the create form with every label and the modal frame", () => {
    const markup = render();
    expect(markup).toContain('class="job-form modal-frame" aria-label="Create job"');
    expect(markup).toContain('<h2 id="job-title">Create job</h2>');
    expect(markup).toContain('aria-label="Close job editor"');
    for (const label of ["Name", "Workspace", "Saved prompt", "Interval minutes", "Pre-run script", "Post-run script"]) {
      expect(markup).toMatch(new RegExp(`<label for="[^"]+">${label}</label>`, "u"));
    }
    expect(markup).toContain('role="group" aria-label="Schedule type"');
    expect(markup).toContain('<button type="button" aria-pressed="true">Interval</button>');
    expect(markup).toContain('<button type="button" aria-pressed="false">Daily</button>');
    expect(markup).toContain('class="fact-grid job-policy-summary" aria-label="Effective workspace policy"');
    expect(markup).toContain('class="callout job-disclosure"');
    expect(markup).toMatch(/<p id="[^"]+-error" class="error-box job-form-error" role="alert">Server said no<\/p>/u);
    expect(markup).toContain('<button type="submit" class="btn primary">Create job</button>');
    expect(markup).toContain('class="btn">Cancel</button>');
    expect(markup).not.toContain("eyebrow");
  });

  it("renders the edit form with a daily schedule and the host authority disclosure", () => {
    const markup = render(job({ schedule: { kind: "daily", localTime: "07:30", timeZone: "UTC" }, preRunScript: "/srv/hooks/pre.sh" }));
    expect(markup).toContain('aria-label="Edit job"');
    expect(markup).toContain("Save changes");
    expect(markup).toMatch(/<label for="[^"]+">Local time<\/label>/u);
    expect(markup).toMatch(/<label for="[^"]+">Timezone<\/label>/u);
    expect(markup).toContain('class="callout warn job-disclosure"');
    expect(markup).toContain("service user&#x27;s authority");
  });
});
