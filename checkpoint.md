# UI refresh checkpoint: P0 DONE, READY FOR P1/P3/P4/P6/P8

Hand-off for implementation sessions. Planning was completed on 2026-12-08. P0 (foundations)
was completed on 2026-12-08.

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

- Recent across workspaces needs the new server command `history.recent` (P6). Until it
  exists, Recent merges the selected workspace's history with live projections from all
  workspaces.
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

## Next step

Start **P1** (shell and sidebar, design doc §6.1–6.3 and §9). In parallel:

- P1, P3, P4, P8 and the server-side P6 can proceed in parallel.
- P2 follows P1.
- P5 follows P1–P4.
- P9 is last.

Every task runs `npm run typecheck`, `npm run test:unit` and `npm run test:browser`.
