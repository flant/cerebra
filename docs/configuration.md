# Application configuration

Cerebra reads its configuration once at startup. The binary uses `config.yaml` in the working directory unless you supply `-config PATH`. The container passes `-config /etc/cerebra/config.yaml`.

## Before you start

For a disposable cluster, use the [Compose quick start](quickstart.md). To connect to your own cluster, copy [config.example.yaml](../config.example.yaml) to a private `config.yaml` and replace the placeholders.

1. Set each cluster's `name` and `url` under [`hosts`](#clusters). Use an address reachable from the Cerebra process. Configure a CA file for private TLS and supply the backend account if the cluster requires it.
2. Choose [local accounts or OIDC](permissions.md). Replace both example password hashes or remove the example accounts and their mappings. For OIDC, start with the [multi-cluster example](examples/multi-cluster.yaml) and remove unused providers.
3. Assign a role under each cluster's `roleMapping`. For local accounts, every mapped username must exist in the final user list when Basic sign-in is enabled. The backend account and the person signing in to Cerebra have separate credentials.
4. Generate a session key once with `openssl rand -base64 32`. Supply it through `CEREBRA_AUTH_SESSION_SECRET` on every replica. Keep `cookieSecure: true` for HTTPS. For local HTTP, set it to `false` and bind to loopback.
5. Start the [binary](development.md#build-the-binary) with `./out/cerebra -config config.yaml` or follow the [container and Helm instructions](deployment.md). Check `GET /healthz`, then sign in and open **Overview** to verify cluster access.

## Try environment overrides locally

This example uses the [demo YAML](examples/demo.yaml) with an existing disposable search node at `http://127.0.0.1:9200` that accepts anonymous requests. It requires the Linux binary, OpenSSL and Python 3 with `bcrypt`. Run it from the repository root with ports 5173 and 8081 free. Enter a temporary password at the prompt.

```sh
(
  set -e
  export CEREBRA_LISTEN_HOST=127.0.0.1
  export CEREBRA_HOSTS='demo=http://127.0.0.1:9200'
  CEREBRA_AUTH_SESSION_SECRET=$(openssl rand -base64 32)
  CEREBRA_AUTH_BASIC_USERS=$(python3 -c '
import bcrypt, getpass, json
password = getpass.getpass("Operator password: ").encode()
digest = bcrypt.hashpw(password, bcrypt.gensalt()).decode()
print(json.dumps([{"username": "operator", "passwordHash": digest}]))')
  export CEREBRA_AUTH_SESSION_SECRET CEREBRA_AUTH_BASIC_USERS
  ./out/cerebra -config docs/examples/demo.yaml
)
```

Sign in at [localhost](http://127.0.0.1:5173) as `operator`. Keeping the name `demo` preserves the YAML mapping to `viewer`. This example creates a new signing key on each run. Press Ctrl+C to stop the server.

## Load order

1. [Load](../internal/config/config.go) initializes metrics and resource thresholds, then decodes YAML. Unknown fields fail parsing. A missing file leaves the defaults in place.
2. Nonempty [environment variables](#environment-variables) override the decoded values. The loader does no shell substitution inside YAML.
3. The loader fills zero-value defaults for ports, session durations and polling settings, builds roles and validates sign-in, session and host mappings. The [cluster client](../internal/elastic/client.go) applies response defaults and reads CA files.

Configure at least one sign-in method and a signing secret. An empty host list can pass loading, but nobody can sign in without a role on at least one cluster. Restart all replicas after changes.

## Listeners and thresholds

| YAML key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `host` | string | `0.0.0.0` | Bind address for both listeners. Use `127.0.0.1` for a host-local binary. In Docker, keep the default and restrict the published ports on the host. |
| `port` | integer | 5173 | UI, API and login over HTTP. |
| `healthPort` | integer | 8081 | Unauthenticated `GET /healthz` and optional `GET /metrics`. |
| `metrics.enabled` | boolean | `true` | Set to `false` to remove the metrics endpoint. |
| `heapWarnPercent`, `heapDangerPercent` | number | 70, 85 | JVM heap usage. |
| `cpuWarnPercent`, `cpuDangerPercent` | number | 70, 85 | CPU utilization. |
| `loadWarnPercent`, `loadDangerPercent` | number | 70, 100 | One-minute load divided by CPU cores, multiplied by 100. May exceed 100. |

Use distinct available ports in 1–65535. Both must bind before startup succeeds. Set warning thresholds below danger thresholds. Use positive values. [The UI](../web/frontend/src/nodeMetrics.ts) substitutes fallbacks for zero (75/85 for heap, 70/85 for CPU and 70/100 for load). Disk thresholds come from cluster watermarks.

## Clusters

`hosts` is an ordered list of objects, empty by default. Each entry configures one connection.

| Key under `hosts[]` | Type | Default or requirement |
| --- | --- | --- |
| `name` | string | Required, nonempty and unique. Used in UI routes and as the metrics host label. Choose a short stable name such as `search-east`. |
| `url` | string | Required HTTP(S) URL with a hostname. No user info, query, fragment or spaces. An explicit port must be 1–65535. Accessible users can see this URL. |
| `requestTimeoutSeconds` | integer | 30 seconds per request, including the response body. Zero selects the default. Applies to reads and writes for this host and the overall Overview request. |
| `auth.username`, `auth.password` | strings | Backend Basic credentials. Omit `auth` to send no Authorization header. |
| `caCertFile` | string | Empty. Path to a PEM CA bundle added to system roots inside the running process. |
| `clientCertFile` | string | Empty. Path to the PEM client certificate, followed by any intermediate certificates. Requires HTTPS and `clientKeyFile`. |
| `clientKeyFile` | string | Empty. Path to the matching unencrypted PEM private key. Requires `clientCertFile`. |
| `skipTlsVerify` | boolean | `false`. Setting it to `true` bypasses server verification and takes precedence over `caCertFile`. The client still presents its configured certificate when requested. |
| `roleMapping.basicUsers` | string map | Empty. Local username to role. |
| `roleMapping.dexGroups`, `roleMapping.keycloakGroups`, `roleMapping.gitlabGroups` | string maps | Empty. Exact group claim to role for that provider. |
| `responseLimits.defaultMiB` | integer | 16 MiB for ordinary cluster responses. |
| `responseLimits.shardsMiB` | integer | 16 MiB for `_cat/shards` and its subpaths. |
| `responseLimits.snapshotsMiB` | integer | 32 MiB for `_snapshot` and its subpaths. |

Each size applies to one decompressed reply. Zero selects the default. Negative values and values above 8,796,093,022,207 MiB fail validation. Increase only the affected limit and check memory use under concurrent requests.

### Mutual TLS

For a cluster that requires a client certificate, configure both files on that host.
Use a URL whose hostname appears in the server certificate's subject alternative names.

```yaml
hosts:
  - name: search
    url: https://search.example.com:9200
    caCertFile: /etc/search-tls/ca.crt
    clientCertFile: /etc/search-tls/tls.crt
    clientKeyFile: /etc/search-tls/tls.key
    roleMapping:
      basicUsers: {operator: viewer}
```

`caCertFile` lets Cerebra verify a private server CA. The cluster must trust the issuer of the client certificate. Cerebra loads the pair at startup and stops if either file is unreadable or the key does not match. Restart each replica after rotation.

Choose the files for each host according to the OpenSearch REST listener's [client authentication mode](https://docs.opensearch.org/latest/security/configuration/tls/#advanced-client-authentication). Hosts with different modes can share one Cerebra configuration.

| `plugins.security.ssl.http.clientauth_mode` | Cerebra host settings |
| --- | --- |
| `REQUIRE` | Set both client paths. A password alone cannot complete the TLS handshake. |
| `OPTIONAL` | Leave both client paths unset for Basic authentication alone, or set both to present a certificate. |
| `NONE` | Leave both client paths unset. |

Keep the backend Basic credentials if OpenSearch uses them to identify the service account. For certificate-only sign-in to the cluster, configure [client certificate authentication and role mappings](https://docs.opensearch.org/latest/security/authentication-backends/client-auth/) in OpenSearch. Cerebra's own user sign-in and role mappings stay separate.

## Sign-in and sessions

All keys below are relative to `auth`. See [permissions](permissions.md) for callbacks, default scopes and role selection.

| Key | Type | Default or requirement |
| --- | --- | --- |
| `basicUsers` | list of objects | Empty. Each entry requires a unique nonempty `username` and a nonempty bcrypt `passwordHash`, both strings. |
| `customRoles` | map of string lists | Empty. Each nonempty role name maps to known permission strings. A built-in name replaces that role's grants. |
| `session.secret` | string | Required, at least 16 bytes. The prefix `changeme` in any case is rejected. Generate a fresh key with `openssl rand -base64 32`. |
| `session.ttlMinutes` | integer | 60 minutes of idle time. Activity renews the session up to the absolute limit. |
| `session.maxLifetimeMinutes` | integer | 360 minutes since sign-in. Must be at least the effective idle timeout. |
| `session.cookieSecure` | boolean | `true`. Set to `false` only for local HTTP. |

Both durations accept 0 for the default and otherwise 1–153,722,867 minutes. Each of `auth.dex`, `auth.keycloak` and `auth.gitlab` defaults to disabled. Supplying any nonempty field enables validation of the whole block.

| Provider field | Type | Default or requirement |
| --- | --- | --- |
| `issuer` | string | Required issuer URL, including any realm path. |
| `clientId`, `clientSecret` | strings | Both required, supplied here or through the environment. |
| `redirectUrl` | string | Required full callback URL registered at the provider. |
| `scopes` | list of strings | Omitted or empty selects provider defaults. A nonempty list replaces them. Include `openid`. |
| `discoveryHost` | string | Empty. Development-only `host[:port]` override for server-side requests to the issuer host. Issuer validation still uses `issuer`. |

## Snapshot cache and polling

| Key under `snapshotCache` | Type | Default | Effect |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Maintain per-replica listings in the background. When disabled, read directly on demand. |
| `refreshIntervalMinutes` | integer | 5 | Full refresh and UI list interval, 1–35,791 minutes. |
| `progressPollSeconds` | integer | 15 | Active snapshot status interval, 1–2,147,483 seconds. |
| `restoreProgressLimit` | integer | 32 | Shared number of tracked restore targets per page, 1–256. |

Zero selects the default for each integer. Validation still applies with caching disabled. Restore polling runs on a [separate two-second schedule](snapshots.md#follow-a-restore).

## Environment variables

The server reads only the overrides below. Empty values have no effect. Set ports, role mappings, session timeouts, cookie security, thresholds and cache settings in YAML. The binary does not load a `.env` file. For Docker, use [`--env-file`](deployment.md#run-a-container).

| Variable | Effect |
| --- | --- |
| `CEREBRA_LISTEN_HOST` | Replaces `host` for both listeners. |
| `CEREBRA_HOSTS` | Replaces and reorders the list using comma-separated `name=url` entries. A bare URL becomes both name and URL. Empty entries are skipped. |
| `CEREBRA_HOST_<N>_AUTH_USER`, `CEREBRA_HOST_<N>_AUTH_PASS` | Backend credentials at zero-based position `N` in the final list. Setting either replaces the whole pair. |
| `CEREBRA_AUTH_BASIC_USERS` | Replaces all local users with a JSON array of `username` and `passwordHash` objects. Extra fields and trailing JSON are rejected. |
| `CEREBRA_AUTH_SESSION_SECRET` | Replaces the signing key. |
| `CEREBRA_AUTH_DEX_CLIENT_ID`, `CEREBRA_AUTH_DEX_CLIENT_SECRET` | Override the two Dex fields independently. |
| `CEREBRA_AUTH_KEYCLOAK_CLIENT_ID`, `CEREBRA_AUTH_KEYCLOAK_CLIENT_SECRET` | Override the Keycloak fields independently. |
| `CEREBRA_AUTH_GITLAB_CLIENT_ID`, `CEREBRA_AUTH_GITLAB_CLIENT_SECRET` | Override the GitLab fields independently. |

> [!IMPORTANT]
> `CEREBRA_HOSTS` preserves only the matching YAML entry's `roleMapping`, `requestTimeoutSeconds` and `responseLimits`. It drops backend credentials, `caCertFile`, `clientCertFile`, `clientKeyFile` and `skipTlsVerify`. For private CAs or mutual TLS, keep the host list in YAML and inject only Basic credentials.

For example, with [multi-cluster.yaml](examples/multi-cluster.yaml), `CEREBRA_HOST_0_AUTH_USER` and `CEREBRA_HOST_0_AUTH_PASS` belong to `production`. Reordering the list changes that association. `CEREBRA_API_TARGET` is a Vite development setting only.

## Helm values

The chart [renders YAML](../.helm/templates/05-cm.yaml) and [injects secrets](../.helm/templates/01-secret.yaml). See [values.yaml](../.helm/values.yaml) for chart defaults and descriptions. The table maps the application settings to their chart equivalents.

| Application | Chart |
| --- | --- |
| `port`, `healthPort` | `service.port`, `healthPort` |
| `host` | Uses the application bind default. |
| Top-level resource thresholds | `thresholds.<key>` |
| `hosts[].auth` | `auth.hostCredentials.<host name>` |
| `hosts[].requestTimeoutSeconds` | Same key. See [slow snapshot listings](snapshots.md#slow-snapshot-listings). |
| `hosts[].caCertFile`, `hosts[].clientCertFile`, `hosts[].clientKeyFile` | Same keys with [read-only Secret mounts](../.helm/README.md#mutual-tls-to-a-cluster). |
| Provider `redirectUrl` | Derived from `ingress.host` and provider callback path. |
| `snapshotCache.progressPollSeconds` | Uses the application default. The other three cache keys are exposed. |
| `metrics.enabled` | Same key. `metrics.podMonitor` configures Kubernetes discovery separately. |
