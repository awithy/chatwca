# Dependency security update — 2026-11-07

## Current follow-up: Pi 1.5.0 replaces the initial overrides

The user subsequently authorized the SDK upgrade. Agent and pi-ai are now **1.5.0**,
with upstream Undici8.12.3/Minimatch11.0.3 and **no application overrides**. Full and
production-only audits report **0**. Targeted checks of the actual packaged CLI/RPC
fix the old embedded-copy acceptance gap in the reviewed scope. See the
[Pi upgrade report](pi-1.5-upgrade.md) for current compatibility changes and all fresh
gates. No deployment approval is inferred.

**Everything below records the initial Pi1.2.0 update and its then-open blocker.**
Its pin, override, test counts and release-blocked decision are historical, superseded
by the explicitly authorized upgrade above; they are not current requirements.

## Historical initial scope and decision

Apply a narrow security update to the npm dependency graph, not a broad SDK or
major-toolchain upgrade. Keep `@earendil-works/pi-coding-agent` and the direct
`@earendil-works/pi-ai` pin at **1.2.0**, along with the existing Argon2 and SQLite
versions. No authentication/runtime implementation or installed package source is
patched. Use the repository lockfile with `npm ci`.

| Package | Previous resolved version | Updated resolved version | Mechanism |
|---|---|---|---|
| `body-parser` | 2.3.0 | **2.4.0** | Compatible Express transitive update in lockfile |
| `qs` | 6.16.0 | **6.17.1** | Compatible Express/parser transitive update in lockfile |
| `undici` | 8.10.2 | **8.12.2** | Exact root override, including Pi's pin and OpenAI's peer |
| `minimatch` | 10.2.6 | **11.0.1** | Exact override scoped to Pi coding-agent 1.2.0 |
| `vite` | 7.3.6 | **7.3.7** | Raise direct minimum to `^7.3.7` |
| `vitest` and its internal packages, including `@vitest/mocker` | 4.1.11 | **4.1.12** | Raise direct minimum to `^4.1.12` |

The Vitest update also resolves compatible `chai` 6.3.0 and `tinyrainbow` 3.2.0.
Minimatch adds `@isaacs/nonrecursive-glob-match` 1.1.0 (BlueOak-1.0.0 license).
No other existing resolved package versions change. `npm ls --all` succeeds; the
overrides are intentional, not an invalid or accidentally duplicated dependency tree.

Minimatch's advisory has no fixed 10.x release. Version 11 changes the matching
engine to a nonrecursive implementation; it is not described here as a patch-level
behavior-preserving replacement. Pi's unbundled package-manager call sites use the
named `minimatch()` function. New smoke coverage exercises the actual public Pi
package manager with local resources, globstar/brace/extglob patterns, exclusions,
force-include/force-exclude precedence, skill parent-name matching, and explicitly
empty resource filters. It does not establish identical behavior for every possible
glob. Pi's actual HTTP dispatcher is exercised against loopback compressed JSON,
streamed responses, and aborted bodies. Native attribution/admission/queue behavior
is covered by the existing SDK, unit and built integration suites.

## Audit result and important bundled-artifact limit

Both `npm audit --json --ignore-scripts` and
`npm audit --omit=dev --json --ignore-scripts` exit **0**, with **zero vulnerabilities**.
The prior resolved graph had **3 high + 5 moderate = 8 vulnerable entries**. These
findings are remediated in the resolved npm graph; existing parser guards are retained,
not substituted for dependency fixes.

**A clean npm audit is not a claim that every shipped SDK byte is patched.** Pi 1.2.0
also ships a prebundled CLI (`dist/bundle/cli.js`) and RPC entrypoint. Its bundle
chunks contain embedded Undici and the previous recursive Minimatch implementation.
Root npm overrides do **not** rebuild or replace those embedded copies. The SDK's
public main export is the separate, unbundled `dist/index.js`; ChatWCA production
source uses that main export, and no application `rpc-entry` or bundled-CLI import
was found in `src/` or `scripts/`. The existing CLI-export smoke is offline
characterization only, not security acceptance of those bundled implementations.

The README's `npx pi` commands launch the **bundled** local CLI. Do not treat those
commands, the packaged RPC export, or arbitrary Pi extensions/packages as remediated
by these overrides. Before approving release, review this artifact boundary and either
accept a specifically documented exclusion/risk or separately authorize an SDK upgrade
or reproducible bundle remediation with compatibility verification. No such risk
acceptance or SDK upgrade is performed here. **Release remains blocked.** Target-host
operational sign-off and the previously documented unexercised built variants also
remain outside this dependency update.

## Verification and retained evidence

Evidence: `/tmp/chatwca-dependency-update/`; disposable production build path is in
`snapshot.path`. Installation/build/tests use Node **22.22.1**, Linux x86_64, a
whitelisted synthetic HOME/PI environment and disposable PostgreSQL/pgvector. The
repository's `.env`, production accounts/data/credentials/sessions and running service
are not used. Local `node_modules` was updated with `--ignore-scripts` after the
independent fresh installation; unchanged native modules were not rebuilt in place.

Verified after the dependency change:

- Fresh `npm ci --no-audit --no-fund`: **438 packages**, PASS.
- Complete dependency tree, configured typecheck and clean helper/worker/server/web
  build: PASS; existing nonfatal Vite chunk-size warning remains.
- Unit: **2,490 PASS / 127 files / zero skips**.
- Integration with real pgvector, sandbox/resource flags and compiled built matrix:
  **283 PASS / 33 files / zero skips** (`integration-verified.log`).
- Compiled five-principal matrix: **27 isolated** cases in full integration and
  **27 managed-egress PASS**, zero skips (`built-managed-verified.log`).
- SDK smoke: **26 PASS**, zero skips, including **4 new dependency compatibility
  tests** in `tests/smoke/dependency-overrides.test.mjs`; part of `test:sdk-smoke`.
- Explicit strict checking: **78 touched TS files/configs** and **all 3 SDK/dependency
  smoke `.mjs` files**, PASS.
- Browser: **89 PASS / 91 discovered**, dedicated auth **18/18 PASS**, alternate
  history mode **2 PASS / 4 discovered**. The two conditional history skips per
  mode are complementary; all history cases run across the two modes.
- Hidden password helper **4 PASS** and the complete actual production-built Node22
  operator walkthrough **PASS** (nginx mTLS HTTP+WS, sandbox/grants, stopped 19-file
  native-Pi restore, v9 migration, account rename/removal).
- Full and production-only npm audits: **0 vulnerabilities**.

Retain initial integration failures rather than calling them passing evidence:
`integration.log` used a fresh database without `CREATE EXTENSION vector` and the
first managed attempt was interrupted (exit 143). The next `integration-final.log`
reported 281 pass / 2 fail because migrating built-matrix tables into the same
public schema let search tests' intentional missing-table faults fall back to those
tables. Final verification provisions **separate search-test and built-matrix
databases**, initializes vector in both, and migrates only the built database before
running the complete suite and both matrix profiles. No source/test assertions were
changed to repair these verification-setup errors. All attempts and rerun commands
are retained. Verifier-created containers and their volumes are removed after use.

Counts overlap. Prior native-helper/architecture evidence remains historical; no
new ARM64 support, exhaustive glob parity, complete advisory exploit suite, release
approval, production deployment/restart, paid inference, staging or commit is claimed.
