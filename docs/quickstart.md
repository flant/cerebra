# Run Cerebra locally

In this walkthrough you will sign in, check a single OpenSearch node and stop the stack. The [Compose file](examples/compose.yaml) builds the current checkout. You do not need a published image, an existing cluster or credentials.

## Prepare the host

Use Docker with Linux containers, Buildx and Compose with `up --wait` support. Keep ports 5173 and 8081 free on loopback. Allow room for the frontend and Go build stages and the OpenSearch JVM, which uses a 512 MiB heap.

Run the commands from the repository root in a POSIX shell. Check that the Docker CLI can find both plugins.

```sh
docker compose version
docker buildx version
```

The launcher needs Python 3 and `bcrypt`. If you already have both, [start the stack](#start-the-stack). Otherwise, use a virtual environment. On Debian and Ubuntu, install the matching `python3-venv` package if Python reports that `ensurepip` is unavailable.

```sh
python3 -m venv "$HOME/.venvs/cerebra-demo"
. "$HOME/.venvs/cerebra-demo/bin/activate"
python3 -m pip install bcrypt
```

## Start the stack

```sh
python3 docs/examples/start.py
```

To start with sample data, use this command instead.

```sh
python3 docs/examples/start.py --seed
```

The [launcher](examples/start.py) generates a session key and a random password, then gives Compose the signing key and a bcrypt hash. Each run replaces these credentials. The first run downloads build dependencies and starts OpenSearch before starting Cerebra.

The [minimal configuration](examples/demo.yaml) connects to `http://search:9200` over the private Compose network. It maps `operator` to `viewer`. The backend has no published port. The console and probe ports bind to `127.0.0.1`.

## Check the connection

1. Open [http://127.0.0.1:5173](http://127.0.0.1:5173) and sign in as `operator` with the password printed by the launcher.
2. On **Overview**, check that the cluster is `demo` and the node count is one. A new node may have only system indices. Select **System** to see them.
3. Open **Nodes** and check the CPU and heap readings. Open your account in the top bar to see the role and its permissions.

With `--seed`, switch to **Matrix** in **Overview** to inspect the two primary shards of each daily `demo-logs-*` index. The first two indices have a backup and the newest has none. Open **Templates** to inspect `demo-logs` and **Snapshots** to see `demo-snapshot` in `demo-backups`.

Running `--seed` again reuses the sample data. Starting without the flag keeps existing data. To start fresh, [remove the demo](#stop-and-remove-the-demo) first.

Check the process separately with curl. Run the Compose commands from the same checkout with the same project name.

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8081/healthz
docker compose -f docs/examples/compose.yaml ps
```

A `200` shows that the probe listener responds. A populated **Overview** also verifies the connection to OpenSearch.

If Compose times out, check the logs for memory or host bootstrap errors. If you lose the password, run the launcher again and use the new password. Rotating the session key signs out existing sessions.

```sh
docker compose -f docs/examples/compose.yaml logs --tail=80 search cerebra
```

## Stop and remove the demo

```sh
docker compose -f docs/examples/compose.yaml down -v
```

This removes the demo containers, networks and attached anonymous volumes. If you activated the virtual environment, run `deactivate`. To connect a real cluster, start with [deployment](deployment.md) and [per-cluster roles](permissions.md).
