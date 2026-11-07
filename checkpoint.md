# Authentication implementation checkpoint — LOCAL GATES PASS; RELEASE NOT APPROVED

Current checkpoint for [plan.md](plan.md) and [design.md](design.md). **Not deployment
or multi-user exposure approval.** Local functional gates and the finite built
five-principal matrix pass with **Pi1.5.0**. The npm graph audits clean, application
overrides are removed, and the previous embedded CLI/RPC dependency blocker is
remediated in the reviewed scope. Named coverage limits and target-host operational
sign-off remain below. Linux x86_64 is the only supported deployment target; ARM64
is out of scope, not a release gate.

## Enforced source boundary

Mandatory account/origin startup, a single shared authorization graph, authenticated
HTTP/WS, exhaustive guarded dispatch, explicit outbound audiences, role-safe views,
guarded images/search, revocation/resync, native user/job attribution and browser
sessions/RBAC/authors are mounted. The previous unmounted-prototype descriptions are
historical, not the current implementation.

Approved policy is unchanged: the final original-authority check followed synchronously
by Pi invocation admits shared work. Socket/server waiting is not admission. Admitted
SDK preparation/extensions/compaction/queue insertion/consumption/model/tool execution
does **not** reauthorize the originating session. Stale requester delivery is separately
denied; independently authorized peers retain shared events. No SDK upgrade/private
admission hook is a prerequisite merely for revocation.

## Final local functional results

Pi upgrade, 2026-11-07: fresh disposable Node22.22.1 installation,
**440 packages**, Linux x86_64, **Pi1.5.0**, unchanged Argon2 0.45.2/better-sqlite3
13.0.3, real Bubblewrap and disposable PostgreSQL17/pgvector. Pi supplies Undici8.12.3
and Minimatch11.0.3 upstream; **no application dependency overrides remain**.
body-parser2.4.0/qs6.17.1/Vite7.3.7/Vitest4.1.12 remain from the prior narrow update.
The [Pi upgrade report](docs/pi-1.5-upgrade.md) records schema-coercion protection,
stronger persistence-rollback expectations and actual bundled-artifact checks.
No production configuration/data/credentials/sessions used. Results below are rerun
with the new dependencies.

| Gate | Actual final result |
|---|---|
| Configured typecheck | PASS, zero diagnostics |
| Clean production helper/worker/server/web build | PASS; non-failing Vite chunk-size warning |
| Unit, final test tree | **2,496 PASS / 127 files / zero skips** |
| Integration, real pgvector + sandbox/resource flags + built matrix enabled | **292 PASS / 33 files / zero skips**, including 9 new native raw-tool-argument denials |
| Native preparation/account-author acceptance | **13 PASS / zero skips**, included in freshly rerun full unit |
| NEW actual production-built five-principal matrix, independently rerun | **27/27 isolated + 27/27 managed-egress PASS / zero skips**; all27 WS commands per principal, every HTTP family, emitted audiences/provider/worker canaries |
| Default browser, both legacy+auth projects | **89 PASS / 91 discovered / 2 conditional history skips** |
| Opposite optional-history mode | **2 PASS / 4 discovered / 2 opposite-mode skips**; all four history cases executed across modes |
| Dedicated real auth browser | **18 PASS / 18 discovered** |
| Pinned SDK/native JSONL + dependency compatibility smoke | **28 PASS / zero skips**, including 6 dependency checks with actual packaged CLI/RPC matcher and dispatcher |
| Native helper | **12 PASS**, freshly rerun |
| Architecture policy | **1 PASS / 11 filtered**, freshly rerun; **NOT arm64 installation** |
| Actual sandbox + opt-in resource stress | **44 PASS / 8 files / zero skips**, included in freshly rerun full integration |
| Hidden password-helper acceptance | **4 PASS** |
| Complete actual production-built Node22 operator walkthrough | PASS: nginx mTLS HTTP+WS, actual sandbox/grants, stopped19-file/native-Pi restore, v9 migration, account rename/removal |
| Explicit strict touched tests/configs | **79 TS files PASS**, including files omitted by configured test tsconfig; all3 SDK/dependency `.mjs` strict checks PASS |
| Static call-site / artifact review / source consistency / diff whitespace | PASS within reviewed boundaries; 82 installed bundled JS files match separately downloaded official 1.5.0 tarball; targeted bundled fix/behavior checks PASS |
| Dependency audit, full and production-only | **PASS / exit0: zero vulnerabilities**, no overrides; targeted bundled checks supplement rather than overstate npm audit coverage |

Current Pi-update evidence: `/tmp/chatwca-pi-update/final/`; disposable build
`/tmp/chatwca-pi-check-PNWp60`. Fresh installation, typecheck, clean build, full
unit/integration, both built profiles, browser modes, SDK/dependency smoke, native,
operator and strict checks are rerun for this graph. Initial Pi-upgrade unit failures
are retained under `/tmp/chatwca-pi-update/`: the obsolete phantom-entry expectation
was replaced by a stronger rollback check, and genuine null-query coercion required
a raw pre-coercion guard plus new no-HTTP-IO negatives. Final complete gates pass;
no failing security assertion was hidden. See the upgrade report for exact boundaries.

Earlier auth evidence remains under `/tmp/chatwca-verification/final-followup/` and
`/tmp/chatwca-verification/settled/`, with prior build `/tmp/chatwca-release-final-lxMnRr`.
The intermediate narrow update is retained under `/tmp/chatwca-dependency-update/`
and [dependency-update history](docs/dependency-updates.md). Those earlier reports
used prior graphs; do not present them as fresh evidence for Pi1.5.0.
Counts overlap, not a unique-test sum.

Initial failed full gates remain under `/tmp/chatwca-verification/final/`. Settled
integration initially had8 legacy fixture failures; only default-model identity/policy
and obsolete admin access.changed expectations were repaired, then the entire affected
gates passed. Original failures/manifests remain; no failing assertion was hidden.

## Task-to-evidence status

“Implemented” does not mean every task acceptance is closed. Detailed design §16
case mapping and explicitly unproved combinations: [release evidence](docs/auth-release-evidence.md).

| Tasks | Current status / concrete boundary |
|---|---|
| 1–4 | Implemented exact native attribution/queues/reopen/fork/rewind. Actual fault/context/extract/embedding/CLI and authenticated lifecycle9/browser proof; NEW native13 covers actual image/queue/extension/automatic-compaction preparation, native failures and reconstructed historical authors. Built27 BOTH profiles adds ordinary/image/queue/lifecycle proof; no untested Cartesian combinations inferred. |
| 5 | Implemented trusted scheduled/Run-now job authors; actual SQLite/Pi native persistence, failure, rename snapshot and session-independent runner evidence. Final functional suites green; cross-boundary gaps remain under18. |
| 6–7 | Mounted guarded workspace/all8 job commands, real SQLite mutation/diagnostic/race tests; ACK and admin-resync regressions repaired without guessed client success. |
| 8–10 | Mounted closed projections/authenticated transport/exhaustive27-command dispatch and explicit audiences. Static audit found no reachable legacy/raw browser path. Legacy pure characterization helper remains unmounted, not an alternate transport. |
| 11 | BOTH-profile member worker/workspace/native images and direct/parent/symlink/encoded/relocated credential denials. NEW built five-principal image positives/pre-IO denials and completed worker-read→HTTP revoke/regrant/logout barriers; peer/fresh controls pass. Full built global/relocated aliases are not repeated. |
| 12 | Real pgvector authenticated lexical/vector/count/cache/cursor/rerank/final-send proof; NEW built all5 scopes and before/after-provider revoke/regrant. Final required integration292 passes without skips. |
| 13–14 | Mounted original receipts/current recipients/resync/required startup. Built Node22/nginx/mTLS/restart/migration/restore plus NEW BOTH-profile five-principal27-command/HTTP/emitted-event matrix, prehandoff denial and posthandoff peer/stale delivery proof. |
| 15–17 | Role-safe UI/epochs/sticky logout/members/authors/draft-image eviction implemented. Final default89 + dedicatedauth18, alternate history and frontend/full unit gates pass, including genuine native/shared branch/queue/session cases. |
| 18 | **LOCAL FINITE MATRIX VERIFIED / ROLLOUT NOT APPROVED**: actual built all5 principals×27 commands, all HTTP families/emitted audiences/provider-worker canaries and named races pass BOTH profiles; native13 closes named preparation/account seams. Prior dependency blocker remediated by Pi1.5.0; target-host sign-off and exact unexercised built variants below are not inferred complete. ARM64 remains out of scope. |
| 19 | Operator docs/helper/proxy/unit/examples and real disposable source/built setup/recovery/account lifecycle verified. Target-host firewall/systemd/CA operational sign-off and older-binary downgrade are not claimed. |
| 20 | Final Pi1.5 gates/strict79/artifact review/evidence consolidation executed. Local finite matrix and dependency remediation pass; **no release/deployment approval** is inferred for bounded remaining variants or target-host operation. |

## Remaining release acceptance and operational sign-off

The old **3 high / 5 moderate** graph and Pi1.2 embedded-copy blocker are remediated:
Pi1.5.0 supplies updated upstream dependencies/bundles, audit is **0**, and actual
bundled fix/behavior checks pass. No risk waiver or manual bundle patch is used.
This targeted remediation is not an exhaustive advisory exploit suite or general
approval of arbitrary extensions. Target-host firewall/systemd/CA operational sign-off
and the named built coverage limits remain; no production rollout was requested.

The local built finite matrix is no longer missing. Limits remain: built automatic
compaction/unrestricted extensions and injected persistence/preflight/clear/shutdown
faults are source-native evidence only; built admin/job agent-history tool invocation,
full global/relocated mount aliases and effective profile-switch/replacement races were
not repeated. No every-device×preparation×platform crossproduct or full-process
renamed/removed-author browser scenario is claimed. Native13 does reconstruct real
account directories/auth HTTP+WS and native reopen without historical account lookup.
See the acceptance map for each concrete boundary rather than blanket-completing18/20.

Pi/dependency-verifier-created pgvector containers and their anonymous volumes are
removed after their respective runs; build checkouts/logs are retained for review.
Operator instructions: [auth operations](docs/auth-operations.md). Historical increments:
[auth implementation](docs/auth-implementation.md).

No production deployment/restart, paid inference, manual installed-file patch, reset,
staging or commit occurred. The explicitly authorized SDK upgrade, repository lockfile
and local node_modules update were performed. Disposable restart/restore is test
acceptance only.
