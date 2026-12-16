## MODIFIED Requirements

### Requirement: Index detail drawer
The system SHALL open from an index a details panel with health and open/closed badges, counts, size, aliases, a snapshot summary, maintenance actions gated by `index:write`, delete gated by `index:delete` and a link to the index-settings dialog.

Verification: renders of the panel for open, closed and unassigned indices in CI.

#### Scenario: Closed index
- **WHEN** the index is closed
- **THEN** only Open is offered among the maintenance actions

#### Scenario: Open index
- **WHEN** the index is open
- **THEN** Refresh, Clear cache, Flush, Force merge and Close index are offered

#### Scenario: Snapshot summary
- **WHEN** the coverage lookup finishes
- **THEN** the panel reads "Held by N snapshots", "Not held by any successful snapshot" or "Could not check snapshots"

### Requirement: Overloaded mode pins stressed nodes first
The system SHALL, when the Overloaded pill is active, order nodes by stress score so nodes over their disk (cluster watermarks), heap, CPU or load-per-core (configured) warn or danger threshold come first, and SHALL show the count of such nodes on the pill and the worst metric per node.

Verification: render of the Overloaded state on the 30-node fixture, which has a node over the load threshold with low CPU; a check asserts its LOAD badge.

#### Scenario: One node over the danger heap threshold
- **WHEN** a node's heap is above the danger percent and Overloaded is on
- **THEN** that node is listed first with a worst-metric badge

#### Scenario: Load over the threshold with idle CPU
- **WHEN** a node has load 9.6 on 8 cores (120%) with CPU at 12% and Overloaded is on
- **THEN** that node is among the stressed nodes with a "LOAD 120%" badge

### Requirement: Table view can group rollover series and show shard sizes
The system SHALL, with Group on in the Table, collapse indices that share a time-series or rollover prefix into one expandable row showing index count, total size, how many are backed up and the worst health, and SHALL, with Shard sizes on in either view, show each chip's size, the Matrix sizing its columns for the wider chips.

Verification: the `overview-shard-sizes` and `overview-matrix-shard-sizes` renders in CI; `extractIndexPrefix` has no test yet.

#### Scenario: Daily indices
- **WHEN** Group is on and `logs-2026.11.01` to `logs-2026.11.30` exist
- **THEN** they appear as one `logs-*` row that expands on click

#### Scenario: Sizes in the Matrix
- **WHEN** the Matrix is shown and Shard sizes is turned on
- **THEN** every chip shows its shard number and size, at least two chips fit a row, and fewer indices fit a page

## ADDED Requirements

### Requirement: Details panel adapts to the viewport and keeps its row highlighted
The system SHALL show the index details panel as a centered popup on wide viewports, a right-docked drawer on desktop and tablet and full-screen on phones, and SHALL keep the row it was opened from highlighted while it is open.

Verification: renders of the panel at every viewport class in CI; a DOM check asserts the highlight on the source row.

#### Scenario: Wide screen
- **WHEN** the operator opens an index at 2560px
- **THEN** the details open as a popup centered in the viewport and the index's row stays highlighted

#### Scenario: Desktop
- **WHEN** the operator opens an index at 1920px
- **THEN** the details open as a drawer docked to the right and the index's row stays highlighted

#### Scenario: Phone
- **WHEN** the operator taps an index at 390px
- **THEN** the details take the full screen with a visible close button

### Requirement: Index actions are grouped by risk and named for what they do
The system SHALL group index actions as safe (Refresh, Clear cache), heavy (Flush, Force merge), disruptive (Close index) and destructive (Delete index), style each group differently, and require a confirmation naming the index before Close index, Flush and Force merge.

Verification: render checks of the panel; a DOM check asserts no unlabelled "Close" action exists; manual run against a development cluster for the confirmations.

#### Scenario: Close index
- **WHEN** the operator clicks Close index
- **THEN** a confirmation naming the index explains that it stops indexing and search, and nothing is sent until it is confirmed

#### Scenario: Dismissing the panel
- **WHEN** the operator wants to dismiss the panel
- **THEN** the only control for it is the panel's own close button, which is not part of the actions group

### Requirement: A failed refresh marks the data as stale
The system SHALL, when an overview poll fails after data has been shown, keep the last data on screen and show a visible "Data is stale" warning with the age of the data and the error, until a poll succeeds.

Verification: a render state with the overview endpoint failing after a first success, in CI; the warning is asserted by a DOM check.

#### Scenario: Backend unreachable during an incident
- **WHEN** polls start failing 2 minutes after the page loaded
- **THEN** the page shows the last data with "Data is stale - last updated 2 minutes ago" and the error text

### Requirement: Table columns fit their content and can be resized
The system SHALL size the Table's Index column to the longest visible name within a cap, let the operator resize every column (Index, Size, Shards, each node column and Unassigned) by dragging its header edge, and remember the widths in the browser. Node columns nobody dragged share the width left over.

Verification: renders of the 30-node fixture at 1440 and 1920; Playwright drags Index and a node column, reloads and resets.

#### Scenario: Long names do not starve the node columns
- **WHEN** the longest visible index name needs 380px
- **THEN** the Index column is about 380px wide, not a fixed larger width, and the remaining width goes to node columns

#### Scenario: Width remembered
- **WHEN** the operator drags the Index column to 500px and reloads
- **THEN** the column is 500px wide

#### Scenario: A node column keeps its own width
- **WHEN** the operator narrows one node column by 80px
- **THEN** that column is 80px narrower, the other node columns share the freed width, and a double-click gives the column its share back

### Requirement: Compact node headers show disk, heap, CPU and load
The system SHALL show in every compact node column header, labelled and paired down two columns (heap over disk, CPU over load), the node's heap and disk use, CPU and load average relative to its cores, coloured by the same thresholds as the Nodes page.

Verification: renders of the Table at 1440 and 1920 with the 30-node fixture whose load differs from CPU; a DOM check asserts the four labels in each header.

#### Scenario: Busy node
- **WHEN** a node has load 7.2 on 8 cores and CPU 40%
- **THEN** its header shows "load 7.2/8" coloured as a warning and CPU 40% as normal

### Requirement: Matrix uses a compact density
The system SHALL draw Matrix node rows about 48px high with node attributes in a tooltip, show as many index columns as the width allows, and put the pager next to the Table/Matrix toggle.

Verification: renders of the 30-node fixture at 1440, 1920 and 2560 in CI; a DOM check asserts row height and that the pager sits within the toolbar.

#### Scenario: 30 nodes at 1920px
- **WHEN** the Matrix shows 30 nodes at 1920x1080
- **THEN** at least 12 node rows fit on screen and node attributes are available on hover

### Requirement: Matrix columns can be resized
The system SHALL let the operator resize the Matrix's Node column and its index columns by dragging a header edge, all index columns sharing one width that also decides how many indices a page holds, and remember both widths in the browser.

Verification: a Playwright test drags an index column wider and counts fewer index headers; the `overview-matrix-columns-resized` render.

#### Scenario: Wider index columns, fewer per page
- **WHEN** the operator drags an index column 120px wider
- **THEN** every index column takes that width, the page holds fewer indices, and a double-click brings the default back
