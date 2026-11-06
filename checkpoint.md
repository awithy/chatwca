# Implementation checkpoint

## Task and scope

The user requested: read `./design.md`, start implementation, and work incrementally.
The complete design has been read. It specifies built-in authentication, workspace
RBAC, scoped retrieval, persistent message attribution, and browser/deployment changes.

Twenty increments now implement **part of work packages 1–2 plus workspace-bound agent
history tools and an unmounted authorized browser retrieval adapter from package 4,
unmounted explicit-audience outbound, role-safe projection, command-admission and bounded
history/live-state/rename/close/create/open/fork/rewind/abort/admin-membership execution adapters from package 3, and local real-sandbox credential-path
verification**. Account/session primitives,
membership storage, authorization helpers, auth-file path protection, HTTP/WebSocket auth admission,
and own-workspace agent retrieval are verified. The v10 migration, workspace guards,
configured credential-path protection, and workspace-bound tools are integrated;
authentication and RBAC are **not integrated into the running application**.
Continue incrementally.

## Critical current security status

- Existing startup, HTTP routes, WebSocket upgrades/dispatch, outbound delivery, tools,
  and browser still use the original single-user trust model.
- Setting `CHATWCA_USERS_FILE` now activates credential **path protection only**.
  Neither it nor `CHATWCA_PUBLIC_ORIGIN` requires login or enables RBAC yet.
- Membership persistence, stored-profile invariants, and an authorization service
  exist, but startup account reconciliation and membership transport commands are
  not wired. Authorization enforcement at production request/delivery boundaries,
  required auth-path configuration, scoped browser retrieval, and attribution remain undone.
- Agent history tools now use an immutable runtime-workspace adapter: omitted search
  scope means that workspace, foreign search/read scopes fail before cache IO, and
  global indexing diagnostics are not exposed to the model. This includes unrestricted
  and job runtimes. It does not authorize browser search or enforce session/membership
  revocation at HTTP/WebSocket/delivery boundaries.
- `AuthTransport` now implements standalone HTTP auth routes and WebSocket session
  binding, tested against real transports, but `index.ts` does not instantiate/mount it.
  Its session checks are not workspace RBAC or audience-aware delivery. Integrate only
  alongside complete command/object/delivery enforcement, not as a partial user rollout.
- Credential-path attacks now pass locally against real isolated/managed-egress
  workers, including relocated/global mounts and initial/replacement admission races.
  This is not ordinary-user/authenticated transport verification; repeat after auth
  integration and on deployment targets.
- `BrowserConversationHistory` now provides standalone authenticated-scope search,
  cache read and status with generation checks before retrieval/reranking/completion.
  It is **not mounted** by existing HTTP routes. Its results include server-only
  final-delivery `recheck()` callbacks that future callers must invoke immediately
  before sending. Existing browser search/status remain global and unchanged.
- `AuthorizedOutbound` now provides standalone explicit audiences, original-request
  checks and per-frame authorization receipts through flow-control queues. It is
  **not used by production protocol sends/broadcasts**. Raw outbound flow control now
  supports synchronous delivery checks, but existing callers still pass none. Membership
  subscription removal, access-change notices, production role projections and command
  enforcement remain undone. Bytes already passed to ws/the network cannot be retracted.
- `RoleProjections` now supplies standalone explicit admin/user configuration and
  workspace views with original collection receipts, including empty sets. The new
  `user.workspaces` frame requires its own `workspace-list` audience and the original
  projection recheck through outbound queues. It is **not sent by production routes/
  protocol**; current full config/workspace payloads and command response typing are
  unchanged. Browser rendering and access-change/resync notices remain undone.
- `CommandAuthorization` now supplies standalone deny-by-default admission for every
  current command, trusted ownership/runtime checks, detached command snapshots and
  original receipt rechecks. It is **not called by production dispatch** and is not
  an authorized executor: most guarded IO/side effects, intentional registry transitions,
  production membership dispatch and final-delivery enforcement remain integration work.
  Users cannot use its conversation-abort admission to control job-owned runs.
- `HistoryCommandExecutor` now executes **history.list and conversation.delete only**
  with original command receipts at internal history IO/cache/unlink boundaries and
  final-delivery callbacks. It is **not called by production dispatch**. Most other
  authorized execution and registry transitions remain undone.
  Raw SessionHistory APIs without guards remain trusted internal operations, not an
  authenticated transport path. An already-admitted unlink is not undone on revocation.
- `LiveCommandExecutor` now executes **conversation.state and conversation.rename only**
  with internal registry IO/persistence/publication guards and original final-delivery
  receipts. `AuthorizationService` pins original live Pi session/file identity too,
  including queued same-record replacements. It is **not called by production dispatch**.
  Other registry transitions, prompts, abort/job control, role-safe conversation views
  and production transport/outbound integration remain undone. Already-admitted renames
  are not rolled back on revocation. Guardless registry methods are trusted internal APIs.
- `MembershipCommandExecutor` now executes **workspace.members.list/replace only**
  with genuine command receipts, admin/workspace checks, fresh effective sandbox
  admission for assignment and original final-delivery checks. Listing/clearing work
  during outages. Membership result snapshots also pin the notification generation,
  including empty lists. Shared schemas/browser transport recognize the new frames;
  standalone outbound permits admin-only guarded delivery. The legacy dispatcher
  explicitly rejects both commands. Production dispatch, subscription removal,
  access-change/resync and membership UI are still undone. Existing user queues are
  pruned by committed mutations in standalone tests, never by aborting shared work.
- `CloseCommandExecutor` now executes **conversation.close only** with original
  workspace/session/generation checks captured at admission, exact live identity until
  teardown and an explicit registry-owned live-to-absent transition. Guarded history
  IO and final ack/refresh delivery retain those original checks. A bounded conservative
  identity epoch prevents old close receipts reviving after reopen/close; unrelated
  runtime registrations/replacements can stale completed closes too. Admitted teardown
  always finishes despite revocation; shared lifecycle publication is not submitter-
  scoped. It is **not called by production dispatch**. Other transitions, prompt/abort,
  role-safe conversation views, subscriptions/resync and production wiring remain undone.
- `CreateCommandExecutor` now executes **conversation.create only**, with original
  admission checks across capacity eviction, runtime construction, canonical registration,
  guarded history/state IO and final delivery. Uncommitted candidates are disposed on
  failure; committed runtimes remain shared work despite requester revocation. Exact
  record/Pi/file identity is pinned before shared registration observers run. It is
  **not called by production dispatch**. Open/fork/rewind, prompt/abort execution,
  role-safe conversation views and coherent production integration remain undone.
- `OpenCommandExecutor` now executes **conversation.open only**, preserving genuine
  original admissions across canonical history target checks, capacity eviction,
  runtime construction, registration and guarded history/state IO. Persisted opens
  retire only the absence check at exact registration, retaining original workspace/
  runtime/session/generation checks and pinning committed record/Pi/file identity
  before shared observers. Live opens read the original runtime without construction.
  Pending-open conflicts require fresh admission/retry; stale requests never cancel
  committed shared work. It is **not called by production dispatch**. Fork/rewind,
  prompt/abort, role-safe conversation views and production integration remain undone.
- `ForkCommandExecutor` now executes **conversation.fork only**, retaining the full
  original source/workspace/runtime/session/generation admission and pinning exact
  fork record/Pi/file identity at shared commit. Guarded capacity/construction/Pi fork/
  registration/state/history boundaries reject stale requests; uncommitted candidates
  and artifacts are cleaned up while committed forks remain shared work after revocation
  or state-read failure. Source/capacity reservations are always released. It is **not
  called by production dispatch**. Rewind, prompt/abort, role-safe conversation views,
  subscriptions/resync, attribution and production integration remain undone.
- `RewindCommandExecutor` now executes **conversation.rewind only**, preserving original
  admission through source-preserving fork and exact source close. Only the original
  source-identity check retires at registry-owned removal; original runtime/workspace/
  session/generation checks, exact fork identity and registry absence checks remain
  through canonical source deletion, history publication and final delivery. Committed
  forks and admitted source teardown/unlink remain shared work after revocation. Errors
  can leave both histories or a closed source; there is no destructive rollback of
  shared commits. It is **not called by production dispatch**. Prompt/abort execution,
  role-safe views, subscriptions/resync, attribution and production wiring remain undone.
- `AbortCommandExecutor` now executes **conversation.abort only**, retaining original
  admission and exact live identity at the registry cancellation boundary, after
  successful/failed waits and through final ack delivery. Each pending-abort joiner
  retains its own original checks. Admitted cancellation remains shared despite
  requester revocation; native failures retain terminal teardown semantics. Admin
  job-owned cancellation uses the registry's existing owning-run notification and
  trusted `JobRunner` subscription; ordinary users cannot invoke it. Pending aborts
  are reserved before synchronous status/job observers, closing reentrant duplicate
  cancellation. It is **not called by production dispatch**. Prompt/steer/follow-up,
  attribution, role-safe conversation views and coherent integration remain undone.
- Do not expose this intermediate state as an authenticated multi-user application.
- Do not introduce an absent-auth-service anonymous-admin fallback during integration.

## Implemented files

### Server primitives: `src/server/auth/`

- `accounts.ts`
  - Strict version-1 document and exact account-field validation.
  - Nonempty list, maximum 1,000 accounts, unique IDs/usernames, required admin.
  - Case-sensitive ASCII IDs/usernames matching
    `[A-Za-z0-9][A-Za-z0-9_.-]{0,63}` exactly, including rejection of terminal newlines.
  - Immutable safe principal projections (`id`, `username`, `role`); hashes live in
    private fields and are not serialized with the directory or safe projections.
  - Server-only `passwordHashForUsername()` for the login verifier.
  - Bounded 1 MiB account-file read, regular-file validation, strict UTF-8 decoding,
    and sanitized parse/validation errors without account values or parser causes.
  - Returns both configured and canonical file paths for future protected-path wiring.
- `passwords.ts`
  - Pinned native `argon2@0.45.2` dependency.
  - Exact supported PHC profile: Argon2id v19, memory 65,536 KiB, three iterations,
    parallelism one, 16-byte random salt, 32-byte digest.
  - Strict canonical PHC/base64 validation before native verification; other profiles
    and excessive resource parameters fail closed.
  - Passwords are 1–1,024 UTF-8 bytes, without trimming or normalization. Rejects
    unpaired UTF-16 surrogates by checking UTF-8 round-trip equivalence.
- `login.ts`
  - Asynchronous `LoginVerifier.create()` prepares a real supported-profile dummy hash.
  - Unknown valid usernames take the dummy native-verification path and return the
    same `null` failure as incorrect passwords.
  - Maximum two concurrent verifications; excess attempts are rejected, not queued.
  - Global admission limit: 20 attempts/minute. Malformed input counts toward it.
  - SHA-256 attempt keys, bounded map (1,024 keys), 15-minute retention, per-key
    temporary exponential backoff of 1–60 seconds, and same-key in-flight exclusion.
  - Uses a monotonic clock by default; no source or forwarding-header trust.
- `config.ts`
  - Standalone `loadAuthConfig()` requires users-file and canonical HTTP(S) public origin.
  - Rejects credentials, non-root paths, queries/fragments, normalized-away paths,
    malformed cookie settings, and insecure cookies with HTTPS.
  - HTTP is limited to explicit localhost, `127.0.0.1`, or `[::1]` development origins.
  - Still separate from `src/server/config.ts`; startup does not call it yet.
    The main config only handles optional auth-file path protection in increment 4.
- `sessions.ts`
  - Random 32-byte opaque tokens; only their SHA-256 digests are retained for lookup.
  - Immutable session views contain server-only digest handle, safe principal,
    creation/expiry timestamps, and independent random CSRF material.
  - Fixed 72-hour absolute lifetime, expiry checks on admission, and idle expiry timer.
  - Token rotation replaces the browser's previous session, including across accounts.
  - Logout affects only the presented token, not other device sessions.
  - Revocation subscriptions for eventual socket teardown; a throwing listener does
    not block other listeners. Unsubscribe and idempotent shutdown supported.
  - Limits: 10,000 total sessions, 20 per account. No persistence or membership cache.
  - Transport must recheck `active()` at admission and final delivery; retaining a
    session view is not continuing authorization.

### Increment 2: membership storage and profile guards

- `src/server/database.ts`
  - Schema version **10**, empty `workspace_memberships` migration from v9, reached
    through existing supported migrations; composite key and user-first index.
  - Workspace foreign key cascades on deletion; migration step is transactional.
  - SQLite triggers reject assignments to stored unrestricted profiles, moves of
    memberships to unrestricted workspaces, and unrestricted switches with members.
    SQLite serializes these writes even across connections. No accounts are stored.
- `src/server/membership-repository.ts`
  - `list`, `has`, `workspaceIdsForUser`, atomic `replace`, and `reconcileAccounts`.
  - Exact current configured user IDs only; bounded arrays, unknown/admin/duplicate
    rejection, immutable sorted results. Invalid replacements have no partial effect.
  - Native insert/delete faults roll back entire replacement/reconciliation.
  - Lookups exclude removed/admin accounts even before reconciliation. Reconciliation
    permanently deletes those stale rows, preserving renamed stable-ID accounts.
  - **Startup must explicitly call reconciliation before traffic in a later increment.**
  - These are stored grants, not authorization decisions. Effective sandbox policy,
    sandbox readiness/runtime admission, current session, and trusted conversation
    ownership must still be enforced by the future authorization service.
- `src/server/membership-events.ts`
  - Connection-scoped invalidation subscriptions shared across repository instances.
  - Notifications happen after commit; callbacks must re-read current authorization.
  - Throwing listeners cannot suppress other invalidations; idempotent unsubscribe.
  - Raw SQL and other connections/processes are not notification producers; production
    must continue using the single process-wide connection/repository mutation paths.
- `src/server/workspace-repository.ts`
  - Rejects unrestricted updates with members inside its write transaction using
    `invalid_command`, before changing settings; trigger provides the final SQL guard.
  - Deletion now commits its cascade before publishing workspace invalidation.
  - Membership replace/reconcile and workspace deletion reject outer transactions
    before mutation, to prevent pre-commit notifications followed by outer rollback.
  - Existing live-runtime/busy checks remain unchanged at their existing boundary.
- `tests/unit/membership-repository.test.ts` plus `tests/unit/database.test.ts` updates:
  **21 additional tests** covering validation, persisted reopen, reconciliation,
  notification isolation/order, no-op replacements, cascade, rollback, SQL constraints,
  nested transactions, stored-profile switches, and contending SQLite connections.

### Increment 3: authorization foundations

- `src/server/auth/authorization.ts`
  - Requires explicit active session digest handles and resolves safe principals from
    the startup account directory. No client principal or anonymous fallback input.
  - `requireAdmin`, `requireWorkspaceAccess`, `requireRuntimeAccess`,
    `requireConversationAccess`, `recheck`, and admin-only `replaceMembers`.
  - Ordinary-user access requires current membership, usable effective sandboxed
    policy, and a mandatory server-owned sandbox readiness callback. Admins retain
    global access; runtime usability checks still apply.
  - Immutable access receipts held in a private WeakMap; rechecks reject forged or
    copied receipts and validate current session, membership and policy. They contain
    no workspace settings projection and are not serializable grants.
  - Conservative global membership generation invalidates old user receipts even
    after revoke/regrant (also on unrelated changes). Admins ignore membership
    generation; all receipts detect workspace-summary changes via fingerprints.
  - Resolves live ownership from the registry, rejecting false workspace pairs before
    history IO. Persisted IDs require explicit workspace scope and fresh trusted
    `SessionHistory.resolve()` canonical allow-set, never cached snapshots. Rechecks
    after IO and rejects registry identity changes during or after resolution.
  - Runtime admission rechecks after filesystem/policy IO, and rejects mismatched or
    unrestricted user policies. Registry busy/job-owner checks and successful sandbox
    worker construction/failure handling still remain mandatory caller boundaries.
  - Membership replacement requires admin plus stored/effective sandbox policy,
    readiness and fresh runtime admission; rechecks before synchronous atomic replace.
    Clearing access remains possible during outages. SQLite keeps the final guard.
  - Idempotent dispose unsubscribes invalidations and rejects subsequent admissions.
- `src/shared/errors.ts`: safe `authentication_required`, `forbidden`, and
  `access_changed` codes; production HTTP status mapping is not wired yet.
- `tests/unit/auth-authorization.test.ts`: **37 new tests**, using real SQLite
  memberships/workspaces and scoped history with controlled admission/read delays.
  Covers roles, disjoint grants, stale/forged receipts, sandbox failures, exact trusted
  ownership, cached-history rejection, post-IO revoke/regrant/logout/expiry/outage,
  profile-switch races, and effective assignment admission/validation.

This service is not instantiated by startup or used by transport yet. Callers must
recheck receipts immediately before protected side effects/final delivery and after
relevant waits. Background jobs continue using their separate trusted runtime APIs.
Role projections, generation-aware search, subscriptions and outbound queue enforcement
remain future work; these helpers do not implement them.

### Increment 4: auth-file path protection (integrated, not authentication)

- New `src/server/auth/protected-paths.ts`: `AuthFileProtection` holds private configured,
  canonical, and canonical-parent leaf-alias paths. Frozen path lists, sanitized errors,
  regular-file checks, exact/parent/descendant/alias overlap checks. Canonicalizes
  nonexistent exposed paths through existing parents. Retarget/deletion fails closed;
  atomic replacement at the same canonical filename remains possible.
- `src/server/config.ts`: optional `authFileProtection` created when `CHATWCA_USERS_FILE`
  is present. This validates paths only, **not JSON/accounts/origin/session services**.
  This temporary optional rollout wiring must become required during auth integration;
  it is not a permitted eventual anonymous mode.
- Global read-only mounts plus implicit `/usr` and managed CA binds cannot overlap
  auth paths. Config and startup check before SQLite/listening; per-worker admission
  rechecks global mount canonical identity and protected overlaps.
- `src/server/workspace-repository.ts`: parent-only path authority participates in
  create/update/mount checks and effective policy for both profiles. Persisted overlaps
  become unusable, and `requireAvailable` also rejects them before scoped history IO.
  Runtime admission rechecks policy after asynchronous socket walks.
- `src/server/index.ts`: propagates auth paths to network-helper validation, startup
  probes, worker hidden paths, workspace policy, hook admission, and image admission.
  `src/server/pi-runtime.ts`: parent-only validation before/after initial and replacement
  worker creation, closing a new worker if its post-start check fails. Path names alone
  enter the existing hidden-path handshake; no account data/tokens/credentials do.
- `src/server/job-hook-path.ts`: optional dynamic additional protected paths, revalidated
  at configuration/run admission, alongside the immutable existing exclusions.
- `src/server/conversation-registry.ts`: parent image reads reject protected paths and
  canonical aliases before content IO, use bounded no-final-symlink descriptor reads
  with inode checks, and recheck after IO. Sandboxed paths still go only to workers;
  parent protection identity is checked before/after worker image IO. Production excludes
  data/Pi/hook state as well as credentials.
- `src/server/static.ts`: rejects credential-containing served roots and validates each
  requested asset and SPA index fallback, including percent-encoded/directory aliases.
- **25 additional unit tests**: new `auth-protected-paths.test.ts` (18) and
  `auth-static-paths.test.ts` (3), plus two image tests and two startup wiring tests.
  Real HTTP static tests exercise actual file/alias denial. Startup tests prove probe
  and worker propagation, early exposure rejection, and no API config projection.

Workspace-root allowlists are not actual mounts; an allowlist may contain credentials
if actual admitted workspace/mount subtrees do not. Existing overlaps are unusable,
not silently granted. The path checks do not constrain trusted unrestricted tools or
host administrators, sanitize historical disclosures, or establish transport RBAC.
Real-sandbox protected-path attack verification remains an uncompleted release gate.

### Increment 5: standalone transport authentication boundary (not production-wired)

- `src/shared/auth.ts`: closed TypeBox schemas for login input, safe account summaries,
  session/capability responses, account directory and value-free HTTP auth errors.
- `src/server/auth/transport.ts`: explicitly constructed `AuthTransport` requiring
  config, accounts, verifier, sessions and readiness. No absent-service principal.
  - Router for `/api`: public minimal health and login; session/logout/admin account
    directory routes; all subsequent API paths/verbs require cookie authentication.
    Mount before every protected route/parser; mount its `errors` handler after
    protected routes too for sanitized post-IO failures. Keep static assets separate.
  - Browser-facing Host and exact configured Origin checks for login/mutations/WS,
    no forwarding-header identity trust or permissive CORS. Read Origin may be absent
    but cannot differ. Duplicate security headers are rejected, not normalized into
    an accepted value; auth cookie parsing is bounded to 8 KiB.
  - Host-only HttpOnly, Path=/, SameSite=Strict cookies, absolute 72-hour Max-Age and
    Expires. HTTPS uses Secure `__Host-chatwca_session`; configured local HTTP uses
    `chatwca_session`. Session JSON contains only safe identity, expiry, capabilities
    and intended per-session CSRF material, never bearer tokens/digest handles/hashes.
  - Login JSON bounded to 8 KiB, decompression disabled, strict media/schema checks,
    sanitized parser/native errors, equivalent credential failures, bounded verifier
    admission and safe Retry-After mapping. No-store on all API responses through it.
    Disconnected/not-ready responses cannot issue sessions after native verification.
  - Constant-time CSRF header check plus Origin on all authenticated HTTP mutations;
    supplied types/bodies must be JSON (empty operations can omit Content-Type).
    Downstream routes retain their own size/schema bounds and authorization checks.
  - Cookie-only lookup; no URL/header bearer or client-selected identity acceptance.
    Login replaces the browser's old token across accounts; failed login preserves it.
  - Private WeakMap associations plus explicit request/socket session recheck helpers
    for asynchronous completion and final delivery. These are not workspace grants.
  - `/ws` admission rejects missing Origin and query strings; binding rechecks the
    exact service-owned active session view before protocol registration. Logout,
    rotation, shutdown and scheduled expiry close associated sockets (4401), with a
    one-second forced-termination bound for uncooperative peers. Other devices survive.
    Revocation removes socket associations immediately, but callers must still check
    command queues and final delivery. No shared work is aborted by this component.
- `tests/unit/auth-transport.test.ts`: **30 additional real HTTP/WS tests**, including
  real Argon2 login/unknown-user paths, proxy cookie flags, safe schema projections,
  origin/CSRF/spoofing/duplicate-cookie rejection, parser redaction and size bounds,
  rotation/logout/device isolation, idle expiry, shutdown, revoke-before-bind,
  disconnected/not-ready login races, downstream error sanitization and in-flight
  HTTP response suppression.

In increment 5 the production server, protocol, search/tools and browser were unchanged. This module
is deliberately not mounted before per-command authorization, role projections and
outbound enforcement exist. Required account/config loading and startup membership
reconciliation remain undone. This increment introduces no deployable anonymous-admin
bypass or partial authenticated-user mode. Real-sandbox release gates remain open.

### Increment 6: workspace-bound agent history (integrated prerequisite)

This increment deliberately completes a bounded package-4 prerequisite rather than
mounting authentication ahead of command/object/search/delivery enforcement.

- New `src/server/search/workspace-service.ts`: parent-owned
  `WorkspaceConversationHistory` captures a required exact workspace ID in a private
  field. Closed request validation, omitted-search default to that workspace,
  foreign search/read rejection before service IO (including cursor continuations),
  and final response-identity checks. No account identity, membership list, or global
  scope can be supplied by a model. It is not browser/session authorization.
- `src/server/search/tools.ts`: factories now require the bound adapter, not a raw
  process-global search service. Preserve output budgets, cancellation, cursor
  semantics, reranking opt-out/fallback, and safe errors. Descriptions/guidelines now
  promise own-workspace history only.
- `src/server/pi-runtime.ts`: constructs the adapter from the canonical captured
  runtime policy for both parent-owned tools, including unrestricted/admin and job
  runtimes and SDK fork reconstruction. No most-recent-submitter scope or fallback.
- `src/server/search/service.ts`: workspace freshness exposes lifecycle availability
  only, without consulting global indexer diagnostics. The adapter also defensively
  removes aggregate freshness from read results. Per-workspace indexing status is
  not tracked: `indexing: false`, `lastSucceededAt: null`, `errorCode: null`, and
  `errorCount: 0` deliberately report no corpus diagnostics, not full-index coverage.
  Tools never call global counts/status. Browser search/status remain unchanged.
- Strict sandbox prompts and browser disclosures describe own-workspace history and
  parent/provider execution. Updated README and history/SDK/sandbox operations docs.
- **13 additional unit tests**: new `workspace-conversation-history.test.ts` (12)
  plus scoped lifecycle-freshness coverage in `search-service.test.ts`. Tests cover
  required/invalid IDs, foreign/missing/injected scope, immutable default capture,
  valid foreign cursor rejection, response mismatch suppression, redacted metadata,
  and two disjoint retrieval/reranking scopes with duplicated session IDs.
- Existing tool/startup/UI fixtures now use explicit workspace adapters. Three new
  pinned-Pi runtime tests (one per profile) reject forged scopes before parent/worker
  IO and preserve own scope after fork. Real isolated/managed-egress sandbox cases
  now also assert foreign tool scopes fail without reaching cache or worker IO.

No startup auth/RBAC, browser search authorization, membership-sensitive search
receipts/generations, or attribution are added. Global indexing and browser global
search retain their prior behavior. Real-sandbox auth-file attack gates remain open;
passing the focused history-tool sandbox tests is not evidence for those gates.

### Increment 7: real-sandbox credential-path verification

This bounded increment adds a missing release-verification prerequisite; no production
runtime/authentication behavior changes. `tests/integration/sandbox-auth-paths.test.ts`
is included in `npm run test:sandbox-real` and provides **16 adversarial tests**, paired
across isolated and managed-egress profiles:

- Real Pi/repository/Bubblewrap/helper execution, with synthetic accounts/model
  responses only. No production data, external database or paid inference.
- Workspace, relocated `/mounts/reference`, and global read-only mount attacks:
  direct paths, absolute/relative symlinks, file aliases, directory aliases, model
  `read`/`bash`, and the worker file-reader boundary used for sandbox images. Safe
  mounted data remains readable to rule out broken-worker false positives.
- Credential-containing workspace roots, RO/RW workspace grants and global mounts
  are denied, including forged runtime policies and source aliases.
- Parent auth environment/cookie/CSRF/hash canaries stay out of workers and tool
  results/model-session content. Credential file contents remain unchanged.
- Atomic same-filename replacement preserves protection across worker restart, with
  distinct worker network namespaces. Retargeted mount sources leave existing binds
  on safe old directories but prevent replacement; credential alias changes also
  fail replacement. Restoring the alias cannot revive a terminal runtime.
- Real initial and replacement workers are closed when a deterministic credential
  alias mutation fails post-handshake admission, before runtime availability.

The fixture supplies the same parent-only validation hook as `index.ts`; existing
startup unit tests verify production propagation. These tests are not real HTTP image
route, authenticated-user runtime, session/membership revocation, or RBAC verification.
New tests pass a separate strict NodeNext typecheck (normal test tsconfig excludes
integration/unit files). Updated auth progress and Bubblewrap operations/acceptance
mapping; no dependency changes beyond adding the test to a package script.

### Increment 8: authorized browser retrieval prerequisite (not production-mounted)

- `src/server/auth/authorization.ts`: new immutable workspace-list receipts backed
  by a private WeakMap, capturing current authorized IDs only. Empty sets and
  multi-workspace results now have session/membership-generation and complete
  visible-workspace fingerprint rechecks. Users require membership, usable effective
  sandbox policy and actual readiness; admins retain global workspace access.
- New `src/server/search/access-scope.ts`: parent-only workspace IDs/recheck option,
  separate from closed browser/model JSON. Snapshots/freeze arrays and callbacks,
  rejects invalid/duplicate IDs, and redacts policy failures. The existing raw
  parent service API is trusted internal access, not an absent-auth admin fallback.
- New `src/server/search/browser-service.ts`: required authorization dependency and
  active session digest handle on every search/read/status. Foreign explicit scopes
  fail before cache/provider IO. Omitted search scope means the captured authorized
  set; no grants yields empty results/counts and no embedding/cache/provider IO.
  Cached read identities and cursors reauthorize each request; cached ownership is
  not authority to open a live runtime or filesystem history. Returns `{ response,
  recheck }`: future transport callers must recheck immediately before final send.
- `src/server/search/query.ts`: scopes intersect registrations before lexical/vector
  retrieval. Stage checks before downstream IO/after awaits prevent revoked excerpts
  from reaching rerankers. Rejects foreign workspace/revision candidates before
  fusion/reranking and unsubmitted reranker objects before serialization.
- `src/server/search/rerank.ts`: passes the scope recheck through actual pinned-Pi
  deferred provider dispatch, closing the microtask gap after query admission.
  Rechecks on completion/failure; revocation cannot become optional local fallback.
- `src/server/search/service.ts`: propagates scopes, defends read/result identities,
  scopes status counts by current revisions, skips empty count IO, redacts global
  diagnostics for scoped status/read. Admin browser status keeps global diagnostics
  with session/set rechecks. Lifecycle-only freshness remains explicitly undisclosed
  corpus coverage. Browser response budgets include added freshness metadata.
- **42 new tests**: `browser-conversation-history.test.ts` (23),
  `search-access-scope.test.ts` (11), plus six authorization collection tests and two
  real Pi-reranker dispatch tests. Real SQLite memberships/workspaces and sessions;
  synthetic cache/embedding/reranking IO. Covers disjoint scopes with duplicate
  session IDs, no grants, spoofed scope/session, valid cursor denial after revocation,
  scoped counts, failure redaction, foreign/stale candidates, pre-provider microtask
  races, and revoke/regrant at embedding/retrieval/rerank/read/count waits. Logout,
  expiry, sandbox outage/policy changes invalidate completion and final delivery.

No startup/auth mounting, protocol/RBAC/delivery integration, browser UI or attribution
is added. Existing HTTP search/status routes still use their original trust model;
this adapter must replace their raw service access during coherent auth integration.
It does not implement HTTP command RBAC, live conversation ownership or image access.
Already-admitted/dispatched model work is not cancelled by these authorization checks.

### Increment 9: explicit outbound audiences and guarded queues (not production-mounted)

- New `src/server/auth/outbound.ts`: `AuthorizedOutbound` requires an active server
  session digest handle, authorization, sessions and membership notifications for
  each socket. No absent-service/anonymous principal or default broadcast audience.
  - Authenticated-wide frames are limited to ready/shutdown notices; full workspace
    configuration and all job payloads are admin-only. History/state/conversation
    events require current workspace access and matching envelope/nested identities.
    Unknown audiences/types, malformed wire payloads and extra fields fail closed.
  - Ack/error frames require exact request-recipient correlation and a synchronous
    original-request recheck. All correlated data results also require the original
    request's receipt check; a newly acquired grant alone misses IO revoke/regrant.
    Trusted source resolution and safe role/error projections remain caller duties.
  - Closed wire snapshots are detached from producer objects before policy selection;
    queued audience/callback identities are captured. Coalescing cannot retain an old
    check for new bytes or change payload ownership. Native async checks fail closed
    without leaving rejected promises unhandled.
  - Workspace receipts survive enqueue through final synchronous `ws.send` admission.
    Session revocation disposes its flow; membership notifications eagerly discard
    stale application frames, including conservative unrelated user generations.
    Policy/readiness changes are also checked during backpressure and final writes.
    Admins ignore membership-only generations; other device sessions survive logout.
- `src/server/outbound-flow.ts`: optional parent-owned synchronous checks at admission
  and immediately before socket writes, queue pruning while blocked, exact byte
  accounting during synchronous expiry/disposal, and preserved coalescing/budgets/
  ordering/slow-client behavior. Existing raw unguarded callers stay on the original
  constant-time enqueue path; raw flow control is not an authentication service.
- **32 new tests**: new `auth-outbound.test.ts` (26) and six flow-control cases.
  Real SQLite memberships/workspaces and real sessions with deterministic pressure;
  disjoint users/admins/duplicate conversation IDs, missing audiences, role payloads,
  nested mismatches, stale original receipts, revoke/regrant, logout/rotation/expiry,
  device isolation, policy/readiness changes, snapshots and coalescing. A real
  HTTP-upgrade/WebSocket fixture composes `AuthTransport` cookie/session binding and
  this adapter, proving revoked blocked bytes are not sent and other clients continue.
  The fixture issues explicit synthetic test sessions; it does not verify passwords.

The adapter is **not mounted** by `WebSocketProtocol`. Existing command execution,
subscriptions and broadcasts still lack auth/RBAC. No production startup/HTTP/protocol
wiring, UI, access-change notifications or attribution were added. Future integration
must route every send/broadcast/shutdown frame through this adapter, supply original
request receipts, clear revoked subscriptions and resynchronize/retry discarded results.
This component never aborts shared work; `AuthTransport` owns session socket teardown.
Bytes already handed to ws/network cannot be recalled. Real authenticated ordinary-user
runtime/HTTP/image boundaries remain unverified; previous sandbox path gates are not
repeated by these transport tests.

### Increment 10: role-safe projections and user list delivery (not production-mounted)

- New `src/server/auth/projections.ts`: `RoleProjections` requires authorization,
  the same trusted workspace repository, and a parent-owned public-settings supplier.
  Every call takes an active server session digest handle, never client role/scope.
  - Config returns the new role-discriminated `{ role, config }` contract. Admins
    retain full public settings. Users receive explicit image limits, search lifecycle
    capabilities and static disclosure codes, without reading/serializing admin-only
    settings or copying unexpected nested search diagnostics.
  - Workspace lists capture the complete authorization collection (sorted by ID).
    Admins retain full summaries; `user.workspaces` includes identity/name,
    availability, effective sandbox/network mode, boolean HTTP/history-tool
    capabilities and stable disclosures. No host/session paths, mounts, policy sets,
    destination rules, arbitrary tool catalogs or membership/account enumeration.
  - Closed-schema, detached, recursively frozen snapshots return `{ response,
    recheck }`. Callers must send only `response` and preserve `recheck` for final
    delivery. Empty/multi-workspace views keep original generation/fingerprint checks.
- `src/shared/protocol.ts`: separate user config/workspace schemas, role-config
  response union, disclosure codes, and distinct closed `user.workspaces` frame.
  Existing command response mappings remain unchanged until coherent dispatch/UI
  integration; the production dispatcher still returns its original full views.
- `src/server/auth/outbound.ts`: explicit `workspace-list` audience for user-only
  complete-set views. Rejects foreign, duplicate, missing, full-admin and other-audience
  payloads. Requires original projection rechecks for **every** list, correlated or
  not, captures another collection receipt at admission, and retains both through
  final writes. Membership invalidation eagerly drops stale queued/empty lists.
- **28 new tests**: `auth-projections.test.ts` (18) plus ten outbound collection
  cases. Real SQLite memberships/workspaces and sessions, deterministic pressure;
  disjoint/admin/empty scopes, never-touch admin fields, nested allowlists/freeze,
  sanitized settings errors, original receipts, complete-set validation, pre-enqueue
  and blocked revoke/regrant, hidden-setting changes, logout/expiry and sandbox outage.

This prerequisite does not mount production startup/auth/config/commands/delivery,
change browser UI, implement membership commands/subscription removal/access-change
notices, or add attribution. Stable disclosure codes need future browser text/rendering.
Conversation/history/image payloads still require trusted object authorization, not
just role projections. No authentication or ordinary-user rollout is enabled.

### Increment 11: deny-by-default command admission (not production-mounted)

- New `src/server/auth/commands.ts`: `CommandAuthorization` requires authorization,
  the same trusted registry's job-owner source, and an active server session digest
  handle on every admission. There is no client principal/scope or absent-service path.
  - Explicit exhaustive policy for all **25 current commands**: workspace CRUD and
    every job command/read are admin-only; workspace lists keep complete-set receipts
    including empty sets; history requires current workspace access.
  - Conversations use trusted registry/scoped canonical history ownership. Mismatched
    workspace pairs fail before history/runtime IO; persisted open/delete require
    explicit workspace scope and cannot use cached listings. Shared members keep all
    permitted chat actions without per-author ownership checks.
  - Create/open/fork/rewind require fresh runtime policy admission, checking original
    receipts on successful and failed IO, policy identity and user sandbox profile.
    No sandbox failure fallback. Admitted policies/canonical persisted paths remain
    in private records and are available only through rechecking server-only getters.
  - Existing interactive job-owner rules are checked at admission and recheck. Users
    may read job output but cannot use conversation abort to reach the job service;
    admins retain that abort behavior. Other job-owned mutations stay busy for both.
  - Closed-schema detached recursively frozen command snapshots, safe principals and
    private WeakMap receipts. Copied/other-service receipts fail; later rechecks catch
    logout/expiry, revoke/regrant, policy/outage, registry replacement and job ownership.
- New `tests/unit/auth-commands.test.ts`: **58 tests**, real SQLite/workspaces/
  memberships, real accounts/sessions/scoped history, controlled runtime/history IO.
  Every wire command is exercised for admin/assigned/disjoint users. Covers injection,
  snapshots, receipt forgery, empty sets, fresh persisted ownership, shared mutations,
  job control, policy faults and queued/admission races. No command mutation executes
  in these tests; fake execution callbacks prove stale receipts reject before action.

This is **admission only**, not production command enforcement. The legacy dispatcher
still lacks guarded reads/mutations after its awaits and must not be wrapped with just
one pre-dispatch check. Future execution must use the exact frozen command, recheck
before protected actions/after waits and preserve original receipts through outbound
queues. Intentional open/close/rewind invalidates conversation identity receipts too;
handle those transitions explicitly without reacquiring grants and losing original
session/workspace/generation checks. No startup/HTTP/protocol/delivery/UI/attribution
wiring, membership commands or subscription/access-change notices are introduced.
No authenticated multi-user rollout is enabled, and real authenticated ordinary-user
runtime/HTTP/image boundaries remain unverified.

### Increment 12: guarded history command execution (not production-mounted)

- New `src/server/auth/history-commands.ts`: `HistoryCommandExecutor` requires genuine
  `CommandAuthorization` receipts and the same trusted workspace/history services.
  Executes **history.list and conversation.delete only** using the frozen admitted
  command. Unsupported commands, copied and foreign-service receipts fail closed;
  there is no legacy fallback or client/absent-service principal path.
  - Rechecks queued admissions before IO, on successful/failed waits, before result
    serialization and through returned original-receipt `recheck()` callbacks. Returns
    detached recursively frozen response/history data for future authorized delivery.
    Callers must preserve the original check for deletion's refreshed-history broadcasts.
  - Persisted delete pins the original canonical file; a fresh ID resolving to another
    file cannot delete its replacement. Registry identity changes and live writers
    reject; job-owner rules from admission remain enforced.
- `src/server/session-history.ts`: optional parent-only synchronous operation guards
  for list/refresh/resolve/delete, captured before IO. Rechecks around canonicalization,
  before Pi listing, after listing/normalization, before publishing latest snapshots,
  and immediately before `unlink`, including failed-IO paths. Async/non-void guards
  fail closed without unhandled native promises. Raw guardless APIs are still trusted
  internal operations, not permission for browsers to use them without authentication.
- `src/server/auth/authorization.ts`: persisted conversation resolution now passes its
  original workspace receipt into internal history IO/cache publication as well.
- **38 new tests** in `tests/unit/auth-history-commands.test.ts`: real SQLite memberships,
  accounts/sessions and pinned-Pi native JSONL persistence/workspace-local listing,
  controlled listing waits/unlink faults, and trusted registry lookup fixtures.
  Covers shared/disjoint/admin access, queued revoke/regrant/logout/expiry/outage/settings
  changes, successful/failed IO, stale-cache suppression, canonical target remapping,
  runtime appearance, live/job rules, final synchronous unlink admission, post-unlink
  revocation/failure, frozen snapshots and retained original delivery checks.

No production startup/HTTP/protocol/outbound mounting, registry-transition executor,
worker/runtime construction, membership commands, UI or attribution was added. Other
commands remain unsupported by this authorized executor. These are not real authenticated
ordinary-user runtime/HTTP tests. Revocation after an admitted unlink suppresses later
completion/refresh/delivery; it cannot undo that shared side effect. Full application
command enforcement and all prior multi-user rollout warnings remain in force.

### Increment 13: guarded live state and rename (not production-mounted)

- New `src/server/auth/live-commands.ts`: `LiveCommandExecutor` requires genuine
  `CommandAuthorization` admissions and the same trusted registry. Executes only
  **conversation.state and conversation.rename**, using frozen commands. Copied or
  foreign receipts and unsupported commands fail closed with no legacy fallback.
  - Rechecks before protected work, on successful/failed waits, before serialization
    and through returned `{ response, recheck }` envelopes. Detached deeply frozen
    states retain original workspace/session/generation and exact live Pi identity
    through final-delivery queues. Rename reports the affected workspace for future
    guarded history/search invalidation; callers retain those integration duties.
- `src/server/conversation-registry.ts`: optional synchronous parent-only guards on
  state/rename. Captures callbacks and pins registry record, Pi session and session
  file across IO. Rechecks around `access`, durability/title/LRU updates, history
  refresh, serialization and immediately before native Pi `appendSessionInfo`.
  Async/non-void guards fail closed. History refresh callbacks may receive/forward
  original guards into `SessionHistory`; revocation is not swallowed as best-effort
  failure. Background refreshes stay trusted shared work, not submitter-scoped work.
- `src/server/auth/authorization.ts`: snapshots original live Pi session/file values
  (not just a mutable record reference), detecting same-record replacements while
  commands are queued. Intentional transitions still require explicit execution.
- **37 new tests** in `tests/unit/auth-live-commands.test.ts`: real SQLite workspaces,
  memberships/accounts/sessions, actual registry and pinned Pi runtimes/JSONL. Model
  responses and sandbox worker startup are synthetic; no real sandbox processes or
  production provider access. Shared/disjoint/admin access, queued and successful/
  failed IO revocation/logout/expiry/outage/settings races, history-cache publication,
  final append checks/faults, post-rename revocation, no-op rename, close/same-record
  identity races, frozen snapshots, malformed guards, forged receipts, job rules and
  original final delivery are covered.

This bounded executor is not mounted by production dispatch and does not implement
registry transitions, prompt/abort execution, membership commands, subscriptions,
role-safe conversation projection, startup/HTTP/WS/outbound wiring, UI or attribution.
An already-admitted rename may persist before revocation; it is not undone, while
later completion/refresh/delivery is suppressed. Guardless registry calls remain
trusted internal APIs. These tests are not real ordinary-user sandbox/HTTP isolation
verification. No authenticated multi-user rollout is enabled.

### Increment 14: guarded admin membership commands (not production-mounted)

- New `src/server/auth/membership-commands.ts`: `MembershipCommandExecutor` executes
  **workspace.members.list and workspace.members.replace only** from genuine frozen
  `CommandAuthorization` admissions. Copied/foreign receipts and unsupported commands
  fail closed. Requires the same trusted authorization service, with no legacy fallback.
  - Admin-only admission pins original workspace settings. Nonempty assignments use
    the existing authorization service's fresh effective sandbox/runtime admission and
    synchronous atomic repository replacement. Lists/clearing remain available during
    outages. Queued work and successful/failed waits retain original command checks.
  - Returns a fresh authoritative detached/deeply frozen `{ response, recheck }`.
    Callers must retain the original command check AND membership snapshot check
    through final delivery. Post-commit logout suppresses completion, not revocation.
- `src/server/auth/authorization.ts`: admin-only `listMembers()` returns immutable
  IDs plus session/workspace/generation checks. Empty lists and revoke/regrant cannot
  revive buffered editor snapshots; any membership change conservatively stales them.
  Failed synchronous listing rechecks too. Raw repository APIs remain trusted internal.
- `src/server/auth/commands.ts`: explicit policies now cover all **27 wire commands**;
  membership operations require admin before protected IO. A parent-only rechecking
  `sessionHandle()` getter exposes the service-owned digest handle to guarded executors;
  private receipt records retain it, never serialized admissions or wire responses.
- `src/shared/protocol.ts`: closed bounded list/replace schemas and correlated admin
  `workspace.members` response with exact workspace ID and unique configured user IDs.
  No account-directory/username/hash/principal fields. `AuthorizedOutbound` permits
  the result only with admin audience and original response check. The browser transport
  checks exact workspace correlation but no membership UI is enabled.
- `src/server/protocol.ts`: explicitly rejects both new commands in the unguarded
  legacy dispatcher; no anonymous membership path is introduced while auth is unmounted.
- **43 additional tests**: new `auth-membership-commands.test.ts` (37), two additional
  exhaustive admission cases, two legacy dispatcher denials and two browser transport
  correlation cases. Real SQLite/accounts/sessions, synthetic runtime-policy admission
  and deterministic outbound pressure. Covers pre-IO role denial, immutable snapshots,
  bad IDs/rollback, outage/clearing, queued and in-flight logout/expiry/policy races,
  post-commit logout, generation-safe empty/stale/revoke-regrant results, admin-only
  delivery and committed revocation pruning across multiple user sessions. No runtime
  abort/ownership path is invoked by membership administration.

Production startup/HTTP/WebSocket/dispatcher/outbound integration, subscription removal,
access-change/resync, membership UI, other protected command execution/transitions and
attribution remain undone. This is not authenticated ordinary-user runtime/HTTP isolation
verification. Workers, protected paths, dependencies and deployment config are unchanged.
No authenticated multi-user rollout is enabled.

### Increment 15: guarded close transition (not production-mounted)

- New `src/server/auth/close-command.ts`: `CloseCommandExecutor` executes
  **conversation.close only** from genuine frozen `CommandAuthorization` admissions.
  Copied/foreign receipts and unsupported commands fail closed; no legacy fallback.
  Pins original live record/Pi/file identity and retains an additional original
  workspace receipt captured during admission, never a new post-IO grant.
- `src/server/conversation-registry.ts`: optional synchronous `ConversationCloseGuard`
  checks immediately before admitted teardown, refuses to join another request's
  pending close, and explicitly notifies the executor after removal, before guarded
  history refresh. Busy, job ownership and fork reservations remain enforced.
  Once admitted, resource disposal and shared lifecycle events finish despite logout/
  revocation; stale request refresh/cache publication/completion is suppressed. Native
  disposal faults still remove the record under existing semantics and return errors.
- Original post-close authorization plus a registry-owned absence receipt survive final
  delivery. A bounded conservative identity epoch detects reopen/close ABA; any runtime
  registration/replacement, even unrelated, can stale earlier close results. Future
  transport must retry/resync discarded results rather than revive them with new grants.
  Guard callbacks are captured before waits and async/non-void checks fail closed.
  Guardless registry operations remain trusted internal APIs, not an authenticated path.
- Returns detached/frozen ack, affected workspace and original `recheck()` callback for
  future authorized response and request-derived refresh delivery. Registry lifecycle
  events remain shared trusted events; production recipients still need authorization.
- **41 new tests** in `tests/unit/auth-close-command.test.ts`: actual SQLite/memberships/
  accounts/sessions/registry and pinned-Pi persistence; synthetic worker startup/model
  output. Shared/disjoint/admin access, invalid/forged receipts, frozen snapshots,
  queued and disposal/history waits with revoke/regrant/logout/expiry/outage/settings
  changes, shared cleanup after revocation, native faults, guarded history publication,
  final teardown checks, same-record identity races, busy/job/fork/pending-close rules,
  reopen/close ABA, malformed/captured guards and guarded outbound backpressure.

Production startup/HTTP/WS/dispatcher/outbound remains unmounted; other registry
transitions, prompt/abort execution, role-safe conversation projection, subscriptions/
access-change/resync, browser UI and attribution remain undone. These are not real
ordinary-user sandbox/HTTP verification. Workers/path protection, dependencies and
deployment configuration are unchanged. No authenticated multi-user rollout is enabled.

### Increment 16: guarded create transition (not production-mounted)

- New `src/server/auth/create-command.ts`: `CreateCommandExecutor` executes
  **conversation.create only** from genuine frozen `CommandAuthorization` admissions
  and the original admitted runtime policy. Copied/foreign/unsupported receipts fail
  closed; no new post-IO grant or legacy fallback is used.
- `ConversationRegistry.create()` accepts a synchronous parent-only
  `ConversationCreateGuard`. Original checks cover capacity queues/eviction, factory
  construction, canonical registration IO, synchronous final insertion, guarded history
  refresh and state serialization. Failed IO and cleanup paths recheck as well.
  Capacity eviction already admitted finishes as shared work; revocation prevents the
  next construction. Reservations are released on failure.
- Registration pins the exact record/Pi/file identity before shared observers run.
  A guarded fresh create cannot borrow an existing writer's duplicate identity.
  Uncommitted candidates are disposed even after revocation; committed runtimes and
  lifecycle publication remain shared work rather than being torn down for a stale
  requester. Post-commit history-cache publication/completion/delivery is suppressed.
  Guard callbacks are captured before waits; non-void/async callbacks fail closed.
- Returns detached/frozen state, affected workspace and original `recheck()` callback
  for future final delivery and request-derived refresh. Conversation role projections,
  authorized shared lifecycle delivery and transport resynchronization remain required.
- **49 new tests** in `tests/unit/auth-create-command.test.ts`, using actual SQLite,
  accounts/sessions, registry and pinned Pi; synthetic worker startup and no provider
  inference. Covers shared/admin/disjoint access, frozen/forged receipts, queued and
  construction/canonicalization/history waits, revoke/regrant/logout/expiry/outage/
  settings races, capacity cleanup, final insertion, duplicate/mutable identities,
  shared observer revocation, callback capture/validation, final-delivery identity
  and outbound backpressure. Full unit suite: **105 files, 2,008 tests passed**.

Production startup/HTTP/WS/dispatcher/outbound remains unmounted. Open/fork/rewind,
protected prompt/abort, role-safe conversation views, subscriptions/resync, browser UI
and attribution remain undone. These are not real authenticated ordinary-user sandbox/
HTTP tests. Workers/path protection, dependencies and deployment configuration are
unchanged. No authenticated multi-user rollout is enabled.

### Increment 17: guarded persisted/live open (not production-mounted)

- New `src/server/auth/open-command.ts`: `OpenCommandExecutor` executes
  **conversation.open only** from genuine frozen admissions and original runtime
  policy. Copied/foreign/unsupported receipts fail closed, without legacy fallback.
- Persisted opens pin the canonical file from original scoped history resolution and
  expected conversation ID. `ConversationRegistry.open()` accepts a synchronous
  parent-only `ConversationOpenGuard` covering canonicalization, capacity queues/
  eviction, runtime construction, registration, final insertion, guarded history
  refresh and state IO, including failed waits and cleanup. Guarded registration
  rejects canonical leaf remapping before publishing a different file owner.
- `CommandAuthorization.openWorkspaceRecheck()` retains original workspace/runtime/
  session/generation receipts after the executor retires only the absent-conversation
  check at exact registry commit. Committed record/Pi/file identity is pinned before
  shared observers run. Live opens keep their original conversation receipt and do
  not construct another runtime. No fresh post-IO grant replaces original admission.
- Guarded opens reject other pending opens, requiring fresh admission/retry rather
  than borrowing another request's runtime/authorization. Uncommitted candidates are
  disposed and pending ownership/capacity released on failure; committed runtimes and
  lifecycle publication remain shared work after revocation. Stale refresh/cache
  publication/completion/delivery is suppressed. Callback/expected ID capture and
  synchronous-void validation prevent mutable/async guard bypasses.
- Results are detached/frozen state envelopes with affected workspace and original
  `recheck()` for future final delivery. Role-safe projections, authorized shared
  lifecycle delivery, subscriptions/resync and production mounting remain required.
- **55 new tests** in `tests/unit/auth-open-command.test.ts`: actual SQLite, accounts,
  sessions, registry and pinned-Pi JSONL; synthetic worker startup and no inference.
  Covers shared/admin/disjoint access, immutable/forged/foreign receipts, queued and
  successful/failed construction/canonical/registration waits, revoke/regrant/logout/
  expiry/outage/settings races, target/identity remapping, final insertion, observer
  races, pending-open conflicts, capacity cleanup, guarded history-cache publication,
  captured/malformed guards and final-delivery/backpressure checks.

Production startup/HTTP/WS/dispatcher/outbound remains unmounted. Fork/rewind,
protected prompt/abort, role-safe conversation views, subscriptions/resync, browser UI
and attribution remain undone. These are not authenticated ordinary-user HTTP/runtime
verification. Workers/path protection, dependencies and deployment config are unchanged.
No authenticated multi-user rollout is enabled.

### Increment 18: guarded source-preserving fork (not production-mounted)

- New `src/server/auth/fork-command.ts`: `ForkCommandExecutor` executes
  **conversation.fork only**, from genuine frozen admissions and the original runtime
  policy. Source identity never transitions, so its full original receipt remains
  required through final delivery alongside the exact committed fork identity. No
  fresh post-IO grant or legacy fallback is used.
- `ConversationRegistry.fork()` accepts a parent-only `ConversationForkGuard` across
  capacity queues/eviction, temporary runtime construction, Pi fork admission/completion,
  canonical registration/final insertion, state IO and guarded history/cache publication,
  including failed waits. Source record/Pi/file identity is pinned. Source reservations
  still block prompt/close/eviction; busy/job/target/policy rules remain enforced.
- Uncommitted candidates and fork artifacts are cleaned up on failure and reservations
  released. Already-admitted Pi copy/replacement and cleanup may finish after revocation;
  stale requests cannot register, publish request-derived caches or complete/deliver.
  At exact registration, fork identity is pinned before shared observers and temporary
  ownership is promoted to the registry. Committed forks/lifecycle publication remain
  shared work after requester revocation or state IO failure; never cancel/unlink them
  merely for stale completion. Guardless trusted callers retain legacy snapshot-failure
  rollback. Callback capture and synchronous-void validation fail closed.
- Detached/frozen state/editor-text envelopes retain original final-delivery `recheck()`.
  Role-safe views, subscriptions/resync and authorized shared events remain integration
  work. Fork attribution metadata preservation is not implemented by this increment.
- **69 new tests** in `tests/unit/auth-fork-command.test.ts`: actual SQLite, accounts,
  sessions, registry and pinned-Pi JSONL/forks; synthetic worker startup, no inference.
  Covers roles/disjoint scopes, immutable/forged receipts, queued and successful/failed
  construction/Pi replacement/registration waits, revoke/regrant/logout/expiry/outage/
  settings races, source/target identity/canonical remapping, final insertion/observers,
  capacity/source protection/cleanup, cancelled/duplicate forks, job/busy/target rules,
  guarded history-cache publication and original outbound backpressure.

Production startup/HTTP/WS/dispatcher/outbound remains unmounted. Rewind, protected
prompt/abort, role-safe conversation views, subscriptions/resync, browser UI and
attribution remain undone. These are not authenticated ordinary-user HTTP/runtime
verification. Workers/path protection, dependencies and deployment config are unchanged.
No authenticated multi-user rollout is enabled.

### Increment 19: guarded rewind orchestration (not production-mounted)

- New `src/server/auth/rewind-command.ts`: `RewindCommandExecutor` executes
  **conversation.rewind only** from genuine frozen admissions and the original runtime
  policy. Uses existing guarded fork, close and history APIs; no legacy fallback or
  fresh post-IO grant. Resolves the original exact live file through fresh scoped
  canonical history before construction, then forks before closing/deleting the source.
- `CommandAuthorization.rewindWorkspaceRecheck()` captures all original checks except
  source conversation identity. The executor retains full admission until exact
  registry-owned source removal, then retains original workspace/runtime/session/
  generation checks plus exact fork identity and the registry's conservative absence
  receipt. Reopen/close ABA, same-record identity changes and revoke/regrant cannot
  revive old results. The original canonical source file is pinned through deletion.
- Exact fork record/Pi/file identity is captured at registration before shared observers.
  Uncommitted work uses existing fork cleanup; committed forks remain shared on stale
  completion/state faults. Admitted source teardown finishes after revocation, but
  stale requests cannot admit subsequent unlink, publish caches or deliver results.
  Already-admitted unlink cannot be undone. Failures may leave both histories or a
  closed source, never roll back committed shared work just for requester revocation.
- Detached/frozen state/editor text/history results return original `recheck()` for
  response and request-derived refresh delivery. No production mounting, role-safe
  conversation projection, shared-event audiences, resync or attribution is added.
- **78 new tests** in `tests/unit/auth-rewind-command.test.ts`, actual SQLite, accounts,
  sessions, registry and pinned-Pi JSONL/forks; synthetic worker startup, no inference.
  Covers shared/admin/disjoint access, immutable/forged receipts, queued and successful/
  failed history/construction/deletion waits, revoke/regrant/logout/expiry/outage/
  settings races, exact source/fork identity and canonical target remapping, fork
  observer/state faults, teardown faults and post-admission completion, original cache
  receipts, final unlink checks, reopen/close ABA, post-unlink races, job/busy/target/
  capacity rules and guarded state/history outbound backpressure.

Production authentication/authorized dispatch remains unmounted. Protected prompt/abort,
role-safe conversation views, subscriptions/resync, browser UI and attribution remain
undone. These are not authenticated ordinary-user HTTP/runtime verification. No workers/
path protection, dependencies, deployment or browser changes. No multi-user rollout.

### Increment 20: guarded abort execution (not production-mounted)

- New `src/server/auth/abort-command.ts`: `AbortCommandExecutor` executes
  **conversation.abort only** from genuine frozen admissions, without a fresh grant,
  client identity or legacy fallback. Keeps original workspace/session/generation
  and exact live record/Pi/file identity through cancellation and final ack delivery.
- `ConversationRegistry.abort()` accepts an optional parent-only synchronous guard,
  checked before effects and after successful/failed waits, including pending-abort
  joins. Each joining request keeps its own original receipt. Guard callbacks are
  captured before waits; async/non-void/malformed guards fail closed. Guardless
  background/shutdown calls remain trusted internal operations, not browser authority.
- Cancellation is admitted as a whole before job notifications or status publication.
  Once admitted, Pi cancellation/worker replacement and shared lifecycle cleanup
  finish despite requester revocation. Stale completion/ack is suppressed, not shared
  work. Native cancellation faults retain existing terminal runtime teardown; a
  requester losing access does not itself dispose shared resources.
- Admin job-owned cancellation uses existing registry owning-run notifications consumed
  by the trusted `JobRunner`; production must retain that subscription. Ordinary users
  cannot control jobs through this endpoint. Pending cancellation is now reserved before
  synchronous status/job observers, preventing reentrant duplicate runtime cancellation.
- Frozen ack envelopes return original `recheck()` for future authorized delivery.
  No production mounting, shared-event audiences, role projections, resync or attribution.
- **45 new tests** in `tests/unit/auth-abort-command.test.ts`: actual SQLite, accounts,
  sessions, registry and pinned Pi; synthetic model IO/worker startup. Includes an
  active Pi run and a real `JobRunner`/SQLite aborted-status persistence test, roles/
  disjoint/job access, queued and successful/failed cancellation waits, revoke/regrant/
  logout/expiry/outage/settings races, exact live identity/close-reopen, per-request
  coalescing, reentrant status/job observers, malformed/captured guards, terminal
  native faults, snapshots and final ack outbound backpressure.

Production authentication/authorized dispatch remains unmounted. Prompt/steer/follow-up
still need guarded execution and separate pinned-SDK attribution proof. Pi performs
asynchronous input/preflight work after dispatch; preflight-result callbacks are not
before-action authorization hooks. Do not wrap the legacy prompt dispatcher with one
outer check and claim completion. Role-safe conversation views, subscriptions/resync,
startup/HTTP/WS/outbound/browser integration and guarded admin workspace/job execution
remain undone. These tests are not authenticated ordinary-user HTTP/sandbox verification.
No worker/path-protection, dependency, deployment or browser changes; no `.env` access,
production accounts/database/provider access, restart or deployment. No multi-user rollout.

### Local helper

- `scripts/hash-password.mjs`
- `package.json`: added `auth:hash` script and exact Argon2 dependency.
- `package-lock.json`: added Argon2 and its dependencies; no broad dependency upgrade.

Run after a full dependency installation:

```sh
npm run --silent auth:hash
```

Requires an interactive stdin/stderr terminal, hides password and confirmation,
prints the hash to stdout, and refuses arguments or piped passwords. Ctrl-C cancels.
Prompts are printed **after** raw mode disables terminal echo; manual PTY testing
caught and fixed a race in the original prompt-before-raw-mode ordering.

### Tests

- `tests/fixtures/auth.ts`: explicit test accounts and a real public test-password hash.
- `tests/unit/auth-accounts.test.ts`
- `tests/unit/auth-config.test.ts`
- `tests/unit/auth-login.test.ts`
- `tests/unit/auth-passwords.test.ts`
- `tests/unit/auth-sessions.test.ts`

There are **74 new focused tests**, including real native hashing/verification/login,
account/file validation, exact password handling, dummy verification and admission
limits, session rotation/logout/expiry/restart, and noninteractive-helper rejection.
Login admission tests mock native password work; separate tests exercise the real path.

### Documentation

- `docs/auth-implementation.md`: current status, helper usage, limits, verification,
  remaining increments, and platform/audit caveats.
- `README.md`: added a short progress link while retaining the explicit warning that
  application authentication is not yet active.

## Verification completed

Latest checks for increment 20:

- `npm run test:unit`: **109 files, 2,255 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-abort-command.test.ts`: passed
  with the flags documented below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. No `.env` access, production accounts/database/provider
access, restart or deployment. Production auth/RBAC remains unmounted. Guarded abort
execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 19:

- `npm run test:unit`: **108 files, 2,210 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-rewind-command.test.ts`,
  `auth-commands.test.ts`, `auth-fork-command.test.ts` and
  `auth-close-command.test.ts`: passed with flags below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. No `.env` access, production accounts/database/provider
access, restart or deployment. Production auth/RBAC remains unmounted. Guarded rewind
execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 18:

- `npm run test:unit`: **107 files, 2,132 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-fork-command.test.ts`,
  `auth-open-command.test.ts`, `auth-create-command.test.ts` and
  `auth-commands.test.ts`: passed with flags below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. No `.env` access, production accounts/database/provider
access, restart or deployment. Production auth/RBAC remains unmounted. Guarded native
fork execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 17:

- `npm run test:unit`: **106 files, 2,063 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-open-command.test.ts`,
  `auth-create-command.test.ts` and `auth-commands.test.ts`: passed with flags below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. No `.env` access, production accounts/database/provider
access, restart or deployment. Production auth/RBAC remains unmounted. Guarded open
execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 16:

- `npm run test:unit`: **105 files, 2,008 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-create-command.test.ts`,
  `auth-close-command.test.ts`, `auth-live-commands.test.ts`, `auth-commands.test.ts`
  and `auth-authorization.test.ts`: passed with the flags below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. No `.env` access, production accounts/database/provider
access, restart or deployment. Production auth/RBAC remains unmounted. Guarded create
execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 15:

- `npm run test:unit`: **104 files, 1,959 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-close-command.test.ts`,
  `auth-live-commands.test.ts`, `auth-commands.test.ts` and
  `auth-authorization.test.ts`: passed with the flags below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. Workers/path protection unchanged; sandbox gates were
not rerun. No `.env` reads/changes, production accounts/database/provider access,
restart or deployment. Production authentication/RBAC remains unmounted. Standalone
close execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 14:

- `npm run test:unit`: **103 files, 1,918 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-membership-commands.test.ts` plus
  `auth-commands`, `auth-authorization`, `auth-outbound` and `server-protocol` unit
  suites: passed using the flags below. An attempted additional strict check of
  legacy `web-client.test.ts` reports pre-existing readonly fixture-array and assertion
  API errors; normal web typecheck and all browser transport runtime tests pass.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. Worker/path protection unchanged; sandbox gates were
not rerun. No `.env` reads/changes, production accounts/database/provider access,
restart or deployment. Production authentication/RBAC remains unmounted. Standalone
membership execution/queue tests are not complete authenticated runtime verification.

Historical checks for increment 13:

- `npm run test:unit`: **102 files, 1,875 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-live-commands.test.ts` plus
  `auth-history-commands.test.ts`, `auth-commands.test.ts` and
  `auth-authorization.test.ts`: passed using the flags documented below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. Worker/path protection unchanged; sandbox gates were
not rerun. No `.env` reads/changes, production accounts/database/provider access,
restart or deployment. Production authentication/RBAC remains unmounted. Standalone
live state/rename execution is not complete authenticated runtime verification.

Historical checks for increment 12:

- `npm run test:unit`: **101 files, 1,838 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for new `auth-history-commands.test.ts` plus
  `auth-authorization.test.ts`, `auth-commands.test.ts` and `session-history.test.ts`:
  passed using the flags documented below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. No worker/path-protection changes or sandbox gate rerun.
No `.env` reads/changes, production accounts/database/provider access, restart or
deployment. Production auth/RBAC/command/outbound integration remains undone.
Standalone guarded history execution is not complete ordinary-user runtime verification.

Historical checks for increment 11:

- `npm run test:unit`: **100 files, 1,800 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for new `auth-commands.test.ts`: passed using
  the flags documented below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. Existing real-sandbox gates were not repeated; no
worker/path-protection changes. No `.env` reads/changes, production accounts/database/
provider access, restart or deployment. Production auth/RBAC/command/outbound wiring
remains undone. Standalone admission tests are not ordinary-user runtime verification.

Historical checks for increment 10:

- `npm run test:unit`: **99 files, 1,742 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for new `auth-projections.test.ts` and touched
  `auth-outbound.test.ts`: passed using the flags documented below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox release suites,
opt-in stress, Node 22 or arm64. Existing real-sandbox gates were not repeated; no
worker/path-protection changes. No `.env` reads/changes, production accounts/database/
provider access, restart or deployment. Production authentication/RBAC and outbound
adapters remain unwired. Standalone role projections/queues are not evidence of
complete ordinary-user HTTP/WebSocket/runtime isolation.

Historical checks for increment 9:

- `npm run test:unit`: **98 files, 1,714 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `auth-outbound.test.ts` and
  `outbound-flow.test.ts`: passed using the flags documented below. The existing
  outbound fake socket received two small strict-type fixes (state/optional values).
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL/real-sandbox suites, opt-in
resource stress, Node 22 or arm64. Previous real-sandbox gates were not repeated;
workers/path protection are unchanged. No `.env` reads/changes, production accounts/
databases/provider access, restart or deployment. Production authentication/RBAC and
outbound enforcement remain unwired. Standalone real-transport coverage is not proof
of complete authenticated application isolation.

Historical checks for increment 8:

- `npm run test:unit`: **97 files, 1,682 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck: both new test files and touched authorization,
  query, service and reranker tests passed using the flags documented below.
- Targeted integration: conversation-runtime, workspace-startup, server-protocol,
  server-smoke, jobs-protocol and search-api: **6 files, 54 tests passed**.
- `npm run test:sandbox-real`: **7 files, 37 passed / 1 skipped** (opt-in stress),
  including all 16 credential-path cases and own-workspace history tools.
- `git diff --check`: passed.

Not run: full integration/browser/SDK/native/PostgreSQL suites, opt-in resource stress,
Node 22 or arm64. Native helper/worker rebuilt by the sandbox script. No `.env` reads
or changes, production account/database/provider access, restart or deployment.
Production authentication/RBAC remains unwired; these are prerequisite and regression
checks, not evidence of authenticated ordinary-user HTTP/WebSocket isolation.

Historical checks for increment 7:

- `npm run test:sandbox-real`: **7 files, 37 tests passed / 1 skipped**. This includes
  all **16 new credential-path cases**; the skipped test is the opt-in resource stress
  case (`CHATWCA_SANDBOX_RESOURCE_STRESS=1` was not enabled).
- `npm run test:unit`: **95 files, 1,640 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck for the new integration test: passed, using
  the same strict flags documented below.
- `git diff --check`: passed.

Not run for increment 7: full integration/browser/SDK/native/PostgreSQL release suites,
resource stress, Node 22 baseline or arm64. Native helper and sandbox worker were
rebuilt as part of the real-sandbox script. No service restart/deployment, account-file
production access, provider access, or `.env` reads/changes. Authentication/RBAC remains
unwired. Repeat credential-path gates after auth integration and on deployment hosts.

Historical checks for increment 6:

- `npm run test:unit`: **95 files, 1,640 tests passed**.
- `npm run typecheck` and `npm run build:server`: passed.
- Additional strict NodeNext typecheck: new adapter tests plus touched tool,
  search-service and startup unit tests passed, using the strict flags below.
  The tool schema-validation helper now uses the SDK's `JsonObject` type.
- Targeted integration: `conversation-runtime`, `workspace-startup`, `server-protocol`,
  `server-smoke`, `jobs-protocol`, and `search-api`: **6 files, 54 tests passed**.
- Built network helper and sandbox worker; ran real Bubblewrap history tests with
  `CHATWCA_SANDBOX_CAPABLE=1`: **1 file, 2 tests passed**, isolated and managed-egress.
  Cache IO and model responses are synthetic; sandbox, Pi sessions and worker are real.
- Focused Playwright history tests: optional-outage fixture **2 passed / 2 skipped**;
  disabled fixture **2 passed / 2 skipped** (complementary cases, all four exercised).
  Web build passed with the existing >500-KiB chunk-size warning.
- `git diff --check`: passed.

Not run for increment 6: full integration/browser/SDK/native/sandbox release suites,
PostgreSQL/pgvector integration, adversarial auth-path sandbox gates, Node 22 baseline
or arm64. No production service restart/deployment or database/provider access.
Production authentication/RBAC is still not wired; transport/startup regressions
only demonstrate unchanged behavior, not authenticated application enforcement.

Historical checks for increment 5:

- `npm run test:unit`: **94 files, 1,627 tests passed**.
- `npm run typecheck`: passed.
- `npm run build:server`: passed.
- Additional strict NodeNext typecheck for `tests/unit/auth-transport.test.ts`: passed,
  using the same strict flags below.
- Targeted integration: `workspace-startup`, `server-protocol`, `server-smoke`, and
  `jobs-protocol`: **4 files, 14 tests passed**.
- `git diff --check`: passed.

Not run for increment 5: full integration/browser/SDK/native/real-sandbox release
suite, Node 22 baseline or arm64. Production auth/RBAC is still not wired. The new
boundary is covered by real transports in its standalone unit fixture; existing
integration tests only demonstrate unchanged production behavior, not authenticated
application enforcement.

Historical checks for increment 4:

- `npm run test:unit`: **93 files, 1,597 tests passed**.
- `npm run typecheck`: passed.
- `npm run build:server`: passed.
- Additional strict NodeNext typecheck for the new `auth-protected-paths.test.ts`,
  `auth-static-paths.test.ts`, and touched `startup.test.ts`: passed.
- An attempted additional strict check including the legacy
  `conversation-registry.test.ts` reports its existing incomplete fake runtime/policy
  shapes and obsolete boolean preflight calls. Those fixture-wide migrations were
  not folded into this increment; the new image cases pass at runtime.
- Targeted integration: `workspace-startup`, `server-protocol`, `server-smoke`, and
  `jobs-protocol`: **4 files, 14 tests passed**.
- `git diff --check`: passed.

Historical checks for increment 3:

- `npm run test:unit`: **91 files, 1,572 tests passed**.
- `npm run typecheck`: passed.
- `npm run build:server`: passed.
- Strict focused typecheck for `tests/unit/auth-authorization.test.ts`: passed with
  the same NodeNext/strict flags shown below.
- Targeted integration tests: `workspace-startup`, `server-protocol`, `server-smoke`,
  and `jobs-protocol`: **4 files, 14 tests passed**.
- `git diff --check`: passed.

Historical checks for increment 2:

- `npm run test:unit`: **90 files, 1,535 tests passed**.
- `npm run typecheck`: passed.
- `npm run build:server`: passed.
- Focused unit-test typecheck for `tests/unit/membership-repository.test.ts` and
  `tests/unit/database.test.ts`: passed with the strict flags shown below.
- Targeted integration tests: **4 files, 14 tests passed**:
  `workspace-startup`, `server-protocol`, `server-smoke`, and `jobs-protocol`.
- `git diff --check`: passed.

Historical increment-1 verification (not all repeated in this increment):

- `npm run test:unit`: **89 test files, 1,514 tests passed**.
- `npm run typecheck`: passed.
- `npm run build:server`: passed.
- New unit-test typecheck: passed using:

  ```sh
  npx tsc --noEmit --target ES2023 --module NodeNext \
    --moduleResolution NodeNext --strict --noUncheckedIndexedAccess \
    --exactOptionalPropertyTypes --skipLibCheck tests/unit/auth-*.test.ts
  ```

  The repository's normal test tsconfig does not include unit-test files, so this
  additional check was useful.
- Manual Python pseudo-terminal smoke checks: hidden password/confirmation and
  Ctrl-C cancellation passed; submitted synthetic passwords were not echoed.
- Argon2 verification benchmark on this Linux x64 / Node 24.20.0 host:
  approximately 128 ms per verification, averaged over three serial samples.
- `git diff --check`: passed before the checkpoint was added.

Not run for increment 4: full integration/browser/SDK/native/real-sandbox release
suite. Auth, authorization and membership transport services are not wired into
those boundaries. Path-protection startup/HTTP wiring is tested without real workers.

Node 22-baseline and arm64 installation/execution remain release gates. npm reported
that Argon2's native install script may need approval in environments enforcing
install-script policy. Existing project native dependencies also have install scripts.

`npm audit` reports existing non-Argon2 dependency-chain advisories, including the
pinned Pi SDK, body-parser, qs, minimatch, and undici. These were not fixed by this
increment; do not silently fold a broad Pi upgrade into attribution implementation.

## Next recommended increment

Continue toward required startup/transport authentication, incrementally. A bounded
next step is extending authorized execution beyond guarded history, live state/rename,
close, create, open, fork, rewind and abort using `CommandAuthorization`: protect prompt/
steer/follow-up at internal action boundaries while preserving already-admitted shared
runs/queues, then extend real registry/runtime mutation races. Characterize pinned-Pi
asynchronous input/preflight/queue seams and coordinate with exact submission attribution;
preflight-result callbacks run after acceptance, not before side effects. Do not treat
one outer check or the latest submitter as completed prompt protection/attribution.
Admin workspace/job execution also remains to be guarded before production mounting.
Abort now retains original request checks at cancellation admission and through pending
joins/completion/final delivery. Admitted cancellation is shared work and must finish on
revocation; retain the trusted runner's owning-job notification subscription. Reentrant
status/job observers coalesce on the cancellation reserved before notifications.
Rewind now preserves original runtime/workspace/session/generation receipts across
exact source removal plus exact fork/absence checks through canonical deletion and
final delivery. Do not reacquire grants or roll back committed shared forks for stale
requests; partial completion needs transport resync. Attribution is still a separate
pinned-SDK step and must not be inferred from the latest submitter.
Fork now retains the full original source admission plus exact committed fork identity;
never replace it with a fresh grant or dispose committed shared work for a stale request.
Open now retains original workspace/runtime receipts after exact registration while
retiring only the original absent-conversation check. Preserve its original delivery
check; pending-open conflicts require fresh admission/retry, not revived old bytes.
Create now pins committed identity before shared observers and preserves original
workspace/runtime admission through delivery. Keep committed runtimes shared when
request completion is suppressed; never dispose them merely for requester revocation.
Close now provides an explicit live-to-absent transition plus original workspace and
registry absence receipts; preserve those through refresh/ack delivery and resync if
conservative identity invalidation discards a completed close. Do not mount admission alone
around the legacy dispatcher. Admin membership execution now exists standalone; production
membership dispatch and subscription revocation/resync remain missing.
Then integrate all boundaries coherently before enabling authenticated multi-user traffic:

1. Read `design.md`, auth primitives/config/path authority, and the new standalone
   `AuthTransport`/wire schemas, then plan a coherent startup/HTTP/WebSocket enforcement
   increment. The boundary routes/admission now exist; production mounting, command
   RBAC, role-safe projections, object access, scoped search and audience-aware final
   delivery do not. Do not enable multi-user traffic with only partial route/command/
   delivery enforcement. Preserve path protection and wire
   it to the same validated configured/canonical identity used by account loading.
2. Replace the optional path-only rollout with required `loadAuthConfig()` and validated
   account loading before traffic. Missing config must fail startup, never imply admin.
   Do not serialize account records, hashes, cookies, or session/CSRF tokens into
   workers/tools/model context/browser config. Only safe explicit projections may leave
   their parent-owned services.
3. Instantiate membership storage with the validated account directory and call
   `reconcileAccounts()` before accepting traffic. Create `AuthorizationService` with
   actual startup sandbox readiness and trusted registry, workspace repository, history.
   Never substitute a default-true readiness or absent-service admin fallback.
4. Preserve the new real-sandbox adversarial auth-path suite (including relocated/global
   mounts and initial/replacement workers). Local gates now pass; rerun after production
   auth wiring and on deployment targets. Add authenticated ordinary-user runtime and
   real HTTP/image race coverage with that integration.

Then integrate required startup and the standalone HTTP/WebSocket auth boundary with
explicit production test accounts/principals, per-command RBAC, role-safe projections,
trusted object access, the new `BrowserConversationHistory` adapter and audience-aware
final delivery. The adapter requires an AuthTransport-derived session handle on each
call; its `{ response, recheck }` envelope must be checked immediately before sending.
Existing refresh/rebuild routes must become admin-only. Do not pass client-owned
scope options to the raw search service. The new
boundary already implements cookie/origin/CSRF admission and session socket teardown;
call its recheck helpers at command execution and final delivery in addition to current
workspace authorization. `AuthorizedOutbound` now supplies explicit audiences and
per-frame receipt rechecks through application queues. Replace every raw protocol
send/broadcast/shutdown path with it; correlated responses need the original request
receipt, not just a fresh audience grant. Mount the new `RoleProjections` views before
exposing workspace/config payloads to users: preserve `{ response, recheck }`, update
command response typing/browser rendering, and send user lists only through the
`workspace-list` audience with their original recheck. Existing full workspaces remain
admin-only in the adapter. Remove revoked subscriptions and issue minimal access-change/
resync notices.
`CommandAuthorization` now provides exhaustive admission and original receipt checks,
not protected execution. Its admitted command snapshot must be the one executed;
use its trusted runtime/history context only with subsequent rechecks. Handle deliberate
registry transitions without treating a new post-IO grant as the original authorization.
Membership revocation and asynchronous delivery checks are essential, not UI-only work.

Subsequent packages remain as specified in `design.md`: mount and verify authorized
browser search (the standalone scoped/generation-aware service is now available),
including real HTTP/PostgreSQL and final-delivery races; pinned-SDK attribution adapter with exact message correlation/
fork tests; browser integration; and deployment/release gates. Own-workspace agent
tools are now integrated; do not regress them to principal-based/global scope.

## Working-tree notes

Increment 20 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/abort-command.ts` and
`tests/unit/auth-abort-command.test.ts`. Targeted changes: `ConversationRegistry`,
`docs/auth-implementation.md` and this checkpoint. Production startup/HTTP/WS/dispatcher/
outbound wiring, command admission, dependencies, shared schemas, workers/path protection,
deployment configuration, browser code and `design.md` are unchanged. `.env` was neither
read nor changed; no production accounts/database/provider access, restart or deployment.
Production authentication/authorized dispatch remains unmounted.

Historical working-tree notes:

Increment 19 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/rewind-command.ts` and
`tests/unit/auth-rewind-command.test.ts`. Targeted changes: command admission,
`docs/auth-implementation.md` and this checkpoint. Existing registry/history guard
APIs were reused unchanged. Production startup/HTTP/WS/dispatcher/outbound wiring,
dependencies, shared schemas, workers/path protection, deployment config, browser code
and `design.md` are unchanged. `.env` was neither read nor changed; no production
accounts/database/provider access, restart or deployment. Production authentication/
authorized dispatch remains unmounted.

Historical working-tree notes:

Increment 18 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/fork-command.ts` and
`tests/unit/auth-fork-command.test.ts`. Targeted changes: `ConversationRegistry`,
`docs/auth-implementation.md` and this checkpoint. Production startup/HTTP/WS/dispatcher/
outbound wiring, command admission, dependencies, shared schemas, workers/path protection,
deployment config, browser code and `design.md` are unchanged. `.env` was neither read
nor changed; no production accounts/database/provider access, restart or deployment.
Production authentication/authorized dispatch remains unmounted.

Historical working-tree notes:

Increment 17 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/open-command.ts` and
`tests/unit/auth-open-command.test.ts`. Targeted changes: command admission,
`ConversationRegistry`, `docs/auth-implementation.md` and this checkpoint. Production
startup/HTTP/WS/dispatcher/outbound wiring, dependencies, shared schemas, workers/path
protection, deployment config, browser code and `design.md` are unchanged. `.env` was
neither read nor changed; no production accounts/database/provider access, restart or
deployment. Production authentication/authorized dispatch remains unmounted.

Historical working-tree notes:

Increment 16 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/create-command.ts` and
`tests/unit/auth-create-command.test.ts`. Targeted changes: `ConversationRegistry`,
`docs/auth-implementation.md` and this checkpoint. Production startup/HTTP/WS/dispatcher/
outbound wiring, admission, dependencies, shared schemas, workers/path protection,
deployment config, browser code and `design.md` are unchanged. `.env` was neither read
nor changed; no production accounts/database/provider access, restart or deployment.
Production authentication/authorized dispatch remains unmounted.

Historical working-tree notes:

Increment 15 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/close-command.ts` and
`tests/unit/auth-close-command.test.ts`. Targeted changes: command admission,
`ConversationRegistry`, `docs/auth-implementation.md` and this checkpoint. Production
startup/HTTP/WS/dispatcher/outbound wiring, dependencies, shared schemas, `design.md`,
workers/path protection, deployment config and browser code are unchanged. `.env` was
neither read nor changed; no production accounts/database/provider access, restart or
deployment. Production authentication/authorized dispatch remains unmounted.

Historical working-tree notes:

Increment 14 began with a clean working tree containing previous increments. No commits
were made. New files: `src/server/auth/membership-commands.ts` and
`tests/unit/auth-membership-commands.test.ts`. Targeted changes: authorization/admission/
outbound adapters, shared protocol schemas, explicit legacy command denial, browser
response correlation, their tests, `docs/auth-implementation.md` and this checkpoint.
Production authentication/authorized dispatch remains unmounted. Dependencies,
`design.md`, deployment config, workers/path protection and browser UI are unchanged.
`.env` was neither read nor changed; no production accounts/database/provider access,
restart or deployment.

Historical working-tree notes:

Increment 13 began with a clean working tree containing the previous increments.
No commits were made. New files: `src/server/auth/live-commands.ts` and
`tests/unit/auth-live-commands.test.ts`. Targeted changes: `ConversationRegistry`,
`AuthorizationService`, `docs/auth-implementation.md` and this checkpoint. Production
startup/HTTP/protocol/outbound wiring, shared schemas, dependencies, `design.md`,
deployment configuration and browser code are unchanged. `.env` was neither read
nor changed; no production accounts/database/provider access, restart or deployment.

Historical working-tree notes:

Increment 12 began with a clean working tree containing the previous increments.
No commits were made. New files: `src/server/auth/history-commands.ts` and
`tests/unit/auth-history-commands.test.ts`. Targeted changes: `SessionHistory`,
`AuthorizationService`, `docs/auth-implementation.md` and this checkpoint. Production
startup/HTTP/protocol/outbound wiring, shared schemas, dependencies, `design.md`,
deployment configuration and browser code are unchanged. `.env` was neither read
nor changed; no production accounts/database/provider access, restart or deployment.

Historical working-tree notes:

Increment 11 began with all uncommitted increment-9/10 changes below already present;
they were preserved. No commits were made. New files: `src/server/auth/commands.ts`
and `tests/unit/auth-commands.test.ts`. Targeted documentation changes:
`docs/auth-implementation.md` and this checkpoint. Production startup/HTTP/protocol/
outbound wiring, shared schemas, dependencies, `design.md`, deployment configuration
and browser code are unchanged by this increment. `.env` was neither read nor changed.
No restart/deployment or production accounts/database/provider access.

Historical working-tree notes:

Increment 10 began with all uncommitted increment-9 changes below already present;
they were preserved. No commits were made. New files: `src/server/auth/projections.ts`
and `tests/unit/auth-projections.test.ts`. Targeted changes: shared protocol schemas,
previously untracked auth outbound source/tests, `docs/auth-implementation.md` and this
checkpoint. Production startup/HTTP/protocol dispatch, dependencies, `design.md`,
deployment configuration and browser code are unchanged. `.env` was neither read nor
changed. No restart/deployment or production accounts/database/provider access.

Historical working-tree notes:

Increment 9 began with a clean working tree containing prior increments. No commits
were made. New files: `src/server/auth/outbound.ts`, `tests/unit/auth-outbound.test.ts`.
Targeted changes: `src/server/outbound-flow.ts`, `tests/unit/outbound-flow.test.ts`,
`docs/auth-implementation.md`, and this checkpoint. Production startup/HTTP/protocol
wiring, dependencies, `design.md`, deployment configuration and browser code are
unchanged. `.env` was neither read nor changed. No service restart/deployment or
production accounts/database/provider access.

Historical working-tree notes:

Increment 8 began with a clean working tree containing prior increments. No commits
were made. New files: `src/server/search/access-scope.ts`,
`src/server/search/browser-service.ts`, `tests/unit/search-access-scope.test.ts`,
`tests/unit/browser-conversation-history.test.ts`. Targeted changes: authorization,
query/service/reranker source, authorization/reranker tests,
`docs/auth-implementation.md`, and this checkpoint. No dependencies, `design.md`,
deployment config or browser code changed. `.env` was neither read nor changed;
no service restart/deployment or production data/provider access.

Historical working-tree notes:

Increment 7 began with a clean working tree containing prior increments. No commits
were made. New file: `tests/integration/sandbox-auth-paths.test.ts`. Targeted changes:
`package.json` (real-sandbox script only), `docs/auth-implementation.md`,
`docs/bubblewrap-operations.md`, `docs/bubblewrap-acceptance.md`, and this checkpoint.
Production source, dependency lockfile, `design.md`, and deployment config are unchanged.
`.env` was neither read nor changed. No service was restarted or deployed.

Historical working-tree notes:

Increment 6 began with a clean working tree containing prior increments. No commits
were made. New files: `src/server/search/workspace-service.ts` and
`tests/unit/workspace-conversation-history.test.ts`. Targeted changes affect tool/runtime/
scoped-freshness wiring, sandbox prompt and browser disclosure, their unit/integration/
browser tests, README, history/SDK/sandbox operations docs, authentication progress docs,
and this checkpoint. `design.md`, dependencies and deployment config are unchanged.
`.env` was neither read nor changed. No service was restarted or deployed.

Historical working-tree notes:

Increment 5 began with a clean working tree containing the prior increments. No
commits were made. It adds `src/server/auth/transport.ts`, `src/shared/auth.ts`, and
`tests/unit/auth-transport.test.ts`, and updates `docs/auth-implementation.md` plus
this checkpoint. Production wiring, `design.md`, README and dependency files are
unchanged. `.env` was neither read nor changed.

Historical working-tree notes:

Increment 4 preserved all existing uncommitted increment-2/3 changes. No commits were
made. It adds:

- `src/server/auth/protected-paths.ts`
- `tests/unit/auth-protected-paths.test.ts`
- `tests/unit/auth-static-paths.test.ts`

It modifies `src/server/config.ts`, `src/server/index.ts`,
`src/server/workspace-repository.ts`, `src/server/conversation-registry.ts`,
`src/server/pi-runtime.ts`, `src/server/job-hook-path.ts`, `src/server/static.ts`,
`tests/unit/conversation-registry.test.ts`, `tests/unit/startup.test.ts`,
`docs/auth-implementation.md`, and this checkpoint. `design.md` and dependency files
are unchanged; `.env` was neither read nor changed.

Historical working-tree notes:

Increment 3 began with all increment-2 changes below already present and uncommitted.
They were preserved. No commits were made by the assistant in increment 3.

Increment 3 adds:

- `src/server/auth/authorization.ts`
- `tests/unit/auth-authorization.test.ts`

Increment 3 modifies `src/shared/errors.ts`, `docs/auth-implementation.md`, and this
checkpoint. `design.md` and `.env` were not changed (`.env` was not read).
Dependency files were not changed.

Pre-existing modified tracked files from increment 2:

- `src/server/database.ts`
- `src/server/workspace-repository.ts`
- `tests/unit/database.test.ts`
- `docs/auth-implementation.md`
- `checkpoint.md`

Pre-existing new files from increment 2:

- `src/server/membership-repository.ts`
- `src/server/membership-events.ts`
- `tests/unit/membership-repository.test.ts`

`design.md` is the user's unchanged source specification. Existing `.env` was neither
read nor changed. No dependency files were changed in this increment.
