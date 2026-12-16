# index-management Specification

## Purpose
Inspect indices, change settings and verify snapshot coverage before deletion.

## Requirements
### Requirement: Index detail drawer
The system SHALL open from an index a details panel with health and open/closed badges, counts, size, aliases, a snapshot summary, maintenance actions gated by `index:write`, delete gated by `index:delete` and a link to the index-settings dialog.

Verification: `overview-index-drawer` checks open-index action groups. `multi-select and snapshot filters` in `overview-coverage.spec.ts` checks the closed index. `permissions.spec.ts` checks grants.

#### Scenario: Closed index
- **WHEN** the index is closed
- **THEN** only Open is offered among the maintenance actions

#### Scenario: Open index
- **WHEN** the index is open
- **THEN** Refresh, Clear cache, Flush, Force merge and Close index are offered

#### Scenario: Snapshot summary
- **WHEN** the coverage lookup finishes
- **THEN** the panel reads "Held by N snapshots", "Not held by any successful snapshot" or "Could not check snapshots"

### Requirement: Details panel adapts to the viewport and keeps its row highlighted
The system SHALL show the index details panel as a centered popup on wide viewports, a right-docked drawer on desktop and tablet and full-screen on phones, and SHALL keep the row it was opened from highlighted while it is open.

Verification: `overview-index-drawer` renders all viewport classes and `assertSourceRow` checks the source highlight in `e2e/states/overview.ts`.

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

Verification: `details-actions.spec.ts` checks labels and prevents requests before confirmation or after Cancel. `TestIndexActionRoutes` checks each upstream path and response.

#### Scenario: Close index
- **WHEN** the operator clicks Close index
- **THEN** a confirmation naming the index explains that it stops indexing and search, and nothing is sent until it is confirmed

#### Scenario: Dismissing the panel
- **WHEN** the operator wants to dismiss the panel
- **THEN** the only control for it is the panel's own close button, which is not part of the actions group

### Requirement: Index delete is refused without a successful snapshot
Cerebra SHALL refuse `DELETE /api/{host}/indices/{index}` with 409 on missing, unverified or unreadable backups. Only `overrideMissingSnapshot=true` bypasses this check. Permissions and service index protection still apply.

Verification: `TestDeleteIndexRequiresSnapshotOrOverride`, `TestDeleteSnapshotOverrideSkipsSnapshotReads`, `TestCachedSnapshotDeleteRevalidatesNewest`, `TestDeleteSnapshotGuardRejectsMissingCachedUUID` and `TestDeleteSnapshotGuardRejectsFailedRepositoryLookup`.

#### Scenario: Checking the evidence before deletion
- **WHEN** the snapshot cache is warm
- **THEN** the server reads the newest matching snapshot immediately before deletion and verifies name, UUID, `SUCCESS` state and index membership
- **AND** a cold or disabled cache uses direct repository listings to find a successful snapshot

#### Scenario: A retention job replaced the cached backup
- **WHEN** the newest cached match has a different UUID in the live repository
- **THEN** one targeted metadata request results in HTTP 409 with code `snapshot_unverified`
- **AND** the server neither lists all snapshots again nor deletes the index

#### Scenario: No snapshot
- **WHEN** no repository holds a successful snapshot of the index and no override is sent
- **THEN** the API answers 409 "no successful snapshot of it exists in any repository"

#### Scenario: Repository unreachable
- **WHEN** one repository cannot be listed
- **THEN** deletion is refused as unverified, naming that repository, unless the operator overrides

### Requirement: The delete dialog makes the guard visible
The UI SHALL hard-block delete while the snapshot lookup is in flight, soft-block with the reason (and a Retry link if the lookup failed) on any answered-but-negative result, and always require typing the index name.

Verification: `delete waits for coverage and can retry a failed lookup` in `overview-coverage.spec.ts` checks pending and failed reads. `details-actions.spec.ts` checks typed override and unrelated conflicts.

#### Scenario: Verification fails after the operator confirms deletion
- **WHEN** the server returns `snapshot_unverified` for a previously covered index
- **THEN** the UI clears the confirmation and requires typing the name again before sending an override
- **AND** unrelated conflicts never trigger an override

#### Scenario: Lookup in flight
- **WHEN** the drawer has just opened
- **THEN** Delete is disabled with "Checking snapshots..." and offers no override

#### Scenario: Override
- **WHEN** the operator types the index name and confirms while the guard fails
- **THEN** the UI sends `overrideMissingSnapshot=true` and the audit line records it

### Requirement: Snapshot coverage counts only successful snapshots
The system SHALL report, per index, every `SUCCESS` snapshot holding it (newest first) and list unreadable repositories separately; `PARTIAL`, `FAILED` and `IN_PROGRESS` do not count. The Overview marker and coverage popover read the shared snapshot cache.

Verification: `TestIndexSnapshotCoverageIgnoresUnsuccessfulStates` and `TestIndexSnapshotCoverageReportsUnreadableRepositories` check direct reads. `TestCachedSnapshotCoverageGuardsDelete` covers the cache.

#### Scenario: Partial snapshot
- **WHEN** the only snapshot holding an index is `PARTIAL`
- **THEN** the index is reported as not backed up

### Requirement: A pill shows snapshot-cache sync time and forces a refresh
When the snapshot cache is enabled, the card SHALL show its last sync time. Clicking the pill SHALL call `POST /api/{host}/snapshot-cache/refresh` and then re-read the overview. Disabling the cache hides the pill.

Verification: `TestClusterReadRoutes` checks access. `cache refresh precedes the new overview` in `overview-coverage.spec.ts` checks the timestamp, request order and disabled state.

#### Scenario: Cache disabled
- **WHEN** `snapshotCache.enabled` is false
- **THEN** the overview carries no cache status and the pill is absent

### Requirement: Cluster and index settings are edited in dialogs
Settings dialogs SHALL require `cluster:settings:write` or `index:settings:write` for the respective scope. Each dialog provides a diff, a filter, a defaults toggle and a single Save action.

Verification: `overview-cluster-settings` checks layout. `settings-leases.spec.ts` covers dismissals, explicit retry and submitted edits.

#### Scenario: Reloading settings during an edit
- **WHEN** cluster settings are loaded
- **THEN** transient settings take precedence over persistent settings and defaults, grouped by the first dotted segment
- **AND** after an index settings refetch the editor retains only explicit edits and submits only changed fields

#### Scenario: Unsaved edits
- **WHEN** an operator has pending changes and clicks outside the dialog
- **THEN** the dialog stays open, and an explicit close asks for confirmation
