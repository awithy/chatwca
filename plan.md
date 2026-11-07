# Remaining implementation plan: authentication, workspace RBAC, and attribution

## Scope and baseline

This plan replaces the previous scheduled-jobs plan. Its source of truth is
[`design.md`](design.md), with implementation progress recorded in
[`checkpoint.md`](checkpoint.md), through increment 20. It plans remaining work;
none of the tasks below is marked complete merely because a prerequisite exists.

### Reuse, do not rebuild

- Account validation, Argon2/password helper, bounded login verification, origin
  configuration, in-memory sessions, and standalone `AuthTransport` exist.
- SQLite v10 memberships, reconciliation, profile constraints, authorization
  receipts, and configured credential-path protection exist.
- Workspace-bound agent history tools are integrated. Authorized browser retrieval,
  role/config/workspace projections, command admission, and guarded outbound queues
  exist but are not production-mounted.
- Guarded executors exist for history listing/deletion, live state/rename,
  membership list/replace, close/create/open/fork/rewind, and abort.
- Local real-sandbox credential-path tests exist. They do not prove authenticated
  ordinary-user HTTP, runtime, or image isolation.

### Still missing

Guarded prompt/steer/follow-up and admin workspace/job execution; persistent exact
message attribution; role-safe conversation/history views; complete HTTP/WS and
outbound integration; revocation/subscription/resync behavior; mandatory startup
configuration/reconciliation; browser authentication/RBAC/attribution; and release
verification/documentation. Production currently remains single-user and unprotected.

## Delivery rules

1. **No partial multi-user rollout.** Tasks may land incrementally, but no intermediate
   revision is approved for multi-user exposure. Task 14 is the coherent production
   enforcement cutover, not permission to release; tasks 15–20 complete usability and
   release gates. Never add an anonymous-admin fallback or deployable test bypass.
2. **Use vertical slices.** Each implementation task follows input through real
   policy, storage/runtime behavior, serialization, and observable completion as far
   as its boundary permits. Task 1 is a bounded SDK tracer bullet; task 9 is a
   transport tracer bullet. Avoid more standalone adapters with no integration path.
3. **TDD for behavior.** Start with the smallest failing case below, implement the
   minimum behavior, add failure/race cases, then refactor. Characterization tests in
   task 1 record the pinned SDK's actual behavior; do not invent passing adapter
   integration evidence. The characterized lack of a late SDK authorization hook is
   not an admission blocker under the approved server-handoff policy.
4. **Protect the action, not just dispatch.** Retain genuine original receipts across
   server-side waits/validation (including failures), cache publication, protected
   actions, and final delivery. Execute detached commands. For `prompt.submit`,
   `prompt.steer`, and `prompt.followUp`, the final original session/workspace/live-
   runtime/busy/job/fork-reservation check and synchronous Pi invocation are admission:
   no async gap, and no originating-session reauthorization inside admitted SDK
   execution or at queue consumption. Decoding, dispatch admission, and waiting in
   server/socket queues are not accepted shared prompt work. All non-prompt read/
   action/delivery checks remain unchanged. A fresh grant after revoke/regrant cannot
   validate old work. Intentional identity transitions retire only the relevant
   identity check, following existing executors.
5. **Separate admitted shared work from requester delivery.** After prompt handoff,
   SDK input/image preparation, compaction, extension preparation, native queue
   insertion/consumption, and model/tool execution may proceed despite membership/
   session revocation, logout/expiry, or socket loss during Pi awaits. A provider call
   or queue insertion may first occur after revocation: an explicit product tradeoff,
   not a security failure. Admission is not ack, successful preflight/persistence, or
   whole-run completion. Preserve native failures and explicit allowed abort/clear/
   close/shutdown, ownership, busy-state, and lifecycle rules. Other admitted shared
   teardown/mutations likewise are not rolled back. Deny subsequent unhanded work and
   suppress stale requester ack/result/frame/image/search bytes using original checks.
   Independent shared events authorize each current recipient, not the submitter's
   session. Freeze submission ID/author at handoff; queues never need a new grant or
   author. Exact correlation, durable metadata-before-publication, fault-safe cleanup,
   crash-gap unknown, fork re-materialization, and native JSONL remain required.
6. **Keep code small and explicit.** Reuse current services/executors; prefer a small
   exhaustive switch and explicit allowlist projections over a generic policy engine,
   executor framework, event bus, or arbitrary JSON filtering. Add abstractions only
   when a concrete repeated boundary justifies them. Do not combine unrelated cleanup
   or a broad dependency/SDK upgrade with security changes.
7. **Implement the approved policy, not a stronger one.** Preserve 72-hour absolute
   sessions, two roles, shared workspace conversations, admin-only configuration/jobs,
   sandbox-required ordinary-user access, native Pi JSONL, own-workspace agent tools,
   and prompt admission at server handoff (rules 4–5; design §9.4). Do not require an
   SDK patch/private admission hook merely for revocation, or silently move admission
   to SDK preparation completion/core queue insertion.

## Test discipline

- Fixtures use disposable directories/SQLite/Pi sessions and explicit synthetic
  accounts. Transport acceptance tests log in through real Argon2 HTTP authentication;
  issuing sessions directly is acceptable only in focused lower-layer tests.
- Use real repositories, registry, native Pi persistence, and real HTTP/WS where
  those boundaries are under test. Fake paid model responses and deterministic
  external-provider responses, not the policy decision or result being asserted.
- Race tests use controlled barriers at actual IO/action boundaries, not sleeps.
  Pause, revoke/logout/change policy, release, then inspect files, queues, provider
  requests, frames, and cleanup. For prompts, distinguish barriers before server
  handoff (deny stale invocation) from actual SDK preparation/queue barriers after
  handoff (allow native continuation, including later queue/provider entry). Assert
  authorized peer delivery and stale requester suppression in both queue and ordinary
  cases. Pair denials with permitted operations to exclude broken-server/worker false
  positives.
- Use distinguishable canaries in two disjoint workspaces, two users, a same-workspace
  peer, an admin, and a zero-membership user. Also use duplicate conversation IDs
  across workspace histories and identical prompt text from different authors.
- Avoid tautologies: a stub returning `forbidden` does not test authorization; an
  author object round-trip does not test correlation; a mocked `recheck` call count
  does not prove bytes were withheld. Assert real side effects or their absence.
- Each task runs focused tests and relevant typechecks. New/touched unit and
  integration tests need strict typechecking too: the normal test tsconfig currently
  omits some of them. Use a focused configuration or the checkpoint's strict NodeNext
  command, without concealing unrelated legacy fixture errors with broad casts.
- Update `checkpoint.md` and `docs/auth-implementation.md` at each completed slice:
  integrated versus standalone behavior, tests actually run, skips, blockers, and
  remaining production risks. Historical passing counts are not current evidence.

## Sequence and dependency map

| Task | Slice | Depends on |
|---|---|---|
| 1 | Characterize pinned-Pi handoff/correlation and failure seams | Existing runtime and smoke tests |
| 2 | Authorized, persistently attributed ordinary/image prompt | 1 |
| 3 | Authorized, attributed steering/follow-up queues | 2 |
| 4 | Attribution across reopen, fork, rewind, extraction | 2–3 |
| 5 | Job-authored submissions | 2–4 |
| 6 | Guarded admin workspace mutations | Existing command authorization |
| 7 | Guarded admin job commands and reads | 5, existing command authorization |
| 8 | Safe conversation/history/event wire projections | 2–4, existing role projections |
| 9 | Real authenticated transport tracer bullet | 8, existing auth services |
| 10 | Complete WS dispatch and explicit outbound audiences | 3–8, 9 |
| 11 | Authorized HTTP image reads | 9, existing registry/path protection |
| 12 | Authorized HTTP browser search/status/refresh | 9, existing browser retrieval |
| 13 | Revocation, subscriptions, and resynchronization | 10–12 |
| 14 | Mandatory startup and coherent production cutover | 1–13 |
| 15 | Browser session lifecycle | 9; production acceptance after 14 |
| 16 | Browser role views and membership editing | 10, 13, 15 |
| 17 | Browser shared chat, attribution, access-change handling | 4–5, 13, 15–16 |
| 18 | Adversarial production-stack and platform verification | 14–17 |
| 19 | Operator/deployment/migration documentation | Draft alongside 14; finalize after 18 |
| 20 | Final release gates and evidence | 18–19 |

Tasks 6 and 8 can proceed alongside attribution work once their contracts are clear.
Image/search slices can proceed independently after task 9. Browser work can use the
same authenticated composition before production cutover. Do not create a second
mock application whose security differs from production.

---

## Task 1 — Characterize pinned-Pi admission, queue identity, and persistence

**Approach:** bounded tracer bullet / executable compatibility investigation.

### Requirements

Use the approved server check-and-synchronous-Pi-handoff admission boundary; identify
exact submission-to-persisted-message correlation and failure/publication seams in
pinned `@earendil-works/pi-coding-agent@1.5.0` (the initial investigation used
1.2.0; the explicitly authorized upgrade is recorded in
[Pi upgrade acceptance](docs/pi-1.5-upgrade.md)). Cover ordinary/image-only input,
steering/follow-up, cancellation, and forks before selecting a small adapter design.
The existing characterization explains why `preflightResult` is not an authorization
hook; the absence of an SDK-internal before-action hook no longer blocks admission.
Exact-object/native-entry-ID probes do not prove the complete production adapter.

### Acceptance criteria and concrete tests

- With synthetic model streaming and real session files, record the order of async
  input processing, queue insertion, user-message append, `preflightResult`, provider
  dispatch, and browser-relevant events relative to the application's earlier handoff.
  Retain evidence that `preflightResult` cannot veto earlier SDK work; under this
  policy such work is already admitted, not an authorization defect.
- Submit identical text as A's follow-up and B's steering input. Identify each exact
  SDK message object/token and canonical persisted entry ID despite overtaking.
- Clear queued A, then submit identical B; prove the observable identity is distinct
  and no abandoned association transfers. Characterize abort separately: it is not
  native queue clearing, and legitimately retained inputs keep their own identities.
- Fork before an attribution custom row that refers to a retained message; inspect
  the actual new JSONL to establish what Pi keeps and omits.
- Native `custom` metadata is absent from actual model request content, unlike a
  model-visible custom message. Verify persistence/reload and supported CLI parsing.

### Steps

1. Extend `tests/smoke/pi-sdk.test.mjs` or a focused SDK smoke file using the actual
   pinned runtime and controlled model IO; inspect installed SDK source/types.
2. Exercise success, rejection, async preflight, queued consumption, abort, replacement,
   append faults, and fork behavior. Capture only test identities, never credentials.
3. Record the smallest usable correlation/fault-handling seams, separating application
   admission at final check-and-handoff from later native core queue insertion and
   preflight dispositions. Keep original characterization findings as evidence.
4. Identify remaining exact-correlation, lifecycle, failure/publication, and queue
   integration proofs for tasks 2–3. No SDK patch/private admission hook is required
   merely for revocation. Escalate only a demonstrated missing implementation seam,
   not a speculative compatibility patch or broad upgrade prerequisite.

### Constraints

Do not correlate by text, timestamps, queue length alone, or a global latest author.
Do not modify installed `node_modules` as the shipped solution. Do not weaken the
requirements or silently upgrade the SDK. Characterization and a policy-compatible
adapter decision are not completion of runtime integration. Keep any real unresolved
correlation/fault-handling proof explicit; the superseded late-admission-hook decision
is not an approval blocker for tasks 2–3.

## Task 2 — Submit one authorized prompt with durable user attribution

**Approach:** first end-to-end runtime vertical slice, TDD.

### Requirements

Execute `prompt.submit` from a genuine detached `CommandAuthorization` receipt through
final server checks, synchronous Pi handoff, native preparation/persistence, normalized
events, and ack. Include text, text-plus-image, and images-only prompts. Dispatch
admission is not shared-work admission: after server-side waits/validation, recheck
original session/workspace and exact live-runtime/busy/job/fork-reservation authority,
then invoke Pi without an async gap. Freeze server submission ID/author at handoff;
persist versioned native custom metadata targeting the exact user entry. Do not
reauthorize the originating session during admitted SDK preparation/execution.

### Acceptance criteria and concrete tests

- Alice submits a prompt in her sandboxed workspace. The actual user JSONL entry,
  attribution row, live normalized message, and reloaded snapshot agree on entry ID,
  submission ID, user ID, and submission-time username. The model sees no metadata.
- Block server-side waiting/validation before handoff, revoke/regrant Alice (also test
  logout/expiry, runtime replacement, busy/job/fork-reservation changes), then release:
  the original receipt denies invocation; no Pi queue entry, user append, or provider
  request occurs. Pair with an authorized positive control.
- Invoke real Pi, then block actual SDK input/image or extension preparation; revoke
  Alice, release, and allow admitted work to finish natively. A provider call may
  begin after revocation. Bob, still authorized, sees Alice's persisted author via
  independently checked shared events; Alice gets no stale ack/result/frame or later
  image/search bytes. Cover membership/session revocation, logout/expiry, and socket
  loss, and deny subsequent new unhanded submissions.
- Reject a forged author/submission/principal field through the closed command schema.
  A malformed image or failed preflight leaves no association that labels a later input.
- Inject attribution append failure: do not publish a successfully attributed message
  or return a success ack. A subsequent valid prompt cannot inherit the failed author.
  A crash-gap fixture reloads as `unknown`, never as a guessed neighboring author.

### Steps

1. Write failing happy-path real-Pi persistence and before-handoff denial tests, then
   after-handoff revocation tests at actual SDK preparation barriers (not fake hooks).
2. Reuse the shared `MessageAuthor` contract; add a bounded versioned metadata parser
   plus exact-ID author map. Invalid, duplicate, conflicting, or dangling metadata
   resolves deterministically to `unknown`, with private value-safe diagnostics.
3. Implement the bounded prompt executor and exact-correlation adapter informed by
   task 1. Recheck original authority after server-side waits/validation, including
   failed paths; synchronously hand off to Pi with frozen submission identity. Do not
   put an originating-session guard in SDK preparation, append, or provider execution.
4. Integrate serialization/event publication after required attribution persistence;
   return the original final-delivery check with the ack/result.
5. Refactor only duplicated boundary logic; retain image limits, busy/job ownership,
   fork reservations, and current prompt acknowledgement semantics.

### Constraints

Handoff admission is not preflight acceptance, ack/success, or whole-run completion.
Do not force malformed/preflight-failed/cancelled input to succeed. Establish required
attribution setup before handoff; later attribution failure must fail the submission
and suppress attributed success, not silently accept an unattributed new message.
Separate JSONL appends are not a transaction: document the crash gap and recover unknown
safely. Native failure conversion does not prove durable success; own the fault result.
Keep metadata out of dialogue text, tool arguments, model context, and worker state.

## Task 3 — Preserve authorization and authors through steering/follow-up queues

**Approach:** queue-consumption vertical slice, TDD.

### Requirements

Apply task 2's explicit identity to `prompt.steer` and `prompt.followUp`, preserving
separate queue ordering and handoff-frozen submission IDs/author snapshots through SDK
preparation, queue insertion/consumption, abort, clearing, runtime replacement, and
socket disappearance. Admission precedes native queue insertion; the original session
is not reauthorized inside admitted SDK work or at consumption. Pending wire
representations carry the same author as the eventual user message.

### Acceptance criteria and concrete tests

- While a real Pi run is streaming, Alice queues follow-up `same`, Bob queues steer
  `same`, and Alice queues another steer. Controlled model/tool turns consume them in
  SDK order; each persisted entry and pending/live view retains its correct author.
- Revoke during a server/socket wait before steer/follow-up handoff: no Pi invocation
  or queue insertion. Revoke/regrant cannot revive the original receipt.
- After handoff, block actual SDK preparation before native queue insertion, revoke,
  then release: input may enter the queue after revocation with its frozen ID/author.
  Separately revoke after insertion but before consumption: input remains eligible
  under native queue/cancellation rules without originating-session reauthorization
  or a new grant/author. Bob receives shared pending/live events under current access;
  Alice gets no stale ack/result/frame/image/search bytes, even after socket loss.
  Subsequent new unhanded steer/follow-up requests are denied.
- Abort/clear/replace with pending inputs, then submit the same text as another user:
  no old author leaks and adapter state is bounded. Preserve native abort-versus-clear
  semantics: retained inputs keep their identity; abandoned inputs leave no stale
  pending association or author available to label another submission.
- A failed queue/preflight operation and image-only queued inputs obey the same
  correlation and cleanup rules; job-owned/busy/fork-reserved mutations remain denied.

### Steps

1. Add deterministic streaming tests for steering overtaking follow-up and duplicate
   text, checking persisted IDs rather than just visible text order.
2. Extend the adapter's explicit submission lifecycle and pending queue serialization;
   freeze ID/author at server handoff, never at native insertion or later consumption.
3. Check original authority immediately before synchronous Pi handoff after server-side
   waits/validation; then treat SDK preparation and queue work as admitted shared work.
   TDD both before-handoff denial and revocation during actual preparation, later
   insertion, and consumption. Retain original requester checks for completion/delivery.
4. Implement cleanup on every SDK terminal/clear/replacement path established in task 1.
5. Run prompt/abort/runtime regression tests and simplify common prompt handling.

### Constraints

No originating-session reauthorization during admitted preparation/insertion/consumption
that silently cancels shared input. Admission does not override native failures or
explicit allowed abort/clear/close/shutdown, ownership, busy-state, or lifecycle rules.
No ambient author, text-based queue matching, or new collaboration locks. Retain
synchronous-void server guard validation and exact live identity at handoff.

## Task 4 — Preserve attribution across history, branches, and search extraction

**Approach:** persistence/recovery vertical slice, TDD.

### Requirements

Use validated native metadata for reopened history and inherited fork/rewind messages.
Re-materialize metadata Pi omits after a fork point before registering the new runtime.
Keep attribution out of dialogue extraction and embedding input.

### Acceptance criteria and concrete tests

- Close/reopen and reconstruct services against the same JSONL after changing/removing
  an account: old messages keep the stored username snapshot without directory lookup.
- Fork where a retained message's attribution row lies after the fork point: the new
  file retains its author before registration observers or state delivery can see it.
  Metadata for excluded messages is not copied.
- Rewind preserves inherited authors; editor text is not a new message. Bob submitting
  Alice's selected text creates a new Bob-authored entry, not an Alice copy.
- Legacy/CLI entries, unsupported versions, dangling targets, duplicate/conflicting
  metadata, and a truncated crash-gap fixture show `unknown` without relabeling peers.
- Extract/chunk equivalent sessions with and without author rows: dialogue text and
  embedding input are unchanged, and the matching Pi CLI can still load the files.

### Steps

1. Add actual JSONL fixtures and fork/rewind/reload tests around current guarded executors.
2. Centralize validated exact-entry author resolution for snapshots and live events.
3. Copy only validated attribution for retained target entries during fork preparation,
   before canonical registration; preserve source history and existing cleanup rules.
4. Add metadata/extraction regression tests in `src/server/search/extract.ts` and SDK
   smoke coverage. Test corruption without leaking raw metadata into public errors.

### Constraints

No authoritative attribution table in SQLite/search cache, historical backfill by
inference, or destructive rollback of committed forks. Metadata is not a signed audit
trail. Never reacquire workspace/session grants to excuse stale fork/rewind results.

## Task 5 — Attribute scheduled and Run-now prompts to the job

**Approach:** trusted background submission vertical slice, TDD.

### Requirements

Route new job prompts through the same persistence/correlation adapter with an explicit
trusted `job` author, snapshotting job ID/name at dispatch. Keep job execution independent
of browser sessions and preserve existing job completion/abort semantics.

### Acceptance criteria and concrete tests

- Scheduled and admin Run-now executions produce `{kind: "job", jobId, jobName}` in
  actual session files, live events, and reopened history, never the clicking admin.
- Rename/delete the job after dispatch: historical author labels retain the old name.
- A provider failure after user-message persistence preserves job attribution; a
  preflight/metadata failure records a safe failed run without false success.
- Logging out the admin after run admission does not stop the trusted runner. A member
  can read the job conversation but cannot obtain job definitions/diagnostics/control.

### Steps

1. Extend real `JobRunner`/SQLite/Pi execution tests with scheduled and manual triggers.
2. Pass an explicit trusted job submission context from runner to `runJobPrompt` and
   the adapter, without inventing an admin browser session.
3. Exercise native cancellation, persistence faults, queue cleanup, and runtime release;
   retain owning-run notification and terminal-status persistence.
4. Reuse author serialization rather than creating a separate job-message format.

### Constraints

Do not extend authorization bypass options into request handlers. Hooks/scheduling and
job ownership remain trusted internal services. Job name is a historical snapshot,
not a browser-provided author or live join to the current definition.

## Task 6 — Guard admin workspace CRUD at mutation boundaries

**Approach:** admin configuration vertical slice, TDD.

### Requirements

Execute workspace create/update/delete from genuine frozen admissions with active admin
checks at protected reads/transaction mutations and original completion checks. Preserve
live-runtime/job-reference restrictions and stored/effective sandbox/path invariants.

### Acceptance criteria and concrete tests

- A user sending each CRUD command causes no repository mutation, directory probing,
  or job-reference disclosure; an admin can perform the corresponding valid operation.
- Queue an admitted admin command, log out before execution: SQLite and filesystem
  state remain unchanged. Revoke after commit: mutation remains, requester completion
  is suppressed, and independent authorized list refreshes reflect committed state.
- Assign members while switching to unrestricted: either the valid assignment or the
  valid profile change commits, never unrestricted-with-members. Exercise real SQLite
  constraint/transaction behavior and rollback, not just mocked repository responses.
- Busy runtime/job-reference deletion and credential-path exposure fail without partial
  mutation. Deletion commits membership cascade before authorization invalidation.

### Steps

1. Add executor tests using real workspace/membership repositories and trusted registry.
2. Implement the small explicit CRUD executor, forwarding guards inside any relevant
   async validation and immediately before transactional changes.
3. Return ack/result envelopes with original admin-session checks; regenerate role
   workspace lists independently after commit, rather than rebroadcasting admin data.
4. Reuse existing path/profile validation and search invalidation semantics.

### Constraints

No single outer call to the legacy dispatcher. Do not weaken existing SQL constraints,
allow nested mutation transactions with premature notifications, or roll back committed
shared state because the requesting session ended.

## Task 7 — Guard every admin job command and diagnostic read

**Approach:** job administration vertical slice, TDD.

### Requirements

Cover `job.list/create/update/delete/run/abort/runs/run.state` using explicit admin
admissions, guarded service/repository actions, detached responses, and original
final-delivery checks. Keep scheduled background work independent of browser identity.

### Acceptance criteria and concrete tests

- Parameterize all job commands for admin and ordinary users: users trigger no job
  repository read, hooks, runtime allocation, or diagnostics; valid admin actions work.
- Pause run-history/state IO, log out the admin, then finish or fail IO: no diagnostic
  payload is delivered. Repeat with a backpressured completed result.
- Logout before run/abort admission prevents queued-run creation/cancellation; logout
  after the service commits admission does not undo shared execution/cancellation.
- `conversation.abort` by an admin on a job-owned runtime still updates the owning
  `JobRunner` run; users remain denied. Existing same-job exclusion is preserved.

### Steps

1. Write role and before/after action tests with real JobService/SQLite/registry.
2. Add a bounded job executor and only the necessary internal synchronous guard seams.
3. Establish run admission at the service's durable/enqueued transition; after that,
   the runner uses its trusted APIs rather than retained browser-session authority.
4. Retain original request checks for results/errors and admin-only event audiences.

### Constraints

No new scheduling engine or fake browser principal for jobs. Do not attach an admin's
session to a scheduled run's lifetime. Keep hook output bounded and admin-only; public
errors must not contain paths, child output, SQL messages, or provider diagnostics.

## Task 8 — Define safe conversation, history, and event projections

**Approach:** serializer-to-wire vertical slice, TDD.

### Requirements

Extend existing `RoleProjections` with explicit role-appropriate conversation/history
and event contracts. Current state/history schemas include `sessionFile` and `cwd`;
these must not accidentally bypass the safe workspace/config views. Carry validated
authors and pending authors, never parent-only receipts or submission internals.

### Acceptance criteria and concrete tests

- Serialize a real runtime/history summary containing host-path and policy canaries:
  the admin retains intended diagnostics; user state/history/live metadata contains
  only approved identity, messages, activity, capabilities, and disclosure fields.
- Inject extra nested fields into producer objects: closed projection schemas reject
  or omit them explicitly; no arbitrary tool catalog, membership directory, or global
  settings reaches a user. Transcript text is not rewritten as historical redaction.
- Empty and multi-workspace lists preserve their original collection receipt. Revoke/
  regrant before delivery invalidates old empty lists as well as populated lists.
- Live and reopened user messages have the same tagged author; assistants keep their
  assistant identity, and invalid metadata produces the same unknown fallback.

### Steps

1. Enumerate public state/history/event fields, including image URLs and queue payloads;
   write explicit allowlist assertions against real serializer output.
2. Update shared closed schemas, role response unions, command response mappings, and
   browser transport correlation types together. Reuse existing config/workspace views.
3. Add the minimum explicit projection functions at the serialization/delivery boundary;
   preserve detached frozen data plus original `recheck` callbacks server-side.
4. Test outbound schema/audience compatibility and current browser transport parsing.

### Constraints

Do not use generic recursive key stripping or claim to redact host paths already in
conversation text/tool output. Preserve trusted runtime/history APIs internally. No
user projection may need to read admin-only settings just to discard them afterward.

## Task 9 — Build a real authenticated transport tracer bullet

**Approach:** HTTP login → cookie/WS → safe workspace list → logout.

### Requirements

Compose existing services around the actual HTTP/router/protocol modules with explicit
required security dependencies. Prove one authenticated read path through final delivery
before filling out the rest. Unimplemented paths in this composed stack deny by default.

### Acceptance criteria and concrete tests

- Anonymous config/list/WS access fails; real HTTP login yields a cookie; exact-origin
  `/ws` binds the service-owned session and receives only the user's safe list.
- Admin login receives the admin list. A no-membership user receives an empty user
  list, not global data. No account hash/token/digest appears in payloads or logs.
- Logout closes associated sockets and prevents queued list delivery, while a separate
  device session survives. A real expiry timer closes an otherwise idle test socket.
- Missing security dependencies fail construction. Spoofed identity headers, URL
  tokens, mismatched Host/Origin, and an unknown API path cannot select an identity or
  reach an unprotected handler.

### Steps

1. Add a shared integration fixture with disposable accounts, SQLite, registry/history,
   actual readiness input, and real Argon2 login. It composes production modules.
2. Make required authenticated construction explicit; mount `AuthTransport` before
   protected parsers/routes and its sanitized error handler after protected routes.
3. Mount `/api/config` through `RoleProjections` with the request's session and an
   immediate final-response recheck. Bind upgrade/session checks before protocol
   registration; route ready/list output through `AuthorizedOutbound` and existing
   projections with original checks.
4. Test cleanup of subscriptions, session timers, sockets, and storage after failures.

### Constraints

Do not introduce a deployable partial-auth switch, test login endpoint, absent-service
admin shell, or parallel fake server. This is not production rollout. Replace existing
optional construction seams without turning missing services into anonymous authority;
final entrypoint cutover occurs in task 14 after all protected families are integrated.

## Task 10 — Route all WS commands and frames through guarded execution

**Approach:** complete command-to-result vertical slices by family, TDD.

### Requirements

Use the current exhaustive command union (27 commands at the checkpoint), all existing
and new executors, role projections, and `AuthorizedOutbound` in `WebSocketProtocol`.
Replace every application send/broadcast, including errors and shutdown notices.

### Acceptance criteria and concrete tests

- Real logged-in sockets exercise every command for admin, assigned user, disjoint
  user, and no-membership user with a known allowed/denied outcome. Include a same-
  workspace member deleting another author's conversation and users reading job output.
- A command waiting behind server/socket work retains its original receipt and is
  rechecked before protected execution; revoke/regrant, same-record runtime replacement,
  busy/job-owner or fork-reservation changes cannot revive stale prompt handoff. After
  the final synchronous Pi handoff, SDK preparation/insertion/consumption is admitted
  shared work, not a new originating-session action check. Exercise both sides with
  real sockets, authorized peer events, and stale requester suppression.
- Register, stream, rename, close, fork, rewind, refresh history, and update jobs:
  only appropriate workspace/admin recipients receive projected frames. Untouched
  workspaces' clients see none of their canary content or identifying metadata.
- Backpressure a correlated state/ack/error, revoke before actual write, then release:
  stale bytes are absent. A new audience grant cannot replace the original request
  check. Legitimate peers still receive independent shared lifecycle events.
- Unknown command/frame/audience combinations fail closed; shutdown/ready frames
  retain active-session enforcement and existing shutdown bounds.

### Steps

1. Replace legacy dispatch family by family with a small exhaustive guarded dispatcher;
   retain decode limits, per-socket ordering, request correlation, and frozen commands.
2. Adapt results through role projections, preserving executor-specific post-transition
   checks, absence receipts, original generation, and exact identity constraints.
3. Select explicit audiences for every shared event and request result. Regenerate
   per-principal workspace lists instead of broadcasting one full list.
4. Remove raw application `socket.send`, unqualified broadcasts, and reachable legacy
   dispatch paths; retain low-level writes only behind the authorized transport.
5. Preserve shared refresh/search invalidation and the trusted job-abort subscription.
   Route prompt families through tasks 2–3's final server check-and-handoff, not a
   reauthorization callback in admitted Pi preparation or queue consumption.

### Constraints

Do not wrap the old dispatcher in one authorization call. Do not broaden common
executor envelopes just to erase distinct identity transitions. Safe admission errors
must not resolve inaccessible objects to construct a detailed public error.

## Task 11 — Authorize HTTP workspace and message-image reads

**Approach:** authenticated request → trusted ownership → image IO → final bytes.

### Requirements

Guard both image endpoints in `src/server/index.ts` using the transport-derived session,
trusted live/scoped persisted ownership where supported, existing protected paths,
internal image IO guards, and a final synchronous response check.

### Acceptance criteria and concrete tests

- A member reads a valid workspace image and generated-message image; a disjoint user
  guessing identical conversation/entry IDs gets the same generic 404 as missing data,
  with no foreign file read or worker image request.
- Pause canonicalization/worker read, revoke/regrant or replace the runtime identity,
  then finish or fail IO: no image bytes are sent. Repeat logout/expiry before send.
- Synthetic credentials accessed through direct path, symlink, parent directory,
  encoded alias, and relocated mount are denied through real HTTP. A nearby safe
  image succeeds, proving this is not simply a broken route.
- Responses are private/no-store with safe MIME, nosniff, bounded index/path input,
  and no token in generated image URLs or diagnostic errors.

### Steps

1. Add real HTTP tests for both routes against actual registry/image services.
2. Resolve ownership before content IO and forward original checks through async
   registry, protected-path, descriptor, and worker boundaries as needed.
3. Recheck immediately before headers/body; sanitize access and native errors without
   serializing filenames. Preserve bounded image reading and descriptor cleanup.
4. Run existing credential/image and worker-replacement regression tests.

### Constraints

Cache listings and URL IDs are not authority. Do not assume a synchronous cache read
makes its subsequent send safe. Bytes already handed to HTTP/network cannot be
retracted; define final-send admission rather than promise rollback of sent bytes.

## Task 12 — Mount scoped browser search, reads, status, and admin refresh

**Approach:** real authenticated HTTP retrieval vertical slice, TDD.

### Requirements

Replace raw browser access in `src/server/search/routes.ts` with
`BrowserConversationHistory` and transport-derived session handles. Preserve its
`{response, recheck}` through the final send. Refresh/rebuild remain admin-only and
all HTTP mutations receive Origin/CSRF enforcement, including search POSTs.

### Acceptance criteria and concrete tests

- Two disjoint users searching the same canary term receive only their workspace's
  lexical/vector results, reads, cursors, and scoped counts. Admin search remains global;
  zero memberships causes empty responses and no embedding/cache/provider IO.
- Foreign explicit workspace filters and cached read/cursor scopes fail before
  protected retrieval. A cursor obtained before revocation is not an access grant.
- Pause retrieval, deferred provider dispatch, reranking, read, or counts; revoke/
  regrant and release. No newly forbidden excerpt reaches an undispatched reranker;
  already-dispatched provider work may finish but no stale response is sent.
- Users cannot refresh/rebuild, including with forged headers or workspace IDs. Admin
  refresh works with valid CSRF; parser/provider/authorization failures remain safe.
- Disabled/optional-unavailable search still yields intended scoped capability and
  error behavior, never a fallback to the raw global service.

### Steps

1. Convert current HTTP search tests to real logins and add final-send races.
2. Thread required browser retrieval/auth services into routes; retain closed request
   parsing, cancellation, response budgets, and original completion checks.
3. Guard admin refresh/rebuild immediately before indexer admission; treat admitted
   indexing as shared background work, not session-owned work.
4. Add disposable pgvector coverage for real candidate scope/count SQL in task 18;
   preserve the already-integrated workspace-bound agent tool tests throughout.

### Constraints

No client-supplied parent scope or final-results-only filtering. Do not add global
freshness diagnostics after the adapter has intentionally redacted them. Never convert
an access-change error into optional reranker fallback or global retry.

## Task 13 — Enforce revocation, subscription removal, and bounded resync

**Approach:** membership commit → transport pruning → current views, TDD.

### Requirements

Integrate membership invalidations into protocol subscriptions, outbound flows, and
minimal access-change/resync notices. Suppress stale original-request results without
stranding clients indefinitely or automatically retrying destructive commands.

### Acceptance criteria and concrete tests

- Remove Alice while two of her device sessions subscribe to a conversation/history:
  both lose those subscriptions and queued outbound bytes; Bob remains subscribed.
  Prompt work already handed to Pi continues subject to native failure/cancellation,
  even if blocked SDK preparation only inserts into a Pi queue or begins provider IO
  after revocation. Do not confuse an unhanded server/socket command with accepted
  Pi work. Verify frozen author/ID, independent Bob delivery, no stale Alice bytes,
  and denial of subsequent unhanded requests. Other device sessions are not logged out.
- Revoke/regrant while a result is buffered: the old result never revives; a newly
  requested safe read can succeed. Empty/multi-workspace views are also invalidated.
- A minimal notice and fresh filtered list expose no revoked workspace names, paths,
  member IDs, or transcript. Admin membership responses remain admin-only.
- Sandbox outage/policy invalidation prevents subsequent workspace delivery even
  without a membership notification. Reconnect/resync obtains a fresh allowed view.
- Dropped receipts from close/open/fork/rewind conservative identity changes trigger
  bounded resync or safe request settlement, not endless pending promises or duplicate
  delete/run/rewind submissions.

### Steps

1. Define closed minimal access-change/resync frames and their explicit audiences;
   update shared schemas, authorized outbound allowlists, and client parser together.
2. Subscribe to post-commit invalidation; recompute current access, remove subscriptions,
   prune stale queues, and generate new role-safe list projections with new receipts.
3. Define how pending requests settle on access change (safe correlated failure when
   deliverable, or connection reset/resync), without delivering stale details.
4. Exercise deterministic backpressure, reentrant notification, disconnect/reconnect,
   policy-readiness failure, and idempotent listener disposal. Include logout/expiry
   during actual post-handoff SDK preparation and before native queue consumption;
   suppress requester delivery without inserting originating-session execution guards.

### Constraints

Notifications are not grants. No global run abort, replay of old payloads with fresh
checks, or automatic mutation retry. Byte buffers already passed to the network are
outside the retractable boundary. Keep the single-process repository notification model.

## Task 14 — Require security at startup and cut over production coherently

**Approach:** production entrypoint vertical slice and explicit integration gate.

### Requirements

Wire tasks 1–13 into `src/server/index.ts` startup. Make users-file/public-origin config
mandatory; load/validate accounts before traffic; reconcile memberships; construct one
shared authorization graph with actual sandbox readiness; mount the authenticated
HTTP/WS stack. Eliminate optional path-only rollout and anonymous constructor behavior.

### Acceptance criteria and concrete tests

- Start the actual entrypoint with missing origin/users file, invalid/no-admin accounts,
  unsupported hash, or credential-exposing configuration: no traffic is accepted,
  startup fails safely, and output contains no configured account values or hashes.
- Against a migrated disposable v9 database, startup reaches v10 with no default
  grants. Removed/admin-account rows reconcile before listening; stable renamed user
  IDs retain intended grants, and historical author snapshots are untouched.
- Real login against the production-built server enables all authorized HTTP/WS paths;
  anonymous access, unknown API paths/verbs, and forged principals fail closed. Only
  minimal health and static login assets are public.
- Actual sandbox probe failure denies ordinary-user access without unrestricted
  fallback. Configured/canonical credentials identity is consistent between account
  loading, path authority, static serving, images, hooks, and worker admission.
- Restart invalidates prior tokens. Shutdown disposes session timers/auth listeners,
  closes sockets with bounded cleanup, and retains current shared runtime/job teardown.

### Steps

1. Add process-level startup tests with temporary config and explicit accounts; migrate
   existing startup/server/HTTP/protocol fixtures to required auth dependencies.
2. Load required auth configuration/account/path protection before probes, storage
   mutation where practical, or network listening; clean up resources on every failure.
3. Reconcile memberships before readiness and construct the same repository, registry,
   history, session, projection, retrieval, and outbound instances used throughout.
4. Switch the production entrypoint to the already-tested authenticated composition;
   remove remaining raw routes/sends, optional security branches, and old origin logic.
5. Run all route/command-family integration tests against that entrypoint, not only
   the composed fixture. Audit production imports/call sites of guardless APIs.

### Constraints

No compatibility flag, default credentials, anonymous-admin shell, or default-true
sandbox readiness. No deployment/restart of the user's running service as part of
implementation. This gate establishes integrated enforcement, not release approval.

## Task 15 — Add the browser authentication and session lifecycle

**Approach:** first browser-facing vertical slice, TDD/Playwright.

### Requirements

Query session before protected config requests or WS startup. Add login, username/logout,
in-memory CSRF, expiration handling, and cross-account state reset. Use cookies only;
never store passwords/session tokens in web storage.

### Acceptance criteria and concrete tests

- A fresh browser loads public assets/session check and the login form; network
  assertions show no protected config fetch or WS attempt before authentication.
- Correct credentials enter the app. Wrong and unknown usernames have equivalent
  public errors; a 429 gives useful bounded retry guidance without exposing accounts.
- Logout, session 401, WS auth-expiry close, and restart-invalidated cookie stop
  reconnect loops and clear messages, searches, images/object URLs, workspace/job
  state, and pending requests. Tabs sharing a cookie also stop private access.
- Alice logs out and Bob logs in in the same tab with different memberships: no Alice
  content, cached late fetch result, draft, or search preview appears for Bob.
- Inspect local/session storage, URLs, and logs: no password, cookie token, or CSRF
  persistence. Authenticated HTTP mutations send in-memory CSRF and correct Origin.

### Steps

1. Extend real browser fixtures to log in through production auth modules, not a
   test-only endpoint; add network-order and same-tab account-switch tests.
2. Add a small auth API/session state boundary around `App.tsx` and API initialization.
3. Centralize authenticated fetch/401 handling and distinguish auth closure from
   recoverable WS disconnect/shutdown; discard stale async completions by session epoch.
4. Implement accessible login/throttle/logout UI and deterministic private-state teardown.

### Constraints

Do not hide server failures by infinite login/reconnect retries or store CSRF in local
storage. Preserve useful non-auth network/shutdown behavior. UI session state is not
a substitute for server authorization.

## Task 16 — Render role-safe navigation and the admin membership editor

**Approach:** admin assigns access → user sees permitted workspace, TDD.

### Requirements

Consume role-discriminated config/workspace responses. Admins retain management/jobs;
users get read-only workspace information and assigned chat/search. Admin membership
selection uses the safe configured-user directory and atomic membership commands.

### Acceptance criteria and concrete tests

- Admin can create/manage workspaces and jobs. Users see no management/job controls
  or admin-only requests; crafted API/WS operations still fail server-side.
- A user with zero memberships sees “No workspaces assigned; contact an administrator”
  and no accidental default/global search or workspace selection.
- Admin assigns Alice from configured user accounts to a usable sandboxed workspace;
  Alice's sessions receive the new list and can use it without server restart.
- Unrestricted assignment is explained and denied. During sandbox outage admin can
  list/clear memberships, but cannot add grants. Invalid/stale replacement does not
  display a locally fabricated successful state.
- User Workspace Info is read-only and shows stable disclosure text/capabilities;
  no hidden form or fallback component depends on admin host-path/catalog fields.

### Steps

1. Add browser coverage for admin/user/no-membership navigation and request capture.
2. Update API state/view-state and components to consume explicit role unions instead
   of filling missing admin fields with unsafe defaults.
3. Implement the member selector in admin workspace management, filtering admin
   accounts out of choices and using correlated authoritative responses.
4. Handle access-change list updates, assignment errors, unavailable policies, and
   membership-edit conflicts with refetch rather than silent optimistic success.

### Constraints

No account-management UI, free-form identity grants, or duplicated frontend permission
matrix pretending to be enforcement. Do not expose the account directory to users.

## Task 17 — Show shared attribution and clear revoked browser state

**Approach:** two-browser collaboration/revocation vertical slice, TDD.

### Requirements

Render author labels consistently for live/history/pending messages and job output.
Explain shared delete/rewind/close effects. On access-change/resync, clear inaccessible
state and select an accessible workspace or the empty state without replaying mutations.

### Acceptance criteria and concrete tests

- Alice/Bob submit identical/interleaved prompts; pending queues and live timelines
  show correct authors. Reload/reopen/fork/rewind retain them. Legacy messages show
  “Unknown user”; job messages show “Scheduled job: <job name>”. Labels render as text.
- Rewind of Alice's message into Bob's editor has no author until Bob submits it;
  the new message shows Bob. A same-workspace member can delete Alice's conversation.
- Delete/rewind confirmations explicitly affect all members; close explains releasing
  the shared runtime, not hiding a personal tab.
- Revoke Alice while a search preview/image/state fetch is pending: affected content,
  drafts, selection, previews, and object URLs clear; late completions cannot restore
  them. Bob still sees the shared run and Alice's admitted messages, even if actual
  SDK preparation or native queue insertion/consumption happens only after handoff
  and revocation. An unhanded pending server/socket command remains denied.
- Conservative resync settles pending UI work without duplicating prompts, jobs,
  deletes, forks, or rewinds; an allowed read can be explicitly refreshed.

### Steps

1. Add two-context Playwright tests backed by actual auth/attribution/revocation services.
2. Update `MessageTimeline`, pending composer views, search/history previews where
   applicable, and shared-action dialogs using the tagged author contract.
3. Implement targeted private-state eviction plus request/session/access epochs in
   the client state layer; coordinate WS and HTTP completions.
4. Test keyboard/accessibility behavior and existing streaming/image/reconnect layouts.

### Constraints

Do not guess authors client-side or fetch the account directory to label old messages.
Clearing UI is usability, not retroactive secrecy. No per-author ownership locks or
automatic resubmission of a shared mutation after an uncertain outcome.

## Task 18 — Prove adversarial isolation on the production stack

**Approach:** cross-boundary verification, not another service layer.

### Requirements

Exercise the integrated built server, real authenticated transports, native Pi storage,
disposable PostgreSQL/pgvector, and real isolated/managed-egress workers. Repeat existing
credential-path attacks after auth integration. Validate supported platform installation.

### Acceptance criteria and concrete tests

- An admin, two disjoint users, a same-workspace peer, and a zero-membership user run
  the complete route/command/event matrix against production startup. Canary workspace
  names, paths, transcript text, images, jobs, diagnostics, and author metadata do not
  leak into unauthorized frames/bodies or out-of-scope provider/worker inputs. Prompt
  provider/tool work admitted at handoff may begin after submitter revocation within
  its workspace/runtime scope; do not misclassify that permitted work as a leak.
- With real pgvector lexical/vector candidates, duplicate IDs and revoked cached
  cursors cannot cross scopes. Barrier-controlled reranking/final-HTTP races suppress
  stale results and scoped counts, not merely final visible excerpts.
- A logged-in ordinary user creates/prompts/aborts/reopens a real sandboxed runtime in
  both profiles. Sandbox unavailability and initial/replacement admission races deny
  safely; no unrestricted fallback. Own-workspace tools remain scoped for admins/jobs.
- Real HTTP image requests and real workers cannot retrieve synthetic credentials
  through direct/parent/symlink/global/relocated mount paths. Nearby safe data remains
  readable. Hash/cookie/CSRF canaries stay out of workers/model/reranker content.
- Repeated revoke/regrant, blocked buffers, logout/expiry, shared run continuation,
  queue attribution, runtime replacement, and shutdown release resources without
  cross-user delivery or author contamination. Prove before-handoff denial and
  after-handoff revocation during actual SDK preparation, later queue insertion and
  consumption: preserve native outcomes and frozen attribution, allow peer delivery,
  suppress stale requester ack/result/frame/image/search bytes. No SDK admission
  patch/private hook is required merely for revocation; attribution/fault-handling
  and the supported native/platform proofs below remain required.
- Native Argon2 install/hash/login and the application smoke path run on the supported
  Node 22 baseline on Linux x86_64, the only supported deployment architecture.
  ARM64 is out of scope and is not a release gate. Existing cross-architecture policy
  tests may remain as regression checks; they do not create a support commitment.

### Steps

1. Extend existing integration/browser/sandbox fixtures rather than duplicating them;
   use disposable databases/accounts and synthetic provider responses only.
2. Add the missing authenticated ordinary-user and real image-path cases to the real
   sandbox gate; execute the existing 16 credential-path attacks again.
3. Provision disposable pgvector for required search tests, capture reranker inputs,
   and run lexical/vector/count/cache and before-send race cases.
4. Record platform versions, discovered test counts, passed/failed/skipped scenarios,
   resource cleanup, and any unavailable environment as an explicit release blocker.
5. Triage known dependency advisories with a narrow reviewed remediation or documented
   release decision; do not smuggle a broad Pi upgrade into attribution verification.

### Constraints

Do not read production `.env`, accounts, databases, provider credentials, or sessions.
No paid inference or deployment. Required gates cannot be satisfied by skips, no-test
success, synthetic sandbox readiness, or a fake `forbidden` response.

## Task 19 — Document the breaking deployment and recovery procedure

**Approach:** executable operator walkthrough using disposable data.

### Requirements

Update `README.md`, `.env.example`, `deploy/`, `systemd/`, auth/sandbox/history/search
operations guidance, and examples to describe actual enforced behavior and migration.
Remove obsolete claims that all accepted clients are administrators.

### Acceptance criteria and concrete tests

- From a clean disposable installation, an operator can generate a hidden-prompt hash,
  create a valid restrictive-permission account file, configure origin/cookies, start,
  log in as admin, assign a sandboxed workspace, and verify disjoint-user denial.
- Missing configuration fails as documented; HTTPS proxy to HTTP backend yields Secure
  host-only cookies. Proxy examples preserve Host/Origin/cookies/WS, enforce mTLS for
  HTTP and WS, disable private-response caching, and isolate the backend listener.
- Backup/restore walkthrough includes SQLite, Pi/session directories, account JSON,
  and deployment config; excludes in-memory login sessions. Restored sessions require
  login. Rollback uses a compatible backup and protected deployment, not an exposed
  unauthenticated old binary on the upgraded database.
- Docs accurately explain stable IDs, exact username/password rules, restart-required
  account changes, 72-hour absolute expiry, per-device logout, and revocation limits:
  final check-and-Pi-handoff admits prompt work, not ack or SDK preparation completion;
  provider/queue work may start after revocation but stale requester bytes are withheld.
  Also explain shared destructive actions, job authors, unknown/crash-gap labels, and
  editable, unsigned metadata limitations.

### Steps

1. Draft required config and proxy changes alongside task 14; use placeholders that
   cannot accidentally serve as real credentials and never put plaintext in CLI args.
2. Document migrations/no default memberships and historical disclosure review before
   granting access; explain overlapping mounts/tools as deliberate residual grants.
3. Run documented setup and backup/recovery steps with synthetic data, checking actual
   cookies, WS upgrade, denied requests, helper non-echo behavior, and file permissions.
4. Update implementation status/release checklist to separate verified local behavior
   from target-host gates, platform limits, and accepted dependency risks.

### Constraints

Do not edit the real `.env` or propose anonymous fallback for convenience. Do not promise
historical redaction, signed attribution, distributed sessions, seamless old-schema
rollback, or containment of trusted admins/host operators.

## Task 20 — Run final gates and close the implementation checkpoint

**Approach:** release evidence and final simplification review.

### Requirements

Run the complete applicable release suite on the final tree, verify no legacy production
security bypass remains, and publish an acceptance-to-evidence map for design section 16.

### Acceptance criteria and concrete tests

- Typecheck, production build, unit, integration, browser, SDK smoke, native/helper,
  architecture-policy, and real sandbox gates pass. Required pgvector/authenticated
  scenarios and platform checks from task 18 are executed, not silently skipped.
- Static call-site review plus production request tests find no reachable raw browser
  search service, unguarded dispatcher, anonymous construction fallback, implicit
  broadcast audience, leaked parent receipt, or unguarded final application send.
- Each design acceptance item points to a concrete test/scenario and current result,
  including denial before handoff, allowed revocation during actual SDK preparation
  and queue insertion/consumption after handoff, authorized peer delivery, and stale
  requester suppression. Historical characterization is not complete adapter evidence;
  the superseded SDK admission-patch decision is not a release prerequisite.
  Missing environment/platform evidence is visible and blocks the corresponding
  release claim; old checkpoint counts are not copied forward as proof.
- Remaining changes are focused and readable; no dead parallel auth path, speculative
  framework, unnecessary dependency upgrade, or test-only production endpoint remains.

### Steps

1. Run the repository gates from a clean disposable environment:
   ```sh
   npm run typecheck
   npm run build
   npm run test:unit
   npm run test:integration
   npm run test:browser
   npm run test:sdk-smoke
   npm run test:native
   npm run test:native:architectures
   npm run test:sandbox-real
   git diff --check
   ```
   `npm run test:release-gates` combines the main gates, but its scripts currently
   permit no-test success. Check discovery/counts and required environment setup
   explicitly. Also run focused strict test typechecking and configured pgvector,
   target-platform, and opt-in resource-stress cases as required by release scope.
2. Re-run credential-path/ordinary-user runtime gates after any final worker, SDK,
   startup, mount, image, or authorization change; rerun affected browser race tests
   after client-state/protocol changes.
3. Audit production call sites and error/log output, trace each frame audience and
   each side-effect admission, and remove dead legacy integration branches. Confirm
   prompt final checks and synchronous handoff have no async gap, no later originating-
   session execution/consumption guards, and unchanged original delivery checks.
4. Finalize `checkpoint.md`, `docs/auth-implementation.md`, and the release evidence
   map with actual commands/results, remaining blockers, and operator rollout steps.

### Constraints

Do not mark a release ready on unit coverage alone. Do not hide required skips or
known failing gates behind aggregate success. A final docs/code change invalidating
earlier evidence must rerun the affected gate. Implementation work does not itself
authorize deployment or service restart.

## Definition of done

All tasks have their concrete acceptance evidence; production requires valid account
and origin configuration; every browser read/action/delivery is authenticated and
correctly scoped; prompts are admitted at the final original-authority check and
synchronous Pi handoff, not SDK preparation completion or native queue insertion;
revocation denies unhanded work and suppresses stale delivery without corrupting
admitted shared execution; exact user/job attribution survives native persistence
and branch operations; browser state respects role/session/access changes; and
operators can deploy, back up, and
recover using the verified documented procedure. No anonymous compatibility path remains.
