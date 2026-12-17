# How Cerebra works

## Request path

```mermaid
flowchart TD
    Browser[Browser running React] <-->|HTTPS| Proxy[TLS proxy]
    Proxy <-->|HTTP| Gate[Session gate]
    subgraph Server[Cerebra process]
        Gate --> UI[Embedded assets]
        Gate --> API[API and role checks]
        API --> Client[Client per host]
        Client --> Cache[Snapshot cache]
        Health[Health listener]
    end
    Client <-->|REST| Search[Search cluster]
    Monitor[Probes and Prometheus] --> Health
```

[The entry point](../cmd/cerebra/main.go) loads configuration, constructs one client per host, then binds the application and health listeners. On shutdown it drains the health listener first. The [embedded frontend](../web/embed.go) serves the Vite build and handles SPA navigation. The browser calls same-origin endpoints through the [TypeScript client](../web/frontend/src/api/client.ts).

The server exposes specific operations. [Route handlers](../internal/httpapi/server.go) select the configured cluster by name and check permissions before calling Elasticsearch or OpenSearch. API bodies have a 1 MiB limit. Cluster clients apply the host's `requestTimeoutSeconds` (30 by default), reject redirects and limit decompressed response sizes.

## Sign-in and authorization

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant G as Cerebra
    participant I as OIDC issuer
    alt Local account
        B->>G: Submit login form
        G->>G: Verify bcrypt hash
    else OIDC
        B->>G: Choose provider
        G-->>B: Redirect with state, nonce and PKCE
        B->>I: Authenticate
        I-->>B: Redirect to callback with code
        B->>G: Send code and state
        G->>I: Exchange code with verifier
        I-->>G: Return tokens
        G->>G: Verify ID token and nonce
    end
    G->>G: Resolve roles on configured hosts
    G-->>B: Set session and binding cookies on success
    B->>G: Request a cluster operation
    G->>G: Verify cookies and check the host permission
```

The [authentication gate](../internal/authn/middleware.go) protects the shell and API. [Session claims](../internal/authn/session.go) include identity, sign-in method, audience, timestamps and a digest of a second binding cookie. OIDC sessions also record the issuer and verified groups. The HMAC signature protects integrity. Cookie contents are readable by the holder.

Each request resolves [cluster roles](../internal/authn/roles.go) from current configuration. Restarting with new mappings can change access for existing sessions. Changes to group membership at the provider take effect on a fresh sign-in. The absolute session lifetime bounds sliding renewal. Logout clears local cookies, including pending OIDC attempts. The provider may retain its own session.

## Reads and caches

[Overview](../internal/elastic/overview.go) combines health, indices, nodes and streamed shard rows with aliases, node attributes, watermarks and backup coverage. Failure of a required read returns HTTP 502. Optional data can be absent. The UI distinguishes unavailable readings from zero.

Concurrent authorized Overview requests for the same client on one replica [share work](../internal/httpapi/overview.go) until it finishes. The last disconnect cancels outstanding work. The server discards completed results. The browser can retain the previous response and mark it stale.

Each replica warms a separate [snapshot cache](../internal/elastic/snapshot_cache.go). Overview, snapshot lists and index coverage share listings. Sizes of successful snapshots are reused by UUID. A failed repository read leaves coverage unverified. Creates and deletes refresh the affected repository locally. Other replicas can lag until their next refresh. The [delete guard](../internal/httpapi/snapshot_coverage.go) checks the selected cached backup's live UUID, state and index membership.

## Coordinated writes

[Service storage](../internal/storage/store.go) lives in each search cluster. On first use, Cerebra validates or creates a hidden write alias `.cerebra` backed by `.cerebra-v1`. The [schema manager](../internal/storage/schema.go) checks ownership markers and rejects incompatible storage. Migration blocks writes, copies service data, verifies the result and changes the alias atomically. Retired generations stay protected.

```mermaid
sequenceDiagram
    autonumber
    participant A as Replica A
    participant S as Service index
    participant B as Replica B
    participant C as Cluster API
    A->>S: Acquire lease with a conditional write
    S-->>A: Ownership confirmed
    B->>S: Request the same lease
    S-->>B: Busy, return HTTP 409
    A->>S: Verify ownership before mutation
    A->>C: Submit the change
    C-->>A: Return result
    A->>S: Release if still owner
```

The [write handlers](../internal/httpapi/write_leases.go) queue local contenders before acquiring a [distributed lease](../internal/storage/lease.go). Settings, node exclusions, snapshot rates and repository edits share one lease. Both template kinds share another. Ordinary reads and simulations need neither. Other operations, such as deleting an index, do not acquire these leases.

A lease lasts 90 seconds and renews every 30 seconds. A failed renewal cancels the work context. A crashed owner leaves the lease until expiry. Contention returns HTTP 409 and storage verification errors can return HTTP 503. Leases coordinate participating Cerebra processes. External writers and already submitted requests can still change cluster state. Template updates also check the revision read by the editor.

## Audit and browser protection

The server writes JSON logs to stdout. Filter on `component=audit` for sign-in events, denied mutations and completed actions. Correlate the response's `X-Request-ID` with `request_id`, host, role, permission, method, path and status. Read routes skip mutation logging even when the permission check fails. [Audit helpers](../internal/httpapi/audit.go) limit query flags and redact settings values outside an allowlist. Logs can still contain usernames, groups and resource names.

Go's cross-origin protection checks browser requests that change state. [Response headers](../internal/httpapi/headers.go) restrict scripts, prohibit framing and disable API caching. The unauthenticated health listener needs separate [network controls](deployment.md#monitoring).
