# cluster-overview Specification

## Purpose
Show cluster health and shard placement. See `index-management` for backup checks and `shard-operations` for moves and recovery.

## Requirements
### Requirement: One aggregated overview payload
Cerebra SHALL serve `GET /api/{host}/overview` under `cluster:read`. Required health, index, node or shard failures return 502.

Verification: `TestHandleOverviewAssemblesOnePayload` and `TestOverviewDistinguishesFailedHealthFromMissingDetails` check full and partial data. `overview-coverage.spec.ts` checks recovery from a 502.

#### Scenario: An optional overview request fails
- **WHEN** aliases, node enrichments or disk watermarks cannot be fetched
- **THEN** the response lists missing details in `unavailable` alongside usable data
- **AND** a malformed required health response still produces 502

#### Scenario: Healthy cluster
- **WHEN** the page loads
- **THEN** one request returns health, indices, nodes, shards and thresholds together

#### Scenario: Backend unreachable
- **WHEN** the backend cannot be reached
- **THEN** the response is 502 and the page shows "Failed to load overview" with the reason

#### Scenario: Payload contents
- **WHEN** the page loads
- **THEN** each index carries health, status, shard and document counts, size, aliases and a backed-up flag, and each node carries roles, heap, CPU, load, RAM, disk, uptime, version, attributes and shard count

#### Scenario: Watermarks set as absolute bytes
- **WHEN** the live disk watermarks cannot be converted to percentages
- **THEN** the defaults of 85% and 90% are used

### Requirement: Overlapping overview polls
The replica SHALL share an in-flight poll between authorized readers of one host. It SHALL cancel upstream work when the last reader leaves and discard completed results.

Verification: `TestOverviewSharesOnlyOverlappingPollsForOneHost` and `TestOverviewStopsAfterLastReaderLeaves`.

#### Scenario: Concurrent authorized readers
- **WHEN** requests for the same host overlap on a replica
- **THEN** the readers share one poll and its encoded result
- **AND** a later request after completion starts a fresh poll

#### Scenario: One reader disconnects
- **WHEN** two readers share a poll and one disconnects
- **THEN** the poll continues for the remaining reader
- **AND** if the last reader leaves before completion the replica cancels upstream work

### Requirement: A failed refresh marks the data as stale
The system SHALL, when an overview poll fails after data has been shown, keep the last data on screen and show a visible "Data is stale" warning with the age of the data and the error, until a poll succeeds.

Verification: `overview-stale` checks the banner. `overview adapts polls and recovers stale data` in `overview-coverage.spec.ts` checks the retained CPU reading, error and recovery.

#### Scenario: Backend unreachable during an incident
- **WHEN** polls start failing 2 minutes after the page loaded
- **THEN** the page shows the last data with "Data is stale - last updated 2 minutes ago" and the error text

### Requirement: The page polls adaptively and keeps the last good data
Overview SHALL poll every 10 seconds, every 1.5 seconds during RELOCATING or INITIALIZING, and immediately after an action. A failed refresh SHALL retain the last good data.

Verification: `overview-coverage.spec.ts` checks both intervals and error recovery in `overview adapts polls and recovers stale data`. `details-actions.spec.ts` checks cluster switching.

#### Scenario: Shard in flight
- **WHEN** a shard is relocating
- **THEN** the overview is re-read every 1.5 seconds until none is in flight, then every 10 seconds

#### Scenario: Switch clusters while an overview is loading
- **WHEN** the user switches clusters while the previous cluster's data is visible or a poll is in flight
- **THEN** the previous cluster's data and dialogs are discarded, and the previous poll cannot update the new page

### Requirement: Unreadable numbers are reported, not zeroed
The system SHALL keep unreadable numbers at zero and list their JSON names in the row's `unparsed` field. The UI SHALL show a muted placeholder for these fields. A closed index's empty document count SHALL remain unflagged.

Verification: `TestAtoiEmptyVsUnparseable` and `TestUnparsedFieldsAdd` cover parsing. `node facts, thresholds and unreadable values` checks the UI in `overview-coverage.spec.ts`.

#### Scenario: Garbled disk value
- **WHEN** a node's disk figure cannot be parsed
- **THEN** the disk meter shows the placeholder, not 0%

#### Scenario: Closed index
- **WHEN** a closed index reports an empty document count
- **THEN** it is not marked unparsed

### Requirement: Relocating shards appear on both nodes
The system SHALL split a RELOCATING shard's transition string into its source node (where it still serves) and `relocatingTo`, and the UI SHALL draw a non-draggable ghost chip on the destination node, so the shard neither vanishes from per-node counts nor looks targetless.

Verification: `TestSplitRelocatingNode` checks the split. `overview-coverage.spec.ts` checks source and ghost chips in both layouts.

#### Scenario: Move in progress
- **WHEN** a shard moves from node A to node B
- **THEN** the real chip stays on A and a ghost chip shows on B

### Requirement: Health summary card
The system SHALL show a health card with status, cluster name, active shards, average node disk use, index, node and data-node counts, document total, store size and disk capacity, and a link to the cluster-settings dialog.

Verification: `health totals and shortcuts` in `overview-coverage.spec.ts` checks totals, the low watermark, disk ordering and navigation. `overview-cluster-settings` opens settings.

#### Scenario: Disk pressure
- **WHEN** the average disk usage reaches the low watermark
- **THEN** the figure is shown in the warning colour

#### Scenario: Shortcuts
- **WHEN** the operator clicks the node count or the average disk figure
- **THEN** the Nodes page opens, or nodes are sorted by disk usage descending

#### Scenario: Totals
- **WHEN** the card sums documents and sizes
- **THEN** documents count primaries only while store size counts every copy

### Requirement: Shard allocation has a Table view and a Matrix view
The system SHALL default to Table, with one row per index, one column per node and an Unassigned column when needed. Matrix SHALL show one row per node and 3 to 16 index columns per page. Reloading restores Table.

Verification: `overview-table` and `overview-matrix` cover layouts. `series expansion, overloaded ordering and Matrix paging` checks paging and reload in `overview-coverage.spec.ts`.

#### Scenario: Default view
- **WHEN** the page first loads
- **THEN** the Table view is selected

#### Scenario: Many indices in Matrix
- **WHEN** more indices exist than fit
- **THEN** pagination shows "Indices a-b of n" with previous/next controls

### Requirement: Filters narrow the shard view
The system SHALL let the operator narrow the shard view by node and index multi-selects, a snapshot filter, and System, Closed and Restored toggles, with a Reset control and `?index=` / `?node=` preselection.

Verification: `overview-coverage.spec.ts` covers `reset clears query preselection` and `multi-select and snapshot filters`. `overview-index-filter-dropdown` renders the filter.

#### Scenario: Link from the command palette
- **WHEN** the page opens with `?index=orders`
- **THEN** only the `orders` index is shown and Reset clears the parameter

#### Scenario: Defaults
- **WHEN** the page loads
- **THEN** system (dot-prefixed) and closed indices are hidden, indices sort by size descending and nodes by name

#### Scenario: Multi-select semantics
- **WHEN** nothing is selected in a multi-select
- **THEN** everything is shown, and only selected options filter

#### Scenario: Affected indices only
- **WHEN** shards are relocating, initializing or unassigned in Table view
- **THEN** a status bar offers "show only affected indices"

### Requirement: Overloaded mode pins stressed nodes first
The system SHALL, when the Overloaded pill is active, order nodes by stress score so nodes over their disk (cluster watermarks), heap, CPU or load-per-core (configured) warn or danger threshold come first, and SHALL show the count of such nodes on the pill and the worst metric per node.

Verification: `assertStressBadges` runs in `overview-overloaded` and `overview-matrix`. `overview-coverage.spec.ts` checks that the heap outlier moves to the front.

#### Scenario: One node over the danger heap threshold
- **WHEN** a node's heap is above the danger percent and Overloaded is on
- **THEN** that node is listed first with a worst-metric badge

#### Scenario: Load over the threshold with idle CPU
- **WHEN** a node has load 9.6 on 8 cores (120%) with CPU at 12% and Overloaded is on
- **THEN** that node is among the stressed nodes with a "LOAD 120%" badge

### Requirement: Table view can group rollover series and show shard sizes
The Table SHALL group rollover and time-series indices by prefix when Group is enabled. Shard sizes SHALL display positive shard sizes in both views. The Matrix SHALL reserve space for two sized chips per automatically sized column.

Verification: `overview-shard-sizes` and `overview-matrix-shard-sizes` render sizes. `indexPrefix.spec.ts` checks prefix rules. `overview-coverage.spec.ts` checks group totals, expansion and page size.

#### Scenario: A series is collapsed
- **WHEN** the Table groups indices that share a prefix
- **THEN** one expandable row shows their count, total size, backed-up count and worst health

#### Scenario: Daily indices
- **WHEN** Group is on and `logs-2026.11.01` to `logs-2026.11.30` exist
- **THEN** they appear as one `logs-*` row that expands on click

#### Scenario: Sizes in the Matrix
- **WHEN** the Matrix is shown and Shard sizes is turned on
- **THEN** each chip shows its number and any available positive size, with room for two chips per row at the default column width

### Requirement: A status bar counts in-flight and unassigned shards
The system SHALL show, in Table view, counts of relocating, initializing and unassigned shards, each only when non-zero, with unassigned marked as a problem and the others as work in progress.

Verification: `live shard status clears the affected filter` in `overview-coverage.spec.ts` checks all three counts, hides zero counts after a new poll and verifies the filter resets.

#### Scenario: Zero unassigned
- **WHEN** there are no unassigned shards
- **THEN** no unassigned note is shown

### Requirement: Table columns fit their content and can be resized
The system SHALL size the Table's Index column to the longest visible name within a cap, let the operator resize every column (Index, Size, Shards, each node column and Unassigned) by dragging its header edge, and remember the widths in the browser. Node columns nobody dragged share the width left over.

Verification: `columns.spec.ts` drags Index and node columns, reloads and resets. `overview-columns-resized` renders the result.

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

Verification: `assertNodeHeaders` in `e2e/states/overview.ts` checks each metric label and the waiting marker in `overview-table`.

#### Scenario: Busy node
- **WHEN** a node has load 7.2 on 8 cores and CPU 40%
- **THEN** its header shows "load 7.2/8" coloured as a warning and CPU 40% as normal

### Requirement: Matrix uses a compact density
The system SHALL draw Matrix node rows about 48px high with node attributes in a tooltip, show as many index columns as the width allows, and put the pager next to the Table/Matrix toggle.

Verification: `overview-matrix` in `e2e/states/matrix.ts` checks the toolbar pager, row height and at least 12 visible rows at 1920×1080 with fixture L.

#### Scenario: 30 nodes at 1920px
- **WHEN** the Matrix shows 30 nodes at 1920x1080
- **THEN** at least 12 node rows fit on screen and node attributes are available on hover

### Requirement: Matrix columns can be resized
The system SHALL let the operator resize the Matrix's Node column and its index columns by dragging a header edge, all index columns sharing one width that also decides how many indices a page holds, and remember both widths in the browser.

Verification: `columns.spec.ts` checks the shared index width, page size, reload and reset. `overview-matrix-columns-resized` renders the resized view.

#### Scenario: Wider index columns, fewer per page
- **WHEN** the operator drags an index column 120px wider
- **THEN** every index column takes that width, the page holds fewer indices, and a double-click brings the default back
