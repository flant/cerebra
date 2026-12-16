# Proposal

## Why

A render review of the redesigned UI (343 renders: 3, 10 and 30-node synthetic clusters, eight viewports from a
390px phone to a 2560x1270 desktop window, dark and light themes) found two ways to hit a destructive action by
mistake, tooltips cut off by scroll containers and sticky headers, a Table view that shows 4 of 30 nodes at 1440px
and none on a tablet, and screens that are unusable on a phone. Operators open cerebra during incidents, on whatever
screen they have, so a hidden or ambiguous control is an operational risk, not a cosmetic one. The same harness that
found these problems can keep them from coming back if it runs in CI.

## What Changes

- Destructive and disruptive actions are separated from safe ones, named for what they do and confirmed: "Close"
  becomes "Close index", Flush and Force merge are marked heavy, "Dismiss" on a restore banner becomes "Cancel
  restore", per-row snapshot Delete and node Exclude get danger styling; nothing destructive can be reached from a
  row whose identity is not visible.
- One tooltip layer replaces the pure-CSS `::after` tooltips: rendered above everything, it flips and shifts to stay
  inside the viewport and is never clipped by an overflow container or covered by a sticky header.
- Defined viewport classes (phone, tablet, desktop, wide) with layout invariants on every page: no page-level
  horizontal scroll, no overlapping or touching controls, floating layers inside the viewport. Phones get a
  monitoring-and-actions layout: one-row top bar with a menu, card lists, bottom sheets for filters and the shard
  menu, Table as an index list, Matrix hidden; actions go through the details panel with confirmation.
- Index and shard details open as a centered popup on wide screens (>= 2200px) and as a drawer below that; the row
  the details belong to stays highlighted.
- Table columns size to their content with a cap. Every column of every table (Overview Table and Matrix, Nodes,
  Snapshots) can be resized with the mouse, double-click resets; widths persist per browser. Compact node headers show
  disk, heap, CPU and load average.
- Matrix gets a compact density: ~48px node rows, attributes in a tooltip, as many index columns as the width
  allows, the pager next to the view toggle, index names truncated so their distinguishing tail stays visible.
- Nodes: overloaded nodes stand out (row marker, coloured values), problems-first ordering, load and CPU visible at
  every width.
- Load average becomes a first-class metric: judged per core against its own configurable warn and danger thresholds,
  coloured wherever it is shown, counted by the Overloaded mode, and flagged when it is high while CPU is low (threads
  waiting, usually on disk I/O), which CPU and heap alone never show.
- Snapshots: timestamps and counts never wrap, state colours match meaning (PARTIAL amber, IN_PROGRESS neutral,
  EXISTS only when a restore would really collide), state filter chips with counts, the restore button states how
  many indices and how much data it restores.
- The Overview warns when polling fails and the data on screen is stale.
- Top bar: the cluster selector only when there is a choice, the account as initials and a name (an e-mail login is
  no longer cut at the "@"), the version moved to the brand's tooltip and the account dialog.
- Smaller fixes: top bar spacing, header fill consistent between views, light-theme contrast, dark theme by default, the "primarys" typo,
  `AGENTS.md` brought in line with the code.
- A Playwright render harness with mocked API fixtures and DOM checks runs in CI and fails on layout regressions;
  renders are kept as CI artifacts for review.

## Capabilities

### New Capabilities
- `responsive-layout`: viewport classes, layout invariants that hold on every page and class, how each page adapts
  per class, and the render checks that verify them in CI.

### Modified Capabilities
- `web-ui-shell`: tooltips become a single collision-aware layer; the top bar gets spacing rules and a phone layout;
  the desktop-first layout requirement is replaced by `responsive-layout`; themes gain a contrast requirement and default to Dark;
  column resize handles behave the same in every table.
- `cluster-overview`: the Overloaded mode counts load per core; polling failures are shown; Table column sizing and resizing; compact node headers with load
  average; Matrix density, name truncation and resizable Matrix columns; index and shard details as popup or drawer by width with a highlighted
  source row; index actions grouped by risk with confirmations; restore-related labels.
- `nodes`: resizable columns; overload highlighting and problems-first ordering; load and CPU kept at narrow widths; load meters with
  their own thresholds and a high-load-low-CPU flag; Exclude confirmed and styled as disruptive.
- `snapshots`: resizable list columns; list columns that never wrap, state colours, state filter chips, row actions, restore summary,
  "Cancel restore" naming.
- `authentication`: in basic mode only a POST to `/auth/login` is a sign-in attempt; a HEAD gets the form instead of
  a failed login in the audit log.

## Impact

- Mostly frontend (`web/frontend/src`): Layout, IndexFirstTable, ShardBoard, IndexDetailDrawer, Modal,
  MultiSelectFilter, ShardContextMenu, CommandPalette, NodesTable, SnapshotsPage and its modals, `index.css`,
  `tokens.css`, the overview polling hook. Backend: two threshold settings (`loadWarnPercent`, `loadDangerPercent`)
  in the config, the chart values and the overview payload, next to the existing heap and CPU ones.
- New dev dependency `@playwright/test` (1.65.2) and an `e2e/` directory (fixtures, mocks, checks, render spec).
- CI: a job in the cerebra pipeline running the render checks in the Playwright image (renders as artifacts), and
  one running `go vet` and the Go tests on pull requests.
- `AGENTS.md` and the baseline specs are updated to match.
- Users see different layouts and labels; no settings or data migrate. Column widths are stored in `localStorage`.
