<h1 align="center">
  <img src="web/frontend/public/favicon.svg" width="48" height="48" alt=""><br>
  Cerebra
</h1>

<p align="center">
  A single-binary web console for operating Elasticsearch and OpenSearch clusters.
</p>

<p align="center">
  <a href="https://github.com/flant/cerebra/releases/latest"><img src="https://img.shields.io/github/v/release/flant/cerebra?label=release" alt="Latest release"></a>
  <a href="https://github.com/flant/cerebra/pkgs/container/cerebra"><img src="https://img.shields.io/badge/container-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Container image"></a>
  <a href="https://artifacthub.io/packages/helm/cerebra/cerebra"><img src="https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/cerebra" alt="Artifact Hub"></a>
  <img src="https://img.shields.io/badge/OpenSearch-2%20%7C%203-005EB8" alt="OpenSearch 2 and 3">
  <img src="https://img.shields.io/badge/Elasticsearch-8%20%7C%209-005571" alt="Elasticsearch 8 and 9">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/flant/cerebra" alt="Apache-2.0 License"></a>
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh-CN.md">中文</a>
</p>

Shard map, live node load, index template preview before saving, and selective snapshot restore for Elasticsearch and OpenSearch — in one static Go binary with per-cluster OIDC and RBAC.

![From shard placement to load on six nodes, then back to the Matrix to inspect a primary shard](docs/assets/shards.gif)

## Why Cerebra

Operating Elasticsearch 8–9 and OpenSearch 2–3 clusters day to day hits the same three gaps:

- **Kibana and OpenSearch Dashboards are built for analytics, not cluster ops.** Checking why a shard stays unassigned, spotting a node under heap or disk pressure, or seeing which indices have no backup still means typing raw `_cat/shards`, `_cluster/allocation/explain`, and `_snapshot` queries in Dev Tools.
- **Sharing cluster admin credentials across teams does not scale.** Operations need one entry point for multiple clusters with SSO (Dex, Keycloak, GitLab) and separate per-cluster roles — read-only on production, template edits on staging, audit logs and write leases on mutations.
- **Cluster ops tooling should not need its own JVM or database.** Cerebra compiles to a single static Go binary with the React UI embedded: tiny memory footprint, no external state store, and one consistent interface across OpenSearch 2–3 and Elasticsearch 8–9.

## Quick start

Connect Cerebra to an existing Elasticsearch or OpenSearch cluster in under a minute.

### 1. Run with Docker

Create a minimal `config.yaml` pointing to your cluster:

```yaml
hosts:
  - name: my-cluster
    url: https://search.example.com:9200
    # skipTlsVerify: true  # only for self-signed dev certificates
    roleMapping:
      basicUsers:
        admin: admin
auth:
  session:
    cookieSecure: false # local HTTP only; keep true behind HTTPS
```

Generate a bcrypt password hash for `admin` (prompts interactively, no extra tools required):

```sh
docker run --rm -it ghcr.io/flant/cerebra:latest hash-password
```

Export a session signing key and the printed hash (keep single quotes so `$` inside the hash is not expanded), then start the container:

```sh
export CEREBRA_AUTH_SESSION_SECRET=$(openssl rand -base64 32)
export CEREBRA_AUTH_BASIC_USERS='[{"username":"admin","passwordHash":"<bcrypt-hash>"}]'

docker run --rm -p 127.0.0.1:5173:5173 \
  -v "$PWD/config.yaml:/etc/cerebra/config.yaml:ro" \
  -e CEREBRA_AUTH_SESSION_SECRET \
  -e CEREBRA_AUTH_BASIC_USERS \
  -e CEREBRA_HOST_0_AUTH_USER=elastic \
  -e CEREBRA_HOST_0_AUTH_PASS='your-cluster-password' \
  ghcr.io/flant/cerebra:latest
```

Omit `CEREBRA_HOST_0_AUTH_USER` and `CEREBRA_HOST_0_AUTH_PASS` if the cluster does not require Basic authentication. For [mutual TLS](docs/configuration.md#mutual-tls), mount the client certificate and key read-only and set `clientCertFile` and `clientKeyFile` on the host. Open [http://127.0.0.1:5173](http://127.0.0.1:5173) and sign in as `admin`.

### 2. Deploy to Kubernetes with Helm

Prepare a private `values.yaml` (see the [minimal chart example](.helm/README.md#install)), then install the OCI chart:

```sh
helm upgrade --install cerebra oci://ghcr.io/flant/charts/cerebra \
  --namespace cerebra --create-namespace \
  -f values.yaml --wait
```

### 3. Run the prebuilt binary (Linux / macOS)

Download the archive for `linux` or `darwin` (`amd64` / `arm64`) from [GitHub Releases](https://github.com/flant/cerebra/releases/latest), extract it, and run with the same `config.yaml` and environment variables:

```sh
tar -xzf cerebra-*-linux-amd64.tar.gz
./cerebra hash-password
./cerebra -config config.yaml
```

> [!TIP]
> **No cluster handy?** Clone the repository and run `python3 docs/examples/start.py --seed` to launch a disposable local OpenSearch node preloaded with sample indices, a template, and a snapshot. See the [local demo walkthrough](docs/quickstart.md).

## What you can do

- **Investigate shard allocation** — switch between Table and Matrix views, inspect why shards are unassigned, relocate shards, or exclude a node for maintenance ([guide](docs/console.md#locate-a-shard)).
- **Spot overloaded nodes** — compare disk usage, JVM heap, CPU, and 1-minute load across nodes with configurable warning and danger thresholds ([guide](docs/console.md#investigate-a-busy-node)).
- **Edit index templates without guesswork** — update index and component templates in a form or as JSON and review the merged settings and mappings before saving ([guide](docs/console.md#preview-an-index-template)).
- **Manage snapshots and restores** — check backup coverage across repositories, restore selected indices under a prefix, and track recovery progress ([guide](docs/snapshots.md)).
- **Enforce per-cluster RBAC** — sign in via local accounts, Dex, Keycloak, or GitLab and assign built-in or custom permission roles per cluster ([guide](docs/permissions.md)).
- **Operate reliably in production** — multi-replica write leases, structured audit logs, Prometheus `/metrics`, and a ready-to-import Grafana dashboard ([guide](docs/deployment.md#monitoring)).

<details>
<summary>Preview an index template before saving</summary>

![Opening a logs template, reviewing mappings and checking the merged settings](docs/assets/templates.gif)

</details>

<details>
<summary>Restore one index under a new name</summary>

![Selecting one index from a snapshot, setting a prefix and reviewing replica and alias options](docs/assets/restore.gif)

</details>

## Compatibility

| Supported engines | Versions tested by the [integration suite](scripts/test-compatibility.py) |
| --- | --- |
| OpenSearch 2 and 3 | 2.0.0, 2.16.0, 2.19.4, 3.0.0, 3.10.1 |
| Elasticsearch 8 and 9 | 8.0.0, 8.19.0, 9.0.0, 9.1.0 |

Run the suite locally against disposable clusters as described in [compatibility tests](docs/development.md#compatibility-tests).

## Documentation

| Guide | What it covers |
| --- | --- |
| [Console guide](docs/console.md) | Shard views, node diagnostics, index actions, template preview |
| [Snapshots & restore](docs/snapshots.md) | Backup coverage, selective restore with prefix, recovery tracking |
| [Configuration](docs/configuration.md) | Full YAML reference, thresholds, environment overrides |
| [Authentication & RBAC](docs/permissions.md) | Local users, Dex, Keycloak, GitLab OIDC, custom roles, backend privileges |
| [Deployment & monitoring](docs/deployment.md) | Containers, Helm, scaling replicas, Prometheus metrics, Grafana dashboard |
| [Helm chart](.helm/README.md) | Chart values, Ingress, TLS, DexClient, VPA, PodMonitor |
| [Architecture](docs/architecture.md) | Request flow, snapshot cache, coordinated write leases, audit logs |
| [Local demo](docs/quickstart.md) | Disposable single-node OpenSearch sandbox with sample data |
| [Development](docs/development.md) | Building from source, test suites, compatibility matrix |
| [Contributing](CONTRIBUTING.md) | Pull request titles, release scopes, chart guidelines |

## Security and license

Report security vulnerabilities privately via [SECURITY.md](SECURITY.md).

Cerebra is licensed under the [Apache License 2.0](LICENSE).
See [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) for Go and npm dependency licenses and the bundled Inter and IBM Plex Mono fonts.
