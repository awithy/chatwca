# Implementation checkpoint

## Task and scope

The user requested: read `./design.md`, start implementation, and work incrementally.
The complete design has been read. It specifies built-in authentication, workspace
RBAC, scoped retrieval, persistent message attribution, and browser/deployment changes.

The first increment implements **part of work package 1: security foundations**.
It is complete and verified at the primitive-service level, but is **not integrated
into the running application**. Continue incrementally from here.

## Critical current security status

- Existing startup, HTTP routes, WebSocket upgrades/dispatch, outbound delivery, tools,
  and browser still use the original single-user trust model.
- Setting `CHATWCA_USERS_FILE` or `CHATWCA_PUBLIC_ORIGIN` does not yet protect the server.
- Membership persistence, authorization enforcement, protected auth paths, scoped
  retrieval, and message attribution have not been implemented.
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

Latest checks after final code changes:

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

Not run for this increment: full integration/browser/SDK/native/real-sandbox release
suite. New services are not yet wired into those boundaries.

Node 22-baseline and arm64 installation/execution remain release gates. npm reported
that Argon2's native install script may need approval in environments enforcing
install-script policy. Existing project native dependencies also have install scripts.

`npm audit` reports existing non-Argon2 dependency-chain advisories, including the
pinned Pi SDK, body-parser, qs, minimatch, and undici. These were not fixed by this
increment; do not silently fold a broad Pi upgrade into attribution implementation.

## Next recommended increment

Finish the remaining storage/policy foundations before enabling transport auth:

1. Read relevant portions of existing database, workspace, sandbox, and image code.
2. Add the `workspace_memberships` schema migration and repository, with transaction
   tests, account reconciliation, cascade semantics, and membership notifications.
3. Add a server-owned authorization service. Admins have global access; ordinary
   users require current membership and effective sandboxed policy/runtime admission.
   Conversation ownership must be resolved from trusted live/persisted sources.
4. Serialize membership/security-profile mutations so assignment and switching to
   unrestricted cannot race. Invalid membership replacement must have no partial effect.
5. Integrate auth-file configured/canonical paths into every existing protected-path
   and sandbox hidden-path boundary, including mounts/global mounts, symlink aliases,
   parent-path overlap, and HTTP workspace images. Do not send credentials/auth state
   into workers, tools, model inputs, or browser projections.

Then implement required startup and HTTP/WebSocket auth together with explicit test
accounts/principals, cookies, origin/CSRF checks, default-denied protected API routes,
expiry/logout socket teardown, per-command RBAC, and audience-aware final delivery.
Membership revocation and asynchronous delivery checks are essential, not UI-only work.

Subsequent packages remain as specified in `design.md`: scoped browser search and
workspace-bound agent history tools, pinned-SDK attribution adapter with exact message
correlation/fork tests, browser integration, and deployment/release gates.

## Working-tree notes

No commits have been made by the assistant.

Modified tracked files:

- `README.md`
- `package.json`
- `package-lock.json`

New implementation files are listed above, plus this checkpoint.

`design.md` was already untracked when implementation began. It is the user's source
specification and has not been modified. Existing `.env` was neither read nor changed.
