# Authentication implementation checkpoint — RELEASE BLOCKED

Current checkpoint for [plan.md](plan.md) and [design.md](design.md). **Not deployment
or multi-user exposure approval.** Local functional gates and the finite built
five-principal matrix pass. The updated npm graph audits clean (zero vulnerabilities),
but Pi's separately prebundled CLI/RPC artifacts still require a dependency-risk
decision; unexercised built variants are explicitly bounded below. Linux x86_64 is
the only supported deployment target. ARM64 is out of scope, not a release gate.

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

Dependency update, 2026-11-07: fresh disposable Node22.22.1 installation,
**438 packages**, Linux x86_64, unchanged Pi1.2.0/Argon2 0.45.2/better-sqlite3 13.0.3,
real Bubblewrap and disposable PostgreSQL17/pgvector. Updated body-parser2.4.0,
qs6.17.1, Undici8.12.2, Minimatch11.0.1, Vite7.3.7 and Vitest4.1.12. Exact Pi
transitive security overrides and the bundled-artifact limit are documented in
[dependency update](docs/dependency-updates.md). No production configuration/data/
credentials/sessions used. Results below are rerun with the new dependencies unless
explicitly labeled prior evidence.

| Gate | Actual final result |
|---|---|
| Configured typecheck | PASS, zero diagnostics |
| Clean production helper/worker/server/web build | PASS; non-failing Vite chunk-size warning |
| Unit, final test tree | **2,490 PASS / 127 files / zero skips** |
| Integration, real pgvector + sandbox/resource flags + built matrix enabled | **283 PASS / 33 files / zero skips** |
| Native preparation/account-author acceptance | **13 PASS / zero skips**, included in freshly rerun full unit |
| NEW actual production-built five-principal matrix, independently rerun | **27/27 isolated + 27/27 managed-egress PASS / zero skips**; all27 WS commands per principal, every HTTP family, emitted audiences/provider/worker canaries |
| Default browser, both legacy+auth projects | **89 PASS / 91 discovered / 2 conditional history skips** |
| Opposite optional-history mode | **2 PASS / 4 discovered / 2 opposite-mode skips**; all four history cases executed across modes |
| Dedicated real auth browser | **18 PASS / 18 discovered** |
| Pinned SDK/native JSONL + dependency compatibility smoke | **26 PASS / zero skips**, including 4 new real Pi-filter/HTTP-dispatcher checks |
| Native helper (prior unchanged Rust evidence) | **12 PASS** |
| Architecture policy (prior unchanged Rust evidence) | **1 PASS / 11 filtered**; **NOT arm64 installation** |
| Actual sandbox + opt-in resource stress | **44 PASS / 8 files / zero skips**, included in freshly rerun full integration |
| Hidden password-helper acceptance | **4 PASS** |
| Complete actual production-built Node22 operator walkthrough | PASS: nginx mTLS HTTP+WS, actual sandbox/grants, stopped19-file/native-Pi restore, v9 migration, account rename/removal |
| Explicit strict touched tests/configs | **78 TS files PASS**, including files omitted by configured test tsconfig; all3 SDK/dependency `.mjs` strict checks PASS |
| Static call-site review / source consistency / diff whitespace | PASS within reviewed boundaries; no production imports of Pi's bundled CLI/RPC found |
| Dependency audit, full and production-only | **PASS / exit0: zero vulnerabilities**; bundled SDK copies are outside npm override/audit coverage |

Current dependency-update evidence: `/tmp/chatwca-dependency-update/`; disposable
build `/tmp/chatwca-dependency-check-9tZb6v`. Fresh installation, typecheck, clean build,
full unit/integration, both built profiles, browser modes, SDK/dependency smoke and
strict checks are rerun for this dependency graph. Original missing-vector and shared-
public-schema verification errors are retained, not hidden; complete integration283
passes after correct separate-DB provisioning, without changing source/assertions.
See the dependency update document for exact commands, logs and artifact boundaries.

Earlier auth evidence remains under `/tmp/chatwca-verification/final-followup/` and
`/tmp/chatwca-verification/settled/`, with prior build `/tmp/chatwca-release-final-lxMnRr`.
Those reports used the prior dependency graph; do not describe them as fresh evidence
for the updated install. Counts overlap, not a unique-test sum.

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
| 12 | Real pgvector authenticated lexical/vector/count/cache/cursor/rerank/final-send proof; NEW built all5 scopes and before/after-provider revoke/regrant. Final required integration283 passes without skips. |
| 13–14 | Mounted original receipts/current recipients/resync/required startup. Built Node22/nginx/mTLS/restart/migration/restore plus NEW BOTH-profile five-principal27-command/HTTP/emitted-event matrix, prehandoff denial and posthandoff peer/stale delivery proof. |
| 15–17 | Role-safe UI/epochs/sticky logout/members/authors/draft-image eviction implemented. Final default89 + dedicatedauth18, alternate history and frontend/full unit gates pass, including genuine native/shared branch/queue/session cases. |
| 18 | **LOCAL FINITE MATRIX VERIFIED / EXTERNAL BLOCKED**: actual built all5 principals×27 commands, all HTTP families/emitted audiences/provider-worker canaries and named races pass BOTH profiles; native13 closes named preparation/account seams. The dependency decision remains mandatory; ARM64 is out of scope; exact unexercised built variants are listed below, not inferred complete. |
| 19 | Operator docs/helper/proxy/unit/examples and real disposable source/built setup/recovery/account lifecycle verified. Target-host firewall/systemd/CA operational sign-off and older-binary downgrade are not claimed. |
| 20 | Final local gates/strict78/call-site review/evidence consolidation executed; **RELEASE BLOCKED** by the dependency decision and bounded remaining variants, not by the now-verified local finite matrix. |

## Remaining release blockers

1. The resolved npm graph is remediated: **audit0**, down from **3 high / 5 moderate**.
   However, pinned Pi1.2.0 ships prebundled CLI/RPC chunks with embedded Undici and
   recursive Minimatch code that npm overrides cannot replace. ChatWCA's production
   main SDK imports use the patched unbundled graph; README `npx pi` commands use the
   bundled CLI. Obtain reviewed artifact exclusion/risk acceptance or separately
   authorize an SDK upgrade/reproducible bundle remediation. No such approval is
   recorded. **Decision: continue to defer release**, not claim every shipped byte fixed.

The local built finite matrix is no longer missing. Limits remain: built automatic
compaction/unrestricted extensions and injected persistence/preflight/clear/shutdown
faults are source-native evidence only; built admin/job agent-history tool invocation,
full global/relocated mount aliases and effective profile-switch/replacement races were
not repeated. No every-device×preparation×platform crossproduct or full-process
renamed/removed-author browser scenario is claimed. Native13 does reconstruct real
account directories/auth HTTP+WS and native reopen without historical account lookup.
See the acceptance map for each concrete boundary rather than blanket-completing18/20.

All three dependency-verifier-created pgvector containers and their anonymous volumes
were removed after their respective runs; build checkouts/logs are retained for review.
Operator instructions: [auth operations](docs/auth-operations.md). Historical increments:
[auth implementation](docs/auth-implementation.md).

No production deployment/restart, paid inference, SDK version change, manual installed-
file patch, reset, staging or commit occurred. Repository dependencies/lockfile and local
node_modules were updated. Disposable process restart/restore is test acceptance only.
