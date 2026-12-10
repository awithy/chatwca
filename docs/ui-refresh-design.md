# UI Refresh Design: "Detail with properties"

**Status:** Proposed

**Audience:** Implementers and maintainers

**Reference mockup:** [`docs/mockups/ui-refresh/3-detail-properties.html`](mockups/ui-refresh/3-detail-properties.html)

**Visual source of truth:** Issues app design system (`~/projects/issues/web/src/`)

## 1. Summary

This refresh moves the ChatWCA web client onto the Issues app's dark design system and
adopts the layout from mockup 3. The layout has:

- one 232px sidebar with section navigation, **Recent** conversations across workspaces,
  and **Workspaces**
- a 46px top bar with a breadcrumb and the conversation actions
- a rail timeline: a time gutter, a vertical rail with nodes, and the content
- an inline composer that shares the timeline's 820px max width
- a 300px right properties panel with **Properties**, **Security** and **Usage** cards

The work is mostly client-side. It needs one server addition, a cross-workspace
"recent conversations" listing (§7.1). Everything else in the mockup can be derived from
data the browser already receives, or is deliberately deferred (§7).

## 2. Goals

- One visual system shared with Issues: tokens, controls, sidebar, top bar, cards and the
  compact property grid.
- A conversation screen that matches mockup 3 at 1440×900.
- Security, model, context and usage facts are always visible in the properties panel,
  not hidden behind a `⋯` popover.
- The timeline is quieter. Tool calls and thinking become one-line rail rows, and each
  assistant run ends with a single metadata line.
- Admin and `user` roles share the same shell and components. The user role gets
  read-only, projection-safe facts.
- Existing behaviour is preserved: steer and follow-up, image attachments and
  reordering, fork and rewind, close and delete confirmations, scheduled-job ownership
  locks, search-match focus, network-blocked notices, reconnect handling.
- Accessible names that tests and users rely on stay stable (§10).

## 3. Non-goals

- Board or drawer views, cross-workspace status columns and per-workspace lanes (mockup 5).
- A light theme. The app stays dark only, like Issues.
- Changing the model from the UI. The Model property is read-only.
- Removing or reordering individual queued prompts. The protocol has no such command
  (§7.5).
- Server-side usage totals, per-tool durations, and a breakdown of context usage.
  These are deferred (§7).
- Behaviour changes to auth, RBAC, sandboxing or jobs.

## 4. Decisions

These are the planning decisions for the open questions in `checkpoint.md`.

| # | Question | Decision |
|---|---|---|
| D1 | First-pass scope | Shell, conversation screen, properties panel, composer and the user-role page are fully redesigned. Jobs, Global Search, workspace dialogs and forms, and the login page are reskinned through tokens and base controls first, then restyled in a later phase (P8). |
| D2 | Narrow layouts | Use Issues' breakpoints. At **≤1050px** the sidebar narrows to 190px and the properties panel becomes a right-hand overlay drawer toggled from the top bar. At **≤720px** the sidebar becomes the existing off-canvas drawer, the top bar compacts to `☰ title ⋮`, and the properties cards render inside the `⋮` sheet. |
| D3 | Collapsible panel | Yes. A top-bar toggle (`aria-label="Toggle conversation details"`) persists `open` or `closed` in `localStorage["chatwca.ui.propertiesPanel"]`, which defaults to `open`. Below 1050px it is always a transient drawer and the stored value is ignored. |
| D4 | CSS structure | Split into per-area files under `src/web/src/styles/`, imported in a fixed order from `main.tsx`. `app.css` shrinks as each area migrates and is deleted in P9. Each area is rewritten, not patched. |
| D5 | Tests | Accessible names and roles stay stable wherever the meaning is unchanged. Class-based locators and pixel-budget layout assertions are updated in the same task as the markup they cover. A non-gating screenshot script compares the result against the mockup. |
| D6 | Action placement | Top bar: `New in <workspace>`, `Delete` (danger ghost), `Close session`, and the panel toggle. Rename moves to a pencil next to the title. Fork and Rewind appear on user turns on hover or `:focus-within`, and are always visible when `(hover: none)`. "View scheduled run" becomes a link in the Status property and a top-bar pill when a job owns the conversation. |
| D7 | Composer delivery mode | While a run is active, a `Steer │ Follow up` radiogroup chooses the mode. It defaults to **Steer**, which matches Pi's TUI where Enter steers. The primary button's label is the current mode, and Enter sends in that mode. Today Enter does nothing while streaming, so this is a deliberate behaviour change. |
| D8 | Assistant label | Rail header reads **Pi** with the gradient `π` node, as in the mockup. The `article` keeps `aria-label="Assistant message"` for assistive technology. |
| D9 | Jump to… ⌘K | A conversation switcher over Recent, Workspaces and section navigation. When Global Search is enabled, the last option is "Search messages for “…”", which opens Global Search with the query. It is not a general command palette. |
| D10 | Context meter | A single-colour bar: accent below 70%, amber at 70–90%, red above 90%. It shows unknown when `tokens` is `null`. There is no segment breakdown. |
| D11 | Mockups | Commit `3-detail-properties.html` as the reference. Do not commit mockups 1, 2, 4, 5 or `index.html`; they stay local until someone deletes them. |
| D12 | Sign out | Moves from `AuthShell`'s `account-bar` into the sidebar footer. The visible label and accessible name stay **Sign out**, not the mockup's "Log out". |

## 5. Design system port

### 5.1 Tokens

`styles/tokens.css` defines the Issues tokens as the canonical names:

```
--background #0b0d12   --surface #101319        --surface-subtle #0e1016
--surface-raised #151922 --surface-hover #1a1f2a --border #1f2430
--input-border #2a3140 --text #e8eaf0           --muted #8a93a6
--faint #7d8699 (P9)   --accent #7c8cff         --accent-subtle #7c8cff1f
--green #4cc38a        --amber #f0b45a          --red #f2777a
--violet #b48cff       --blue #5fa8ff           --mono ui-monospace,…
```

Base: Inter at 13px, `color-scheme: dark`.

During migration, `tokens.css` also maps the **legacy** `app.css` variables onto the new
palette, for example `--bg: var(--background)`, `--panel: var(--surface)`,
`--panel-raised: var(--surface-raised)`, `--accent: #7c8cff` and
`--danger: var(--red)`. Areas that have not migrated yet (Jobs, Search, dialogs) then
take on the new colours from P0. P9 deletes the legacy aliases.

P9 lightened `--faint` from Issues' `#5d6578` (3.2:1) to `#7d8699`, which keeps 4.5:1 on every
surface up to `--surface-hover`, because the axe scan flagged faint metadata text as a serious
contrast failure. Metadata on selected rows (`--accent-subtle`) switches to `--muted`.

Code colouring tokens (`--code-*`, `--diff-*`) stay, retuned to the new background.
Additions are green and removals are red, as in the mockup.

### 5.2 Shared primitives (P0)

| Primitive | File | Notes |
|---|---|---|
| `.btn`, `.btn.primary`, `.btn.ghost`, `.btn.danger`, `kbd`, `.pill`, `.card`, `.count` | `styles/base.css` | Ported from Issues `style.css`. Old `.primary-button`, `.secondary-button` and `.danger-button` stay as aliases until P9. |
| Icon sprite (`chat`, `clock`, `search`, `fork`, `rewind`, `image`, `chevron`, `pencil`, `stop`, `queue`, `plus`, `shield`, `panel`) | `components/ui/icons.tsx` | Inline SVG components with `aria-hidden`. Paths come from the mockup. |
| `StatusRing` | `components/ui/StatusRing.tsx` | Same approach as Issues `issueVisuals.tsx`. States are listed in §5.3. Respects `prefers-reduced-motion`, so there is no spin. |
| `Avatar`, `WorkspaceTile` | `components/ui/Avatar.tsx` | Initials on a stable hue. |
| Hue palette | `components/ui/hues.ts` | Port of Issues `projectIcons.ts` with red excluded. Hue is hashed from `userId`, `jobId` or `workspace.id`, never from the display name. |
| Formatters | `components/ui/format.ts` | `formatTokens` moves out of `ConversationHeader`. Also `formatCost`, `formatRelativeTime` (`now`, `5m`, `2h`, `Mon`, `Dec 8`), `formatClock` and `formatElapsed`. |

### 5.3 Status ring mapping

| Source state | Ring | Label |
|---|---|---|
| `closed` | grey filled check | Closed |
| `idle` (live) | green ring with dot | Idle |
| `streaming` | blue arc, spinning | Running |
| `aborting` | blue arc, spinning, amber | Stopping |
| `error` | red ring with `!` | Error |
| Any live state with a `scheduled-job` owner | violet clock ring | Scheduled run |
| Tool `pending` | dashed grey | Pending |
| Tool `running` | blue arc, spinning | Running |
| Tool `succeeded` | green filled check | Succeeded |
| Tool `failed` | red ring with `!` | Failed |
| Thinking | dashed grey | Thinking |

The ring never stands alone. It always sits next to a text label or has an `aria-label`.

## 6. Screen specification

### 6.1 Shell (`App.tsx`)

```
┌──────────── 232px ────────────┬──────────────────────── main ────────────────────────┐
│ AppSidebar                    │ TopBar (46px)                                          │
│                               ├──────────────────────────────┬────────── 300px ───────┤
│                               │ Section content               │ (conversation only)    │
│                               │                               │ ConversationProperties │
└───────────────────────────────┴──────────────────────────────┴────────────────────────┘
```

- `AppNavigation` (the icon rail) is deleted. Section navigation moves into the sidebar.
- `AuthShell` stops rendering `account-bar`. It passes `{ session, signOut }` to its
  children, and the sidebar footer renders them.
- Jobs and Search render inside the same shell, with the sidebar visible. Their own top
  bars use the same `TopBar` component, with a title and no conversation actions.

### 6.2 Sidebar (`AppSidebar.tsx`, new)

Top to bottom:

1. **Brand row.** The `W` mark, `chatwca`, and the user's avatar on the right.
2. **Jump to… ⌘K.** A button that opens the switcher (P7). Before P7 it is hidden.
3. **Section nav.** Conversations, Jobs (admin only, `.count` = number of job
   definitions), and Search (only when `search.mode === "optional"`). Each sets
   `aria-current="page"`.
4. **Recent.** Up to 12 conversations. Each row shows a status ring, the title (one
   line, ellipsis) and a second line `workspace · relative time`. The selected
   conversation uses the `accent-subtle` background and `aria-current="true"`. Clicking
   a row calls `client.openGeneratedConversation(workspaceId, id)`, which already
   switches workspace and opens or loads state. A `Show all in <workspace>` row at the
   end opens `WorkspaceConversationPicker` for the selected workspace.
5. **Workspaces.** Each row shows the colored initial tile, the name and a count. The
   count appears only once P6 supplies it. The section heading has a `+` button
   (`aria-label="Add workspace"`, admin only). Each row has a `⋯` popover with Info,
   Edit, Members and Remove, moved unchanged from `WorkspaceSidebar`. Unavailable and
   policy-blocked rows show a faint suffix (`Unavailable`, `Policy blocked`) with the
   existing titles. Selecting a row selects the workspace and shows its picker.
6. **Footer.** Connection dot (green when connected, amber pulse when reconnecting), then
   `username · role`, then **Sign out**.

The Recent and Workspaces sections share a single `.scroll` region, and the footer stays
pinned. The existing test "long conversation history scrolls without pushing the sidebar
footer below the viewport" covers this.

**Recent data source (P6 rollout).** Before P6, Recent shows the selected workspace's `history`
merged with every live projection in `chat.conversations`, which already includes
background workspaces. The list is de-duplicated by id and sorted by
`modifiedAt`/`lastActiveAt`. From P6 on, Recent comes from `history.recent`.

`WorkspaceSidebar.tsx` and `ConversationList.tsx` are deleted. The workspace dialog,
membership editor, menu-portal and removal logic move into `WorkspaceList.tsx` and keep
their behaviour.

### 6.3 Top bar (`TopBar.tsx`, new)

- **Left:** a breadcrumb `← <workspace> / <title>`. `←` and the workspace segment both
  return to the workspace picker (`selectConversation(null)`). The title segment
  truncates with an ellipsis.
- **Right**, for a conversation:
  - optional `Scheduled job · View run` pill
  - `New in <workspace>`
  - `Delete` (danger ghost)
  - `Close session`
  - the panel toggle (D3)

  Disabled states, titles and `Creating…`/`Closing…`/`Deleting…` labels carry over
  from `ConversationHeader`. Close and delete keep their existing `window.confirm` text.
- **≤720px:** `☰` (opens the sidebar drawer), the title with a status ring, the
  connection dot, and `⋮`, which opens a sheet. The sheet holds Rename, New, Close,
  Delete, View scheduled run, and then the properties cards. This replaces today's
  `mobile-app-bar` and `mobile-conversation-menu`. The `aria-label`s
  "Open workspaces and conversations" and "Open conversation actions" stay.

**Action logic.** Today `ConversationsPage` and `ConversationHeader` each implement the
create, close, delete and rename wiring and enablement, once for desktop and once for
mobile. P2 extracts this into a `useConversationActions(...)` hook. The hook returns
handlers plus `{ enabled, pending }` for each action, and the top bar, mobile sheet and
user page all consume it. The logic itself does not change.

### 6.4 Title block

- A 16px status ring, an `h1` at 19px/650 with letter-spacing −0.3px, and a pencil
  button (`aria-label="Edit conversation title"`, which keeps the existing name).
- The pencil swaps the `h1` for the existing inline title form: the same input id,
  `maxLength`, and Escape/Save/Cancel behaviour.
- **Subtitle** (mono, faint): `<cwd> · started by <first author> · <N> messages`.
  - For the user role `cwd` is not available, so the workspace name is used instead.
  - "Started by" is omitted when the first author is `unknown` or missing.
- The title block scrolls with the timeline and is not sticky.

### 6.5 Rail timeline (`MessageTimeline.tsx`, rewritten)

**Layout.** Each event is a grid of `52px time · 32px rail · content`. The log has a max
width of 820px, and a 1px rail line runs at `left: 67px`.

**Rail items.** A new pure function, `buildRailItems(messages, notices, queue, streaming)`
in `components/rail-items.ts`, flattens the normalized messages into an ordered list of
items:

| Item | Node | Content |
|---|---|---|
| `user` | 22px avatar (author hue) | Header `username`, plus Fork and Rewind ghost actions when `forkEligible`. Body shows text and images. |
| `assistant-text` | 22px `π` gradient tile | Header `Pi` on the first text segment of a run only; later segments in the same run are compact with no header. Body: Markdown and images. |
| `thinking` | 14px dashed ring | `Thinking`, italic and faint. Expands to the thought text. Collapsed by default, as today. |
| `tool` | 14px tool status ring | One line: `name`, `args summary` (mono, faint, ellipsis), and any `badges` (see below). A chevron expands it to show arguments and output. |
| `notice` | 14px icon node | Retry, compaction or runtime notice, placed at the same anchor as today. |
| `run-meta` | none | The metadata line (see "Run metadata" below). |
| `queued` | queue icon, gutter `queued` | Dashed row: author avatar, quoted text (or `N images`), and a `steering` or `follow-up` tag. |

- **Run.** A run is the sequence of assistant messages between two user messages, or
  between a user message and the end of the conversation.
- **Time gutter.** Only `user` items and a run's first `assistant-text` item show a time
  (`formatClock(timestamp)`). Other items leave it blank.
- **Tool args summary.** Chosen per tool:
  - `bash`: `command`
  - `read`, `write`, `edit`: `path`
  - `grep`/`find`: `pattern` with `path`
  - `conversation_search`: `query`
  - HTTP tools: the tool label
  - anything else: compact JSON truncated to 120 characters

  The summary is computed in `tool-summary.ts` and unit tested.
- **Tool badges.**
  - `edit` gets `+N −M`, from the line counts of the `edits[].oldText`/`newText` arguments
    (or the legacy single `oldText`/`newText`).
  - `write` gets `+N`.
  - A truncated result gets `truncated`.
  - There are no durations (§7.4).
- **Expanded tool body.** Arguments use `pre` only when the summary did not already show
  them in full. Output is a `pre.out`. When `isError` is set, the whole output is red;
  otherwise lines matching `/\b(error|failed|fatal)\b/i` are tinted red as a hint. The
  truncation note stays as it is today.
- **Run metadata.** Rendered after the last assistant message of a run once that run is
  no longer streaming, as one faint line. Example:
  `● Completed · 1,319 in · 147 out · 9,728 cached · $0.0159`.
  - Usage is **summed over all assistant messages in the run**.
  - The stop label comes from the final message. `tool-use` is never shown as a final
    state.
  - The dot is green for Completed, amber for Token limit or Aborted, and red for Error.
  - Errors still render the existing `.message-error` `role="alert"` block above the line.
- **Streaming.** The last assistant item gets a `Working…` header tag in blue and a
  blinking accent caret after the streamed text. Running tools spin. The caret respects
  `prefers-reduced-motion`.
- **Empty conversation.** Keep "Ready for a new prompt" and restyle it as a centered faint
  block on the rail.
- **Preserved behaviour.**
  - `role="log"` and `aria-live="polite"`.
  - Follow-output scrolling with the 96px threshold.
  - `data-entry-id` on the first rail item of each message, with `tabIndex=-1`.
  - `is-search-match` highlight (accent-subtle background with an accent left edge on
    the content column) and focus.
  - `NetworkBlockedNotices` and the search-message notice, which render as a strip above
    the log inside the timeline column.
  - Message elements keep `chat-message message-user` / `message-assistant` classes so
    existing structural tests still apply.

`ToolCallCard.tsx` → `ToolRow.tsx`, and `ThinkingBlock.tsx` → `ThinkingRow.tsx`. Both keep
native `<details>`/`<summary>` for keyboard and screen-reader support. `RunActivity.tsx`
no longer renders the queue (the rail does). It keeps notice rendering, restyled as rail
items.

`CodeBlock.tsx` and `MarkdownContent.tsx` keep their behaviour and get the mockup
styling: a bordered `surface-subtle` box with a header row (filename or language on the
left, `Copy` on the right), 12px mono at 1.65 line height, and diff lines coloured
green/red. Inline `code` uses `surface-hover` with a 4px radius.

### 6.6 Composer (`Composer.tsx`)

The composer sits inline under the timeline with the same left and right padding and
`max-width: 820px`. It uses a `surface-subtle` box with an `input-border`. On focus the
border turns accent with a 3px ring.

```
┌────────────────────────────────────────────────────────────────────────┐
│ [image previews]                                                        │
│ textarea (min 58px, auto-grow to 40vh)                                  │
│ [▧] [Steer│Follow up]          ↵ send · ⇧↵ newline   [■ Abort] [Steer ↵] │
└────────────────────────────────────────────────────────────────────────┘
```

| Status | Controls |
|---|---|
| `idle` | image, hint, primary `Send ↵` |
| `idle` + scheduled-job lock | image disabled, `Abort` (as today) |
| `streaming` | image, `Steer │ Follow up` radiogroup (`aria-label="Prompt delivery"`), hint, `Abort`, primary `<mode> ↵` |
| `aborting` | disabled `Stopping…` |

- The `queue-summary` strip above the composer is removed, because queued prompts are now
  on the rail. Its `role="status"` announcement moves to a visually hidden live region in
  the composer.
- The placeholder text, image ingestion (paste, drop and picker), preview reordering and
  removal, limits text, `id="conversation-composer"` and `aria-describedby` all stay the
  same.
- The `kbd` in the primary button is hidden under `(pointer: coarse)`, as in Issues.

### 6.7 Properties panel (`ConversationProperties.tsx`, new)

The panel is 300px wide with a left border and its own scroll, padded 20px 16px. It
renders three `.card`s built from a role-neutral `ConversationFacts` view model.
`conversationFacts(admin|user projection, workspace)` builds that model and is unit
tested.

**Properties**

| Row | Admin | User |
|---|---|---|
| Status | ring, then label, then elapsed while running (§7.4), e.g. `Running · 41s`. Shows a `View run` link if a job owns it. | same, but no link |
| Workspace | tile and name. Adds `Unavailable` or `Policy blocked` in amber when that applies. | tile and name |
| Model | `model.name ?? model.id`; the title attribute shows `provider/id` | same |
| Context | meter (D10) and legend `82.4k / 200k · 41%`. The title attribute keeps the existing full-precision text. | same |
| Participants | avatars and a comma-separated list of distinct user-message authors, in first-seen order. Job authors use a violet clock avatar. | same |

**Security**

| Row | Admin (from `ConversationState`) | User (from `UserConversationState`) |
|---|---|---|
| Profile | `Sandboxed` pill (green, shield) or `Unrestricted` pill (amber) | `Sandboxed` pill |
| Network | `Managed egress · <policy set label>` or `Isolated`. Shows `—` when unrestricted. | `Managed egress` / `Isolated` / `Unavailable` |
| HTTP tools | one pill per `effectiveHttpTools` name, or `None` | `Enabled` / `Disabled` (capability only; there are no names) |
| History | one pill per `effectiveConversationTools`, or `None` | `Enabled` / `Disabled` |
| Note | outside-sandbox disclosure when there are HTTP tools; `CONVERSATION_HISTORY_DISCLOSURE` when there are history tools | `USER_DISCLOSURES[...]` for each disclosure |

The card keeps an element with
`aria-label="Conversation security: <Sandboxed · Managed egress | …>"` so the
security-label assertions keep working.

**Usage**

- A 2×2 grid of stats: **Cost** (shown only if any message has `totalCost`, otherwise
  `—`), **Messages** (`messages.length` for a live conversation, `summary.messageCount`
  for a closed one), **Input tokens**, and **Output tokens**.
- Usage is summed client-side over the loaded active-branch messages (§7.2). The title
  attribute says "Totals for the loaded branch".
- Below the grid: `Created <date> · Updated <relative>`.

**Closed conversations** have no projection. The panel then shows Status, Workspace and
the summary's message count. The other rows show `—`, and the Usage card is replaced by
the existing "Conversation closed — select it again to reopen" empty state.

`ConversationHeader.tsx` is deleted. Its security badge, tools badges, context text,
status and `⋯` popover are all replaced by the top bar, title block and this panel.

### 6.8 Non-conversation states

- **No workspace selected:** the existing `welcome-panel` copy in an Issues-style
  centered `.welcome` card.
- **Workspace selected, no conversation:** `WorkspaceConversationPicker`, restyled as an
  Issues table with columns `status ring · title · messages · updated`, a sticky header,
  and a `New conversation` primary button in the top bar. The `workspace-picker-row`
  class stays.
- **Opening / closed / unavailable:** the existing `content-empty` messages, restyled.

### 6.9 User-role page (`UserConversationsPage.tsx`)

The user-role page is rebuilt on the same `AppSidebar` (with no Jobs entry, no `+`, and
no workspace `⋯`; Info opens the read-only text), `TopBar`, title block, rail timeline,
composer and properties panel. `ScopedUserSearch` moves into the top bar as a search
field when search is enabled.

The page keeps its existing role boundary: it consumes **only** user projections, with
no host paths, mounts or tool names. It also keeps its existing confirm texts, and its
`mutationLocked` handling via `useConversationActions`. Rename switches from
`window.prompt` to the inline title form.

## 7. Data gaps and resolutions

| Gap | Resolution | Server change |
|---|---|---|
| Recent across workspaces, workspace counts | `history.recent` command (§7.1); interim merge (§6.2) | **Yes** (P6) |
| Per-conversation usage totals | Client-side sum over loaded messages (§7.2) | No |
| Participants | Derived from `author` on user messages (§7.3) | No |
| Status duration | Derived from the last user message's `timestamp` (§7.4) | No |
| Tool durations, "Thought for Ns" | Deferred; not shown (§7.4) | Deferred |
| Segmented context meter | Single bar (D10) | No |
| Queued prompt Remove | Not shown (§7.5) | Deferred |
| Jump to… ⌘K | Client-side switcher (D9) | No |

### 7.1 `history.recent` (P6)

`history.list` requires a `workspaceId`, the client keeps a single `history` for the
selected workspace, and each socket has one `historyWorkspace` refresh subscription
(`auth/ws-protocol.ts`). Recent is an independent, cross-workspace read model:

- **Command.** `{ type: "history.recent", requestId, limit ≤ 50 }`.
- **Response.**
  - admin: `{ type: "history.recent", conversations: ConversationSummary[], counts: { workspaceId, conversations }[] }`
  - user: `{ type: "user.history.recent", conversations: UserConversationSummary[], counts }`

  The response covers only currently authorized, available workspaces, sorted by
  `modifiedAt` descending and limited to `limit`. Counts describe indexed rows, not
  the truncated result.
- **Implementation.** Query the SQLite `recent_conversations` cache with authorized
  workspace IDs before applying the limit. Each row stores `last_modified_at` from
  native writes (persisted messages, including job activity, title changes, or the
  creation of a durable fork). Viewing, reconnecting, partial tokens, and status
  changes never move a row. The index has no authority to open/delete sessions.
  Existing files are backfilled after listener startup, one workspace/file at a
  time, with bounded records and batches. Workspace relocation clears old rows;
  app deletes and rewinds remove the old entry at successful unlink.
- **Authorization.** Admission goes through the same command and projection path as
  `history.list` (`auth/history-commands.ts`), with per-workspace rechecks. Delivery uses
  a new `{ kind: "recent" }` audience (as built; `recipient` stays limited to ack/error),
  because the response is not scoped to one workspace. Each summary's projection must be
  rechecked before send.
- **Refresh.** A subscription refresh uses the same inexpensive index query,
  debounced to 500ms, after indexed writes/backfill, live status changes, or access
  changes. Recent requests have a separate read queue and never call `SessionHistory.list`.
- **Client state.** `recent: { conversations, counts } | null` resets on `access.changed`.
  Once available, the server order drives the sidebar; live state overlays status
  without changing rank. Recent/Jump can request a targeted conversation before
  loading the destination workspace history.
- **Tests.** Unit tests in the `auth-history-commands.test.ts` style: cross-workspace
  filtering, user projection shape, and loss of membership mid-request. Also an
  integration test for refresh fan-out.

If P6 slips, the interim Recent stays. The design does not depend on P6 landing.

### 7.2 Usage totals

The total is `conversationUsage(messages)`, which sums `inputTokens`, `outputTokens`,
`cacheReadTokens`, `cacheWriteTokens` and `totalCost` over assistant messages. This
covers the active branch the client holds. Branch history that has been forked away is
not included, and the label says so. No server change is needed.

### 7.3 Participants

`participants(messages)` returns the distinct `author`s of user messages, de-duplicated
by `userId` or `jobId`. Missing and `unknown` authors collapse into a single "Unknown
user". The admin projection's `author` is optional and transitional. When it is missing,
the label falls back to `authorLabel(undefined)`.

### 7.4 Durations

- **Status elapsed.** While `streaming` or `aborting`, the elapsed time is `now −` the
  timestamp of the last user message. A 1Hz ticker runs only while the panel is visible
  and the status is active. If the timestamp is missing, only `Running` is shown.
- **Tool and thinking durations.** `ToolCallBlock` and `ToolResultBlock` have no
  timestamps, and persisted sessions cannot reconstruct them reliably. They are not
  shown. A follow-up could add optional `startedAt`/`completedAt` to live tool events
  only; that change is outside this plan.

### 7.5 Queue removal

The protocol has `prompt.steer` and `prompt.followUp`, but no command to remove or reorder
a queued prompt. The "queue reorder" mentioned in `checkpoint.md` is actually image
reordering inside the composer. Queued rows render without a Remove button. Removal needs
a Pi SDK capability check and a new command; that is a separate follow-up.

## 8. CSS architecture

```
src/web/src/styles/
  tokens.css        Issues tokens + temporary legacy aliases (§5.1)
  base.css          reset, typography, .btn/.pill/.card/kbd/.count, focus ring, scrollbars
  shell.css         app grid, top bar, breadcrumb, panel layout, breakpoints
  sidebar.css       brand, jump, nav, recent rows, workspace rows, footer, popovers
  timeline.css      rail, events, nodes, tool/thinking rows, meta line, queued, notices
  markdown.css      prose, inline code, code blocks, diffs, images
  composer.css
  properties.css    cards, prop grid, meter, stats, pills
  tables.css        Issues table idioms (page intro, filter bar, data table, picker) — P8
  dialogs.css       Modal shell, form controls and field helpers, login card      — P8
  jobs.css          Jobs table columns, run history dialog, job form              — P8
  search.css        Global Search toolbar, index status, results table            — P8
  workspace-form.css Workspace dialog, membership editor, Workspace info          — P8
```

- Import order is fixed in `main.tsx`: tokens → base → shell → area files. During migration
  `app.css` (legacy) came last; P9 deleted it, and `tests/unit/web-styles.test.ts` checks that
  every `var()` resolves to a defined custom property.
- Breakpoints are 1050px and 720px only. The legacy 860/680/600/480/420 breakpoints are
  removed area by area.
- No CSS framework or preprocessor is added. The project uses plain CSS like Issues.

## 9. Delivery plan

Each task is one reviewable change. "Tests" lists the specs a task must update or add;
every task also runs `npm run typecheck`, `npm run test:unit` and
`npm run test:browser`.

### P0: Foundations (blocks everything else)

| ID | Task | Files | Done when |
|---|---|---|---|
| P0.1 | Create `styles/` with `tokens.css` (new tokens and legacy aliases) and `base.css`. Import them from `main.tsx`. | `styles/*`, `main.tsx`, `app.css` (remove its `:root` block) | The whole app renders in the new palette. `accessibility-layout-network.spec.ts:56` (composer border colour) is updated to the new value. |
| P0.2 | UI primitives: icons, `StatusRing`, `Avatar`/`WorkspaceTile`, `hues.ts`, `format.ts` | `components/ui/*` | Unit tests for the hue hash (stable, never red), `formatTokens`, `formatRelativeTime` and `formatElapsed`. |
| P0.3 | Commit mockup 3 (D11). Add `scripts/ui-screenshot.mjs`, which screenshots the dev server and the mockup at 1440×900, 1024×768 and 390×844 into `tmp/ui-shots/` (gitignored). | `docs/mockups/ui-refresh/3-detail-properties.html`, `scripts/` | The script runs locally. It is not part of CI. |

### P1: Shell and sidebar

| ID | Task | Files | Done when |
|---|---|---|---|
| P1.1 | `AuthShell` exposes `signOut` and drops `account-bar`. Add `AppShell` (sidebar plus main grid). Delete `AppNavigation`. | `App.tsx`, `AuthShell.tsx`, `AppShell.tsx`, `styles/shell.css` | Jobs and Search are reachable from sidebar nav. `auth-lifecycle.spec.ts` sign-out flows pass. |
| P1.2 | `AppSidebar`: brand, nav, interim Recent, footer | `AppSidebar.tsx`, `RecentConversations.tsx`, `styles/sidebar.css` | Selecting a Recent row in another workspace opens it via `openGeneratedConversation`. A new unit test covers the interim merge and sort. |
| P1.3 | `WorkspaceList`, extracted from `WorkspaceSidebar` (dialog, menu portal, members, remove). Delete `WorkspaceSidebar` and `ConversationList`. | `WorkspaceList.tsx` | `workspace-behavior`, `workspace-modal`, `workspace-sandbox` and `sidebar-layout` specs are updated and pass. Pixel budgets are rewritten for the new row heights (28px nav and workspace rows, 40px Recent rows). |
| P1.4 | `TopBar` and breadcrumb, plus the ≤720px drawer and `⋮` sheet shell | `TopBar.tsx` | Mobile drawer assertions in `accessibility-layout-network.spec.ts` pass. |

### P2: Conversation page and properties panel (after P1)

| ID | Task | Files | Done when |
|---|---|---|---|
| P2.1 | Extract `useConversationActions` from `ConversationsPage` and `ConversationHeader`, with no behaviour change. | `useConversationActions.ts`, `ConversationsPage.tsx` | The existing specs pass unchanged before any markup change. |
| P2.2 | Title block (status, `h1`, pencil and inline rename, subtitle) and top-bar actions. Delete `ConversationHeader`. | `ConversationTitle.tsx`, `TopBar.tsx` | `conversation-header.spec.ts` is rewritten against the title block and top bar. Rename, close, delete and the job-owned lock are all covered. |
| P2.3 | `conversationFacts`, `conversationUsage` and `participants` helpers | `conversation-facts.ts` | Unit tests cover the admin and user projections, a closed summary, a missing author, and cost present or absent. |
| P2.4 | `ConversationProperties` (three cards, meter, stats), the panel toggle with localStorage, and the ≤1050 drawer. The ≤720 sheet reuses the cards. | `ConversationProperties.tsx`, `ContextMeter.tsx`, `styles/properties.css` | `conversation-history.spec.ts` (history tools fact and disclosure) and the security-label assertions pass. A new spec covers toggle persistence across reloads. |

### P3: Rail timeline (after P0; can run in parallel with P1 and P2)

| ID | Task | Files | Done when |
|---|---|---|---|
| P3.1 | `buildRailItems`, `tool-summary.ts` and the edit/write diff badge | `rail-items.ts`, `tool-summary.ts` | Unit tests cover multi-message runs, an orphan tool result, notice anchoring, summed usage per run, the `tool-use` stop being hidden, the badge maths, and argument summaries per tool. |
| P3.2 | Rewrite `MessageTimeline` on rail items: `ToolRow`, `ThinkingRow`, notices, queued rows, meta line, streaming caret | `MessageTimeline.tsx`, `ToolRow.tsx`, `ThinkingRow.tsx`, `RunActivity.tsx`, `styles/timeline.css` | `streaming-rich-messages`, `fork-reconnect`, `conversation-lifecycle` and `global-search` (search-match focus) specs pass. Locators for `details.tool-call-card` and `details.thinking-block` are updated. |
| P3.3 | Restyle `MarkdownContent` and `CodeBlock` | `styles/markdown.css` | `code-copy.spec.ts` passes. |

### P4: Composer (after P0; can run in parallel)

| ID | Task | Files | Done when |
|---|---|---|---|
| P4.1 | Composer layout, mode radiogroup, Enter-sends-in-mode (D7), and removal of `queue-summary` | `Composer.tsx`, `styles/composer.css` | Unit tests for `isComposerSubmitKey` and mode selection. `composer-layout`, `composer-performance`, `image-behavior` and `auth-lifecycle` (steer and follow-up) are updated; follow-up now selects the radio, then sends. |

### P5: User-role page (after P1–P4)

| ID | Task | Files | Done when |
|---|---|---|---|
| P5.1 | Rebuild `UserConversationsPage` on the shared shell and components, with user facts in the panel and `ScopedUserSearch` in the top bar | `UserConversationsPage.tsx` | `auth-lifecycle.spec.ts` user flows pass, including the mobile viewport test. A new assertion confirms no host path or tool name appears in the user DOM. |

### P6: Cross-workspace Recent (server; independent, can start any time)

| ID | Task | Files | Done when |
|---|---|---|---|
| P6.1 | `history.recent` command and responses in `shared/protocol.ts`, plus auth admission, projection and recipient delivery | `shared/protocol.ts`, `server/auth/history-commands.ts`, `server/auth/composition.ts`, `server/session-history.ts` | Unit tests for authorization filtering and user projection. |
| P6.2 | Push refresh on affected workspaces and status changes, debounced | `server/auth/ws-protocol.ts` | An integration test shows two sockets with different memberships receiving the correct lists. |
| P6.3 | Client state and reducer, then switch Recent and workspace counts to the new data | `api/state.ts`, `api/client.ts`, `RecentConversations.tsx`, `WorkspaceList.tsx` | Reducer unit tests, including reset on `access.changed`. |

### P7: Jump to… ⌘K (after P1; better after P6)

| ID | Task | Files | Done when |
|---|---|---|---|
| P7.1 | `JumpSwitcher`: a modal listbox with fuzzy matching over Recent titles, workspaces and sections, plus "Search messages…" when search is enabled. Opened by `⌘K`/`Ctrl+K` and the sidebar button. | `JumpSwitcher.tsx`, `Modal.tsx` | A new browser spec covers keyboard-only open, filter, Enter to open, and Escape restoring focus. |

### P8: Secondary surfaces (after P0; can run in parallel with P2–P7)

| ID | Task | Done when |
|---|---|---|
| P8.1 | Jobs: `JobsTable` with Issues table idioms (sticky header, status ring for last run, compact rows); restyle `RunHistoryDialog` | `jobs.spec.ts` passes |
| P8.2 | Global Search: results as an Issues table, excerpts with mark highlighting | `global-search.spec.ts` and `search-rerank-api.spec.ts` pass |
| P8.3 | `Modal`, `WorkspaceForm`, `JobForm` and `MembershipEditor` on base controls and `dialogs.css` | `workspace-modal.spec.ts` passes |
| P8.4 | Login page as an Issues login card | `auth-lifecycle.spec.ts` login flows pass |
| P8.5 | `WorkspaceConversationPicker` table (§6.8) | the `workspace-picker-row` specs pass |

### P9: Cleanup and verification

| ID | Task | Done when |
|---|---|---|
| P9.1 | Delete `app.css` and the legacy token aliases and button aliases | `rg "app.css\|--panel-raised\|primary-button" src/web` is empty |
| P9.2 | Visual comparison against the mockup at three viewports. Do an a11y pass: axe scan on the conversation, jobs and search pages; keyboard walk through the sidebar, top bar, timeline, composer and panel. | Screenshots are attached to the PR. The axe scan has no serious or critical issues. |
| P9.3 | Full `npm run test:release-gates` | Green |

### Dependency graph

```
P0 ─┬─ P1 ─┬─ P2 ─┐
    │      └─ P7  │
    ├─ P3 ────────┼─ P5 ─ P9
    ├─ P4 ────────┘
    └─ P8 ───────────────┘
P6 (server) ──── P6.3 ─→ P1.2 data swap, P7
```

## 10. Testing strategy

- **Accessible names that must not change:**
  - "Open workspaces and conversations"
  - "Open conversation actions"
  - "Edit conversation title"
  - "Fork conversation from this message"
  - "Rewind conversation to this message"
  - "Attach images"
  - "Steer", "Follow up", "Abort", "Sign out"
  - "Conversation messages" (log)
  - "Message" (composer label)
  - `Conversation security: …`
  - `Workspace actions for <name>`, `Edit workspace <name>`, `Remove workspace <name>`,
    `Workspace info <name>`
- **Classes kept for structural tests:** `chat-message`, `message-user`,
  `message-assistant`, `message-heading`, `message-timeline`, `composer`,
  `conversation-content`, `workspace-picker-row`, `is-search-match`, `code-block`,
  `message-markdown`. Every other class-based locator listed by
  `rg -o 'locator\("\.[^"]+' tests/browser` is migrated in the task that changes its
  markup.
- **Pixel budgets.** Layout specs that assert heights (`sidebar-layout`,
  `composer-layout`, `conversation-header`, `auth-lifecycle`) are rewritten to the new
  budgets: 46px top bar, 28px nav and workspace rows, 40px Recent rows, and a composer of
  at most 120px with an empty draft. The intent stays the same: compact chrome, with the
  timeline getting most of the height.
- **New unit tests:** the pure helpers (`rail-items`, `tool-summary`,
  `conversation-facts`, `format`, `hues`, interim Recent merge, and the `history.recent`
  reducer).
- **Visual check:** `scripts/ui-screenshot.mjs` (P0.3), compared by eye against the
  mockup. It is deliberately not a pixel-diff gate.

## 11. Risks

| Risk | Mitigation |
|---|---|
| The `app.css` rewrite regresses pages nobody looks at. | The token aliases make unmigrated areas recolour safely. Each area has an owning phase, and P9 deletes the file only when nothing references it. |
| `ConversationsPage` (886 lines) is hard to change safely. | P2.1 extracts actions with no markup change, and the existing specs run green before any restyle. |
| Enter-to-steer surprises users mid-run. | The mode toggle is visible, the hint text names the mode, and this matches Pi's TUI. Follow-up is one click away. |
| A cross-workspace listing leaks foreign workspaces. | The listing uses the same admission and projection path as `history.list`, adds per-summary rechecks, and has membership-loss tests (P6.1, P6.2). |
| `SessionManager.list` cost across many workspaces. | Reuse the per-workspace index cache, debounce pushes, and cap `limit` at 50. |
| The panel squeezes the timeline on laptops. | It becomes a drawer at 1050px or below, and the toggle is persisted. |

## 12. Follow-ups (out of scope)

- Tool and thinking durations (optional timestamps on live tool events).
- Removing queued prompts (Pi SDK capability plus a new command).
- Server-side per-conversation usage totals, including forked-away branches.
- A context-usage breakdown for the segmented meter.
- A board view (mockup 5).
