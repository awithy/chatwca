# UI refresh checkpoint: PLANNED, READY FOR P0

Hand-off for implementation sessions. Planning was completed on 2026-12-08. No application
code has changed yet.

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

## Next step

Start **P0** (design doc §9):

1. **P0.1:** add `styles/tokens.css` and `base.css` with legacy aliases, import them from
   `main.tsx`, and update the composer border-colour assertion.
2. **P0.2:** add the `components/ui/` primitives (icons, `StatusRing`, `Avatar`, `hues`,
   `format`) with unit tests.
3. **P0.3:** add `scripts/ui-screenshot.mjs`, which captures 1440×900, 1024×768 and
   390×844 into `tmp/ui-shots/`.

After P0:

- P1, P3, P4, P8 and the server-side P6 can proceed in parallel.
- P2 follows P1.
- P5 follows P1–P4.
- P9 is last.

Every task runs `npm run typecheck`, `npm run test:unit` and `npm run test:browser`.
