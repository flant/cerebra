# React application

See the [frontend guide](../AGENTS.md) for responsive layout, polling,
tooltips and known browser behavior. Consult the [backend guide](../../../internal/AGENTS.md)
when changing API behavior or interpreting relocating shards.

## Architecture

### Frontend (`web/frontend/src/`)

React + TypeScript + Vite, plain CSS Modules (no Tailwind/UI kit).
`react-router-dom` for routing, `sortablejs` for drag & drop.

- `App.tsx`: `/` redirects to the first host available to the account. `/:host` (inside
  `Layout`) has routes for `overview`, `nodes`, `templates` and
  `snapshots`. Cluster roots, unknown routes and routes the user cannot read
  open the first page permitted by the current role. Cluster and index
  settings open as dialogs.
- `components/Layout.tsx` renders the top bar (`<header>`).
  - The brand shows a 34px mark and name. The server version appears in
    the logo tooltip and account dialog. Show the cluster `<select>` only
    when the user has access to multiple clusters.
  - The Jump button opens the command palette. Keep it 16px from the nav
    links to distinguish it from a tab. Show the shortcut glyph only under
    `(hover: hover) and (pointer: fine)`.
  - The theme toggle precedes the account button (`data-e2e="identity"`)
    and Log out (`/auth/logout`). `src/identity.ts` derives initials and a
    display name from the login ("jane.doe@…" becomes "Jane Doe"). The tooltip
    includes the full login and role. `IdentityPopover` shows name, login,
    role, permissions, version and Log out.
  - From 1360px the bar fits in one 56px row. At 768–1359px the brand,
    cluster selector and account controls share the first row. Navigation
    and Jump take the second.
  - On phones (below 768px, `useViewportClass`) a single row holds the mark,
    cluster selector and 40px menu button (`data-e2e="phone-menu-button"`).
    `components/PhoneMenu.tsx` uses a native `<dialog>` (`data-e2e="phone-menu"`)
    for the bottom sheet with pages, theme, account and Log out. The Jump
    button is hidden and Ctrl/Cmd+K remains available.
- `components/BrandMark.tsx` defines the open bezel for the top bar and
  the filled disc for the tab icon, which stays legible at 16px. Keep
  `public/favicon.svg` in sync with the disc and the login page's inline
  SVG and three `--chip-*` tokens in sync with the top bar mark.
- `components/ShardBoard.tsx` renders the shard-allocation card.
  Its header row holds the title, the Recover action and
  the snapshot-cache pill. `data-e2e="overview-toolbar"` is one left-aligned
  wrapping run: the node and index filters, the backup filter, the pills, the two
  sort controls and a Reset slot that is always laid out (hidden, not removed,
  so the selects do not move when the first filter turns on; pills keep one font
  weight for the same reason); the Table/Matrix switch ends the toolbar and the
  Matrix pager (`data-e2e="matrix-pager"`) sits right after it. A status bar
  above both views counts relocating, initializing and unassigned shards, each in
  its chips' colour and led by a swatch in their line style (relocating solid
  yellow, initializing dotted cyan, unassigned dashed red). The Table is
  `IndexFirstTable`; the Matrix (nodes × indices) is in this file, with drag &
  drop relocate via SortableJS, a `ResizeObserver`-driven column count with
  pagination, ghost columns on a partial last page, and a synthesized ghost chip
  on a RELOCATING shard's destination node (see the backend guide).
  - **Matrix density.** Node rows are about 48px: the name line (name, stress
    reason, `WaitingMarker` when `getNodeMetrics().waiting`, shard count) and one
    line of four mini bars (heap, disk, cpu, load, 10px labels; a node column
    dragged under ~232px stacks them two by two down the columns, heap over
    disk and cpu over load, by a container query) judged by
    `getNodeMetrics`, so levels and the load-per-core scaling match the Nodes
    page. The node's attributes and shard count are the name's `data-tooltip`
    (`nodeTooltip`). Columns are `container width / 150px` at least, up to 16,
    with 4 chips per row at minimum; the pager is in the toolbar, so nothing sits
    above the header row but the status bar. Header cells, the Node corner
    included, use `--color-bg-sunken` like the Table's. The render harness
    asserts 12 node rows on screen at 1920x1080 on L (`e2e/states/matrix.ts`).
  - **Phones.** The Matrix is not offered below 768px: no toggle, no pager, the
    view is the Table (its card list); `viewMode` is forced to "table" by
    `useViewportClass`. The Recover action and the pill take a row each and wrap
    their text (min-height 40px). `ClusterHealthSummary` shows its stats in two
    columns and abbreviates the document count (26.1b, exact value in
    `data-tooltip`).
- `components/ShardContextMenu.tsx`: the right-click menu on a chip. It opens
  beside the chip (right, else left, else below or above), never over it, 8px
  clear of the viewport edges, and the source chip carries `data-menu-source`
  (an outline, `index.css`) while the menu is open. The node list shows a node
  count ("30 nodes", "3 of 30" while filtered), a thin scrollbar and a fade at
  the foot while more rows are below; scrolling the list must not close the
  menu, so the scroll listener ignores events from inside it. The filter is not
  focused on a touch screen. On phones it is a `Modal variant="sheet"` with 44px
  rows. The menu finds its chip from the point the callers pass
  (`elementFromPoint`, then the focused element), since `IndexFirstTable` hands
  over only coordinates.
- `components/ShardPopover.tsx`: click a shard chip to see its raw `_cat/shards`
  row as JSON, plus a `_cat/recovery` row if the shard has an active recovery.
- `components/IndexDetailDrawer.tsx` and `ShardPopover.tsx` open through
  `Modal variant="details"`, which picks the presentation by viewport class: a
  centered popup on wide screens (from 2200px a right drawer is far from the
  clicked row), a right drawer on desktop and tablet, full screen on phones.
  The dialog carries `data-presentation`; the index panel also `data-e2e=
  "details-panel"`. While it is open the index's Table row, phone card or Matrix
  column has `aria-current="true"` and an accent highlight. The panel holds stats,
  aliases, a snapshots summary, a settings link, the snapshot-gated delete guard
  (UI courtesy; the real guard is server-side) and the actions
  (`data-e2e="index-actions"`) in four labelled groups, each `data-risk`: safe
  (Refresh, Clear cache; Open on a closed index), heavy (Flush, Force merge:
  warning outline), disruptive (Close index: warning solid) and destructive
  (Recover as empty, Delete index: red outline). Close index, Flush and Force
  merge open a `ConfirmDialog` naming the index and the consequence before any
  request; Delete keeps its typed confirmation. There is no bare "Close"
  action: the header's `aria-label="Close"` button is the only way to dismiss.
  On phones the panel also lists the index's shards per node (`data-e2e=
  "details-shards"`, P/R chips with their state), read from
  `hooks/overviewShardsContext.ts`, which `OverviewPage` fills from the last poll
  so the panel needs no props from `ShardBoard`. `Modal variant="sheet"` is the
  bottom sheet for phones and a plain modal elsewhere.
- `components/IndexFirstTable.tsx` lays out with `table-layout: fixed` and a
  `<colgroup>` from `hooks/useIndexColumnWidths.ts`: Index fits its widest
  visible name (canvas `measureText` in the cell's font; each row's
  `[data-index-label]` fills what the row's fixed parts leave, so cell minus
  label is that fixed part at any width) within [220px, min(480px, 40%)], and
  it is re-measured only when the visible names change or web fonts arrive.
  Size and Shards take fixed widths, node columns share the rest, and the
  table's inline `min-width` turns the shortfall into horizontal scroll with a
  visible scrollbar and a right-edge fade. Every column has a `ColumnResizer`
  handle, node columns (`node:<name>`) and Unassigned included; a dragged node
  column keeps its width and the undragged ones share the rest; with every node
  column set the table takes `width: 0`, so the fixed layout makes it exactly
  as wide as its columns. Widths persist in `localStorage`
  (`cerebra.indexTable.columns.v1`). Covered by `e2e/interactions/columns.spec.ts`.
- **Column resizing, every table.** `components/ColumnResizer.tsx` is the one
  handle: drag (restyles the column's `<col>`, found by position among the
  header cells that have a box, so a `display: none` column does not shift it;
  the table re-renders only on release), double-click or Enter for the default,
  arrow keys by 16px; a press without movement commits nothing. `onStart` gets
  every header width before the first change, `onEnd` fires after each drag,
  `onLive` replaces the live update for columns that move together. Hovering
  the header row shows every handle as a faint line. Separators are not in the
  DOM checks' interactive set. `hooks/useColumnOverrides.ts` keeps one table's
  widths per browser (capped at 200 keys, node names come and go). Keys:
  `cerebra.indexTable.columns.v1` (Table), `cerebra.matrix.columns.v1` (`node`,
  and `index`, one width for every index column that also sets how many fit a
  page), `cerebra.nodesTable.columns.v1`, `cerebra.snapshotsTable.columns.v1`.
  `hooks/useFrozenColumns.ts` serves the Nodes table, which is laid out by its
  content: untouched until the first drag, then a fixed layout with the widths
  the automatic one gave and the dragged ones on top; it is off on phones,
  where the table is cards. The automatic widths are read again (one automatic
  render before paint) when the area width, the node set or the web fonts
  change, and never while fonts load. **Always from a new `<table>`
  (`tableKey`)**: Chromium keeps a table that was laid out fixed at its fixed
  widths when it goes back to the automatic layout in place (measured: 1239px
  instead of 1698px, even with an inline width), so an in-place measurement
  reads the old widths back. With every dragged width reset the table stays
  fixed at the automatic widths until the next fresh measurement. Nodes and Snapshots tables sit in
  a `.tableScroll` with `overflow-x: auto`, the cards clip to their corners.
  - **Node headers** (`data-e2e="node-header"`, `data-node`): name, disk bar with the
    low-watermark tick, then two lines of labelled readings paired down the
    columns, `heap` `cpu` / `disk` `load x.x/N` (`[data-metric]`; heap over disk,
    cpu over load, like the Matrix), each coloured by its `getNodeMetrics`
    level; `waiting` adds the shared `WaitingMarker` next to load. Node columns
    are 120px minimum (the space after a label is narrowed to fit), so 10 show
    at 1920 on the L fixture and 2 at 768, which the table states assert. Shard
    chips in a relocating, initializing or unassigned state reuse the Matrix
    classes from `ShardBoard.module.css` (solid yellow, dotted cyan, dashed red),
    as do the details' shard chips and the phone cards' state counts.
  - **Group view**: a series row shows total size, "-" under Shards and its own
    labelled "Backed up n/m" cell (`data-e2e="group-backup"`, amber unless every
    index is held) with a one-line "Click to expand/collapse" (the whole cell
    toggles). `ShardBoard` does not pass the sort down, so the table infers it
    from `indexNames` (size when sizes run monotonically, else name, direction
    from the ends) and places each group by its total size or prefix.
  - **Phones** (`useViewportClass() === "phone"`): `IndexFirstTable` renders
    `IndexCardList` (`data-e2e="index-cards"`) instead of the table, one card per
    index with name (`TruncatedName`), health, size, P/R, backup marker and
    unassigned/relocating/initializing badges; the whole card is the 40px+ touch
    target and opens the details. Groups are not shown there.
- `components/NodesTable.tsx` + `NodeThreadPools.tsx`: node list with heap/disk/
  CPU/load and a node modal (thread pools, memory) opened from the node's
  name — a side drawer from desktop/tablet width up (`Modal variant="details"`),
  matching the index/shard details panel; a centered popup from `wide` and
  fullscreen on phones. The modal is also where the columns the table drops at
  narrow widths stay reachable — see Responsive layout. All levels come from
  `getNodeMetrics` (`src/nodeMetrics.ts`):
  - **Highlighting**: a node with heap, disk, CPU or load-per-core at warn or
    danger gets a 3px marker on the row's left edge in the worst level's colour
    (`data-e2e="overload-marker"`, `data-level`, `data-metrics`), and the
    offending values are coloured, not only their bars. Load is `load/cores`
    (`2.9/8`) judged per core. When `waiting` is set (load at warn+ while CPU is
    below its warn level) a small hourglass with `data-e2e="waiting-marker"`
    sits next to the load; its tooltip says the threads are waiting, usually on
    disk I/O, GC or locks (the backend has no iowait, so it does not claim I/O).
  - **Ordering**: the `data-e2e="nodes-order"` select offers "Problems first"
    and the column keys; every metric header sorts too. Metric keys sort by the
    judged value (load per core, not the raw average) and start descending, a
    name starts A to Z. "Problems first" (`src/nodeProblems.ts`) ranks by the
    worst metric: danger before warn, then by points past that level's
    threshold, then by name; the direction button is off for it.
  - **Exclude** is a warning-outline button that always ends the name row
    (outside `.nodeIdent`, so the name and badges never move it; also the card's
    top right on phones). It opens a `ConfirmDialog` naming the node and saying
    its shards will be moved away; nothing is written until confirmed.
    "Include back" is not confirmed.
  - Role chips show one letter and the full role name in `data-tooltip`.
    Use full-contrast text and borders with a raised background so chips
    stay visible against a sunken row on hover.
- Index and component templates share `pages/TemplateSection.tsx` for
  listing, filtering and deletion. `components/TemplateModal.tsx` renders
  both dialogs. `hooks/useTemplateEditor.ts` loads the draft, tracks edits
  and saves with the original revision. Keep pattern matching, component
  order and preview in the index template components.
- `components/DefinitionEditor.tsx` provides `useDefinitionEditor` for the
  index and component template dialogs. Form and
  JSON share one draft. Preview, export and save must use the
  current valid draft. Keep invalid text editable and leave the draft intact
  if a local import fails. Readers can switch views and export. Writers
  can import into either view and must save explicitly.
  Use `Modal variant="editor"` to keep the wide popup and its controls in
  place across view changes. Reserve the × column for the toolbar only.
  The JSON textarea uses the full content width. Smaller viewports use
  the same drawer or fullscreen layout as `variant="details"`.
- Use one OpenSearch PUT body per `<name>.json` file. Keep the dialog's name
  and original revision separate from the definition. `templateDefinition.ts`
  converts native template fields to and from the API model and flattens
  nested settings to dotted keys when reading JSON. Preserve
  `composed_of` order, metadata, aliases, fields outside the form and exact
  numbers.
- `TemplateBodyEditor` pins the Settings and Mappings actions within each
  section in both template forms. Reveal the added key or path, including a
  child inserted after its siblings. A removal must leave focus alone.
- `pages/SnapshotsPage.tsx`: repository picker, state filter
  chips, snapshot list (a table from 1280px, cards below), create/delete/restore,
  client-side pagination (10/25/50/100, default 25) and two polls (see [Polling](../AGENTS.md#polling)).
  The Size column (between Shards and Started) reads
  `SnapshotInfo.totalBytes`, absent for anything but a `SUCCESS` snapshot or one
  the cache hasn't sized yet — rendered as "—", never a request of its own.
  Supporting modals: `CreateSnapshotModal`, `RestoreSnapshotModal`,
  `SnapshotDetailModal`, `SnapshotSettingsModal`, `SnapshotCoveragePopover`.
- Snapshot list conventions, shared by the table, the cards and both dialogs:
  - **Formats**: `formatTimestamp` (`YYYY-MM-DD HH:mm:ss`, local time) with
    `isoUtc` as the `data-tooltip`, and `formatDuration`, all in `format.ts`.
    Time, duration, shard and progress cells are `white-space: nowrap` and carry
    `data-nowrap`; the table sets widths for those, the snapshot name takes the
    rest.
  - **State colours** come from `snapshotTone` (`format.ts`) and are drawn by
    `SnapshotStateBadge` in the list and in the detail dialog: FAILED danger,
    PARTIAL warning (amber, with the failed-shard count in the same tone),
    IN_PROGRESS neutral with a spinner, SUCCESS success. Don't map PARTIAL to red
    or IN_PROGRESS to amber.
  - **Filters**: chips `data-e2e="snapshot-state-filter"` with
    `data-state="all|failed|partial|in_progress"` and counts over the whole
    repository (a chip with no snapshots is disabled unless active). The warning
    chip (`data-e2e="snapshot-uncovered-warning"`) counts user indices (not
    starting with `.`) whose `hasSnapshot` is false in the overview, i.e. held by
    no `SUCCESS` snapshot in any repository.
  - **Row actions**: Delete is a red outline 12px from Restore; Restore is
    disabled with the reason in `data-tooltip` for FAILED, IN_PROGRESS, empty and
    unpermitted snapshots. The restore banner's button reads "Cancel restore"
    (red outline). Only active targets can be cancelled. The server checks
    `snapshot:read` and `index:delete` and verifies active snapshot recovery
    before each delete. The server computes restored names from the source
    list and optional literal prefix.
  - **Restore dialog**: the primary button reads "Restore N indices (size)",
    size summed from `useSnapshotSizes` (the per-snapshot `_status`, also used by
    the detail dialog). An index is marked "exists" (and blocks the button) only
    when the name it would be restored under exists: renaming off and the name
    exists, or renaming on and `prefix-name` exists. The rename toggle is
    `data-e2e="restore-rename-toggle"` and the index name `data-e2e="restore-index-name"`.
  - **Dialogs on phones**: titles use `BreakableName` (a `<wbr>` after dots,
    dashes and underscores, never mid-word); index rows are one compact row each
    (name, size, "on cluster" label); the filter takes its own row. The detail
    dialog's index list grows with the screen (`85vh` minus the dialog's ~400px)
    with edge shadows as the scroll cue and a "1–N of M" counter; its facts are a
    fixed 3x3 grid so no cell is left alone.
- `pages/ClusterSettingsPage.tsx` and `pages/IndexSettingsPage.tsx` export
  dialogs. Keep their setting groups, defaults and write payloads separate.
  `components/SettingsDialog.tsx` handles filtering, save feedback and the
  inline `PendingChanges` footer. Both use a top-aligned 860px modal so the
  key column can fit long paths. The index editor reserves the footer.
  The cluster editor shows it for pending edits or a save message.
  `hooks/useDiscardChanges.tsx` also guards the snapshot settings dialog.
  Ignore backdrop clicks while dirty and confirm an explicit close.
- `components/Modal.tsx`, `ConfirmDialog.tsx`, `AffectedShardsModal.tsx` and
  `RecoverUnassignedModal.tsx` share dialog infrastructure. `Modal` takes
  `width` (number or `"auto"`), `align` (`"center"` | `"top"`), `role` and
  `disableBackdropClose`. Any truthy `footer` reserves a strip. Keep the
  settings diff inside this strip so it stays within the dialog.
- `components/CommandPalette.tsx`: the Jump dialog (Cmd/Ctrl+K). A row is a
  grid of group badge, label, hint and an Enter marker; the label is never
  ellipsised before the hint (the hint is the part with a cap and an ellipsis,
  and under 480px it moves to a second line). The active row carries an accent
  bar, a tinted background and a visible "↵" at every width.
- `components/MultiSelectFilter.tsx`: the Grafana-style "Filter nodes…" /
  "Filter indices…" controls in `ShardBoard`. Typing narrows the option
  list; only selected options actually filter, so nothing selected means "show
  everything". **Select all** (shown only while the search box holds text)
  adds just the currently-matched options to the selection, leaving anything
  selected outside the filter alone — it never silently pulls in options the
  filter is hiding. The popover is as wide as its longest option up to 480px
  and its list grows with the window (`clamp(240px, 60dvh, 640px)`); on phones
  it is a `Modal variant="sheet"` (`data-e2e="filter-sheet"`) with 44px option
  rows and no autofocus on the search field (it would raise the keyboard over
  the list).
- `components/ClusterHealthSummary.tsx` opens cluster settings from the
  Overview health card. Use colour, spacing and a divider to distinguish
  the two tiers of figures. Keep the font size consistent within a row
  so line heights and baselines stay aligned.
- Design tokens live in `styles/tokens.css`. The theme is Dark unless the
  operator picks Light or System: the choice is persisted to `localStorage`
  (`cerebra-theme`) and set as `data-theme` on `<html>`, System removes it and
  follows `prefers-color-scheme`. `index.html` ships `data-theme="dark"`, so
  the first paint matches the default. Toggled (Dark, Light, System) via
  `components/ThemeToggle.tsx` + `hooks/useTheme.ts`. The light
  theme has white cards (`--color-bg-raised`) on a grey page; muted text is
  at least 4.5:1 against every surface, `--color-border-interactive` at least
  3:1, and `--color-yellow` is an amber, not an olive, so a warning reads as
  one. Check the pairs when touching either theme's values.
  **Keep the login page in sync.** Go renders the dark-only login page
  from an inline `html/template` in `internal/authn/login.go` before React
  loads. Update its palette and logo alongside `styles/tokens.css` and
  `BrandMark.tsx`. Check login contrast separately.
  Keep the Cerebra mark above the form. Center the text in each OIDC
  sign-in button and omit provider logos.
  Center outage messages and check the longest one (Keycloak) at 320px and
  wider. Keep it on one line at the default text size and allow wrapping with
  larger fonts.
- Hover tooltips use `data-tooltip="..."`, drawn by `TooltipLayer`, not the
  native `title` attribute (which ignores dark mode). See [Tooltips](../AGENTS.md#tooltips).
- Separate component and utility exports for React Fast Refresh.
  Keep the provider in `hooks/useMe.tsx`, the context in `hooks/meContext.ts`
  and the hook in `hooks/useMeContext.ts`. Keep `isUnparsed` in
  `src/unparsed.ts` separate from `UnparsedValue.tsx`.
- Import `formatBytesShort` from `src/format.ts` for byte formatting.
- Use `components/TogglePill.tsx` (`<button aria-pressed>`) for all on/off
  controls. Avoid `<input type="checkbox">`. Use `variant="pill"` for
  standalone options and `variant="row"` in scrolling lists to keep
  long index names aligned and give them room.
- `api/client.ts` + `api/types.ts`: the only place that talks to the backend.
  `extractErrorMessage()` unwraps both cerebra's own `{"error": "string"}`
  responses and raw ES/OpenSearch error bodies (`{"error": {"reason": "..."}}`) —
  required, or an unhandled ES error object renders as `[object Object]` in an
  alert. On HTTP 401, `request()` navigates to `/` in production so the server
  handles sign-in. Vite serves the SPA directly, so development requests go to
  `/auth/login` with the current path and query in `returnTo`.
  Keep the `Permission` union in `types.ts` in sync with `config.AllPermissions`
  by hand.
