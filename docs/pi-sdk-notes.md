# Pi SDK integration notes

**Validated version:** `@earendil-works/pi-coding-agent` 1.5.0

The [1.2 → 1.5 upgrade report](pi-1.5-upgrade.md) records current compatibility
changes and rerun evidence. References below to initial 1.2 characterization describe
inherited behavior, not the current installed pin.

**Required Node version:** 22.19.0 or newer

These notes record the concrete SDK behavior on which ChatWCA relies. They are an adapter checklist, not a replacement for Pi's SDK documentation.

## Process-wide models

- Create the shared catalog/auth object with `await ModelRuntime.create(options?)`.
- `create()` restores cached catalogs and does not use the network by default. A bounded refresh is available through `refresh({ allowNetwork: true, force?, signal? })`; `PI_OFFLINE` disables model network access.
- Available authenticated models come from `await modelRuntime.getAvailable()`. A model advertises vision support when `model.input.includes("image")`.
- `ModelRuntime` has no disposal method in this version. It is safe to retain for the process lifetime.
- An explicit `model` passed to `createAgentSessionFromServices()` takes precedence over both session-restored models and settings defaults. ChatWCA snapshots global `defaultProvider`/`defaultModel` at startup, resolves them in the profile-specific catalog, and passes that model explicitly on creation, open, and fork replacement. Incomplete/unavailable configured defaults fail with `model_unavailable`; absent defaults retain Pi automatic selection. The fork adapter does not reapply the source's model. Selecting the model this way does not rewrite historical messages or append a model change to a resumed source merely to construct a temporary fork runtime; subsequent assistant messages record the model actually used.

## Optional conversation-search reranking adapter

- `src/server/search/rerank.ts` calls only `ModelRuntime.getModel()`,
  `hasConfiguredAuth()` and `completeSimple()`. Its caller supplies the existing
  runtime plus a startup snapshot of the global default pair (or the paired search
  override). No automatic model selection, AgentSession, tools, raw auth lookup,
  credential copying or search-specific API key is used.
- Supported provider/API pairs are `openai` with `openai-responses` or
  `openai-completions`, and `openai-codex` with `openai-codex-responses`. Availability
  checks use the local catalog/auth snapshot only. Unsupported/missing models or
  missing auth retain local ordering without inference.
- `completeSimple()` accepts `signal`, `timeoutMs`, `maxRetries: 0`,
  `maxRetryDelayMs: 0`, `maxTokens`, `transport: "sse"` and `cacheRetention: "none"`.
  `SimpleStreamOptions.reasoning` does **not** accept `"off"`; the adapter omits it
  and lets the native provider apply its model's default/off behavior. The adapter
  owns a deadline race even when injected completion IO ignores cancellation.
- A single call receives only query and bounded role/text excerpts with request-local
  opaque IDs. Only a successful exact JSON ID permutation changes ordering. Errors,
  output limits, malformed/partial replies and own-deadline expiry retain original
  candidate objects/order with a stable reason; caller cancellation, aggregate query
  expiry and shutdown propagate instead of becoming successful fallback.
- Synthetic tests exercise the actual pinned `ModelRuntime` auth/stream facade with
  in-memory faux OpenAI/Codex providers, not live credentials or inference. Native
  provider registration starts a local asynchronous refresh; tests await a complete
  availability snapshot before asserting `hasConfiguredAuth()`.
- The optional service now receives the existing `PiRuntimeFactory.modelRuntime`
  and a copied global-only startup model pair asynchronously after listener readiness.
  No extra ModelRuntime or SettingsManager is constructed for search. Query reranking
  runs after RRF/overlap collapse and before grouping, within the aggregate deadline
  and two-reader admission. API default-on/opt-out, capability and stable fallback
  reasons are wired and synthetically tested through the actual pinned runtime facade.
  The browser defaults on with an App-memory user toggle and safe applied/local-fallback
  labels. Synthetic browser-to-real-API/faux-Pi checks cover ordering, opt-out, message
  focus, fallback and cancellation reaching provider IO. Existing Global Search and
  reranking are deployed; the new agent history tools below are not.

## Parent-owned Brave Search schema

- `src/server/web-search.ts` exposes one required `queries` array for both single
  and batched searches. A single search uses a one-item array, for example
  `{"queries":["OpenAI official website"],"count":3}`. There is no `query` field;
  the closed schema rejects legacy single-field and dual-field calls. Instructions
  explicitly prohibit dummy placeholders.
- Pi 1.5 uses pi-schema validation and coerces scalars, including `null`, into
  string arrays. `prepareArguments()` checks raw queries before coercion so the
  required non-empty string-array contract cannot silently become `["null"]`.
  The SDK still validates the complete closed schema afterward. Native-runtime
  negative cases prove no Brave HTTP IO for null/scalar/non-string arrays or
  legacy/ambiguous fields.
- The former mutually exclusive optional `query`/`queries` design was unreliable
  with provider-enforced schemas: models populated both fields even after making
  the unused field nullable. The single-array contract removes that choice rather
  than relying on the model to follow an XOR rule not enforced by the schema.
- The tool opts into JSON-schema constrained sampling with `strict: "prefer"`.
  Pi's provider adapter keeps `queries` required and makes the optional `count`
  required-but-nullable on strict-capable providers. The pinned
  `validateToolArguments()` removes a null count before execution, preserving the
  default of 10 results per query. Unsupported providers retain ordinary tool
  calling with an optional count.
- Unit tests inspect the actual Pi Responses tool conversion with Codex defaults,
  reject legacy/ambiguous calls, and validate/execute single and batched searches.
  Runtime integration tests exercise the same calls through a faux provider and
  the real AgentSession, without live Brave or model requests.

## Conversation history tools

- `src/server/search/tools.ts` uses the pinned `defineTool()` contract, parallel
  execution, TypeBox closed object schemas and prompt snippets/guidelines. Tools
  call the process-owned service directly and do not retain SDK filesystem tools,
  use HTTP loopback, or create sessions/model runtimes.
- The pinned `validateToolArguments()` facade accepts the schemas, rejects unknown
  fields and enforces read focus/cursor mutual exclusion. Its string-length check
  counts UTF-16 units: the query schema permits up to 4,096 units, while internal
  request validation enforces the actual 2,048-code-point / 8-KiB limit. This avoids
  rejecting a valid maximum-length astral-Unicode query before service validation.
- Outputs are compact complete JSON in one text block; details contain only
  `{ cached: true }`. The complete serialized Pi result is capped at 48 KiB,
  including text escaping and details. Read uses a conservative 22-KiB internal
  page budget so reader-owned cursors remain exact. Search removes whole trailing
  excerpts/groups and reports counts rather than invoking raw truncation helpers
  or writing transcript spill files.
- Safe service codes become thrown tool errors; unexpected dependency messages,
  stacks and causes are not passed through. Cancellation is checked before/after
  service IO. Synthetic tool tests exercise schemas through the actual pinned Pi
  validation facade, the existing query path and exact cached-page continuation.
- `PiRuntimeFactory` injects the process-owned service and constructs the selected
  pair through `parentTools` in both profiles. Strict sessions explicitly allow the
  pair beside worker-backed coding tools and disclose cached own-workspace history,
  parent execution, provider use, and untrusted-evidence handling in their prompt.
  A parent-owned `WorkspaceConversationHistory` captures the immutable runtime
  workspace ID for both tools, including unrestricted/admin/job runtimes. Omitted
  search scope means only that workspace; foreign search/read scopes fail before
  cache IO. Tool freshness exposes service lifecycle only, not global indexer
  timestamps, errors, progress or corpus counts.
- `effectiveConversationTools` is copied before asynchronous factory preflight,
  retained by the SDK reconstruction closure, frozen in registry/job snapshots,
  and projected in conversation state. Open/fork/rewind/replacement checks reject
  authority drift. Job occurrences resolve and capture the current workspace policy.
- Startup constructs the IO-free search service before the runtime factory and
  scheduler catch-up, using a lazy model-context callback to avoid a cycle. Search
  still starts only after listener readiness; initializing/dependency failures are
  call-time errors, never a tool-selection or chat-readiness toggle.
- `tests/integration/conversation-runtime.test.ts` exercises actual pinned Pi tool
  sets and faux-provider calls in unrestricted, isolated and managed-egress profiles,
  with synthetic sandbox process startup/cache IO. It covers absent selection,
  outages/recovery without reopen, immutable preflight/SDK reconstruction, source-
  preserving forks, protocol rewind, and current selections on reopen.
- `tests/integration/sandbox-conversation-runtime.test.ts` adds real Bubblewrap
  acceptance for isolated and managed-egress sessions with faux providers and synthetic
  cache IO. Selected tools execute in the parent with exact cursor continuation;
  unselected tools are absent. A real workspace process still cannot access protected
  history/credential stores, symlink escapes, parent database environment or the parent's
  network namespace. The source canary remains unchanged. These tests are included in
  `npm run test:sandbox-real`; no production history, database or paid inference is used.
- Browser controls and captured-name disclosures are implemented and tested in disabled
  and optional-outage modes. Local release gates, disposable PG17/pgvector integration
  and real Bubblewrap acceptance passed. Explicitly approved workstation deployment
  completed on 2026-10-03; selections remain default-off. See `../checkpoint.md`.

## Strict sandbox resources and tools (Phase 6)

The installed package and runtime exports were initially verified at `1.2.0` and
revalidated at `1.5.0` in the strict/built integration suites:

- `createReadToolDefinition`, `createWriteToolDefinition`, `createEditToolDefinition`, `createBashToolDefinition`, `createLsToolDefinition`, `createGrepToolDefinition`, and `createFindToolDefinition` are exported. ChatWCA uses them only to obtain pinned names, labels, descriptions, TypeBox schemas, prompt snippets/guidelines, and edit argument preparation; none of their `execute` functions or TUI renderers are retained.
- `createAgentSessionFromServices()` accepts both `customTools` and a `tools` allowlist. In 1.2.0 a custom definition replaces the same-name built-in in the final registry, while the allowlist filters built-in, extension, and SDK tools. Sandboxed sessions pass the same seven worker-backed coding names plus explicitly selected app-owned parent tool names in both places and contract-test `session.agent.state.tools`.
- `ResourceLoader` is a small public interface, and `createExtensionRuntime()` is exported. The strict loader follows the SDK's `examples/sdk/12-full-control.ts` pattern rather than wrapping `DefaultResourceLoader`; therefore package, extension, skill, prompt, theme, system/append-prompt, and ancestor-context discovery never starts.
- A custom system prompt includes Pi's `<cwd>\n/workspace\n</cwd>` section. Strict `AgentSessionServices.cwd` is consequently `/workspace`, while the parent-owned `SessionManager` and `AgentSessionRuntime` retain the canonical host workspace for persistence and ownership checks. Read the effective prompt through `session.systemPrompt`, not `session.agent.state.systemPrompt`: Pi now carries prompt/tool state in transcript system messages.
- `SettingsManager.inMemory()` performs no settings file I/O. ChatWCA snapshots only safe administrator global model/thinking/retry/compaction/transport fields and omits project, package, resource, tool, shell, proxy, and session-path fields.
- `createBashToolDefinition(..., { exposeSessionEnvironment: false })` omits the `PI_*` prompt guideline. ChatWCA's app-owned bash executor also bypasses Pi shell operations entirely, so no Pi session environment reaches the worker.
- `ModelRuntime.create()` accepts explicit `authPath`, `modelsPath`, and `modelsStorePath`. The unrestricted and strict instances use the same administrator-owned files but are distinct objects; only the unrestricted instance is ever supplied to extension-capable services.

## CWD-bound services and sessions

The advanced runtime factory in the design maps directly to the SDK:

```ts
const createRuntime: CreateAgentSessionRuntimeFactory = async ({
  cwd,
  sessionManager,
  sessionStartEvent,
}) => {
  const services = await createAgentSessionServices({
    cwd,
    modelRuntime: sharedModelRuntime,
  });

  return {
    ...(await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
    })),
    services,
    diagnostics: services.diagnostics,
  };
};
```

`createAgentSessionRuntime(createRuntime, { cwd, agentDir, sessionManager })` returns an `AgentSessionRuntime`. The runtime exposes `session`, `services`, `cwd`, diagnostics, `newSession()`, `switchSession()`, `fork()`, `importFromJsonl()`, and asynchronous `dispose()`.

After replacement preflight succeeds, the operation aborts and disposes the old session before constructing its replacement. Consequently, a construction failure after teardown does **not** leave the old session usable (validation errors and extension cancellation can still occur before teardown). ChatWCA's adapter must unsubscribe before replacement, refresh all registry indexes after success, and move the record to a stable error/closed state after a post-teardown failure. `runtime.setRebindSession()` exists, but registry-owned subscription and metadata replacement will remain centralized in the ChatWCA adapter.

`runtime.dispose()` emits extension shutdown and disposes the session. `session.dispose()` now initiates an abort, but does not wait for idle. Graceful shutdown still awaits `session.abort()` first and then `runtime.dispose()`.

## SessionManager

Concrete factories and listing signatures are:

```ts
SessionManager.create(cwd, sessionDir?)
SessionManager.open(sessionFile, sessionDir?, cwdOverride?)
SessionManager.inMemory(cwd?)
SessionManager.list(cwd, sessionDir?, onProgress?)
SessionManager.listAll(onProgress?)
SessionManager.listAll(sessionDir?, onProgress?)
```

`listAll()` does not take a CWD. It scans Pi's complete default session root, or the supplied session directory. It is an SDK capability, but ChatWCA normal operation does not call it. ChatWCA uses `SessionManager.list(workspace.path, workspace.sessionDirectory ?? undefined)` only after a browser selects a workspace, and repeats that same scoped listing to authorize open and delete operations. Startup, browser connection, and workspace listing do not list Pi sessions. `SessionInfo` includes `path`, `id`, `cwd`, optional `name`, optional `parentSessionPath`, `created`, `modified`, `messageCount`, `firstMessage`, and `allMessagesText`.

There is no exported session-deletion API. Pi's own TUI tries the external `trash` command and falls back to `fs.unlink`. ChatWCA implements deletion at its filesystem boundary, but only after resolving the requested file through a fresh workspace-configured `SessionManager.list()` allow-set, verifying workspace ownership, and confirming that it is not live.

### Conversation search implementation boundary

The [search implementation](search-operations.md) includes read-only scoped source
adapters, one serialized saved-branch indexer, cached query/read services and optional
reranking through the existing model runtime. Indexing and cached reading never create
agent sessions; no raw credentials are copied into search or workers. These additions
do not change the SDK history paths. Canonical workspace/header-CWD checks are shared
through `session-scope.ts`.

`tests/integration/search-session-source.test.ts` validates the exact default/local
store convention, saved-branch reopen parity, compaction retention, multiple roots,
transient live cursors, SDK forks, source bytes/mtime, and large image-bearing records.
A user-only fork is persisted and discoverable immediately. An empty fork still
has only a prospective path until a user or assistant message is appended. Search never uses writable
`SessionManager.open()`: the SDK's last persisted tree entry determines the saved leaf.
Its internal default-directory helper creates missing stores and is not publicly
exported, so search derives the pinned convention without touching the filesystem.
Fresh scoped SDK listings remain the authority for open/delete. Optional-mode background
indexing starts asynchronously after listener readiness. Agent history tools use only
cached PostgreSQL text; they never read live JSONL or use writable SDK session APIs.

## Persistence and durability

Pi persistence is synchronous and append-only once a session file exists. A new persistent session delays file creation only until its first user or assistant message:

1. `SessionManager.create(cwd, sessionDir?)` allocates an ID and prospective file path without creating the file. ChatWCA supplies `<workspace>/.chatwca/sessions` for a workspace whose immutable storage policy selects local sessions.
2. Setup-only entries (model, thinking level, system prompt/tool declarations) remain memory-only.
3. On the first user or assistant message append, Pi writes the header and accumulated entries synchronously. The user `message_end` listener runs before this append; ChatWCA reconciles durability in its deferred event callback, after persistence.
4. Later entries are appended synchronously.
5. In Pi 1.5, `_appendEntry` rolls back the failed in-memory entry/index/leaf on
   persistence failure. This does not make separate user and attribution appends
   atomic or eliminate partial-write/crash risk. ChatWCA still rejects attributed
   success and retires a failed writer; durable users without metadata stay unknown.

User-only conversations and forks are durable, discoverable, and survive process exit without an assistant reply. Empty conversations do not. ChatWCA marks both user and assistant completions durable; no application JSONL writer is used.

Opening uses the CWD from the session header unless `cwdOverride` is passed. Runtime creation rejects a missing stored CWD. ChatWCA does not pass a CWD override: it verifies that each scoped listing result's canonical header CWD equals the selected workspace path before the session may be opened.

## Transcript system messages and provider inputs

Pi 1.2.0 persists prompt sections and tool declarations as `role: "system"` message entries, including later section/tool patches. The browser serializer and conversation-search source reader deliberately omit these messages from visible dialogue; entry IDs and complete native JSONL remain authoritative. SDK listing `messageCount` includes system entries, so it need not equal the browser timeline length. Existing sessions without system entries remain readable.

Provider streams, including the faux provider, receive normalized `TranscriptContext` values. Read the current prompt/tools with `getCurrentSystemPrompt(context.messages)` and `getCurrentTools(context.messages)` from `@earendil-works/pi-ai`; do not read `context.systemPrompt` or `context.tools`, and do not assume `context.messages[0]` is a user message. The reranking adapter can still pass the SDK-compatible `systemPrompt` input to `completeSimple()`; normalization happens before provider IO.

## Events, prompting, and abort

`AgentSession.subscribe(listener)` returns an unsubscribe function. Subscriptions belong to that exact session object and do not move when `runtime.session` is replaced.

`session.getContextUsage()` returns Pi's active-context estimate as `{ tokens, contextWindow, percent }`. After compaction, `tokens` and `percent` are `null` until a reliable assistant response occurs; `contextWindow` remains available. ChatWCA includes this value in authoritative snapshots and completed-message events so the header stays current without reimplementing Pi's compaction-aware accounting.

The event union includes core lifecycle and stream events:

- `agent_start`, `agent_end`, `agent_settled`;
- `turn_start`, `turn_end`;
- `message_start`, `message_update`, `message_end`;
- `tool_execution_start`, `tool_execution_update`, `tool_execution_end`;
- `queue_update`;
- `entry_appended`, `session_info_changed`, and `thinking_level_changed`;
- compaction, automatic retry, summarization retry, and bash update events.

`message_update.assistantMessageEvent` is the provider-neutral delta stream. Tool events carry `toolCallId`, `toolName`, arguments, partial/final result, and final `isError`. `agent_end` includes new messages and `willRetry`; `agent_settled` is the stronger indication that retry/continuation work has finished.

`session.prompt(text, options)` accepts Pi `ImageContent[]` and `streamingBehavior: "steer" | "followUp"`. In this SDK version image content is:

```ts
{ type: "image", data: "<base64>", mimeType: "image/png" }
```

It is not the nested `{ source: ... }` shape shown in the original conceptual design example. `steer(text, images?)` and `followUp(text, images?)` are also available directly.

Native prompt preflight reports `preflightResult(disposition)` with **strings**
`"started" | "queued" | "handled"`, not booleans. It is not an authorization veto
or durable-success guarantee. ChatWCA admits work at its final synchronous server
handoff and delays its attributed `"started"` notification until both native user
and author-metadata appends succeed. Native input rejection may omit the callback;
core can represent later failures as assistant errors even when the prompt promise
resolves. The adapter keeps a separate failure channel. `abort()` waits for the
agent to become idle and remains suitable for lifecycle coordination.

## Active branch and entry IDs

Use the session manager rather than `session.messages` whenever entry identity matters:

- `session.sessionManager.getBranch()` returns the complete root-to-current-leaf path and preserves each Pi entry's `id`.
- `getEntry(id)` and `getChildren(id)` support fork validation.
- `buildContextEntries()` is active-branch and compaction-aware, so it may omit summarized historical entries. It is appropriate for model-context inspection, not for rendering the complete active branch.
- `getEntries()` returns every branch and must not be used directly for the v1 linear timeline.

The serializer will project message entries from `getBranch()` and retain their entry IDs. Non-message entries on that same path provide compaction, model, thinking, label, and session-name metadata.

## Fork adaptation

`runtime.fork(entryId)` defaults to `position: "before"`. It requires a user-message entry, creates a new session containing the path before that message, replaces `runtime.session`, and returns:

```ts
{ cancelled: boolean, selectedText?: string }
```

The design's `editorText` is therefore an application wire-field name mapped from SDK `selectedText`. `runtime.fork(entryId, { position: "at" })` clones through an entry and does not return selected text.

To preserve a live source conversation, ChatWCA must follow the design and invoke `fork()` on a separate temporary runtime opened from the source file. The temporary runtime is then promoted only after successful replacement; the source runtime is never switched.

## Test model support

`@earendil-works/pi-ai` 1.5.0 exports a deterministic faux provider (`fauxProvider`, `fauxAssistantMessage`, `fauxText`, `fauxThinking`, and `fauxToolCall`). It supports scripted responses, configurable streaming rate, text/image model declarations, and no paid provider.

The disposable smoke test runs with:

```sh
npm run test:sdk-smoke
```

It uses in-memory credentials/settings and temporary agent, workspace, model-store, and session directories. The tests confirm that an empty session file is absent, a user-only session is immediately durable/listed, and the full transcript entry IDs (including system messages) survive runtime disposal and reopening. They do not require provider credentials or network access.
