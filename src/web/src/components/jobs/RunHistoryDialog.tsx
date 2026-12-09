import * as React from "react";
import { useId, type RefObject } from "react";

import type { JobRunState, JobRunSummary, JobSummary } from "../../../../shared/jobs.js";
import { Modal } from "../Modal.js";
import { Icon } from "../ui/icons.js";
import { StatusRing } from "../ui/StatusRing.js";
import { ExactTime, runRingState, statusLabel } from "./JobsTable.js";

interface RunHistoryDialogProps {
  readonly job: JobSummary;
  readonly runs: readonly JobRunSummary[];
  readonly detail: JobRunState | undefined;
  readonly selectedRunId: string | null;
  readonly loading: boolean;
  readonly nextCursor: string | null;
  readonly unavailable: boolean;
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  readonly onSelect: (run: JobRunSummary) => void;
  readonly onLoadMore: () => void;
  readonly onAbort: (run: JobRunSummary) => void;
  readonly onConversation: (run: JobRunState) => void;
  readonly onClose: () => void;
}

function duration(run: JobRunSummary): string {
  if (run.startedAt === null) return "Not started";
  if (run.finishedAt === null) return "In progress";
  const seconds = Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1_000));
  if (seconds < 60) return `${String(seconds)}s`;
  return `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
}

function Output({ label, value }: { readonly label: string; readonly value: string | null }) {
  if (value === null) return null;
  return <section className="hook-output"><h4>{label}</h4><pre>{value.length === 0 ? "(no output)" : value}</pre></section>;
}

export function RunHistoryDialog(props: RunHistoryDialogProps) {
  const titleId = `run-history-${useId().replaceAll(":", "")}-title`;
  const zone = props.job.schedule.kind === "daily" ? props.job.schedule.timeZone : undefined;
  const detail = props.detail;
  return (
    <Modal labelledBy={titleId} returnFocusRef={props.returnFocusRef} className="run-dialog" onClose={props.onClose}>
      <div className="modal-frame">
        <header className="modal-header"><div><h2 id={titleId}>Run history</h2><p>{props.job.name}</p></div><button type="button" className="icon-only" aria-label="Close run history" onClick={props.onClose}>×</button></header>
        <div className="run-dialog-body">
          <section className="run-list" aria-label="Runs">
            {props.runs.length === 0 && !props.loading ? <p className="run-empty">This job has not run yet.</p> : <ol>{props.runs.map((run) => {
              const selected = props.selectedRunId === run.id;
              return <li key={run.id}><button type="button" className={selected ? "run-row is-selected" : "run-row"} aria-current={selected ? "true" : undefined} onClick={() => props.onSelect(run)}>
                <StatusRing state={runRingState(run.status)} />
                <span className="run-row-text"><strong>{statusLabel(run.status)}</strong><span className="cell-sub">{run.trigger} · {run.phase ?? "no phase"}</span></span>
                <span className="cell-meta"><ExactTime value={run.scheduledFor} timeZone={zone} compact /></span>
              </button></li>;
            })}</ol>}
            {props.nextCursor !== null && <button type="button" className="btn load-more" disabled={props.loading} onClick={props.onLoadMore}>{props.loading ? "Loading…" : "Load older runs"}</button>}
          </section>
          <section className="run-detail" aria-live="polite">
            {props.selectedRunId === null ? <div className="empty-state"><h3>Select a run</h3><p>Inspect status, hook diagnostics, and its generated conversation.</p></div> : detail === undefined ? <div className="empty-state"><span className="loading-spinner" aria-hidden="true" /><p>Loading run detail…</p></div> : <>
              <div className="run-detail-heading">
                <div className="run-detail-title"><StatusRing state={runRingState(detail.status)} size={16} /><span className="run-detail-status">{statusLabel(detail.status)}</span><h3>{detail.trigger} run</h3></div>
                {(detail.status === "queued" || detail.status === "running") && <button type="button" className="btn danger" onClick={() => props.onAbort(detail)}>Abort run</button>}
              </div>
              <dl className="fact-grid run-facts">
                <div><dt>Scheduled</dt><dd><ExactTime value={detail.scheduledFor} timeZone={zone} /></dd></div>
                <div><dt>Started</dt><dd><ExactTime value={detail.startedAt} timeZone={zone} /></dd></div>
                <div><dt>Finished</dt><dd><ExactTime value={detail.finishedAt} timeZone={zone} /></dd></div>
                <div><dt>Duration</dt><dd>{duration(detail)}</dd></div>
                <div><dt>Phase</dt><dd>{detail.phase ?? "—"}</dd></div>
                <div><dt>Revision</dt><dd>{detail.revision}</dd></div>
                <div><dt>Pre-hook exit</dt><dd>{detail.preExitCode ?? "—"}</dd></div>
                <div><dt>Post-hook exit</dt><dd>{detail.postExitCode ?? "—"}</dd></div>
              </dl>
              {detail.errorMessage !== null && <div className="callout danger" role="status"><strong>{detail.errorCode ?? "Run error"}</strong><p>{detail.errorMessage}</p></div>}
              <div className="run-conversation">
                {detail.conversationId === null ? <p className="run-muted">No conversation was generated.</p> : props.unavailable || !detail.conversationAvailable ? <p className="run-muted">Conversation unavailable</p> : <button type="button" className="btn" onClick={() => props.onConversation(detail)}><Icon name="chat" />Open generated conversation</button>}
              </div>
              <Output label="Pre-hook stdout" value={detail.preStdout} />
              <Output label="Pre-hook stderr" value={detail.preStderr} />
              <Output label="Post-hook stdout" value={detail.postStdout} />
              <Output label="Post-hook stderr" value={detail.postStderr} />
            </>}
          </section>
        </div>
      </div>
    </Modal>
  );
}
