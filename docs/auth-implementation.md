# Authentication implementation progress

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

### Next increments (not implemented)

1. Required startup integration with one validated account/path identity, startup
   membership reconciliation and real sandbox readiness. Integrate the new boundary
   only with complete command/object authorization and delivery enforcement; do not
   make ordinary-user traffic available with authentication alone. Existing
   production fixtures must supply explicit identities—never add an absent-service
   anonymous-admin fallback.
2. Per-command RBAC, safe role-aware projections, audience-aware buffered delivery,
   authorization generations, and membership revocation.
3. Mount the new authorized browser-search adapter with authenticated HTTP routes,
   admin-only refresh/rebuild, and explicit final-response rechecks. Add real HTTP
   and disposable PostgreSQL adversarial verification. Preserve the integrated
   own-workspace agent tools.
4. Prove the pinned-SDK attribution seam and fork/queue behavior before attribution UI work.
5. Browser authentication/roles/membership/attribution, then deployment documentation
   and adversarial integration/browser/SDK/native/sandbox release gates.

`design.md` remains the specification. The path checks above are not authentication
or workspace RBAC. Full workspace isolation, outbound revocation and attribution are
not implemented yet. Credential-path attacks now have local real-sandbox coverage;
repeat these gates after production-auth integration and on each deployment target.
