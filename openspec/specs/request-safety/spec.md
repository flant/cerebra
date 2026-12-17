# request-safety Specification

## Purpose
Cerebra is a thin proxy: whatever reaches its API ends up as a request to an Elasticsearch/OpenSearch cluster that holds production data. This capability lists the guards that stop a browser, a sibling web page or a crafted path from turning "act on one thing" into "act on everything" or into an unintended cluster change. It also records the trust model towards the backend, where cerebra enforces per-role access in front of one shared service account.

## Requirements
### Requirement: Cross-origin state-changing requests are rejected
The system SHALL reject state-changing requests (non-safe methods) whose `Sec-Fetch-Site` or `Origin` shows another origin, for every route on the main listener including `/auth/`. `SameSite=Lax` alone is not enough because any page on a sibling subdomain is "same site".

Verification: `TestCrossOriginProtectionRejectsForeignOrigin` checks safe and same-origin calls and foreign writes including `/auth/login` against the standard library guard alone.

#### Scenario: Forged form from a sibling subdomain
- **WHEN** a page on another origin posts to an API route with the user's cookie attached
- **THEN** the request is rejected before it reaches the handler

#### Scenario: Same-origin SPA call
- **WHEN** the SPA issues a `PUT` from the cerebra origin
- **THEN** the request passes this check

### Requirement: Every response carries browser hardening headers
The system SHALL send on every main-listener response a CSP limiting scripts, fonts, images, connections and forms to the same origin with `frame-ancestors 'none'`, plus `X-Frame-Options: DENY`, `nosniff` and `Referrer-Policy: same-origin`.

Verification: `TestSecurityHeaders` (CSP `frame-ancestors` and `script-src`, `X-Frame-Options`, `nosniff`, `Referrer-Policy`); the rest of the policy is not asserted.

#### Scenario: Framing attempt
- **WHEN** another site embeds cerebra in a frame
- **THEN** the browser refuses because of `frame-ancestors 'none'` and `X-Frame-Options: DENY`

#### Scenario: Inline script
- **WHEN** injected markup tries to run an inline script
- **THEN** the policy blocks it because `script-src` is `'self'`

### Requirement: API answers are never cached
The system SHALL send `Cache-Control: no-store` on every `/api/` response.

Verification: `TestAPIMiddleware` (asserts `no-store` on a small request).

#### Scenario: Shared proxy
- **WHEN** an API response passes through a caching proxy
- **THEN** the header forbids storing it

### Requirement: API request bodies are bounded
The system SHALL limit reads of `/api/` request bodies to 1 MiB. This limit SHALL NOT truncate responses.

Verification: `TestAPIMiddleware` checks both small and oversized requests.

#### Scenario: Oversized settings body
- **WHEN** a client sends a 2 MiB JSON body to a settings route
- **THEN** the body is not accepted and no backend call is made

### Requirement: Server timeouts bound slow clients
The main listener SHALL use a 10 second header timeout, a 30 second read timeout, a 2 minute idle timeout and no write timeout. The health listener SHALL use a 10 second header timeout.

Verification: `TestListenerTimeouts`, `TestBackendTrustCredentialsAndTimeout` and `TestFaultUnknownMutationOutcomeIsNotReplayed`.

#### Scenario: Slow header
- **WHEN** a client trickles request headers for longer than 10 seconds
- **THEN** the connection is closed

### Requirement: Per-host cluster request timeout
Cerebra SHALL bound each backend request and each Overview load by `hosts[].requestTimeoutSeconds`. Zero or omission SHALL select 30 seconds. Negative or overflowing values SHALL fail validation. A host replacement by name SHALL retain the timeout.

Verification: `TestHostRequestTimeout`, `TestBackendTrustCredentialsAndTimeout`, `TestSlowSnapshotListing` and `test_request_timeout`.

#### Scenario: Slow repository
- **WHEN** a host allows 120 seconds and its snapshot listing takes 75 seconds
- **THEN** the request succeeds and the default for other hosts remains 30 seconds

### Requirement: Index names in paths must denote exactly one literal index
The system SHALL reject with 400 any `{index}` that is empty, >255 bytes, `.`, `..`, `_`/`+`/`-`-prefixed, or contains `*`, `,`, `:`, delimiters, `%`, spaces or control characters, and SHALL refuse cluster security indices (`.opendistro_security`, `.security*`) with 403.

Verification: `TestValidateSingleIndexName`, `TestProtectedSecurityIndicesAndPlusNamesRejected`, `TestIndexActionRoutes`, `TestRecoveryScope`.

#### Scenario: Wildcard delete
- **WHEN** a caller sends `DELETE /api/local/indices/*`
- **THEN** the response is 400 and nothing is deleted

#### Scenario: Double-encoded wildcard
- **WHEN** the path value decodes to `%2A`
- **THEN** it is rejected because the backend would decode it again into `*`

#### Scenario: Ordinary names
- **WHEN** the name is `logs-2026.11.17` or `.kibana_1`
- **THEN** it is accepted

#### Scenario: Underscore prefix
- **WHEN** the name is `_all` or `_cat`
- **THEN** it is rejected because it would address every index or an API endpoint

#### Scenario: Path delimiters
- **WHEN** the name contains `/`, `?` or `#`
- **THEN** it is rejected because it would change the backend path

#### Scenario: Cross-cluster syntax
- **WHEN** the name is `remote:idx`
- **THEN** it is rejected because it would address another cluster

### Requirement: Repository, snapshot and template names follow the same single-name rule
The system SHALL accept one literal name for `{repo}`, `{snapshot}` and `{template}`. Colons are allowed. The server SHALL reject wildcard and multi-target expressions with status 400 before contacting the cluster.

Verification: `TestPathRepoSnapshot` covers literal names, colons, wildcards, lists, encoded names, `_all`, empty names and slashes. `TestPathTemplateNameRejectsWildcardsAndMultiNames` covers templates.

#### Scenario: Delete with wildcard snapshot
- **WHEN** a caller sends a snapshot delete whose snapshot name is `*`
- **THEN** the response is 400 and the repository is untouched

#### Scenario: Delete with wildcard template name
- **WHEN** a caller sends an index or component template delete whose `{template}` is `*` or a comma-separated list
- **THEN** the response is 400 and nothing is deleted

### Requirement: Remote-cluster and security-plugin settings cannot be changed
The system SHALL refuse with 400 any cluster-settings key containing wildcards (`*`, `?`) or lying under remote-cluster, security-plugin (`plugins.security`, `opendistro_security`, `xpack.*`), alerting/notification/ML connector, `action.destructive_requires_name`, `script` or `cluster.blocks` prefixes.

Verification: `TestDeniedClusterSetting`, `TestUpdateClusterSettingsRejectsDeniedKey`, `TestUpdateClusterSettingsAllowsAllowedKey`.

#### Scenario: Nested remote seeds
- **WHEN** the body sets `{"persistent":{"cluster":{"remote":{"x":{"seeds":["10.0.0.1:9300"]}}}}}`
- **THEN** the update is refused naming the key

#### Scenario: Allocation settings
- **WHEN** the body sets `cluster.routing.allocation.exclude._name`
- **THEN** the update is allowed

#### Scenario: Why remote seeds are refused
- **WHEN** a body would add a remote seed
- **THEN** it is refused because every node would dial an address of the caller's choosing

### Requirement: Snapshot and repository settings use allow-lists
The system SHALL accept only allow-listed keys on the snapshot rate-settings route (five recovery and snapshot throughput settings, written as persistent) and the repository-settings route (six throttle and compression settings), answering 400 otherwise.

Verification: `TestUpdateSnapshotRateSettingsAllowList` and `TestUpdateRepositorySettingsAllowList` (an allowed key, a foreign key refused with the backend never called, an empty body refused).

#### Scenario: Foreign key
- **WHEN** a client sends `bucket` to the repository-settings route
- **THEN** the response is 400 "setting is not editable: bucket"

#### Scenario: Rate settings
- **WHEN** a request sets `indices.recovery.max_bytes_per_sec`, `indices.recovery.max_concurrent_file_chunks`, `snapshot.max_concurrent_operations`, `snapshot.repository.max_outstanding_ops` or `cluster.snapshot.info.max_concurrent_fetches`
- **THEN** it is accepted

#### Scenario: Repository settings
- **WHEN** a request sets `max_restore_bytes_per_sec`, `max_snapshot_bytes_per_sec`, `chunk_size`, `max_retries`, `compress` or `server_side_encryption`, an empty value clearing it
- **THEN** it is accepted

### Requirement: Repository updates overlay, never replace
The system SHALL read a repository's current settings and overlay only the requested keys before writing, because the backend replaces repository settings wholesale and would otherwise wipe bucket, endpoint and credentials.

Verification: `TestUpdateRepositorySettingsOverlaysExisting` (a fake backend's response carries `bucket` and `endpoint` the request never touched; the captured PUT body still has both, alongside the one changed key).

#### Scenario: Throttle change
- **WHEN** an operator changes only `max_snapshot_bytes_per_sec`
- **THEN** the write sent to the backend still carries the repository's other settings

### Requirement: Empty-primary recovery is decided on the server
On each request the server SHALL find unassigned primaries without a started or relocating copy. GET SHALL return an order-independent revision of host, scope, indices, shards and reasons. POST SHALL match the quoted `If-Match` to a fresh revision and recover only those primaries, ignoring any client list.

Verification: `TestShardsWithoutLiveCopy`, `TestRecoveryRevision` and `TestRecoveryRequiresConfirmedTargetsAndDedicatedPermission`.

#### Scenario: The operator confirmed a different set of shards
- **WHEN** candidates exist but the confirmation is missing or stale
- **THEN** Cerebra returns 412 without dispatching a reroute

#### Scenario: Replica still alive
- **WHEN** a primary is unassigned but a replica copy is started
- **THEN** that shard is not offered and not recovered as empty

#### Scenario: Nothing to recover
- **WHEN** no shard qualifies
- **THEN** the route answers 409 and changes nothing

### Requirement: Cluster responses and configuration
The system SHALL reject non-HTTP(S) cluster URLs, URL credentials, fragments and queries after environment overrides. It SHALL validate timer ranges before starting. An upstream 401 SHALL be handled as a cluster failure and SHALL NOT trigger browser sign-in.

Verification: `TestLoadValidatesFinalClusterURLs`, `TestLoadIntervalBounds`, `TestClientDistinguishesClusterAuthenticationFailure` and `TestWriteAcknowledgements`.

#### Scenario: Unconfirmed write
- **WHEN** an API requiring acknowledgement returns 2xx without `acknowledged: true`
- **THEN** Cerebra returns 502 and directs the caller to check the current state before retrying

### Requirement: One shared service account reaches each backend
The system SHALL reach each backend with one service account (`hosts[N].auth`) shared by every cerebra role, whose backend permissions MUST be the union of all roles' needs, since cerebra alone enforces per-role access.

Verification: `TestBackendTrustCredentialsAndTimeout` and `TestHostRoutePermissions`. At deployment, match backend grants to the permissions required by all enabled roles.

#### Scenario: Viewer cannot delete even though the account can
- **WHEN** a viewer attempts an index delete
- **THEN** cerebra answers 403 although the backend account would have been allowed

#### Scenario: No security plugin
- **WHEN** a host has no credentials configured
- **THEN** no `Authorization` header is sent and cerebra's login is the only access control in front of it

### Requirement: Bounded cluster responses
The client SHALL cap decompressed replies per host, including errors. Zero or omitted `responseLimits` select 16 MiB for `defaultMiB` and `shardsMiB` (`_cat/shards`), 32 MiB for `snapshotsMiB` (`_snapshot`). Overview SHALL stream shard rows.

Verification: `TestResponseLimits`, `TestClusterResponseBounds`, `TestStreamedShardsRejectInvalidOrOversizedArrays`, `TestSnapshotMetadataRejectsOversizedReply` and `TestOverviewResponseLimitsAndClusterAuth`.

#### Scenario: Oversized response without a usable Content-Length
- **WHEN** a chunked or compressed response exceeds its decoded limit
- **THEN** the client rejects the reply without returning partial data
- **AND** a required Overview read fails with HTTP 502 while optional details may be unavailable
- **AND** an oversized snapshot verification cannot authorize a normal index deletion
