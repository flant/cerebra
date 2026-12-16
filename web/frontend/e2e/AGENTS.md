# Browser tests

See [frontend development](../AGENTS.md) and [repository commands](../../../AGENTS.md).
Run shell commands from the repository root unless a different directory is given.

## UI checks

The Playwright 1.66.0 harness in `web/frontend/e2e/` serves the production
build in Chromium with synthetic fixtures for every `/api/` call. For layout
changes, review the PNGs and the layout and contrast reports across states,
viewports and themes. Use interaction specs for click sequences and request spies.

### Run it

Run `make ui-test` for the layout and contrast checks enforced by CI. For a smaller run, pass a test file or a Playwright title filter.

```bash
# Overview renders for one scenario and viewport
E2E_SCENARIOS=S E2E_VIEWPORTS=1440x900 E2E_STATES=overview web/frontend/e2e/run.sh render.spec.ts
# Matrix views across the default viewport and theme combinations
web/frontend/e2e/run.sh --grep overview-matrix
# Restore interactions in scenarios S and L
web/frontend/e2e/run.sh --grep "Restore dialog"
```

`E2E_STATES` accepts prefixes and only filters the render suite. Without
`render.spec.ts`, interaction tests can also run. A successful interaction-only
run can report zero renders. Setting `E2E_STRICT=1` alone makes every finding
fatal, including text truncation that CI records for review.

- `run.sh` mounts frontend inputs read-only in the Playwright container.
  Only `e2e/out/` and `e2e/.pw-artifacts/` accept report writes on the host.
  Use `E2E_SKIP_BUILD=1` with an existing `dist/`, or supply its absolute
  path via `E2E_DIST`. Linux `node_modules` sit in the named volume
  `cerebra-fe-nm` (`E2E_NM_VOLUME`). Use separate checkouts and volumes for
  simultaneous runs to avoid overwriting reports or reinstalling shared dependencies.
- Inside the Playwright image or CI, run `cd web/frontend && npm ci`,
  then `npm run e2e:render` and `npm run e2e:contrast`. No nested Docker
  is required. Run `npm run e2e:typecheck` to type-check `e2e/`.
- The `ui-checks` matrix uses two workers per job in
  `mcr.microsoft.com/playwright:v1.66.0-noble`. Keep the image aligned with the lockfile.
  All jobs reuse `frontend-dist` from `go-test`. If Go checks fail or are skipped,
  `frontend-build` runs `make build-frontend` once and shares `frontend-dist-fallback`.
- `ui-render-small`, `ui-render-medium` and `ui-render-large` run only `render.spec.ts`
  with `E2E_SCENARIOS` set to S, M and L respectively. `ui-functional` runs every
  other Playwright test, E2E type checks, lint and contrast. Keep strict checks
  enabled in all four jobs. Each uploads a separate `ui-report-<suite>` artifact
  with its report and Playwright failure context for two weeks.
- The ignored `e2e/out/` directory holds `<scenario>/<state>/<viewport>-<theme>.png`,
  `report.json`, `summary.md` and `contrast.json`. Reruns clear the output.
  Set `E2E_KEEP=1` to preserve PNGs when rerunning a subset.
  `report.json` stores the first 50 issues of each type per render.
  `issueCounts` records exact totals by type, `truncatedCount` counts omitted
  issues and `droppedKeys` identifies issues found only in omitted entries.
  This keeps totals and distinct counts in `summary.md` exact. Top issues
  come from retained entries. The summary also lists unreachable states,
  unmocked calls and contrast failures.
- `e2e/render.spec.ts` drives the matrix. `checks.spec.ts` tests the DOM checks on
  small fixtures. `name-tail.spec.ts`, `indexPrefix.spec.ts`, `mappings.spec.ts` and
  `templateMatch.spec.ts` cover name splitting, index grouping, mapping round trips
  and template matching. All run with the default `npm run e2e:render`.

### Matrix and env

- Scenarios: S (3 nodes, ~40 indices), M (10 nodes, ~150), L (30 nodes, ~600 indices with red,
  yellow, relocating, initializing and closed ones, long names, 5 hot nodes).
- Viewports: 390x844, 768x1024, 1280x800, 1440x900, 1920x1080, 1920x1200, 2560x1440, 2560x1270.
  Themes: dark everywhere, light at 1920x1080 and 2560x1440 only. M renders at 1440x900 and
  1920x1080 only. A list set in env lifts the matching default restriction.
- States: `e2e/states/index.ts` registers overview, nodes, snapshots, templates,
  column widths, shard sizes and shell states. `templates-json` and
  `component-templates-json` cover both template editors in JSON mode.
  Each uses a `StateDef` (`act` drives the
  page, `hover` names the tooltip anchor, `setup` tunes the mock before load, `assert` adds
  state-specific checks, `phoneOnly` skips wider viewports, `skipOnPhone` skips phones (the Matrix toggle is not offered there), `minWidth` skips
  narrower viewports (the snapshot table is cards below 1280px), `keepPointer` leaves the pointer where `act` put it (for a
  `:hover` the render shows), `scenarios` limits it to the scenarios that carry its data). The mock (`MockControl`) can
  replace `/api/me` (`me`) and add clusters to `/api/hosts` (`extraHosts`; one cluster by default, so the bar has no picker). A state that throws is recorded as unreachable with the reason. Clicks in `act`
  use `click()` from `states/types.ts` (40s): on L a toggle is a multi-second re-render under parallel workers.
- Env (all optional): `E2E_SCENARIOS`, `E2E_VIEWPORTS` (`WxH`), `E2E_THEMES`, `E2E_STATES` (ids
  or id prefixes), `E2E_STRICT`, `E2E_STRICT_TYPES`, `E2E_WORKERS` (default 3), `E2E_SKIP_BUILD`,
  `E2E_KEEP`, `E2E_PORT`, `E2E_NM_VOLUME`, `E2E_INSTALL=0` (skip the `npm ci` check), `E2E_IMAGE`.

### Fixtures

- Synthetic only: generic names, `demo-*` hosts, `example.invalid` URLs. Never put a real host,
  domain or client name in `e2e/fixtures/`.
- Deterministic: a seeded rng per scenario, the page clock fixed to 2026-11-19 12:00 UTC
  (`NOW_MS`), timezone UTC, locale en-US. The rng draws are order-sensitive: a new value draws
  after the existing ones or derives from a hash of the name, so other renders do not move.
- Per-area modules, composed in `fixtures/generator.ts`: `cluster.ts` (health, settings, user),
  `nodes.ts`, `indices.ts` (series, problems, shard layout), `snapshots.ts`, sizes in
  `scenarios.ts`. Load average is independent of CPU; M and L each have a node at 120% load with
  CPU at 12% (`os-data-05` in M, `os-data-13` in L). Every scenario's snapshot list holds a FAILED
  and a PARTIAL snapshot (L also two in progress); M and L have a restore still recovering on page
  load (`restoring` in the scenario config, answered by `active-restores` and `restore-progress`
  in the mock), so the restore banner renders there and not in S.
- `fixtures/mockApi.ts` answers by method and path. An unlisted call gets a 404 and lands in
  `unmockedCalls`; a render with one is a harness bug. `MockControl` bends the mock per state
  (overview answers once, then 503; a read-only user).

### Checks

Per render, in `e2e/checks.ts`; each issue carries the type, a selector, text, rect and detail.

| type | what it flags |
|---|---|
| `page-overflow-x` | the page itself scrolls sideways |
| `interactive-overlap` | two visible controls in the same layer overlap by more than 2px2 |
| `interactive-touching` | two controls (not siblings) less than 4px apart |
| `covered` | a control whose centre hits another element |
| `touch-target` | phones (below 768px) only: a control under 40px in either dimension; a checkbox or radio inside a `<label>` is measured as the label |
| `truncated-text` | text clipped by its own box (ellipsis, clamp); `fulltext` says whether title, aria-label or data-tooltip has the whole text |
| `truncated-identity` | a `data-identity` element truncated with no full text in title, aria-label or data-tooltip |
| `wrapped-cell` | a th/td whose text takes more than one line |
| `nowrap-violated` | a `data-nowrap` element whose text takes more than one line |
| `offscreen-floating` | a dialog, drawer, popover or menu not fully inside the viewport |
| `tooltip-clipped` | a hovered tooltip leaving the viewport or a clipping ancestor (states with `hover`) |
| `error-state` | an error text instead of content: a fixture is missing |
| `assertion` | a failed per-state assertion |

Strict mode (`E2E_STRICT=1`, optionally `E2E_STRICT_TYPES=covered,page-overflow-x`; empty means every
type) turns issues of those types, unreachable states and unmocked calls into test failures, and
makes `e2e:contrast` exit non-zero. CI and the pre-merge run use
`page-overflow-x,interactive-overlap,covered,interactive-touching,offscreen-floating,tooltip-clipped,truncated-identity,nowrap-violated,assertion,touch-target,error-state`.
Strict checks fail on `error-state` to catch missing fixtures and errors
rendered as `[object Object]`. They also fail on any unreachable state,
including a missing hook. CI reports `truncated-text` and `wrapped-cell`
for review. A tooltip or `aria-label` can supply the full text, and
`truncated-identity` enforces this for names.
The `phoneOnly`, `skipOnPhone`, `minWidth` and `scenarios` filters on `StateDef` exclude
inapplicable combinations before Playwright registers the tests.

A control that cannot meet a check gets `data-e2e-allow="<type>"` on itself or an ancestor, with a
comment next to it saying why the check does not apply (for example a decorative overlay that is not
a tap target). Do not use it to hide a layout that is simply wrong.

### Hook contract

The UI marks what the harness has to find. A hook that does not exist makes its state
unreachable with `hook not implemented yet: <selector>`, which fails a strict run. A change that
adds the UI adds the attribute in the same commit.

| attribute | on |
|---|---|
| `data-e2e="phone-menu-button"`, `data-e2e="phone-menu"` | the phone top bar button and the menu it opens |
| `data-e2e="details-panel"` + `data-presentation="popup\|drawer\|fullscreen"` | the index details panel |
| `data-e2e="index-actions"` + `data-risk` groups, `data-e2e="details-shards"` | the details actions by risk; the phone shards-per-node list |
| `data-e2e="node-header"` + `data-node`, `data-metric="disk\|heap\|cpu\|load"` | the Table's node column headers and their four readings |
| `data-e2e="index-cards"`, `data-e2e="group-backup"`, `data-e2e="filter-sheet"` | the phone index list, the group row's backup cell, the filter sheet on phones |
| `data-e2e="stale-banner"` | the stale-data bar after a failed poll |
| `data-e2e="nodes-order"` | the Nodes order `<select>`, with an option `problems` |
| `data-e2e="snapshot-state-filter"` + `data-state="all\|failed\|partial\|in_progress"` | the snapshot state filter chips |
| `data-e2e="snapshot-uncovered-warning"` | the "indices not covered" chip beside the filters |
| `data-e2e="snapshot-row"` + `data-state` | a snapshot table row or card, with its lower-case state |
| `data-e2e="restore-cancel"` | the restore banner's "Cancel restore" button |
| `data-e2e="restore-rename-toggle"`, `data-e2e="restore-exists-mark"` | the rename switch in the restore dialog and the "exists" mark on a colliding index |
| `data-e2e="node-exclude"`, `data-e2e="node-include"` | a node row's Exclude and Include back buttons |
| `data-e2e="overload-marker"`, `data-e2e="waiting-marker"` | the overload badge and the high-load-low-CPU marker |
| `data-e2e="stress-badge"` | the worst-metric badge ("LOAD 120%") on a stressed node's Table column header or Matrix row while Overloaded is on |
| `data-e2e="overview-toolbar"`, `data-e2e="matrix-pager"` | the overview toolbar and the matrix pager inside it |
| `aria-current="true"` | the row or column whose details are open |

A sticky toolbar pinned to the top of a scrolled container forms a separate
layer for overlap, spacing and hit tests. Controls within that toolbar still
share a layer. `checks.spec.ts` exercises both pinned and unscrolled controls.

Other attributes the checks read:

- `data-identity` on the element that shows an index, snapshot or node name. Truncating it without
  the full name in `title`, `aria-label` or `data-tooltip` is `truncated-identity`.
- `data-nowrap` on text that must stay on one line (time, duration, shards, progress).
- `data-e2e-allow="type1,type2"` on an element or an ancestor exempts it from those check types.
  Use it for a documented exception, with a comment saying why.

#### State assertions

| state | scenarios | asserts |
|---|---|---|
| `templates-list`, `component-templates-list` | S, M, L | one row per fixture template with one name button and one Delete button for the writer |
| `templates-preview` | S, M, L | wait for the simulation response and bring its Mappings heading into view |
| `nodes-table`, `nodes-problems-first` | S, M, L | one row per node; `td[data-label="Load"]` reads `\d+\.\d/\d+` and Load and CPU are visible at every width; Uptime and Version visible from 1280px and hidden below; `overload-marker` on exactly the nodes with heap, disk, CPU or load per core at warn or above (expectation computed with `src/nodeMetrics.ts` and `src/nodeProblems.ts` from the scenario), with the right `data-level`; `waiting-marker` on exactly the high-load, low-CPU node (`os-data-05` in M, `os-data-13` in L, none in S) |
| `overview-overloaded` (Table) and `overview-matrix` (Overloaded toggled on) | S, M, L | `stress-badge` on exactly the nodes `getNodeStress` marks stressed, and on the load fixture node (`os-data-05` in M, `os-data-13` in L) it reads "LOAD 120%" |
| `nodes-problems-first` | S, M, L | the first rows are the overloaded nodes in worst-first order and the first one is at `danger` (S has no overloaded node, so only the absence of markers is checked there) |
| `snapshots-list` | S, M, L | every `snapshot-row` holds exactly one name button (`button[data-tooltip="Show details"]`) and one Delete button inside its own row or card; the first page has min(25, snapshots) rows; no `<table>` below 1280px, a table from 1280px |
| `snapshots-restore-banner` | M, L | one `restore-cancel` per rediscovered target, reading "Cancel restore" |
| `shell-phone-menu` | all, phones | `phone-menu` is an open modal `<dialog>` with an accessible name, ends at the bottom edge, is as wide as the viewport, and every link and button in it is at least 40px high |
| `shell-hosts` | all | with a second cluster in `/api/hosts` the bar has the cluster picker with both |
| `shell-identity-long` | all | a long e-mail login: no cluster picker with one cluster, the account's tooltip carries the full login |
| `shell-identity-dialog` | all but phones | the account dialog for that login: name, login, role, permissions, version and Log out |
| `overview-columns-resized`, `overview-matrix-columns-resized`, `nodes-columns-resized`, `snapshots-columns-resized` | L, not phones (snapshots from 1280px) | widths stored as a drag would, reloaded, the pointer on the header row so every handle shows (`keepPointer`) |
| `overview-shard-sizes`, `overview-matrix-shard-sizes` | all, not phones | Shard sizes on in the Table and in the Matrix: chips carry number and size, the Matrix fits at least two per row |

To add a check, set `assert: async (page, ctx) => Issue[]` on the `StateDef`.
Return one `assertionIssue(selector, text, detail)` per failure. For example,
check that the source row has `aria-current` while its details are open.

### Interaction specs

`e2e/interactions/*.spec.ts` run alongside the render specs. Each file
selects its viewport and theme. Use the helpers in `interactions/helpers.ts`.

- `openPage(page, scenario, route)` sets up the mock and fixed clock, waits
  for content and returns the scenario and `unmocked` list. Assert that the
  list is empty at the end of each spec.
- Register `spyOn(page, method, pathRe)` after `openPage` and before the
  click. It records matching requests and answers them with `{}`.
- Verify that regression tests fail when the bug is present.

| spec | proves |
|---|---|
| `columns.spec.ts` | Index, a node column, the Matrix's shared index width, Nodes (only the dragged column moves) and Snapshots columns drag, survive a reload and reset on double-click; a click stores nothing; arrow keys step 16px. Polls get 15 s: a drag on L re-renders tens of thousands of cells |
| `details-actions.spec.ts` | index action confirmations, close button naming and clearing the previous cluster on switch |
| `fieldTypePicker.spec.ts` | grouped field types, search, custom types, keyboard selection and layout |
| `permissions.spec.ts` | viewer and admin controls, cluster-specific roles and redirects for restricted accounts |
| `templates.spec.ts` | index and component editors, mappings, focus on a new child, component order, previews, unsaved edits and deletion |
| `definition-json.spec.ts` | Form and JSON conversion in both template editors, pinned template actions, local file import, export by name, invalid drafts, read-only access, simulation, revisions and numeric precision |
| `service-index.spec.ts` | protected service indices in desktop and phone layouts |
| `theme.spec.ts` | default dark theme, theme selection and persistence |
| `nodes-exclude.spec.ts` | Exclude opens an alertdialog naming the node; no `PUT` to `cluster/settings` before confirming or after Cancel, exactly one (with the node in the exclude setting) after confirming |
| `loading.spec.ts` | static placeholders while the first Overview, Nodes and Snapshots responses are pending, table dimensions and the transition to loaded content |
| `recovery.spec.ts` | empty recovery binds the confirmation to the reviewed revision and requires `index:recover`. On 412 show a new preview and require confirmation again |
| `settings-leases.spec.ts` | dirty index, cluster and snapshot settings ignore backdrop clicks, retain changes on Cancel and discard without a write on confirmation. Index and cluster settings retry after 409 and 503 only on Save |
| `snapshots-filters.spec.ts` | on L the chips read All, Failed, Partial and In progress with the fixture's counts for both repositories (60 snapshots in all); Failed and Partial leave exactly those rows; the uncovered-indices warning shows the fixture's count |
| `snapshots-restore.spec.ts` | in S and L the restore dialog with renaming on marks only the indices whose renamed name exists (none in S, two in L, and the button is disabled by them), the button reads "Restore N indices (size)"; renaming off marks every index of the snapshot and disables the button; renaming on again drops the marks |

### Contrast

`e2e/contrast.ts` reads `src/styles/tokens.css`, resolves the dark (`:root`) and light
(`:root[data-theme="light"]`) tokens and computes WCAG contrast for a listed set of pairs: body,
muted, faint, accent and status text, and control and chip borders, each on the page, card and table
header backgrounds, plus status text on its own tint and tooltip text. Minimums: 4.5:1 for text, 3:1
for borders. It writes `contrast.json` and a section in `summary.md`, and exits non-zero only with
`E2E_STRICT=1`. A new colour token that carries text or a border goes into `buildPairs()`.

Borders come in two groups. Buttons, inputs, selects, filter pills, segmented controls and
interactive chips use `--color-border-interactive` ("control border", held to 3:1 in both themes).
`--color-border` and `--color-border-subtle` are for card and dialog edges, the table grid and
dividers ("decorative border", reported but not held to a minimum: WCAG 1.4.11 exempts them). A
control that draws its outline with a decorative token is a bug, whatever the script says; a
disabled control may fall back to the subtle one.
