# shard-operations Specification

## Purpose
Inspect shards, move them between nodes, cancel allocation and recover failed primaries.

## Requirements
### Requirement: Retry failed allocations
Overview SHALL offer confirmed cluster-wide retry only for `ALLOCATION_FAILED` shards, showing the count. Retry resets the allocator's counter and requires `cluster:settings:write`. Other roles see a disabled button and permission tooltip.

Verification: `TestShardsWithFailedAllocation`, `TestFailedAllocationRoutes` and `TestHostRoutePermissions` check the API. `overview-coverage.spec.ts` checks visibility, permission and confirmation.

#### Scenario: Nothing failed
- **WHEN** no shard has `ALLOCATION_FAILED`
- **THEN** the button is not shown

### Requirement: Shard detail and allocation cancel
Selecting a shard SHALL show its fields, stats and any active recovery. Allocation explain requires `cluster:read`. Cancelling RELOCATING or INITIALIZING requires `shard:relocate` and confirmation.

Verification: `TestShardDetailSelectsReplica`, `TestShardDiagnostics` and `TestBackendIntegration/diagnostics/shards` check data and commands. `overview-coverage.spec.ts` checks explain and cancellation.

#### Scenario: Unassigned shard
- **WHEN** the operator opens an unassigned shard
- **THEN** the explanation lists the reason and the first failing decider per node

### Requirement: Shards can be moved by drag-and-drop
The system SHALL let a role with `shard:relocate` drag a shard chip to another node, in both views only within that index's own row or column; ghost chips and unassigned shards are not draggable, and the relocate route issues a reroute move.

Verification: `overview-coverage.spec.ts` checks drag targets, ghost chips and requests in both views. `TestShardDiagnostics` checks the move command. `TestComposeShardRelocation` verifies placement on another node.

#### Scenario: Viewer drags
- **WHEN** a role without `shard:relocate` looks at the board
- **THEN** chips are not draggable

#### Scenario: Shard already in flight
- **WHEN** an operator drags a RELOCATING or INITIALIZING shard
- **THEN** the UI does not block it and the backend decides

### Requirement: Shards can be moved from a menu
The system SHALL open a shard menu on right-click, the Menu key or Shift+F10 with "Inspect shard" and, for shards not RELOCATING or INITIALIZING, "Move to node" listing other nodes least-full first.

Verification: `shard menu keyboard and occupied nodes` in `overview-coverage.spec.ts` checks both keys, filtering, focus, disabled targets and the move request. `overview-shard-context-menu` renders the menu.

#### Scenario: Missing permission
- **WHEN** the role lacks `shard:relocate`
- **THEN** the menu says "Requires the shard:relocate permission"

#### Scenario: Occupied node
- **WHEN** another copy of the same shard already lives on node C
- **THEN** C appears disabled with "has #N", and more than 8 candidates add a filter box

### Requirement: Unassigned primaries can be recovered as empty only with a strong confirmation
Empty recovery SHALL require `index:recover` and a primary without a live copy. Confirmation binds the reviewed list to its revision. HTTP 412 requires a fresh preview and confirmation.

Verification: `TestRecoveryScope`, `TestEmptyPrimaryPlacementSupportsTierNodesAndExclusions` and `TestBackendIntegration/diagnostics/shards` check previews and placement. `recovery.spec.ts` checks confirmation and HTTP 412.

#### Scenario: Visible data-loss warning
- **WHEN** an operator can initiate recovery
- **THEN** the card header shows "Recover N unassigned primaries (data loss)" and the drawer shows "Recover as empty (data loss)"

#### Scenario: Selecting a recovery node
- **WHEN** Cerebra chooses a node for an eligible primary
- **THEN** it requires a data role, including Elasticsearch tier-specific roles, and considers the index tier preference and cluster node-name exclusions

#### Scenario: Wrong phrase
- **WHEN** the operator types anything other than the phrase
- **THEN** the confirm button stays disabled

#### Scenario: Affected shards
- **WHEN** the operator opens "View affected shards"
- **THEN** the list of shards to be re-allocated is shown before confirming
