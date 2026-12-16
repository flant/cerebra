# nodes Specification

## Purpose
The Nodes page answers "which node is struggling and why" during an incident: per-node load, CPU, heap and disk against thresholds, what the node is doing right now (thread pools, JVM pools, circuit breakers), and a one-click way to drain a node by excluding it from shard allocation. It exists because the metrics `_cat/nodes` returns are not enough to diagnose a stuck node, and because draining a node is a cluster setting change that must stay gated and audited.

## Requirements
### Requirement: Node table
The system SHALL list every node with name, MASTER mark, IP, role letters, attributes, load, CPU, heap and disk meters, uptime, shard count and version, from the polled overview payload.

Verification: `node facts, thresholds and unreadable values` and `nodes adapts polls and recovers stale data` in `overview-coverage.spec.ts` check the displayed node data, CPU cap and polling cadence.

#### Scenario: Cluster with a master and two data nodes
- **WHEN** the Nodes page loads
- **THEN** three rows appear, one carrying the MASTER mark

#### Scenario: Core count differs from the configured processors
- **WHEN** the host has more cores than the backend is allowed to use
- **THEN** the load cell has a tooltip saying how many cores the host has and how many the backend is capped to

#### Scenario: Polling cadence
- **WHEN** the page is open
- **THEN** it refreshes every 10 seconds, or every 1.5 seconds while a shard is in flight

### Requirement: Sorting and role filtering
The system SHALL default to numeric-aware name order. Name, Load, CPU, Heap, Disk, Uptime and Shards headers SHALL reverse order on repeat clicks. Role toggles SHALL hide a node only when all its roles are deselected.

Verification: `nodes sort by metric and filter by remaining roles` in `overview-coverage.spec.ts` checks numeric collation, both directions, load per core, mixed uptime units and nodes with multiple roles.

#### Scenario: Hide coordinating-only nodes
- **WHEN** the operator deselects a role carried only by some nodes
- **THEN** nodes whose every role is deselected disappear

### Requirement: Meters use configured and live thresholds
Heap and CPU meters SHALL use the configured warning and danger percentages (defaults 70 and 85), load per core SHALL use its own thresholds (70 and 100), and disk SHALL use cluster watermarks. Unreadable values SHALL show a placeholder.

Verification: `TestLoadThresholdDefaultsAndOverride` and `TestOverviewCarriesThresholds` check configuration. `node facts, thresholds and unreadable values` in `overview-coverage.spec.ts` checks colours and placeholders.

#### Scenario: Disk above the high watermark
- **WHEN** a node's disk usage is above the cluster's high watermark
- **THEN** its disk meter uses the danger colour

#### Scenario: Load at the core count
- **WHEN** a node's 1-minute load equals its number of cores
- **THEN** its load tooltip reports 100% per core and the reading uses the danger colour

### Requirement: High load with low CPU is called out
The system SHALL flag a node whose load per core is at warn level or above while its CPU is below the CPU warn level, with a "waiting" marker next to the load and a tooltip saying threads are waiting, usually on disk I/O, GC or locks.

Verification: `nodes-table`, `overview-table` and `overview-matrix` check waiting markers. `node facts, thresholds and unreadable values` checks the tooltip.

#### Scenario: Disk-bound node
- **WHEN** a node has load 9.6 on 8 cores and CPU at 12%
- **THEN** its load is coloured as danger and carries the waiting marker with the explanation on hover

### Requirement: Overloaded nodes stand out
The system SHALL mark a node whose heap, disk, CPU or load-per-core is at warn or danger level with a row marker and coloured values for the offending metrics, not only a coloured bar.

Verification: `assertNodesTable` in `e2e/states/nodes.ts` checks the exact set and severity of marked rows. `node facts, thresholds and unreadable values` checks the value colours.

#### Scenario: Heap at danger level
- **WHEN** a node's heap is 88% with danger at 85%
- **THEN** its row carries the danger marker and the heap value is drawn in the danger colour

### Requirement: Problems-first ordering
The system SHALL offer a "Problems first" ordering that lists nodes by their worst metric relative to its thresholds, above the name order, and SHALL make every metric column sortable.

Verification: `nodes-problems-first` runs `assertProblemsFirst` in `e2e/states/nodes.ts` to compare the leading rows with the expected stress order.

#### Scenario: Finding the hot node
- **WHEN** the operator picks Problems first on a 30-node cluster with three overloaded nodes
- **THEN** those three nodes are the first three rows

### Requirement: Excluding a node is confirmed
The system SHALL ask for a confirmation naming the node and saying that its shards will be moved away before writing the exclusion, and SHALL style Exclude as a disruptive action in a fixed place in the row.

Verification: `nodes-exclude.spec.ts` checks that the dialog names the node, cancellation sends no request and confirmation sends exactly one exclusion for that node.

#### Scenario: Accidental click
- **WHEN** the operator clicks Exclude on a node
- **THEN** nothing is written until the confirmation naming that node is accepted

### Requirement: Nodes table columns can be resized
The system SHALL let the operator resize every Nodes table column by dragging its header edge and remember the widths in the browser; until a column is dragged the table keeps its automatic layout, and a dragged column changes only its own width.

Verification: `columns.spec.ts` drags Name, checks the other widths, reloads and resets. `nodes-columns-resized` renders the result.

#### Scenario: Only the dragged column moves
- **WHEN** the operator drags the Name column 100px wider
- **THEN** Name is 100px wider, the other columns keep their widths, and the table scrolls sideways once it no longer fits

### Requirement: Node detail dialog
Selecting a node SHALL show load, CPU, RAM, uptime, version, IP, thread pools, JVM pools and circuit breakers with on-demand and automatic refresh. Details open in a side drawer, a centered popup on wide screens or full screen on phones.

Verification: `nodes-detail-modal` and `nodes-detail-modal-all-pools` render the layouts. `node detail polls only while open` in `overview-coverage.spec.ts` checks idle pools, refresh and closing.

#### Scenario: Idle pools
- **WHEN** a pool has never been used
- **THEN** it is hidden until "Show all" is chosen and a count of hidden pools is shown

#### Scenario: Auto-refresh stops on close
- **WHEN** the operator closes the dialog while Auto-refresh is on
- **THEN** no further thread-pool or memory requests are made

#### Scenario: Auto-refresh intervals
- **WHEN** Auto-refresh is on
- **THEN** thread pools and memory are re-fetched every 5, 10, 15, 30 or 60 seconds as chosen

### Requirement: Node endpoints require cluster:read
The system SHALL serve thread pools and JVM memory with breakers under `cluster:read`, answer 502 with the error text on backend or parse failure.

Verification: `TestClusterReadRoutes` and `TestBackendIntegration/diagnostics/nodes` check JVM and pool data. `TestNodeDiagnosticsRejectMalformedResponses` checks 502s. `TestThreadPoolsFlagUnparseableNumbers` checks unreadable fields.

#### Scenario: Viewer opens a node
- **WHEN** a viewer opens the node dialog
- **THEN** both requests succeed because they are reads

### Requirement: Exclude and include a node from shard allocation
The system SHALL show excluded nodes in a banner and mark their rows. `/api/{host}/nodes/allocation-exclusions` SHALL support GET with `cluster:read` and POST for exclusion and inclusion with `cluster:settings:write`.

Verification: `TestAllocationExclusionsPreserveConcurrentChanges` and `TestHostRoutePermissions` check API guards. `nodes-exclude.spec.ts` and `overview-coverage.spec.ts` check errors, confirmation and viewer controls.

#### Scenario: Exclusions change concurrently
- **WHEN** Cerebra applies a POST action
- **THEN** it updates the latest transient `cluster.routing.allocation.exclude._name` under the cluster settings lease shared by all Cerebra replicas
- **AND** clearing the list requires the displayed exclusions to match the server's current exclusions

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
- **THEN** the error is shown in a toast and the page reloads the current exclusion list from the cluster

#### Scenario: Failed read
- **WHEN** Cerebra cannot read the current exclusions
- **THEN** the allocation controls stay disabled and the page offers Retry

### Requirement: Narrow viewports drop secondary columns but keep the values reachable
The system SHALL hide only Uptime and Version at narrower widths, keep Load and CPU visible at every width, and restate hidden values in the node dialog; on phones each node is a card with labelled heap, disk, CPU and load.

Verification: `nodes-table` checks column visibility at each viewport. `node detail polls only while open` in `overview-coverage.spec.ts` checks uptime and version inside the dialog at 768px.

#### Scenario: Window narrowed below the Version breakpoint
- **WHEN** the window is narrowed until the Version column hides
- **THEN** opening the node dialog still shows the version

#### Scenario: Tablet
- **WHEN** the Nodes page is shown at 768px
- **THEN** every row shows Load and CPU
