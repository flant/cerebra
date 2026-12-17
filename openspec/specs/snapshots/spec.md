# snapshots Specification

## Purpose
Operators use Snapshots to browse, create, restore and delete backups and track progress. Cerebra caches repository listings, displays the last refresh time and treats unreadable repositories as unknown. Permissions and confirmation dialogs govern changes.

The `TestBackendIntegration/snapshots` integration test creates a backup, checks that a stale UUID blocks deletion, refreshes the cache, deletes the index and restores its document under a new name.

## Requirements
### Requirement: Repositories are listed and picked
The system SHALL list the registered snapshot repositories (name, type, non-null settings, sorted by name) under `snapshot:read` and show a repository picker defaulting to the first. When none is registered it SHALL show an empty state saying repositories are registered outside cerebra.

Verification: `TestListRepositoriesFiltersNullSettings` checks sorting and settings. `snapshot-coverage.spec.ts` checks the first selection and empty state.

#### Scenario: No repositories
- **WHEN** the cluster has no repository
- **THEN** the page shows "No snapshot repositories are registered on this cluster" with a hint

### Requirement: Snapshot refresh time limit
The full refresh SHALL allow twice the host request timeout, with a minimum of 60 seconds. Optional size lookups during a full refresh SHALL share at most 15 seconds.

Verification: `TestSlowSnapshotListing` exercises a listing slower than the default refresh limit.

#### Scenario: A large repository takes more than a minute to list
- **WHEN** the request timeout is 120 seconds and a repository responds after 75 seconds
- **THEN** the cache includes its snapshots

### Requirement: Snapshot listings come from a background cache
The system SHALL warm a per-host cache of all repository listings without delaying startup and refresh it every five minutes by default. The list, Overview and coverage checks SHALL share this cache. Unreadable repositories SHALL be absent from it.

Verification: `TestSnapshotCacheWarmsInBackgroundAndSharesRefresh` and `TestRefreshSnapshotCacheLeavesFailedRepoAbsent` cover cache reads. `snapshots-filters.spec.ts` checks request cancellation.

#### Scenario: Changing repositories while a request is pending
- **WHEN** another repository is selected or the current list is refreshed
- **THEN** the browser cancels the superseded request and keeps one timer for the next list poll
- **AND** rows and actions from the previous repository disappear immediately

#### Scenario: One repository unreadable at refresh
- **WHEN** a background refresh cannot list repository R
- **THEN** R is absent from the cache and delete-guard lookups treat it as unverified

#### Scenario: Cache miss
- **WHEN** the cache is still warming or holds no entry for the requested repository
- **THEN** the list is fetched directly from the backend

#### Scenario: Cache disabled
- **WHEN** `snapshotCache.enabled` is false
- **THEN** every call lists directly from the backend

#### Scenario: A scheduled refresh overlaps with a user request
- **WHEN** a refresh is already running for the host
- **THEN** callers share its result and snapshot reads use bounded concurrency per host

### Requirement: Snapshot sizes are fetched lazily and carried forward
The system SHALL fetch per-snapshot status only for a `SUCCESS` snapshot with unknown size. Cache sizes by UUID across refreshes. The Size column SHALL show "—" for unsized or non-successful snapshots.

Verification: `TestFetchSnapshotSizesCarriesKnownSizesForward` and `TestSnapshotBytesByUUIDCollectsAcrossRepos` check status calls and size reuse. `snapshot-coverage.spec.ts` checks the Size column.

#### Scenario: Reused name
- **WHEN** a snapshot is deleted and re-taken under the same name
- **THEN** its size is fetched again rather than inherited

### Requirement: Cache age is visible and refresh is explicit
Cerebra SHALL show the last refresh time and mark it stale after two intervals. With `cluster:read`, Refresh SHALL call `POST /api/{host}/snapshot-cache/refresh` before reloading the list. After create or delete, Cerebra SHALL re-list the repository and log invalidation errors.

Verification: `snapshot-coverage.spec.ts` checks the stale threshold and POST before GET. `TestClusterReadRoutes` checks permissions. `TestSnapshotRefreshPreservesNewerRepositoryListing` checks ordering.

#### Scenario: Snapshot taken elsewhere
- **WHEN** another operator takes a snapshot outside cerebra
- **THEN** it appears within one refresh interval or after Refresh

### Requirement: Snapshot table
The system SHALL show a sortable snapshot table (default Started descending) with a name filter and client-side pagination of 10, 25, 50 or 100 rows (default 25), clamping to the last page when the list shrinks.

Verification: `snapshot-coverage.spec.ts` checks headers, start time and size ordering, name search, stable column width, running rows, page sizes and clamping after a refresh.

#### Scenario: Filter with no match
- **WHEN** the name filter matches nothing
- **THEN** the table shows `No snapshots match the filters.`

#### Scenario: Columns
- **WHEN** the table renders
- **THEN** it shows Snapshot, State, Indices, Shards (with a failed count), Size, Started, Finished, Duration and Version

#### Scenario: In-progress row
- **WHEN** a snapshot is IN_PROGRESS
- **THEN** Finished and Duration read "running"

#### Scenario: Stable name column
- **WHEN** the operator pages or sorts
- **THEN** the Snapshot column keeps its width as the displayed rows change

### Requirement: Progress is polled separately from the list
The system SHALL poll the list at the cache interval and, only while a snapshot is `IN_PROGRESS`, poll `GET /api/{host}/active-snapshots` at `progressPollSeconds` (default 15) with one cluster-wide call, matching rows by repository and name and computing percent from bytes.

Verification: `TestHandleMeReportsIdentityAndPolling` checks intervals. `TestSnapshotCompletionRefreshesOnlyRunningRepository` checks cache updates. `snapshot-coverage.spec.ts` checks progress and retries.

#### Scenario: Snapshot finishes
- **WHEN** a running snapshot disappears from active results, even if other snapshots remain active
- **THEN** one list request with `recheck=true` rechecks the selected repository if its cache still reports a running snapshot
- **AND** the row and its open details show the reported final state
- **AND** if the listing still shows `IN_PROGRESS`, polling continues at the configured progress interval

#### Scenario: Intervals
- **WHEN** `/api/me` answers
- **THEN** both intervals come from its `polling` block, with page constants as fallbacks until then

### Requirement: Creating a snapshot
With `snapshot:write`, the dialog SHALL accept a valid name, an optional index selection and a global-state toggle that defaults to off. Cerebra SHALL return when the backend accepts the snapshot.

Verification: `snapshot-coverage.spec.ts` checks names, selection and defaults. `TestCreateSnapshotBuildsBackendBody` and `TestCreateSnapshotRejectsInvalidBody` check the backend request.

#### Scenario: Name already used
- **WHEN** the typed name equals an existing snapshot's name
- **THEN** Create stays disabled

#### Scenario: Default name
- **WHEN** the dialog opens
- **THEN** the default name is `snapshot-<timestamp>` and a custom name must begin with a lowercase letter or digit and use only lowercase letters, digits, `_`, `.` or `-`

#### Scenario: No index selected
- **WHEN** nothing is selected
- **THEN** the dialog sends an empty selection and Cerebra omits `indices` in the backend request to snapshot all indices

### Requirement: Snapshot list cells do not wrap
The system SHALL render timestamps (24-hour, ISO-like), durations, shard counts with failures and progress on one line in the snapshot list from 1280px up, and SHALL give the list the same maximum width as the other pages.

Verification: `render.spec.ts` runs `snapshots-list` at desktop widths. The `nowrap-violated` check in `checks.ts` fails when a marked cell wraps.

#### Scenario: Started at 1920px
- **WHEN** the list is shown at 1920px
- **THEN** every Started and Finished value is on one line

### Requirement: Snapshot states use colours that match their meaning
The system SHALL draw FAILED in the danger colour, PARTIAL in the warning colour, IN_PROGRESS in a neutral running style and SUCCESS as success, the same way in the list and in the detail dialog.

Verification: `snapshot-coverage.spec.ts` checks the computed text colour of all four badges and the partial failure count in both themes and in both views.

#### Scenario: Partial snapshot
- **WHEN** a snapshot finished PARTIAL with 3 failed shards
- **THEN** its state and failure count are amber

### Requirement: The list can be filtered by state
The system SHALL offer state filters (All, Failed, Partial, In progress) with counts above the snapshot list, and SHALL show the number of user indices not covered by any successful snapshot as a warning when it is not zero.

Verification: `snapshots-filters.spec.ts` checks counts for all states in both repositories, the rows for Failed and Partial, the reset to All and the uncovered-index warning.

#### Scenario: Looking for failures
- **WHEN** the operator picks Failed
- **THEN** only FAILED snapshots are listed and the filter shows their count

### Requirement: Row actions are safe to hit
The system SHALL keep each row's actions visible next to the snapshot's name at every width, style Delete as destructive with clear separation from Restore, and disable Restore for FAILED snapshots with the reason in a tooltip.

Verification: `snapshots-list` in `e2e/states/snapshots.ts` checks row names and Delete placement. `snapshot-coverage.spec.ts` verifies the disabled Restore button and tooltip.

#### Scenario: Tablet
- **WHEN** the list is shown at 768px
- **THEN** each row shows the snapshot's full date and its Delete button without horizontal scrolling

### Requirement: Snapshot list columns can be resized
The system SHALL let the operator resize every snapshot list column except the actions by dragging its header edge and remember the widths in the browser. The Snapshot column takes the remaining width until the operator resizes it.

Verification: `columns.spec.ts` drags Started by 60 px, checks both column widths, reloads and resets them. `snapshots-columns-resized` checks the layout.

#### Scenario: The name column absorbs
- **WHEN** the operator drags Started 60px wider
- **THEN** Started is 60px wider and the Snapshot column 60px narrower

### Requirement: Deleting a snapshot needs a typed confirmation
The system SHALL let a role with `snapshot:delete` delete a snapshot only after the snapshot name is typed in a confirmation dialog, and SHALL name the repository and say the action cannot be undone. The server applies the single-name rule to repository and snapshot and audit-logs the call.

Verification: `snapshot-coverage.spec.ts` checks the prompt, wrong case, Cancel and one DELETE for the exact name. `TestPathRepoSnapshot` checks both path segments.

#### Scenario: Wrong name typed
- **WHEN** the typed text differs from the snapshot name
- **THEN** the Delete button stays disabled

### Requirement: Repository and rate settings
The dialog SHALL show repository and cluster rate settings read-only without `snapshot:write`. Writers SHALL edit only allowed keys, confirm discarding changes and ignore backdrop clicks with pending edits. Both writes SHALL use the cluster settings lease.

Verification: `TestClusterWriteLeases` checks lock failures. `settings-leases.spec.ts` checks discard, transient settings and partial saves. `snapshot-coverage.spec.ts` checks read-only fields.

#### Scenario: Saving repository and rate changes together
- **WHEN** the operator changes both scopes
- **THEN** the dialog saves the repository first and then the persistent cluster rate settings
- **AND** if the second write fails, only its changes remain pending
- **AND** transient overrides are read-only here and editable in Cluster settings

#### Scenario: Two replicas edit repository settings
- **WHEN** an operator changes an allowed key
- **THEN** Cerebra acquires the lease before reading the other settings it must preserve

#### Scenario: Viewer
- **WHEN** a viewer opens repository settings
- **THEN** the link reads "View repository settings" and nothing can be changed

### Requirement: Snapshot detail
The system SHALL open from a snapshot name a dialog showing its indices, shard counts, start and end time, duration, version and any failures as JSON, with Restore and Delete shortcuts gated by the same permissions, and SHALL show a "N/M user indices backed up" pill derived from the overview.

Verification: `snapshots-detail-modal` checks layout. `snapshot-coverage.spec.ts` checks metadata, filtered indices, failure JSON, coverage counts and action permissions.

#### Scenario: Failed shards
- **WHEN** a snapshot has failures
- **THEN** the dialog lists them as JSON
