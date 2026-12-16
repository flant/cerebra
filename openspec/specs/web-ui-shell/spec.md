# web-ui-shell Specification

## Purpose
The shell gives operators consistent navigation, confirmations, error messages and keyboard controls across all pages. It works without internet access. Playwright interaction tests live in `web/frontend/e2e/interactions/`. Layout checks and render states live alongside them in `e2e/checks.ts` and `e2e/states/`.

## Requirements
### Requirement: Routing
The UI SHALL serve overview, nodes, templates and snapshots under `/:host`. The root SHALL select the first accessible cluster. Cluster roots, unknown paths and unauthorized pages SHALL redirect to the first readable page or show a message if none exists. Unknown non-API paths SHALL serve the SPA shell.

Verification: `shell-coverage.spec.ts` checks root, cluster, unknown, forbidden and empty-role routes. `permissions.spec.ts` checks restricted landings.

#### Scenario: Bare root
- **WHEN** a signed-in user with overview access opens `/`
- **THEN** the browser ends on `/<first-host>/overview`

#### Scenario: Unknown sub-path
- **WHEN** a user with overview access opens `/<host>/bogus`
- **THEN** they are redirected to `/<host>/overview`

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

### Requirement: Cluster selector
The selector SHALL list the clusters available to the signed-in user and follow the current route. Changing clusters SHALL open the first page readable on the selected cluster. The selector SHALL appear only when more than one cluster is available.

Verification: `e2e/interactions/permissions.spec.ts` covers the role change and restricted landing pages.

#### Scenario: Switching clusters
- **WHEN** the operator picks another cluster
- **THEN** the browser opens Overview if permitted or the first accessible page, using the new cluster’s role and data

### Requirement: Navigation highlights the current page
The system SHALL render links for the pages the current role may read, in the order Overview, Nodes, Templates and Snapshots. It SHALL mark the current page as active.

Verification: `shell-coverage.spec.ts` and `permissions.spec.ts` check link order, active state and access.

#### Scenario: On the Nodes page
- **WHEN** the route is `/<host>/nodes`
- **THEN** the Nodes link is active

### Requirement: Themes
The system SHALL use the dark theme, from the first paint, when no choice is stored or storage is unavailable; a toggle cycles Dark, Light and System, applied via `data-theme` and persisted in `localStorage` as `cerebra-theme`. The Go-rendered login page is dark only.

Verification: `theme.spec.ts` checks first paint and reload. `shell-coverage.spec.ts` blocks storage and changes the system scheme. `TestLoginPageOnlyOffersConfiguredMethods` checks the dark login scheme.

#### Scenario: Dark by default
- **WHEN** an operator opens cerebra for the first time on a machine set to the light colour scheme
- **THEN** the page loads in the dark theme

#### Scenario: Persisted choice
- **WHEN** the operator selects Light and reloads
- **THEN** the page loads in the light theme

#### Scenario: System theme
- **WHEN** the choice is System and the operating system switches to light
- **THEN** the app follows without a reload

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

Verification: `e2e/contrast.ts` checks both palettes against page, card and table backgrounds, including status text on tinted cards. The `ui-functional` job runs it with `E2E_STRICT=1`.

#### Scenario: Muted text in the light theme
- **WHEN** a label uses the muted text colour on a card in the light theme
- **THEN** its contrast against the card is at least 4.5:1

### Requirement: Column resizing works the same in every table
The system SHALL give every resizable column the same handle on its header's right edge: drag to resize, double-click or Enter to reset, arrow keys by 16px, a press without movement changes nothing, and hovering the header row shows every handle. It works wherever a table is shown; phones show cards.

Verification: `e2e/interactions/columns.spec.ts`; the `*-columns-resized` renders hover the header row.

#### Scenario: A click is not a resize
- **WHEN** the operator clicks a handle without moving the pointer
- **THEN** no width is stored and the column keeps its default

### Requirement: Command palette
The system SHALL open a command palette on Ctrl/Cmd+K or the Jump button, offering one navigation action per nav page and cluster-settings actions plus the cluster's nodes and indices, navigable by keyboard; choosing a node or index opens the overview with `?node=` or `?index=`.

Verification: `overview-command-palette` checks every page. `shell-coverage.spec.ts` tests both shortcuts, wrapping, limits, index and node filters, Escape and navigation after a 503.

#### Scenario: Jump to an index
- **WHEN** the operator types part of an index name and presses Enter
- **THEN** the overview opens filtered to that index

#### Scenario: Result limits
- **WHEN** the query is empty or typed
- **THEN** 14 entries are shown, or up to 20 matches on label and detail text

#### Scenario: Keyboard
- **WHEN** the operator presses Up, Down, Enter or Esc
- **THEN** the selection moves (wrapping), runs, or the palette closes

#### Scenario: Overview unavailable
- **WHEN** loading the overview fails
- **THEN** the navigation actions still work

### Requirement: Dialogs use the native dialog element
The system SHALL build every modal on the native `<dialog>` via `showModal()` so the browser traps focus and stacks dialogs, closing only the top-most on Escape or backdrop click, with backdrop closing disabled where edits are unsaved.

Verification: `settings-leases.spec.ts` checks that closing a discard confirmation preserves the underlying editor and its edits. `templates.spec.ts` checks backdrop clicks with and without unsaved changes.

#### Scenario: Nested dialog
- **WHEN** a confirmation is open above another dialog and Escape is pressed
- **THEN** only the confirmation closes

#### Scenario: Variants
- **WHEN** a dialog opens
- **THEN** it is centered or a right-docked drawer, and destructive confirmations use the alert-dialog role

### Requirement: Dangerous confirmations can require typing
The system SHALL support a confirmation that keeps its confirm button disabled until a given text is typed exactly, with a copy button beside the text (used for deleting indices and snapshots and for the empty-primary recovery phrase).

Verification: `shell-coverage.spec.ts` pastes the copied name, checks focus, rejects a trailing space and cancels with Escape. `templates.spec.ts` covers both template kinds.

#### Scenario: Index delete
- **WHEN** the dialog asks for the index name
- **THEN** Delete enables only after the exact name is typed

### Requirement: Errors surface as toasts or inline text, never as raw objects
The system SHALL announce failures as persistent alert toasts until dismissed. Success toasts use polite status messages and may auto-hide. Extract the error string from Cerebra or `error.reason` from the backend so users never see `[object Object]`. On HTTP 401 navigate to `/` in production and `/auth/login` in Vite dev mode.

Verification: `shell-coverage.spec.ts` checks both error shapes, persistence, dismissal and document navigation on 401. `settings-leases.spec.ts` checks inline errors.

#### Scenario: Backend error object
- **WHEN** the backend returns an error object with a reason
- **THEN** the toast shows the reason text

#### Scenario: Expired session
- **WHEN** a refresh request in the embedded UI returns HTTP 401 from Cerebra
- **THEN** the browser requests a new HTML document at `/` so authentication can run again

### Requirement: Loading uses skeletons
The system SHALL show skeleton placeholders for the Overview, Nodes and Snapshots pages until the first data arrives, and respect `prefers-reduced-motion` by shortening animations.

Verification: `loading.spec.ts` holds the first response on all three pages, checks static placeholders under reduced motion and waits for real content.

#### Scenario: First load
- **WHEN** the overview has not yet answered
- **THEN** a skeleton with the card and table shapes is shown

### Requirement: Assets work without internet access
The system SHALL serve the UI's fonts (Inter and IBM Plex Mono, Latin subsets) and all scripts from the binary itself, so that the page works on a cluster with no egress, consistent with a content-security policy that allows only the same origin.

Verification: `shell-coverage.spec.ts` blocks external requests against the Vite production build, checks a local script response and loads both local WOFF2 families at weights 400, 500 and 600.

#### Scenario: No egress
- **WHEN** the browser can only reach cerebra
- **THEN** the page renders with its intended fonts

### Requirement: Status is never conveyed by colour alone
The system SHALL pair status colours with a glyph or text (for example the backed-up marker shows a check or a dash, snapshot states show glyphs, health badges carry text) and SHALL show a visible focus outline on keyboard focus.

Verification: `shell-coverage.spec.ts` tabs to Jump and checks its outline, then checks the backup glyphs and accessible labels in both themes. `e2e/contrast.ts` checks the colours.

#### Scenario: Backup marker
- **WHEN** an index is not backed up
- **THEN** the marker shows a dash as well as the missing-backup colour
