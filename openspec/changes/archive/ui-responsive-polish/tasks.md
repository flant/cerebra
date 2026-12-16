# Tasks

Verification runs through the render harness (`web/frontend/e2e/run.sh`) unless stated otherwise; "renders" means
the PNGs under `e2e/out/` and "check" means a DOM check type in `e2e/out/report.json`.

## 1. Render harness and CI

- [x] 1.1 Land the harness (`e2e/`, `@playwright/test` 1.65.2, lockfile, `.gitignore`) in the PR branch; verify: `e2e/run.sh` renders 343 PNGs with no unmocked API calls.
- [x] 1.2 Fixtures: load average independent of CPU, including a node with load 120% of its cores and CPU at 12%; new states for the stale-data bar, the phone menu, the index filter sheet, node ordering, snapshot state filters, the restore dialog with renaming off and a tooltip inside a dialog; verify: each state renders with real content.
- [x] 1.3 Checks: `interactive-touching` below 4px, touch targets of at least 40px on phones, identity `truncated-text` without full text as its own failing type, `wrapped-cell` for snapshot list columns from 1280px, a `data-e2e-allow` exception attribute; verify: a run on the current code reports the known issues under these types.
- [x] 1.4 Contrast script over token pairs of both themes (`e2e/contrast.ts`); verify: it runs in the container and lists the current light-theme failures.
- [x] 1.5 `ui-checks` job in `.github/workflows/ci.yml` (Playwright image, S and L, all eight viewports, report mode, `e2e/out` artifact for 2 weeks); verify: the job runs in CI and the artifact downloads.
- [x] 1.6 `AGENTS.md`: a "UI checks" section (how to run, matrix, fixtures, check types, strict mode); verify: the commands in it run as written.

## 2. Viewport classes, tooltips, names

- [x] 2.1 `styles/breakpoints.ts`, `useViewportClass()` and media queries at 768, 1280 and 2200px; verify: desktop renders unchanged.
- [x] 2.2 Tooltip layer on the Popover API with flip and shift, replacing the `::after` rules and the ShardBoard clamp hook; verify: `tooltip-clipped` is 0 in every tooltip state at every viewport, including the first row and the tooltip inside a dialog.
- [x] 2.3 `TruncatedName` (head ellipsis, kept tail, full name as tooltip) in Matrix headers, the index filter, Table rows, snapshot names and node names; verify: identity `truncated-text` failures are 0 and renders of the 600-index fixture show date tails.
- [x] 2.4 Expose `loadWarnPercent` and `loadDangerPercent` (defaults 70 and 100) in the config, `elastic.Thresholds`, overview payload, chart values and ConfigMap. Verify the defaults and payload in Go tests and check the rendered ConfigMap with `helm template`.
- [x] 2.5 Shared `nodeMetrics` helper (value, level, label, `waiting`) used by `getNodeStress`, which counts LOAD; verify: the Overloaded render shows a "LOAD 120%" badge on the fixture node and the waiting marker check passes.
- [x] 2.6 `AGENTS.md`: tooltips, viewport classes, name truncation and load thresholds described as built; verify: no reference to `::after` tooltips or old breakpoints remains.

## 3. Top bar

- [x] 3.1 New order (brand, cluster, nav, Jump, theme, user, log out), Jump styled as a button 12px from the nav, shortcut shown only with a fine pointer; verify: `interactive-touching` is 0 for the bar at every viewport.
- [x] 3.2 Phone bar in one row with a menu bottom sheet (pages, theme, user, log out); verify: phone renders of every page and of the `phone-menu` state, `page-overflow-x` 0.

## 4. Dangerous actions

- [x] 4.1 Details panel actions grouped as safe, heavy, disruptive and destructive; "Close index"; confirmations naming the index for Close index, Flush and Force merge; verify: render of the panel and a Playwright test that Close index sends no request before the confirmation.
- [x] 4.2 Restore banner button "Cancel restore" with destructive styling; verify: render of the restore banner state.
- [x] 4.3 Node Exclude in a fixed place, disruptive style, confirmation naming the node; verify: renders and a Playwright test that no settings write happens before confirming.
- [x] 4.4 Snapshot rows: Delete as destructive outline 12px from Restore, Restore disabled for FAILED with the reason as tooltip; verify: renders and `covered`/`interactive-touching` 0 on the list.

## 5. Details presentation

- [x] 5.1 `Modal` presentations `popup` (wide), `drawer` (desktop, tablet), `fullscreen` (phone), `sheet`; verify: index-details renders at 2560x1270 (popup), 1920 (drawer), 390 (fullscreen), `offscreen-floating` 0.
- [x] 5.2 Source row or column highlighted while details are open, in Table and Matrix; verify: a check asserts `aria-current` on the source row in the details states.
- [x] 5.3 On phones the details list the index's shards per node; verify: phone render of the details state.

## 6. Overview Table

- [x] 6.1 Index column sized to the widest visible name within [220px, min(480px, 40%)], node columns take the rest with scrollbar and edge fade; verify: at least 10 node columns visible at 1920 on the L fixture.
- [x] 6.2 Drag-to-resize for Index, Size and Shards, double-click to fit, widths persisted with a versioned key; verify: a Playwright test drags, reloads and asserts the width.
- [x] 6.3 Compact node headers with labelled disk, heap, CPU and `load x.x/N`, coloured by a threshold helper shared with the Nodes page; verify: a check asserts the four labels per header.
- [x] 6.4 Sort controls next to the filters with a reserved slot for Reset; verify: render at 2560 and identical sort control positions with and without Overloaded.
- [x] 6.5 Header cells, including the corner, share one background in Table and Matrix; verify: render pair at 1440 in both themes.
- [x] 6.6 Group view: snapshot ratio in its own labelled column, groups follow the chosen sort; verify: group render.
- [x] 6.7 "primaries" pluralisation; the Recover action and the snapshot-cache pill wrap inside the viewport on phones; verify: `page-overflow-x` 0 at 390.
- [x] 6.8 Tablet: Index capped so at least two node columns show, shard menu and tooltip reachable at 768; verify: no unreachable states in the report.
- [x] 6.9 Index filter: popover width to content up to 480px, height grows with the viewport, bottom sheet on phones; verify: filter renders at 390, 1440 and 2560.
- [x] 6.10 Stale-data warning after a failed poll; verify: render of the stale state and a check for the warning text.
- [x] 6.11 `AGENTS.md`: Table sizing, resizing, node headers, details presentation and stale-data behaviour; verify: review against the code.

## 7. Matrix

- [x] 7.1 Node rows about 48px with labelled mini bars (10px labels), attributes in the name tooltip; verify: at least 12 node rows visible at 1920x1080 on the L fixture.
- [x] 7.2 Column count from container width (150px minimum), pager next to the Table/Matrix toggle; verify: a check that the pager is inside the toolbar.
- [x] 7.3 Relocating, initializing and unassigned shards visually distinct and labels coloured like their chips; verify: render at 1440.
- [x] 7.4 Matrix not offered on phones; verify: phone renders show no toggle.
- [x] 7.5 `AGENTS.md`: Matrix density and phone behaviour; verify: review against the code.

## 8. Phone and tablet lists

- [x] 8.1 Overview index card list on phones (name, health, size, P/R, problem badges, backup marker); verify: phone renders, `page-overflow-x` 0, touch targets at least 40px.
- [x] 8.2 Nodes: phone cards with labelled heap, disk, CPU and load plus a sort selector; tablet keeps Load and CPU; verify: a check that every node shows a load value at 390 and 768.
- [x] 8.3 Snapshots: cards below 1280px with labelled values and actions next to the name; verify: renders at 390, 768 and 1280 and the "Delete only with its name in view" check.
- [x] 8.4 Snapshot detail and restore dialogs on phones: compact index rows, titles break at dots and dashes; verify: phone renders, `truncated-text` identity 0.
- [x] 8.5 Command palette on phones keeps labels over hints; verify: no truncated palette labels at 390.

## 9. Nodes page

- [x] 9.1 Row marker and coloured values for overloaded nodes, load coloured per core with the waiting marker; verify: renders in both themes and a check that markers sit exactly on the overloaded rows of the L fixture.
- [x] 9.2 "Problems first" ordering and sortable metric columns; verify: a Playwright test that the three overloaded nodes come first.
- [x] 9.3 Role chips readable (full names in tooltips, contrast); verify: light render and the contrast script.
- [x] 9.4 `AGENTS.md`: Nodes highlighting, ordering and narrow-width behaviour; verify: review against the code.

## 10. Snapshots page

- [x] 10.1 Timestamps `YYYY-MM-DD HH:mm:ss` with ISO UTC tooltip, `nowrap` time, duration, shards and progress, one shared page max width; verify: `wrapped-cell` 0 on the list from 1280px.
- [x] 10.2 State colours (FAILED danger, PARTIAL warning, IN_PROGRESS neutral, SUCCESS success) the same in list and dialog; verify: renders of all four states in both themes.
- [x] 10.3 State filter chips with counts and an uncovered-indices warning; verify: a Playwright test of the counts on the 60-snapshot fixture.
- [x] 10.4 Restore button with index count and size; EXISTS marked only on a real collision; verify: a Playwright test toggling renaming.
- [x] 10.5 Detail dialog list up to 85vh with a scroll cue, tidy metadata grid; verify: renders at 1440 and 2560.
- [x] 10.6 `AGENTS.md`: snapshot list formats, colours, filters and restore summary; verify: review against the code.

## 11. Theme and polish

- [x] 11.1 Light theme tokens: white cards, muted text at least 4.5:1, control borders at least 3:1, clearer amber; verify: the contrast script passes for both themes.
- [x] 11.2 Small fixes: cluster-settings keys break at dots and underscores, dialog height to content, palette active row marker, details close button at least 40px, shard menu anchored beside the chip with a scroll cue and node count; verify: renders of the affected states.
- [x] 11.3 Dark theme by default: Dark without a stored choice or storage, `index.html` paints dark before the app loads, the toggle cycles Dark, Light, System, the basic-auth login page is dark only; verify: `e2e/interactions/theme.spec.ts` under a light system scheme.
- [x] 11.4 The index name in the details title wraps only after `.`, `-` or `_` (`BreakableName`), not mid-word; verify: details renders at 390 and 1440.

## 12. Documentation drift found by the baseline specs

- [x] 12.1 Remove the "committed `dist/index.html` placeholder" claim from `README.md` and `Dockerfile`, fix the `/api/me` shape and the `internal/elastic` test list in `AGENTS.md`; verify: grep finds no stale claims.
- [x] 12.2 Document `auth.dex.scopes` and `auth.dex.discoveryHost` in `.helm/values.yaml`. Verify the example shows both options.

## 13. Integration

- [x] 13.1 Switch `ui-checks` to strict for `page-overflow-x`, `interactive-overlap`, `covered`, `interactive-touching`, `offscreen-floating`, `tooltip-clipped`, identity `truncated-text` and snapshot `wrapped-cell`, plus the contrast script; verify: the pipeline on the MR is green.
- [x] 13.2 Before/after renders of the key states collected into a review page for the users; verify: the page is delivered and every finding in the original review is marked fixed or deferred.
- [x] 13.3 `openspec validate ui-responsive-polish --strict` passes and the baseline specs still validate; verify: command output.

## 14. Found while rolling out

- [x] 14.1 Basic login: only a POST is a sign-in attempt, GET and HEAD render the form, other methods get 405; a HEAD no longer writes `login failed` with an empty user to the audit log; verify: `TestBasicLoginMethods`, which fails on the old handler.

## 15. Every column resizable

- [x] 15.1 Shared sizing: `useColumnOverrides` (per-table storage, capped), a generic `ColumnResizer` (finds its `<col>` by position among visible cells, commits only after movement, `onStart`, `onEnd`, `onLive`), the header row shows every handle on hover; verify: typecheck, lint, interaction tests.
- [x] 15.2 Overview Table: every node column and Unassigned resizable, undragged node columns share the rest, with all set the table is as wide as its columns; verify: the node-column test and `overview-columns-resized` renders.
- [x] 15.3 Matrix: the Node column and one shared index width that drives indices per page; verify: the Matrix test and `overview-matrix-columns-resized` renders.
- [x] 15.4 Nodes: automatic layout until the first drag, then fixed widths where only the dragged column changes, horizontal scroll; verify: the Nodes test and `nodes-columns-resized` renders.
- [x] 15.5 Snapshots: widths on `<col>`s, every column but the actions resizable, the name absorbs until dragged; verify: the Snapshots test and `snapshots-columns-resized` renders.
- [x] 15.6 `go vet` and the Go tests in CI (`go-test`); verify: the job runs green on the PR branch.

## 16. Top bar

- [x] 16.1 The cluster selector shows only with more than one cluster (or to say there is none); the mock gains `extraHosts` and a `shell-hosts` state; verify: `shell-hosts` and `shell-identity-long` assertions.
- [x] 16.2 The account as initials and a name made from the login, the full login in the tooltip, the account dialog with the name, the login, the version and Log out; the version leaves the bar for the brand's tooltip; verify: `shell-identity-long` and `shell-identity-dialog` renders.

## 17. Found after rollout

- [x] 17.1 The tail of a name runs from its date to the end when the date is not last (`logs-2026.11.19-app`, `...-2026.11.19-000001`, up to 24 characters), so the date is never cut; verify: `e2e/name-tail.spec.ts`.
- [x] 17.2 A Matrix index header stays on one line when the name fits and wraps its tail only when it does not (`flex-wrap` instead of a column); verify: the `overview-matrix-columns-resized` assertion.
- [x] 17.3 Node metrics in pairs: Table node headers heap over disk and CPU over load, the Matrix's narrow 2x2 the same; verify: Table and Matrix renders.
- [x] 17.4 Shard sizes in the Matrix too, columns sized for the wider chips (two per row at least); verify: `overview-shard-sizes` and `overview-matrix-shard-sizes` renders.

## Workflow follow-up

- Before the MR is merged, in this branch: `openspec archive ui-responsive-polish`, so the main specs change in the same MR as the code.
- Roll out the new binary with the existing runbook (dev first).
