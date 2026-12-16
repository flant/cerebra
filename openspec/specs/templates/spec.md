# templates Specification

## Purpose
The Templates page manages composable index templates and the component templates they reuse: what an index about to be created will inherit, and which template it will inherit it from. It exists because a mapping or shard-count mistake in a template is silent — it only shows up on the next index the pattern catches, by which point the wrong setting is already final — and because template edits change cluster state and must stay gated and audited like any other write.

## Requirements
### Requirement: Template lists
The system SHALL list index templates with name, index patterns, composed_of entries and priority, and component templates with name and the templates using each one, both read with `index:template:read`.

Verification: `TestListIndexTemplatesParsesAndSorts`, `TestListComponentTemplatesParsesAndSorts` and `TestListComponentTemplatesUsedBy` check order and dependencies. `templates-list` and `component-templates-list` check row counts and writer controls.

#### Scenario: Cluster with index and component templates
- **WHEN** the Templates page loads
- **THEN** both lists appear, each row naming its patterns or its dependents

#### Scenario: Reader without template permission
- **WHEN** a principal lacking `index:template:read` requests either list
- **THEN** the request is refused before the handler runs

### Requirement: Index template editor
The system SHALL edit a template's index patterns, composed_of, priority, settings and mappings, saving through `PUT index-templates/{name}` under `index:template:write`.

Verification: `e2e/interactions/templates.spec.ts` ("Save on an existing index template…", the Composed of picker and chip-order cases); `TestPutIndexTemplateRoundTripsBodyToSnakeCase` for the body the backend forwards.

#### Scenario: Patterns are chips, not free text
- **WHEN** the operator types a pattern and presses Enter or comma
- **THEN** it becomes its own chip, removable on its own

#### Scenario: Choosing a component in the form
- **WHEN** the operator adds a component in Form view
- **THEN** the picker offers component templates from the selected cluster

#### Scenario: Order of composed_of is kept
- **WHEN** several component templates are listed
- **THEN** they apply in list order, a later one overriding what an earlier one sets

### Requirement: Template edits preserve unedited fields
Index and component template edits SHALL preserve metadata, aliases, mapping options and other fields outside the editor. Lists, matching and simulations SHALL preserve 64-bit integers.

Verification: `TestIndexTemplateKeepsAdditionalFields`, `e2e/mappings.spec.ts`, `e2e/templateMatch.spec.ts` and `e2e/interactions/definition-json.spec.ts` cover field preservation, matching and numeric precision.

#### Scenario: An operator edits one field
- **WHEN** an existing template loads with a revision and the operator edits a field
- **THEN** the save sends that revision and preserves all fields outside the editor

### Requirement: Template creation and revision checks
Template PUT requests SHALL specify exactly one of `create=true` for creation or the non-empty `revision` loaded by the editor for updates. Missing or conflicting modes SHALL return 400.

Verification: `TestTemplateWritesDistinguishCreateAndRevisionCheckedEdit` checks both PUT modes. `e2e/interactions/templates.spec.ts` checks the editor requests.

#### Scenario: Missing or stale revision
- **WHEN** the template has not yet loaded with a revision
- **THEN** Save is disabled
- **AND** if the template later changes or disappears, an update with the previous revision returns 409

#### Scenario: Duplicate name on creation
- **WHEN** an operator creates a template with an existing name
- **THEN** the backend's `create=true` constraint prevents replacement

### Requirement: Extend long template forms
Index and component template editors SHALL keep the add action visible within each editable settings or mappings section while it scrolls.

Verification: `definition-json.spec.ts` and `templates.spec.ts`.

#### Scenario: Append a setting or mapping
- **WHEN** a writer adds a row after scrolling through a long section
- **THEN** the editor reveals and focuses the new key or field path below the section header

### Requirement: Mapping field types
The system SHALL offer every field type OpenSearch documents, grouped by its documented category and searchable, and SHALL accept a type outside that list.

Verification: `e2e/interactions/shell-coverage.spec.ts` checks a fixed catalogue by category. `fieldTypePicker.spec.ts` checks search, keys and custom types. On updates, compare the catalogue with [OpenSearch field types](https://docs.opensearch.org/latest/mappings/supported-field-types/).

#### Scenario: Picking a documented type
- **WHEN** the operator opens the type picker and types part of a name
- **THEN** only matching types remain, under their category headings

#### Scenario: Type the picker does not list
- **WHEN** the operator enters a type absent from the list — an older cluster's, a newer version's — and commits it
- **THEN** it is saved as entered rather than replaced by a listed one

#### Scenario: Child field under an object
- **WHEN** a field's type is `object` or `nested`
- **THEN** that row offers adding a field beneath it, with the parent's dotted path already applied

### Requirement: Effective settings preview
The system SHALL preview what the cluster would actually apply for the edited body, including composed_of merging, through `POST index-templates/{name}/_simulate` without saving.

Verification: `TestSimulateIndexTemplateFlattensSettingsAndMapsOverlapping` checks the response. `templates.spec.ts` verifies that the preview uses unsaved edits without writing them. The `templates-preview` render checks the open result across viewport sizes.

#### Scenario: Preview before saving
- **WHEN** the operator asks for the effective settings
- **THEN** the merged settings and mappings are shown, and nothing is written

#### Scenario: Overlapping templates
- **WHEN** another template's patterns overlap the edited one's
- **THEN** those templates are named, since priority alone decides which wins

### Requirement: Which template an index came from
The system SHALL resolve an index's template client-side by matching `index_patterns` and taking the highest priority.

Verification: `e2e/templateMatch.spec.ts` pins the cases (glob handling, priority ties, regex metacharacters, full-match).

#### Scenario: Two templates match one index
- **WHEN** an index name matches the patterns of more than one template
- **THEN** the one with the higher priority is named as its template

### Requirement: Unsaved edits are not lost to a stray click
The system SHALL ignore backdrop clicks while the editor holds unsaved edits and SHALL confirm an explicit close.

Verification: `e2e/interactions/templates.spec.ts` ("A backdrop click is ignored while the editor holds unsaved edits", which asserts no discard prompt appears either, since a click merely deflected into one would look the same; plus the clean-editor and explicit-close cases).

#### Scenario: Click outside a dirty editor
- **WHEN** the operator clicks the backdrop with unsaved edits open
- **THEN** the dialog stays open and the edits survive

### Requirement: Template writes are gated and audited
Template changes SHALL require `index:template:write` and a single literal name. Saves SHALL log flattened settings keys and only the values permitted by the audit policy. Both template kinds SHALL hold one cluster lease across the revision check and mutation.

Verification: `TestClusterWriteLeases` checks both kinds. `TestPathTemplateNameRejectsWildcardsAndMultiNames` checks targets. `TestRequireAudit` and `TestAuditSettingsLogsKeysAndValues` check logs.

#### Scenario: Wildcard or multi-target name
- **WHEN** a request names the template `_all`, `a,b` or a wildcard
- **THEN** it is refused rather than passed to the cluster

#### Scenario: Saving a template
- **WHEN** a save succeeds
- **THEN** the action log records the principal, permission and response status, and a separate settings entry records the principal, path and flattened values

#### Scenario: Deleting a component template still in use
- **WHEN** a component template is deleted while an index template's `composed_of` still names it
- **THEN** the cluster refuses the delete, and the UI's confirmation names the index templates using it before the operator confirms

### Requirement: Template JSON editing and files
The index and component template editors SHALL offer Form and JSON views of the same draft for new and existing templates. Each editor SHALL import and export a single OpenSearch PUT body. The Templates page SHALL omit the separate transfer action.

Verification: `e2e/interactions/definition-json.spec.ts` checks conversions, file contents, permissions and saved requests. The `templates-json` and `component-templates-json` renders check both layouts.

#### Scenario: Switching views with unsaved edits
- **WHEN** a writer changes the form, switches to JSON, edits the definition and returns to Form
- **THEN** each view reflects the latest draft, including ordered `composed_of` names, exact numbers and fields outside the form
- **AND** an index template preview and save use the current draft with at least one index pattern

#### Scenario: Importing a local file
- **WHEN** a user with `index:template:write` selects Import JSON and opens a valid template file
- **THEN** the editor replaces the draft in the same view and keeps the dialog's name and original revision
- **AND** the cluster receives no write until the user saves

#### Scenario: Invalid JSON
- **WHEN** the writer enters invalid JSON
- **THEN** the editor shows the error, keeps the text available for correction and prevents saving
- **AND** an invalid file import preserves the previous draft

#### Scenario: Exporting a single template
- **WHEN** a reader chooses Export JSON in either view
- **THEN** the browser downloads the current definition as `<name>.json` without the name, Cerebra revision or referenced component bodies
- **AND** a user with only `index:template:read` can switch views and export but cannot import or edit
