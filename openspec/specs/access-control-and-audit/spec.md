# access-control-and-audit Specification

## Purpose
Cerebra checks permissions for each cluster and route. The audit log records authentication events, mutations and denied writes. Routine reads and denied reads stay out of the audit log.

## Requirements
### Requirement: A fixed set of thirteen permissions
The system SHALL recognise thirteen permissions in the canonical order checked below. Template permissions cover index and component templates.

Verification: `TestRolesPermissionsOrdering` and `TestBuildRolesRejectsUnknownPermission` check ordering and unknown permissions.

#### Scenario: Canonical order
- **WHEN** the permissions of a role are listed
- **THEN** they appear in this order regardless of the declaration order
  `cluster:read`, `cluster:settings:write`, `index:write`, `index:recover`, `index:delete`, `index:settings:write`, `shard:relocate`, `index:template:read`, `index:template:write`, `snapshot:read`, `snapshot:write`, `snapshot:restore:global-state`, `snapshot:delete`

### Requirement: Built-in roles viewer and admin
The system SHALL provide a `viewer` role holding `cluster:read`, `index:template:read` and `snapshot:read`, and an `admin` role holding every permission. Both SHALL be redefinable under `auth.customRoles`.

Verification: `TestBuiltinRoles` and `TestBuildRolesCustom`; unit tests on role resolution are right because everything else relies on this table.

#### Scenario: Viewer
- **WHEN** a viewer calls an `index:delete` route
- **THEN** the call is refused with 403

#### Scenario: Redefined built-in
- **WHEN** `auth.customRoles` redefines `viewer` with a different permission list
- **THEN** the redefinition replaces the built-in grants

### Requirement: Custom roles are named sets of permissions
The system SHALL accept custom roles under `auth.customRoles` as named lists of permissions, merged over the built-ins, and SHALL reject an empty role name or a permission outside the known set.

Verification: `TestBuildRolesCustom`, `TestBuildRolesRejectsUnknownPermission` and `TestRequire` (cases "custom role within scope", "custom role out of scope", "custom role denied index write").

#### Scenario: Snapshot operator
- **WHEN** a custom role grants `cluster:read`, `snapshot:read` and `snapshot:write`
- **THEN** its holder can create snapshots but cannot delete them or close indices

### Requirement: Cluster role assignments
The system SHALL use the host mapping for the sign-in method: `basicUsers`, `dexGroups`, `keycloakGroups` or `gitlabGroups` under `roleMapping`. Access SHALL require a matching assignment. Custom roles SHALL come from `auth.customRoles`.

Verification: `TestLoadClusterRoleMappingsAndCustomRoles` checks configuration. `TestOIDCProvidersKeepAttemptsAndRolesSeparate` checks provider isolation. The cluster switch test checks displayed permissions.

#### Scenario: Two providers return the same group name
- **WHEN** Keycloak and GitLab each return a group with the same path
- **THEN** each sign-in grants the role assigned by its own provider's mapping

#### Scenario: An operator has different roles in dev and prod
- **WHEN** an operator with dev write permissions and prod read permissions sends a write to each cluster
- **THEN** the dev request reaches its backend and the prod request returns 403 before contacting its backend

#### Scenario: A cluster has no matching assignment
- **WHEN** a signed-in caller has no role on a cluster with an explicit mapping
- **THEN** the host is omitted from `/api/hosts` and a direct API request to it returns 403

### Requirement: Every API route declares its permission explicitly
The system SHALL gate every `/api/` route except `GET /api/me` and `GET /api/hosts` behind a permission chosen per route, not inferred from the HTTP method.

Verification: `TestHostRoutePermissions` denies each route when its permission is missing. `TestCancelRestore` and `TestRestoreSnapshotGlobalStatePermission` cover additional checks.

#### Scenario: Read-only POST
- **WHEN** a viewer posts to `/api/{host}/indices/{index}/shards/{shard}/explain`
- **THEN** it is allowed because explain only reads

#### Scenario: Plain DELETE
- **WHEN** a role without `index:delete` sends `DELETE /api/{host}/indices/{index}`
- **THEN** the response is 403 and the backend is never called

#### Scenario: Cluster reads
- **WHEN** a route reads cluster state (overview, nodes, allocation exclusions, settings reads, shard detail, allocation explain, snapshot-cache refresh)
- **THEN** it needs `cluster:read`

#### Scenario: Index and shard changes
- **WHEN** a route closes, opens, refreshes, flushes, force-merges or clears caches
- **THEN** it needs `index:write`, while deleting needs `index:delete`, settings edits need `index:settings:write`, and relocation or allocation cancel needs `shard:relocate`
- **AND** allocating empty primaries requires `index:recover` for either scope
- **AND** cancelling a restore requires both `snapshot:read` and `index:delete`

#### Scenario: Cluster settings and snapshots
- **WHEN** a route edits cluster settings, changes node allocation exclusions or retries failed allocations
- **THEN** it needs `cluster:settings:write`, while snapshot reads need `snapshot:read`, create, restore and repository or rate settings need `snapshot:write`, and snapshot deletion needs `snapshot:delete`. Restoring global cluster state also needs `snapshot:restore:global-state`.

#### Scenario: Index and component templates
- **WHEN** a route lists or reads index or component templates, or simulates an index template
- **THEN** it needs `index:template:read`, while creating, editing or deleting either needs `index:template:write`

### Requirement: A missing permission means 403 and the handler does not run
The system SHALL answer 403 with `{"error":"forbidden"}` when the caller lacks the route's permission or no principal is attached, without running the handler.

Verification: `TestRequire` (eight cases including no principal, viewer denied a write, unknown role grants nothing); `TestRequireAuditDenied` asserts the handler never runs.

#### Scenario: Typo in a role name
- **WHEN** a request's principal has a role name that is not in the role table
- **THEN** it holds no permissions and every gated route answers 403

### Requirement: /api/me and /api/hosts are open to any authenticated caller
The system SHALL let any authenticated principal call `GET /api/me`, which returns username, the snapshot polling intervals (`snapshotListSeconds`, `snapshotProgressSeconds`), the restore tracking limit (`restoreProgressLimit`) and the server version, and `GET /api/hosts`, which returns the names, URLs, roles and permissions of clusters the caller can access.

Verification: `TestHandleMeReportsIdentityAndPolling` (identity, version and polling) and `TestHandleHostsListsConfiguredClusters`.

#### Scenario: Viewer loads the app
- **WHEN** a viewer opens the UI
- **THEN** `/api/me` reports the viewer's identity and `/api/hosts` lists each available cluster with its effective permissions

### Requirement: Mutating actions are audit-logged with who, what and outcome
For every permitted action except `cluster:read`, `index:template:read` and `snapshot:read`, Cerebra SHALL record a `component=audit` route entry with `request_id`, `user`, `role`, `host`, `permission`, `method`, `path`, `query`, `remote` and response `status`.

Verification: `TestRequireAudit` checks route entries. `TestAuditDetailsAndRedaction` checks correlation, target fields and filtering.

#### Scenario: Correlating details without logging arbitrary parameters
- **WHEN** an operator moves a shard, cancels allocation, recovers an empty primary or restores a snapshot
- **THEN** the server generates the ID returned in `X-Request-ID` and uses it on the route and target records
- **AND** only boolean `create` and `overrideMissingSnapshot` values may appear in the logged query

#### Scenario: Index deleted
- **WHEN** an admin deletes an index and the backend answers 200
- **THEN** one audit line records the user, `index:delete`, `DELETE`, the path, the query, the caller address and status 200

#### Scenario: Guard override
- **WHEN** an index delete is sent with `overrideMissingSnapshot=true`
- **THEN** the audit line's query contains that flag

### Requirement: Reads are not audit-logged
The system SHALL NOT write audit lines for `cluster:read`, `index:template:read` or `snapshot:read` routes, so that polling does not bury the actions worth reviewing; a refused read (403) is likewise not logged.

Verification: `TestRequireAudit` (case "read permission is not audited"); a negative assertion on the log buffer is the right check.

#### Scenario: Overview poll
- **WHEN** the UI polls the overview every few seconds
- **THEN** no audit line is produced

### Requirement: Refusals are audit-logged
The system SHALL write a `denied` audit line, with the same identifying fields, when a caller lacks a non-read permission, before the handler would have run.

Verification: `TestRequireAuditDenied` (viewer refused `index:delete` produces a line naming `denied` and the user).

#### Scenario: Viewer attempts a delete
- **WHEN** a viewer calls an `index:delete` route
- **THEN** the response is 403 and a `denied` audit line names the viewer

### Requirement: Settings changes log keys and selected values
Alongside the route entry, Cerebra SHALL log flattened cluster and index setting keys. Only replica counts, refresh intervals, node exclusions and disk watermarks may include values. Other values SHALL be redacted.

Verification: `TestAuditSettingsLogsKeysAndValues` checks identity, paths, keys and values for settings and both template kinds.

#### Scenario: Other administrative writes
- **WHEN** an operator edits a template
- **THEN** audit entries omit metadata, mappings and aliases
- **AND** changing repository settings or snapshot rates produces only a route entry without setting keys or values

#### Scenario: Watermark change
- **WHEN** an operator saves a changed cluster-setting
- **THEN** the log shows the user, the path and the changed disk watermark with its new value

### Requirement: Logins are audit-logged
The system SHALL tag successful logins, OIDC group denials and Basic password failures with `component=audit` and include the remote address. OIDC logs SHALL include provider, issuer and subject. Success logs include user and roles. OIDC denials include email and groups. Basic failures include the submitted username. Passwords SHALL never be logged.

Verification: `TestBasicLoginAuditsFailure`, `TestBasicLoginAuditsSuccess` and `TestDexCallbackAuditsLogins` check the audit records.

#### Scenario: Failed password
- **WHEN** a user posts a wrong password
- **THEN** a warning audit line records the username and remote address and nothing secret

### Requirement: The caller address is for logging only
The system SHALL take the caller address from `X-Real-IP` when present, otherwise from the peer address, and SHALL NOT use it for any access decision because it can be spoofed by anyone who reaches the pod around the ingress.

Verification: `TestBasicLoginAuditsFailure` and `TestBasicLoginAuditFallsBackToPeerAddress` check the logged address. `TestBasicLoginThrottlesRepeatedAttempts` changes `X-Real-IP` without resetting the account limit.

#### Scenario: Header supplied by ingress
- **WHEN** a request carries `X-Real-IP: 203.0.113.7`
- **THEN** audit lines show that address as `remote`

### Requirement: The UI mirrors permissions as a courtesy
The UI SHALL hide or disable unauthorized controls and label disabled actions with the required permission. It SHALL assume no permissions until `/api/hosts` supplies the cluster role. The server SHALL enforce permissions independently.

Verification: `e2e/interactions/permissions.spec.ts` checks viewer and admin controls after roles load.

#### Scenario: Viewer sees a disabled action
- **WHEN** a viewer opens an index's detail drawer
- **THEN** Delete, Close and Flush are disabled with a tooltip naming the missing permission

#### Scenario: Identity dialog
- **WHEN** a user clicks their name in the top bar
- **THEN** a dialog shows their role and each permission with a one-line description
