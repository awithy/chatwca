# ChatWCA

ChatWCA is a self-hosted, shared-workspace web interface for the [Pi coding agent](https://pi.dev/). It brings workspace-based conversations, scheduled prompts, and optional sandboxing and conversation search to the browser while preserving Pi's native session format.

![ChatWCA web interface showing workspaces, conversations, and a Pi coding session](docs/assets/chatwca-interface.png)

## Features

- **Authenticated shared workspaces** with admin/user roles, explicit memberships, and persistent message-author labels.
- **Workspace-based conversations** with persistent history, editable titles, images, LaTeX math in replies, forks, and rewinds.
- **Optional Linux sandboxing** with read-only or read-write mounts and administrator-defined network policies.
- **Scheduled jobs** for recurring prompts, with optional trusted pre/post scripts.
- **Conversation search** with local hybrid retrieval, optional provider reranking, and opt-in agent history tools.
- **Extensible tools** through Brave Search and per-workspace HTTP integrations.

> **Breaking deployment change:** application accounts and a canonical public origin are mandatory; there are no default credentials or anonymous-admin fallback. Use HTTPS behind an mTLS-enforcing reverse proxy, with an isolated backend. Certificate access does not replace application login. Run exactly one ChatWCA server per data/Pi state set.
>
> **Release gate:** this shared-tree implementation is not approval for multi-user exposure. Complete the [operator walkthrough and target-host release checklist](docs/auth-operations.md#release-evidence-and-remaining-gates) before deployment. See [implementation evidence](docs/auth-implementation.md) for integrated versus pending boundaries.

## Requirements

- **Linux x86_64** (the supported deployment target; ARM64 is not supported).
- **Node.js 22.19.0+** and npm.
- **Stable Rust/Cargo** to build the native network helper; both `npm run dev` and `npm run build` include this step.
- A Pi-supported host with a configured model provider and credentials available to the server user.
- Read/search access to workspace directories and write access to ChatWCA data, Pi state, and any writable mounts or workspace-local session stores.
- Network access to configured remote model providers and tools.

Workspace sandboxing additionally requires unprivileged user/network namespaces, Bubblewrap 0.6.1+, `/usr/bin/node` 22.19.0+, Bash, and ripgrep. See the [sandbox runbook](docs/bubblewrap-operations.md) and [managed-egress runbook](docs/network-sandbox-operations.md) before enabling these features. Both are disabled by default.

## Quick start

Run commands from the repository root:

```sh
npm ci
npx pi --list-models
npm run build
```

Before starting, follow [account setup](docs/auth-operations.md#first-install-account-setup): generate a hash with `npm run --silent auth:hash` (hidden interactive prompt), write a restrictive-permission account JSON outside the repository/workspaces, then configure the mandatory settings. There are no working example passwords or account files.

```sh
CHATWCA_USERS_FILE=/absolute/operator-controlled/auth/users.json \
CHATWCA_PUBLIC_ORIGIN=http://127.0.0.1:8787 \
CHATWCA_HOST=127.0.0.1 npm start
```

Open **http://127.0.0.1:8787** and log in. This HTTP setup is for local loopback development only; production requires HTTPS/mTLS. `npm start` uses the existing production build; it does not build first. Existing and new workspaces have no user memberships until an admin assigns them.

`npm ci` installs the pinned Pi SDK (**1.5.0**) and its local CLI. A global Pi installation is not required. Configure providers, credentials, and defaults through Pi; ChatWCA has no browser model or credential settings.

Pi 1.5.0 supplies the HTTP/glob security updates upstream; ChatWCA does not override Pi dependencies. The upgrade includes targeted checks of the actual packaged CLI/RPC code, not just the unbundled SDK. See [Pi upgrade compatibility and verification](docs/pi-1.5-upgrade.md). This does not authorize deployment or arbitrary untrusted extensions.

### Model selection

At startup, ChatWCA reads `defaultProvider` and `defaultModel` from Pi's global `settings.json`. When configured, this default takes precedence over saved-session models and workspace model overrides for new and reopened conversations, jobs, forks, and rewinds. An incomplete, unknown, or unauthenticated default fails with `model_unavailable` rather than silently switching models. If neither field is set, Pi's automatic selection remains available.

Restart ChatWCA after changing the global default. See the [SDK integration notes](docs/pi-sdk-notes.md) for compatibility details.

### Development

```sh
CHATWCA_USERS_FILE=/absolute/operator-controlled/auth/users.json \
CHATWCA_PUBLIC_ORIGIN=http://127.0.0.1:5391 \
CHATWCA_HOST=127.0.0.1 npm run dev:server
# In a second terminal:
npm run dev:web -- --host 127.0.0.1
```

Build the sandbox worker/native helper first with `npm run build:network-helper && npm run build:sandbox-worker` (the combined `npm run dev` normally does this). Open **http://127.0.0.1:5391** (not `localhost` if the configured origin uses `127.0.0.1`). The Vite proxy targets `127.0.0.1:8787` and must preserve browser-facing Host/Origin for auth. Vite's default host is `0.0.0.0`; isolate its listener or override it explicitly. Never expose the development server publicly.

### systemd

The supplied [service unit](systemd/chatwca.service) uses a dedicated `chatwca` account, `/opt/chatwca`, and required `/etc/chatwca/chatwca.env`. Create/review these paths, the account file, and the [HTTPS/mTLS proxy](deploy/nginx/chatwca.conf.example) before installing; see the [deployment runbook](docs/auth-operations.md#production-service-and-proxy). Ensure `/usr/bin/node` meets the version requirement. Build before installing:

```sh
npm ci
npm run build
sudo install -m 0644 systemd/chatwca.service /etc/systemd/system/chatwca.service
sudo systemctl daemon-reload
sudo systemctl enable --now chatwca.service
```

After updates, reinstall dependencies, rebuild, and restart the service. Inspect logs with `journalctl -u chatwca.service -f`. Validate sandbox profiles under the actual service constraints before enabling them.

## Workspaces and conversations

1. Log in as an admin and open **Manage workspaces → Add**.
2. Enter a name and an existing directory on the **server**. An absolute path is recommended.
3. Optionally enable **Store sessions in this workspace** to use `<workspace>/.chatwca/sessions` instead of Pi's default store. This choice cannot be changed later.
4. Choose the security profile and any available mounts, network policy, or optional tools.
5. Assign configured `user` accounts only to usable **sandboxed** workspaces. Admins need no memberships. Remove all members before switching to unrestricted tools.
6. Select the workspace, then create a conversation or open one from its history. Users see only assigned sandboxed workspaces; a zero-membership account sees an empty state.

ChatWCA does not discover workspaces automatically. Workspace definitions persist, but the browser's selected workspace resets on a full page reload. Full session history is loaded for the selected workspace. The shared **Recent** sidebar lists up to 12 recently modified conversations across accessible workspaces. It reads a small SQLite index; viewing or reopening a conversation does not move it to the top.

Use **Workspace Info** to review effective policies and access grants. Close all live conversations before changing a workspace's path, mounts, security/network policy, or tool access. Removing a workspace unregisters its metadata only; files and Pi sessions remain. Delete any scheduled jobs referencing it first.

Conversations are shared, not private to their author. Membership grants the workspace's entire visible history, images, job output, and current activity; review historical disclosure before assigning members. Any member may delete, rename, abort, fork, or rewind a conversation subject to runtime/job constraints. **Fork** preserves the source. **Rewind** replaces it with a fork and deletes the source after successful creation. Closing releases a **shared runtime**, not a personal tab; persisted history remains.

User messages carry submission-time usernames, job prompts carry job-name snapshots (including **Run now**), and legacy/external/crash-gap messages display **Unknown user**. Native JSONL author metadata is editable and unsigned, not an audit trail. See [attribution and revocation limits](docs/auth-operations.md#sessions-revocation-and-shared-work).

### Math in replies

Pi replies render LaTeX math inline with `$...$` (for example, `$E = mc^2$`) or as a display equation with `$$` on separate lines:

```markdown
$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$
```

A fenced block labeled `math` also renders as a display equation. Other code blocks, inline code, and your own prompts stay literal. Use `\$` for a literal dollar sign in reply prose when it could be mistaken for a math delimiter. Rendering uses bundled KaTeX assets and does not change the stored conversation.

## Optional capabilities

### Scheduled jobs

Admins use **Jobs** to run saved prompts at fixed intervals or daily in an explicit timezone. Jobs run without connected browsers and create persistent conversations using the workspace's current policy. **Run now** does not alter the recurring schedule.

Overlapping occurrences of the same job are skipped. After restart, unfinished attempts become `interrupted`, and each overdue enabled job receives at most one catch-up attempt. Jobs share the live-conversation limit with interactive work.

Optional pre/post scripts run **outside the sandbox**, with the service user's host permissions. Scheduled prompts can disclose readable data to the model provider and incur costs unattended. See the [jobs runbook](docs/jobs-operations.md) for configuration, scheduling semantics, and troubleshooting.

### Conversation search

**Global Search** supports queries, excerpts, and navigation across the caller's currently authorized workspaces (all registered workspaces for admins; assigned sandboxed workspaces for users). No memberships means no results, not global access. Refresh/rebuild and job/config diagnostics are admin-only. It requires PostgreSQL 17 with pgvector, local Ollama embeddings, and `CHATWCA_SEARCH_MODE=optional`. Search is disabled by default; provision the database and run explicit migrations before enabling it.

Retrieval is local. Optional Pi reranking is enabled by default and may send queries and excerpts to the configured provider; turn it off to keep search requests local. Search outages do not prevent chat or job startup.

Per-workspace **Conversation history** tools are separately opt-in. They let the agent search/read cached dialogue **only in its conversation’s own workspace**, through parent-owned tools outside the worker sandbox, and may send that dialogue to the conversation's model provider.

See the [search runbook](docs/search-operations.md) and [history-tool documentation](docs/conversation-search-tool.md).

### Web and HTTP tools

- Set `BRAVE_SEARCH_API_KEY` to enable the parent-owned `web_search` tool.
- Copy [the example HTTP catalog](tool-catalog.example.json) to `tool-catalog.json`, set `CHATWCA_TOOL_CATALOG=./tool-catalog.json`, restart, and enable selected tools in **Add/Edit Workspace**.

These tools run in the parent process and remain available to isolated workspaces. Queries or arguments can contain readable workspace content. HTTP tools use fixed catalog endpoints and default to disabled per workspace. See the [HTTP-tool design](docs/http-tools-design.md).

## Configuration

The server loads an optional `.env` from its working directory. Shell environment variables take precedence. To start from the provided template:

```sh
cp .env.example .env
```

**Review the template before starting:** it sets deployment-specific data and workspace paths, not just application defaults. Ensure those paths exist or can be created by the service user. `.env` is gitignored.

| Variable | Application default | Purpose |
|---|---|---|
| `CHATWCA_USERS_FILE` | **required** | Startup-loaded version-1 account JSON; relative to the working directory if not absolute. |
| `CHATWCA_PUBLIC_ORIGIN` | **required** | Canonical browser-facing HTTP(S) origin, no path/query/fragment/credentials. HTTP is loopback development only. |
| `CHATWCA_COOKIE_SECURE` | derived from origin | Literal `true`/`false`; HTTPS always requires `true`. Proxy-to-backend HTTP does not disable Secure cookies. |
| `CHATWCA_HOST` | `0.0.0.0` | HTTP/WebSocket bind address; set `127.0.0.1` behind a proxy. |
| `CHATWCA_PORT` | `8787` | HTTP/WebSocket port. |
| `CHATWCA_DATA_DIR` | `./data` | SQLite data directory, relative to the server's working directory. |
| `CHATWCA_MAX_LIVE_CONVERSATIONS` | `8` | Shared runtime limit; idle runtimes may be evicted, active ones are not. |
| `CHATWCA_SHUTDOWN_GRACE_MS` | `10000` | Graceful shutdown deadline, up to five minutes. |
| `CHATWCA_SANDBOX_MODE` | `disabled` | `disabled`, `optional`, or `required`. |
| `CHATWCA_MANAGED_EGRESS_MODE` | `disabled` | `disabled` or `optional`; requires sandboxing. |
| `CHATWCA_SEARCH_MODE` | `disabled` | `disabled` or `optional`. |
| `CHATWCA_TOOL_CATALOG` | unset | Path to the HTTP-tool definition catalog. |
| `BRAVE_SEARCH_API_KEY` | unset | Enables Brave Search. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi configuration, credentials, resources, and default sessions. |
| `PI_OFFLINE` | unset | Disables Pi model network access by **presence**, even when set to `0`. Does not disable parent-owned tools. |

Configuration is startup-only. Consult [.env.example](.env.example) and the feature runbooks for full settings and validation rules. Image defaults are 8 images per prompt, 8 MiB per image, and 24 MiB total; the fixed WebSocket command limit is 40 MiB.

## Security

- **Protect the listener.** Require HTTPS/mTLS for HTTP and WebSocket proxy paths; isolate the backend on loopback or a private/firewalled network. Preserve browser-facing `Host`, `Origin`, cookies and upgrades. Do not enable blanket `trust proxy` or derive account identity from certificate/forwarded headers.
- **Require application login.** Cookies are host-only, HttpOnly, SameSite=Strict, and Secure for HTTPS. Sessions have a 72-hour absolute lifetime without sliding refresh; restart discards them. Logout revokes only the current browser/device token. HTTP mutations require exact Origin and in-memory `X-CSRF-Token`; no permissive CORS.
- **Choose authority deliberately.** Admins are trusted operators. Only admins configure workspaces, mounts, members and jobs. Unrestricted tools have the service user's full host authority, so ordinary-user access requires usable sandboxing. Sandboxing does not provide per-user CPU, memory, process, disk, or bandwidth quotas or contain a malicious admin/host operator.
- **Understand revocation.** Revoke denies new unhanded work and stale requester delivery; it cannot recall downloaded bytes. Final original-authority check plus synchronous Pi invocation admits shared prompt work. SDK preparation, queue insertion/consumption and provider/tool execution may start or continue after logout, expiry, revocation or disconnect; there is no originating-session recheck inside admitted SDK work.
- **Treat mounts as data grants.** Read-only mounts disclose content to tools and models; read-write mounts also permit changes outside the workspace. Sandboxing still permits workspace and `.git` modifications.
- **Understand network boundaries.** Isolated sandbox tools have no network access. Managed egress permits only administrator-defined public destinations through filtered proxies; it is not data-loss prevention. Allowed destinations can receive readable content and return untrusted code or data.
- **Account for parent-owned capabilities.** Model requests, Brave Search, HTTP tools, history tools, and trusted job hooks operate outside the sandbox's network boundary. Sandboxed runtimes disable arbitrary Pi extensions, extension-only providers, skills, and prompt packages.
- **Avoid concurrent writers.** Do not run multiple ChatWCA processes against the same state or edit a live session through another Pi process.

Sandbox or managed-egress failures never silently fall back to unrestricted tools. Review the [sandbox](docs/bubblewrap-operations.md) and [managed-egress](docs/network-sandbox-operations.md) runbooks for rollout procedures and residual risks.

## Storage and backups

ChatWCA keeps application metadata in `CHATWCA_DATA_DIR/chatwca.sqlite`: workspaces, access selections, job definitions, scheduling state, bounded run diagnostics, and the rebuildable Recent index. Pi's native JSONL sessions remain authoritative for conversation messages, images, and titles. PostgreSQL search data is a rebuildable cache, not a conversation store.

Recent is updated from durable ChatWCA writes, including scheduled jobs. After the server starts listening, it backfills existing sessions one workspace at a time. Recent and workspace counts may be incomplete while backfill is running or if a file is unavailable or exceeds the backfill limits. The index does not watch the Pi CLI: external additions and edits are picked up at the next startup, and external deletions can leave stale sidebar entries. Scoped history and open/delete checks always use the native files.

Sessions use Pi's default store or `<workspace>/.chatwca/sessions`. They remain compatible with the matching Pi CLI. For workspace-local history, run from that workspace:

```sh
npx pi --session-dir .chatwca/sessions -r
```

A new conversation becomes durable when Pi persists its first user message, before the assistant responds. User-only conversations survive a server restart; empty conversations and setup-only entries do not.

For a consistent file-copy backup, stop ChatWCA and copy:

1. The entire `CHATWCA_DATA_DIR`.
2. Pi's configured agent/session directory.
3. Every workspace-local `.chatwca/sessions` directory.
4. The account JSON (`CHATWCA_USERS_FILE`), deployment `.env`/service configuration, HTTP-tool catalog, trusted scripts, and proxy/mTLS configuration (including separately protected keys as required by your recovery policy).

SQLite uses WAL mode: copying only `chatwca.sqlite` while running is not safe. Restore the compatible whole set while stopped, preserve permissions, and require fresh login: in-memory login sessions are not backup data. Job metadata alone cannot restore generated conversations. Never run the old unauthenticated binary publicly against upgraded state; see [migration, backup, restore and rollback](docs/auth-operations.md#migration-backup-restore-and-rollback).

`SIGINT` or `SIGTERM` initiates bounded graceful shutdown, stops job admission, aborts active work, and closes runtimes and storage. A browser disconnect does not stop server-side runs.

## Troubleshooting

| Symptom | First checks |
|---|---|
| `model_unavailable` | Run `npx pi --list-models` as the service user with the same environment; verify Pi's global default and credentials, then restart. Unset `PI_OFFLINE` for remote providers. |
| Workspace unavailable | Restore access to the registered server path, or close its live conversations and edit the path. |
| `live_runtime_limit` | Wait for or abort active work, close conversations, or raise the limit and restart. |
| Login/WS `403` | Match `CHATWCA_PUBLIC_ORIGIN` exactly (scheme/host/port), preserve browser-facing Host/Origin and upgrades, and check CSRF on HTTP mutations; do not weaken checks. |
| `401` or WS close `4401` | Session expired/revoked, restart, or cookie policy mismatch; log in again. Check Secure/host-only cookie behavior at the public HTTPS origin. |
| WS close `4409` / access changed | A stale completion required resynchronization. Refresh authorized state; do not automatically replay mutations (shared work may already be admitted/committed). |
| No workspaces for a user | No default grants; admin must assign a usable sandboxed workspace. Do not switch it to unrestricted as a workaround. |
| Database/session errors | Check permissions, disk space, session files, and concurrent writers; inspect private server logs. |
| Sandbox, network, or job failures | Follow the corresponding [sandbox](docs/bubblewrap-operations.md), [network](docs/network-sandbox-operations.md), or [jobs](docs/jobs-operations.md) runbook. |

Use `GET /api/health` to check HTTP availability. Public errors intentionally omit sensitive paths and SDK details; service logs may contain additional diagnostics.

## Development checks

Run checks locally before committing or releasing; this project does not use GitHub Actions.

```sh
npm run typecheck
npm run build
npm run test:unit
npm run test:integration
npm run test:browser
npm run test:sdk-smoke
npm run test:native
npm run test:native:architectures
# Requires a sandbox-capable Linux host:
npm run test:sandbox-real
```

`npm run test:release-gates` runs the full sequence. SDK smoke tests use temporary state and a faux provider; browser tests use a deterministic fixture server. Search database tests are separately opt-in and require a disposable pgvector database; see [search development checks](docs/search-operations.md#development-checks).

## Documentation

- [Authentication/deployment/migration runbook](docs/auth-operations.md), [HTTPS/mTLS proxy example](deploy/nginx/chatwca.conf.example), and [security design](design.md)
- [Historical application architecture](docs/design.md) (its old all-clients-admin trust model is superseded by the security design/runbook above) and [Pi SDK integration](docs/pi-sdk-notes.md)
- [Sandbox design](docs/bubblewrap-design.md), [operations](docs/bubblewrap-operations.md), and [acceptance criteria](docs/bubblewrap-acceptance.md)
- [Managed network design](docs/network-sandbox-design.md), [operations](docs/network-sandbox-operations.md), and [acceptance criteria](docs/network-sandbox-acceptance.md)
- [Scheduled jobs design](docs/jobs-design.md) and [operations](docs/jobs-operations.md)
- [Conversation search design](docs/search-design.md), [operations](docs/search-operations.md), and [agent history tools](docs/conversation-search-tool.md)
- [HTTP tools](docs/http-tools-design.md) and [fork/rewind semantics](docs/revision-semantics.md)

## License

[MIT](LICENSE).
