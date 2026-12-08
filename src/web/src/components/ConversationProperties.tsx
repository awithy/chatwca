import * as React from "react";

import { ContextMeter } from "./ContextMeter.js";
import type { ConversationFacts, Participant, ToolGrant } from "./conversation-facts.js";
import { Avatar, WorkspaceTile } from "./ui/Avatar.js";
import { formatCost, formatElapsed, formatRelativeTime, formatTokens } from "./ui/format.js";
import { stableHue } from "./ui/hues.js";
import { Icon } from "./ui/icons.js";
import { StatusRing } from "./ui/StatusRing.js";

export interface ConversationPropertiesProps {
  readonly facts: ConversationFacts;
  /** Admin only: renders the Status row's "View run" link when `facts.status.job` is set. */
  readonly onOpenJobRun?: (jobId: string, runId: string) => void;
}

const MAX_AVATARS = 5;
const createdFormat = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

function Prop({ label, className, top, title, children }: {
  readonly label: string;
  readonly className?: string;
  readonly top?: boolean;
  readonly title?: string | undefined;
  readonly children: React.ReactNode;
}) {
  return (
    <div className={top ? "prop is-top" : "prop"}>
      <dt>{label}</dt>
      <dd className={className} title={title}>{children}</dd>
    </div>
  );
}

/** Re-renders every second while `active`, for the elapsed counter (design doc §7.4). */
function useNow(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return active ? now : Date.now();
}

function ParticipantAvatar({ participant }: { readonly participant: Participant }) {
  if (participant.kind === "job") {
    return <span className="avatar is-job" aria-hidden="true"><Icon name="clock" size={11} /></span>;
  }
  return <Avatar name={participant.label} hueKey={participant.key} size={18} />;
}

function ToolGrantValue({ grant }: { readonly grant: ToolGrant }) {
  if (grant.kind === "capability") return <>{grant.enabled ? "Enabled" : "Disabled"}</>;
  if (grant.names.length === 0) return <>None</>;
  return (
    <>
      {grant.names.map((name) => (
        <span className="pill" key={name}><i style={{ background: stableHue(`tool:${name}`) }} />{name}</span>
      ))}
    </>
  );
}

function updatedText(updatedAt: number, now: number): string {
  const relative = formatRelativeTime(updatedAt, now);
  return /^\d+[mh]$/.test(relative) ? `Updated ${relative} ago` : `Updated ${relative}`;
}

export function ConversationProperties({ facts, onOpenJobRun }: ConversationPropertiesProps) {
  const { status, workspace, security, usage } = facts;
  // useId, not facts.id: the panel, drawer and sheet can render the same conversation at once.
  const id = React.useId();
  const ticking = status.active && status.since !== null;
  const now = useNow(ticking);
  const job = status.job;
  const participantList = facts.participants.map(({ label }) => label).join(", ");
  const dates = [
    facts.createdAt === null ? null : `Created ${createdFormat.format(facts.createdAt)}`,
    facts.updatedAt === null ? null : updatedText(facts.updatedAt, now),
  ].filter((part): part is string => part !== null);

  return (
    <>
      <section className="card properties-card" aria-labelledby={`${id}-properties`}>
        <h3 id={`${id}-properties`}>Properties</h3>
        <dl className="props">
          <Prop label="Status" className={`prop-status prop-status-${status.ring}`}>
            <StatusRing state={status.ring} size={14} />
            <span className="prop-text">
              {status.label}
              {ticking ? ` · ${formatElapsed(now - status.since!)}` : null}
            </span>
            {job !== null && onOpenJobRun !== undefined ? (
              <button type="button" className="prop-link" onClick={() => onOpenJobRun(job.jobId, job.runId)}>
                View run
              </button>
            ) : null}
          </Prop>
          <Prop label="Workspace">
            <WorkspaceTile name={workspace.name} id={workspace.id} />
            <span className="prop-text" title={workspace.name}>{workspace.name}</span>
            {workspace.issue !== null ? <span className="prop-warn">{workspace.issue}</span> : null}
          </Prop>
          <Prop label="Model" title={facts.model?.title}>
            <span className="prop-text">{facts.model?.label ?? "—"}</span>
          </Prop>
          <Prop label="Context" top>
            <ContextMeter usage={facts.context} />
          </Prop>
          <Prop label="Participants" className="prop-participants">
            {facts.participants.length === 0 ? "—" : (
              <>
                <span className="prop-avatars">
                  {facts.participants.slice(0, MAX_AVATARS).map((participant) => (
                    <ParticipantAvatar key={participant.key} participant={participant} />
                  ))}
                </span>
                <span className="prop-text" title={participantList}>{participantList}</span>
              </>
            )}
          </Prop>
          {facts.live ? null : <Prop label="Messages">{facts.messageCount}</Prop>}
        </dl>
      </section>

      <section
        className="card properties-card security-card"
        {...(security === null
          ? { "aria-labelledby": `${id}-security` }
          : { "aria-label": `Conversation security: ${security.label}` })}
      >
        <h3 id={`${id}-security`}>Security</h3>
        <dl className="props">
          <Prop label="Profile">
            {security === null ? "—" : security.profile === "sandboxed"
              ? <span className="pill safe"><Icon name="shield" size={11} />Sandboxed</span>
              : <span className="pill warn">Unrestricted</span>}
          </Prop>
          <Prop label="Network">
            <span className="prop-text">{security?.network ?? "—"}</span>
          </Prop>
          <Prop label="HTTP tools" top className="prop-pills prop-http-tools">
            {security === null ? "—" : <ToolGrantValue grant={security.httpTools} />}
          </Prop>
          <Prop label="History" top className="prop-pills prop-history-tools">
            {security === null ? "—" : <ToolGrantValue grant={security.historyTools} />}
          </Prop>
        </dl>
        {security?.notes.map((note) => <p className="card-note" key={note}>{note}</p>)}
      </section>

      <section className="card properties-card usage-card" aria-labelledby={`${id}-usage`}>
        <h3 id={`${id}-usage`}>Usage</h3>
        {usage === null ? (
          <p className="card-empty">Conversation closed — select it again to reopen.</p>
        ) : (
          <div className="stats" title="Totals for the loaded branch">
            <div className="stat"><b>{usage.totalCost === null ? "—" : formatCost(usage.totalCost)}</b><span>Cost</span></div>
            <div className="stat"><b>{facts.messageCount}</b><span>Messages</span></div>
            <div className="stat"><b>{formatTokens(usage.inputTokens)}</b><span>Input tokens</span></div>
            <div className="stat"><b>{formatTokens(usage.outputTokens)}</b><span>Output tokens</span></div>
          </div>
        )}
        {dates.length > 0 ? <p className="card-note">{dates.join(" · ")}</p> : null}
      </section>
    </>
  );
}
