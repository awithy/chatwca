# Authentication implementation progress

## Current consolidation — implementation mounted; rollout NOT APPROVED

**Pi upgrade (2026-11-07):** agent and pi-ai are **1.5.0**, with no application
overrides and audit **0**. The old bundled-artifact blocker is remediated upstream
and checked in the actual packaged CLI/RPC runtime. Fresh installation/build, unit
**2496**/integration**292**, both built profiles, smoke**28**, strict**79 TS +3 JS**,
browser/native and full built operator gates pass. See [Pi upgrade](pi-1.5-upgrade.md)
for the raw-argument coercion guard, stronger failed-append expectations and retained
initial upgrade failures. The earlier installation/count provenance below describes
the pre-update auth baseline, not identical dependency bytes. This follow-up does
not grant release approval; bounded built variants and target-host sign-off remain.

Supported deployment scope is **Linux x86_64 only**. ARM64 is not supported and is
not a release gate; historical ARM64-gate statements below are superseded. Existing
cross-architecture policy tests do not create a support commitment.

The increments below are **historical snapshots**, not current deployment approval.
Their statements that production is unmounted/unauthenticated, or that SDK admission
patch approval blocks implementation, are superseded by this section and
[checkpoint.md](../checkpoint.md). Preserve their characterization/evidence history;
do not treat old test counts or unmounted prerequisites as current acceptance.

The current batch mounts mandatory account/origin startup, a shared authorization
graph, authenticated HTTP/WS, exhaustive guarded dispatch, role projections, explicit
outbound audiences, guarded image/search routes, revocation/resync, user/job native
attribution, and browser auth/RBAC/author slices. Genuine request authority is checked
at the final synchronous Pi handoff; no originating-session checks enter admitted SDK
preparation/native queues. Stale requester delivery remains checked independently;
accepted native work is not authorization to deliver bytes after revocation.

A fresh offline Node22.22.1 installation, native Argon2/login tests, clean production
build and actual production-built disposable process have been exercised successfully.
The independent complete real nginx-mTLS/sandbox/account/membership/backup/restore/v9
migration walkthrough passes. This establishes useful integrated local boundaries,
not the full release matrix. The first complete isolated release-suite attempt had
actual unit/integration/browser/typecheck failures, retained as evidence. Transport,
real-pgvector search and native lifecycle migrations now pass genuine authenticated
boundaries with strict touched-test checks. The credential-replacement terminal-error
and exact native queue-publication regressions were found, repaired by their runtime
owners and independently reverified without weakening the failing assertions.

New source-startup ordinary-user cases run actual tools, abort/replacement/reopen,
workspace and native tool-produced images, credential-path denial and completed-worker-
read→HTTP revoke/regrant/logout barriers in BOTH isolated/managed-egress profiles. The
expanded explicit real sandbox+resource-stress gate independently passes **44 tests /
8 files / zero skips on Node22**. Final test-only follow-up independently passes full
unit **2490/127 files**, integration **283/33 files**, configured typecheck and explicit
strict **all78 touched TS tests/configs**, with zero skips/diagnostics. Integration enables
real disposable pgvector, sandbox/resource gates AND the new built-matrix opt-in.
Prior unchanged production-byte gates remain valid: fresh offline Node22 install/clean
build, combined browser **89/91** (both conditional history cases run in alternate mode),
dedicated auth **18**, SDK **22**, native **12**, architecture-policy **1**, hidden helper
**4**, both strict SDK JS tests and entire actual built Node22 operator walkthrough.
Only3 new TS test/fixture files were copied to the safe settled snapshot; every prior
non-Markdown source/test/config byte independently matches both trees. Original failed
gates/legacy fixture repairs are retained; no source change invalidates prior gates.

The missing finite Task18 **built** matrix is now locally verified, not merely smoke:
**27/27 isolated +27/27 managed-egress**, independently rerun on Node22 with genuine
compiled production startup, Argon2 HTTP/WS, native SQLite/Pi, workers and pgvector.
Each of5 principals executes all27 commands (135 unique pairs/profile); all HTTP
families, emitted audiences, provider/worker canaries, native same-text queues and
before/after-handoff/SQL/worker-image revocation cases pass. The new native preparation
follow-up independently passes **13/13**, including actual automatic compaction BOTH
profiles, native admin extension/image/queue awaits across logout/expiry/socket loss,
handled/thrown/structured failure semantics and native historical author reopen after
reconstructing renamed/removed account directories. These cases are also in full unit.

**Release is not approved:** the Pi1.2.0 graph/bundle blocker is now remediated
through the explicitly authorized Pi1.5.0 upgrade, not a risk waiver. ARM64 is out
of scope. Local finite matrix acceptance is closed, not blanket Task18/20 approval.
Built compaction/unrestricted extensions/native-fault injection, admin/job agent-history
tool invocation, full global/relocated aliases and effective profile-switch/replacement
races remain source/native evidence rather than new built proof. Not every preparation×
session/device×platform combination, internal image-decoder barrier or full-process
historical-author account-change browser scenario was exercised. Actual graph/native
reconstruction is stronger than a serializer-only historical-label assertion, but is not
that browser/process scenario. **Do not deploy or expose this revision to multiple users.**

Current task status, exact counts, preparation failures/reruns, integrated-versus-
standalone limits and open acceptance are in [checkpoint.md](../checkpoint.md) and
[auth-release-evidence.md](auth-release-evidence.md). Operator instructions and their
explicit rollout/recovery limits are in [auth-operations.md](auth-operations.md).
No production config/data/session access, paid inference, deployment/service restart,
manual installed-file patch or git reset/staging/commit was performed. The current
follow-up explicitly upgrades the SDK; older increments retain their original scope.

## Increment 1: account, password, configuration, and session primitives

**This is not yet an authenticated application.** Login/session/authorization services
are not wired into production startup, HTTP, WebSockets, tools, or the browser. Path protection
is now integrated when `CHATWCA_USERS_FILE` is configured, but this does **not** require
login or enable RBAC. Existing deployment warnings still apply. Do not expose this
intermediate implementation as a multi-user service.

Implemented under `src/server/auth/`:

- `accounts.ts`: bounded file loading, canonical and configured file paths, strict
  version-1 account validation, unique case-sensitive IDs/usernames, required admin,
  immutable safe account projections, and private password-hash storage. Parser and
  validation errors do not include account values or underlying parser diagnostics.
- `passwords.ts`: pinned `argon2@0.45.2`, cryptographic 16-byte salts, strict PHC
  validation, and exact UTF-8 password handling without trimming or normalization.
  Invalid Unicode (unpaired UTF-16 surrogates) is rejected rather than silently
  converted to replacement characters.
- `login.ts`: equivalent supported-profile dummy verification for unknown usernames,
  at most two concurrent native verifications, no pending verification queue, a
  global limit of 20 attempts/minute, bounded attempt-key storage, and temporary
  per-key exponential backoff (1–60 seconds). Source/forwarding headers are not used.
- `config.ts`: required users-file and canonical public-origin parsing; HTTPS always
  requires Secure cookies. HTTP is limited to explicit localhost, `127.0.0.1`, or
  `[::1]` development origins. No trust-proxy inference or anonymous mode exists.
- `sessions.ts`: random opaque bearer tokens, digest-only lookup storage, independent
  CSRF material, 72-hour absolute expiry, browser-token rotation, token-local logout,
  bounded session counts, idle-expiry scheduling, and revocation subscriptions for
  future transport integration. Restart loses all sessions. Membership is deliberately
  not cached in session records.

### Local password helper

After a full `npm ci` (including development dependencies), run:

```sh
npm run --silent auth:hash
```

The helper requires an interactive terminal, reads a hidden password and confirmation,
then prints only the PHC hash to stdout (prompts go to stderr). It refuses plaintext
arguments and piped input. Treat the generated hash as credential material; do not
commit account files or keep them in workspaces, served assets, or tool-readable paths.
Passwords must contain 1–1024 UTF-8 bytes. Spaces and Unicode normalization differences
are significant.

The initial supported profile is deliberately **exactly Argon2id v19, 64 MiB, three
iterations, parallelism one, a 16-byte salt, and a 32-byte digest**. Other PHC profiles
are rejected before native verification, including excessive resource parameters.
This also keeps dummy and real verification costs aligned. A future profile change
must update validation, helper output, dummy-work policy, and tests together; benchmark
on the deployment host before changing it.

Account IDs and usernames match `[A-Za-z0-9][A-Za-z0-9_.-]{0,63}` exactly, are
case-sensitive, and cannot have whitespace. IDs must not be reused for another person.
The JSON shape is the one in `design.md`, section 6; placeholder hashes are invalid.
Accounts are immutable within a running directory; eventual startup integration will
require a restart for account changes. The application never writes the account file.

Argon2 is a native dependency. Its hash/verify path has been exercised on this Linux
x64 host with Node 24.20.0. Production installation and smoke testing on the supported
Node 22 baseline and arm64 remain release gates; do not assume they were verified by
these unit tests. Three serial baseline verifications averaged approximately 128 ms
on this host (an observation, not a deployment performance guarantee).
Environments enforcing npm install-script approvals must approve
Argon2's build/loader script. Keep existing native-dependency requirements as well.

### Verification

Focused tests: `npx vitest run tests/unit/auth-*.test.ts`.

Coverage includes malformed configs/PHC strings, duplicate identities, safe projections,
file bounds and symlink resolution, exact password handling, real native hashing and
login, dummy verification, admission/backoff/concurrency limits, noninteractive helper
refusal, independent device sessions, rotation, logout, idle expiry, and restart loss.
Manual pseudo-terminal smoke checks also exercised hidden password/confirmation entry
and Ctrl-C cancellation; neither echoed the submitted test password.

The dependency audit currently reports advisories in existing non-Argon2 dependency
chains (including the pinned Pi SDK). These are separate release risks, not fixed by
this increment; no broad SDK upgrade was attempted.

## Increment 2: membership storage and profile invariants

`src/server/database.ts` now initializes schema **v10**, migrating v9 (and earlier
supported versions) to an empty `workspace_memberships` table. Its composite primary
key prevents duplicate grants, its user-first index supports assignment lookup, and
workspace deletion cascades. Migration failure rolls back this step without advancing
the schema version. Older binaries reject v10; rollback requires a compatible backup.

`src/server/membership-repository.ts` provides:

- Bounded, exact-ID membership replacement, validating every account and rejecting
  admins, unknown IDs, duplicates, and assignments to a stored unrestricted profile
  before modifying any rows. Replacement is atomic even on a native database fault.
- Current-directory checks on membership lookups: removed accounts and admins do not
  acquire authority from stale rows. Startup integration must explicitly call
  `reconcileAccounts()` before traffic to remove those rows permanently. Renaming a
  stable account ID preserves its assignment.
- Immutable, sorted assignment lists and explicit user-to-workspace lookup. These
  are persisted assignments, **not authorization decisions**: effective sandbox
  policy, sandbox readiness/runtime admission, session validity, and trusted object
  ownership still require the future authorization service.
- Post-commit workspace invalidations shared by repository instances on the same
  process-wide SQLite connection. Unsubscribe is idempotent; a throwing listener
  cannot block other listeners. Consumers must re-read current access, not cache
  a permission from an event. Raw SQL/out-of-process writers are not supported
  notification producers.

SQLite write transactions and triggers serialize the stored profile/assignment
invariant, including across connections: unrestricted workspaces cannot acquire
members, and a workspace with members cannot switch to unrestricted. The existing
workspace repository rejects such a downgrade before any settings change, and its
successful deletion emits a post-cascade invalidation. Existing runtime busy checks
remain unchanged.

Membership replacement, reconciliation, and workspace deletion require a top-level
commit boundary; wrapping them in an outer transaction is rejected before mutation
so an eventual outer rollback cannot leave subscribers with a false notification.
No membership commands, startup reconciliation, or UI controls are wired yet. The
schema migration is active through normal database initialization; it grants no
memberships and does not enable authentication.

Focused checks:

```sh
npx vitest run tests/unit/database.test.ts tests/unit/membership-repository.test.ts tests/unit/workspace-repository.test.ts
```

Coverage includes persistence/reopen, strict validation, database-fault rollback,
account reconciliation, cascade/invalidation ordering, nested-transaction rejection,
stored-profile guards, and contending SQLite connections.

## Increment 3: server-owned authorization helpers

`src/server/auth/authorization.ts` adds a policy service, **not yet wired into any
production request or delivery path**:

- Resolves principals from an active server session handle and the startup account
  directory; raw bearer tokens or client-supplied principal objects are not inputs.
  Admin-only operations have an explicit check. Missing sessions never imply admin.
- Requires current membership, usable effective sandboxed policy, and an explicit
  server-owned sandbox-readiness source for ordinary-user workspace access. Admins
  retain global access without membership; runtime availability rules still apply.
- Issues immutable server-only access receipts with no workspace configuration
  projection. `recheck()` validates the active session, current membership/policy,
  and receipt identity immediately before a side effect or final delivery. Copies,
  serialized objects, and receipts from another service are not capabilities.
- Tracks a conservative, process-wide membership generation through post-commit
  notifications. A revoke/regrant cannot revive an old user receipt. Unrelated
  membership changes may require a user request to retry; no-op replacements do not.
  Policy fingerprints also reject changed settings even with equal timestamps.
- Resolves live conversation ownership from the registry and rejects mismatched
  workspace/conversation pairs before history IO. Persisted IDs require an explicit
  authorized workspace and fresh `SessionHistory.resolve()` canonical allow-set;
  cached snapshots are never ownership authority. Close/open identity races require
  fresh admission. Rechecks follow asynchronous history resolution.
- Performs fresh filesystem/runtime-policy admission and rechecks after its IO.
  This does **not** replace registry busy/job-owner checks or successful sandbox
  worker construction: callers must still fail closed on worker startup/failure.
- Provides admin membership replacement with effective sandbox/readiness and async
  admission checks before the repository's synchronous atomic mutation. Clearing
  assignments remains possible during outages. Session/policy changes during
  admission prevent mutation. The repository and SQLite triggers retain final
  stored-profile invariants.

New shared error codes are `authentication_required`, `forbidden`, and
`access_changed`, with client-safe messages. Future HTTP wiring must map these to
appropriate statuses and retain generic not-found responses for inaccessible objects.

Focused tests:

```sh
npx vitest run tests/unit/auth-authorization.test.ts
```

These tests use real membership/workspace repositories and scoped history resolution,
with controlled admission/read delays. They cover disjoint memberships, unavailable
sandboxes, untrusted identities, effective-policy checks, stale/forged receipts,
revoke/regrant, expiry/logout, trusted object pairing, cached-history rejection,
profile-switch races, and membership admission/rollback. Outbound queues, transport
subscriptions, automatic browser state clearing, and generation-aware search still
need integration; creating a receipt does not enforce those boundaries by itself.

## Increment 4: authentication-file path protection

`src/server/auth/protected-paths.ts` adds a parent-only path authority with no account
records or credential bytes. It protects the configured filename, canonical target,
and canonical-parent directory entry of a file symlink. Exact paths, containing
parents, descendants, and symlink aliases are rejected as grants. Errors omit paths
and filesystem diagnostics. Returned path arrays are frozen; the authority serializes
to an empty object.

During this intermediate rollout, `loadConfig()` creates this authority **only when
`CHATWCA_USERS_FILE` is configured**. The file must exist and be regular; this step does
not parse account JSON, require a public origin, or enable authentication. Required
account/config loading must still replace this optional rollout behavior before the
application is exposed to multiple users. No anonymous-admin authorization fallback
was added.

Integration now covers:

- Global read-only mounts and implicit `/usr`/managed CA host binds, with unsafe
  exposure rejected before database construction and listener binding. Disabled
  sandbox mounts remain inert. Workspace-root allowlists alone are not mounts;
  actual registered roots/mounts receive the repository checks below.
- Workspace create/update/effective-policy and runtime admission, for both profiles.
  Persisted overlaps become unusable; history admission also rejects them. Fresh
  checks after asynchronous sandbox walks reject auth-path identity changes.
- Startup and per-worker hidden-path probes, plus parent-only admission before and
  after initial/replacement worker construction. A failed post-start check closes
  the new worker before making it available. No credentials or auth records enter
  worker payloads; only hidden path names enter the existing probe handshake.
- Network-helper protected paths and trusted-hook admission, including revalidation
  on subsequent hook configuration/run checks.
- HTTP workspace images: parent reads reject protected paths and canonical aliases,
  use bounded descriptor reads with final-symlink refusal and inode checks, and
  recheck after IO. Sandboxed image paths still go only to the worker; parent auth
  identity checks happen before and after worker IO. Production protects ChatWCA
  data, Pi state and trusted-hook roots as well as the account file.
- Public static assets: reject credential-containing served roots and deny direct,
  encoded and directory-symlink aliases, including an aliased SPA fallback index.

Atomic replacement at the same canonical filename is allowed; changing a configured
alias/ancestor identity or deleting the file fails subsequent path admissions closed
until restored/restarted. Accounts still require restart when loaded in a future
increment. These checks do not contain a malicious host/operator or redact historical
credential disclosures. Keep credentials in a dedicated operator-controlled directory
outside repositories, served roots, and mounted runtime trees.

Verification: 25 additional unit tests across path/repository, real-HTTP static,
workspace-image and startup wiring cases. The full unit suite passes (93 files,
1,597 tests), as do normal typechecking, server build, and the four targeted existing
transport/startup integration files (14 tests). New standalone path/static tests and
the touched startup test pass an additional strict NodeNext typecheck. An attempted
strict check of the older `conversation-registry.test.ts` fixture also reports its
pre-existing missing runtime-policy fields and obsolete boolean preflight calls;
those unrelated fixture migrations were not folded into this increment. New image
cases pass at runtime. Real-sandbox attack tests, browser/SDK/native suites, Node 22
and arm64 remain release gates, not verified by these unit checks.

## Increment 5: standalone HTTP/WebSocket authentication boundary

`src/server/auth/transport.ts` adds `AuthTransport`, with closed wire schemas in
`src/shared/auth.ts`. **It is exercised by real HTTP/WebSocket tests but is not mounted
by `index.ts`.** Authentication alone would leave existing commands, broadcasts,
images, search, and config projections unsafe for ordinary users. Production behavior
therefore remains unchanged; this increment is not an authenticated multi-user release.

When explicitly constructed with validated config, accounts, a verifier, sessions,
and a readiness callback, the boundary provides:

- Minimal public health (`{ ready }`), login, session, logout, and admin-only safe account
  directory routes. The router mounts at `/api` before every protected route/parser;
  only health and login bypass session admission. Unknown API paths and verbs also
  pass through session admission. Mount `errors` after protected routes too, for
  sanitized post-IO admission errors. Static login assets remain separately public.
- Exact configured public Origin for login, HTTP mutations, and WebSocket upgrades,
  plus preserved browser-facing Host checks; neither forwarded metadata nor identity
  headers are trusted. Missing mutation/upgrade Origin is rejected. Reads may omit
  Origin but cannot supply a different one. No permissive CORS is enabled.
- Host-only HttpOnly, SameSite=Strict, Path=/ cookies with 72-hour Max-Age/Expires.
  Secure deployments use `__Host-chatwca_session`; explicitly configured local HTTP
  development uses `chatwca_session`. The backend socket scheme does not choose flags.
- Bounded 8 KiB login JSON, no decompression, strict content-type checks, exact input
  fields, generic invalid-credentials responses, sanitized parser/native errors,
  and `Retry-After` for verifier admission/capacity failures. Auth responses are
  `no-store`; bearer tokens are never returned in JSON. Session JSON intentionally returns
  per-session CSRF material, not the server digest handle or account hashes.
- Per-session CSRF header checks using constant-time comparison for HTTP mutations.
  Empty operations need no Content-Type; supplied types or mutation bodies must be
  JSON. Downstream routes still own their size/schema bounds and workspace RBAC.
- Cookie-only session lookup, rejecting duplicate/malformed/oversized auth cookies.
  Query tokens, Authorization bearer headers, and client-selected identity/role
  headers do not authenticate a request. Successful login rotates the browser's old
  token across accounts; failed login does not revoke it. A disconnected or no-longer
  ready login response does not create a session after password verification.
- Private WeakMap associations for admitted requests/sockets. Recheck helpers reject
  copied/unadmitted objects and call the session service again after asynchronous
  waits and before final delivery. These are session checks, not workspace grants.
- Cookie-authenticated `/ws` admission and a second session-view identity check at
  binding. Logout, rotation, shutdown, and scheduled absolute expiry close associated
  sockets (4401), with a one-second forced-termination bound for uncooperative peers.
  Other device sessions remain independent. Socket maps are cleared immediately on
  revocation; queued commands and outbound queues must call the recheck helper.

The caller must own session disposal, check workspace authorization independently,
map upgrade rejection to a minimal HTTP error, and suppress in-flight HTTP responses
and queued outbound delivery after rechecks fail. Mounting this router does not add
RBAC, filter broadcasts, or scope search. No optional/absent-service admin fallback
exists in this component, and no test-only route was added to the production server.

Verification: **30 additional tests** in `tests/unit/auth-transport.test.ts`, including
real native verification, real HTTP/WS cookie/origin/CSRF rejection, same-token tabs vs
independent devices, rotation/logout/idle expiry/shutdown, revoke-before-bind and
in-flight response suppression, disconnected login and readiness races, safe projections,
strict bodies, downstream error sanitization, and credential-header spoofing.
Full unit suite: **94 files, 1,627 tests**.
Normal typecheck, server build, strict focused test typecheck, and the four existing
targeted startup/transport integration files (14 tests) pass. Full browser/SDK/native/
real-sandbox release gates were not run and remain required.

## Increment 6: workspace-bound agent history tools

This completes a bounded package-4 prerequisite without enabling partially enforced
multi-user traffic. `src/server/search/workspace-service.ts` adds a parent-owned
`WorkspaceConversationHistory` adapter with a required immutable runtime workspace ID.
Both history-tool factories require this adapter; `PiRuntimeFactory` constructs it
from the captured runtime policy, including unrestricted/admin/job runtimes and
SDK reconstruction. No submitting account selects scope.

- Omitted search scope defaults to the conversation's own workspace, never all
  registrations. Another workspace ID is rejected before cache retrieval or provider
  reranking. Read/focus/cursor continuation must use that same workspace.
- Closed service-boundary validation rejects injected scope arrays/identity fields;
  response identity is checked before dialogue leaves the adapter. Existing query
  retrieval already filters both channels by workspace ID and source revision.
- Tool freshness discloses service lifecycle availability only. Global indexing
  timestamps, errors, progress, and counts are not workspace-scoped and are withheld.
  `indexing: false`, `lastSucceededAt: null`, `errorCode: null`, and `errorCount: 0`
  mean no corpus diagnostics are reported, not that the workspace is fully indexed.
- Output budgets, exact pagination, safe errors, cancellation, reranking opt-out and
  failure isolation remain unchanged. Strict prompts and browser disclosures now
  describe own-workspace history and existing parent/provider execution.

This is integrated into agent tools, **not browser search authorization**. HTTP/WS
admission, commands, config/images, broadcasts and browser search/status still have
the original single-user trust model. Membership/session-sensitive browser search
scopes and pre-rerank/final-delivery rechecks remain required. Global indexing is
unchanged; this adapter is not a membership grant or a filesystem privacy guarantee.

Verification:

- **13 additional unit tests**, including two disjoint retrieval/reranking scopes,
  foreign valid cursors, required/invalid IDs, metadata redaction and response mismatch.
  Full unit suite: **95 files, 1,640 tests passed**.
- Actual pinned-Pi tests cover own-scope defaults, forged scopes and fork preservation
  in unrestricted, isolated and managed-egress configurations. Six targeted integration
  files pass (**54 tests**).
- Real Bubblewrap history tests pass in isolated and managed-egress modes (**2 tests**),
  with synthetic cache/model responses and actual worker isolation. These are not
  the still-outstanding adversarial auth-file path tests.
- Focused history Playwright cases pass in optional-outage and disabled fixtures
  (**4 cases total**); typecheck, server/web builds and strict focused test typecheck
  pass. Web build retains its existing chunk-size warning.
- Full integration/browser/SDK/native/sandbox suites, PostgreSQL integration, Node 22
  baseline and arm64 were not run. No deployment/service restart was performed.

## Increment 7: real-sandbox credential-path verification

`tests/integration/sandbox-auth-paths.test.ts` adds **16 adversarial tests** to
`npm run test:sandbox-real`, covering both isolated and managed-egress policies.
These use disposable synthetic account files, the real workspace repository, pinned
Pi runtime, Bubblewrap workers, and managed network helper. Only model responses
are synthetic; no production credentials, database, or provider are accessed.

Coverage includes:

- Direct, absolute/relative symlink, file-alias and directory-alias credential reads
  from the workspace, relocated `/mounts/reference`, and a global read-only mount.
  Tests exercise model `read`/`bash` and the worker-backed file-reader boundary used
  for sandbox images. Safe mounted content remains readable, so denial is not a
  broken-worker false positive.
- Credential-containing workspace, read-only/read-write workspace mount, and global
  mount grants are denied, including forged runtime policies and mount aliases.
- Parent-only auth configuration, synthetic cookie/CSRF canaries, and a test password
  hash do not enter worker environments or tool-result/model-session content.
- Atomic account-file replacement at the same canonical filename preserves masking
  across a real worker restart. New workers have distinct network namespaces.
- Retargeting workspace/global mount sources to credentials leaves existing binds
  on their old safe directory, but replacement fails closed. Configured credential
  alias retargeting also prevents replacement; restoring the alias does not revive
  a terminal runtime. A fresh runtime can be admitted after restoration.
- Deterministic credential-alias mutation at the post-handshake check closes the
  newly created real worker, both at initial startup and replacement, before it is
  made available. Failed runtimes never select unrestricted tools.

The fixture explicitly supplies the same parent-only path-validation hook used by
`index.ts`; existing startup unit tests cover production propagation. These tests
verify integrated path protection, **not authenticated HTTP/WebSocket admission or
RBAC**. Ordinary-user admission, production-auth integration, real HTTP/image races,
other deployment hosts, Node 22 baseline and arm64 remain separate release gates.

Verification: full real-sandbox suite **7 files, 37 passed / 1 skipped** (the opt-in
resource-stress case); unit suite **95 files, 1,640 passed**; normal typecheck, server
build, and an additional strict NodeNext check of the new integration test passed.
No runtime/authentication behavior or dependencies changed in this increment.

## Increment 8: authorized browser retrieval prerequisite

`src/server/search/browser-service.ts` adds a parent-owned `BrowserConversationHistory`
with mandatory authorization and session-handle inputs. **It is not mounted by the
production HTTP routes.** Startup/HTTP/WebSocket/command/delivery enforcement must
still be integrated together before ordinary-user traffic is enabled.

- Authorization now issues private-WeakMap-backed workspace-list receipts. Each
  captures the current, sorted authorized set, including an empty set. Rechecks
  validate session activity, membership generation (including revoke/regrant),
  sandbox readiness, and current workspace-summary fingerprints. Forged/copied
  receipts fail; no paths or settings are projected in the receipt.
- Browser search/read/status capture a fresh set per request; client JSON cannot
  supply a principal or trusted scope. Explicit foreign filters fail before cache
  or provider IO. A zero-grant query returns empty results, never global search,
  without embedding, database retrieval, reranking, or count IO.
- `search/access-scope.ts` supplies a separate parent-only scope/recheck option to
  the service/query layer. Query registration revisions are intersected with the
  authorized set **before lexical/vector retrieval**. Foreign/stale candidates fail
  before fusion/reranking. Rerankers may reorder submitted candidates, not introduce
  unsubmitted objects. Existing trusted parent/tool APIs remain available; absence
  of this internal option is not browser authorization or an anonymous principal.
- Query/service rechecks follow asynchronous waits and precede downstream IO.
  The pinned-Pi reranker also rechecks immediately before its deferred provider
  dispatch, not just when called. Revocation is never converted to embedding or
  optional-reranking fallback. Already-dispatched provider work cannot be retracted.
- Cached reads and cursor continuations reauthorize every call. Identity mismatches
  are suppressed; workspace-scoped cache data remains derived content, not authority
  to open a live runtime or filesystem session. Runtime/history/image routes still
  need their own trusted-object checks.
- User status counts use only authorized current revisions, with no global indexer
  diagnostics. Freshness is lifecycle-only, not an assertion of index coverage.
  Admin status retains global diagnostics after session/set rechecks. Existing
  production search routes/status remain unchanged and unsafe for multi-user use.
- Each browser adapter response carries a server-only `recheck()` callback. Future
  HTTP/queue callers **must call it immediately before final delivery**, including
  after their own awaits. Completing the service promise alone is not delivery
  authorization. Callbacks/receipts must never be serialized into provider inputs.

Verification: **42 new tests**, including real SQLite memberships/workspaces and
sessions with synthetic cache/provider IO, stage-controlled revocation races, forged
scope/candidate defenses, zero-grant behavior, scoped counts, and actual Pi-reranker
pre-dispatch microtask checks. Full unit suite: **97 files, 1,682 tests**. Normal
typecheck/server build, additional strict NodeNext checks of new/touched focused
tests, six targeted integration files (**54 tests**), and the full real-sandbox suite
(**37 passed / 1 opt-in stress test skipped**) passed. No production auth mounting,
browser UI, dependencies, deployments, or attribution changed. Disposable PostgreSQL,
full integration/browser/SDK/native suites, Node 22 and arm64 were not verified here.

## Increment 9: explicit outbound audiences and buffered-delivery prerequisite

`src/server/auth/outbound.ts` adds `AuthorizedOutbound`, a required-session,
per-socket adapter. **It is not mounted by the production protocol.** Existing
broadcasts and command queues still use the original single-user trust model.
Do not enable authentication/multi-user traffic until command, object, projection,
subscription and delivery boundaries are integrated together.

- Every send requires a server-owned audience. Authenticated-wide delivery is
  restricted to minimal ready/shutdown notices. Full workspace configuration and
  all job payloads require admin scope. History/state/conversation events require
  the exact authorized workspace, including matching nested history/state identities.
  Unknown types/audiences and malformed/extra wire fields fail closed.
- Ack/error replies require an exact recipient request ID and a synchronous request
  recheck. All correlated data responses also require the **original** request's
  receipt check, in addition to fresh audience admission. Acquiring only a fresh
  workspace grant after an await would miss a revoke/regrant during that wait.
- Payload snapshots, audience inputs and callbacks are detached/captured before
  queueing. Mutable producer objects, `toJSON` output or coalescing cannot change
  queued bytes' workspace or substitute a different delivery check.
- Workspace receipts remain attached to buffered frames. Session and membership
  notifications discard unauthorized application-buffered bytes immediately.
  Rechecks also run while backpressured and at the last synchronous boundary before
  `ws.send`, catching logout/expiry, revoke/regrant, sandbox outages and policy changes.
  The existing conservative global membership generation can discard unrelated user
  frames; admins remain unaffected by membership-only changes. Future protocol/UI
  integration must resynchronize/retry discarded responses and revision gaps.
- Raw `OutboundFlowController` now accepts parent-owned synchronous checks and can
  prune invalid queued frames, preserving byte budgets, adjacent-only coalescing,
  ordering and slow-client behavior. False/throwing/async checks deny delivery; rejected
  native promises are consumed without granting access. The existing unguarded API
  is trusted internal flow control, **not** an anonymous-authentication fallback.
  Authenticated protocol integration must use `AuthorizedOutbound` on every path.
- Session revocation disposes only that device's outbound flow. The adapter never
  aborts shared work or closes sockets on membership changes; `AuthTransport` still
  owns session socket teardown. Bytes already handed to ws/the network cannot be
  retracted. Producers still own trusted object resolution and safe payload/error
  projections; this module does not authorize filesystem/runtime reads.

Verification: **32 new tests** (26 adapter, six flow-control), including real SQLite
workspaces/memberships and sessions, deterministic backpressure, disjoint users,
admin-only payloads, nested identities, stale request receipts, coalescing, session
rotation/device isolation, reentrant expiry/disposal and policy/readiness races.
A real HTTP-upgrade/WebSocket fixture composes `AuthTransport` cookie/session binding
with the adapter and verifies revoked blocked deliveries and unaffected clients.
Passwords are not verified in this fixture; explicit synthetic test sessions are
issued by the real session service. Full unit suite: **98 files, 1,714 tests**.
Normal typecheck/server build, additional strict NodeNext checks for both touched
unit test files and six targeted integration files (**54 tests**) passed. Production
startup/protocol/HTTP routes, UI, dependencies and attribution remain unchanged.

## Increment 10: role-safe workspace/config projections (not production-mounted)

`src/server/auth/projections.ts` adds `RoleProjections`, requiring the existing
`AuthorizationService`, the same trusted workspace repository, and a parent-owned
public-settings supplier. Each call requires an active AuthTransport-derived session
handle. There is no client role/scope input or absent-service fallback.

- Admin configuration retains the full existing public settings. User configuration
  explicitly selects image limits, search lifecycle capabilities and stable disclosure
  codes. It does not touch/serialize admin-only settings or copy unexpected nested
  search diagnostics. New `RoleConfigResponseSchema` distinguishes the two views.
- Workspace lists use the authorization service's complete current set, sorted by ID.
  Admins retain full workspace summaries. The distinct `user.workspaces` wire type
  contains only identity/name, availability, effective sandbox/network mode, boolean
  tool capabilities and static disclosures. It omits host/session paths, mount grants,
  policy-set identifiers/destinations, tool catalog definitions and memberships.
- Outputs are detached, recursively frozen, closed-schema snapshots. Each result is
  `{ response, recheck }`; callers must deliver only `response` and run the original
  `recheck` immediately before sending. Empty lists retain collection receipts too.
  Logout/expiry, revoke/regrant, policy changes and sandbox outages invalidate views.
- `AuthorizedOutbound` now accepts an explicit `workspace-list` audience only for
  closed user workspace-list frames with exactly the recipient's current complete
  set. Every such frame requires the original projection recheck, including
  uncorrelated/empty broadcasts. Its own collection receipt survives enqueue through
  final delivery, and membership notifications eagerly discard stale queued lists.
  Full workspace frames remain admin-only; other audiences cannot carry user lists.

Disclosure codes intentionally require future browser text/rendering; they are not
arbitrary administrator-provided warning strings. These views do not sanitize existing
conversation payloads or historical content. Conversation history/state/images still
need trusted object authorization. The existing production `/api/config`, command
response mapping/dispatcher, broadcasts and browser remain unchanged; these new views
are not sent by them. No membership commands, access-change notices/subscription cleanup,
startup auth mounting or attribution are introduced by this increment.

Verification: **28 new tests** (18 projection/schema cases, 10 outbound collection
cases), using real SQLite workspaces/memberships and sessions plus deterministic
backpressure. Coverage includes disjoint/admin/empty views, strict field allowlists,
never-touch admin settings, safe invalid settings, frozen nested snapshots, complete-set
checks, original receipts, revoke/regrant before enqueue and while blocked, logout,
expiry, sandbox outages and invisible workspace-setting changes. Full unit suite:
**99 files, 1,742 tests**. Typecheck/server build, strict NodeNext checks for the new
and touched auth test files, and six targeted integration files (**54 tests**) passed.
This is standalone projection/queue verification, not authenticated production HTTP
or ordinary-user runtime isolation. Full browser/SDK/native/real-sandbox/PostgreSQL
release suites were not run in this increment.

## Increment 11: deny-by-default command admission (not production-mounted)

`src/server/auth/commands.ts` adds `CommandAuthorization`, requiring the existing
`AuthorizationService` and the same trusted registry's job-ownership source. Every
admission requires an active AuthTransport-derived session digest handle. It has no
client principal/scope or absent-service fallback.

- Every one of the **25 current command types** has an explicit policy. Workspace
  CRUD and all job commands (including reads/diagnostics) require admin. Workspace
  listings capture complete-set receipts, including empty sets; history listing
  requires current workspace access. A compile-time exhaustive switch and complete
  wire-schema test fixtures require deliberate policy updates for new commands.
- Conversation ownership comes only from live registry identity or fresh scoped
  canonical history. Explicit workspace/conversation mismatches fail before history
  or runtime IO. Persisted open/delete need their supplied workspace; live actions
  cannot guess a persisted ID or use cached history as authority. All members retain
  permitted shared conversation actions, regardless of the original author.
- Create/open/fork/rewind require fresh filesystem/runtime policy admission, preserving
  original receipts across both successful and failed IO. Wrong-workspace or
  unrestricted user policies fail closed; sandbox errors never become fallback.
- Existing interactive job-ownership restrictions are checked at admission and on
  subsequent receipt rechecks. Users may read job conversations, but may not use
  `conversation.abort` to delegate to the job service. Admins retain that existing
  abort path; other job-owned interactive mutations remain busy for both roles.
- Commands are validated, detached and recursively frozen before IO. Future execution
  must use the receipt's exact snapshot. Private WeakMap records reject copied or
  other-service receipts and retain admitted runtime policies/canonical history files
  outside the receipt projection. Server-only context getters recheck access too.
- Rechecks detect logout/expiry, revoke/regrant, policy/readiness changes, registry
  replacement and a newly active job owner. The component does not execute commands,
  read message/image bytes, construct workers or make the legacy dispatcher safe.

**Integration constraint:** call `recheck` before every protected action and after
relevant waits, not only before calling the current dispatcher. Preserve original
receipts through outbound queues. Deliberate open/close/rewind transitions invalidate
conversation identity receipts too; an authorized executor must explicitly handle
its own transitions while retaining original workspace/session/generation checks.
Reacquiring fresh access after IO is not a safe substitute. Membership commands,
production dispatch/HTTP/startup/outbound wiring, subscription cleanup, browser UI and
attribution remain undone. No authenticated multi-user rollout is enabled.

Verification: **58 new tests** in `tests/unit/auth-commands.test.ts`, using real SQLite
workspaces/memberships, account/session services and scoped history, with controlled
policy/history IO. Covers every current command for admin/assigned/disjoint users,
closed schemas/injected identity/author/scope, snapshot mutation, forged receipts,
empty lists, trusted persisted paths, shared deletion, job control, runtime policy
identity/failure and admission/queued-recheck races. These are standalone admission
checks, not production command execution or real ordinary-user runtime verification.
Full unit suite: **100 files, 1,800 tests**. Typecheck/server build, an additional strict
NodeNext check for the new test file and six targeted integration files (**54 tests**)
passed. Full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites were
not run; production behavior and worker/path protection are unchanged.

## Increment 12: guarded history command execution (not production-mounted)

`src/server/auth/history-commands.ts` adds a bounded `HistoryCommandExecutor` for
**`history.list` and `conversation.delete` only**. It requires a genuine
`CommandAuthorization` receipt and the same trusted workspace/history services.
Copied/foreign receipts and unsupported commands fail closed; there is no legacy
fallback, client principal or absent-auth-service mode. Other command execution was
still unimplemented at this checkpoint; increment 13 adds live state/rename below.

- Executes the frozen admitted command, rechecking after socket-queue waits, before
  protected IO, after successful/failed awaits, before serialization and at final
  delivery through the returned `{ response, recheck }` envelope. Delete also returns
  scoped refreshed history for future explicitly authorized broadcasts; callers must
  preserve the original recheck for those deliveries too.
- `SessionHistory` now accepts a parent-only synchronous operation guard on list,
  refresh, resolve and delete. Captures the callback before IO and rechecks around
  canonicalization, before Pi listing, after listing/normalization, before cache
  publication and immediately before `unlink`. Async/non-void guards fail closed.
  Existing unguarded APIs remain trusted internal access, not authenticated entry
  points or an anonymous-admin fallback.
- Persisted conversation admission also passes its original workspace receipt into
  history resolution. Revoked listings cannot publish their results into the shared
  latest-snapshot cache; that cache remains discovery, never authorization.
- Persisted deletion compares the fresh canonical target with the original admitted
  file. An ID remapped to a different file cannot delete the replacement. Registry
  identity changes, live writers and existing job-owner restrictions still reject.
- Result payloads are detached and recursively frozen, including refreshed history.
  Original session/membership generations survive revoke/regrant until final send.
  Revocation after an already-admitted unlink suppresses completion/refresh/delivery;
  it does not attempt to undo the shared deletion.

Verification: **38 new tests** in `tests/unit/auth-history-commands.test.ts`, using
real SQLite workspaces/memberships and sessions, real pinned-Pi JSONL persistence
and workspace-local listing, controlled listing waits and unlink faults, and trusted
registry lookup fixtures (not real runtime construction). Covers disjoint/admin access,
shared deletion, frozen snapshots, receipt forgery, queued and IO revoke/regrant,
logout/expiry/outage/settings changes, canonical target remapping, runtime appearance,
live/job rules, final-unlink checks, stale cache suppression, post-unlink revocation,
and retained delivery receipts. Full unit suite: **101 files, 1,838 tests passed**.
Typecheck/server build, strict NodeNext checks of the new suite plus authorization,
admission and history suites, and six targeted integration files (**54 tests**) passed.

No production dispatcher, startup/HTTP/WebSocket mounting, outbound integration,
registry-transition execution, membership commands, UI or attribution was added.
This increment is not evidence of authenticated ordinary-user runtime isolation.
Full integration/browser/SDK/native/PostgreSQL/real-sandbox release gates were not run;
no workers/path protection, dependencies, deployment configuration or `.env` changed.

## Increment 13: guarded live state and rename (not production-mounted)

`src/server/auth/live-commands.ts` adds `LiveCommandExecutor` for
**`conversation.state` and `conversation.rename` only**. It requires a genuine
`CommandAuthorization` receipt and the same trusted registry, executes only the
frozen command, and fails closed on unsupported/copied/foreign admissions. No
legacy dispatcher fallback or client principal is accepted.

- `ConversationRegistry.getState` and `rename` accept parent-only synchronous
  operation guards. Recheck before filesystem access, on successful/failed waits,
  before durability/title/LRU updates and serialization, and immediately before
  native Pi `appendSessionInfo`. Async/non-void guards fail closed; callbacks are
  captured before IO. Unguarded methods remain trusted internal operations, not
  authenticated transport paths.
- Live records, Pi sessions and canonical session files are pinned across execution
  and final delivery. `AuthorizationService` also snapshots the original live Pi
  identity at admission, rejecting same-record session/file replacements while a
  command is queued, rather than silently capturing the replacement at execution.
- Registry history-refresh callbacks can accept the original operation guard and
  must forward it through their own asynchronous IO/publication, e.g. into
  `SessionHistory.refresh`. Revocation cannot be swallowed as a best-effort refresh
  fault. Background refreshes remain trusted shared work, not scoped to the most
  recent submitter; production event delivery still needs audience enforcement.
- Results are detached and deeply frozen, with `{ response, recheck }` preserving
  the original session/workspace/generation and exact live identity. Rename reports
  its affected workspace for future guarded refresh/search invalidation. Callers
  still own role-safe serialization, authorized subscriptions and final delivery.
- All workspace members retain shared reads/renames; existing job-owner rules stay
  intact. Job conversation output is readable, but neither role can interactively
  rename an active job-owned runtime. An already-admitted rename can persist before
  revocation; later completion/delivery is suppressed, not rolled back.

Verification: **37 new tests** in `tests/unit/auth-live-commands.test.ts`, using real
SQLite memberships/accounts/sessions, actual registry and pinned Pi runtimes/native
JSONL persistence, synthetic model responses and sandbox worker startup (not real
sandbox processes). Covers shared/disjoint/admin access, queued revoke/regrant,
logout/expiry/outage/settings changes, successful/failed state IO, guarded history
refresh/cache publication, final append admission and faults, post-rename revocation,
no-op rename, close and same-record Pi identity races, frozen snapshots, forged
receipts, job ownership, malformed guards and final-delivery checks. Full unit suite:
**102 files, 1,875 tests passed**. Typecheck/server build, strict NodeNext checks for
this suite plus authorization/admission/history execution suites, and six targeted
integration files (**54 tests**) passed. Full integration/browser/SDK/native/
PostgreSQL/real-sandbox release suites were not run; no `.env` reads or changes,
production data/provider access, restart or deployment.

Production startup/HTTP/WebSocket/dispatcher/outbound mounting remains undone.
Create/open/fork/rewind/close need explicit authorized registry-transition execution;
prompts need protected execution and persistent attribution. Membership commands,
role-safe conversation projections, subscription cleanup and browser UI remain
integration work. No authenticated multi-user rollout is enabled. Worker/path
protection and deployment configuration are unchanged.

## Increment 14: guarded admin membership commands (not production-mounted)

`src/server/auth/membership-commands.ts` adds `MembershipCommandExecutor` for
**`workspace.members.list` and `workspace.members.replace` only**. Shared closed
command/result schemas carry bounded, unique stable account IDs, exact workspace
identity and request correlation. They accept no client principal/role/author or
account records. The browser transport recognizes the correlated result but no
membership UI or production command endpoint is enabled.

- `CommandAuthorization` now has explicit policies for all **27 commands**. Both
  membership commands require admin authority and pin original workspace settings.
  Its new `sessionHandle()` getter validates genuine receipts and exposes a digest
  handle only to parent-owned executors; handles remain absent from serialized
  admissions and responses. Copied/foreign admissions fail closed.
- Listing is admin-only and remains available during sandbox outages, as does
  empty replacement. Nonempty replacement uses the existing authorization service's
  effective stored/sandbox policy, readiness and asynchronous runtime admission before
  the synchronous atomic repository transaction. No unrestricted fallback is added.
- Execution uses frozen command snapshots, rechecks queued work and successful/failed
  waits, then returns a fresh authoritative membership snapshot. Results are deeply
  frozen and retain the original command check plus a new membership-generation
  snapshot check, including empty lists. All membership changes conservatively stale
  these admin editor snapshots; revoke/regrant cannot revive buffered old views.
- `AuthorizedOutbound` permits the new result only through the admin audience with
  the original result check. Workspace membership alone never discloses assignment
  lists. Committed replacements invalidate existing user receipts/blocked queues
  through the repository's existing post-commit notifications; no shared work is
  aborted. Admin logout after commit suppresses completion, not the transaction.
- The legacy dispatcher explicitly rejects both new commands. Production startup,
  HTTP/WebSocket dispatch and outbound flows remain unmounted; there is no legacy
  repository fallback or newly exposed anonymous membership administration path.

Verification: **43 additional tests** (37 in the new membership-command suite, two
new exhaustive command-policy cases, two legacy-dispatch denials and two browser
transport correlation cases). Real SQLite workspaces/memberships, accounts/sessions,
controlled runtime-policy admission and outbound backpressure; no real workers or
providers. Covers user denial before IO, immutable snapshots, bad IDs and SQLite
rollback, outage/clearing, queued and in-flight logout/expiry/settings/profile races,
post-commit revocation, stale/empty/revoke-regrant delivery, and queue pruning across
multiple sessions. Full unit suite: **103 files, 1,918 tests passed**. Typecheck/server
build, focused strict NodeNext checks of new/touched server auth/protocol tests and
six targeted integration files (**54 tests**) passed. An additional strict check of
legacy `web-client.test.ts` reports pre-existing readonly fixture-array and assertion
API errors; the new browser cases pass at runtime, and normal web typecheck passes.

No production authentication/RBAC rollout is enabled. Remaining protected command
execution, intentional registry transitions, role-safe conversation projections,
subscription removal/access-change/resync, browser membership UI and attribution
still need integration. Full integration/browser/SDK/native/PostgreSQL/real-sandbox
release suites were not run. Worker/path protection, dependencies and deployment
configuration are unchanged; no `.env` reads/changes, production accounts/database/
provider access, restart or deployment.

## Increment 15: guarded close and intentional removal (not production-mounted)

`src/server/auth/close-command.ts` adds `CloseCommandExecutor` for
**`conversation.close` only**, using genuine frozen `CommandAuthorization` admissions
and the same trusted registry. It does not wrap or fall back to legacy dispatch.

- Admission captures an additional **original** workspace/session/policy/generation
  check in the same synchronous turn as the original conversation recheck. The
  close-only parent API cannot be used for other commands. The executor retains
  full live identity and job-owner checks until teardown is admitted; it never
  substitutes a fresh post-IO grant for the original access.
- The registry's optional synchronous `ConversationCloseGuard` pins record/Pi/file
  identity, rejects a second guarded request joining an existing close, and checks
  immediately before detaching/disposing. Once teardown starts, it is admitted
  shared cleanup: revocation cannot abandon disposal or suppress lifecycle events
  needed by remaining members. Busy, job-owner and fork reservations still apply.
- After removing the record, the registry explicitly commits the request's
  live-to-absent transition **before** guarded history IO. The executor retains
  original workspace authorization plus a registry-owned absence receipt through
  refresh, completion and final delivery. A bounded conservative identity epoch
  detects reopen/close ABA; any runtime registration/replacement can stale earlier
  close completions, even in an unrelated workspace. Such results require retry or
  resynchronization during future transport integration, never a fresh grant that
  revives old buffered bytes.
- Callback identities are captured before waits, non-void/async checks fail closed,
  and revocation on successful/failed disposal or history waits suppresses request
  refresh/publication/completion. Shared teardown and already-admitted effects are
  not rolled back. Guardless close/cleanup APIs remain trusted internal operations.
- Results are detached/frozen acknowledgements with `{ response,
  affectedWorkspaceId, recheck }`. Callers must retain the original check through
  ack and request-derived history/search-refresh delivery. Production audience-aware
  lifecycle delivery, subscriptions and resynchronization remain integration work.

Verification: **41 new tests** in `tests/unit/auth-close-command.test.ts`, using actual
SQLite/accounts/sessions/registry and pinned-Pi JSONL, with synthetic worker startup
and model output. Covers shared/disjoint/admin access, invalid/forged/foreign receipts,
queued and in-flight revoke/regrant/logout/expiry/outage/settings races, native
teardown faults, shared cleanup, guarded history-cache publication, final side-effect
admission, same-record replacement, busy/job/fork/pending-close rules, frozen inputs
and outputs, reopen/close ABA, captured/malformed guards and original outbound-queue
checks. Full unit suite: **104 files, 1,959 tests passed**. Normal typecheck/server
build, strict NodeNext checks of close/live/admission/authorization tests and six
targeted integration files (**54 tests**) passed.

This does not enable application authentication or production authorized dispatch.
Creation/open/fork/rewind, prompt/abort execution, role-safe conversation projections,
subscription revocation/resync, UI and attribution remain undone. Full integration/
browser/SDK/native/PostgreSQL/real-sandbox release suites were not run. No worker/path
protection, dependencies, deployment config or browser changes; no `.env` access,
production accounts/database/provider access, restart or deployment.

## Increment 16: guarded creation and registration (not production-mounted)

`src/server/auth/create-command.ts` adds `CreateCommandExecutor` for
**`conversation.create` only**, using genuine frozen command receipts, the original
admitted runtime policy and the same trusted registry. There is no legacy fallback
or new post-IO grant replacing original session/workspace/generation checks.

- The registry accepts a synchronous parent-only `ConversationCreateGuard`.
  Original checks cover capacity queues and eviction, runtime construction, canonical
  registration IO (including failures), final synchronous insertion, history refresh
  and state serialization. Capacity eviction already admitted finishes as shared
  cleanup; revocation prevents subsequent construction. Capacity is released on failure.
- A guarded fresh create rejects duplicate identities rather than borrowing an
  existing writer. Registration pins exact record/Pi/file identity **before** shared
  registration observers run, so synchronous observer replacement cannot authorize
  delivery of another identity's state. Guard callbacks are captured before waits;
  non-void/async callbacks fail closed without unhandled native promise rejections.
- Uncommitted candidates are disposed on failure, even after access changes. Once
  registered, the runtime and lifecycle publication are shared work: revocation
  suppresses request-derived history-cache publication, completion and delivery,
  not the committed runtime's availability to other authorized members. Request
  read failures likewise cannot dispose a committed shared runtime.
- Results are detached/frozen `{ response, affectedWorkspaceId, recheck }` envelopes.
  Keep the original recheck through final state and request-derived refresh delivery.
  Raw conversation state still needs future role-safe projection, and shared events
  need independently authorized recipients. This is not a production transport path.

Verification: **49 new tests** in `tests/unit/auth-create-command.test.ts`, with real
SQLite/accounts/sessions/registry and pinned Pi; worker startup is synthetic and no
provider inference is used. Covers admin/shared/disjoint access, immutable commands,
forged/foreign receipts, queued and construction/canonicalization/history waits,
revoke/regrant/logout/expiry/outage/settings races, capacity eviction/cleanup, final
insertion, mutable and duplicate identities, shared observer revocation, callback
capture/validation, original final-delivery identity and outbound backpressure.
Full unit suite: **105 files, 2,008 tests passed**. Normal typecheck/server build,
strict NodeNext checks for create/close/live/admission/authorization suites and six
targeted integration files (**54 tests**) passed. `git diff --check` passed.

Production authentication/authorized dispatch remains unmounted. Open/fork/rewind,
protected prompt/abort execution, role-safe conversation views, subscriptions/resync,
browser UI and attribution remain undone. Full integration/browser/SDK/native/
PostgreSQL/real-sandbox release gates were not run. No worker/path-protection,
dependency, deployment or browser changes; no `.env` access, production accounts/
database/provider access, restart or deployment. No multi-user rollout is enabled.

## Increment 17: guarded persisted/live open (not production-mounted)

`src/server/auth/open-command.ts` adds `OpenCommandExecutor` for
**`conversation.open` only**, with genuine frozen command admissions and the original
runtime policy. No fresh post-IO grant or legacy dispatch fallback is used.

- Persisted open pins the originally resolved canonical history file and expected
  conversation ID. A parent-only `ConversationOpenGuard` rechecks capacity queues/
  eviction, pre-open canonicalization, runtime construction, registration IO, final
  insertion, guarded history refresh and state serialization, including failure paths.
  Guarded registration now rejects canonical leaf remapping before publication.
- A persisted-open receipt's absence check is retired only at exact registry commit.
  Original workspace/runtime/session/generation checks are preserved, with exact
  record/Pi/file identity pinned before shared observers run. Live opens retain the
  original conversation receipt and read the existing runtime without construction.
- Guarded opens reject other pending opens rather than borrowing their authorization
  or cancelling shared work. Conflicts require fresh admission/retry. Uncommitted
  candidates are disposed and reservations/pending-open ownership are released on
  failure. Committed runtimes and lifecycle publication survive requester revocation;
  stale request refresh/cache publication, completion and delivery are suppressed.
- Callbacks and expected identity are captured before waits; non-void/async guards
  fail closed. Returned `{ response, affectedWorkspaceId, recheck }` snapshots are
  detached/frozen; retain the original check through final delivery. Role-safe
  conversation projections, subscriptions/resync and authorized lifecycle delivery
  remain integration work. Guardless registry APIs remain trusted internal operations.

Verification: **55 new tests** in `tests/unit/auth-open-command.test.ts`, with actual
SQLite/accounts/sessions/registry and pinned-Pi JSONL; synthetic worker startup and no
provider inference. Covers shared/admin/disjoint access, frozen/forged/foreign
admissions, queued and successful/failed construction/canonicalization/registration
waits, revoke/regrant/logout/expiry/outage/settings changes, target/identity remapping,
pre-insertion and observer races, pending-open conflicts, capacity cleanup, guarded
history-cache publication, malformed/captured callbacks and final outbound pressure.
Full unit suite: **106 files, 2,063 tests passed**. Normal typecheck/server build,
strict NodeNext checks for open/create/admission tests and six targeted integration
files (**54 tests**) passed.

Production authentication/authorized dispatch remains unmounted. Fork/rewind,
protected prompt/abort, role-safe conversation views, subscriptions/resync, browser UI
and attribution remain undone. These are not authenticated ordinary-user HTTP/runtime
isolation tests. Full integration/browser/SDK/native/PostgreSQL/real-sandbox release
gates were not run. No worker/path-protection, dependency, deployment or browser changes;
no `.env` access, production accounts/database/provider access, restart or deployment.
No multi-user rollout is enabled.

## Increment 18: guarded source-preserving fork (not production-mounted)

`src/server/auth/fork-command.ts` adds `ForkCommandExecutor` for
**`conversation.fork` only**, from genuine frozen admissions and the original runtime
policy. The source does not transition: its full original conversation/workspace/
runtime/session/generation checks remain required through final delivery, together
with the exact newly committed fork identity. No fresh grant or legacy fallback.

- Parent-only `ConversationForkGuard` checks cover capacity queues/eviction, temporary
  runtime construction, Pi fork admission/completion, canonical registration, final
  insertion, state IO and guarded history/cache publication, including failed waits.
  Source record/Pi/file identity is pinned; source reservations continue blocking
  prompt/close/eviction and existing busy/job/target/policy rules remain enforced.
- Uncommitted candidates and fork artifacts are cleaned up and capacity/source
  reservations released on failure. Already-admitted Pi copy/replacement and cleanup
  may finish after revocation; stale requests cannot register, refresh or deliver.
- Exact fork identity is pinned at registry commit before shared observers. Registered
  forks and lifecycle publication remain shared work after requester revocation or
  state-read failure, never cancelled or unlinked for a stale requester. Guardless
  trusted fork callers retain their existing post-snapshot-failure rollback behavior.
- Callbacks are captured before waits and synchronous-void guards fail closed. Returned
  response/editor text are detached/frozen and require the original `recheck()` through
  outbound queues. Role projections, subscriptions/resync and shared event delivery
  remain transport duties. Fork author-metadata preservation is not implemented here.

Verification: **69 new tests** in `tests/unit/auth-fork-command.test.ts`, with actual
SQLite/accounts/sessions/registry and pinned-Pi JSONL/forks; synthetic worker startup,
no inference. Covers roles/disjoint scopes, frozen/forged receipts, queued and successful/
failed construction/Pi replacement/registration waits, revoke/regrant/logout/expiry/
outage/settings races, source/target identity and canonical remapping, pre-insertion/
observer races, capacity/source protection and cleanup, cancelled/duplicate forks,
job/busy/target rules, guarded history publication and original outbound backpressure.
Full unit suite: **107 files, 2,132 tests passed**. Normal typecheck/server build,
strict NodeNext checks for fork/open/create/admission suites and six targeted integration
files (**54 tests**) passed. `git diff --check` passed.

Production authentication/authorized dispatch remains unmounted. Rewind, protected
prompt/abort, role-safe conversation views, subscriptions/resync, browser UI and
attribution remain undone. These are not authenticated ordinary-user HTTP/runtime
verification. Full integration/browser/SDK/native/PostgreSQL/real-sandbox release gates
were not run. No worker/path-protection, dependency, deployment or browser changes;
no `.env` access, production accounts/database/provider access, restart or deployment.
No authenticated multi-user rollout is enabled.

## Increment 19: guarded rewind orchestration (not production-mounted)

`src/server/auth/rewind-command.ts` adds `RewindCommandExecutor` for
**`conversation.rewind` only**, using genuine frozen admissions, original runtime
policy and the existing guarded registry/history APIs. No new grant or legacy fallback.

- Resolves the exact original live file through fresh scoped canonical history before
  fork construction. Forks first, then closes the exact source and deletes only its
  original canonical file. History IDs/cache entries alone cannot select another file.
- Retains full original admission until registry-owned source removal. The new
  `CommandAuthorization.rewindWorkspaceRecheck()` retires only source identity after
  that commit, retaining original runtime/workspace/session/generation checks. Exact
  committed fork record/Pi/file identity and registry source-absence checks survive
  through history IO/cache publication and final delivery. Reopen/close ABA, same-record
  replacements and revoke/regrant cannot revive old results. The registry's conservative
  identity epoch may also stale a result after unrelated registrations; transport must
  resynchronize rather than send old bytes under a new grant.
- Exact fork identity is pinned before shared registration observers. Uncommitted work
  uses existing fork cleanup. Committed forks and admitted source teardown remain
  shared work on revocation or state-read failure. A stale requester cannot proceed to
  subsequent deletion or deliver results; an already-admitted unlink is not undone.
  Failures may leave both histories or a closed source, never destructively roll back
  committed shared work just because request completion failed.
- Returns detached/frozen state/editor text/history with original `recheck()` for response
  and request-derived refresh delivery. Role projections, subscriptions/resync, shared
  event audiences and attribution remain integration work; no production route changes.

Verification: **78 new tests** in `tests/unit/auth-rewind-command.test.ts` use actual
SQLite/accounts/sessions/registry and pinned-Pi JSONL/forks, synthetic worker startup,
no inference. Covers roles/disjoint scopes, frozen/forged receipts, queued and successful/
failed history/construction/deletion waits, revoke/regrant/logout/expiry/outage/settings
races, exact source/fork/canonical identities, observer/state faults, teardown faults,
cache publication and final unlink checks, reopen/close ABA, post-unlink completion,
job/busy/target/capacity rules and guarded state/history outbound backpressure.
Full unit suite: **108 files, 2,210 tests passed**. Normal typecheck/server build,
strict NodeNext checks for rewind/admission/fork/close suites and six targeted integration
files (**54 tests**) passed. `git diff --check` passed.

Production authentication/authorized dispatch remains unmounted. Protected prompt/abort,
role-safe conversation views, subscriptions/resync, browser UI and attribution remain
undone. These tests are not authenticated ordinary-user HTTP/runtime verification. Full
integration/browser/SDK/native/PostgreSQL/real-sandbox release gates were not run. No
worker/path-protection, dependency, deployment or browser changes; no `.env` access,
production accounts/database/provider access, restart or deployment. No multi-user rollout.

## Increment 20: guarded abort execution (not production-mounted)

`src/server/auth/abort-command.ts` adds `AbortCommandExecutor` for
**`conversation.abort` only**, from genuine frozen `CommandAuthorization` admissions.
No fresh grant, legacy fallback or client-selected identity is used.

- The registry accepts an optional parent-only synchronous operation guard. Original
  workspace/session/generation and exact live record/Pi/file identity checks run before
  cancellation effects, after successful/failed waits and through final ack delivery.
  Each request joining a pending cancellation retains its own original checks. Queued
  stale requests cannot initiate cancellation, change status or notify a job owner.
- Cancellation is admitted as a whole before job notifications/status publication.
  Once admitted, Pi cancellation, worker replacement and shared lifecycle work finish
  despite requester revocation. Stale completion/ack is suppressed, not shared cleanup.
  Native cancellation faults retain existing terminal runtime teardown semantics;
  resources are not disposed merely because the requester lost access.
- Ordinary users cannot abort job-owned runs. Admin cancellation uses the registry's
  existing owning-run notification, consumed by the process-owned `JobRunner`, rather
  than a separate unguarded job-service dispatch. Production must retain that runner
  subscription. Job status persistence and cleanup remain trusted shared work.
- Pending cancellation is now reserved before synchronous job/status observers run,
  fixing reentrant duplicate abort/worker-restart admission. Guardless background and
  shutdown callers remain trusted internal operations; they are not an auth bypass.
- Results are frozen ack envelopes with the original `recheck()` for final delivery.
  Role-safe shared events, subscriptions/resync and production integration remain undone.

Verification: **45 new tests** in `tests/unit/auth-abort-command.test.ts`, using actual
SQLite/accounts/sessions/registry and pinned Pi, synthetic model IO and worker startup.
Includes an active Pi run and a real `JobRunner`/SQLite aborted-run persistence test;
shared/admin/disjoint/job access, queued and successful/failed cancellation waits,
revoke/regrant/logout/expiry/outage/settings races, same-record identity/close-reopen,
per-request coalescing, reentrant status/job observers, malformed/captured guards,
terminal cancellation faults, immutable snapshots and outbound backpressure.
Full unit suite: **109 files, 2,255 tests passed**. Normal typecheck/server build,
strict NodeNext test check and six targeted integration files (**54 tests**) passed.

Production authentication/authorized dispatch remains unmounted. Prompt/steer/follow-up
still need guarded execution and the separate pinned-SDK attribution seam: Pi performs
asynchronous input/preflight work after dispatch, and a preflight-result callback is
not a before-side-effect authorization hook. Do not mistake command admission or a
single outer guard for completed prompt execution/attribution. Role-safe conversation
views, subscriptions/resync, browser integration and startup/HTTP/WS/outbound wiring
remain undone. These tests are not authenticated ordinary-user HTTP/sandbox verification.
No worker/path-protection, dependency, deployment or browser changes; no `.env` access,
production accounts/database/provider access, restart or deployment. No multi-user rollout.

### Next increments (not implemented)

1. Required startup integration with one validated account/path identity, startup
   membership reconciliation and real sandbox readiness. Integrate the new boundary
   only with complete command/object authorization and delivery enforcement; do not
   make ordinary-user traffic available with authentication alone. Existing
   production fixtures must supply explicit identities—never add an absent-service
   anonymous-admin fallback.
2. Extend authorized execution beyond guarded history, live state/rename, close, create,
   open, fork, rewind and abort. Protect prompt/steer/follow-up at internal admission/
   action boundaries without cancelling already-admitted shared work; admission alone
   is not safe dispatch. Characterize pinned-Pi asynchronous preflight/queue seams and
   coordinate with exact submission attribution rather than relying on the result
   callback as a before-action hook. Preserve original generations across waits and
   final delivery. Extend real registry/runtime race tests. Admin workspace/job command
   execution also remains to be guarded before production dispatch is mounted.
   Mount the guarded admin membership executor with subscription invalidation/resync.
   Mount `RoleProjections` for HTTP config
   and per-principal workspace lists (including command response typing and browser
   rendering), preserving each original final-delivery recheck. Wire
   `AuthorizedOutbound` into every protocol send/broadcast/shutdown path, remove
   revoked subscriptions, issue access-change notices, and resynchronize affected
   clients. Preserve original request receipts across waits and outbound queues.
3. Mount the new authorized browser-search adapter with authenticated HTTP routes,
   admin-only refresh/rebuild, and explicit final-response rechecks. Add real HTTP
   and disposable PostgreSQL adversarial verification. Preserve the integrated
   own-workspace agent tools.
4. Prove the pinned-SDK attribution seam and fork/queue behavior before attribution UI work.
5. Browser authentication/roles/membership/attribution, then deployment documentation
   and adversarial integration/browser/SDK/native/sandbox release gates.

`design.md` remains the specification. The path checks above are not authentication
or workspace RBAC. Full workspace isolation, production outbound revocation and
attribution are not implemented yet. Credential-path attacks now have local real-sandbox coverage;
repeat these gates after production-auth integration and on each deployment target.

## Increment 21: pinned-SDK compatibility investigation (explicit blocking decision)

Task 1 of `plan.md` is complete on its permitted **explicit-blocking-decision** path, not by implementing a production adapter. [pi-admission-compatibility.md](pi-admission-compatibility.md) records the real pinned `@earendil-works/pi-coding-agent@1.2.0` ordering, native entry IDs, provider requests, actual file faults, fork/reload and offline CLI export evidence. Test-only submission tokens plus exact message-object identity correlate identical overtaking inputs to their canonical persisted IDs without text/timestamp/global-author guessing. Native custom rows remain outside model content; a fork at a retained user can omit later metadata and needs deliberate re-materialization.

The blocking result is that no complete supported before-action admission hook was proven. Automatic compaction/provider dispatch and extension append can precede `preflightResult("started")`; session/core queue mutation precedes `"queued"`. Callback values are string dispositions, rejection may invoke no callback, and `"handled"` is not a user submission. User completion events can precede native append; metadata append failure can become an assistant error while prompt resolves. Application admission, durable attribution and browser publication therefore require their own exact guarded lifecycle. The existing registry truthiness callback handling is a known Tasks 2–3 follow-up, not a newly safe authorization boundary.

**Decision required before Tasks 2–3:** explicitly authorize a narrowly maintained compatibility patch or app-owned private-method adapter and distribution strategy, retaining 1.2.0/native JSONL. It must guard synchronously after awaited pure input/image preparation but before compaction/provider/extension actions or session/core enqueue, retain exact identity, and surface persistence failures before attributed publication. A hook beside the current started callback alone is insufficient. No patch meeting this complete contract was implemented, installed or acceptance-tested, and no broad SDK upgrade is proposed as implicit permission.

Fresh final-tree `npm run test:sdk-smoke`: **22 passed, 0 failed/cancelled/skipped/todo**, including 20 characterization and 2 preexisting SDK tests. Both touched `.mjs` files pass separate strict checkJs/NodeNext checking (exact commands below). These tests use real disposable JSONL and faux model IO, not paid inference or authenticated production acceptance.

## Increment 22: guarded admin workspace CRUD (standalone, not production-mounted)

Task 6 is implemented as a standalone boundary in `src/server/auth/workspace-commands.ts` and guarded `src/server/workspace-repository.ts` operations. `WorkspaceCommandExecutor` accepts genuine detached/frozen `CommandAuthorization` admissions; copied/foreign receipts and ordinary-user CRUD are rejected. Original admin/session checks protect reads, transaction entry and actual mutation; the optional asynchronous `requireUsable` guard rechecks successful and failed validation waits. Existing live-runtime, SQLite job-reference, path/credential, member/profile and mount constraints remain authoritative. Name-only live renames remain allowed; nested CRUD transactions are rejected rather than publishing early notifications.

Committed changes survive requester logout. Search invalidation and list-change notification run independently after commit, without rebroadcasting an admin list. Each eventual recipient must regenerate its role projection. Create/update return correlated admin workspace snapshots; delete returns an ack; original checks survive final outbound queue delivery. Genuine receipt/identity checks are not replaced by fresh post-regrant grants. The guarded executor is **not mounted in the production dispatcher**; Tasks 10/14 still own that integration. The broader authorization caller has not yet adopted the optional async `requireUsable` guard; this batch does not claim broader runtime-read integration.

`tests/unit/auth-workspace-commands.test.ts` contains **33 tests**, using disposable real SQLite/filesystem repositories, real authorization/session receipts, a real registry/Pi runtime without paid model inference, actual transaction faults/independent SQLite writer exclusion, guarded validation barriers and actual outbound buffering. They are included in the fresh all-unit gate below. There is no standalone Task 6 blocker; production integration remains intentionally unimplemented.

## Increment 23: role-safe conversation/history/events (partial, dependency-blocked)

Task 8 now has a safe existing-API wire/projection slice, documented in [auth-conversation-projections.md](auth-conversation-projections.md). The closed `MessageAuthor` contract supports bounded user/job snapshots and `unknown`. New `user.state` and `user.history` schemas allowlist user identity, shared transcript, activity, capabilities and disclosures while omitting host/session paths, policy/catalog/job-control/settings and parent authorization internals. Existing admin diagnostics remain available only to admin recipients. Transcript/tool text is shared historical content, not recursively rewritten/redacted.

`RoleProjections.state/history` preserve the **original executor recheck**, including intentional identity transitions and empty histories, through detached/schema-checked/frozen snapshots, successful/failed serialization and final delivery. Independent shared events authorize each current recipient separately. `AuthorizedOutbound` rejects raw full state/history for users, requires original result/list checks and author-safe user events, and withholds stale buffered bytes after logout/revoke/regrant/identity replacement. The create/open/fork/rewind/membership fixtures were repaired to use genuine projections retaining original receipts, with positive actual-delivery controls; outbound policy was not weakened to preserve legacy fixtures.

The existing browser parser and request correlation accept role variants with exact workspace/conversation matching; this does **not** implement role-safe browser stores/rendering or browser session lifecycle. Actual native/CLI reload and live legacy producer output safely project to `unknown`. Author-bearing contract inputs are not evidence of persistence or queue attribution. Trusted producer schemas temporarily permit missing authors; projected user schemas require authors. No live/reopened/forked/rewound non-unknown persisted-author agreement is claimed: Tasks 2–4 remain blocked by the SDK decision, and job authors require Task 5. Task 8 is **PARTIAL**, not complete. All production HTTP/WS mounting remains Tasks 9–14; browser state/rendering remains Tasks 15–17. Relative tokenless image references do not prove authenticated image access (Task 11).

### Fresh verification of increments 21–23 on the final executable tree

These counts replace historical counts as evidence for this bounded batch only; they are not a full release gate. The previously referenced `checkpoint.md` was absent at batch start; [the new checkpoint](../checkpoint.md) records explicit per-task status.

- `npm run typecheck`: **PASS**, server/web/configured tests, zero diagnostics.
- `npm run build`: **PASS**, Linux x64 helper, worker bundle, server and web. Vite reports a non-failing >500 kB JS chunk warning (579.44 kB minified); helper compilation is not native-test acceptance.
- `npm run test:unit`: **111 files, 2,314 tests passed; 0 failed, 0 skipped**. This includes all repaired fixtures and new workspace/projection suites; historical intermediate regression failures are resolved in this fresh tree.
- `npm run test:sdk-smoke`: **22 passed; 0 failed, cancelled, skipped or todo**.
- Strict NodeNext TS check below: **PASS**, all nine touched/new TS tests plus eight touched/new source files; no diagnostics or broad casts.
- Separate strict NodeNext/checkJs command below: **PASS**, both touched/new SDK `.mjs` tests.
- `git diff --check`: **PASS**, with a final handoff repeat.

```sh
npx tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2023 --lib ES2023,DOM,DOM.Iterable --types node --skipLibCheck --esModuleInterop --resolveJsonModule --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noImplicitOverride --noFallthroughCasesInSwitch --noUncheckedSideEffectImports --isolatedModules --verbatimModuleSyntax src/server/auth/outbound.ts src/server/auth/projections.ts src/server/auth/workspace-commands.ts src/server/workspace-repository.ts src/shared/message-author.ts src/shared/protocol.ts src/shared/index.ts src/web/src/api/client.ts tests/unit/auth-create-command.test.ts tests/unit/auth-fork-command.test.ts tests/unit/auth-membership-commands.test.ts tests/unit/auth-open-command.test.ts tests/unit/auth-outbound.test.ts tests/unit/auth-projections.test.ts tests/unit/auth-rewind-command.test.ts tests/unit/auth-conversation-projections.test.ts tests/unit/auth-workspace-commands.test.ts
npx tsc --noEmit --allowJs --checkJs --strict --module NodeNext --moduleResolution NodeNext --target ES2023 --skipLibCheck tests/smoke/pi-sdk.test.mjs tests/smoke/pi-admission.test.mjs
```

A fresh `npx tsc --listFilesOnly -p tsconfig.tests.json` audit confirms **all nine** changed/new unit TypeScript tests are omitted by the normal test config; every one is included above. No preexisting diagnostic arose in that touched-file scope. Earlier exploratory errors in untouched web-client fixtures were not presented as fresh failing evidence or concealed with casts. Command outputs and audit records are captured under `/tmp/chatwca-agents/gates.*`; `/tmp/chatwca-agents/gates.commands.md` lists them.

### Current status supersedes only the completed portions of the old next-increments list

The increment-20 “Next increments” list is historical: the compatibility **investigation** and standalone workspace CRUD are now done, and role-safe projection contracts are partially implemented. It is not current evidence that all those portions are still absent, nor permission to treat the remaining integration list as complete. Current `plan.md` Tasks 2–5, 7 and 9–20 were not implemented by this batch. Tasks 2–3 need the explicit SDK decision; Task 8 needs Tasks 2–4 (and 5 for job authors). There is no Task 2+ rollout or coherent production cutover.

Production remains unauthenticated, unprotected and single-user. Standalone executors/projections do not protect existing full-authority production HTTP/WS routes, dispatcher/broadcast paths or legacy browser state. Mandatory account/origin startup, production auth mounting, guarded prompt/job execution, durable author/queue identity, HTTP image/search enforcement, subscription/revocation/resync and role-aware browser work remain unfinished. Do not expose this intermediate tree to multiple users.

**Not run:** full release aggregator, integration/browser suites, native/helper/architecture tests, real sandbox suite, disposable pgvector acceptance, target-platform/resource-stress checks, process-entrypoint tests and authenticated production-stack acceptance. Missing or skipped scenarios are not release success. No production `.env`, accounts, credentials, databases or sessions were accessed; no deployment/restart, paid inference, production auth mounting, SDK upgrade/installed patch, git staging/commit/reset or release approval occurred.

## Policy supersession — prompt admission at server handoff (docs only)

The SDK blocker/approval statements in increments 21–23 and the earlier next-increments
list are historical, superseded by [design.md §9.4](../design.md#94-prompt-admission-at-server-handoff)
and the revised [plan.md](../plan.md). After server-side waiting/validation, the final
genuine original session/workspace/live-runtime/busy/job/fork-reservation check and
synchronous invocation of Pi (no async gap) admit `prompt.submit`, `prompt.steer`, and
`prompt.followUp`. Receipt/decoding/dispatch admission or waiting in server/socket
queues is not accepted shared prompt work. Freeze server submission ID/author at
handoff. SDK input/image preparation, compaction, extensions, queue insertion/consumption,
and model/tool work may then proceed after membership/session revocation, logout/expiry
or socket loss, without originating-session reauthorization or a new grant/author at
consumption. First provider calls or native queue insertion after revocation are an
explicit accepted tradeoff. Deny subsequent unhanded work; preserve native failures
and explicit allowed abort/clear/close/shutdown, ownership, busy-state and lifecycle rules.

A patch/private admission hook is not required merely for revocation, and Task 2 is
NOT IMPLEMENTED but no longer blocked on that approval. Characterization still proves
why `preflightResult` is not an authorization hook or durable-success result; it does
not prove complete adapter integration. Exact-object/native-entry-ID correlation,
durable metadata-before-attributed-publication, fault-safe cleanup/dirty-runtime
recovery, crash-gap `unknown`, fork re-materialization and native JSONL remain required.
Task 8 remains partial, dependent on actual attribution in Tasks 2–4 (jobs: Task 5).
Original requester delivery checks must suppress stale ack/result/frame/image/search
bytes; shared events independently authorize current recipients. Non-prompt read/action/
delivery boundaries are unchanged. TDD must cover denial before handoff and revocation
during actual post-handoff SDK preparation and queue insertion/consumption, including
peer delivery and stale requester suppression. This update implements no runtime work
and reruns no test suite; all earlier commands/counts retain their historical scope.
