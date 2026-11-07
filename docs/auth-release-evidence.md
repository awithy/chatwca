# Authentication release evidence — LOCAL GATES PASS; RELEASE NOT APPROVED

## Current Pi upgrade follow-up — 2026-11-07

Pi agent and pi-ai are pinned to **1.5.0**, with no application overrides. Upstream
Undici8.12.3/Minimatch11.0.3 and targeted checks of the actual packaged CLI/RPC code
remediate the previous graph/embedded-copy blocker in the reviewed scope; audit is
**0**. Fresh Node22 installation/build, unit**2496**, integration**292**, both built
profiles, SDK/dependency smoke**28**, strict**79 TS +3 JS**, browser modes, native
and complete built operator gates pass. Real raw-tool-call negative tests protect
the pre-coercion query contract; failed-entry tests now assert native memory rollback.
See [Pi upgrade acceptance](pi-1.5-upgrade.md) and [checkpoint](../checkpoint.md) for
current evidence and initial upgrade failures. The prior narrow-update record is
[historical](dependency-updates.md), not a current pin/override mandate.

**No deployment approval is inferred.** The named built coverage limits below and
target-host operational sign-off remain. Targeted artifact checks are not exhaustive
advisory testing or authorization of arbitrary extensions.

## Prior authentication acceptance map — historical dependency graph

The map and detailed gate reports below record the pre-dependency-update baseline,
**not deployment authorization or fresh evidence for the updated dependencies**.
Local functional gates and the finite built five-principal matrix passed on Node22/x64.
Linux x86_64 is the only supported deployment target; ARM64 is out of scope. The old
8-entry audit findings below are superseded for the resolved npm graph by the follow-up
above, not silently erased. Unexercised built variants remain explicitly bounded. See
[checkpoint.md](../checkpoint.md), [design §16](../design.md#16-acceptance-criteria-and-verification)
and the explicit partial cases below. Historical attempts are retained, not reused as final proof.

## Pre-dependency-update local gates — 2026-11-07 UTC

Fresh offline Node22.22.1 checkout:
`/tmp/chatwca-release-final-lxMnRr`; final test-only follow-up logs/commands/manifests:
`/tmp/chatwca-verification/final-followup/`; prior full gates:
`/tmp/chatwca-verification/settled/`. All commands use whitelisted synthetic HOME/PI
state and disposable accounts/SQLite/pgvector, not ambient production configuration.
Only3 new TS files differ from the prior settled source manifest. Prior clean build,
browser/native/SDK/sandbox/operator/audit gates remain valid for identical production
bytes; final full unit/integration/configured/strict checks were actually rerun.

| Gate | Actual final outcome |
|---|---|
| `npm ci --offline --no-audit --no-fund` | 437 packages, PASS; exact pinned dependencies |
| `npm run typecheck` | PASS, zero diagnostics |
| `npm run build` | Clean helper/worker/server/web PASS; 602.03kB Vite chunk warning nonfatal |
| `npm run test:unit`, final test tree | 127 files / **2490 PASS**, zero skips |
| `npm run test:integration`, real DB+sandbox/resource+BUILT flags | 33 files / **283 PASS**, zero skips |
| NEW native preparation/account-author focused test | **13/13 PASS**, independent Node22 rerun; also included in unit |
| NEW actual built five-principal focused matrix | **27/27 isolated +27/27 managed-egress PASS**, zero skips; independently validated135 unique principal-command pairs/profile |
| `npm run test:browser` (both projects) | 91 discovered / **89 PASS, 2 conditional history skips** |
| Optional-history same spec in opposite mode | 4 discovered / **2 PASS, 2 opposite skips**; all four cases actually exercised |
| Dedicated `playwright.auth.config.ts` | **18 PASS / 18 discovered** |
| SDK / native helper / architecture policy | **22 PASS / 12 PASS / 1 PASS (11 filtered)**; architecture policy NOT arm64 install |
| `CHATWCA_SANDBOX_RESOURCE_STRESS=1 npm run test:sandbox-real` | 8 files / **44 PASS**, zero skips, includes new authenticated BOTH-profile6 |
| Hidden helper / actual built Node22 full operator walkthrough | **4 PASS / PASS** (nginx mTLS, sandbox/grants, stopped19-file restore, v9 migration, account lifecycle) |
| Explicit all touched TS tests/configs / strict SDK JS | **78 TS files PASS** final rerun / both unchanged .mjs prior PASS; zero diagnostics, no relaxed strict flags |
| Static call-site / source consistency / diff whitespace | PASS within reviewed scope; all prior non-Markdown bytes unchanged in BOTH trees, exactly3 new test/fixture files |
| `npm audit --json --ignore-scripts` | **FAIL exit1: 3 high + 5 moderate, 8 total**; no advisory fixed or accepted |

The prior settled sequence first found8 integration failures:7 legacy default-model tests supplied cwd
as workspace identity, and1 verifier transport test expected obsolete admin
`access.changed` after the genuine resync repair. Only those two test files changed:
use a valid UUID/complete typed policy, and require independent admin lists without
membership-authority invalidation. All17 focused tests and strict checking passed, then
**the complete integration suite, all75 strict touched tests, configured typecheck and
source consistency were repeated PASS** in the same fresh installation. No runtime/build/
unit/browser source changed. Original logs/exits and pre-repair manifest remain as
`*-before-final-test-fixture-repair.*`; exact two-file evidence is
`final-test-fixture-repair.txt`. Initial failures are not erased or called green.

Default skips are the two optional-outage scenarios (unrestricted/sandboxed); the alternate
run executes them and skips the two disabled-mode cases already executed by default.
No required auth/pgvector/native/sandbox scenario is accepted via skip or no-test success.
Gate counts overlap; do not sum them into a claimed unique-test total.

The verifier-created PostgreSQL containers and anonymous volumes were removed after
their respective runs (cleanup exit0). Disposable build checkouts/manifests/logs are
retained for review. No release/deployment approval follows from local green gates.

## Final test-only follow-up — independently verified local finite matrix

Owner summaries: `/tmp/chatwca-implementation-agents/RESULT-{native-acceptance,built-matrix,platform-arm64}.md`
and corresponding `evidence-*.md`. Final verifier reruns are separate from owner results:
`/tmp/chatwca-verification/final-followup/run-gates.sh`, `commands.txt`, `*.exit`, logs,
`source-manifest.sha256`, `strict-touched-files.txt` and per-profile JSON reports.
All final executable gates exit0; no failed/no-test/skipped required scenario is accepted.

Exactly these files are new relative to the prior settled manifest:
- `tests/unit/pi-attribution-acceptance.test.ts` — **13 cases**.
- `tests/fixtures/auth-built-matrix.ts` and
  `tests/integration/auth-built-matrix.test.ts` — **27 cases/profile**.

Before AND after the final gates, every prior non-Markdown source/test/config byte was
compared in the working tree and previously clean-installed/built Node22 snapshot.
All unchanged; only those3 files were copied. The 75→**78** strict file count includes
all new files, fixtures, normally omitted tests and root Playwright configs. Explicit
strict NodeNext/ES2023/exactOptionalPropertyTypes/noUncheckedIndexedAccess/JSX checks
pass without weakening flags or modifying source. Configured `npm run typecheck` passes.
Both unchanged SDK JS files retain their prior strict evidence. Original prior failures
remain in `final/` and `settled/`; this follow-up found no new product/test failure.
A preliminary no-index whitespace wrapper returned1 for a normal new-file difference;
all three files have empty whitespace diagnostics and an independent trailing-space
check passes (`new-files-diff-check-final.log`), not a hidden failing test.

### Actual built boundary and finite matrix

Fixture imports compiled `dist/server/server/index.js` plus compiled config/auth/runtime/
registry/worker/search modules, invoking the real exported production startup. Source
imports are type-only. Required accounts, SQLite reconciliation, real sandbox artifact/
network-helper checks and functional probes, native Pi/storage/jobs/ownership, search,
HTTP/WS and shutdown are production composition, **not a second fake security app**.
Only model/embedding provider IO and empty native model credentials/options are synthetic;
observations/barriers call the original SDK/SQL/worker operations. No worker or authority
result/readiness is faked. Production entrypoint SHA256 independently matches owner:
`b4a215493d249f9b68b3aae04a6daf9c75f0fdf8efebb928bb77982f2c57538e`.

Both profiles independently pass27/27 using real Argon2 HTTP login for admin, two disjoint
users, a same-workspace peer and zero-member user. JSON report validation confirms
**135 unique principal-command pairs/profile**: every principal executes the same27
commands, including real13 admin denials +13 foreign-scope denials per ordinary user,
all14 permitted native controls/admin counterparts, active worker job abort/ownership,
fork/rewind/reopen/shared deletion, actual same-text peer-steer/Alice-follow-up authors,
duplicate native history IDs and guessed/mismatched ownership. Every HTTP family runs,
including auth/config/account directory/status/search/read/refresh/rebuild and both image
families. All connected/revoked/replaced devices are included in actual frame-canary
assertions. Admin/job diagnostic envelopes never become ordinary-user broadcasts.

Each independently rerun profile observes **162 HTTP outcomes, 39 provider requests,
19 real worker reads and1 real exec**; correlated WS observations308 isolated/325 managed
vary with polling, so are not unique-test counts. Reports retain exact emitted audience/
frame variants, not an assertion that every theoretical event variant fired.
Actual pgvector lexical/vector/rerank/status/count and embeddings stay scoped; zero-member
search triggers no provider IO. Actual workers produce/read native images and deny
credential/direct/symlink/parent/cross-workspace paths. SDK input and completed image-
normalization barriers prove admitted membership-revoked work may begin provider IO later,
retaining frozen authors and current peer events while withholding stale requester bytes.
Socket-queued prehandoff revoke/regrant denies native/provider IO. Real SQL before-rerank
and post-provider revoke/regrant, plus completed worker-image revoke/regrant/logout,
suppress original HTTP bytes with peer/fresh positive controls.

### Native preparation, failures and historical authors

The independently rerun13-case native suite uses actual BOTH-profile default workers/
startup for membership and automatic compaction, and unrestricted **administrator**
runtimes for public SDK extension/input awaits (sandboxed extensions remain disabled).
Actual automatic compaction, images-only normalization, image-only steer/followUp native
insertion/consumption, logout/absolute72h-expiry/socket-loss, independent peer delivery
and stale requester suppression retain exact handoff IDs/authors. Native handled input,
thrown IO and structured provider errors preserve native outcomes; a later input cannot
inherit an earlier association. No originating-session checks enter admitted SDK work.

Historical labels are not just serialized: synthetic account JSON is written/reloaded
with same-ID rename, then author removal; each reconstructs real account/session/login/
authorization/projections/HTTP+WS and guarded native reopen. Historical-ID directory
lookup is trapped and must never occur. Native exact entry/submission/author survive.
This is same-process graph reconstruction, **not** a full-process historical-author
browser restart scenario. Existing browser author presentation and built account restart
walkthrough are separate evidence. See limits below; do not infer every crossproduct.

### Reproduction and discovery

Use the unchanged-lockfile, already clean-built Node22 snapshot; no shared build clean
or installed dependency change is needed for these test-only additions. Private synthetic
HOME/config/PI directories must be outside `/tmp` for legitimate toolchain mount admission.
Use an independent loopback-only pgvector17 container, install vector explicitly and run
actual compiled `loadSearchMigrations`/`migrateSearchDatabase` before the built matrix.
Separate fresh migrated built DBs were used for each focused profile and full integration;
the full suite's ordinary search DB is separate to avoid parallel app interference.
The executable orchestration records exact commands and synthetic DB URLs. Equivalent
required setup/commands (URLs must refer ONLY to disposable databases):

```sh
export PI_OFFLINE=1 CHATWCA_SANDBOX_CAPABLE=1 CHATWCA_SANDBOX_RESOURCE_STRESS=1
export CHATWCA_SEARCH_TEST_DATABASE_URL="$DISPOSABLE_SEARCH_URL"
export CHATWCA_BUILT_MATRIX=1 CHATWCA_BUILT_MATRIX_DATABASE_URL="$DISPOSABLE_BUILT_URL"
node node_modules/vitest/vitest.mjs run tests/unit/pi-attribution-acceptance.test.ts --reporter=verbose
CHATWCA_BUILT_MATRIX_NETWORK=isolated node node_modules/vitest/vitest.mjs run tests/integration/auth-built-matrix.test.ts --reporter=verbose
CHATWCA_BUILT_MATRIX_NETWORK=managed-egress node node_modules/vitest/vitest.mjs run tests/integration/auth-built-matrix.test.ts --reporter=verbose
npm run typecheck
npm run test:unit
CHATWCA_BUILT_MATRIX_NETWORK=isolated npm run test:integration
```

These run in a whitelisted environment, not inherited operator credentials. Focused
native13 and built27+27 discover and pass all cases. Final unit **2490/127files** and
integration **283/33files** pass with **zero skips**, including required DB, worker/stress
and built cases. Without explicit `CHATWCA_BUILT_MATRIX=1` the new heavyweight suite
skips intentionally; default opt-out is **not** accepted release evidence. Earlier browser
history skips remain conditional and both complementary cases ran in the alternate mode.
Counts overlap; never sum focused and full gates as unique tests. Own container/anonymous
volume and private synthetic HOME are cleaned; safe snapshots/logs remain for review.

## Isolation and platform discovery

Verification uses only disposable accounts, SQLite/Pi stores, synthetic provider IO,
and a locally created PostgreSQL container. No production `.env`, accounts, databases,
credentials or sessions are used. No paid inference, deployment, service restart,
SDK upgrade, installed dependency patch, or git staging/commit/reset is performed.

Local platform: Linux x86_64; default Node 24.20.0; baseline Node 22.22.1 available;
Cargo 1.98.0; Bubblewrap 0.6.1. Installed SDK remains exactly 1.2.0, Argon2 0.45.2,
better-sqlite3 13.0.3, Vitest 4.1.11, Playwright 1.62.1. A real Bubblewrap
user/PID/network-namespace `/bin/true` probe succeeds. Chromium is installed.

A **new disposable directory**, not the working tree's installed dependencies, was
populated using the unchanged package/lock files and Node 22.22.1
`npm ci --offline --no-audit --no-fund`: 437 packages installed successfully. On that
fresh installation, native account/password/login/session tests pass **54/54 across
4 files** and pinned SDK/native JSONL smoke tests pass **22/22**, with no skips.
The first disposable auth attempt omitted the helper script and failed one test;
copying the actual `scripts/` fixture and rerunning passes all 54. This is not
production-entrypoint application smoke or arm64 evidence.

PostgreSQL is a new `pgvector/pgvector:pg17` container bound only to loopback on a
random port, using synthetic credentials/database. PostgreSQL 17.11 and vector
extension 0.8.6 are confirmed. The extension must be explicitly installed in the
disposable database before migrations; the application intentionally does not install
it. A first test attempt without the extension failed (3 test failures, 6 setup
failures, 78 skipped), then the configured rerun passed **81/81 in 7 files**, no skips.
These existing tests exercise real SQL/candidates/cache/count/index paths; they do
not establish the full authenticated production disjoint-user HTTP/reranking matrix.

## Fresh pre-settlement gates

| Command/scenario | Actual baseline outcome | Boundary |
|---|---|---|
| `npm run test:native` | 12 passed; 0 failed/ignored | Actual host helper tests |
| `npm run test:native:architectures` | 1 passed; 11 filtered | x86_64/aarch64 seccomp policy equivalence, not arm64 installation |
| Helper/worker non-clean builds | Passed | Build only; no shared clean while peers run |
| `CHATWCA_SANDBOX_RESOURCE_STRESS=1 npm run test:sandbox-real` | 7 files, 38 passed; 0 skipped | Real isolated/managed-egress workers; includes all 16 credential-path cases and opt-in resource stress; not authenticated ordinary-user production execution |
| Configured `vitest run tests/integration/search-{schema,repository,read-repository,retrieval,document-indexer,indexer,server}.test.ts` | 7 files, 81 passed; 0 skipped after extension setup | Disposable real pgvector; not complete production HTTP authorization |
| `npm run test:sdk-smoke` | 22 passed; 0 failed/cancelled/skipped/todo | `pi-sdk.test.mjs` imports `pi-admission.test.mjs`; characterization is not complete production adapter evidence |
| Node 22.22.1 native smoke | Argon2 hash/verify and SQLite in-memory query passed | Actual native modules, synthetic inputs |
| Node 22.22.1 configured account/password/login/session tests | 4 files, 54 passed; 0 skipped | Existing tree and independently fresh offline installation |
| Fresh-install Node 22.22.1 pinned SDK smoke | 22 passed; 0 skipped | Native storage/CLI compatibility characterization |
| `npm audit --json --ignore-scripts` | Exit 1: 8 vulnerable dependency entries (3 high, 5 moderate) | Unresolved release risk; no automatic remediation |
| Preflight `npm run typecheck` during integration | Failed with 3 then-current backend composition diagnostics; owner notified | Not final-tree result; must rerun |
| Preflight `git diff --check` | Passed | Not final-tree result |

Raw local command records are under `/tmp/chatwca-verification/`. Final counts and
acceptance below will be consolidated after the implementation owners finish.

## Complete sequence attempt and integrated built-process proof

A complete release sequence was actually executed on a copied implementation snapshot
with a **fresh Node22.22.1 offline dependency installation**, whitelisted environment,
synthetic HOME/PI directories and disposable PostgreSQL. Neither shared `dist` nor the
original installed dependency tree was cleaned/modified. Source manifest and per-command
exit records are retained under `/tmp/chatwca-verification/final/`.

The first sequence discovered123 unit files/2,429 tests: **2,424 pass,5 fail**;31
integration files/237 tests: **138 pass,99 fail**; default/optional browser startup failed
with **0 tests executed**, not no-test success. Configured typecheck reported7 legacy
browser concrete-service mismatches. SDK22/native12/architecture1/strict SDK pass.
Actual failures included unconverted anonymous fixtures, a job-delete result contract
and minimal SDK session doubles incompatible with the installed native adapter.
Owners/followups subsequently repaired these while preserving useful regressions; final outcomes are above.

Verifier preparation failures were not product passes: Cargo initially defaulted under
the isolated HOME; explicit `CARGO` fixed clean build. A synthetic HOME under `/tmp`
correctly made real sandbox RO-mount fixtures reject protected `/tmp` destinations;
use a new private HOME outside those destinations, never the operator's real state.
Explicit touched-test checking initially lacked JSX support, then passed with
`--jsx react-jsx` and **all strict flags retained**. With valid environment a real
sandbox gate exposed8 terminal-error classification regressions (30pass/8fail), not a
missing sandbox. Runtime fixed them; an independent Node22 rerun now passes the16
credential-path cases plus13 controller tests (**29/2 files**,zero skips). Complete
final gates subsequently repeated these cases successfully; see the final results above.

The prepared snapshot's full **`npm run build` passes** helper/worker/server/web,
including fresh Rust release compilation; Vite's599.22kB chunk warning is non-failing.
Independently rerun hidden-helper acceptance passes **4/4**. The complete disposable
operator walkthrough passes against the source entrypoint and again against the actual
**production-built `dist/server/server/index.js` using absolute Node22.22.1**. The latter
reuses the exact `Walkthrough` from `deploy/verify-auth-deployment.py`, changing only its
subprocess command/node PATH, without modifying app/security/test source. It proves:

- Six invalid/missing auth cases fail before SQLite, with no hash disclosure.
- Real rootless nginx mTLS protects HTTP and WS; HTTPS→HTTP preserves Host/Origin/cookie;
  Secure host-only72h cookies, login, CSRF, logout and wrong-Origin denial work.
- Actual sandbox startup, admin workspace create/atomic membership, no default grants,
  permitted-user history and disjoint-user directory/admin-command/history denial.
- Stopped complete backup/quarantine/restore19 files including native default+local Pi,
  restrictive modes/bytes/SQLite integrity; old cookies denied, fresh login succeeds.
- Actual synthetic v9 workspace/history migrates to v10 with zero default memberships.

This closes the local **clean Node22 native installation + built application smoke**
obligation, not arm64, the entire prompt/image/search/event adversarial matrix, an older
binary downgrade, target-host systemd/firewall/CA acceptance or deployment authorization.
The walkthrough now selects the caller's absolute Node executable. After the clean build,
the built-process variant is reproducible from the disposable checkout with Node22 first
on PATH (only a test harness subprocess command changes):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
from pathlib import Path
import runpy
import tempfile
root = Path.cwd()
module = runpy.run_path(str(root / 'deploy/verify-auth-deployment.py'),
                       run_name='verification_operator_module')
with tempfile.TemporaryDirectory(prefix='chatwca-built-auth-verification-') as temporary:
    walkthrough = module['Walkthrough'](Path(temporary), False)
    walkthrough.entrypoint = [walkthrough.node[0], str(root / 'dist/server/server/index.js')]
    try:
        walkthrough.verify()
    finally:
        walkthrough.close()
PY
```

## Owned startup regression slice (fresh acceptance)

`tests/unit/startup.test.ts` (17 tests),
`tests/integration/workspace-startup.test.ts` (3 tests), and the new
`tests/fixtures/auth-startup.ts` now use genuine restrictive synthetic account files,
required startup configuration, real native Argon2 HTTP login, and authenticated
cookie/Origin/Host WebSockets. The initial legacy tests failed required-auth admission;
the migrated combined run passes **20/20 across 2 files**, zero skips. An explicit
strict NodeNext check of all three touched TypeScript files passes with zero diagnostics.

Coverage includes dependency-order startup/cleanup failures, canonical/configured
credential protection through probes and worker admission, private role-config reads,
workspace persistence/scoped history without preselection scans, and an actual startup
function restart denying the old cookie while a fresh login succeeds. Independent
`access.changed`/workspace-list broadcasts are not mistaken for correlated command
completion; no destructive command is automatically replayed. These are real mounted
source-server tests, not proof of a production-built process entrypoint or all command
families. No production fallback was added to make old anonymous fixtures pass.

## Subsequent genuine boundary repairs (not a settled-tree full-suite claim)

Four bounded verifier followups are complete with explicit strict touched-test checks:
transport18; real-pgvector authenticated search50; native lifecycle9 (adjacent44); and
new real-sandbox ordinary-user6. Lifecycle preserved its original final-queue assertion,
which exposed a production queue-publication defect; runtime-fix repaired exact-object
insertion/durable-consumption/clear notification rather than weakening the assertion.

`tests/integration/auth-sandbox-members.test.ts` and its new fixture preserve actual
`startChatWcaServer`, probes, SQLite/admissions/auth, registry/Pi, Bubblewrap and helper.
Only original-call-through public factory options select empty credentials/faux provider
IO. In BOTH isolated and managed-egress profiles the six tests prove actual member tool
read, active Bash abort/replacement/reopen/native authors; zero/disjoint denials before
model/worker/native IO; safe workspace and actual tool-produced native message-image
bytes; direct/parent/symlink/encoded/relocated credential paths rejected by the worker
itself, not only MIME filtering; completed real image read→final HTTP revoke/regrant AND
logout suppression, with current peer/fresh-read positive controls.

The new test is now in the explicit `test:sandbox-real` list. Independent Node22.22.1
`CHATWCA_SANDBOX_RESOURCE_STRESS=1 npm run test:sandbox-real` passes **44 tests / 8 files /
zero skips** (`/tmp/chatwca-verification/sandbox-expanded-node22.log`). The primary browser
owner reports actual-startup/native-worker/auth/roles/shared-author/branch/queue/logout
acceptance **13/13**, frontend **138**. Current configured aggregate typecheck and diff
check passed. The intermediate default legacy run discovered73:28pass/43fail/2mode-dependent
skips; subsequent repairs preserved scenarios and the final combined91 run passes89 plus
2mode-dependent skips, covered by the opposite-mode run. Intermediate failures remain
retained; the final complete isolated outcomes above supersede these bounded counts.

## Design §16 acceptance-to-evidence map (current, not final approval)

`PASS locally` identifies actual tested boundaries, not every Cartesian combination or
platform. `Built27` below is the independently rerun `auth-built-matrix` suite in BOTH
profiles; `Native13` is the independently rerun `pi-attribution-acceptance` suite on
Node22. Explicit source-only/unexecuted variants stay visible; the finite built matrix
is no longer an open item. Platform acceptance covers Linux x86_64 only; ARM64
execution is not required.

| Design item | Concrete evidence boundary | Current result / limit |
|---|---|---|
| 16.1.1 invalid/missing/duplicate/hash/no-admin startup | `auth-accounts`, `auth-config`, `startup`; real operator source + built six invalid cases before SQLite | PASS on supported Linux x86_64 |
| 16.1.2 correct/equivalent wrong/unknown login, bounded resources | `auth-passwords/login/transport`; real Argon2 production fixtures and Built27 | PASS local Node22/native/HTTP/browser generic failures/429 |
| 16.1.3 token rotation/absolute72h/no browser persistence | `auth-sessions/transport`, `web-auth`, real operator cookie expiry, actual auth18, Native13 actual expiry | PASS local native/cookie/browser storage/network/absolute expiry |
| 16.1.4 HTTPS proxy cookie flags/explicit loopback | Actual built nginx mTLS HTTPS→HTTP walkthrough, `auth-config` | PASS Secure host-only72h and actual Host/Origin preservation |
| 16.1.5 shared-token logout, independent devices | `auth-production-transport`, actual browser/operator; Built27 all5 roles/tabs/distinct devices; Native13 | PASS local real logout/native continuation/peer/stale-device behavior |
| 16.1.6 idle WS expiry/restart tokens | Production transport real timer, workspace-startup restart, built backup/restore | PASS actual timer/restart/restore; no session persistence fallback |
| 16.1.7 Origin/CSRF/forwarding identity spoofing | `auth-transport`, production WS upgrades, built nginx/operator and Built27 | PASS local mounted negatives; dependency review separate |
| 16.2.1 admin workspace/job authority | Built27 all13 administrative commands with success controls, active real worker job/abort; guarded executor suites | PASS compiled production dispatch/SQLite/Pi/jobs |
| 16.2.2 disjoint metadata/history/messages/images/search/events | Built27 actual5 principals, duplicate native IDs, all HTTP families/27 commands/emitted frame audiences/provider+worker canaries; auth browser | **PASS finite built matrix BOTH profiles**,135 unique principal-command pairs/profile; no claim every theoretical event variant fired |
| 16.2.3 all member chat controls/shared deletion | Built27 all14 permitted nonadmin commands for admin/Alice/Bob/peer, active queues/fork/rewind/reopen and peer deletes Alice history; browser/native lifecycle | PASS actual native controls/shared destruction; compound faults have separate evidence |
| 16.2.4 crafted admin/membership/directory/job commands | Built27 valid13 admin-command denials per ordinary user, actual admin positives, directory HTTP role control | PASS all5-principal production matrix; no fake forbidden policy |
| 16.2.5 guessed IDs/mismatched ownership | Built27 all5 native ownership/guessed-ID cases, image pre-IO denials; authorization/search suites | PASS local built/source pre-IO masks, no bytes/provider/worker effects |
| 16.2.6 zero memberships no results/broadcasts | Built27 zero's all27 outcomes, empty workspace/search/counts, no provider calls, aggregate all-device frames | PASS actual compiled zero-scope boundary |
| 16.2.7 assignment/profile-switch races | Membership SQLite constraints, authorization and workspace original-receipt rechecks; real admission/replacement tests | PASS source constraints/action races; **built effective profile-switch/replacement race not repeated** |
| 16.2.8 credential parent/symlink/global/image/tool paths | Real sandbox16 + authenticated BOTH-profile6 and real44 stress gate; Built27 actual image/worker direct/symlink/parent/cross-workspace attacks | PASS layered real worker/HTTP controls with safe positives; **full built global-RO/relocated alias variants not repeated** |
| 16.2.9 busy/job ownership | Registry/runtime/jobs suites; Built27 on-disk Bash marker + interactive prompt denial + active admin job.abort | PASS actual native/built ownership and final regressions |
| 16.3.1 every-device revocation/subscription/browser eviction | Production transport multi-device receipts/resync, outbound buffers, auth browser epochs/eviction; Built27 aggregate connected/revoked sockets | PASS local source/browser/built named recipient cases; no all-platform/device Cartesian claim |
| 16.3.2 server-queued work denied before synchronous handoff | Genuine prompt original receipts/busy/fork/runtime/session barriers; Built27 actual socket-queued revoke/regrant and fresh positive; Native13 actual worker | PASS no native/provider IO before stale handoff; no later originating-session SDK checks |
| 16.3.3 in-flight history/images/search/buffer suppression | Outbound/guarded history; real SQL; BOTH-profile worker HTTP barriers; Built27 completed worker images after revoke/regrant/logout and current peer controls | PASS actual source/built final bytes and buffered receipt boundaries |
| 16.3.4 revoke before rerank/while dispatched | Real pgvector/pinned-Pi input capture; Built27 actual SQL before-rerank and provider-dispatched barriers | PASS actual no newly unauthorized dispatch / no stale HTTP bytes; peer search works |
| 16.3.5 admitted preparation may continue | Built27 actual SDK input/completed image normalization across membership revoke; Native13 actual automatic compaction BOTH profiles, admin extensions/images across logout/72h-expiry/socket loss | PASS named native preparations, exact authors and current-peer/stale-requester behavior; **compaction/admin extensions source-native, not built**, no barrier inside resize decoder claimed |
| 16.3.6 frozen identity across later insertion/consumption | Native13 actual image-only steer+followUp insertion after logout/consumption; Built27 identical Alice followUp/peer steer consumed after revoke; auth browser18 | PASS exact handoff→queue→entry IDs/authors/current-peer delivery; not every session×boundary combination |
| 16.3.7 native failure/cancellation/cleanup semantics | Native13 actual handled/thrown/structured errors across logout; actual append/dirty-writer/queue/runtime abort/replace/shutdown suites; built active worker abort | PASS source/native outcomes and built success/abort; **built injected persistence/preflight/clear/shutdown-failure combinations unexecuted** |
| 16.4.1 lexical/vector/rerank/count/status/cursor/cache scope | Real pgvector authenticated search suites, revoked cached cursors; Built27 all5 scopes/status/read/rerank/input canaries | PASS actual final integration283 with required SQL/built flags, zero skips |
| 16.4.2 admin/job own-workspace agent tools | `conversation-runtime`, actual BOTH-profile sandbox-conversation-runtime and workspace-history tests | PASS real source/native tool scoping; **built admin/job conversation_search/read invocation not executed**; built coding read/bash is not relabeled |
| 16.4.3 ordinary/images-only/steer/followUp lifecycle authors | Native adapter/fork/rewind/reload/restart suites, browser collaboration; Native13 actual image queues; Built27 native all-controls/reopen/branch | PASS named exact native lifecycle/image/queue cases; no every-image×operation×profile claim |
| 16.4.4 identical concurrent/overtaking authors | Native exact core objects/entry IDs; auth browser Alice/Bob same inputs; Built27 identical peer-steer/Alice-followUp native order | PASS exact IDs/distinct frozen authors, never text matching |
| 16.4.5 rejected/cleared/abort/fault/replacement attribution | Actual native append/metadata/dirty-writer/clear/abort/replacement tests; Native13 handled/provider errors + later clean success | PASS native cleanup/correlation/fault evidence; built fault injection not inferred |
| 16.4.6 immutable historical names/removal, legacy CLI/job Run-now labels | Native13 disk account rename→removal/reconstructed login/auth graph/guarded native reopen with historical lookup trapped; actual persisted job/CLI/browser labels; built operator account restart | PASS local immutable native/account/job/legacy evidence; **full-process changed-account historical-author browser combination not executed** |
| 16.4.7 metadata excluded from model/dialogue/embeddings, CLI | Actual native provider/extractor/exact embedding inputs and CLI smoke; Built27 native author rows absent from provider/embedding requests | PASS real native/source/built input exclusion and CLI |
| 16.5 layers/release gates | Final full unit2490/integration283/strict78/typecheck; unchanged-build/browser/SDK/native/sandbox/operator/static gates; independent built27+27/native13 | Local gates PASS on supported Linux x86_64; **BLOCKED** audit3high5moderate; named built limits remain, no release approval |

## Final static production call-site review

Reviewed the final copied source plus actual request tests; raw grep evidence is
`settled/static-call-site-audit.txt` under the verifier artifact directory.

- `src/server/index.ts` requires `ServerSecurity`; actual startup loads accounts and
  constructs the shared session/login/membership graph before opening traffic. `/api`
  transport precedes private config/images/search; WS upgrade admits and binds a real
  session. Public health is minimal. Static-file credential identity checks remain.
- `src/server/protocol.ts` exports the authenticated protocol as its production class.
  The deprecated pure `dispatchClientCommand` has no production caller; it remains
  trusted-service characterization only, not an anonymous/parallel mounted transport.
- `auth/composition.ts` wires all27 command types (workspace.list separately) to explicit
  guarded executors. Protocol captures original admission before the socket queue;
  dispatcher/projections preserve the executor's original completion checks. No fresh
  grant is substituted for a stale request after awaits or revoke/regrant.
- Every actual protocol send uses `AuthorizedOutbound` with an explicit authenticated,
  admin, complete-workspace-list, workspace or original-recipient audience. Only ready,
  shutdown and empty access.changed qualify for generic authenticated delivery. Job
  events remain admin-only; workspace events authorize current recipients independently.
  Closed detached response snapshots exclude parent receipts/submission internals.
- The only low-level application socket send found is `outbound-flow.ts:#write`;
  its synchronous delivery check immediately precedes `socket.send`. Application queues
  also discard revoked receipts while backpressured; original correlated drops settle
  conservatively rather than replaying destructive commands.
- Browser search mounts a required `BrowserConversationHistory`, never raw SearchService.
  Image ownership/runtime and original HTTP authority survive async reads and final bytes;
  actual worker-read and SQL/rerank barriers are dynamically exercised above.
- Prompt guards end at the final check-and-synchronous-Pi handoff. Native attribution
  uses exact objects/canonical entry IDs and independent lifecycle/fault handling, not
  originating-session checks during admitted SDK preparation/queues. Requester result
  and current peer event checks remain separate. Terminal and queue defects discovered
  in verification were fixed without changing that approved policy.

No reachable anonymous constructor fallback, implicit audience, raw browser search or
unguarded dispatcher/final send was found in these reviewed call sites. This is a bounded
code/request review, **not** proof of unexercised built variants or an independent
penetration-test/dependency-risk approval.

## Open mandatory gates

- **Local finite matrix CLOSED:** actual compiled production startup,5principals×27
  commands, all HTTP families/emitted frame/provider/worker canaries pass BOTH profiles;
  final full unit/integration/strict/configured checks rerun after all new tests. Do not
  retain the superseded blanket claim that this local route matrix is missing.
- **Named unexecuted variants remain:** built automatic compaction/unrestricted admin
  extension prep and injected native persistence/preflight/clear/shutdown failures;
  built admin/job agent-history tool invocation; full built global-read-only/relocated
  credential alias and effective profile-switch/runtime-replacement races. Existing
  source/native tests above remain actual evidence, not newly claimed built coverage.
  Not every session/logout/expiry/socket-loss × input/image/queue boundary is crossed.
  Reconstructed changed-account historical-author HTTP+WS/native proof is not a full-
  process browser restart case. These limits are not hidden by aggregate green counts
  and do not justify blanket Task18/20/release approval.
- **Platform scope satisfied on Linux x86_64:** ARM64 is not supported and its
  installation/runtime tests are not a release gate. The earlier ARM64-blocker
  discovery reports are retained as historical artifacts only, not current open
  acceptance. Cross-architecture policy checks do not create a support commitment.
- Dependency risk remediation or an explicit reviewed release decision is missing.
  Audit reports Pi's pinned transitive `undici`/`minimatch` chain, `body-parser`, `qs`,
  `vite`, `vitest`, and `@vitest/mocker`. `body-parser` compressed-request DoS
  ([GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828)) is
  relevant to HTTP review, but the mounted login/protected-mutation transport rejects
  non-identity Content-Encoding before parsing and both JSON parsers set `inflate:false`;
  `auth-transport.test.ts` covers gzip rejection. This is a compensating control, not a
  patched dependency. No application `qs.stringify` call or Vite/Vitest runtime import
  was found in server source; dev/mock server advisories still require isolated tooling.
  Pi's `undici` HTTP/TLS/redirect/WebSocket/EventSource advisories and minimatch glob
  amplification ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249))
  require dependency/call-site-specific review; application-owned HTTP fetches reject
  redirects, but that does not establish the SDK's complete transport behavior. No broad
  SDK upgrade is authorized. Decision for this batch: **defer release**, retain the exact
  pinned SDK, request narrow reviewed remediation or explicit risk approval; no advisory
  is claimed fixed or accepted.

**Release remains BLOCKED.** Successful standalone/baseline gates are useful evidence,
not permission for partial multi-user exposure.
