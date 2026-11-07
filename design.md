# Built-in authentication, workspace RBAC, and message attribution

## Status and purpose

Design specification based on the agreed requirements. This document proposes implementation details; it does not describe functionality already implemented.

ChatWCA will move from a single-user application in which every accepted client has full authority to an authenticated application with two roles and workspace-scoped access. Deployment remains single-process, with a trusted administrator and an existing reverse proxy that terminates TLS and enforces mTLS.

## 1. Goals

- Require a username/password login for application access.
- Support exactly two roles: `admin` and `user`.
- Give admins full application access.
- Restrict users to workspaces explicitly assigned by an admin.
- Keep workspace configuration, workspace membership, and scheduled-job management admin-only.
- Retain normal conversation functionality for assigned users, including conversation deletion.
- Display and persist the submitting identity for each user chat message.
- Enforce authorization consistently across HTTP, WebSockets, asynchronous delivery, images, search, and agent history tools.
- Preserve native Pi sessions and existing sandbox guarantees.
- Provide deployment configuration and documentation suitable for a TLS-terminating, mTLS-enforcing reverse proxy.

## 2. Non-goals

- Account creation, editing, deletion, password changes, or password recovery through an API or UI.
- OAuth/OIDC, SSO, MFA, or mapping client certificates to application accounts.
- More roles, custom permission policies, per-conversation ownership, or private conversations inside a shared workspace.
- Conversation editing locks or a new collaboration protocol.
- Certificate provisioning, TLS termination, or mTLS enforcement inside ChatWCA.
- Persistent login sessions, multiple server processes, or distributed session state.
- Automated historical-content redaction or a tamper-proof audit log.
- Per-user model credentials, billing, quotas, or resource isolation.

## 3. Current implementation and relevant boundaries

The current README explicitly states that ChatWCA has no authentication or per-client roles. The implementation reflects that trust model:

- `src/server/index.ts` mounts configuration, image, and search HTTP routes and handles WebSocket upgrades.
- `src/server/protocol.ts` dispatches workspace, conversation, prompt, and job commands. It currently broadcasts some application and conversation events to all connected clients.
- `src/server/workspace-repository.ts` owns workspace configuration and effective runtime policies.
- `src/server/conversation-registry.ts` owns live runtimes, prompting, lifecycle operations, and workspace ownership for conversations.
- `src/server/session-history.ts` resolves persisted Pi history for a workspace.
- `src/server/database.ts` owns SQLite schema initialization and migrations.
- `src/server/search/` implements cached retrieval, browser search routes, and agent history tools. Current agent history tools can retrieve across all registered workspaces.
- `src/server/pi-runtime.ts` constructs parent-owned Pi sessions and their tools. Sandboxed coding tools cross a separate worker boundary; authentication remains a parent-process concern.
- `src/server/serialize.ts`, `src/server/normalize-events.ts`, and `src/shared/protocol.ts` define the message representations consumed by the browser.
- `src/web/src/api/` and the React components currently assume every client has full authority.

Authentication cannot be implemented solely as a login page or a command allowlist. Existing shared broadcasts, object resolution, parent-owned tools, and asynchronous results all need explicit authorization.

## 4. Trust model and security invariants

### 4.1 Administrative trust

Admins are trusted application operators. They can configure workspaces, grants, mounts, tools, and jobs, including unrestricted tools and host-side job hooks. This design does not attempt to contain a malicious admin or host administrator.

The reverse proxy authenticates a client certificate and protects transport. The application login independently identifies an account. Possession of an accepted certificate does not select a username or grant an application role.

### 4.2 Workspace boundary

Workspace membership grants access to the entire workspace's application-visible conversation history and current activity. There is no distinction between a member's own conversations, another member's conversations, admin-created conversations, or scheduled-job output.

A user can therefore delete another member's conversation in an assigned workspace. Membership also discloses historical message author names, even when the author is an admin or a subsequently removed account.

### 4.3 Required invariants

1. No application data or command is available without a valid login session, except explicitly public endpoints and static login assets.
2. An admin can access every workspace without explicit membership.
3. A user can access a workspace only when assigned and its effective security profile is sandboxed. An unavailable sandbox never falls back to unrestricted tools.
4. Clients never choose the principal, role, author, or authorization scope used by the server.
5. Authorization is checked before protected reads or side effects, again after relevant asynchronous waits, and before results/events are delivered. For `prompt.submit`, `prompt.steer`, and `prompt.followUp`, the final original-receipt check and synchronous handoff to Pi admit the submission as shared work (§9.4); SDK-internal waits and queue consumption do not reauthorize the originating session. Non-prompt action/read/delivery boundaries are unchanged.
6. Every outbound message has an explicit audience: authenticated clients, admins, an authorized workspace, or an authorized request recipient. Unknown message types are not broadcast by default.
7. Search authorization limits retrieval before excerpts reach rerankers or response serialization.
8. Agent history tools are bound to the conversation's own workspace, including in conversations operated by admins.
9. Removing access prevents future application delivery but cannot retract downloaded data or undo already-admitted tool/model work.
10. Authentication configuration and state are not exposed to sandboxed coding tools, model context, browser payloads, or public errors.

### 4.4 Residual data grants

Sandboxing is mandatory for ordinary-user access because unrestricted coding tools execute with the service user's host authority. API RBAC cannot contain those tools.

Sandboxing does not make every configured workspace private from every other workspace. Overlapping directories, mounts, workspace-local session stores, permitted HTTP endpoints, and other administrator-selected capabilities can deliberately disclose shared data. Admins must review these grants. Credentials/authentication state are protected paths, not permissible shared grants.

Historical conversations may already contain cross-workspace material retrieved before this change. Admins must review history before assigning members. New retrieval restrictions cannot sanitize old messages. Display attribution is not proof against host-side session tampering.

## 5. Permission matrix

| Capability | Admin | User |
|---|---|---|
| List workspaces | All | Assigned sandboxed workspaces only |
| Read workspace summary | Full | Read-only, role-appropriate summary of assigned workspaces |
| Create/update/delete a workspace | Yes | No |
| Change security, mounts, network, tool grants, or session storage | Yes, subject to existing constraints | No |
| Assign/remove members | Yes | No |
| Enumerate configured accounts for membership selection | Yes, safe fields only | No |
| List/read conversation history | All workspaces | Assigned workspaces |
| Create/open conversations | All workspaces | Assigned workspaces |
| Submit prompts and images; steer/follow up | Yes | Assigned workspaces |
| Abort, rename, close, fork, rewind, delete conversations | Yes | Assigned workspaces |
| Read conversation/tool images | Yes | Assigned workspaces |
| Browser conversation search | All workspaces | Assigned workspaces |
| Agent conversation history tools | Conversation's own workspace | Conversation's own workspace |
| List/configure/run/abort jobs or inspect run diagnostics | Yes | No |
| Read conversations produced by jobs | Yes | Assigned workspaces |
| Manage accounts/passwords through the application | No | No |

Existing runtime rules still apply. For example, an active job-owned conversation may reject interactive mutations until the job releases it. RBAC does not override busy-state, job-ownership, fork reservation, or lifecycle constraints.

## 6. Account configuration and password handling

### 6.1 Configuration format

Introduce a required `CHATWCA_USERS_FILE` pointing to a JSON file, resolved relative to the server working directory when not absolute. Example structure:

```json
{
  "version": 1,
  "users": [
    {
      "id": "operator",
      "username": "admin",
      "role": "admin",
      "passwordHash": "<Argon2id PHC string generated by the local helper>"
    },
    {
      "id": "member-alice",
      "username": "alice",
      "role": "user",
      "passwordHash": "<Argon2id PHC string generated by the local helper>"
    }
  ]
}
```

The placeholders above are not valid hashes and must never work as credentials.

Account IDs are stable identity keys, not display names. Never reuse an ID for a different person. Usernames can change while IDs remain stable. Use bounded, case-sensitive ASCII identifiers/usernames with no leading/trailing whitespace; do not silently trim or case-fold login credentials. Passwords are compared exactly and are not normalized.

### 6.2 Startup validation

Load accounts once, before accepting traffic. Fail startup for:

- Missing/unreadable file, malformed JSON, unsupported version, or unknown fields.
- Invalid or duplicate IDs/usernames, unsupported roles, or an empty account list.
- No configured admin.
- Malformed/non-Argon2id hashes or unsupported/excessive resource parameters.
- Unsafe auth-path exposure through sandbox configuration.

Do not create default credentials or fall back to anonymous operation. Do not print password hashes in startup errors. Bound file size, account field lengths, credential request size, and password-verification resource usage.

### 6.3 Password helper

Add a local command, exposed through an npm script, that reads a password from a hidden interactive prompt and prints an Argon2id PHC string. Do not accept plaintext passwords as command-line arguments or write them to logs.

Use a maintained Argon2 implementation with a unique cryptographic salt per password. A proposed baseline is Argon2id with 64 MiB memory, three iterations, and parallelism one; benchmark on the deployment host and bound verification concurrency. Pin the dependency and validate supported Node/platform installation paths.

Unknown usernames receive the same public failure as incorrect passwords and use a valid dummy hash verification path to avoid an obvious username-existence timing shortcut. Login admission controls must apply before expensive hash work.

### 6.4 Operational lifecycle

Adding/removing an account, changing its role, renaming it, or replacing its hash requires a server restart. The entire config must validate before startup succeeds. Use atomic file replacement when editing the config.

No API modifies the file. An admin-only account directory endpoint exposes only stable IDs, usernames, and roles for membership selection; it is not an account-management API. Ordinary users can read their own session identity, not the full account directory.

## 7. Sessions, HTTP authentication, and proxy configuration

### 7.1 Session semantics

- Generate a cryptographically random opaque token at successful login; do not encode identity or role in it.
- Keep an in-memory session record containing the user ID, creation time, absolute expiry, and token digest used for lookup.
- Set an absolute lifetime of **72 hours**, measured from successful login. Activity does not extend it and there is no remember-me option.
- Set the cookie lifetime consistently with the server expiry. Server expiry is authoritative.
- Support multiple independent device/browser sessions. Logout revokes only the current token; tabs sharing that cookie share the session.
- Successful login rotates/replaces any session token presented by that browser. Never adopt a client-selected token.
- Restart discards every session. No session token or signing secret needs persistent storage.
- Expiry/logout immediately makes HTTP requests fail and closes WebSockets associated with the session. Use an expiry scheduler as well as admission/delivery checks so idle sockets expire too.
- Logout and expiry do not abort work already admitted to a shared conversation.

Bound session counts and clean expired records. Never log raw tokens, passwords, or cookies. Authentication responses use `Cache-Control: no-store`.

### 7.2 Proposed HTTP endpoints

| Endpoint | Access | Purpose |
|---|---|---|
| `GET /api/health` | Public | Minimal readiness only; no workspace/account/config details |
| `POST /api/auth/login` | Public, origin-checked and throttled | Verify credentials and issue session cookie |
| `GET /api/auth/session` | Authenticated | Current ID, username, role, expiry, UI capabilities |
| `POST /api/auth/logout` | Authenticated, CSRF-protected | Revoke current session and clear cookie |
| `GET /api/admin/accounts` | Admin | Safe account directory for membership selection |

Serve static application/login assets publicly, but embed no private bootstrap data in them. All existing `/api` data endpoints and `/ws` require authentication. Unauthenticated API requests return JSON `401`, not an HTML login redirect. Use `403` for authenticated admin-only operations and generic not-found responses for inaccessible workspace/conversation/image objects where existence should not be disclosed.

### 7.3 Deployment configuration

Proposed settings:

| Setting | Purpose |
|---|---|
| `CHATWCA_USERS_FILE` | Required account JSON location |
| `CHATWCA_PUBLIC_ORIGIN` | Required canonical browser-facing origin, e.g. `https://chat.example.com`; no path, query, fragment, or credentials |
| `CHATWCA_COOKIE_SECURE` | Optional explicit cookie-security setting; defaults from the public origin's scheme |

Use a host-only HttpOnly cookie, `Path=/`, and `SameSite=Strict`. HTTPS public origins require Secure cookies. An explicitly non-Secure cookie is supported only for a documented local loopback HTTP development deployment; it is not inferred from the backend socket or untrusted request headers. This remains compatible with plain HTTP between the trusted reverse proxy and ChatWCA.

The reverse proxy must:

1. Terminate HTTPS and enforce mTLS for both HTTP and WebSocket requests.
2. Forward the original browser-facing `Host`, cookies, and `Origin` and correctly proxy `/ws` upgrades.
3. Prevent direct untrusted access to the backend listener through loopback binding, firewalling, or a private network boundary.
4. Avoid caching private API responses and strip any untrusted identity headers if it adds its own.

ChatWCA does not use a certificate subject or a forwarded username as its account identity. Do not enable blanket Express `trust proxy`. If proxy metadata is needed for throttling, configure a narrowly trusted proxy chain; security must not depend on a spoofable `X-Forwarded-For` value.

### 7.4 CSRF, origin, and brute-force protections

Retain and strengthen origin checks against the configured public origin, including WebSocket upgrades and login. Protect authenticated HTTP mutations with a per-session CSRF token/header in addition to SameSite cookies and exact-origin checks. Reject unsupported content types and missing/unacceptable mutation origins; do not enable permissive CORS.

Use generic invalid-credentials responses and bounded throttling by account-attempt key plus a global admission limit. Only use source-address limits when the source is reliably derived. Bound attacker-created throttle keys and concurrent Argon2 work. Use temporary backoff rather than permanent account lockout, and never reveal whether a submitted username exists.

## 8. Membership persistence and workspace administration

Add a SQLite table through the existing schema migration system:

```sql
CREATE TABLE workspace_memberships (
  workspace_id TEXT NOT NULL
    REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_memberships_by_user
  ON workspace_memberships(user_id, workspace_id);
```

Accounts remain in JSON, so there is no SQLite account foreign key. Runtime permission checks require a currently configured `user` account as well as the membership row. Startup reconciles rows for removed accounts and accounts now assigned the admin role, so stale rows cannot silently reactivate later. Preserve author snapshots independently of membership reconciliation.

Admin workspace editing includes a member selector populated from configured `user` accounts. Admins need no membership entries. Provide explicit admin-only membership read/replace commands in the existing WebSocket protocol, for example `workspace.members.list` and `workspace.members.replace`, with strict schemas and correlated responses.

Replacing membership is atomic: validate the workspace, all account IDs, roles, and sandbox profile before modifying rows. Invalid input causes no partial update. Serialize membership/security-profile mutations so an assignment cannot race an unrestricted-profile switch.

Rules:

- New and migrated workspaces have no user memberships.
- Assignment to an unrestricted workspace is rejected.
- Changing a workspace to unrestricted while it has user memberships is rejected; remove memberships first.
- Existing restrictions on changing workspace policy while live runtimes exist remain in effect.
- Removing a workspace cascades membership deletion and otherwise preserves current workspace-removal semantics.
- Sandbox probe/runtime failure makes user operations fail closed. Users never obtain unrestricted fallback.

Use read-only, role-aware workspace/config projections. Users need workspace identity, availability, effective chat capabilities, and relevant warnings—not the complete host path/catalog/membership administration payload. Never send hashes, other account records, global job settings, or arbitrary tool-catalog definitions to a user.

## 9. Authorization architecture

Introduce small server-owned services rather than scattering role comparisons throughout handlers:

- **Account directory:** immutable validated account configuration and safe projections.
- **Session service:** login verification, session lookup/revocation/expiry, and socket association.
- **Membership repository:** persisted assignments and membership-change notifications.
- **Authorization service:** principal resolution and checks such as `requireAdmin`, `requireWorkspaceAccess`, and trusted conversation ownership resolution.

An authenticated principal is derived from the active session and current startup-loaded account directory. It is never deserialized from client JSON. Do not retain an immutable list of allowed workspaces in the session: memberships can change while the session lives.

Resolve conversation ownership from the registry for live conversations and the trusted workspace-scoped history resolver for persisted conversations. If a request supplies both workspace and conversation IDs, validate their relationship. Guessing a conversation ID or pairing it with an authorized workspace must not bypass checks. Reject access before reading messages or image bytes whenever possible.

Keep background jobs as explicit trusted internal callers. Do not fake an admin browser session or expose an ambient authorization bypass to request handlers. Separate trusted runtime operations from authenticated browser entry points.

### 9.1 HTTP enforcement

Install authentication before protected routes in `src/server/index.ts`. Authorize configuration projections, image ownership, search, and membership/account-directory access individually. Protect unknown/future API routes by default. Set sensitive responses to `private, no-store` where applicable, and avoid shared application caches containing private responses.

### 9.2 WebSocket enforcement

Authenticate the cookie during the HTTP upgrade, before `handleUpgrade`. Retain the current same-origin protection using the deployment's configured origin. Bind each socket to a server session; never put session tokens in URLs or accept a client-supplied principal in commands.

Pass an authenticated authorization context into command dispatch. Check every command, including history listing, state retrieval, close, deletion, queued prompt commands, and job reads. Revalidate session/access after asynchronous boundaries before protected mutation or delivery, except that prompt execution becomes shared work at the synchronous Pi handoff defined in §9.4, not at completion of SDK preparation or queue insertion. Existing per-socket command ordering is not sufficient for cross-socket membership races.

Replace unqualified broadcasting with explicit audience selection:

- Workspace lists are generated per principal.
- Conversation messages/status/metadata and history updates go only to authorized workspace members and admins.
- Job definitions/run updates go only to admins.
- Membership lists and account-directory data go only to admins.
- Generic server lifecycle notices may go to any currently authenticated session.

Every final send path must enforce the audience, not just the producer. Extend the outbound flow boundary so buffered application messages retain scope information and are checked when dequeued. On revocation, discard queued messages for the revoked workspace or conservatively reset the affected connection. Bytes already handed to the network cannot be recalled.

### 9.3 Membership revocation

After a membership transaction commits:

1. Advance the relevant access generation and notify authorization/transport subscribers.
2. Remove affected history/conversation subscriptions and discard buffered workspace deliveries.
3. Send a minimal access-change notification to the affected user's sessions and refresh their filtered workspace list.
4. Suppress any in-flight results whose access is no longer valid.
5. Clear affected browser state and return the user to an accessible workspace or an empty-state screen.

No new unadmitted protected action is authorized after revocation wins the authorization race. Prompt work handed to Pi before revocation may continue preparing, first enter a native queue, begin a provider call, and persist after revocation; this is the explicit product tradeoff in §9.4, not a security failure. Other authorized members can still observe it. Do not globally abort shared work. For responses spanning several workspaces, conservatively discard/retry if the caller's authorization generation changed during the request.

The browser clearing state is a usability measure, not a security guarantee. A former member may retain screenshots, downloads, browser memory, or transcripts already received.

### 9.4 Prompt admission at server handoff

For `prompt.submit`, `prompt.steer`, and `prompt.followUp`, admission is the server's final authorization check followed synchronously by invocation of Pi for that submission. After any server-side waiting or validation, check the genuine original session/workspace receipt and exact live-runtime, busy-state, job-ownership, and fork-reservation authority immediately before handoff. No asynchronous gap is allowed between that check and invocation. Merely receiving/decoding a request, admitting it to command dispatch, or waiting in a server/socket queue is not acceptance as shared prompt work. A later revoke/regrant cannot validate an old receipt.

Freeze the server submission ID and author snapshot at handoff and retain them through SDK preparation and exact-object/native-entry-ID correlation. Admission is not an acknowledgement, successful preflight, successful persistence, or whole-run completion. `preflightResult` is a native disposition callback, not an authorization hook.

Once handed off, Pi may perform input/image preparation, compaction, extension preparation, queue insertion/consumption, and model/tool execution even if membership or session is revoked, logout/expiry occurs, or the socket disappears during an SDK await. Do not reauthorize the originating session inside admitted Pi execution or at queue consumption, or require a new grant/author later. Subsequent new submissions not yet handed off must be denied under the original checks. This does not force malformed, preflight-failed, or cancelled work to succeed: retain native failures and explicit allowed abort/clear/close/shutdown, ownership, busy-state, and lifecycle rules.

Requester delivery remains separate: original checks must suppress stale acknowledgements, results, frames, images, and search bytes. Independently shared events go only to recipients with current authorization, so remaining members can observe admitted work without inheriting its submitter's session. Attribution setup, metadata-before-attributed-publication, fault handling, cleanup, crash-gap `unknown`, fork re-materialization, and native JSONL requirements remain unchanged. An SDK patch or private admission hook is not required merely to enforce revocation under this policy; exact correlation and fault-safe adapter integration still require proof.

## 10. Search and agent history tools

### 10.1 Browser search

Derive the allowed workspace set server-side for every search/read request:

- Admin: all currently registered workspaces.
- User: currently assigned, sandboxed workspaces.
- An explicit workspace filter must belong to that set.
- No assignments means empty results, not global search.

Pass trusted scopes into the search/query layer separately from the client request schema. Apply the scope constraint before database candidate retrieval, excerpts, counts, and provider reranking. Filtering only the final results is insufficient: unauthorized text must not reach a reranker. Search status/freshness must not expose global workspace counts or per-workspace diagnostics to users; return scoped summaries or keep detailed diagnostics admin-only.

Read pagination and cursor handling must reauthorize each request, including cache hits. A cursor is not an access grant. Recheck access before sending the completed response; suppress results if memberships changed while retrieval/reranking was running. Provider requests already dispatched cannot be retracted.

### 10.2 Agent tools

Construct `conversation_search` and `conversation_read` through a service adapter bound to the immutable runtime workspace ID. Reject another workspace ID; an omitted search workspace defaults to that bound workspace, never to all registrations. Scope freshness/count metadata too, and update descriptions that currently promise global history access.

Apply this to every runtime, including unrestricted admin conversations and scheduled jobs. Do not scope by whichever account most recently submitted a prompt: conversations are shared and runtimes outlive individual browser sessions.

The global indexer may continue indexing all registered workspaces. Its cache is not an authorization source, and scoped service methods are the only entry points exposed to browsers/tools.

## 11. Persistent message attribution

### 11.1 Author representation

Extend user-message serialization and protocol schemas with a tagged author value:

```ts
type MessageAuthor =
  | { kind: "user"; userId: string; username: string }
  | { kind: "job"; jobId: string; jobName: string }
  | { kind: "unknown" };
```

For users, `username` is a submission-time snapshot. For jobs, `jobName` is the dispatch-time snapshot. Roles are not persisted as author labels because roles can change. Assistant messages retain their assistant label.

Attribution covers ordinary prompts, images-only prompts, steering messages, and follow-ups. The server constructs and freezes author data and the submission ID at the synchronous Pi handoff (§9.4), before SDK-internal preparation or queue insertion; later consumption never acquires a new author or session grant. Client command schemas must reject author fields rather than silently trusting them. Pending queue representations should carry the same author when shown in the UI.

### 11.2 Storage

Keep Pi JSONL sessions authoritative. Store attribution as versioned native Pi `custom` entries with a ChatWCA-specific `customType`, not as `custom_message` entries or text prefixes. Native `custom` entries do not participate in model context.

An attribution entry should contain a server submission ID, canonical target message entry ID, version, and author snapshot. Build the displayed author map from validated metadata and actual message IDs. Do not keep the sole authoritative copy in SQLite or PostgreSQL, since session copies/forks must retain attribution and search remains rebuildable.

Pi's supported `SessionManager.appendCustomEntry` provides a storage primitive, but adding a metadata row alone does not solve prompt-to-message correlation or fork preservation. Isolate that work in a pinned-SDK adapter and verify it before UI integration.

### 11.3 Submission-to-message correlation

Give each handed-off submission a unique server ID and preserve its frozen author through SDK preparation, queue insertion, and consumption without originating-session reauthorization. Associate that submission with the exact persisted Pi message entry ID before publishing an attributed message. Reject/fail a submission whose required attribution setup cannot be established; do not knowingly accept unattributed new application messages.

Never match by text, timestamp, or “current user.” Two users may send identical prompts, steering can overtake a follow-up, and queue consumption can occur after the originating socket disappears. An adapter must track exact SDK message identity or an equivalent explicit correlation token across queue consumption and persistence, with separate steering/follow-up ordering and cancellation cleanup. Do not inject correlation markers into model-visible content.

Persist author metadata at the canonical message-persistence boundary, before emitting the attributed browser event. Prompt preflight rejection must not leave a false author association. Aborts, failed runs, queue clearing, and runtime replacement must not transfer an abandoned author to a later message. A crash between separate JSONL appends may leave an unattributed message; on recovery show `unknown` rather than infer an author from neighboring entries.

### 11.4 History, branches, and jobs

- Existing sessions and externally created messages without valid metadata serialize as `unknown` and display **Unknown user**.
- Attribution survives restart, close/reopen, model failures after user persistence, and account removal/rename.
- Forks preserve the original authors of inherited messages. Pi may omit metadata that lies after a selected fork point; explicitly copy/re-materialize valid attribution for retained target messages into the new session before registration.
- Rewind preserves authors on inherited messages. The selected text returned to the editor is not a new message until submitted; that new submission belongs to its actual submitter.
- New job prompts use `job` authors, including when an admin selects **Run now**. Do not attribute them to the admin who originally created the schedule or clicked the button.
- Search extraction ignores author metadata as dialogue text. It may display validated author labels, but metadata must not change embeddings, prompt content, or expose the account directory.

Duplicate/conflicting/malformed metadata must not silently relabel a message. Use deterministic validation and show `unknown` with a private diagnostic when reliable attribution cannot be established. This metadata remains editable by trusted host-side actors and is not a signed audit record.

## 12. Browser experience

### 12.1 Authentication shell

Before fetching protected configuration or opening the application WebSocket, query the session endpoint. Render a username/password form when unauthenticated. Show generic login failures and a useful throttling message. Successful login initializes role-appropriate state; expose the username and a logout control in navigation.

Do not store credentials or session tokens in local storage. Keep CSRF material in memory. On `401`, expiration, or explicit logout, stop reconnect loops, close transport, discard private application state, and show the login form. Preserve no cross-account conversation/search state when a different user logs in within the same browser.

### 12.2 Role-aware navigation

Admins retain workspace management, membership controls, jobs, and global search. Users see assigned workspaces, conversations, permitted search, and read-only workspace information. Hide admin controls, but rely on server checks for enforcement. A user with no assigned workspaces gets a clear “No workspaces assigned; contact an administrator” state.

Membership editing is part of admin workspace management and uses configured accounts, not free-form usernames. Explain why unrestricted workspaces cannot have user members. Workspace Info must not offer editable controls to a user.

### 12.3 Shared conversation behavior

Render the user author beside each user message, consistently in live timelines and reopened history. Use “Scheduled job: <job name>” and “Unknown user” fallbacks. Escape labels as text.

No ownership locks are added. Existing lifecycle constraints resolve concurrent operations. Confirmations for delete/rewind explain that they affect all members. Closing releases a shared runtime rather than merely hiding a personal tab; make that distinction clear in the UI. Deleting a conversation does not revoke members or change workspace settings.

## 13. Protecting auth files and state

Canonicalize the auth file and include its location and the application's authentication/session state in existing protected-path admission and sandbox hidden-path construction. Cover workspace roots, workspace-specific mounts, global read-only mounts, symlink aliases, and parent directories that would expose protected descendants. Revalidate where existing policy admission already revalidates paths.

Do not propagate account records, hashes, cookies, or session/CSRF tokens to workers, tools, model inputs, provider rerankers, or workspace-local files. Extend HTTP workspace-image admission so a crafted path cannot retrieve protected state. Prefer a dedicated operator-controlled directory for credentials, readable only by the service user, and keep it outside repositories, served assets, and ordinary workspace roots.

Admins retain unrestricted host authority and trusted hooks, so they can bypass host-level protections by design. Parent-owned HTTP tools and allowed network destinations remain administrator-defined disclosure capabilities; this design is not data-loss prevention.

## 14. Compatibility, migration, and rollout

This is a deliberate breaking deployment change: updated production startup requires valid accounts and a public-origin configuration. There is no compatibility switch that grants anonymous admin access.

Rollout:

1. Stop ChatWCA and take a consistent backup of SQLite, Pi/session directories, and deployment configuration.
2. Create an operator-controlled credentials directory, generate hashes locally, write the account JSON, and set restrictive permissions.
3. Configure `CHATWCA_USERS_FILE`, `CHATWCA_PUBLIC_ORIGIN`, and cookie behavior. Verify proxy mTLS, Host/Origin preservation, WebSocket upgrades, and backend isolation.
4. Build and deploy; apply the membership schema migration through normal startup. Existing workspaces receive no memberships and historical messages remain unattributed.
5. Log in as an admin and verify existing history/workspace access.
6. Enable/validate sandboxing on workspaces intended for users, review historical disclosures and mount/tool grants, then assign members.
7. Test with at least two users with disjoint memberships and verify access denial through direct requests as well as the UI.

Update `README.md`, `.env.example`, deployment/systemd guidance, sandbox operations, search/history-tool documentation, and any examples that currently assume all clients are administrators. Document the hashing command, JSON schema, username rules, restart-required account changes, 72-hour absolute expiry, logout behavior, membership revocation, attribution limitations, and reverse-proxy configuration.

Pi sessions remain compatible with the matching CLI; it can ignore ChatWCA custom entries. CLI-authored messages are unattributed unless a future trusted integration explicitly supplies metadata. Do not promise older ChatWCA binaries can read an upgraded SQLite schema. Rollback requires the backed-up compatible database and a protected deployment; never expose an unauthenticated older server as a fallback.

The account JSON is now part of the backup set. Login sessions are intentionally not backed up. Do not run a separate Pi writer against a live ChatWCA session.

## 15. Implementation work packages

1. **Security/storage foundations:** account schema and loader, Argon2 helper, bounded login verification, session service, deployment-origin parsing, protected paths, membership repository/migration, and authorization helpers.
2. **HTTP and transport boundary:** login/session/logout routes, CSRF/origin checks, protected route middleware, authenticated WebSocket upgrade, session expiry and socket teardown.
3. **RBAC dispatch and delivery:** command checks, trusted object ownership, per-role config/workspace projections, audience-aware broadcasts/outbound queues, membership commands, revocation behavior, and admin-only jobs.
4. **Scoped search:** trusted retrieval scope, scoped read/status/cursors, reranking constraints, and workspace-bound agent tools/descriptions.
5. **Attribution adapter:** characterize pinned Pi preparation/queue/persistence/fork behavior with tests; implement exact correlation and native custom metadata, then wire serialization, normalized events, queues, and job dispatch. Prove the application's synchronous handoff boundary and before/after-handoff races. The known lateness of `preflightResult` is not an admission blocker under §9.4. No SDK patch/private admission hook is required merely for revocation; avoid a broad SDK upgrade or speculative compatibility framework. Any actual missing attribution/failure-handling seam must be identified and narrowly proven.
6. **Browser integration:** authentication shell, logout/expiry handling, role-aware navigation, admin membership editor, shared-action warnings, and author labels.
7. **Release/docs:** adversarial integration/browser tests, real sandbox checks, deployment examples, migration instructions, and complete release gates.

Suggested new modules are `src/server/auth/` for accounts/passwords/sessions/authorization and a dedicated membership repository. Keep wire schemas in `src/shared/`. Exact module names are implementation details; a single server-owned policy source and deny-by-default behavior are not.

No production path or test-only route may introduce a deployable anonymous-admin bypass. Existing HTTP, protocol, browser fixture, and SDK tests should supply explicit test accounts/principals rather than relying on absent auth services to grant full authority.

## 16. Acceptance criteria and verification

### 16.1 Accounts and sessions

- Missing/invalid configuration, duplicate identities, invalid hashes, and no-admin configs fail startup without leaking credentials.
- Valid login succeeds; wrong/unknown usernames produce equivalent public failures and bounded resource use.
- Tokens rotate on login, expire at 72 hours without sliding refresh, and do not appear in URLs/logs/local storage.
- Cookie flags work behind an HTTPS proxy with an HTTP backend; local loopback development is explicitly configured.
- Logout invalidates HTTP and WebSocket access across tabs sharing the token but not other device sessions.
- Idle WebSockets expire. Restart invalidates all sessions.
- Origin/CSRF violations and spoofed forwarding/identity headers cannot bypass controls.

### 16.2 Authorization and isolation

- An admin sees and manages every workspace and job.
- Two users assigned disjoint workspaces cannot discover each other's workspace metadata, history, messages, images, search results, or events.
- A member can use all permitted chat controls and delete another author's conversation in the same workspace.
- Users cannot invoke workspace CRUD/settings, membership/account-directory operations, or any job command through crafted WebSocket messages.
- Conversation-ID guessing and workspace/conversation mismatches fail without disclosing protected state.
- Users with zero memberships receive no global results or broadcasts.
- Assignment/profile-switch races cannot admit a user to an unrestricted workspace.
- Auth paths cannot be exposed through parent-path mounts, symlinks, global read-only mounts, workspace images, or sandbox tool requests.
- Existing busy/job-ownership rules remain intact.

### 16.3 Revocation and asynchronous races

- Revocation takes effect on every device/session, removes subscriptions, and clears affected browser state.
- Commands waiting in a server/socket queue are not yet admitted shared prompt work. Revoke/regrant, logout/expiry, runtime replacement, job ownership, or fork reservation changes during server-side waits/validation prevent a stale prompt handoff; no prompt queue entry, user append, or provider call results. The final original-receipt check and Pi invocation have no asynchronous gap.
- In-flight history/image/search responses and buffered outbound events do not leak data after access is revoked.
- A concurrent search cannot send newly unauthorized candidates to reranking once revocation is observed; responses are suppressed if access changes during reranking.
- Revoke membership/session or lose the socket during actual SDK input/image, compaction, or extension preparation after handoff: admitted ordinary/images-only/steer/follow-up work may first enter a Pi queue or begin a provider call after revocation, subject to native failure/cancellation rules. This permitted continuation is not a security failure.
- Exercise revocation both before native queue insertion (but after handoff) and before consumption: input retains the handoff submission ID/author, with no originating-session reauthorization. Remaining authorized peers receive shared events under current recipient checks; the stale requester gets no ack/result/frame/image/search bytes. New unhanded submissions are denied.
- Logout/expiry suppresses later delivery without cancelling admitted shared server work. Failed preflight, explicit abort/clear/close/shutdown, persistence faults, and cleanup retain their own semantics; admission alone is not success.

### 16.4 Search and attribution

- Both lexical/vector retrieval and reranking receive only authorized scopes; counts/status/cursors/cache hits obey the same boundary.
- Agent tools cannot retrieve another workspace even when operated by an admin or a job.
- Ordinary, images-only, steer, and follow-up messages retain the correct author through live events, restart, reopen, forks, and rewinds.
- Identical concurrent submissions by different users are attributed correctly; interleaved steering/follow-up consumption never uses text matching.
- Rejections, queue clearing, aborted runs, persistence faults, and runtime replacement do not leave false attribution.
- Account rename/removal does not alter old labels. Legacy/CLI messages show Unknown user. Job prompts show the job name even for Run now.
- Native metadata does not enter model context, dialogue extraction, or embeddings, and does not corrupt Pi CLI compatibility.

### 16.5 Test layers and release gates

Add focused unit tests for account validation, session clocks, password admission limits, policy decisions, membership transactions, author correlation, and metadata parsing. Add real HTTP/WebSocket integration tests for authentication, origin handling, every command family, filtered broadcasts, revoked buffers, image access, and forged IDs. Add browser tests for login/logout, role-specific navigation, membership editing/revocation, shared deletions, and author labels.

Use SDK smoke tests for preparation/queue/fork characterization and attribution, plus integrated TDD races denying before handoff and allowing revocation during actual SDK preparation and later queue insertion/consumption, with peer delivery and stale-requester suppression. Existing characterization is not proof that this adapter integration is implemented. Use real sandbox tests for protected paths and ordinary-user runtime admission. Exercise optional search tests against a disposable pgvector database. Run the existing typecheck/build/unit/integration/browser/SDK/native/sandbox release gates as applicable before release.

## 17. Final design decisions

There are no outstanding product questions from the requirements interview. The implementation must prove the pinned-SDK attribution adapter, protected-path coverage, and outbound revocation semantics with tests rather than weaken the agreed behavior. Any necessary change to the trust model, session lifetime, permission matrix, or author semantics requires explicit review.
