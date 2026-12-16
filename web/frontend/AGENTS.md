# Frontend development

See the [repository guide](../../AGENTS.md), [React guide](src/AGENTS.md)
and [Playwright guide](e2e/AGENTS.md). Source paths below are relative to
`web/frontend/src/` unless they include the repository path.

## Development server

Start Cerebra on `127.0.0.1:5173`. In `web/frontend`, run `npm ci` and
`npm run dev`. Open `http://127.0.0.1:5174`. Set `CEREBRA_API_TARGET`
to change the upstream. Vite forwards `/api` and `/auth` with the original
Host so the browser and the server agree on the request origin. Use
`auth.session.cookieSecure: false` only for local HTTP. For OIDC, configure
the provider and Cerebra with a matching callback URL for the dev origin.
The preview server uses the compiled bundle and disables the dev proxy.

## UI behavior

### Responsive layout

The default Playwright viewport matrix starts at 390 × 844.

**Viewport classes** are the vocabulary for what a layout does at a width:
phone below 768px, tablet 768-1279, desktop 1280-2199, wide 2200 and up. The
numbers live in `styles/breakpoints.ts` (`BREAKPOINTS`), and
`useViewportClass()` returns the current class from `matchMedia`, updating when
a breakpoint is crossed (it answers "desktop" where there is no `window`).
Reach for the hook only for decisions CSS cannot make (which component to
render); everything else is a media query. CSS cannot import the constants, so
the same numbers are repeated in the comment at the top of `styles/tokens.css`;
change both together. New media queries use these numbers.

Move component-specific widths to the shared breakpoints as you rework
each component. Measure the layout after every change because the rules
interact across components.

Component-specific breakpoints in `web/frontend/src/components/*.module.css`

| Width | File | What happens |
|---|---|---|
| 768–1359 | `Layout` | Brand, cluster selector and account controls share the first row. Navigation and Jump move to the second row. |
| ≤1279 | `NodesTable` | Uptime and Version hide (`.secondaryColumn`); cell padding tightens; Load and CPU stay |
| ≤1194 | `NodesTable` | `.meterDetail` (the absolute figures) shrinks to the small size and stays on one line (`data-nowrap`) |
| 768-1194 | `NodesTable` | `.meterDetailTail` ("/ 4.0tb", "/ 31.0gb") hides so Heap and Disk fit ~118px; the tooltip on the figures has it whole |
| ≤1100 | `NodesTable` | NAME column switches from shrink-to-content to a `max-width` cap |
| 768–960 | `Layout` | Cluster selector is capped at 180px and the account name at 18ch. |
| ≤960 | `ClusterHealthSummary` | card stacks; the 8 stats become a 4-column grid; the tier divider drops |
| ≤767 | `Layout` | phone bar: mark, cluster select, menu button; the rest moves into `PhoneMenu` |
| ≤767 | `NodesTable` | phone: **the table stops being a table**, each node is a card |
| ≤767 | `ClusterHealthSummary` | the stats go to two columns |
| ≤767 | `ShardBoard` | the Recover action and the snapshot pill take a row each and wrap |
| ≤767 | `CommandPalette` | The Esc button has a minimum touch area of 40 × 40px. |
| ≤560 | `Layout` | Page padding shrinks. |
| ≤560 | `ShardBoard` | matrix padding shrinks |
| ≤480 | `CommandPalette` | the row hint drops under the label and the label wraps instead of truncating |

Snapshots swaps its table for cards below 1280px (`useViewportClass`: phone and
tablet), not by CSS: both would otherwise sit in the DOM and duplicate every
button. Finished and Version show only from 1560px (`useMinWidth` in the page,
also JS, so the progress row's `colSpan` matches the real columns). Its toolbar
wraps with a flexing name filter; cards get a sort select since the header is gone.

- **Hide columns by class.** Using `:nth-child` breaks when columns move.
- **Keep hidden values accessible.** The node dialog shows Uptime and
  Version. The snapshot detail dialog shows Finished and Version. On phones
  let the node name row wrap so the button that opens the dialog stays usable.
- **Below 768 (phone) a Nodes row becomes a card**: `thead` hides, each `td`
  names itself from its `data-label`, and the node name with Exclude heads the
  card. Heap and disk sit side by side, then CPU and load (`2.9/8`), each with
  a bar (`.cellBar` for the two that are plain numbers on wider screens), then
  shards. The order select and role filters stay above the cards. Tablets
  (768–1279px) keep the table and hide only Uptime and Version. Keep Load
  and CPU visible at every width. Tests check each node at 390px and 768px.
- **Snapshots caps its content at `--page-max-width`** (tokens.css, shared with
  Nodes) — toolbar, chips, card and restore banner all read it, or they'd
  disagree in width. It's `max-width`, deliberately: below it the ordinary
  responsive rules must keep working.
- Apply width caps to individual pages. A `max-width` on `.content` in
  `Layout.module.css` crops the shard matrix on wide screens.
- **The Snapshots table is `table-layout: fixed`, every column but the name has
  a width** (`COLUMN_WIDTHS` on the `<col>`s in `SnapshotsPage.tsx`), so paging or
  sorting never shifts columns and the name takes what the page cap leaves. The
  widths are what one-line cells need (a timestamp is 19 mono characters, 184px
  with padding); re-measure when a column is added. Once the name is dragged the
  table takes `width: 0` and is as wide as its columns. A
  progress row for a running snapshot spans the table (`colSpan` follows the
  visible columns), because the bar's detail line needs more than the State
  column.

### Names that identify objects

Index, snapshot and node names are shown with `TruncatedName`, never cut by a
plain `text-overflow` on the whole name: names share long prefixes and differ
only at the end (`nginx-ingress-controller-access-logs-2026.11.10`), so a head
cut that eats the tail makes columns indistinguishable.

- `TruncatedName` splits the name with `splitName` (`src/nameTail.ts`) into a
  head that ellipsizes and a tail that never shrinks. The tail is the first
  that matches: a date (`2026.11.19`, `2026-11-19`, `2026.11`) with everything
  after it, up to 24 characters (`logs-2026.11.19-app` keeps `-2026.11.19-app`,
  `...-2026.11.19-000001` keeps the counter too); a rollover counter
  (`-000123`); the last `-`/`.`/`_` segment, at most 16 characters, separator
  included. No tail when it would be the whole name. `e2e/name-tail.spec.ts`
  pins the cases. In the Matrix (`stacked`) the two spans wrap: one line when
  the name fits, the tail under the head when it does not. Pure CSS (flex, two spans), no measuring, so it costs nothing
  per poll. When the box is narrower than the tail itself the tail is cut
  rather than spilling into its neighbour.
- Its root carries `data-identity` (render checks hold such names to a higher
  standard), `data-tooltip` with the full name, and `aria-label` with the full
  name: the two spans are block-level flex items and would otherwise read as two
  words ("name -000123") in the accessible name of the button around them.
- `tooltip={false}` when an ancestor already carries the tooltip (the node name
  button in `NodesTable` and compact node headers in `IndexFirstTable` add a
  hint or the node's figures to the name).
- The parent only has to give the name a width; `TruncatedName` is
  `width: fit-content; max-width: 100%`, block-level so an underline on the
  parent button reaches it. Its tooltip is drawn by `TooltipLayer`, so an
  `overflow` on the parent does not clip it.
- Where a name's text is not truncated (dialog titles break with
  `word-break`), keep it plain.

### Node load and thresholds

Load is shown and judged per core: `load1m / cpuCores * 100`, in percent, so a
node at 9.6 on 8 cores reads 120%.

- Thresholds are cerebra's own config like heap and CPU: `heapWarnPercent`
  70 / `heapDangerPercent` 85, `cpuWarnPercent` 70 / `cpuDangerPercent` 85,
  `loadWarnPercent` 70 / `loadDangerPercent` 100 in `config.yaml` (chart values
  `thresholds.*`, ConfigMap `05-cm.yaml`). `elastic.Thresholds` carries them
  into `models.ClusterHealth`, so the overview payload brings the cluster's own
  tuning to every view, and `types.ts` mirrors the fields by hand. Disk uses the
  cluster's watermarks, not these.
- `src/nodeMetrics.ts` (`getNodeMetrics(node, health)`) is the one place levels
  are decided. For disk, heap, CPU and load it returns `value`, `percent`,
  `level` ("ok" | "warn" | "danger", at or above the threshold), the thresholds
  and a short `label` ("87%", "9.6/8"); unparsed or unknown readings (no core
  count) are `ok` with label "—". Do not compare against thresholds anywhere
  else.
- `waiting` is true when load is at warn or above while CPU is below its warn
  level: threads are waiting, not computing. The backend has no iowait, so the
  UI may say "usually on disk I/O, GC or locks" but must not claim I/O.
- `getNodeStress` (`src/indexPrefix.ts`, the Overloaded mode and the row
  badge) is built on it and counts DISK, HEAP, CPU and LOAD; the badge reads
  e.g. "LOAD 120%".

### Polling

`useOverview` polls every 10s (1.5s while a shard is relocating or initializing)
and keeps `lastSuccessAt`. When a poll fails after data was shown, `OverviewPage`
keeps the data and draws `StaleBanner` (`data-e2e="stale-banner"`): "Data is
stale - last updated N ago" plus the error, cleared by the next success. A
failure before any data still replaces the page with the error.

For snapshot lists and active snapshots, `/api/me`
carries `polling.snapshotListSeconds` and `polling.snapshotProgressSeconds`
(from `snapshotCache.refreshIntervalMinutes` and
`snapshotCache.progressPollSeconds`). The constants in `SnapshotsPage.tsx`
are fallbacks used only until `/api/me` answers.

Restore tracking uses a separate timer in `src/hooks/useRestoreTracking.ts`.
It polls every two seconds for up to `polling.restoreProgressLimit` indices
across the page. Discovery runs on entry and refills free slots at least
30 seconds apart.

The Snapshots page also polls for two kinds of snapshot data.

- **The list** uses the cache refresh interval (five minutes by default).
  With caching disabled the server fetches the list on demand.
- **Progress**, at `progressPollSeconds` (15s), and only while the list says
  something is `IN_PROGRESS`. It calls `GET /api/{host}/active-snapshots` →
  `_snapshot/_status` **without a snapshot name**, which returns every
  running snapshot across all repositories in a single request. When a
  running row has no matching active snapshot, reload the selected list
  with `recheck=true`. Keep polling until the listing confirms completion.
  Match UUIDs when available and keep open details on the same snapshot.

Implementation details

- `_snapshot/_status` is cluster-wide, so its rows carry a `repository`
  field — match on it, since two repositories can hold a snapshot of the same
  name.
- Progress percent comes from **bytes**, not `shards_stats.done/total`: a
  shard flips from 0 to 1 only when it finishes, so a single-shard index
  would read 0% for its whole upload and then jump to 100%.
- Use `api.snapshotStatus` in `SnapshotDetailModal` for the per-index
  breakdown. The cluster-wide response omits it.

### Tooltips

`TooltipLayer` (mounted once in `main.tsx`) draws the tooltip of every element
with a `data-tooltip` attribute; call sites only set the attribute.

- The Popover API keeps the tooltip in the browser's top layer, clear of
  `overflow` clipping and sticky headers. Reopen it on each new anchor to
  stay above any open `<dialog>`. Fix clipping in `TooltipLayer` and leave
  the container CSS alone.
- Placement: above the anchor with a 6px gap, flipped below when there is no
  room, shifted along the edge to stay 8px inside the viewport.
  `data-tooltip-pos="below"` prefers below; `data-tooltip-align="start"|"end"`
  aligns an edge instead of the center. Both are hints, the viewport still wins.
- Hover is read from the `:hover` chain on pointer events plus a 200ms poll,
  not from `pointerover` alone: disabled buttons, whose tooltip says why they
  are disabled, get no pointer events in some browsers. Keyboard focus shows it
  only for `:focus-visible`. A press or Escape hides it until the pointer leaves.
- `white-space: pre-line`, so a literal `\n` forces a break. Several tooltips
  read "action\nconsequence" as two sentences; prefer the break over an em dash
  in any two-part tooltip.
- **A hyphenated run with no spaces (an index name, say) needs a real wrap
  point**, not just `overflow-wrap`: `width: max-content` sizes such a run at
  its unbroken width regardless of wrap CSS, since intrinsic sizing ignores
  it. Names go through `TruncatedName`, whose tooltip is the plain name.
- The render harness checks every tooltip state: the layer must open for the
  hovered anchor and stay inside the viewport (`tooltip-clipped`).

## Known gotchas

- **SortableJS + React DOM conflict**: SortableJS mutates the DOM directly on
  drop; `ShardBoard`'s `onEnd` manually reverts that mutation before letting
  React's state update drive the real re-render, or the next reconciliation
  pass crashes on `removeChild`.
- **Shard chip click vs. drag**: SortableJS can fire a trailing `click` right
  after a drag completes. A `justDraggedRef` flag (set in `onEnd`, cleared on
  the next tick) makes the chip's `onClick` bail out — without it, every drag
  also pops up the shard detail popover for whichever chip the cursor lands on.
- **Shard matrix column widths are computed in JS, not CSS**, and snapped to a
  whole number of shard chips (`CHIP_WIDTH`/`CHIP_GAP`/`CELL_PADDING`/
  `CELL_BORDER` in `ShardBoard.tsx` mirror the same values in
  `ShardBoard.module.css` — change one, change both) — otherwise `width: 100%`
  leaves a stripe of unused space after the last chip in every cell. A
  `ResizeObserver` fits 3–16 index columns per page. Automatic sizing starts
  at 150px per column and aims for four chips per row, or two with shard
  sizes visible. A manual width override can range from 80px to 600px.
- **The matrix table needs an explicit width — the sum of its own columns.**
  `table-layout: fixed` only honours declared column widths when the table
  itself has a width. With `width: auto`, a long index name can exceed the
  width assigned by `ResizeObserver`. At a 1600px viewport, a table with
  1308px of declared columns measured 1651px. Summing the column widths
  keeps the table edge aligned with the last index.
- **The matrix's `ResizeObserver` must measure the parent, not the card it
  lives in.** An oversized table stretches the card, so measuring the card
  feeds the overflow back as available space.
- **A truncation chain breaks at its weakest link.** `text-overflow: ellipsis`
  needs an unbroken `overflow: hidden` + `white-space: nowrap` + `min-width: 0`
  chain down to the text; one container that can't shrink below its content and
  the inner element truncates itself while its parents grow instead.
- **`position: fixed` resolves against the viewport, not a dialog.** A fixed
  footer inside a `<dialog>` hangs off its edges — `PendingChanges` sits in the
  dialog's own footer for this reason.
- **A `<dialog>` opened with `showModal()` lives in the browser's top layer**,
  where `z-index` doesn't apply. Escape handling must respect nesting too: a
  global `window` keydown listener fires with another dialog stacked on top and
  closes both at once. Route it through the shared `Modal`, or at minimum bail
  out when `document.querySelector("dialog[open]")` finds one.
- **Dialogs with unsaved edits confirm an explicit close and ignore backdrop
  clicks outright** rather than prompting on a stray one. Cluster settings,
  index settings and snapshot repository settings all follow this; match it in
  any new editing dialog.
- A closed index still returns real (`STARTED`, assigned) shard rows from
  `_cat/shards` on versions/distributions without `expand_wildcards` support for
  that endpoint. Don't rely on `_cat/shards` excluding or marking closed indices
  either way — `ShardBoard` filters them itself via `IndexSummary.status`
  (`_cat/indices`, which does reliably carry it).

## React state and effects

- Keep the lazy initializers `useState(defaultName)` in `CreateSnapshotModal.tsx`
  and `useState(readStoredTheme)` in `useTheme.ts`. React calls the functions
  on mount.
- In `RestoreSnapshotModal.tsx`, `useState<string[]>(snapshot.indices)`
  initializes the selection on mount. Resetting it on each poll would
  discard the user's selection.
- In `ShardBoard.tsx`, dependencies such as
  `visibleNodes.map((n) => n.name).join(",")` are strings. React compares
  them by value so Sortable only resets when the nodes or indices change.
  Read `shardsByKey.current` when `onEnd` fires to get the latest data.
  Adding `shards` to the dependencies would recreate Sortable on every poll.
- **Index settings drafts.** Keep only explicitly edited values in `edited`.
  Toggling "Show defaults" refetches the base. Copying all settings into the
  draft can silently overwrite changes made by another operator.
- **Page clamping** — `ShardBoard.tsx` and `SnapshotsPage.tsx` both compute
  `clampedPage` during render and have an effect that only writes when the two
  actually differ. That guard is what stops it looping.
- **Snapshot polling.** Schedule one timer per loop after the previous
  request completes. The stable `refresh` callback invokes `loadRef.current`.
  A manual refresh aborts a pending list request and removes its timer.
  Switching repositories also clears old rows and dialogs.

## Browser coverage

- Playwright covers shard gestures and filtering in `overview-coverage.spec.ts`,
  snapshot operations in `snapshot-coverage.spec.ts` and 401 navigation,
  permissions and keyboard access in `shell-coverage.spec.ts`. Use the dev providers
  to check real group claims and SSO reuse after local logout.
