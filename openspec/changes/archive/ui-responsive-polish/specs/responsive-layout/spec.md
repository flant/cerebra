## Purpose

Operators open cerebra during incidents on whatever screen is at hand, from a phone to a 2560px desktop. This
capability defines the viewport classes the UI adapts to, the layout invariants that hold on every page in every
class, and the render checks that keep them true.

## ADDED Requirements

### Requirement: Viewport classes
The UI SHALL adapt to four viewport classes by width: phone (below 768px), tablet (768 to 1279px), desktop (1280 to
2199px) and wide (2200px and up), and SHALL be usable at every width from 360px up.

Verification: Playwright render matrix in CI at 390x844, 768x1024, 1280x800, 1440x900, 1920x1080, 1920x1200,
2560x1440 and 2560x1270; it covers each class and both edges of the desktop class people actually use.

#### Scenario: Phone
- **WHEN** the viewport is 390px wide
- **THEN** every page renders its phone layout and all of its information and actions are reachable

#### Scenario: Wide desktop
- **WHEN** the viewport is 2560px wide
- **THEN** pages render the wide layout, including centered detail popups

### Requirement: No page-level horizontal scroll
The UI SHALL never make the page itself wider than the viewport; content that needs more width (wide tables, the
matrix) SHALL scroll inside its own container with a visible scrollbar or edge cue.

Verification: the `page-overflow-x` DOM check fails CI on any render; strict because a sideways page hides the
navigation and actions with no hint that they exist.

#### Scenario: Long action label on a phone
- **WHEN** the Recover action label is longer than a 390px screen
- **THEN** it wraps or shortens inside the viewport and the page does not scroll sideways

### Requirement: Controls never overlap or touch
The UI SHALL keep every visible interactive control fully clickable (not covered by another element) and at least
4px away from its neighbours, at every viewport.

Verification: `interactive-overlap`, `covered` and `interactive-touching` (gap under 4px) DOM checks fail CI; they
catch the class of bug where a button sits on, or reads as part of, its neighbour.

#### Scenario: Jump button next to navigation
- **WHEN** the top bar shows the Snapshots link and the Jump button side by side
- **THEN** there is at least 4px between them and each one gets its own clicks

### Requirement: Floating layers stay inside the viewport
The UI SHALL keep dialogs, popups, drawers, bottom sheets, menus, dropdowns and tooltips fully inside the viewport and
unclipped by any scroll container or sticky header.

Verification: `offscreen-floating` and `tooltip-clipped` DOM checks fail CI on hovered and opened states, including
the first table row under a sticky header and the first and last columns.

#### Scenario: Tooltip on the first row
- **WHEN** the operator hovers the backup marker of the first index row under the sticky table header
- **THEN** the whole tooltip is visible

### Requirement: Names that identify an object stay readable
The UI SHALL never hide the part of an index, snapshot or node name that tells it apart: a truncated name SHALL keep
its tail visible (middle truncation) and SHALL expose the full name on hover or focus.

Verification: the `truncated-identity` DOM check; `e2e/name-tail.spec.ts` for the tail rule; the
`overview-matrix-columns-resized` assertion for one-line headers.

#### Scenario: Daily indices with a long shared prefix
- **WHEN** several column headers start with the same 30 characters and differ only by date
- **THEN** each header shows its date

#### Scenario: Date in the middle of a name
- **WHEN** an index is called `logs-2026.11.19-app`
- **THEN** its tail is `-2026.11.19-app`, so the date stays visible however narrow the column

#### Scenario: A Matrix header that fits stays on one line
- **WHEN** a Matrix index column is wide enough for the whole name
- **THEN** the name is on one line; the tail moves under the head only when the name does not fit

### Requirement: Phone layout
On phones the UI SHALL use a one-row top bar with a menu, show lists as cards with labelled values, open filters,
pickers and the shard menu as bottom sheets, show the Overview's Table as an index list and hide the Matrix.

Verification: phone renders of every page and state in CI plus the invariant checks; manual check on a real phone
before release for touch behaviour that renders cannot show.

#### Scenario: Index filter on a phone
- **WHEN** the operator opens the index filter at 390px
- **THEN** it opens as a bottom sheet with the search field and at least five options visible

#### Scenario: Matrix on a phone
- **WHEN** the viewport is in the phone class
- **THEN** the Table/Matrix toggle is not offered and the index list is shown

### Requirement: Phone actions go through the details panel
On phones the UI SHALL reach index and shard actions only through the details panel, opened full-screen, with the
same confirmations as on desktop, and SHALL give touch targets at least 40px in both dimensions.

Verification: phone renders of the details panel and shard sheet; the `covered` and `interactive-touching` checks;
touch target size is asserted by a DOM check on phone renders.

#### Scenario: Closing an index from a phone
- **WHEN** the operator taps an index card and then Close index
- **THEN** a confirmation naming the index appears before anything is sent

### Requirement: Tablet layout keeps shard placement visible
On tablets the UI SHALL keep the Table's Size and Shards columns and at least two node columns in view next to a
sticky Index column, and SHALL keep load and CPU visible on the Nodes page.

Verification: tablet renders of the 30-node fixture in CI; a DOM check asserts that node columns intersect the
viewport and that the shard menu can be opened on a chip.

#### Scenario: 30 nodes on a tablet
- **WHEN** the Table shows 30 nodes at 768px
- **THEN** at least two node columns and their shard chips are visible without scrolling

### Requirement: Render checks run in CI
The project SHALL render every page and key state against mocked API fixtures across the viewport matrix on every
push, fail the pipeline on layout-invariant violations and keep the renders as artifacts for review.

Verification: the pipeline job itself; fixtures are synthetic (no client data) and deterministic (fixed clock,
seeded generator), so a failure is a regression, not noise.

#### Scenario: A change makes a dialog overflow
- **WHEN** a commit makes the restore dialog extend past a 390px screen
- **THEN** the CI job fails and names the state, viewport and element
