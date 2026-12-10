# Pi SDK 1.2.0 → 1.5.0 upgrade

## Decision and dependency graph

The user explicitly authorized updating Pi after the first dependency-security pass.
Pin **`@earendil-works/pi-coding-agent@1.5.0`** and the direct test/provider dependency
**`@earendil-works/pi-ai@1.5.0`** together. Pi's internal agent-core, codemode, MCP,
telemetry and TUI packages are also 1.5.0; the new pi-schema package is 1.5.0.
Remove both application overrides: upstream now supplies **Undici 8.12.3** and
**Minimatch 11.0.3**. Compatible `marked-cjk-friendly` 0.1.2 is a new transitive
package. No other existing resolved dependency versions change.

`npm ls --all` succeeds. Full and production-only npm audits exit **0**, with
**zero vulnerabilities**. The Node requirement remains **>=22.19.0**. Argon2,
better-sqlite3, and the existing Vite/Vitest security updates are unchanged.
Use the updated lockfile with `npm ci`; no installed package source is manually patched.

## Compatibility review and application changes

Reviewed the published 1.3/1.4/1.5 changelog and the native `AgentSession` and
`SessionManager` differences against 1.2.0. Important boundaries:

- **Failed persistence now rolls back memory.** Pi 1.5 removes a failed entry from
  its in-memory entries/index and restores the previous leaf. Characterization and
  adapter tests now require the absence of phantom user/custom entries, including
  equality of the persisted and in-memory branch IDs after a metadata fault. This
  is a stronger expectation, not hiding a failing security assertion. Separate user
  and author-metadata appends still are not atomic. The adapter still reports failure,
  suppresses attributed success, retires the writer and reopens incomplete users as
  unknown; no claim of partial-write/crash atomicity is added.
- **Tool validation now uses pi-schema and broader coercion.** A real test found
  `queries: null` became `queries: ["null"]`. ChatWCA's Brave tool now checks raw
  queries in the public `prepareArguments()` hook before schema coercion, preserving
  its required nonempty string-array contract. The complete closed schema still runs
  afterward. Six additional unit cases and nine actual native-runtime cases reject
  null/scalars/non-string arrays and legacy/ambiguous inputs without Brave HTTP IO.
  Valid single/batched queries and provider-required nullable optional counts remain
  covered by native positive cases. No SDK or authorization hook is patched.
- **Exact object identity, queues and admission remain compatible.** Native tests
  still exercise image normalization, extension/automatic-compaction preparation,
  same-text overtaking queues, durable attribution, clear/abort, fork/rewind/reopen,
  changed-account historical authors and lifecycle failures. Admission is still the
  final synchronous server check-and-Pi-handoff, not a later SDK preflight callback.
- **Tool restoration and compaction changed upstream.** The restricted seven-tool
  replacement/allowlist and selected parent-history tools pass real source and built
  integration under both network profiles. These results do not cover arbitrary
  administrator-installed extensions or every compaction/fault combination.
- **Provider catalogs/defaults changed upstream.** Configured administrator defaults
  still take precedence through the existing factory; tests cover that policy with
  faux providers. Operators relying on Pi's automatic model selection must review
  the new catalog/defaults before live use. No live provider or paid inference was used.
- **TypeBox non-JSON features no longer drive tool argument validation.** Application
  schemas use plain JSON-Schema-compatible TypeBox constructs. External extensions
  using refinements, codecs, BigInt/Undefined or registered TypeBox formats need their
  own compatibility review. The JSONL session version remains 3; ChatWCA adds no
  SDK session-format migration or alternate JSONL writer.

## Actual packaged CLI/RPC boundary

The previous blocker was specific: overrides patched the unbundled npm graph but
could not rewrite Pi 1.2.0's embedded CLI/RPC dependencies. Upgrading replaces those
artifacts, rather than declaring the old copies acceptable.

All **82 bundled JavaScript files** in the fresh installation were byte-compared
with the independently downloaded official 1.5.0 npm tarball. The CLI and RPC
entrypoints import the same inspected runtime chunk. Source review finds the
nonrecursive matcher/memoized globstar implementation and the updated Undici fixes
in that chunk, including TLS-option preservation, EventSource parser item/chunk
limits, controller abort for excessive content encodings, null-prototype decoder
lookup and WebSocket reply backpressure. Review notes are retained in
`/tmp/chatwca-pi-update/bundled-security-review.txt`; native/SDK source diffs and
package metadata are alongside them.

`tests/smoke/dependency-overrides.test.mjs` retains its historical filename but now
checks that no overrides apply to Pi and asserts the actual 1.5.0 dependency versions. In
addition to unbundled checks it imports the runtime chunk used by both packaged
entrypoints, exercises resource include/exclude filters, and runs its actual HTTP
dispatcher against loopback gzip JSON, streamed bodies, excessive-encoding rejection
with a healthy subsequent request, and aborts. The existing smoke still executes
an offline native-session export through the actual bundled CLI.

The old override/embedded-copy blocker is therefore **remediated in the reviewed
scope**, not risk-accepted. This is targeted artifact/compatibility evidence, not a
reproducible upstream build proof, exhaustive advisory exploit suite, arbitrary
extension approval or blanket security certification.

## Verification provenance

Final evidence: **`/tmp/chatwca-pi-update/final/`**; disposable checkout:
**`/tmp/chatwca-pi-check-PNWp60`**. Fresh Node **22.22.1**, Linux x86_64,
**440 packages**, real Bubblewrap and disposable PostgreSQL17/pgvector. Search fault
fixtures and the compiled matrix use separate databases. HOME/PI/config/environment
are synthetic and whitelisted; production `.env`, accounts, data, credentials and
sessions are not used.

- Fresh install, dependency tree, full/production-only audits, configured typecheck,
  clean helper/worker/server/web build: **PASS**. Existing nonfatal Vite chunk warning remains.
- Unit: **2,496 PASS / 127 files / zero skips**.
- Integration with real DB, sandbox/resource and compiled-matrix flags:
  **292 PASS / 33 files / zero skips**.
- Actual production-built five-principal matrix: **27 isolated cases** in full
  integration and **27 managed-egress PASS**, zero skips.
- SDK/native/dependency smoke: **28 PASS**, zero skips, including **6 dependency
  checks** and actual CLI/RPC components. `sdk-final.log` reruns the final test bytes
  after the test-only excessive-encoding addition; production bytes are unchanged.
- Browser: **89 PASS / 91 discovered**, dedicated auth **18/18 PASS**, alternate
  history **2 PASS / 4 discovered**. The two conditional skips per history mode
  are complementary; all four cases execute across modes.
- Native helper **12 PASS**, architecture policy **1 PASS / 11 filtered** (not ARM64
  installation), hidden password helper **4 PASS**, and the entire actual built
  Node22 operator walkthrough **PASS** (nginx mTLS HTTP+WS, sandbox/memberships,
  stopped 19-file/native-Pi restore, v9 migration, account rename/removal).
- Explicit strict checks: **79 TS test/config files** and **all 3 SDK/dependency
  smoke `.mjs` files**, zero diagnostics. This supplements configured typecheck;
  it is not a claim that the configured test tsconfig includes every test file.

Initial upgrade evidence is retained separately under `/tmp/chatwca-pi-update/`.
Its unit gate found two failures: the obsolete phantom-metadata expectation and
new null-query coercion. The former was replaced by the stronger rollback check;
the latter required the application guard and additional negative tests. No original
failing assertion is merely deleted or skipped. All final functional gates are
rerun in the fresh final checkout; gate counts overlap, not a unique-test sum.

Local `node_modules` is also updated using `--ignore-scripts`; unchanged native
modules are not rebuilt in place. Verifier-created containers/volumes are removed
after their runs. No production deployment/restart, live inference, staging or commit
is performed. Older-binary downgrade and target-host systemd/firewall/CA approval are
not tested. Previously bounded unexercised built variants remain in
[checkpoint.md](../checkpoint.md); **this SDK upgrade is not deployment approval**.
