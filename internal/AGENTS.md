# Cerebra backend

This guide also applies to `cmd/cerebra/` and `web/embed.go`.
Paths are relative to the [repository root](../AGENTS.md).

## Architecture

### Backend (`internal/`, `cmd/cerebra/`)

Go, stdlib `net/http` with Go 1.22+ `ServeMux` pattern routing. No framework, no
ORM — it's a thin typed proxy in front of the Elasticsearch/OpenSearch REST API.

- `cmd/cerebra/main.go`: loads config, builds `elastic.Registry` and
  `httpapi.Server` and `authn.Gate`. The gate routes `/auth/` to sign-in,
  callback and logout handlers. It requires a session for `/api/` and the
  SPA. Unauthenticated API calls receive 401. HTML navigation redirects to login.
  `version` (set via `-ldflags "-X main.version=..."` using the
  `VERSION` build argument) reaches both the topbar (via `/api/me`) and the
  shared login page — one value, two render paths.
- `internal/config`: YAML config (`config.yaml`, gitignored; `config.example.yaml` is
  the committed template) + `CEREBRA_*` env var overrides for the bind address,
  host list, host credentials, basic users, session secret and OIDC clients.
  `AuthConfig` holds `basicUsers`, `dex`, `keycloak`, `gitlab`, `session` and
  `customRoles`.
  `permissions.go` defines the permission set and role resolution (see
  Authentication & authorization below).
- `internal/elastic`: `Client` is an HTTP wrapper per configured host (private
  CA, optional mTLS and Basic auth). `Registry` keys clients by host name.
  `Overview()` aggregates `_cluster/health`, `_cat/indices`, `_cat/nodes`,
  `_cat/shards`, `_alias`, disk watermarks and snapshot coverage into one payload —
  the single call the Overview page and shard matrix poll. Each replica shares
  overlapping authorized polls per client (`internal/httpapi/overview.go`).
  The last disconnect cancels upstream work. Completed results are discarded.
  Stream shard rows and enforce `hosts[].responseLimits` after decompression
  for every cluster response (default 16 MiB, shards 16 MiB, snapshots 32 MiB).
  `snapshot_cache.go` warms the per-repository listings in the background
  and refreshes them on a timer (`config.SnapshotCacheConfig`, default 5 minutes).
  Three readers share the cache to avoid repeated scans. Overview builds
  its set of backed-up indices with `snapshottedIndices`. The Snapshots page
  reads the selected repository's records and sizes. `indexSnapshotCoverage`
  in `internal/httpapi/snapshot_coverage.go` supplies the "Held by N snapshots"
  popover and the index deletion guard.
  `elastic.SnapshotRecords` parses `_snapshot/<repo>/_all`. Both pages force
  a refresh via `POST /api/{host}/snapshot-cache/refresh`. Creating or deleting
  a snapshot through Cerebra calls `InvalidateSnapshotRepo` immediately.
  A list request with `recheck=true` also uses it when the cached repository
  contains an `IN_PROGRESS` snapshot. This needs only `snapshot:read` and
  leaves the full refresh timer unchanged.
  **Leave failed listings absent from the map.** An empty entry tells the
  deletion guard that the repository contains no snapshots. With
  `snapshotCache.enabled: false`, each call lists snapshots inline and
  `indexSnapshotCoverage` scans repositories concurrently.
  Fetch `TotalBytes` lazily via `_snapshot/<repo>/<name>/_status` only for
  `SUCCESS` snapshots, when the size is final. Cache the size by UUID and
  reuse it across refreshes. During warm-up and refresh, request only
  missing sizes. A later refresh can retry a failed lookup.
- `internal/httpapi`: HTTP handlers, one file per concern — `server.go` (routing +
  `require()` + audit logging), `indices.go`, `shards.go`, `shard_detail.go`,
  `shard_diagnostics.go` (allocation explain/cancel), `settings.go` (index +
  cluster settings), `snapshots.go`, `snapshot_coverage.go`, `nodes.go` (thread
  pools/memory), `recover_unassigned.go`, `templates.go` and `component_templates.go`.
  Index and component template writes share canonical
  JSON revisions in `json_revision.go`.
- `internal/models`: JSON response shapes shared between handlers and (implicitly)
  the frontend's TypeScript types in `web/frontend/src/api/types.ts` — **keep
  these two in sync by hand**, there's no codegen.
- `internal/authn`: see Authentication & authorization below.
- `web/embed.go`: embeds `web/frontend/dist` and serves it as an SPA fallback.

**Probe listener.** `GET /healthz` and the default-enabled `GET /metrics`
share `config.HealthAddr` (port 8081) outside the authentication gate.
`metrics.enabled: false` keeps probes working. Keep both paths off the
public listener, Service and Ingress. The optional PodMonitor selects the
named `health` pod port. Compose publishes it on loopback.
`internal/metrics` owns a private Prometheus registry per process. Label
only configured hosts, fixed operation families, lease types and bounded
outcomes. Never use raw URLs, resource names, usernames, IDs or error text.
Keep `monitoring/cerebra.json` at repository root in sync with the exporter.

**Report numeric parse failures.** For a non-empty, unparseable `_cat/*`
value, keep the field at `0` and add its JSON name to the row's `Unparsed`
list (`models.IndexSummary.Unparsed`, `models.ShardInfo.Unparsed`,
`models.NodeSummary.Unparsed`, `models.ThreadPoolStat.Unparsed`). The UI uses
`isUnparsed()` and `UnparsedValue` to distinguish a placeholder from a real zero.
Leave legitimate gaps unflagged, including an empty `docs.count` for a closed
index and `"-"` for an unbounded thread pool's size.
Parse all `_cat` numbers with `elastic.Atoi`/`Atoi64` or the internal
`atoi`/`atoi64`/`atof` helpers. Collect failures in `elastic.UnparsedFields`
and log them once per request as a `Warn`.

#### Routes and permissions

Every route is registered in `internal/httpapi/server.go` via
`require(config.PermX, handler)`, not inferred from HTTP method (e.g.
`POST .../shards/{shard}/explain` only reads). Any authenticated user can call
`GET /api/me` and `GET /api/hosts`. Host-scoped routes require the following grants.

| Permission | Covers |
|---|---|
| `cluster:read` | overview, nodes, snapshot coverage, unassigned primaries, index/cluster settings reads, shard detail, allocation explain, failed allocations, thread pools/memory, forcing a snapshot-cache refresh |
| `index:write` | close/open/refresh/flush/force-merge/clear-cache |
| `index:recover` | allocate empty primaries for a single index or cluster after confirmation |
| `index:delete` | delete an index, cancel an active restore with `snapshot:read` |
| `index:settings:write` | edit index settings |
| `shard:relocate` | relocate shard, cancel allocation |
| `cluster:settings:write` | edit cluster settings, change node exclusions, retry failed allocations |
| `index:template:read` | list and view index and component templates, simulate index templates |
| `index:template:write` | create, edit and delete index and component templates |
| `snapshot:read` | list repositories/snapshots/status, active snapshots and restores, restored indices, restore progress, read rate settings |
| `snapshot:write` | create/restore snapshot, repository settings, rate settings |
| `snapshot:restore:global-state` | restoring persistent cluster state, alongside `snapshot:write` |
| `snapshot:delete` | delete snapshot |

Built-in roles: `viewer` (every `*:read` permission) and `admin` (everything).
Both can be redefined under `auth.customRoles`. Each sign-in method uses its
own per-host mapping under `roleMapping`: `basicUsers`, `dexGroups`,
`keycloakGroups` or `gitlabGroups`. Groups match the literal values in the ID
token. GitLab uses direct membership. The server resolves assignments from the
current config for each request and requires a matching assignment for access.
`/api/hosts` lists accessible hosts with their
effective roles and permissions, which the frontend uses after a host switch.

#### Audit logging

`Server.require()` records each mutating route. For any permission other than `cluster:read`,
`index:template:read` or `snapshot:read` (logging every overview/nodes poll would drown the actions worth
reviewing), it writes one line to a `component=audit`-tagged logger with
request ID, username, permission, method, path, selected flags, client address (`X-Real-IP` from
the ingress, else the peer) and — via a `statusRecorder` wrapping
`http.ResponseWriter` — the response status. A `"denied"` line is logged
separately when the permission check fails before the handler ever runs.
The API returns `X-Request-ID` for matching actions to their details.
Keep arbitrary query parameters and metadata out of the audit log. Settings
changes log flattened keys and only allowlisted values. Authentication events
also carry `component=audit`.

#### Path names and settings that never reach the backend

`{index}`, `{repo}` and `{snapshot}` are spliced into backend URLs, so
`isSingleName` (`server.go`) lets through only one literal name: no `_` prefix,
no `*`/`,` (multi-target), no `/`/`?`/`#` (path change) and no `%` (the
backend decodes once more, so `%2A` would act as `*`). `PUT .../cluster/settings`
refuses `cluster.remote.*`, `search.remote.*` and the security plugin's
settings: remote seeds make every node dial an address of the caller's choosing.

## Authentication & authorization

- `auth.basicUsers` enables the local form. Each configured OIDC provider in
  `auth.dex`, `auth.keycloak` or `auth.gitlab` adds its own button.
  `config.Load` requires at least one sign-in method.
  `Gate.Wrap` protects the SPA shell and `/api/*` and routes `/auth/` to the
  sign-in handlers by mux pattern so encoded path segments stay gated.
- Each method mints the same HMAC-SHA256 signed `cerebra_session` cookie.
  It records the username, sign-in method, issuer and verified groups for OIDC,
  request host as audience, issued-at and expiry. The middleware checks the
  configured issuer for the sign-in method and resolves each cluster's role.
  The signed session includes a digest of `cerebra_binding`. Only sign-in
  sets the binding. Sliding renewal only updates the signed session cookie.
  Legacy sessions without the binding require a new sign-in.
- Multiple replicas share `auth.session.secret`, Host, providers and host
  configuration. Keep login independent of cluster availability and Basic
  throttling local. The Helm chart defaults to `replicaCount: 1`.
- `internal/httpapi/write_leases.go` coordinates writes through `.cerebra`.
  Keep cluster and index settings, node exclusions,
  snapshot rates and repository edits together. Both template kinds share
  a second lease.
  Acquire before reading current state, pass the lease context downstream
  and check ownership immediately before PUT or DELETE. Never fall back to
  local locking on failure. Local waiters respect cancellation. Stage the
  response until both locks have been released. Return 409 on contention
  and 503 on storage errors.
- Every feature that needs persistence uses `storage.New(client)` with
  mandatory creation and migration. Keep the fixed hidden write alias
  (`.cerebra`), schema marker, physical generation and document payload
  version in sync. Migrations drain writes and reindex documents without
  leases before a checked atomic swap. Preserve retired indices and never
  reuse a partial target. Keep the alias and every generation protected
  from direct Overview mutations, including shard actions.
- **Cross-origin and browser hardening** (`main.go`, `httpapi/headers.go`):
  `http.CrossOriginProtection` rejects state-changing requests whose
  `Sec-Fetch-Site`/`Origin` isn't this origin. `SameSite=Lax` alone doesn't
  cover it: a page on any sibling subdomain is "same site" and could POST with
  the cookie. Every response carries a CSP (`script-src 'self'`,
  `frame-ancestors 'none'`), `X-Frame-Options`, `nosniff`; `/api/*` answers are
  `no-store`. `apiMux.HandleFunc` caps request bodies at 1 MiB.
- `GET /auth/login` serves the available choices and `POST /auth/login`
  verifies Basic credentials against bcrypt. `GET /auth/<provider>/login`
  starts OIDC with provider-specific state, nonce and PKCE S256 cookies.
  Dex returns to `/auth/callback`, while Keycloak and GitLab use
  `/auth/<provider>/callback`. The shared OIDC code verifies the ID token,
  reads `groups` for Dex and Keycloak or `groups_direct` for GitLab, and
  requires at least one assigned cluster role. `GET /auth/logout` clears
  Cerebra's session, login binding and pending OIDC cookies. Provider SSO sessions expire
  or end according to the provider's own rules. A provider's optional
  `discoveryHost` lets the Compose container reach its dev issuer.
- `/api/me` gives the identity, version and polling settings. `/api/hosts`
  lists accessible clusters with their effective roles. The UI derives
  capabilities from the selected cluster, and `require()` enforces them.

## Known gotchas

- **`_cat/shards` returns a transition string, not a node name, for RELOCATING
  shards** (`"opensearch-1 -> 10.200.0.3 <node-id> opensearch-3"`).
  `splitRelocatingNode()` in `internal/elastic/overview.go` splits it into the
  source node (where the shard still serves from) and `relocatingTo` (the
  destination) — without this, a relocating shard matches no node and vanishes
  from the matrix and from per-node shard counts mid-transfer. `ShardBoard`
  synthesizes a non-draggable ghost chip on the destination node from
  `relocatingTo`, since ES returns only the one row.
- **`_cat/*` URL shape**: the index name goes *after* the endpoint —
  `_cat/shards/<index>`, `_cat/recovery/<index>` — not before, like most other
  index APIs. Getting this backwards silently 404s.
- **`_cat/*` endpoints return human-readable sizes by default** (`"238.9mb"`) —
  always pass `bytes=b` for a parseable integer.
- **`_cat/nodes` has no reliable `shards` column** across ES/OpenSearch versions
  in practice — shard count per node is computed by cross-referencing
  `_cat/shards` instead.
- **`_cat/nodes` has no CPU core count or physical RAM either** — `NodesOS`
  (`_nodes/os`) and `NodesOSStats` (`_nodes/stats/os`) fill both in. Two
  separate processor counts exist: `available_processors` is what the OS
  sees, `allocated_processors` is what ES/OpenSearch is configured to use
  (capped lower by the `processors` setting) — `NodeSummary.CPUCores` is the
  former, `.AllocatedCPUs` the latter, and the frontend only shows the gap as
  a tooltip when they actually differ.
- **Disk watermark thresholds come from the live cluster**, not a hardcoded
  percentage: read off `cluster.routing.allocation.disk.watermark.low`/`.high`
  with `include_defaults=true`, falling back to ES's own 85%/90% defaults when
  the watermark is set as an absolute byte value (unconvertible without a single
  disk size to divide by).
- **Route every single-index request through `indexClient`.** Go's `ServeMux`
  accepts `_all`, `*` and `i1,i2` as a single `{index}` segment. Passing
  `r.PathValue("index")` directly to Elasticsearch or OpenSearch can target
  multiple indices. `indexClient` calls `validateSingleIndexName` in
  `internal/httpapi/server.go` to reject these values. Keep
  `TestValidateSingleIndexName` covering this behavior.
- **`allocate_empty_primary` is only safe when the shard genuinely has no live
  copy anywhere.** `handleRecoverUnassigned` checks for live copies on the
  server for both single-index and cluster-wide recovery.
- **`PUT _snapshot/<repo>` replaces a repository's settings wholesale.**
  `handleUpdateRepositorySettings` reads the current settings first and overlays
  the change, or bucket/endpoint/credentials would be wiped.
- **Omitting a repository setting does not clear it** — ES keeps what's
  registered; clearing one needs an explicit `null`, which then comes back as a
  present-but-null key, so `handleListRepositories` filters nulls out rather
  than showing them as configured.
- **Index deletion requires a verified backup or explicit override.**
  The drawer uses cached coverage. On DELETE, `deleteAllowedBySnapshot`
  checks current repository names and refuses unreadable repositories.
  With warm coverage, verify just the newest matching snapshot using
  `SnapshotMetadata` (name, UUID, SUCCESS and membership). A direct lookup
  already read the live listings. Never retry with an override automatically.
  HTTP 409 `snapshot_unverified` requires a fresh typed confirmation in
  `IndexDetailDrawer`. While coverage is pending, disable deletion. The
  `overrideMissingSnapshot=true` flag bypasses only the backup check.


## Backend tests

- `internal/metrics` compares Grafana selectors with scraped metrics on
  Linux. Run tests from a checkout that includes `monitoring/cerebra.json`.
  `cmd/cerebra` tests both listeners, port conflicts and request draining.
- `internal/config`: environment overrides, required fields for sign-in and
  the shared session config, built-in/custom role resolution, and YAML loading
  with separate Keycloak and GitLab credentials and role mappings.
- `internal/authn`: session cookie sign/verify round-trip and tamper/expiry/
  other-host/max-lifetime rejection; the basic-auth verifier plus the full
  login/cookie/logout/post-logout-redirect cycle and issuer binding.
  `dex_flow_test.go` and `oidc_test.go` use local fake OIDC providers built
  on go-oidc's `oidctest` to check PKCE, provider-specific state, exact group
  matching and role isolation across separate login and callback replicas.
  `TestSignInCookieAttributes` checks Secure defaults and overrides, scope,
  lifetime, HttpOnly and SameSite for Dex and session cookies.
  Middleware tests check logout cookie expiry
  for all providers and the encoded `/auth/` paths. `TestSanitizeReturnTo`
  checks the login return path. `TestLoginPageProviderLinks` checks
  the text and return path of each provider link. `TestRoleForGroups`
  covers custom roles with fewer or more permissions than the viewer
  and the role-name tie-breaker for equal counts.
- `internal/httpapi` covers the permission gate, audit logging, name
  validation, index actions, shard detail, allocation diagnostics and
  recovery through a mocked reroute. Snapshot tests exercise both direct
  and cached coverage. `TestCachedSnapshotDeleteRevalidatesNewest` and
  `details-actions.spec.ts` cover stale backups and typed override.
  `TestClusterResponseBounds`, `TestStreamedShardsRejectInvalidOrOversizedArrays`
  and `TestOverview*` cover response limits, shared reads and cancellation.
  Restore and recovery tests
  check protected service indices.
- `internal/storage` tests cover alias safety, migration and lease renewal.
  `TestComposeReplicaLeases` checks contention, independent keys and release
  without relying on a particular API route. `TestClusterWriteLeases` checks
  the lease key and ownership check on each protected route.
  `TestComposeStorage` models a crashed owner and stale renewal.
  `e2e/interactions/settings-leases.spec.ts` checks that both the index and
  cluster settings editors retain drafts after 409 and 503 and retry the
  same payload only on explicit save.
  Run `make cluster-test` with Docker Compose, Bash and OpenSSL 3 installed.
  `scripts/test-cluster.sh` uses `tests/cluster/compose.yaml` to start three
  temporary OpenSearch nodes. Two require mTLS and reject clients without
  certificates. `TestComposeOptionalClientTLS` checks the third with and
  without a certificate. The suite also runs `TestComposeStorage`,
  `TestComposeReplicaLeases`, `TestComposeShardRelocation` and
  `TestComposeReplicas` with two Cerebra processes, then removes the cluster.
- Other HTTP tests cover overview aggregation, JVM pools, circuit breakers,
  thread pool parsing, snapshot cache refresh permissions, restore progress,
  concurrent allocation exclusions, recovery eligibility, settings allowlists,
  template writes and revisions, snapshot creation, restore permissions and
  delayed alias tagging.
- `internal/elastic` covers number parsing, relocating nodes, stress thresholds,
  parallel overview calls and partial failures. `snapshot_cache_test.go`
  checks shared refreshes, failed repositories, size lookups and UUID-based
  reuse across refreshes.
