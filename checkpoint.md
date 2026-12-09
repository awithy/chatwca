# UI refresh checkpoint: P0–P9 DONE (UI refresh complete)

Hand-off for implementation sessions. Planning was completed on 2026-12-08. P0 (foundations),
P1 (shell and sidebar), P2 (conversation page and properties panel), P3 (rail timeline), P4
(composer), P5 (user-role page) and P6 (cross-workspace Recent) were completed on 2026-12-08, and P7
(Jump to… ⌘K), P8 (secondary surfaces) and P9 (cleanup and verification) on 2026-12-09.

> The earlier auth/RBAC release checkpoint is preserved in git. Recover it with
> `git log -- checkpoint.md` and `git show <commit>:checkpoint.md`. That work is separate
> from this one.

## Where things are

- **Design doc (source of truth):** [`docs/ui-refresh-design.md`](docs/ui-refresh-design.md).
  It holds the decisions (§4), the screen spec (§6), the data gaps (§7), the CSS layout
  (§8), the task list (§9) and the tests (§10).
- **Reference mockup (committed):**
  [`docs/mockups/ui-refresh/3-detail-properties.html`](docs/mockups/ui-refresh/3-detail-properties.html).
  Mockups 1, 2, 4, 5 and `index.html` are intentionally left uncommitted (D11).
- **Visual base:** the Issues app at `~/projects/issues/web/src/` (`style.css`,
  `issueTable.css`, `issueDetail.css`, `issueVisuals.tsx`, `projectIcons.ts`,
  `AppSidebar.tsx`).

## Decisions (all accepted)

These are the recommendations in design doc §4, all accepted by the user:

- **D1 scope.** The shell, conversation screen, properties panel, composer and user-role
  page are fully redesigned. Jobs, Search, dialogs and login are reskinned through tokens
  first and fully restyled in P8.
- **D2 breakpoints.** Issues' breakpoints, 1050px and 720px. At 1050px or below, the
  panel becomes a drawer. At 720px or below, the sidebar is off-canvas and the panel
  moves into the `⋮` sheet.
- **D3 panel.** Collapsible, stored in `localStorage["chatwca.ui.propertiesPanel"]`.
- **D4 CSS.** Per-area files under `src/web/src/styles/`. Legacy variable aliases are
  used during migration, and `app.css` is deleted in P9.
- **D5 tests.** Keep accessible names stable and update class locators in the same task
  as the markup they cover.
- **D6 actions.** The top bar holds New, Delete, Close session and the panel toggle.
  Rename moves to a title pencil. Fork and Rewind show on hover or focus.
- **D7 composer.** A `Steer | Follow up` radiogroup, defaulting to Steer. Enter sends in
  the selected mode. This is a deliberate change.
- **D8.** The assistant is shown as "Pi" with a `π` node.
- **D9.** ⌘K is a conversation switcher, not a general command palette.
- **D10.** The context meter is a single colour bar.
- **D11.** Commit mockup 3 only.
- **D12.** Sign out moves to the sidebar footer and keeps the label "Sign out".

## Key findings from planning

- Recent across workspaces uses the server command `history.recent` (P6, done). Before its
  first response arrives, Recent falls back to the selected workspace's history merged with live
  projections from all workspaces.
- There are no tool or thinking durations, because tool blocks have no timestamps. Status
  elapsed time is counted from the last user message's timestamp.
- There is no command to remove a queued prompt, so queued rows have no Remove button.
- Usage totals and participants are derived on the client from the loaded messages.

## Done

### P0: Foundations (2026-12-08)

- **P0.1** `src/web/src/styles/tokens.css` holds the Issues tokens plus the legacy aliases
  (the only file allowed colour literals), and `styles/base.css` holds the reset, focus outline,
  `.btn` (`primary`/`ghost`/`danger`), `kbd`, `.pill` (`safe`/`warn`), `.card`, `.count`,
  `.visually-hidden`, `svg.icon`, `.status-ring` (`.is-spinning`), `.avatar`, `.workspace-tile`
  and the reduced-motion rules. `main.tsx` imports tokens → base → `app.css`; `app.css` lost its
  `:root` block and global reset.
  - Body text is 13px, but the root font size stays 16px, so legacy `rem` sizing is unchanged.
  - Extra tokens beyond §5.1: `--on-accent`, `--accent-hover`, `--green-subtle`,
    `--amber-subtle`, `--red-subtle`, `--red-border`, `--focus-ring` (translucent, for field
    rings), `--focus-outline` (opaque accent, for keyboard outlines), `--pi-gradient-*`,
    `--font-sans`.
  - Legacy `--subtle` maps to `--muted`, not `--faint`, so unmigrated text stays AA. `--faint`
    (3.2:1) is for secondary metadata only.
  - Contrast trade-off: control borders now use Issues' `--input-border`, which is below 3:1. The
    old border contrast assertion was dropped; text, accent, status colours and the focus outline
    are still asserted in `tests/unit/web-styles.test.ts`, which now reads every stylesheet and
    forbids colour literals outside `tokens.css`.
  - `accessibility-layout-network.spec.ts` asserts the new composer focus border
    (`rgb(124, 140, 255)`) and body background (`rgb(11, 13, 18)`).
- **P0.2** `src/web/src/components/ui/`: `icons.tsx` (`<Icon name>` with `IconName`),
  `StatusRing.tsx` (`StatusRing`, `RingState`, `conversationRingState`, `toolRingState`,
  `ringLabel`), `Avatar.tsx` (`Avatar`, `WorkspaceTile`), `hues.ts` (`hues`, `stableHue`,
  `authorHueKey`, `initials`) and `format.ts` (`formatTokens`, `formatCost`,
  `formatRelativeTime`, `formatClock`, `formatElapsed`). `ConversationHeader` imports
  `formatTokens` from there. Tests: `tests/unit/web-ui-{format,hues,primitives}.test.ts`.
  `.tsx` files need `import * as React` because vitest compiles JSX with the classic runtime.
- **P0.3** `scripts/ui-screenshot.mjs` captures the mockup and the app at 1440×900, 1024×768 and
  390×844 into `tmp/ui-shots/` (`/tmp/` and `/.scratchpad/` are gitignored). Options: `--url`,
  `--only mockup|app`, `--path`, `--storage-state`, `--wait`. The Vite dev server runs on port 5391
  (`strictPort`), which is the script's default. To shoot against the browser fixture server: build the web
  app, run `tests/browser/fixture-server.ts` with `CHATWCA_BROWSER_CONTROL_DIR` and
  `CHATWCA_AUTH_BROWSER_CONTROL_DIR` set, log in as `admin`/`test-password` via
  `POST /api/auth/login` (with an `Origin` header) to save a storage state, then pass
  `--url http://127.0.0.1:28787/ --storage-state <file>`.

### P1: Shell and sidebar (2026-12-08)

- **Shell.** `AppShell.tsx` renders `.shell` (232px sidebar, 190px at ≤1050px, off-canvas drawer at ≤720px) and
  provides `useShell()` → `{ sidebarOpen, openSidebar(trigger), closeSidebar }`. The drawer's open state is
  controlled from `App.tsx`, so sidebar row handlers can close it. Escape and the `.shell-backdrop` ("Close
  workspaces and conversations") close it and return focus to the trigger. `AppNavigation` is deleted.
- **Shared admin state.** `useConversationController(client, chat)` (in `App.tsx`) owns what the sidebar and the
  conversation page share: the single exclusive `pendingAction`/`runExclusive`, `loadingConversationId`,
  `conversationError`, `changeWorkspace`, `selectConversation(summary)`, `openConversation(workspaceId, summary)`
  (same workspace → `selectConversation`; other workspace → `client.openGeneratedConversation`) and workspace
  create/update/remove. `ConversationsPage` takes it as a `controller` prop. P2.1's
  `useConversationActions` should build on this rather than re-create the pending-action lock.
- **Sidebar.** `AppSidebar.tsx` (brand + avatar, `nav[aria-label="Application sections"]` with Conversations,
  Jobs + `aria-hidden` count, Search; one `.sidebar-scroll`; footer with a `role="status"` connection dot whose
  visually hidden text is "Connected"/"Connecting…"/"Reconnecting…", `username · role`, Sign out). The nav label
  is **Search** (was "Global Search"); the page h1 stays "Global Search". The Jump to… button is not rendered yet (P7).
- **Recent.** `recent-conversations.ts` `mergeRecentConversations(history, live, limit = 12)` (interim merge,
  unit tested) and `summaryFromProjection` (now also used for `ConversationsPage`'s selected-summary fallback).
  `RecentConversations.tsx` rows are `button.recent-row` with accessible name = title (`aria-labelledby`) and
  description = `status · workspace · relative time`, so workspace-name locators don't hit them. P6.3 swaps the
  data source.
- **Workspaces.** `WorkspaceList.tsx` replaces `WorkspaceSidebar.tsx` (dialog, menu portal, info region, removal,
  MRU order and all exported helpers moved unchanged). `+` is `aria-label="Add workspace"`, which is also the
  dialog submit's name: Playwright does not exclude the inert page, so specs scope submit clicks to the dialog.
  Rows keep a visually hidden path so their accessible name stays `<name> <path>`; the path is also the row title.
  The Workspace info region still renders inline in the sidebar (P8.3 can move it into a modal).
  `ConversationList.tsx` is deleted; the selected workspace's list is the main-area picker plus Recent.
- **Top bar.** `TopBar.tsx`: 46px, breadcrumb (`← <workspace> / <title>`; "Back to <workspace>"), right-hand
  `actions`, and at ≤720px `☰`, title + status ring + `mobileDetail` (the `Conversation security: …` line), a
  connection dot and an optional `⋮` `sheet` (`section[aria-label="Conversation actions"]`, controlled open state,
  Escape/backdrop close, focus returns to `⋮`). Jobs and Search render `TopBar` inside `.section-page`; their own
  mobile app bars/drawers ("Open application navigation", "Mobile application sections") are gone. The picker's
  **New conversation** button moved into the top bar (exact name "New conversation"; the old sidebar
  "New conversation in <workspace>" button is gone). `ConversationHeader` still renders under the top bar on
  desktop until P2.2; the ⋮ sheet holds the old mobile menu contents.
- **Auth.** `AuthShell` children receive `{ session, signOut }`; `account-bar` is gone. The user-role page shows
  an interim `footer.user-account` (`username · role`, Sign out) in `.user-sidebar` until P5.
- **Picker.** A policy-blocked workspace shows `.workspace-picker-notice` ("History and Workspace Info remain
  available. New, Open, Fork, and Rewind are disabled."), previously in the sidebar list.
- **CSS.** `styles/shell.css` and `styles/sidebar.css` (imported after `base.css`). The legacy rules for the old
  rail, sidebar, conversation list, mobile bars and account bar were removed from `app.css` with
  `scripts/prune-css.py <file> <selector-regex>…`, which drops matching selectors (and emptied rules and `@media`
  blocks). Use it again when migrating later areas. `--sidebar-width`, `--account-bar-height` and the
  `--navigation-*` aliases are gone.
- **Tests.** Unit: `web-recent-conversations` (new), `web-conversation-list` (now `RecentConversations`),
  `web-workspace-ui` (now `WorkspaceList`). Browser helpers: `workspaceRow(page, name)` (exact-name sidebar row),
  `appSection(page, name)`, `openSidebarIfCollapsed(page)`; `createConversation` clicks the top bar's
  "New conversation". `sidebar-layout.spec.ts` is rewritten for 28px nav/workspace rows, 40px Recent rows and the
  pinned footer; the 800px "compact desktop drawer" test now asserts the always-visible 190px sidebar. 89 passed,
  2 skipped (the optional-history pair, as before).

### P2: Conversation page and properties panel (2026-12-08)

- **P2.1 actions.** `useConversationActions.ts` (`useConversationActions({ client, controller, connected, workspace,
  workspaceUnavailable, summary, conversation, onNavigate })`) owns create, rename, close, delete (`remove`),
  fork/rewind (`branch`), abort and prompt, each with `{ enabled, pending, run }`. It builds on the P1 controller's
  `runExclusive` lock; confirm texts are unchanged. It is admin-only for now; P5 should generalise its input (the
  user page has `mutationLocked` instead of `owner`). Enablement is unified: create/close/delete now also wait for
  the opening conversation on mobile.
- **P2.2 title block and top bar.** `ConversationTitle.tsx`: 16px ring in `span.title-status` (visually hidden
  status label, "Opening" while loading — **`.title-status` replaces `.header-status` in every spec**), `h1`
  (single-line ellipsis), pencil `Edit conversation title`, the inline form (same `conversation-title-input` id and
  "Conversation title" label; Escape cancels and focus returns to the pencil), and `p.conversation-subtitle`
  (`conversationSubtitle(facts)`; `createConversation` now checks the path there). The title block is passed to
  `MessageTimeline` as a new `header` prop and renders inside the `.message-timeline` scroll container, so
  **`role="log"` moved to the inner `.message-list`** (P3 should keep a scroll wrapper around the log). For opening
  and closed conversations it renders above `.content-empty` in `.conversation-placeholder`. Top bar actions:
  `Scheduled job · View run` (`.pill.job-pill`), `New in <workspace>` (`.btn-label` truncates), `Delete`
  (`.btn.danger`), `Close session`, and the panel toggle. The `⋮` sheet keeps New conversation / Rename (mobile title
  form) / **Close session** (was "Close") / Delete / View scheduled run, then the properties cards.
  `ConversationHeader.tsx` and its unit test are deleted; the legacy header, popover, badge and mobile-facts rules
  were pruned from `app.css`, and the unused `--sandbox-badge-*`/`--unrestricted-badge-*` aliases from `tokens.css`.
- **P2.3 facts.** `conversation-facts.ts`: `conversationFacts({ role: "admin" | "user", conversation, summary,
  workspace, config?, workspaceUnavailable? })` → `ConversationFacts` (status ring/label/active/since/job, workspace
  issue, `location` = cwd or workspace name for users, `startedBy`, model, context, participants, security with
  `ToolGrant` names vs capability, usage, messageCount, created/updated), plus `conversationUsage`, `participants`,
  `conversationStatusLabel`, `HTTP_TOOLS_DISCLOSURE`. `USER_DISCLOSURES` moved to `user-disclosures.ts`
  (re-exported from `UserConversationsPage`). Tests: `tests/unit/web-conversation-facts.test.ts`.
- **P2.4 panel.** `ConversationProperties.tsx` renders the three cards as a fragment (Properties, Security with
  `aria-label="Conversation security: …"` on `section.security-card`, Usage; closed → Messages row, `—` security
  rows and the closed notice; 1 Hz elapsed ticker while active; `View run` button when a job owns it).
  `ContextMeter.tsx` (`role="meter"`, accent/`is-warn`/`is-danger`; its local `formatContextTokens` keeps one decimal
  below 100k, unlike `formatTokens`). `PropertiesPanel.tsx`: `usePropertiesPanel(conversationId)` →
  `{ mode: docked|drawer|sheet, open, toggle, close, toggleRef }` with `localStorage["chatwca.ui.propertiesPanel"]`
  (`open`/`closed`, docked mode only), `useMediaQuery`, `PropertiesPanelToggle` ("Toggle conversation details",
  `aria-expanded`), and `PropertiesPanel` (`aside#conversation-properties` "Conversation details"; at ≤1050px an
  `is-drawer` overlay with a "Close conversation details" backdrop and Escape; not rendered at ≤720px).
  Tests: `tests/unit/web-conversation-properties.test.ts`.
- **CSS.** New `styles/conversation.css` (layout grid with the 300px panel, drawer, title block, top-bar action
  bits, ⋮ sheet) and `styles/properties.css` (card internals), imported after `sidebar.css`. `.crumb-link` now
  shrinks so long workspace names cannot push the top-bar actions off screen.
- **Browser specs.** `conversation-header.spec.ts` is rewritten (top bar at 1280/900/800, keyboard rename, breadcrumb
  back, active-run restrictions with `Running · Ns`, and a new panel spec: facts, toggle persistence across reload,
  the 1024px drawer with Escape/backdrop). `openConversationActions` now only opens the sheet at ≤720px. Security
  assertions use `.security-card` (aria-label) and `.prop-http-tools`/`.prop-history-tools`. The optional-history
  pair in `conversation-history.spec.ts` was updated and passes with `CHATWCA_BROWSER_HISTORY_MODE=optional`.
  Full run: 90 passed, 2 skipped. Sub-agents wrote `ConversationProperties`, `ContextMeter`, `properties.css` and
  both new unit test files; the lead wrote the rest and reviewed theirs.

### P3: Rail timeline (2026-12-08)

- **P3.1 rail items.** `rail-items.ts`: `buildRailItems(messages, notices, queue, streaming)` → `RailItem[]`
  (`user`, `assistant-text`, `thinking`, `tool`, `error`, `run-meta`, `notice`, `working`, `queued`);
  `groupRailItems(items)` → message groups (one `article` per message) and standalone items; `runStop(stopReason)`
  (label + tone; `tool-use`/missing → `null`); `sumUsage(messages)`. Contiguous text/image blocks form one
  `assistant-text` segment; only a run's first segment has `header` (Pi + gutter time). `run-meta` is owned by the
  run's last assistant message (so a linked-result-only final message becomes visible), summed over the run, and
  omitted for the streaming run. Two additions beyond §6.5: an `error` item per message error (rendered above the
  meta line) and a `working` item ("Pi Working…" row with a caret) when the streaming run has no text yet.
  `tool-summary.ts`: `toolArgsSummary(name, args)` → `{ text, complete }`, `toolBadges(call, result)`,
  `lineCount`, `outputLines`, `compactJson`. HTTP tools have no label on the client, so they fall back to a
  `query` string or compact JSON like any other tool. Tests: `web-rail-items` (29) and `web-tool-summary` (37).
- **P3.2 timeline.** `MessageTimeline.tsx` renders `.rail-log` (`role="log"`, still `.message-list`) of
  `.rail-event` rows (`.rail-time` · `.rail-node` · `.rail-content`) inside `article.chat-message.message-<role>`
  (`data-entry-id`, `tabIndex=-1`, assistant articles `aria-label="Assistant message"`, `is-streaming` when the caret
  is in it). The gutter uses `formatClock` (24h). Fork/Rewind (same classes and names, now with icons) appear on
  hover/focus-within, always under `(hover: none)`. `ToolRow.tsx` (replaces `ToolCallCard`; keeps
  `details.tool-call-card.tool-status-*`, its aria-label and `.tool-card-body`; `pre.tool-arguments` only when the
  summary is incomplete; `pre.tool-output` with `.out-line.is-bad` tinting) and `ThinkingRow.tsx` (replaces
  `ThinkingBlock`; keeps `details.thinking-block`/`.thinking-content`). `RunActivity.tsx` now only exports notice
  helpers (`noticeLabel`, `retryDetails`, `noticeMark`, `noticeVariant`); notices render as
  `.rail-event.run-notice.notice-<kind>.notice-<variant>` rows. Queued prompts are `.rail-queued` rows with an
  avatar, a visible `.queued-author` (**auth-lifecycle now asserts `.rail-queued .queued-author`**, was
  `.notice-queue small`), the quoted text and a `steering`/`follow-up` tag (visually hidden "Steering prompt
  queued"/"Follow-up prompt queued"). The run metadata line is `footer.message-run-metadata` "Run metadata":
  `● Completed · N in · N out · N cached · $x` with full precision in its title. The title block and the log share
  an 820px centred column in a `.message-timeline` padded `0 28px` (12px at ≤720px, where the time gutter
  collapses). `styles/timeline.css` is new; the legacy message, tool, thinking, run-activity, notice and
  timeline-empty rules and the `pulse-cursor`/`tool-pulse` keyframes were pruned from `app.css`.
- **P3.3 markdown.** `styles/markdown.css` holds the global `code`/`pre`/`samp`, token and diff colours (pruned
  from `app.css`) and the restyled prose, tables, lists, blockquotes and code blocks. `CodeBlock.tsx` shows the
  language (`.code-block-language`) in the header and splits `diff`/`patch` blocks into `.diff-line.diff-add|del|hunk`
  spans (copied text unchanged); exports `codeLanguage` and `DiffLines`. Test: `web-code-block`.
- **Tests.** `web-rich-messages` was rewritten for the rail (run totals, one Pi header per run, notices, queue,
  streaming caret and Working row); `web-authors` checks queued authors through `MessageTimeline`;
  `web-styles` now checks bounded `pre` in `markdown.css` and tool output in `timeline.css`. Browser: 90 passed,
  2 skipped. Sub-agents wrote `tool-summary.ts`, the CodeBlock/markdown restyle and the three new unit test files;
  the lead wrote `rail-items.ts`, the timeline components, `timeline.css` and reviewed theirs.

### P4: Composer (2026-12-08)

- **P4.1 helpers.** `chat-interactions.ts` adds `DeliveryMode` (`steer`/`followUp`), `DEFAULT_DELIVERY_MODE`
  (`steer`), `DELIVERY_MODES`, `composerPromptAction(status, mode)` (idle → submit, streaming → mode, otherwise
  `null`), `promptActionLabel`, `promptActionPendingLabel` ("Sending…"/"Steering…"/"Queueing…"),
  `deliveryModeLabel`, `nextDeliveryMode(mode, key)` (wrapping arrows, Home/End), `composerHint(action)` →
  `{ visible: "↵ steer · ⇧↵ newline", spoken: "Enter to steer the current run · …" }` and
  `queueAnnouncement(queue)` ("1 follow-up prompt queued", "2 steering and 1 follow-up prompts queued").
- **P4.1 composer.** `Composer.tsx` keeps `.composer-region > .composer` (the `queue-summary` strip is gone) and the
  textarea's id, label, `rows=2`, placeholder and `aria-describedby`. `.composer-bar` holds the icon-only
  `.btn.ghost.attach-image-button` ("Attach images"; shows "Preparing…" while processing), while streaming a
  `div.delivery-mode[role=radiogroup]` "Prompt delivery" of two `button[role=radio]` ("Steer", "Follow up";
  roving tabindex, arrow keys), `#composer-hint` (aria-hidden symbols plus visually hidden spoken text),
  `.btn.composer-abort` (streaming, or idle + scheduled-job lock; disabled "Stopping…" while aborting) and
  `.btn.primary.composer-submit` named by the action ("Send"/"Steer"/"Follow up", `<kbd>↵</kbd>` aria-hidden, hidden
  under `(pointer: coarse)` by `base.css`). Enter sends in the current action, so **Enter now steers while
  streaming** (D7). The mode is per composer mount (per conversation, since `DraftComposer` is keyed) and is not
  reset between runs. A visually hidden `role="status"` in `.composer` announces the queue.
- **CSS.** New `styles/composer.css` (imported after `markdown.css`): the region pads `0 28px 16px` (`0 12px 12px` at
  ≤720px) and the box is `max-width: 820px; margin: 0 auto`, so it lines up with the rail column. The textarea uses
  `field-sizing: content` (58px min, 40vh max, no resize handle). At ≤720px the hint text is hidden but its span stays
  as the flex spacer. The legacy composer, image preview, drop overlay and queue-summary rules were pruned from
  `app.css`; `.secondary-button`/`.danger-button` stay for Jobs until P8.
- **Fix.** `ConversationTitle` now returns focus to the pencil from an effect once the rename lock clears (the
  pencil is disabled while pending, so the old `requestAnimationFrame` focus was flaky in
  `conversation-header.spec.ts`).
- **Tests.** Unit: `web-chat-interactions` (new helpers) and `web-composer` (new; static renders for idle, streaming,
  queue announcement, job lock, aborting and error). Browser: `composer-layout` (composer ≤120px; radios and mode
  button sizing; a new spec for Enter-steers-by-default, radio click and arrow keys, then Enter queues a follow-up),
  `accessibility-layout-network` (selects the radio, then clicks "Follow up"; asserts `.composer [role=status]`) and
  `auth-lifecycle` (Alice selects the "Follow up" radio first). **Specs that follow up must click the radio, then
  the "Follow up" button**; `getByRole("button", { name: "Steer" })` is the primary button. Full run: 91 passed,
  2 skipped. Sub-agents wrote the unit tests and the browser spec updates; the lead wrote the helpers, the
  component and the CSS and reviewed theirs.

### P5: User-role page (2026-12-08)

- **Shared chrome.** `ConversationChrome.tsx` (new) holds what both conversation pages render:
  `ConversationTopBarActions` (job pill, `New in <workspace>`, Delete, Close session, panel toggle; optional `leading`
  slot and `closeTitle`), `useConversationSheet({ facts, actions, leading?, onOpenJobRun? })` → the `⋮` `TopBarSheet`
  (mobile rename form, actions, property cards) and `ConversationView` (alert, opening/closed placeholders, the
  `conversation-layout` with the properties panel; the live conversation is its `children`). `ConversationsPage` now
  uses them; its markup is unchanged.
- **Generalised actions.** `useConversationController.ts` exports `useConversationActionLock()` (the exclusive
  `pendingAction`/`runExclusive`, `loadingConversationId`, `conversationError`) and the `ConversationActionLock`
  type; `useConversationController` builds on it. `useConversationActions` takes a role union (`{ role: "admin",
  workspace/summary/conversation: admin types }` or `{ role: "user", …: UserWorkspaceSummary, UserConversationSummary,
  BrowserUserConversation }`) and any `ConversationActionLock`. The lock is the scheduled-job owner for admins and
  `mutationLocked` for users (branching now also uses it for admins, which is equivalent). Confirm texts are per role
  and unchanged; the user page's close now also returns to the picker. `useUserConversationController.ts` (new):
  `changeWorkspace` (re-requests history even for the selected workspace, which replaces "Refresh conversations"),
  `selectConversation(summary)` and `openConversation(workspaceId, summary)`, driven only by user projections.
- **Page.** `UserConversationsPage` renders its own `AppShell` + `AppSidebar` (Conversations nav only; footer
  `username · user` + Sign out), `RecentConversations` and `UserWorkspaceList`; the main area is
  `main.conversation-page.user-conversation-page` with `TopBar`, then the welcome panel ("No workspaces assigned; contact an
  administrator"), the `WorkspaceConversationPicker`, or `ConversationView` with `ConversationTitle` (inline rename
  replaces `window.prompt`), the rail timeline, the composer and `ConversationProperties` from `conversationFacts({ role:
  "user" })`. The old "Rename", "Close shared runtime", "Refresh conversations", per-row Delete, `<details>` Workspace Info
  and `.user-*` layout are gone.
- **Workspaces.** `UserWorkspaceList.tsx` (new) reuses the admin row classes (`.workspace-item`,
  `button.workspace-select-button` named exactly by the workspace name, so `workspaceRow()` works for users) with an
  info button `Workspace info <name>` instead of `⋯`. It toggles a read-only `section.workspace-info` ("Workspace info for
  <name>"; usability, network, HTTP/history Enabled/Disabled, `USER_DISCLOSURES`, Close). Exports `userNetworkLabel`.
  New `info` icon.
- **Search.** `ScopedUserSearch` is now a top-bar `form[role=search]` "Search this workspace" (input "Search query",
  Enter submits) with a results popover (`section` "Workspace search results"; Escape/outside press close it), and
  `variant="sheet"` renders inline in the `⋮` sheet. Not covered by a browser spec (the auth fixture has no search), so it
  has not been checked visually.
- **Generic helpers.** `RecentConversation<S>` is generic; `mergeUserRecentConversations` and
  `userSummaryFromProjection` (no host fields) are new. `RecentConversations` and `WorkspaceConversationPicker` are generic
  over the summary type and only read `{ id, name }` / `PickerWorkspace` (users have no `path`, so the path line is
  omitted). `orderConversations`/`conversationTitle` accept any summary shape. `conversationFacts` gained
  `status.locked`, and its user input accepts `BrowserUserConversation`. `DraftComposer` now imports React (unit tests
  render it).
- **CSS.** The `.user-shell/-sidebar/-main/-conversation-header/-account/-search` rules were pruned from `app.css`;
  `.membership-editor` keeps its rules. The search field and popover live in `styles/conversation.css`; the user info
  paragraph in `styles/sidebar.css`.
- **Tests.** Unit: `web-user-conversations` (new: `UserWorkspaceList`, `ScopedUserSearch`, and page renders for no
  workspaces, the picker and a live conversation with the no-host-path/no-tool-name assertion),
  `web-recent-conversations` (user merge), `web-conversation-facts` (`locked`), `web-ui-primitives` (14 icons).
  Browser: `auth-lifecycle` uses the shared footer for `signedInAs`, `selectShared` opens the drawer when collapsed and
  clicks `workspaceRow`, a `pickerRow(page, title, status)` helper replaces the `/title.*idle/` buttons, Close/Delete use
  the top bar, Workspace info uses the info button, and a new test asserts the user DOM (conversation and Workspace info)
  contains no fixture host path and shows HTTP/History as Enabled/Disabled. Full run: 92 passed, 2 skipped. Sub-agents
  wrote both test files and the spec update; the lead wrote the components and CSS and reviewed theirs.

### P6: Cross-workspace Recent (2026-12-08)

- **Protocol.** `{ type: "history.recent", requestId, limit }` (`limit` 1..`MAX_RECENT_HISTORY_LIMIT` = 50). Responses
  `history.recent` (admin, `ConversationSummary[]`) and `user.history.recent` (user, `UserConversationSummary[]`), both with
  `counts: { workspaceId, conversations }[]` (one entry per listed workspace, full persisted count, not the slice). Without
  `requestId` they are server pushes.
- **Server (P6.1).** Admission (`commands.ts`) captures `requireWorkspaceListAccess` (recheck = `recheckWorkspaceList`, so a
  membership change for users or any workspace change for admins fails the request with `access_changed`);
  `commands.recentWorkspaceIds(admission)` exposes the set. `RecentHistoryExecutor` (`history-commands.ts`) re-admits each
  workspace, lists it through `SessionHistory.list` under a guard combining the admission and that workspace's receipt, skips
  unavailable workspaces and listing failures silently (unless a recheck throws), merges newest first and slices.
  `RoleProjections.recent` re-admits every counted workspace and fails closed on a summary outside `counts` or duplicate
  counts; users get the same allowlist as `user.history` (shared `userSummary` helper). Delivery uses a new
  **`{ kind: "recent", recheck }` audience** in `outbound.ts` (not an extended `recipient` route, as §7.1 suggested): role must
  match the message type, every counted workspace is admitted for the socket, and all are rechecked before the write.
  `outbound-flow.ts` coalesces/drops uncorrelated recent pushes like uncorrelated `history`. The legacy
  `dispatchClientCommand` rejects `history.recent` with `invalid_command`.
- **Refresh (P6.2).** `ws-protocol.ts`: a delivered `history.recent` response subscribes the socket (`recentLimit`). Registry
  state changes/status events for workspace W and any command result with `affectedWorkspaceId` W schedule a refresh for
  subscribed sockets that may access W; `resync()` (membership and workspace changes) schedules one for every subscribed
  socket. Refreshes are debounced per socket (`recentRefreshDelayMs`, default 500ms; also a `createChatWcaServer` service
  option), re-admitted from scratch each pass and coalesced like `#refreshHistory`. A failed refresh drops the subscription
  only when the session has ended; an access change mid-listing is re-listed by the resync that the change triggers.
- **Client (P6.3).** `state.ts`: `recent` / `userRecent: RecentHistoryState<S> | null` (`{ conversations, counts: Record<id, n> }`),
  actions `recent` / `user.recent`, `recentWorkspaceCount(counts, id)`, `RECENT_HISTORY_REQUEST_LIMIT = 12`. Reset by
  `access.reset`; `workspaces`/`user.workspaces` drop removed workspaces; `conversation.deleted` removes the row and
  decrements its count. `client.ts`: response matching, role guards, and recovery sends `history.recent` after
  `workspace.list`/`job.list` **without awaiting it** (id `recovery-recent-<generation>-<n>`; failures are swallowed, so Recent
  keeps the fallback). **Recovery now sends `history.recent`, so client unit tests that assert the exact command list include
  it** (`web-session-client`, and the fake socket in `web-client` answers it automatically).
- **Recent and counts.** `recentHistorySource(recent, selectedHistory)` (`recent-conversations.ts`) feeds both
  `mergeRecentConversations` (App) and `mergeUserRecentConversations` (user page): the listing plus the selected workspace's
  history, the latter winning on duplicate ids; just the selected history until the first listing. `WorkspaceList` and
  `UserWorkspaceList` take `counts` and render `span.count.workspace-count[aria-hidden]` inside the row button (accessible
  names unchanged). `sidebar.css`: the name keeps `min-width: 2em` and the Unavailable/Policy blocked suffix can ellipsize at
  the 190px sidebar.
- **Tests.** Unit: `auth-history-commands` (`history.recent` describe: admin merge/slice/counts, member filtering, user
  allowlist and `mutationLocked`, unavailable/failed workspaces skipped, mid-request revoke/logout/expiry/outage, limits,
  fail-closed projection), `auth-outbound` (`recent` audience), `protocol`, `outbound-flow`, `server-protocol`,
  `auth-commands` (policy table), new `auth-recent-history` (real sockets via `authenticatedProductionFixture`, which takes an
  optional 4th `{ recentRefreshDelayMs }`: role-shaped lists, fan-out to two sockets, no leak of admin-only changes, membership
  removal and regrant, debounce), `web-state`, `web-client`, `web-recent-conversations`, `web-workspace-ui`,
  `web-user-conversations`, `web-session-client`. The fixture's `SessionHistory` has no live-status lookup, so socket tests
  see listed status `closed`; live status is covered in the executor tests. Full runs: 2774 unit tests passed; browser 92
  passed, 2 skipped. Sub-agents wrote the client side (state, client, Recent swap, counts, their tests) and all the server
  tests; the lead wrote the protocol and server code and reviewed theirs.

### P7: Jump to… ⌘K (2026-12-09)

- **Matching.** `jump-items.ts` (pure): `fuzzyMatch(query, text)` → `{ score, ranges } | null` (case-folded without changing
  length, so ranges index the original text; tiers prefix > word start (incl. camelCase/punctuation) > substring > in-order
  subsequence; multi-word queries match as a phrase, else every word in any order, one tier lower), `highlightParts`,
  `conversationLabel` and `buildJumpGroups({ query, conversations, workspaces, sections, searchEnabled, conversationLimit = 8 })`
  → groups Recent / Workspaces / "Go to" / Search (empty ones omitted; non-runnable conversations dropped; ties keep recency;
  `Search messages for “<query>”` last, only with search enabled and a non-empty query).
- **Switcher.** `JumpSwitcher.tsx`: `useJumpSwitcher()` → `{ isOpen, open(trigger?), close, returnFocusRef }` with a window
  `⌘K`/`Ctrl+K` toggle (ignored while another modal dialog is open; the trigger defaults to the focused element, which gets
  focus back on close). `JumpSwitcher` is a `Modal` (`.jump-switcher`, labelled "Jump to") with an autofocused
  `input[role=combobox]` "Jump to conversation, workspace or section" (`aria-activedescendant`), a `listbox` "Jump destinations"
  of labelled `group`s and `option.jump-option-<kind>` rows (name = label, matched characters in `<mark>`; conversations
  described by status · workspace · relative time), wrapping ArrowUp/ArrowDown, Enter, mouse hover/click, "No matches" and a
  visually hidden result-count status. `Modal` gained `backdropClassName` and `closeOnBackdrop`.
- **Wiring.** `AppSidebar` takes `onJump` and renders `button.sidebar-jump` "Jump to…" (`aria-keyshortcuts="Control+K Meta+K"`,
  aria-hidden `kbd` "⌘K" on Apple platforms, "Ctrl K" elsewhere) above the nav. Admin (`App.tsx`): Recent (the same merge as
  the sidebar with limit 50; the sidebar slices 12), workspaces, sections Conversations/Jobs/(Search); a conversation opens via
  `controller.openConversation`, a workspace via `changeWorkspace`, the search option navigates to Global Search and submits
  once the page is active (activating it aborts in-flight queries); `useGlobalSearch().submit(override?)` also fills the Query
  field. The user page offers Recent and workspaces only. Every choice closes the ≤720px drawer; conversation/workspace choices
  are ignored while a conversation action is pending.
- **CSS.** New `styles/jump.css` (imported after `composer.css`; overrides use `.modal.jump-switcher` because the legacy
  `.modal` rules are still in `app.css`) and `.sidebar-jump` in `sidebar.css`.
- **Tests.** Unit: `web-jump-items` (fuzzy tiers, fallback, multi-word, case folding, grouping) and `web-jump-switcher`
  (shortcut, sidebar button, static switcher markup with `Modal` mocked; there is no DOM test environment, so keyboard and
  focus behaviour are browser-only). Browser: `jump-switcher.spec.ts` (keyboard-only open/filter/arrows/Enter, Escape focus
  restore from a row and from the button, No matches, workspace and Jobs options, the search option with routed search,
  Meta+K toggle, mobile drawer). Full runs: 2816 unit tests; browser 98 passed, 2 skipped. Sub-agents wrote the three test
  files; the lead wrote the feature, reviewed theirs and fixed the case-folding range bug one of them reported.

### P8: Secondary surfaces (2026-12-09)

- **Shared CSS.** `styles/tables.css`: `.page-scroll` (a section page's scrolling `main`), `.page-intro` (h1 20px +
  muted description + `.page-intro-actions`), `.filter-bar`, `.chip` / `select.chip` / `.chip.is-set`, `.search-chip`,
  `.filter-meta`, `.table-wrap` + `table.data-table` (sticky 32px faint header, 38px line-separated rows, 20px first
  cell, `tr.is-selected`), cell helpers (`.cell-shrink`, `.cell-grow` + `.cell-text`, `.cell-meta`, `.cell-sub`,
  `.cell-status`), `.row-actions`, `.empty-state` + `.empty-icon`, and the picker. `styles/dialogs.css`: the modal
  shell (`.modal` is a 600px flex column; `.modal-frame` > `.modal-header` / `.modal-body` (scrolls) /
  `.modal-actions`), zero-specificity Issues field styling for every input/select/textarea inside `.modal`,
  `.page-scroll` and `.login-card`, `.field`, `.field-help`, `.field-group`, `.check-row`, `.segmented-control`,
  `.callout` (`.warn`, `.danger`), `.fact-grid` (`div.is-wide`), `.form-actions` and the login card. `base.css` gained
  `.page-error`/`.form-error`, `.error-box` and `.loading-spinner`. Per-area files `jobs.css`, `search.css` and
  `workspace-form.css` follow them in `main.tsx`.
- **Jobs (P8.1).** `TopBar` actions hold **New job**; `main.page-scroll.jobs-page` has the intro, a `.filter-bar`
  "Filter jobs" (Search chip, Workspace `select.chip` with `aria-label`, count) and `table.data-table.jobs-table`:
  status ring column (`jobRingState`/`runRingState`/`jobStatusRun` in `JobsTable.tsx`; queued→pending,
  interrupted/blocked→error, aborted/skipped→closed, config issue→error, never run→pending), name, workspace,
  schedule (anchor as a title), compact last/next run (`ExactTime compact`), an Enabled `.pill`, and ghost
  `.row-actions` (Abort/Delete `.btn.danger`). Below 1050px the table scrolls sideways (min 1000px).
  `RunHistoryDialog` is a 1100px modal with a run list (`.run-row`, ring + status + `trigger · phase`) and a detail
  pane (`.fact-grid.run-facts`, `.callout.danger` error, hook output `pre`s); the panes stack at ≤720px. `JobForm` is a
  `.modal-frame` form with `.field`s, `.field-group` fieldsets, `.callout` disclosures and `.check-row`s.
- **Search (P8.2).** `main.page-scroll.search-page`: intro, a filter-bar form (Query search chip, Workspace
  `select.chip`, Search/Cancel, Pi reranking `.check-row` with its help on a line below), a status strip (ring per
  state, Refresh/Rebuild ghost buttons), and results as table rows: an aria-hidden sticky column header, one
  `article.search-result` per conversation (`h3` kept for the rerank spec), indented excerpt sub-rows with
  `<mark>`ed terms and an "Open matching message" ghost button on hover/focus (always under `(hover: none)` and
  ≤720px). `search-highlight.ts`: `searchTerms(query)` and `searchTermRanges(text, query)` (index-mapped case fold, so
  ranges index the original text; expanded lower-case forms drop combining marks, so `İstanbul` matches `istanbul`),
  rendered through `highlightParts` from `jump-items.ts`.
- **Dialogs (P8.3).** `WorkspaceForm` is a `.modal-frame` form (title now an `h2`), with `.field`s, callouts and
  `.fact-grid`s; mounts are a compact bordered list with a visible aria-hidden column header, visually hidden
  per-row labels, the `/mounts/<name>` path as a caption and one shared name-format hint (`aria-describedby` from
  every name input). `MembershipEditor` keeps `details.membership-editor` + fieldset, restyled with `.check-row`s and
  `.btn`s. **Workspace info stays inline in the sidebar** (moving it into a modal would make the page inert and ripple
  through five specs); its `.workspace-info*`/`.workspace-disclosures` rules moved from `app.css` to
  `workspace-form.css`.
- **Login (P8.4).** `AuthShell` renders `main.login-page > section.login-card` (brand mark, h1, `.field`s, full-width
  `.btn.primary`) for sign-in, the session check and its failure; "Retry sign out" now follows "Sign in".
- **Picker (P8.5).** `WorkspaceConversationPicker` has a `.page-intro` header (no eyebrow) and a table-styled list:
  an aria-hidden sticky column row (`Conversation <count> · Messages · Updated`) and one `button.workspace-picker-row`
  per conversation laid out on the same grid (ring, title, message count, `formatRelativeTime` with the full date as
  a title). Visually hidden text keeps the status label, "N messages" and "Updated" in each row's text, so
  `pickerRow(page, title, status)` still matches. Messages hide at ≤720px. Loading/empty/error states use
  `.empty-state`; errors use `.error-box`.
- **Welcome.** The no-workspace `welcome-panel` is Issues' centred `.welcome` (chat `.empty-icon`, 20px h1, no
  eyebrow), styled in `shell.css`; its button is `.btn.primary`.
- **app.css** is down to 147 lines: conversation workspace grid, network-blocked notices, `.content-empty`,
  `.conversation-alert`, the search-message notice and a few breakpoints. `.primary-button`, `.secondary-button`,
  `.danger-button`, `.icon-button` and `.eyebrow` are gone and unused. `scripts/prune-css.py` now splits selector
  lists on top-level commas only (it used to split `:not(a, b)`).
- **Tests.** Unit: `web-jobs-ui` (15), `web-search-highlight` (9), `web-global-search-page` (6), `web-workspace-ui`
  (updated class regexes plus 3 new form cases). No browser spec needed a change. Full runs: 2848 unit tests; browser
  98 passed, 2 skipped. Sub-agents wrote Jobs, Search and the workspace form/membership/info restyle with their tests;
  the lead wrote the shared CSS, login, picker and welcome, and reviewed theirs. Their screenshot runs exhausted the
  fixture's 20-session admin limit until `.scratchpad/p8/session.mjs` cached one session.

### P9: Cleanup and verification (2026-12-09)

- **P9.1 cleanup.** `app.css` is deleted, along with its import in `main.tsx` and the legacy alias block in `tokens.css`
  (`rg "app.css|--panel-raised|primary-button" src/web` is empty). Its last rules moved to the end of
  `styles/conversation.css` and were restyled on the new tokens: `.conversation-content`, the `.conversation-workspace`
  grid (`has-network-notices`/`has-search-notice`), `.search-message-notice` (its "Back to search results" button is now a
  `.btn`), `.network-blocked-notices` (amber strip; Dismiss is a `.btn`), `.content-empty` and `.conversation-alert`; the
  480px breakpoint became 720px. The duplicate `spin` keyframes went (base.css has them). `web-styles.test.ts` no
  longer reads `app.css` or asserts alias contrast; a new case checks that `app.css` is gone and that every `var(--x)` in
  `styles/` is defined somewhere.
- **P9.2 axe.** A one-off scan (axe-core 4 injected with Playwright from `.scratchpad/p9/axe-scan.mjs`; not a project
  dependency) covered login, the no-workspace home, the picker, a conversation with open thinking/tool rows, the 1024px
  details drawer, the 390px `⋮` sheet, Jump to…, Jobs, the job form and Global Search (search routes mocked as in
  `global-search.spec.ts`), at 1440, 1024 and 390 where relevant. It first found two serious rules, now fixed (**0
  violations** on every page):
  - **color-contrast**: `--faint` (#5d6578, 3.2:1) text everywhere. `--faint` is now **#7d8699** (≥4.5:1 up to
    `--surface-hover`); metadata on `--accent-subtle` rows (`.recent-item.is-selected .recent-meta`,
    `.jump-option.is-active small`) uses `--muted`. `web-styles` asserts faint on `surface-hover` ≥4.5 and muted on
    accent-subtle composited over surface/surface-raised ≥4.5 (`overlay()` helper). Design doc §5.1 records the change.
  - **label-content-name-mismatch** (WCAG 2.5.3): buttons/options named by `aria-labelledby` with more visible text.
    **Recent rows** are now `li.recent-item` (the visual row: height, hover via `:has`, `is-selected`) holding
    `button.recent-row` (ring + title only; still named by the title and described by the meta) and a sibling
    `small.recent-meta`. The button's `::after` covers the whole row, so the meta line is clickable, and the focus outline
    is drawn on the `::after`. **Jump options** have no `aria-labelledby`/`aria-describedby` any more: they are named by
    content, `"<title> <status> · <workspace> · <time>"` (a `" "` text node separates label and detail), and workspace
    options lost their redundant "Workspace" detail. Specs: `jumpOption()` in `jump-switcher.spec.ts` matches
    `^<label>( |$)`; the workspace option has an empty description; `conversation-lifecycle` asserts Recent row status via
    `toHaveAccessibleDescription(/^Idle · /)` (it used to read the text); `sidebar-layout` measures `.recent-item`.
  - Moderate `heading-order`: the properties card headings are now `h2` (were `h3` under the page `h1`).
- **P9.2 visual and keyboard.** Side-by-side shots of mockup 3 and the app at 1440 and 390 (`.scratchpad/p9/cmp-*.png`,
  page shots in `.scratchpad/p9/shots/`; `tmp/ui-shots/` has the mockup) match the mockup's layout. A Tab walk
  (`.scratchpad/p9/keywalk.mjs`) goes top bar → title pencil → thinking/tool summaries → Copy → composer → Attach → Jump
  to… → nav → Recent rows → workspaces → Sign out with a visible outline on each stop (the textarea's focus shows on the
  composer box). There is no PR, so the screenshots are only in `.scratchpad/` (gitignored).
- **P9.3 release gates.** `npm run test:release-gates`: typecheck, build, unit (2849), integration (139 passed, 153
  skipped), browser (98 passed, 2 skipped), native, native architectures and sandbox-real (43 passed, 1 skipped) pass.
  **`test:sdk-smoke` fails 2 of 28 on this machine only**: `dependency-overrides.test.mjs` sees the user-level skills
  in `~/.agents/skills` (docx, pdf, …) besides its fixture. It passes 28/28 with `HOME` set to an empty temp dir, and
  nothing in this change touches it; it needs an isolated home in the test (follow-up).

## Next step

The UI refresh plan (design doc §9) is complete. Open follow-ups: isolate `HOME` in
`tests/smoke/dependency-overrides.test.mjs`; optionally add axe-core as a dev dependency and turn the P9 scan into a browser
spec; the out-of-scope items in design doc §12 (tool/thinking durations, removing queued prompts, server-side usage totals,
a segmented context meter).

Every task runs `npm run typecheck`, `npm run test:unit` and `npm run test:browser`.
