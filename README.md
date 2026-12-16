<h1 align="center"><img src="web/frontend/public/favicon.svg" width="48" height="48" alt=""> Cerebra</h1>

<p align="center">A web console for managing Elasticsearch and OpenSearch clusters.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/console.md">Console guide</a> ·
  <a href="#connect-your-own-cluster">Deployment</a> ·
  <a href="#compatibility">Compatibility</a> ·
  <a href="docs/development.md">Development</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

Find the node that holds a shard, investigate allocation failures, preview template changes and restore indices from snapshots.

![From shard placement to load on six nodes, then back to the Matrix to inspect a primary shard](docs/assets/shards.gif)

## Quick start

The demo builds Cerebra from source and starts a disposable OpenSearch node. Use `--seed` to add three indices, a template and a snapshot.

You need Docker with Buildx and Compose (`up --wait` support), Python 3, [`bcrypt`](docs/quickstart.md#prepare-the-host) and free ports 5173 and 8081. Run the commands from the repository root.

```sh
python3 docs/examples/start.py --seed
```

1. Sign in at [127.0.0.1:5173](http://127.0.0.1:5173) as `operator` (read-only) with the temporary password printed by the script.
2. On **Overview**, select a shard to inspect its placement. Check CPU and heap usage on **Nodes**.
3. In **Snapshots**, open `demo-snapshot`. Only the first two `demo-logs-*` indices are in the snapshot.

For a demo without sample data, omit `--seed`. See the [walkthrough](docs/quickstart.md) for troubleshooting.

> [!WARNING]
> The demo uses local HTTP and an isolated node with OpenSearch security disabled. The command below **stops the demo and deletes its data**.

```sh
docker compose -f docs/examples/compose.yaml down -v
```

## What you can do

- [Investigate shard allocation](docs/console.md#locate-a-shard). Locate an index in Table or Matrix view and see why shards are unassigned.
- [Identify busy nodes](docs/console.md#investigate-a-busy-node). Compare disk usage, JVM heap, CPU and load, then move shards or drain a node for maintenance.
- [Edit index templates](docs/console.md#preview-an-index-template) in a form or as JSON. Preview the effective settings and mappings before saving.
- [Manage snapshots](docs/snapshots.md) across repositories. Check coverage, restore an index under a new name and track recovery.

<details>
<summary>Preview an index template</summary>

![Opening a logs template, reviewing mappings and simulating the effective settings](docs/assets/templates.gif)

</details>

<details>
<summary>Restore one index under a new name</summary>

![Selecting one index from a snapshot, setting a prefix and reviewing replica and alias options](docs/assets/restore.gif)

</details>

## Connect your own cluster

One Go binary serves the React UI and connects to all your configured clusters. [Assign roles per cluster](docs/permissions.md) using local accounts, Dex, Keycloak or GitLab.

- For the [Linux binary](docs/development.md#build-the-binary) or [Docker container](docs/deployment.md#run-a-container), [configure cluster access](docs/configuration.md#before-you-start) in a private copy of [config.example.yaml](config.example.yaml). Supply secrets through [environment variables](docs/configuration.md#environment-variables).
- For Kubernetes, use the [Helm chart and example values](.helm/README.md#install).

For operations, see [monitoring](docs/deployment.md#monitoring), [write coordination across replicas](docs/architecture.md#coordinated-writes) and [audit logs](docs/architecture.md#audit-and-browser-protection).

## Compatibility

| Supported engines | Versions tested by the [integration suite](scripts/test-compatibility.py) |
| --- | --- |
| OpenSearch 2 and 3 | 2.0.0, 2.16.0, 2.19.4, 3.0.0, 3.10.1 |
| Elasticsearch 8 and 9 | 8.0.0, 8.19.0, 9.0.0, 9.1.0 |

[Run the suite locally](docs/development.md#compatibility-tests) against disposable single-node clusters over HTTP. Verify other patches, plugins and restricted service accounts separately.

## License

Cerebra is licensed under the [Apache License 2.0](LICENSE).
See [third-party licenses and notices](THIRD_PARTY_NOTICES) for the Go and npm dependencies and the bundled Inter and IBM Plex Mono fonts.
