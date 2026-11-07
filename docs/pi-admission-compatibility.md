# Pinned Pi admission and attribution compatibility (Task 1)

**Current pin: Pi 1.5.0.** The investigation below records the original 1.2.0
characterization. It is retained as history, not a current version constraint.
The same native compatibility tests now run against 1.5.0; persistence-failure
expectations explicitly assert its new in-memory rollback rather than preserving
the old phantom-entry bug. See [Pi 1.5 upgrade](pi-1.5-upgrade.md). Admission policy
below is unchanged; the old implementation-status paragraphs are historical.

## Current decision: server handoff admits prompt work

The former SDK admission-hook blocker/remedy decision is **superseded** by the
approved policy in [design.md §9.4](../design.md#94-prompt-admission-at-server-handoff).
For `prompt.submit`, `prompt.steer`, and `prompt.followUp`, check genuine original
session/workspace/live-runtime/busy/job/fork-reservation authority after server-side
waits/validation, then synchronously invoke Pi with no async gap. Receipt, decoding,
dispatch admission, or waiting in a server/socket queue is not shared-work admission.
Freeze the server submission ID/author at handoff. Later SDK preparation, compaction,
extensions, queue insertion/consumption, and model/tool execution may proceed despite
revocation/logout/expiry/socket loss, without originating-session reauthorization.
Native queue insertion/provider calls after revocation are an accepted tradeoff, not
a security failure. Deny new unhanded work; retain native failures and explicit allowed
abort/clear/close/shutdown, ownership, busy-state and lifecycle rules.

No SDK patch/private admission hook is required merely for revocation. Original
requester delivery checks still suppress stale ack/result/frame/image/search bytes;
shared events authorize current recipients independently. Non-prompt boundaries are
unchanged. Tasks 2–3 remain unimplemented: the executable investigation proves exact
message-object → canonical entry-ID correlation probes, not the whole fault-safe
production adapter, durable attribution/publication, or handoff-race integration.
No production adapter, SDK upgrade, installed modification, or runtime/auth integration
is included here. The original sequence/fault evidence below remains valid; the old
blocking remedy section is retained as historical analysis, not a current mandate.

## Original investigation: reproduction and isolation

Commands, versions, and passing counts here are historical characterization evidence;
no test suite was rerun for this docs-only policy update.

Pinned package: `@earendil-works/pi-coding-agent@1.2.0` (asserted against the
installed manifest). Local execution used Node 24.20.0.

```sh
npm run test:sdk-smoke
npx tsc --noEmit --allowJs --checkJs --strict \
  --module NodeNext --moduleResolution NodeNext --target ES2023 \
  --skipLibCheck tests/smoke/pi-sdk.test.mjs tests/smoke/pi-admission.test.mjs
```

The smoke gate includes `pi-admission.test.mjs`: 20 new characterization tests plus
the 2 existing SDK persistence tests, 22 total. All tests use disposable actual
session JSONL, in-memory credential/settings stores, a locally registered faux
provider and explicit async barriers. Provider factories inspect the actual
`TranscriptContext`. CLI export runs the actual bundled CLI with disposable HOME,
agent config, session file, output, and `PI_OFFLINE=1`. No paid inference, production
accounts, credentials, environment files, databases, or sessions are used.

The instrumentation wraps method instances in tests; it neither patches installed
files nor demonstrates a supported production adapter API. `identityProbe` is an
identity tracer, not an author store or authorization implementation.

## Native sequence and precise linearization points

Observed ordinary input, with no automatic compaction or extension side effects:

```text
await input handler (barrier)
  input returns
  model/auth validation
  _startRun marks busy
  await _prepareRun
    automatic compaction if needed
    await before_agent_start
    await ordinary image normalization
    construct exact user message object; apply prompt/tool loadout
  preflightResult("started")
  core agent.prompt(exact message array)
  agent_start
  message_start(user)
  message_end(user) public listeners
  SessionManager.appendMessage(the identical user object) -> canonical entry ID
  provider request
```

System transcript events can precede the user events. In a fresh persistent session,
the user `message_end` callback sees no session file; the subsequent synchronous
append flushes header, setup/system entries, and user entry. Browser publication
must therefore be held until successful persistence and attribution; merely
subscribing to `message_end` is not that boundary.

Observed streaming input (`prompt(..., {streamingBehavior})`, or direct
`steer`/`followUp`):

```text
await input processing; expand input
session _steeringMessages/_followUpMessages.push(text)
queue_update (strings only)
construct exact user message object
core agent.steer(object) / agent.followUp(object)
preflightResult("queued")              # prompt API only
... later, core consumes that same object ...
message_start / message_end / canonical append
```

The **native core insertion** is the SDK's core-queue insertion point, **not** the
application's earlier admission at final check-and-handoff. The
session's externally observable pending queue has already changed before it. A
wrapper rejecting `agent.steer` stops core insertion but leaves a ghost session
queue and has already emitted `queue_update`. Wrapping the result callback is later
still: throwing from `preflightResult("queued")` rejects the call, yet the queue
item remains and is consumed/persisted. Under the former policy, this led to a
requirement for a synchronous guard before **both** mutations after preprocessing.
That late authorization requirement is superseded: these are now admitted Pi work;
`preflightResult` still cannot serve as an authorization veto or durable-success proof.

For ordinary input, `preflightResult("started")` precedes the user append but is
**not** before all protected actions. Tests prove both an extension's actual native
custom append and a real automatic-compaction faux-provider dispatch can precede
it. The compaction fixture uses actual native history, accounting, compaction and
provider flow, not a mocked compaction decision.

`preflightResult` values are **strings**: `"started" | "queued" | "handled"`, not
booleans. A handled extension input creates no user message and performs no model
request. Auth/preflight rejection may reject the promise **without invoking the
callback at all**. An extension `input` handler throwing is caught/reported by Pi,
then processing continues; throwing there is not a reliable authorization veto.
Returning `{ action: "handled" }` does stop that input, but is not a post-image /
pre-side-effect admission API. Extension slash commands run even before `input`
when prompt expansion is enabled.

### Known shared-source follow-up (not edited by this task)

`src/server/conversation-registry.ts` currently uses a truthiness test on the
`preflightResult` argument and describes it as an exactly-once callback. All three
string dispositions are truthy. Tasks 2–3 must use an exhaustive disposition switch
and a separate adapter-owned admission/persistence result; `handled` cannot stand
in for an attributed user submission and prompt resolution cannot stand in for a
successful metadata append. Do not fix this by pretending the callback is boolean.

## Exact identity and overtaking

The public `session.agent.prompt`, `agent.steer`, and `agent.followUp` receive the
actual objects that later reach `session.sessionManager.appendMessage`. A test-only
`AsyncLocalStorage` submission token and `WeakMap<AgentMessage, token>` record that
identity without adding any properties to model messages. The canonical append
returns its persisted entry ID. These identities are checked by reference, not by
text, timestamp, queue position/length, or a latest-author variable.

Tests submit `same` as A's follow-up and B's steering during controlled provider IO.
The canonical user entries are root, **B, A**; each entry is exactly the object
captured under its own token. IDs survive `SessionManager.open`. Ordinary and
image-only ordinary/steer/follow-up objects also survive unchanged through canonical
append. Native persistence reload creates new JS objects, so an in-memory WeakMap
alone is not durable attribution; the future adapter must write native custom rows
using the returned entry ID and server submission ID.

This proves a small **correlation** technique, not admission or fault-safe publication.
A shipped adapter must own the complete submission lifecycle, reject ambiguous or
unassociated app submissions, scope tokens to genuine detached admitted commands,
retain separate pending identities, and release state on consumption/clear/abort /
replacement. Neither the native string-only UI queue nor text equality is adequate.

## Cancellation, images and faults

- `clearQueue()` clears both core queues and returns string-only session queue
  labels. Cleared A is never appended; identical B has a different object and ID.
- `abort()` is **not** `clearQueue()`. With provider IO blocked, abort leaves an
  unconsumed follow-up in both the native core queue and session pending view.
  Explicit clear is required if the application intends to abandon pending inputs.
- Aborting during async `before_agent_start` waits for completion but still persists
  the prepared initial user message; no provider call occurs. It is not a substitute
  for rejecting an unadmitted prompt.
- Runtime replacement creates a new session/core with empty queues. A queued old A
  cannot become a same-text new B; adapter state/subscriptions must likewise be
  retired per runtime, not attached to a global author slot.
- Image-only queued input is consumed by the core but leaves the native session's
  empty-text pending label behind (`pendingMessageCount === 1`). The native cleanup
  matches non-empty message text. Author/pending serialization must use exact
  identities, and terminal cleanup must not trust this native pending count alone.
- Ordinary malformed images are dropped and converted into model-visible explanatory
  text by Pi; queued malformed images bypass that normalization and reach native
  history as supplied. Application image validation must fail closed consistently;
  do not assume Pi rejects malformed input on either path.
- A real first-append filesystem collision fails **after** user `message_end`, before
  any provider call. The in-memory tree already contains the user entry even though
  persistence failed. This is not permission to publish an attributed success.
- The metadata-fault fixture succeeds at the user append, then makes the next actual
  filesystem append fail with a directory at the file path. Pi catches the thrown
  persistence error as an assistant error and the overall `prompt()` **resolves**.
  The user is durable, metadata is not; the in-memory tree misleadingly contains the
  failed custom row. Application success needs an explicit adapter-owned fault
  result and successful native IO. Reconstruct/discard a dirty manager; do not trust
  its in-memory custom row as durable. A later identical input has a distinct object
  and ID even after this fault (characterization, not endorsement of runtime reuse).
- Separate native appends cannot eliminate the crash gap. Reloaded user messages
  without validated exact-ID metadata must be `unknown`; never infer adjacent authors.

## Native metadata, reload, CLI and forks

`SessionManager.appendCustomEntry(customType, data)` produces a native `type: custom`
row that survives persistence/reload and the supported bundled CLI `--export` path.
Actual provider request content excludes a distinctive metadata canary entirely.
By contrast, `sendCustomMessage` produces a `custom_message` that **is** converted
into model-visible context, even with `display: false`. Attribution belongs only in
native custom entries, never model-visible custom messages.

The real `runtime.fork(targetUserId, {position: "at"})` retains the target's exact
entry ID, but omits an attribution custom row lying after that user on the source
branch. Tests inspect the new JSONL bytes, not just an in-memory projection. A native
`appendCustomEntry` in the fork re-materializes the validated metadata and reloads;
source bytes remain unchanged. Task 4 must compute valid source associations before
fork, re-materialize only retained targets, and finish before registration/publication.
This test does not implement the bounded metadata validator or branch author map.

## Historical compatibility remedy (superseded admission-hook proposal)

The following numbered proposal records the original late-admission policy, **not a
current requirement or approval blocker**. Its SDK-internal authorization guards and
preparation reordering are unnecessary merely for revocation under handoff admission.
Exact identity, durable metadata-before-attributed-publication, explicit persistence
failure handling, cleanup, dirty-runtime recovery, and image/pending semantics remain
required implementation concerns; crash-gap unknown and fork re-materialization remain
unchanged. No complete adapter integration is claimed by the characterization probes.

Original proposal: keep Pi 1.2.0/native JSONL and existing append APIs; reuse proven
correlation wrappers and add a synchronous fail-closed SDK-internal admission hook:

1. Separate non-action input/image preparation from protected compaction/extension
   execution and queue mutation. For ordinary input, a final original-receipt check
   must be after all awaited application/SDK image and input preflight and before
   compaction/provider work, user append or shared event publication. Existing Pi
   order (compaction and `before_agent_start` before image normalization) means simply
   adding a hook next to `onStarted` does **not** satisfy this. Extension-command and
   side-effecting extension-preflight semantics must be explicitly covered, not
   silently dropped or claimed protected by a later check.
2. Invoke the same synchronous guard before `_queueSteer`/`_queueFollowUp` mutate the
   session queues, carrying the exact prepared message object/token through core
   insertion. Throwing must reject before any pending update or core enqueue. There
   must be no intervening await between successful guard and insertion.
3. Capture exact message identity at insertion/preparation and canonical entry ID on
   successful native append. Persist required custom metadata before publishing an
   attributed user event. Surface attribution/persistence failures through an
   adapter-owned result even where core Pi converts throws to assistant errors.
4. Keep explicit cancellation/clear/replacement cleanup, repair image-only pending
   serialization, and rebuild/discard on native IO faults. These are adapter concerns,
   not a request for an SDK redesign or new database writer.

The ordering, identity, ghost-queue and failure remedies above are grounded in the
passing probes. **No modified SDK implementation or production shim satisfying this
whole contract has been proven here.** The original decision to authorize a maintained
compatibility patch/private adapter or stop tasks 2–3 is superseded, not pending.
Merely adding a native metadata row still does not prove attribution: tasks 2–3 must
integrate correlation/failure handling and TDD before-handoff denial plus revocation
during actual SDK preparation and later queue insertion/consumption, with authorized
peer delivery and stale requester suppression. The policy change is not runtime work.

## Source inspected (installed 1.2.0, read-only)

- `dist/core/agent-session.js`: `prompt`, `_runInputHandlers`, `_startRun`,
  `_prepareRun`, `_queueSteer`, `_queueFollowUp`, `_handleAgentEvent`, `clearQueue`,
  `abort`, `_checkCompaction` and `dispose`, and corresponding declarations.
- `dist/core/session-manager.js`: `_appendEntry`, `_persist`, `appendMessage`,
  `appendCustomEntry`, `createBranchedSession`; exported native parser declarations.
- `dist/core/agent-session-runtime.js`: real fork and replacement paths.
- `dist/core/extensions/runner.js`: input error handling; resource/service/faux
  declarations; `pi-agent-core` prompt/queue/event loop implementation.
- `dist/main.js` / `dist/core/export-html/index.js`: supported offline export parsing.

No HTTP/WS authentication, RBAC integration, real sandbox, browser, paid-model,
full-release, production restart/deployment, or patched-SDK acceptance is claimed.
