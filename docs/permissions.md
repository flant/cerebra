# Authentication and permissions

Cerebra checks two sets of credentials. The person signs in to Cerebra. Cerebra connects to each search cluster with its own [backend service account](#backend-service-account). A role grants access to actions on a cluster. It cannot narrow access to an index pattern within that cluster.

## Local accounts

Basic sign-in uses a username and password form. Generate a bcrypt hash with `cerebra hash-password` (or `docker run --rm -it ghcr.io/flant/cerebra:latest hash-password`); `htpasswd -nBC 12 operator` also works if you copy only the hash after `operator:`, including the leading dollar sign. Never store the plaintext password in `passwordHash`.

The [demo configuration](examples/demo.yaml) maps `operator` to `viewer`. Its [launcher](examples/start.py) passes a JSON array in `CEREBRA_AUTH_BASIC_USERS` and a separate random `CEREBRA_AUTH_SESSION_SECRET`. For a permanent installation, supply those secrets through your deployment system. The equivalent YAML fields are `auth.basicUsers` and `auth.session.secret`.

The [login handler](../internal/authn/basic.go) limits each replica to ten attempts per username and 120 attempts in total per one-minute window, with four concurrent verifications. On HTTP 429, observe `Retry-After`.

## Configure OIDC

You can enable Basic, Dex, Keycloak and GitLab together. Each enabled provider appears on the sign-in page.

1. Register a confidential client for the authorization code flow. Allow the exact HTTPS callback for each provider, including the path below. The browser and Cerebra must both be able to reach their respective provider endpoints.
2. Set the issuer and full `redirectUrl` in application YAML. Configure the provider to include the required array of groups in the **ID token**. An access token or UserInfo response alone does not supply these memberships.
3. Inject the client ID and secret using the [provider variables](configuration.md#environment-variables). Assign roles to exact group strings for each cluster. Restart Cerebra and sign in to verify the effective role.

| Provider | Callback path | Default scopes | ID token claim | Map under `hosts[].roleMapping` |
| --- | --- | --- | --- | --- |
| Dex | `/auth/callback` | `openid profile email groups` | `groups` | `dexGroups` |
| Keycloak | `/auth/keycloak/callback` | `openid profile email` | `groups` | `keycloakGroups` |
| GitLab | `/auth/gitlab/callback` | `openid` | `groups_direct` | `gitlabGroups` |

For Keycloak, use the realm issuer and configure a group membership mapper. Match the leading slash if the token uses full paths. For GitLab, use direct memberships and full group paths. Check the actual claim if nested or inherited membership does not grant access.

The [multi-cluster example](examples/multi-cluster.yaml) enables all three providers. Replace the example URLs, then supply `CEREBRA_AUTH_SESSION_SECRET` and the client ID and secret for each provider before startup. Remove unused providers and their environment variables. With Helm, the chart derives callbacks from `ingress.host`. See [deployment](deployment.md#deploy-with-helm) for managed Dex.

## Assign roles per cluster

Local accounts match the username in `roleMapping.basicUsers`. OIDC users match only the group map for their sign-in provider. A missing assignment hides that cluster. A user with no assignments receives HTTP 403 at sign-in.

If multiple groups match on one cluster, Cerebra picks the role with the most distinct permissions. Ties go to the lexicographically first role name. Grants from different roles do not accumulate. Check [roleForGroups](../internal/authn/oidc.go) and [role resolution](../internal/authn/roles.go) when investigating unexpected access.

In the example, a Keycloak member of `/platform/operators` gets `viewer` on `production` and `template-editor` on `staging`. The custom role can inspect the cluster and simulate and edit templates. It cannot delete indices or restore snapshots. For a dedicated template-only role, omit `cluster:read` to hide Overview and Nodes.

## Permission table

The default `viewer` has the three read permissions. The default `admin` has all permissions. A definition under `auth.customRoles` replaces the grants of any role with the same name, including a built-in role. Write grants do not imply read grants. Include the relevant read permission to open a page.

| Permission | Viewer | Admin | Allowed operation |
| --- | :---: | :---: | --- |
| `cluster:read` | Yes | Yes | Overview, Nodes, settings reads, shard details, allocation explanations, recovery previews, snapshot coverage and cache refresh |
| `cluster:settings:write` | — | Yes | Change cluster settings and node allocation exclusions, retry failed allocations |
| `index:write` | — | Yes | Open, close, refresh, flush, force merge and clear caches |
| `index:recover` | — | Yes | Allocate empty primaries for one index or across the cluster |
| `index:delete` | — | Yes | Delete an index or cancel an active restore with `snapshot:read` |
| `index:settings:write` | — | Yes | Change settings on an existing index |
| `shard:relocate` | — | Yes | Move a shard or cancel allocation |
| `index:template:read` | Yes | Yes | List, view and export both template kinds and simulate an index template |
| `index:template:write` | — | Yes | Create, update and delete index and component templates |
| `snapshot:read` | Yes | Yes | List repositories, snapshots, status, rates, restored indices and active recoveries |
| `snapshot:write` | — | Yes | Create snapshots, restore indices, change repository and cluster throughput settings |
| `snapshot:restore:global-state` | — | Yes | Restore global state together with `snapshot:write` |
| `snapshot:delete` | — | Yes | Delete a snapshot |

The [role definitions](../internal/config/permissions.go) and [HTTP routes](../internal/httpapi/server.go) define the grants. For example, an account that only follows restores needs `snapshot:read`. To create and restore snapshots with the index picker, grant `cluster:read`, `snapshot:read` and `snapshot:write`. That combination also permits changing throughput limits. Keep `index:delete` separate if operators must never [cancel by deleting a recovery target](snapshots.md#cancel-a-restore).

## Backend service account

Give each cluster account the union of operations needed by that cluster's users and background jobs. The browser never supplies the backend password. If teams need different index sets, use separate backend credentials and separately mapped host entries. Check the visibility of cluster metadata and snapshot contents as well as index data.

For [mutual TLS](configuration.md#mutual-tls), issue a dedicated client certificate for Cerebra. Keep OpenSearch node and super admin keys out of the application. If the certificate identifies the service account, grant the permissions below to its mapped roles.

Use this checklist against the [REST client](../internal/elastic/client.go) and [storage implementation](../internal/storage/schema.go). The exact privilege names depend on the engine, version and security plugin.

| Feature | Backend operations to authorize |
| --- | --- |
| Overview and diagnostics | Read cluster health, state, settings, node information and stats, CAT indices, nodes, shards, recovery and thread pools. Read index stats, aliases and settings. Allow allocation explain. |
| Backup coverage and snapshot reads | List repositories and snapshots, get snapshot metadata and status, read recovery and aliases. The background cache also needs repository and snapshot access. |
| Index maintenance | Allow only the requested index actions and settings updates on managed indices. Deletion also reads snapshot coverage. |
| Allocation and recovery | Read node roles, allocation settings, shard state and tier preferences. Reroute for retries, moves, cancellation and empty primaries. Update cluster settings for node exclusions. |
| Templates | Read component and composable index templates and simulate drafts. Add PUT and DELETE for editors. |
| Snapshot changes | Create, restore or delete snapshots as needed. Restore needs target index creation and writes, index listing and alias updates. Rate controls update repository or cluster settings. |
| Coordinated writes | Inspect mappings, settings and aliases, create hidden storage and manage its alias, read and conditionally write documents. Migration also uses write blocks, refresh, scripted reindex and alias changes. Scope storage access to `.cerebra` and its generations. |

Start with a read-only account on a test cluster. Exercise each allowed page, check denied calls in cluster logs and grant only the missing operations. For coordinated settings and template changes, test the [service index](architecture.md#coordinated-writes) even with one replica. The compatibility suite runs without backend authentication and cannot validate a custom privilege policy.
