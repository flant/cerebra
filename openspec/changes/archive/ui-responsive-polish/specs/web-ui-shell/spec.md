## MODIFIED Requirements

### Requirement: Top bar
The system SHALL show a horizontal top bar holding, in order, the brand mark and name, the cluster selector when there is more than one cluster, the navigation links, a "Jump" button for the command palette, the theme toggle, the signed-in account and a Log out link. The server version is in the brand's tooltip and the account dialog, not in the bar.

Verification: render checks of the bar at every viewport in CI, the `shell-hosts` and `shell-identity-*` states.

#### Scenario: Signed in
- **WHEN** `/api/me` has answered
- **THEN** the bar shows the account and Log out

#### Scenario: One cluster
- **WHEN** only one cluster is configured
- **THEN** the bar has no cluster selector; with two or more it offers them

#### Scenario: E-mail login
- **WHEN** the account is `infrastructure.administrator@example.com`
- **THEN** the bar shows the initials "IA" and the name "Infrastructure Administrator", never a login cut at the "@", and the tooltip and the account dialog carry the full login

### Requirement: Themes
The system SHALL use the dark theme, from the first paint, when no choice is stored or storage is unavailable; a toggle cycles Dark, Light and System, applied via `data-theme` and persisted in `localStorage` as `cerebra-theme`. The Go-rendered login page is dark only.

Verification: `e2e/interactions/theme.spec.ts` under a light system scheme; the login palette is hand-synced with the dark tokens.

#### Scenario: Dark by default
- **WHEN** an operator opens cerebra for the first time on a machine set to the light colour scheme
- **THEN** the page loads in the dark theme

#### Scenario: Persisted choice
- **WHEN** the operator selects Light and reloads
- **THEN** the page loads in the light theme

#### Scenario: System theme
- **WHEN** the choice is System and the operating system switches to light
- **THEN** the app follows without a reload

## ADDED Requirements

### Requirement: Top bar adapts to the device
The system SHALL keep the Jump button visually apart from the navigation links, show its keyboard shortcut only on devices with a keyboard, and on phones lay the bar out in one row with navigation, theme and identity in a menu.

Verification: `interactive-touching` and `page-overflow-x` checks on the bar in CI; the phone menu is rendered open as its own state.

#### Scenario: Jump does not read as a tab
- **WHEN** the bar is rendered at any desktop width
- **THEN** the Jump button is at least 4px from the Snapshots link and styled as a button, not a link

#### Scenario: Phone
- **WHEN** the viewport is in the phone class
- **THEN** the bar is one row with the brand, the cluster selector and a menu button, and the menu lists the pages, the theme and the user

### Requirement: Tooltips render in one layer above the page
The system SHALL render every `data-tooltip` in a single layer above all page content, placed above its anchor by default, flipped below when there is no room and shifted horizontally to stay inside the viewport, shown on hover and keyboard focus.

Verification: `tooltip-clipped` DOM check in CI on the first and last rows and columns, under the sticky header, at every viewport; it measures the rendered tooltip box against the viewport.

#### Scenario: First row under a sticky header
- **WHEN** the operator hovers a control in the first row of a table with a sticky header
- **THEN** the tooltip is drawn fully visible, above the header or flipped below the control

#### Scenario: Control at the left edge of a scroll container
- **WHEN** the anchor sits 40px from the left edge of a horizontally scrolling table
- **THEN** the tooltip shifts right so its first word is visible

### Requirement: Both themes meet contrast minimums
The system SHALL keep body and secondary text at a contrast ratio of at least 4.5:1, and borders of controls, chips and status colours at least 3:1, against their background in both the dark and the light theme.

Verification: a contrast check over the colour tokens of both themes runs in CI; light-theme renders at 1920 and 2560 are reviewed for warning colours that read as neutral.

#### Scenario: Muted text in the light theme
- **WHEN** a label uses the muted text colour on a card in the light theme
- **THEN** its contrast against the card is at least 4.5:1

### Requirement: Column resizing works the same in every table
The system SHALL give every resizable column the same handle on its header's right edge: drag to resize, double-click or Enter to reset, arrow keys by 16px, a press without movement changes nothing, and hovering the header row shows every handle. It works wherever a table is shown; phones show cards.

Verification: `e2e/interactions/columns.spec.ts`; the `*-columns-resized` renders hover the header row.

#### Scenario: A click is not a resize
- **WHEN** the operator clicks a handle without moving the pointer
- **THEN** no width is stored and the column keeps its default

## REMOVED Requirements

### Requirement: Tooltips are pure CSS data-tooltip
**Reason**: A tooltip drawn as a pseudo-element of its anchor is clipped by any scrolling ancestor and covered by sticky headers; the render review found it cut off on the first row, the left column and phones.
**Migration**: None for callers: elements keep the `data-tooltip` attribute; the new requirement "Tooltips render in one layer above the page" renders them.

### Requirement: Layout is desktop-first
**Reason**: Phones, tablets and 2560px screens are now supported targets.
**Migration**: See the `responsive-layout` capability for viewport classes and per-class behaviour.
