# Authentication, deployment and recovery runbook

This is a **breaking, single-process deployment**. Application login is independent
of the reverse proxy's client-certificate check. Neither a certificate subject nor
an `X-Forwarded-User` header grants an application identity. There is no anonymous
admin compatibility mode, default password, account-management API, or deployable
test bypass. Do not expose an intermediate implementation to multiple users.

The sandbox, jobs, managed-egress and search runbooks defer to this current auth
policy; their feature-specific mechanics still apply. Older architecture/deployment
snapshots describing all clients as administrators are historical, not the current
transport trust model. See [release gates](#release-evidence-and-remaining-gates) before
treating documented policy as verified target-host behavior.

## First-install account setup

Requirements: Node >=22.19.0, npm, installed locked dependencies, built application
and native/worker artifacts, a dedicated service user, and operator-controlled
storage. The verified Pi SDK pin is now 1.5.0; install the repository lockfile rather
than independently upgrading beyond it during migration. See the
[Pi upgrade acceptance](pi-1.5-upgrade.md).
For model use configure Pi as that service user, without disclosing credentials to
workspaces. Hash generation itself needs no model/provider or inference call.

1. Create a credentials directory **outside** the checkout, public assets, workspace
   roots, mounts, Pi session directories and job script roots. For the sample unit:

   ```sh
   sudo install -d -o root -g chatwca -m 0750 /etc/chatwca
   sudo install -d -o root -g chatwca -m 0750 /etc/chatwca/auth
   ```

2. From the installed repository, run in an interactive terminal:

   ```sh
   npm run --silent auth:hash
   ```

   Type and confirm the password at the **hidden** prompts. Only the resulting
   Argon2id PHC hash goes to stdout; prompts go to stderr. Plaintext password argv,
   piped input and noninteractive stdin/stderr are rejected. Do not put passwords
   in shell history, command arguments, environment variables, logs or chat. With
   `umask 077`, stdout may be redirected to a temporary hash file while stdin and
   stderr remain terminals. Treat hashes and recovery copies as sensitive too.

3. Use an editor to create `users.json` with this exact schema, replacing every
   placeholder with a separately generated hash. These placeholders are invalid
   and cannot be used to start or log in:

   ```json
   {
     "version": 1,
     "users": [
       { "id": "operator", "username": "admin", "role": "admin", "passwordHash": "<helper-output>" },
       { "id": "member-alice", "username": "alice", "role": "user", "passwordHash": "<different-helper-output>" }
     ]
   }
   ```

   Install the file as root-owned, service-readable but not service-writable:

   ```sh
   sudo install -o root -g chatwca -m 0640 ./users.json /etc/chatwca/auth/users.json
   sudo -u chatwca test -r /etc/chatwca/auth/users.json
   rm ./users.json
   ```

   For a disposable installation running as the current user instead, use a 0700
   auth directory and 0600 file. These are **operator permission requirements**;
   do not rely on the loader to reject broad Unix permission bits. Check parent
   directory traversal/access and ACLs, not just the file's mode.

### Exact account and password rules

- Top-level keys are exactly `version` and `users`; version is integer `1`.
  Each record has exactly `id`, `username`, `role`, `passwordHash`. Unknown keys,
  invalid JSON/UTF-8, duplicates, unsupported versions or roles fail startup.
- IDs and usernames each contain **1–64 ASCII characters**, first character
  `[A-Za-z0-9]`, remaining characters `[A-Za-z0-9_.-]`. Both are case-sensitive;
  neither is trimmed or case-folded. IDs are unique, usernames are unique. Keep
  IDs stable across renames and never recycle one for another person.
- Roles are exactly `admin` or `user`. At least one admin is mandatory. The list
  contains 1–1,000 accounts; file size is at most 1 MiB.
- Password input is exact, nonempty, valid UTF-8, at most 1,024 bytes; no Unicode
  normalization or trimming. The interactive helper does not accept control-key
  characters as password content. Choose strong passwords, not the minimum length.
- Only the helper's bounded profile is accepted: Argon2id v19, `m=65536,t=3,p=1`,
  16-byte random salt, 32-byte output, canonical unpadded base64 PHC representation.
  Arbitrary PHC resource settings are rejected; do not tune hashes independently.
- Accounts load once before traffic. Add/remove/rename/role/password edits require a
  restart and invalidate **all** login sessions. Validate a complete replacement,
  preserve restrictive permissions, and rename it atomically on the same filesystem.
  There is no live reload or browser password recovery. Do not print config/hash
  values when diagnosing failure.

## Origin, cookies and HTTP/WS contract

Required startup variables:

| Setting | Contract |
|---|---|
| `CHATWCA_USERS_FILE` | Required readable account JSON; relative paths resolve from service working directory. Both configured and canonical paths are protected. Prefer an absolute, non-symlink path. |
| `CHATWCA_PUBLIC_ORIGIN` | Required canonical `https://host[:port]`, or local-loopback development HTTP origin. No credentials, path other than optional trailing `/`, query or fragment. Case/port/authority must be canonical. |
| `CHATWCA_COOKIE_SECURE` | Optional literal `true`/`false`; defaults from origin scheme. HTTPS with `false` is rejected. HTTP allowed only for `localhost`, `127.0.0.1`, `[::1]`. |
| `CHATWCA_HOST` | Set `127.0.0.1` behind the local proxy; application default `0.0.0.0` is not isolation. |

Use canonical lowercase host syntax and omit a scheme's default port (e.g.
`https://chat.example.com`, not `https://CHAT.example.com:443`). Non-default ports
must appear identically in the public origin and forwarded Host. For loopback
production-build development, use public origin `http://127.0.0.1:8787`. For Vite use `http://127.0.0.1:5173` and preserve Host/Origin
through the Vite proxy. Do not switch between localhost and 127.0.0.1 or change
ports without updating the configuration and restarting.

HTTPS sessions use `__Host-chatwca_session`; local non-Secure development sessions
use `chatwca_session`. Cookies are host-only (**no Domain**), `Path=/`, HttpOnly,
SameSite=Strict and Secure for HTTPS. Max-Age is 259200 seconds (72 hours), matching
server absolute expiry; browser cookie lifetime never overrides server expiry.
Backend HTTP behind a TLS-terminating proxy does **not** disable Secure cookies.
No raw session/CSRF tokens belong in URLs, local storage, logs, backups or tools.

| Route | Access and behavior |
|---|---|
| `GET /api/health` | Public minimal readiness; no account/workspace details. |
| `POST /api/auth/login` | Exact public Host and Origin, JSON `{username,password}`, no extra fields; generic invalid-credentials failure, bounded throttling before expensive Argon2 work. |
| `GET /api/auth/session` | Current identity, absolute `expiresAt`, UI capabilities and in-memory CSRF token; authenticated. |
| `POST /api/auth/logout` | Current session + exact Origin + `X-CSRF-Token`; clears cookie/revokes that session. |
| `GET /api/admin/accounts` | Admin-only safe IDs/usernames/roles, never hashes; not an account-edit API. |
| Other `/api` data and `/ws` | Require session. Unknown API routes are not anonymous. `/ws` requires exact Host/Origin; no query-string token or client-supplied principal. |

API reads may omit Origin (e.g. same-origin fetch); any supplied Origin must match.
All authenticated HTTP mutations, including search POSTs, require exact Origin and
per-session `X-CSRF-Token`. A supplied body/content type must be supported JSON;
compressed auth payloads and permissive CORS are not supported. Static login assets
are public and contain no private bootstrap state. Auth/private responses are
no-store. Unauthenticated API requests return JSON 401, not a login redirect;
admin-only operations return 403, inaccessible objects use generic not-found behavior.
WS session invalidation uses close code 4401. Membership invalidation emits minimal
`access.changed`; a suppressed/stale completion may conservatively close with 4409
(**Resync required**) so callers do not wait forever. Refresh only safe authorized
reads; never automatically replay mutations—a committed action or handed-off shared
prompt may already have happened without its requester acknowledgement. A 429 login
response carries bounded retry guidance; do not bypass the verifier or install
permanent account lockouts.

## Production service and proxy

1. Stop the old deployment and take the [complete backup](#migration-backup-restore-and-rollback)
   before migration. Create a dedicated `chatwca` user/group and build the application
   in `/opt/chatwca` (or adjust **all** paths in the example unit). Ensure `/usr/bin/node`
   meets the required version. Do not run multiple instances for availability.
2. Review `.env.example` and install `/etc/chatwca/chatwca.env` root-owned with mode
   0640/group `chatwca`. The supplied unit requires this file. Include at least:

   ```dotenv
   NODE_ENV=production
   CHATWCA_HOST=127.0.0.1
   CHATWCA_PORT=8787
   CHATWCA_USERS_FILE=/etc/chatwca/auth/users.json
   CHATWCA_PUBLIC_ORIGIN=https://chat.example.invalid
   CHATWCA_DATA_DIR=/var/lib/chatwca/data
   PI_CODING_AGENT_DIR=/var/lib/chatwca/pi-agent
   CHATWCA_SANDBOX_MODE=disabled
   CHATWCA_SEARCH_MODE=disabled
   ```

   Replace the `.invalid` origin with the actual canonical HTTPS origin. Disabled
   sandbox mode supports **admins only**, not ordinary-user workspaces. Follow the
   [sandbox operations](bubblewrap-operations.md) to enable/probe sandboxing before
   assigning users; no unrestricted fallback is permitted. Create service-writable
   data/Pi directories outside ordinary workspaces. Do not copy real credentials
   into an acceptance fixture.
3. Review [the nginx example](../deploy/nginx/chatwca.conf.example). Provision valid
   server certificates and a narrowly trusted client CA; certificate issuance,
   revocation and rotation are operator responsibilities. It must enforce mTLS for
   both HTTP and WS, preserve browser-facing Host (including non-default port),
   Origin, cookies/Set-Cookie and `/ws` upgrades, and disable private-response caching.
   Do not rewrite Origin, strip Secure flags, add a cookie Domain, trust arbitrary
   `X-Forwarded-*`, or derive application roles from certificate subjects. Isolate
   the backend from direct untrusted access (including containers/network namespaces).
   `nginx -t` is necessary but does not prove mTLS, cookie or WS behavior.
4. Review/install the unit, daemon-reload, then start only after the release gates:

   ```sh
   sudo install -m 0644 systemd/chatwca.service /etc/systemd/system/chatwca.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now chatwca.service
   systemctl status chatwca.service
   ```

   The unit uses `UMask=0077`, `KillMode=control-group`, NoNewPrivileges and a stop
   timeout longer than maximum application shutdown grace. Do not enable namespace
   restrictions that prevent Bubblewrap; re-run real probes under the actual unit.
   Do not weaken auth when startup refuses invalid/missing configuration. Inspect
   private logs without posting secrets. Plain listener/health readiness alone is
   not evidence of complete authentication, sandbox isolation or mTLS.

## Membership, sandbox and historical disclosure

Admins can access all workspaces without membership. Ordinary users have **no default
grants**, including after schema migration and workspace creation. An admin selects
only configured `user` accounts in workspace membership management. Grants are atomic;
invalid accounts or unrestricted policy fail without partial updates. Removed accounts
and accounts changed to admin lose stale membership rows at startup; renaming with the
same stable ID preserves valid grants. Remove members before switching to unrestricted.

Ordinary-user access requires an assigned workspace with a usable sandboxed effective
profile. Probe/runtime failure denies operations, never falls back to host tools.
Auth files/state are protected from workspace roots, mounts, worker views and HTTP
image paths (including aliases). This does not contain trusted admins, host operators
or host-side hooks. Review capabilities rather than assuming RBAC is data-loss prevention:

- overlapping roots, read-only/read-write mounts, workspace-local sessions and allowed
  HTTP endpoints can deliberately grant data across workspaces;
- model providers, parent-owned web/HTTP/history tools and trusted job hooks operate
  outside coding-worker network isolation; hooks have service-user host authority;
- membership reveals **all** application-visible workspace history/current activity,
  images, author-name snapshots, admin messages and job output, not just own prompts;
- old conversations can contain cross-workspace material retrieved before scoping.
  Review/redact/archive under operator control **before** granting access. New policy
  never sanitizes already-persisted material automatically.

Users may read/create/open, prompt/images/steer/follow up, abort/close/rename/fork/rewind
and delete shared conversations. These actions affect **all members**, subject to
busy/job/fork/lifecycle rules. Users cannot edit workspace policy/members, enumerate the
account directory, or list/manage/run/abort jobs. Job output remains ordinary workspace
history. Closing releases the shared runtime; it is not hiding a personal tab.

Browser search is scoped before candidate retrieval/excerpts/counts/provider reranking.
An all-workspaces selection means all **currently authorized** workspaces; zero grants
means empty, never global. Refresh/rebuild and detailed global diagnostics are admin-only.
Cursors/cache hits grant no authority. Optional reranking may disclose permitted excerpts
to the configured provider. Agent `conversation_search`/`conversation_read` are always
bound to their runtime's own workspace, even for admin and job conversations. The global
indexer/cache may cover all registrations, but it is not an access-control source.

## Sessions, revocation and shared work

- Every successful login generates a new opaque token and replaces a presented browser
  token. Absolute lifetime is **72 hours**, with no sliding refresh/remember-me. Separate
  devices have independent sessions; tabs sharing a cookie share its logout. Restart
  loses every in-memory session. Expiry/logout deny HTTP and close idle WS too.
- Membership changes remove unauthorized subscriptions/buffered deliveries and refresh
  the filtered workspace view. Browser clearing is not erasure: downloads/screenshots,
  already-sent bytes and external-provider requests cannot be recalled. A later regrant
  cannot revive old in-flight work or its original response authority.
- **Prompt admission is the final original-authority check and synchronous Pi invocation**
  for submit/steer/follow-up after server-side waits/validation. There is no asynchronous
  gap. Waiting in a server/socket queue or dispatching/decoding is not admitted shared work.
- After handoff, SDK image/input/extension preparation, compaction, native queue insertion
  **and consumption**, provider/model/tool execution and persistence may continue—even
  first begin—after revocation, logout/expiry or disconnect. There are **no originating-
  session rechecks inside admitted SDK work**. This is an approved shared-work tradeoff,
  not a guarantee that revocation cancels cost or side effects. Native failures and
  explicitly authorized abort/clear/close/shutdown/lifecycle rules still apply.
- Admission is not ack, preflight success, durable persistence or run completion. Server
  requester delivery retains original checks and withholds stale ack/result/frame/image/
  search bytes; shared events independently check each current recipient, so authorized
  peers can observe admitted work. Non-prompt protected action/read/delivery checks remain.
- Submission ID and author freeze at handoff. Native JSONL `custom` attribution metadata
  targets exact message IDs, is not model-visible dialogue and is not a separate database
  authority. Username/job-name snapshots survive rename/removal. Jobs, including Run now,
  are labeled as jobs, not the clicking admin. Existing/CLI/malformed/conflicting/crash-gap
  metadata displays **Unknown user**; never infer authors from adjacent text or timestamps.
  Forks/rewinds retain valid inherited authors; edited text belongs to its later submitter.
  Host actors can modify unsigned metadata: labels are **not a signed/tamper-proof audit**.

## Migration, backup, restore and rollback

### Migration and consistent backup

Schedule downtime; do not run old/new servers concurrently. Stop ChatWCA and verify it
and all workers/hooks have exited before copying files. Do not run another Pi writer
against any live session. Keep a manifest of the exact application revision, Node/SDK
versions, schema version, file locations, ownership/modes and enabled features.

Back up **one consistent set**, protected/encrypted as sensitive content:

1. Entire `CHATWCA_DATA_DIR` (SQLite plus any WAL/SHM sidecars). Copying only the main
   SQLite file while running is not a valid file-copy backup.
2. Entire selected `PI_CODING_AGENT_DIR` (or explicitly inventoried config/resources,
   required provider credential mechanisms and default session stores).
3. Every workspace-local `<workspace>/.chatwca/sessions` and any custom session store.
   Workspace content itself may need a matching backup for useful runtime recovery.
4. Account JSON, environment/service configuration, HTTP catalog, trusted hook scripts,
   sandbox/network policy, proxy/mTLS config and separately protected certificate/key
   recovery material. Inventory files outside these directories explicitly.

Example while **stopped**, using a previously checked list of actual absolute paths:

```sh
# Choose a private filesystem/location; do not put backups in a workspace or web root.
umask 077
sudo tar --acls --xattrs -cpf /private-backups/chatwca-pre-auth.tar \
  /var/lib/chatwca/data /var/lib/chatwca/pi-agent \
  /srv/chatwca/workspaces/example/.chatwca/sessions /etc/chatwca \
  /etc/systemd/system/chatwca.service
```

This example is an inventory pattern, **not** discovery of every custom store. Verify
archive readability and contents privately and perform a restoration rehearsal before
deletion/rollout. Do not use logins/cookies/CSRF tokens as backup artifacts: those records
are memory-only. Search PostgreSQL is derived/rebuildable, but contains plaintext
excerpts and vectors; protect or destroy its backups accordingly. Restore/rebuild it
only with compatible schema/model/extractor policy, never as a conversation authority.

Deploy the built revision and validated auth config; normal startup migrates SQLite
membership schema (v10) and reconciles configured accounts before traffic. Migrated
workspaces receive **zero memberships**. Old messages remain unknown unless valid native
metadata already exists. Log in as admin; verify sandbox probes, review historical/data
capability disclosure, then grant the intended user IDs. Verify a second disjoint user
cannot enumerate/read the workspace, history, images or search. Do not test with a paid
provider or production accounts; use the disposable walkthrough below.

### Recovery

Stop the service; quarantine the failed state instead of merging directories. Restore
the complete matched set into the **same canonical locations** (or make an explicitly
reviewed path migration), preserving ownership, mode/ACLs and sidecars. Validate account
schema/permissions, service environment, protected-path layout, SQLite integrity and Pi
session parseability before exposing traffic. Start only a compatible binary/schema and
one process. All clients must log in again; an old cookie must yield 401. Verify admin
and user grants, history/images/author labels, job recovery and sandbox policy. Startup
marks old active job attempts interrupted; overdue enabled jobs may catch up, so recovery
can trigger work/cost—review schedules and model/tool endpoints before starting.

### Rollback

Keep the service stopped and the listener unreachable while choosing a compatible
binary **and its pre-migration backup**. There is no supported automatic down-migration
or promise that an old binary can read upgraded SQLite/JSONL. Never run an old
unauthenticated build publicly as a workaround. An old single-user deployment requires
strict operator-only containment; it is not a multi-user rollback. Restore the protected
backup set and proxy/firewall policy together. If recovery was only partial or integrity
is uncertain, remain offline rather than grant anonymous authority.

## Disposable executable walkthrough

Use only synthetic accounts/state and no paid inference. The walkthrough assets under
`deploy/` are acceptance aids, not production bypasses. They never read the real
working-directory `.env`, provider credentials, databases or sessions. Requirements:
installed locked npm dependencies, built `dist/sandbox/worker.mjs`, Python 3.10+, GNU tar,
OpenSSL, `/usr/sbin/nginx` with TLS support, a temporary filesystem supporting user
extended attributes, and a functional Linux sandbox host for the full walkthrough. No Python third-party packages or inference are required.

From the repository root:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 deploy/verify-auth-helper.py
PYTHONDONTWRITEBYTECODE=1 python3 deploy/verify-auth-deployment.py
# Optional explicitly LIMITED diagnostic if sandboxing is unavailable:
PYTHONDONTWRITEBYTECODE=1 python3 deploy/verify-auth-deployment.py --admin-only
```

The helper tests use a real PTY, including the exact documented npm command, and load
the resulting restrictive-permission account JSON through the actual loader. The full
deployment walkthrough creates a private temporary directory, synthetic home/Pi state,
three accounts with separate hidden-helper hashes, a one-day synthetic CA/server/client
certificate set, real rootless nginx from the supplied template, and real source-entrypoint
subprocesses. The subprocess cwd has **no `.env`** and receives an allowlisted synthetic
environment with `PI_OFFLINE=1`. Only the public built worker artifact is copied in;
all policy, repositories, auth, HTTP and WS run through production source. No model is
invoked and no authorization/sandbox probe is mocked. Local ephemeral ports and child
processes are cleaned up; temporary certificates/backups/state are deleted on exit.

The backup phase stops the application before copying, persists native user-only Pi
canaries in both default and workspace-local stores via the pinned SessionManager,
archives SQLite, both stores, accounts, environment/unit/proxy config and synthetic TLS
recovery material, quarantines the original set, restores using GNU tar `--acls --xattrs`, compares every
file's digest/mode/extended attributes (including a synthetic user-xattr canary), checks
SQLite integrity, parses both native sessions and verifies history and
membership through the restarted server. Old cookies must fail and fresh login succeeds.
It then stops again, synthesizes a v9 fixture by removing exactly the v10 membership
schema from its **own** disposable database, restarts through the actual migration and
verifies the workspace survives with zero user memberships. This is same-revision
recovery/migration, **not an old-binary rollback test**. Full mode also atomically
renames Alice's configured username while preserving her ID, verifies the directory
does not hot-reload, restarts and proves her grant survives, then removes the account
and verifies startup reconciliation deletes its stale membership before traffic.
`--admin-only` never claims sandbox membership/permitted-user/account-grant lifecycle
acceptance. Neither mode tests a production
firewall or installs/restarts a system service.

### Local walkthrough results

Actual runs on Linux x86-64, Node 24.20.0 (sandbox `/usr/bin/node` 24.22.1), Bubblewrap
0.6.1, nginx 1.18.0/OpenSSL 3, using the existing locked dependencies/artifacts:

| Command / boundary | Actual result |
|---|---|
| `python3 deploy/verify-auth-helper.py` | **4/4 pass**: npm/helper non-echo, actual hash/account loader, 0700/0600, argv/pipe/mismatch refusal. |
| Full `verify-auth-deployment.py` | **Pass**: six missing/invalid auth configurations fail before SQLite creation; real sandbox startup and membership assignment; permitted Alice history versus denied Bob; no default grants/admin privileges. |
| Same full walkthrough, nginx boundary | **Pass**: mTLS required for HTTP and WS; authenticated WS upgrade/Host/Origin preserved; HTTPS-to-HTTP yields Secure host-only/HttpOnly/Strict 72-hour cookie; no-store; Origin/CSRF/logout enforced. |
| Same full walkthrough, recovery | **Pass**: 19 synthetic files' bytes/modes/xattrs restored, 0700 auth directory, SQLite integrity/schema10, default/local native Pi parse/history, memberships retained, old cookie401/fresh login. |
| Same full walkthrough, migration | **Pass**: actual v9-to-v10 startup of a synthesized pre-membership workspace retains history/registration and grants no user memberships. |
| Same full walkthrough, account lifecycle | **Pass**: 0600 atomic replacement is restart-required; stable-ID username change retains membership; removal reconciles stale grants before traffic. |
| `--admin-only` walkthrough | **Pass, limited**: same auth/proxy/recovery boundaries without ordinary-user sandbox assignment. |
| `systemd-analyze verify systemd/chatwca.service` | Exit0; unrelated existing host-unit warnings. Syntax only; unit not installed/run. |
| `mypy --strict deploy/verify-auth-helper.py deploy/verify-auth-deployment.py` | Pass, zero diagnostics in both executable acceptance scripts; checker isolated in a disposable `/tmp` venv, no application dependency changes. |

The first full-mode harness attempt failed closed because its temporary cwd lacked
the worker artifact; copying only the built public worker fixed the fixture and the
subsequent full run passed. These are operator walkthrough results, not dependency
installation, clean build, UI collaboration, paid-model or full adversarial release
results. Final gate counts and later source changes require verification consolidation.

## Release evidence and remaining gates

**Task19 is not complete merely because this runbook exists.** The local setup/proxy/
backup acceptance above is executable evidence, not a production deployment approval.
Final consolidation must retain it and rerun against the final tree. Older-binary
rollback has not been exercised: only same-revision matched-backup recovery is proven;
never interpret the rollback instructions as evidence of schema downgrade compatibility.
Record skips/environment blockers explicitly. Platform/target-host systemd hardening, sandbox probes, client-CA lifecycle,
backend firewall isolation and architecture-specific native behavior require separate
acceptance; local rootless nginx testing does not validate production firewall policy.

Do not release until Task18 adversarial production-stack/browser/image/search/runtime
races and Task20 full gates are consolidated in `checkpoint.md` and
`docs/auth-implementation.md`. Historical passing counts and this intended-policy
runbook are not a substitute. Existing SDK/dependency/native risks remain bounded by the
pinned versions and their actual platform evidence; do not silently claim an audit or
upgrade dependencies as part of this documentation change.
