# Authentication implementation progress

## Increment 1: account, password, configuration, and session primitives

**This is not yet an authenticated application.** The new services are not wired into
startup, HTTP, WebSockets, tools, or the browser. Existing deployment warnings still
apply. Setting authentication environment variables does not protect the server yet.
Do not expose this intermediate implementation as a multi-user service.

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

### Next increments (not implemented)

1. Membership migration/repository, atomic membership/profile changes, and authorization
   helpers; propagate auth file paths through all protected/hidden-path boundaries.
2. Required startup integration, login/session/logout/account routes, cookie and CSRF
   enforcement, deny-by-default API middleware, authenticated upgrades, and socket teardown.
   Existing tests/fixtures must supply explicit identities—never add an absent-service
   anonymous-admin fallback.
3. Per-command RBAC, safe role-aware projections, audience-aware buffered delivery,
   authorization generations, and membership revocation.
4. Trusted search scopes and workspace-bound agent history tools.
5. Prove the pinned-SDK attribution seam and fork/queue behavior before attribution UI work.
6. Browser authentication/roles/membership/attribution, then deployment documentation
   and adversarial integration/browser/SDK/native/sandbox release gates.

`design.md` remains the specification. No claim is made that protected-path coverage,
workspace isolation, outbound revocation, or attribution has been implemented yet.
