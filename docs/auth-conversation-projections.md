# Conversation projection boundary (Task 8, standalone)

This slice is **not production-mounted** and does not implement attribution
persistence. Production remains unsuitable for multi-user exposure until the
plan's coherent enforcement and release gates pass.

## Wire allowlists

- Admin `state` / `history` retain the existing diagnostic fields, including
  `sessionFile`, `cwd`, effective tool names, policy-set IDs and live job ownership.
- User `user.history` summaries contain only conversation/workspace IDs, title,
  optional creation time, modification time, message count, status, runnable flag
  and `mutationLocked` (not job/run control IDs).
- User `user.state` contains IDs, title, model identity/image capability, activity,
  revision/durability/context usage, messages, pending queue, `mutationLocked`,
  sandbox profile/network mode, boolean tool capabilities and static disclosures.
  It contains no host/session paths, tool catalogs, membership directory, policy
  set IDs, settings or submission/authorization internals.
- Conversation events retain the existing closed explicit event union. Message
  start/completion and queue projections supply tagged authors. Other payloads
  remain their existing closed schemas: text/thinking deltas, tool call/result
  transcript, status, title/durability/status metadata, safe runtime notices and
  network-block notifications. Unknown event types and nested extensions fail.
- User message and pending author is required in projected user views. The exact
  closed `MessageAuthor` union lives in `src/shared/message-author.ts`; malformed
  or absent boundary values become `{kind:"unknown"}`. Assistant messages retain
  the assistant role and cannot acquire an author field.

Transcript/tool text and tool arguments are shared historical content, **not** a
redaction boundary. Paths already in transcript text are deliberately preserved.
Actual registry tool-image serialization retains relative tokenless
`/api/conversations/:conversation/messages/:entry/images/:index` URLs. This does
not authorize their HTTP endpoints; authenticated image enforcement is Task 11.

## Composition

Pass genuine executor results without replacing their original checks:

```ts
const result = await executor.execute(admission);
const projected = projections.state(sessionId, result);
outbound.send(projected.response, {
  kind: "workspace",
  workspaceId: projected.response.conversation.workspaceId,
  recheck: projected.recheck,
});
```

For history, pass `{response: historyMessage, recheck: result.recheck}` to
`projections.history`. Empty results retain that same original check. Workspace
lists retain the existing complete-set receipt, including empty/multi-workspace
sets. Projection methods check originals before work, after serialization (also
on failure), and at final delivery; async/non-void original guards are rejected.
Snapshots are detached, schema-validated and deeply frozen.

`projections.event(sessionId, event)` is for independent shared events. It obtains
current recipient workspace authority, not the submitting browser's session.
Do not use that method to launder a request-derived result into a fresh grant.

`AuthorizedOutbound` rejects full `state`/`history` frames for users, requires
original checks for all state/history and workspace-list deliveries (even
uncorrelated/empty), and checks required authors on user event frames. Receipts
stay server-side through queueing and final writes. Unknown audiences/types fail
closed. Shared model work is not aborted when requester delivery becomes stale.

The browser transport parses and correlates `user.state`, `user.history` and
`user.workspaces` with the correct commands/IDs. It deliberately does not invent
admin fields or put these frames into the legacy admin UI store. Role-safe UI
storage/rendering and recovery are Tasks 15–17.

## Evidence and limits

`tests/unit/auth-conversation-projections.test.ts` uses real SQLite membership
policy, genuine command admissions/executors, the real registry, pinned Pi runtime,
native session files, scoped history and serializers. Only model responses and
sandbox-worker startup are synthetic: this is not sandbox acceptance. It verifies
path/policy omission, admin diagnostics, actual normalized live events, native
reload's legacy unknown fallback, image-reference preservation, nested-field
rejection, frozen snapshots, original-check races, actual queued-byte withholding
and current browser parsing/correlation. Tagged user/job and pending-author input
checks are explicitly contract tests, **not** proof of persisted attribution.

Remaining dependencies:

1. Tasks 2–4 must integrate validated exact-ID attribution into serializers/events
   and queues and prove live/reload/fork/rewind parity. Existing producer schemas
   temporarily keep author optional so trusted legacy producers still typecheck;
   projected user contracts require author today. No persisted author claims are
   made by this slice. Job authors require Task 5.
2. Tasks 9–10 must mount projections/outbound at every authenticated delivery site,
   preserving executor-specific identity transitions and original checks.
3. Existing create/open/fork/rewind outbound tests initially sent raw state/history
   directly to user sockets. The parent migrated those tests to projections while
   this agent retained its assigned file ownership; the current executor regression
   passes. Production callers must follow the same composition, without replacing
   transition-specific original receipts with fresh grants.
4. Generic outbound flow currently coalesces admin `history`, not `user.history`.
   User histories remain bounded nondroppable frames (slow sockets disconnect);
   parity coalescing is optional follow-up, not a confidentiality prerequisite.

Exact commands/counts and remaining failures are recorded in the agent status
report; neither broad release acceptance nor production enforcement is claimed.
