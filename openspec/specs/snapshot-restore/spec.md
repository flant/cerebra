# snapshot-restore Specification

## Purpose
Preview a restore, confirm its scope, track progress and handle cancellation.

## Requirements
### Requirement: Restoring a snapshot
With `snapshot:write`, users SHALL be able to restore selected indices from a finished snapshot with optional aliases and replica count. Renaming defaults to `restored-<index>`.

Verification: `TestRestoreSnapshotGlobalStatePermission`, `TestRestoreRejectsProtectedIndices` and `TestRestoreVerifiesTargets` check validation. `TestTagRestoredIndicesWaitsForTargetsAndChecksAliasResponse` checks tagging. `snapshot-coverage.spec.ts` checks the form and Restored filter.

#### Scenario: Resolve restore targets
- **WHEN** the request omits indices or supplies an empty list
- **THEN** Cerebra reads the current snapshot metadata and sends an explicit, verified list of source indices
- **AND** an empty result stops the restore

#### Scenario: Validate the restore before submitting it
- **WHEN** Cerebra receives a restore request
- **THEN** it accepts literal index names and either no rename or the UI pattern `(.+)` with a literal prefix followed by `-$1`
- **AND** it computes final names on the server, rejects protected service sources and targets, and refuses conflicting legacy `restoredIndexNames` hints
- **AND** it checks existing index names before submission and returns HTTP 409 for a collision
- **AND** after acceptance it returns the computed `restoredIndexNames` to the UI and uses these names for tagging

#### Scenario: A restored index appears after the backend accepts the restore
- **WHEN** the backend accepts a restore
- **THEN** Cerebra makes a best-effort attempt to find target indices for up to 30 seconds and tags those that appear with a `cerebra-restored-<UTC timestamp>` alias
- **AND** tagging failures are logged with the cluster, repository and snapshot

#### Scenario: Restore global cluster state
- **WHEN** the restore dialog opens
- **THEN** the global-state toggle is off by default and explains its effect on cluster-wide configuration
- **AND** only a caller with `snapshot:restore:global-state` can turn it on
- **AND** an API request to restore global state without the permission is refused before reaching the cluster

#### Scenario: Name collision without rename
- **WHEN** rename is off and a selected index already exists
- **THEN** a warning names it and Restore is disabled

#### Scenario: Restored filter
- **WHEN** indices carry a `cerebra-restored-*` alias
- **THEN** the Overview "Restored" filter narrows to them

### Requirement: Restore states what it will do
The system SHALL show on the Restore button the number of selected indices and their total size, and SHALL mark an index as colliding with an existing one only when it would really overwrite it.

Verification: `snapshots-restore.spec.ts` checks selected counts, total size and collisions with renaming on and off. `snapshot-coverage.spec.ts` checks a filtered selection.

#### Scenario: Renaming on
- **WHEN** renaming is on, 299 selected indices total 43.7gb and no restored name exists on the cluster
- **THEN** no index is marked as colliding and the button reads "Restore 299 indices (43.7gb)"

#### Scenario: Renaming off
- **WHEN** renaming is off and 7 selected indices exist on the cluster
- **THEN** those 7 are marked as colliding in the warning colour

### Requirement: Restore progress is shown and survives a reload
Cerebra SHALL show per-restore bytes and percent, rediscover active indices on reload, confirm before deleting indices on cancel, cap polled indices via `snapshotCache.restoreProgressLimit` (default 32, max 256), note truncation, and stop polling on 4xx.

Verification: `TestLoadIntervalBounds`, `TestRestoreDiscoveryColumns`, `TestRestoreTracking`, `TestCancelRestore`, `TestRestoreProgressRejectsMalformedCounters`, `snapshots-restore.spec.ts`, `snapshot-coverage.spec.ts`.

#### Scenario: Restoring more indices than the progress limit
- **WHEN** the selected indices and those already tracked together exceed `snapshotCache.restoreProgressLimit`
- **THEN** the restore dialog explains the shared page limit and current usage while still allowing the entire restore
- **AND** all restores on the page share a single progress poll for up to N indices every two seconds
- **AND** the banner shows how many indices are tracked when the total exceeds the visible count

#### Scenario: A tracked index finishes or is cancelled
- **WHEN** a progress check or a successful cancellation frees one or more slots
- **THEN** the page keeps the other active indices in order and fills vacancies from a fresh `GET /active-restores` response
- **AND** the backend requests only the index and recovery type for active shards during discovery
- **AND** each page waits at least 30 seconds between discovery requests, including the initial request
- **AND** departures during that interval share one deferred request even if all visible indices finish
- **AND** a transient discovery error preserves remaining targets and schedules a retry after 30 seconds
- **AND** after successful discovery the page makes no further discovery request until another slot is freed

#### Scenario: Progress request receives a 4xx rejection
- **WHEN** `GET /restore-progress` returns HTTP 400–499
- **THEN** the banner shows the server error message and stops polling instead of retrying indefinitely

#### Scenario: Page reloaded mid-restore
- **WHEN** the page is reloaded during a restore
- **THEN** rediscovered indices share a progress poll and each gets its own cancellation control because the list has no operation identifier

#### Scenario: Cancel
- **WHEN** the operator confirms "Delete & cancel" for the named targets in one banner
- **THEN** the UI sends one `POST /api/{host}/indices/{index}/cancel-restore` per confirmed active index
- **AND** the server requires both `snapshot:read` and `index:delete` and checks for active snapshot recovery of that exact index immediately before deletion
- **AND** missing or completed recoveries return HTTP 409 without a delete
- **AND** the UI reports any partial failure, removes successful targets and keeps tracking the remaining ones with their original cancellation controls
- **AND** a pending cancellation cannot be submitted twice

#### Scenario: Invalid recovery counters
- **WHEN** the backend returns a malformed shard number or byte count for a snapshot recovery
- **THEN** the progress endpoint returns HTTP 502 and the UI indicates unavailable progress while retrying

#### Scenario: Waiting for recovery
- **WHEN** a restore was just accepted
- **THEN** the banner waits up to 60 seconds for recovery to start, and ends once progress was seen and nothing is recovering
