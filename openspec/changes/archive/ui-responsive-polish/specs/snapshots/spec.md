## MODIFIED Requirements

### Requirement: Restore progress is shown and survives a reload
The system SHALL show a banner per tracked restore with percent and bytes, seed banners from the cluster on page load, and let "Cancel restore" open a dialog that deletes the restored indices, the only way to stop a restore.

Verification: manual; restore-progress, active-restores and restored-indices are untested. A render state shows the banner with its destructive styling.

#### Scenario: Page reloaded mid-restore
- **WHEN** the page is reloaded during a restore
- **THEN** a banner for the recovering indices reappears

#### Scenario: Cancel
- **WHEN** the operator confirms "Delete & cancel"
- **THEN** each restored index is deleted with the snapshot-coverage override, and the call still requires `index:delete`

#### Scenario: Waiting for recovery
- **WHEN** a restore was just accepted
- **THEN** the banner waits up to 60 seconds for recovery to start, and ends once progress was seen and nothing is recovering

## ADDED Requirements

### Requirement: Snapshot list cells do not wrap
The system SHALL render timestamps (24-hour, ISO-like), durations, shard counts with failures and progress on one line in the snapshot list from 1280px up, and SHALL give the list the same maximum width as the other pages.

Verification: the `wrapped-cell` DOM check fails CI for these columns at 1280 and wider; renders at 1920 and 2560.

#### Scenario: Started at 1920px
- **WHEN** the list is shown at 1920px
- **THEN** every Started and Finished value is on one line

### Requirement: Snapshot states use colours that match their meaning
The system SHALL draw FAILED in the danger colour, PARTIAL in the warning colour, IN_PROGRESS in a neutral running style and SUCCESS as success, the same way in the list and in the detail dialog.

Verification: renders of the list and the detail dialog with all four states in both themes.

#### Scenario: Partial snapshot
- **WHEN** a snapshot finished PARTIAL with 3 failed shards
- **THEN** its state and failure count are amber, not red

### Requirement: The list can be filtered by state
The system SHALL offer state filters (All, Failed, Partial, In progress) with counts above the snapshot list, and SHALL show the number of user indices not covered by any successful snapshot as a warning when it is not zero.

Verification: a Playwright test applies each filter on the 60-snapshot fixture and asserts the row counts.

#### Scenario: Looking for failures
- **WHEN** the operator picks Failed
- **THEN** only FAILED snapshots are listed and the filter shows their count

### Requirement: Row actions are safe to hit
The system SHALL keep each row's actions visible next to the snapshot's name at every width, style Delete as destructive with clear separation from Restore, and disable Restore for FAILED snapshots with the reason in a tooltip.

Verification: renders at every viewport class; DOM checks `covered`, `interactive-touching` and a check that Delete is never rendered without the row's name in view.

#### Scenario: Tablet
- **WHEN** the list is shown at 768px
- **THEN** each row shows the snapshot's full date and its Delete button without horizontal scrolling

### Requirement: Restore states what it will do
The system SHALL show on the Restore button the number of selected indices and their total size, and SHALL mark an index as colliding with an existing one only when it would really overwrite it.

Verification: renders of the restore dialog with renaming on and off; a Playwright test toggles renaming and asserts the collision marks.

#### Scenario: Renaming on
- **WHEN** renaming is on and no restored name exists on the cluster
- **THEN** no index is marked as colliding and the button reads "Restore 299 indices (43.7gb)"

#### Scenario: Renaming off
- **WHEN** renaming is off and 7 selected indices exist on the cluster
- **THEN** those 7 are marked as colliding in the warning colour

### Requirement: Snapshot list columns can be resized
The system SHALL let the operator resize every snapshot list column except the actions by dragging its header edge and remember the widths in the browser; the Snapshot column takes what the others leave until it is dragged itself.

Verification: a Playwright test drags Started, reloads and resets; the `snapshots-columns-resized` render.

#### Scenario: The name column absorbs
- **WHEN** the operator drags Started 60px wider
- **THEN** Started is 60px wider and the Snapshot column 60px narrower
