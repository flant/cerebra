# Design

## Context

See proposal.md for why. Current state that shapes the approach:

- Tooltips are `[data-tooltip]:hover::after` pseudo-elements (`index.css`), so any ancestor with `overflow` other
  than `visible` clips them and sticky headers cover them. ShardBoard works around one case with a `--tooltip-shift`
  clamp hook.
- Breakpoints are scattered per component (820, 880, 950, 1000, 1122px) and none of them targets phones; `AGENTS.md`
  describes breakpoints and a top bar that no longer match the code.
- Dialogs are native `<dialog>` opened with `showModal()`; the index drawer is `Modal variant="drawer"`. Anything
  rendered outside a modal dialog stays under it, because the dialog lives in the browser's top layer.
- The Table view's Index column takes ~790px at 1440-1920px regardless of the names; Matrix rows are 100-128px high.
- The render harness (`web/frontend/e2e/`) renders 15 states x 8 viewports x themes with a mocked API and runs
  DOM checks; it is the acceptance tool for every decision below.

## Goals / Non-Goals

**Goals:**
- One mechanism per concern (tooltips, viewport class, details presentation, name truncation, column sizing) used by
  every page, so fixing it once fixes it everywhere.
- Every decision is accepted from renders and enforced by a DOM check in CI.

**Non-Goals:**
- No backend or API change beyond two load thresholds in the config and the overview payload; the mocked fixtures
  follow the API types.
- No drag-and-drop on touch devices: on phones and tablets shards move through the menu only.
- No virtual scrolling: tables keep pagination.
- No pixel-diff screenshot baselines: fonts and anti-aliasing differ between machines; CI keeps renders as artifacts
  for people and asserts geometry only.

## Decisions

**Tooltips: one layer in the top layer via the Popover API.** A single tooltip element with `popover="manual"` is
shown with `showPopover()`, which puts it in the browser's top layer: above sticky headers, outside every overflow
container, and above an open modal `<dialog>`. Event delegation on `document` (`pointerover`, `pointerout`, `focusin`,
`focusout`) finds the closest `[data-tooltip]`, so no call site changes. Placement: above the anchor with a 6px gap,
flipped below when it would leave the viewport, shifted horizontally to keep 8px from the edges; `\n` keeps working via
`white-space: pre-line`. The `::after` rules and the ShardBoard clamp hook are removed.
Alternatives: a React portal into `document.body` (still under modal dialogs, so tooltips inside dialogs would break);
CSS anchor positioning (not in all current browsers); a positioning library (one more dependency for ~80 lines of
geometry). Checked at all eight viewports with the first row, last column and dialog tooltips.

**Viewport classes in one place.** Breakpoints 768, 1280 and 2200px live in `styles/breakpoints.ts` (for logic) and
are mirrored as media queries with the same numbers; a `useViewportClass()` hook (matchMedia) drives decisions that
need JS: details presentation, Matrix availability, card vs table lists. Component-specific breakpoints that remain
are expressed relative to these. Checked at 390, 768, 1280, 1440, 1920, 2560x1270 and 2560x1440.

**Details presentation by class.** `Modal` gets a `presentation` derived from the class: `popup` (centered, max 760px
wide, max 85vh, backdrop) on wide, `drawer` (right, 480px) on desktop and tablet, `fullscreen` on phones. The Overview
keeps the open index's name in state and passes it to both views, which mark the row or column with `aria-current`
and a highlight. The popup was chosen by the users over the reviewer's push-layout suggestion; it covers part of the
grid, which the highlight and the 760px cap keep tolerable. Checked at 1920 (drawer) and 2560x1270 (popup).

**Risk-grouped actions.** The details panel renders four labelled groups: safe (Refresh, Clear cache), heavy (Flush,
Force merge, with a confirmation that names the index and warns about I/O), disruptive (Close index, confirmation
naming the index) and destructive (Delete index, the existing typed confirmation). Styles come from tokens: neutral,
warning outline, warning solid, danger. The same tokens style per-row snapshot Delete, node Exclude and the restore
banner's "Cancel restore".

**Names keep their tail.** A `TruncatedName` component splits a name into a head that ellipsizes and a tail that never
shrinks: a date (`2026.11.19`, `2026-11-19`), a rollover counter (`-000123`), else the last `-`/`.` segment up to 16
characters. It sets the full name as `data-tooltip`. Used in Matrix headers, the index filter, Table rows, snapshot
names and node names. Pure CSS (flex, two spans), no text measurement. Checked on the 600-index fixture at 768-2560.

**Table column sizing.** The Index width is the widest visible name measured with a cached canvas `measureText` in the
column's font, plus padding, clamped to [220px, min(480px, 40% of the table)]; it is recomputed only when the set of
visible names changes, not on every poll. Index, Size and Shards get a drag handle on the header edge (pointer events;
double-click fits); widths persist in `localStorage` under a versioned key and are clamped on load. Node columns take
the rest and scroll inside the container with a visible scrollbar and an edge fade. Checked at 768, 1440, 1920, 2560.

**Load average per core with its own thresholds.** Load is shown and judged as `load1m / cores` in percent against
`loadWarnPercent` and `loadDangerPercent` (defaults 70 and 100), configured like heap and CPU and sent in the overview
payload, so one cluster's tuning applies everywhere. One shared helper (`nodeMetrics`) returns value, level and label
for disk, heap, CPU and load and feeds the Nodes page, compact headers, Matrix rows and `getNodeStress`, which now
counts LOAD for the Overloaded mode. When load is at warn or above while CPU is below its warn level the helper also
returns `waiting`, drawn as a marker with an explanatory tooltip: the backend gives no iowait, so the UI says
"threads are waiting, usually on disk I/O, GC or locks" instead of claiming I/O. Alternatives: thresholds hardcoded in
the UI (inconsistent with heap and CPU, not tunable per cluster); using load5/load15 (not collected today; 1m is
what operators compare against cores during an incident).

**Compact node headers.** Two lines: disk and heap, then CPU and `load x.x/N`, each labelled and coloured by a shared
threshold helper extracted from the Nodes page so both pages agree. Fixtures get load independent of CPU.

**Matrix density.** Node rows ~48px: name plus one line of four 10px-labelled mini bars; attributes move into the node
name's tooltip. Columns = container width / 150px min, recomputed by the existing ResizeObserver; the pager joins the
toolbar next to the Table/Matrix toggle. Header cells (including the corner) share one background token with Table.
Hidden on phones.

**Phone layouts.** Top bar: brand mark, cluster selector, menu button opening a bottom sheet (pages, theme, user, log
out); Jump hidden. Overview: health stats in a 2-column grid; the shard section becomes an index card list (name,
health, size, P/R counts, problem badges, backup marker); tapping opens the details full-screen, which on phones also
lists the index's shards per node. Filters, pickers and the shard menu open as bottom sheets (`Modal presentation=
"sheet"`). Nodes and Snapshots: denser labelled cards with sort and filter controls. Touch targets >= 40px.
Snapshots use cards below 1280px too, so actions always sit next to the name.

**Stale data.** The overview polling hook keeps `lastSuccessAt` and `lastError`; when a poll fails after a success,
the page shows a warning bar "Data is stale - last updated N ago" with the error, cleared by the next success.

**Snapshots list.** Timestamps as `YYYY-MM-DD HH:mm:ss` in local time with the ISO UTC value in the tooltip, `nowrap`
for time, duration, shards and progress cells; one shared `--page-max-width` for all pages. State colours: FAILED
danger, PARTIAL warning, IN_PROGRESS neutral with a spinner glyph, SUCCESS success, in list and dialog. State filter
chips with counts; uncovered-indices warning chip.

**Light theme.** Cards white on a grey page, muted text darkened to >= 4.5:1, control borders >= 3:1, a clearer
amber. A CI script computes WCAG contrast for a listed set of token pairs in both themes and fails below the minimums.

**Dark by default.** Without a stored choice the theme is Dark, not the system one: the team works in dark and most of
the review was done there. `index.html` ships `data-theme="dark"` so the first paint is dark before React runs; a
stored Light or System replaces it on mount. The toggle cycles Dark, Light, System, so the first click from the default
visibly changes the theme. The Go login page cannot read the choice and is dark only.

**CI.** A `ui-checks` job in `.github/workflows/ci.yml` runs the harness in the Playwright
image (`E2E_STRICT=1` with the invariant check types) on S and L fixtures across all eight viewports and keeps
`e2e/out` as an artifact for two weeks. The harness gains states for the stale-data bar, the phone menu, filter sheets,
node ordering, snapshot filters and the restore dialog with renaming off.

**Column widths.** One rule for every table: a dragged column gets exactly the width it was dragged to; columns
nobody dragged and that stretch (node columns in the Table, the snapshot name) share what is left; when none is left,
the table is as wide as its columns (fixed layout with width 0), with room on the right or horizontal scroll. The
Nodes table keeps its automatic layout until the first drag and then fixes the widths it had, so the default look does
not change. The Matrix keeps one shared index width, which also sets how many indices a page holds. Widths live in
`localStorage` per table; node columns are keyed by node name and the map is capped at 200 entries.

## Risks / Trade-offs

- [Popover API missing in an old browser] -> fall back to a fixed-position element in `document.body`: tooltips then
  work everywhere except inside open dialogs; acceptable for an internal tool.
- [Centered popup covers the grid it describes] -> highlighted source row, 760px cap, Escape and backdrop close; the
  decision can be revisited from renders without touching the other work.
- [CI runner cannot pull `mcr.microsoft.com/playwright`] -> mirror the image into the internal registry, or install
  Chromium into a node image at job start (slower).
- [Geometric checks flag intended overlaps] -> checks take an allow-list attribute (`data-e2e-allow`) for documented
  exceptions, reviewed in the MR.
- [Canvas measurement differs from layout by a few px] -> padding margin plus the clamp; the user can still resize.
- [Phone layouts add code paths that desktop users never exercise] -> they reuse the same hooks and components, and
  phone renders run on every push.

## Migration Plan

Frontend-only; ships with the MR. New `localStorage` keys (column widths) start empty. Rollback is a revert of the MR;
no server state or setting changes.

## Open Questions

- Exact `--page-max-width` value and the matrix minimum column width: tuned on renders at 1920 and 2560 during
  implementation, without changing requirements.
