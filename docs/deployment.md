# Deploy Cerebra

For a disposable local stack, follow the [quick start](quickstart.md). For an existing cluster, first choose the browser hostname, sign-in method and backend account for each cluster. Verify connectivity from the container or pod network.

## Run a container

Pull the published multi-platform image from GitHub Container Registry (`linux/amd64` and `linux/arm64`). The image contains a static Linux binary and the bundled UI, runs as UID 65532, and expects the configuration file at `/etc/cerebra/config.yaml`. To build from source instead, see [development](development.md#build-the-binary).

```sh
docker pull ghcr.io/flant/cerebra:0.1.3
```

Copy the [multi-cluster example](examples/multi-cluster.yaml) outside the checkout. The command keeps any existing configuration.

```sh
export CEREBRA_DIR="$HOME/.config/cerebra"
mkdir -p "$CEREBRA_DIR"
if [ ! -e "$CEREBRA_DIR/config.yaml" ]; then
  cp docs/examples/multi-cluster.yaml "$CEREBRA_DIR/config.yaml"
fi
```

Edit `$CEREBRA_DIR/config.yaml`. Replace the cluster URLs, issuers, callback URLs and group mappings. Remove unused providers. The container user needs read access to the mounted configuration and any TLS files.

For [mutual TLS](configuration.md#mutual-tls), place `ca.crt`, `tls.crt` and `tls.key` in a private `$CEREBRA_DIR/search-tls` directory. Add `--mount "type=bind,src=$CEREBRA_DIR/search-tls,dst=/etc/search-tls,readonly"` to the Docker command below and set the three paths on the matching host. Use a build that supports the client certificate fields.

Create a private `$CEREBRA_DIR/secrets.env` file with one `NAME=value` per line. Docker reads the values literally, so omit shell quotes and `export`. For the example with all three providers, replace the placeholders below. Generate the signing key once with `openssl rand -base64 32` and keep it across restarts.

```dotenv
CEREBRA_AUTH_SESSION_SECRET=<signing key>
CEREBRA_AUTH_DEX_CLIENT_ID=<Dex client ID>
CEREBRA_AUTH_DEX_CLIENT_SECRET=<Dex client secret>
CEREBRA_AUTH_KEYCLOAK_CLIENT_ID=<Keycloak client ID>
CEREBRA_AUTH_KEYCLOAK_CLIENT_SECRET=<Keycloak client secret>
CEREBRA_AUTH_GITLAB_CLIENT_ID=<GitLab client ID>
CEREBRA_AUTH_GITLAB_CLIENT_SECRET=<GitLab client secret>
```

Remove both variables for each unused provider. For a backend that requires credentials, add `CEREBRA_HOST_0_AUTH_USER` and `CEREBRA_HOST_0_AUTH_PASS` for `production`. Use index `1` for `staging`. Check the [environment reference](configuration.md#environment-variables) if you reorder the hosts.

Stop the [local demo](quickstart.md#stop-and-remove-the-demo) first if it owns the same ports. The proxy in this example runs on the Docker host. Leave `host` at its default inside the container. Docker binds both published ports to loopback on the host.

```sh
docker run -d --name cerebra --read-only --cap-drop ALL \
  --env-file "$CEREBRA_DIR/secrets.env" \
  --mount "type=bind,src=$CEREBRA_DIR/config.yaml,dst=/etc/cerebra/config.yaml,readonly" \
  -p 127.0.0.1:5173:5173 -p 127.0.0.1:8081:8081 ghcr.io/flant/cerebra:0.1.3
curl --retry 10 --retry-delay 1 --retry-all-errors --max-time 3 \
  -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8081/healthz
```

Expect a final `200`. Docker can accept connections before the process is ready, so curl retries early connection resets. If the check still fails, inspect `docker logs --tail=50 cerebra`. Sign in and open **Overview** to verify backend connectivity.

Terminate TLS at the proxy, route the entire origin to port 5173 and preserve the original `Host` header. Overwrite `X-Real-IP` with the trusted client address. Keep `cookieSecure` enabled. For a private backend CA, add a read-only mount and set the matching `hosts[].caCertFile` to its container path. Recreate the container to pick up environment changes.

## Deploy with Helm

Use the published OCI chart with Helm 3 (or pass the local `.helm` directory from a checkout). The [example values](examples/helm-values.yaml) define two replicas, a TLS ingress and a read-only local account mapping. Choose a reachable image in your registry using `image.repository` and `image.tag` if the [chart default](../.helm/Chart.yaml) is unavailable.

1. Save a private copy of the example as `$HOME/.config/cerebra/values.yaml` outside the repository. Replace the ingress and backend hostnames. Create the `cerebra` namespace or use an existing one.
2. Provide a TLS Secret named `cerebra-tls` in that namespace, or set `ingress.clusterIssuer` when cert-manager and a suitable ClusterIssuer are available. With `nameOverride`, the Secret name becomes `<name>-tls`.
3. For mutual TLS, use an [existing client Secret](../.helm/README.md#mutual-tls-to-a-cluster) or [request a client certificate from cert-manager](../.helm/README.md#issue-client-certificates-with-cert-manager). For server verification alone, create the `search-ca` Secret from your CA bundle. For a publicly trusted backend without client certificates, remove `caCertFile`, `extraVolumes` and `extraVolumeMounts` together and skip this command.

```sh
kubectl -n cerebra create secret generic search-ca --from-file=ca.crt=./ca.crt
```

4. In the same `values.yaml`, replace `changeme-signing-key` with the output of `openssl rand -base64 32`. Run `docker run --rm -it ghcr.io/flant/cerebra:latest hash-password` (or `cerebra hash-password`) and paste the bcrypt hash into `auth.basicUsers[0].passwordHash`. Set `auth.hostCredentials.search` if the cluster requires Basic authentication. Otherwise omit `hostCredentials`. See the [complete chart example](../.helm/README.md#install).
5. Restrict access to `values.yaml`, Helm release records and rendered manifests. The following command checks the chart locally and discards the output to keep credentials out of the terminal.

```sh
VALUES="$HOME/.config/cerebra/values.yaml"
helm template cerebra oci://ghcr.io/flant/charts/cerebra --version 0.1.3 -n cerebra -f "$VALUES" >/dev/null
```

6. After checking the target Kubernetes context and namespace, install or upgrade the release in the same shell.

```sh
helm upgrade --install cerebra oci://ghcr.io/flant/charts/cerebra \
  --version 0.1.3 -n cerebra -f "$VALUES" --wait
kubectl -n cerebra rollout status deployment/cerebra
```

The [Deployment](../.helm/templates/20-deployment.yaml) reads application YAML from a ConfigMap and environment variables from a Secret. The chart matches backend credentials by host name, then generates numbered environment variables. Add one `hosts` entry per cluster with independent mappings. Use a distinct `nameOverride` for multiple installations in one namespace.

For [OIDC](permissions.md#configure-oidc), set `ingress.host` and the provider issuer. Supply external client credentials in the same private `values.yaml`. The chart defaults to managing a DexClient when `auth.dex` is configured. This requires the DexClient controller and at least one `dexGroups` mapping. The allowed groups are the union across hosts. For external Dex, set `auth.dex.deployDexClient` to `false`.

## Scale and rotate credentials

Use `replicaCount` to scale. Keep provider settings, role mappings, public hostname and the session secret identical. Sessions can move between replicas. Each replica maintains its own login limits and snapshot cache, so adding replicas increases background reads.

Grant the [storage permissions](permissions.md#backend-service-account) needed for settings and template changes even on a single pod. Synchronize node clocks for cookie and [lease expiry](architecture.md#coordinated-writes).

Chart-managed ConfigMap and Secret changes trigger a rollout. Restart pods after replacing an externally mounted CA, client certificate or key. Rotating the signing key invalidates sessions. During a rolling change, pods with different keys can reject each other's cookies.

## Monitoring

Keep the health port private. The chart exposes only the application port on the Service and Ingress. Both probes use `GET /healthz` on the pod's `health` port. Verify a cluster through Overview separately.

1. Scrape `GET /metrics` on each pod's health port, 8081 by default. With Prometheus Operator, set `metrics.podMonitor.enabled` to `true` and supply `metrics.podMonitor.labels` that match your Prometheus selectors. The [PodMonitor](../.helm/templates/63-podmonitor.yaml) also requires `metrics.enabled`.
2. Import [cerebra.json](../monitoring/cerebra.json) into Grafana. Select the Prometheus data source and the job that scrapes Cerebra.
3. Compare API errors with `cerebra_upstream_requests_total`, check `cerebra_snapshot_cache_last_success_timestamp_seconds` for freshness and inspect `cerebra_lease_events_total` for write contention. Use `cerebra_host` to isolate one cluster.

## Troubleshooting

| Symptom | First checks |
| --- | --- |
| Process exits at startup | Inspect JSON logs for unknown YAML keys, missing secrets, unreadable TLS files, mismatched key pairs or port conflicts. |
| TLS alert `certificate required` | Check both client file paths on the selected host, the client certificate chain and the CA trusted by the REST listener. Check whether `CEREBRA_HOSTS` replaced the host. |
| Login loops or returns 403 | Check HTTPS, the forwarded Host, shared signing key, callback URL and exact username or group mapping. Inspect the selected cluster's role. |
| Overview fails with 502 | Check backend reachability, certificate trust, service account grants, response limits and the host's `requestTimeoutSeconds`. |
| Snapshot list times out awaiting headers | Check [slow snapshot listings](snapshots.md#slow-snapshot-listings) and proxy timeouts. |
| Settings or template save returns 409 | Check competing writers and stale template revisions. Reload current state before retrying. |
| Write lease returns 503 | Inspect access to the hidden alias and backing index, index blocks and cluster health. Do not delete the lock index to force a retry. |
| Grafana shows no data | Check scrape targets, PodMonitor labels, port access, metrics enablement and the selected job. |

For a failed action, match the response's `X-Request-ID` to the [audit log](architecture.md#audit-and-browser-protection).
