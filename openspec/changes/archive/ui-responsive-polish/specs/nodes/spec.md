## MODIFIED Requirements

### Requirement: Exclude and include a node from shard allocation
The system SHALL offer Exclude / Include back per node, writing the transient setting `cluster.routing.allocation.exclude._name` through the cluster-settings route, gated by `cluster:settings:write`, with a banner and EXCLUDED marks while any node is excluded.

Verification: manual on a development cluster; the key is allowed by `TestDeniedClusterSetting` and the write is audit-logged.

#### Scenario: Drain a node
- **WHEN** an admin clicks Exclude on node A and confirms
- **THEN** the setting names A, a banner lists A, and the allocator starts moving shards off A

#### Scenario: Viewer
- **WHEN** a viewer looks at the node row
- **THEN** the Exclude button is disabled with "Requires the cluster:settings:write permission"

#### Scenario: Banner
- **WHEN** at least one node is excluded
- **THEN** a banner names the nodes with an "Include all back" button, and the current exclusion is read from the cluster on load

#### Scenario: Failed write
- **WHEN** the settings write fails
- **THEN** the error is shown in a toast and the exclusion state does not change

### Requirement: Narrow viewports drop secondary columns but keep the values reachable
The system SHALL hide only Uptime and Version at narrower widths, keep Load and CPU visible at every width, and restate hidden values in the node dialog; on phones each node is a card with labelled heap, disk, CPU and load.

Verification: renders of the Nodes page at every viewport class in CI; a DOM check asserts a Load value per node at 390 and 768.

#### Scenario: Window narrowed below the Version breakpoint
- **WHEN** the window is narrowed until the Version column hides
- **THEN** opening the node dialog still shows the version

#### Scenario: Tablet
- **WHEN** the Nodes page is shown at 768px
- **THEN** every row shows Load and CPU

### Requirement: Meters use configured and live thresholds
The system SHALL colour heap and CPU meters by the configured warn and danger percents (defaults 70 and 85), the load meter by load per core against its own configured percents (defaults 70 and 100), and the disk meter by the cluster's own disk watermarks, showing a placeholder for unparsed values.

Verification: Go tests for the new config defaults; renders of the 30-node fixture; thresholds travel in the overview payload; parsing: `TestAtoiEmptyVsUnparseable`, `TestUnparsedFieldsAdd`.

#### Scenario: Disk above the high watermark
- **WHEN** a node's disk usage is above the cluster's high watermark
- **THEN** its disk meter uses the danger colour

#### Scenario: Load at the core count
- **WHEN** a node's 1-minute load equals its number of cores
- **THEN** its load meter reads 100% and uses the danger colour

## ADDED Requirements

### Requirement: High load with low CPU is called out
The system SHALL flag a node whose load per core is at warn level or above while its CPU is below the CPU warn level, with a "waiting" marker next to the load and a tooltip saying threads are waiting, usually on disk I/O, GC or locks.

Verification: the 30-node fixture has such a node; a check asserts the marker on exactly that node on the Nodes page, in compact Table headers and in Matrix rows.

#### Scenario: Disk-bound node
- **WHEN** a node has load 9.6 on 8 cores and CPU at 12%
- **THEN** its load is coloured as danger and carries the waiting marker with the explanation on hover

### Requirement: Overloaded nodes stand out
The system SHALL mark a node whose heap, disk, CPU or load-per-core is at warn or danger level with a row marker and coloured values for the offending metrics, not only a coloured bar.

Verification: renders of the 30-node fixture with overloaded nodes in both themes; a DOM check asserts the marker on exactly the overloaded rows.

#### Scenario: Heap at danger level
- **WHEN** a node's heap is 88% with danger at 85%
- **THEN** its row carries the danger marker and the heap value is drawn in the danger colour

### Requirement: Problems-first ordering
The system SHALL offer a "Problems first" ordering that lists nodes by their worst metric relative to its thresholds, above the name order, and SHALL make every metric column sortable.

Verification: a Playwright test selects the ordering on the 30-node fixture and asserts the overloaded nodes come first.

#### Scenario: Finding the hot node
- **WHEN** the operator picks Problems first on a 30-node cluster with three overloaded nodes
- **THEN** those three nodes are the first three rows

### Requirement: Excluding a node is confirmed
The system SHALL ask for a confirmation naming the node and saying that its shards will be moved away before writing the exclusion, and SHALL style Exclude as a disruptive action in a fixed place in the row.

Verification: render check of the node row and of the confirmation; manual run on a development cluster.

#### Scenario: Accidental click
- **WHEN** the operator clicks Exclude on a node
- **THEN** nothing is written until the confirmation naming that node is accepted

### Requirement: Nodes table columns can be resized
The system SHALL let the operator resize every Nodes table column by dragging its header edge and remember the widths in the browser; until a column is dragged the table keeps its automatic layout, and a dragged column changes only its own width.

Verification: a Playwright test drags Name, checks that the other columns kept their widths, reloads and resets; the `nodes-columns-resized` render.

#### Scenario: Only the dragged column moves
- **WHEN** the operator drags the Name column 100px wider
- **THEN** Name is 100px wider, the other columns keep their widths, and the table scrolls sideways once it no longer fits
