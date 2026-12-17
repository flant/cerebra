# Cerebra Helm chart

Deploy [Cerebra](https://github.com/flant/cerebra) to manage Elasticsearch and OpenSearch clusters from one web interface.

The chart and application have independent versions. By default, the chart
uses `ghcr.io/flant/cerebra` with the `appVersion` tag from [Chart.yaml](Chart.yaml).
See [values.yaml](values.yaml) for all settings and defaults, including
`image.repository`, `image.tag` and `imagePullSecrets`.

## Install

Use Helm 3 and an existing `cerebra` namespace with a TLS Secret named
`cerebra-tls`. Save this example as `values.yaml` in a private directory
outside the repository. It grants `operator` read-only access to `search`.

```yaml
ingress:
  host: cerebra.example.com
hosts:
  - name: search
    url: https://search.example.com:9200
    roleMapping:
      basicUsers:
        operator: viewer
auth:
  session:
    secret: "changeme-signing-key"
  basicUsers:
    - username: operator
      passwordHash: "<bcrypt hash>"
  hostCredentials:
    search:
      username: "<backend account>"
      password: "<backend password>"
```

Replace both hostnames and the credentials before installing.

- Replace `changeme-signing-key` with the output of `openssl rand -base64 32`.
  Keep the same key across replicas and upgrades.
- Run `docker run --rm -it ghcr.io/flant/cerebra:latest hash-password` (or
  `cerebra hash-password`) and paste the generated bcrypt hash into `passwordHash`.
- Set the backend username and password under `auth.hostCredentials.search`.
  Omit `hostCredentials` if the backend accepts requests without Basic authentication.

Keep `values.yaml` out of version control. Restrict access to this file,
rendered manifests and Helm release records because they contain credentials.

From the directory containing `values.yaml`, run the following command.

```sh
helm upgrade --install cerebra oci://ghcr.io/flant/charts/cerebra \
  --version 0.1.3 --namespace cerebra \
  -f values.yaml --wait
```

For a local checkout, replace the OCI reference with the absolute path to
the repository's `.helm` directory and omit `--version`. Open the HTTPS hostname and sign in as `operator`.
The default chart renders without credentials. Cerebra requires a signing key
and at least one sign-in method at startup. To sign in, a user needs a role
on at least one configured cluster.

## Deployment options

- Set `hosts[].requestTimeoutSeconds` to change the timeout for all requests to
  one cluster. Omit it or use zero for 30 seconds. For a large snapshot
  repository, try 120 seconds and check the ingress timeout as well.
- Leave `ingress.host` empty to use only the ClusterIP Service. Set
  `ingress.clusterIssuer` to request a certificate from cert-manager.
  For OIDC, set `ingress.host` to the hostname users visit over HTTPS.
- Assign provider groups to roles per cluster. Dex uses `/auth/callback`,
  Keycloak uses `/auth/keycloak/callback` and GitLab uses `/auth/gitlab/callback`.
  External Dex clients require `auth.dex.deployDexClient: false`, a client ID
  and a secret. Managed Dex requires the Deckhouse DexClient controller.
- To trust an internal CA, mount its Secret using `extraVolumes` and
  `extraVolumeMounts`, and set the host's `caCertFile` to the mounted path.
- Replicas share a signing key. Grant the backend account access to the
  `.cerebra` service alias and its backing indices for shared writes.
- The internal health port serves `/healthz` and, by default, `/metrics` without login.
  Restrict access to probes and trusted collectors. Enable
  `metrics.podMonitor.enabled` for Prometheus Operator discovery.
- Set `vpa.enabled: true` on clusters with a VerticalPodAutoscaler controller.
  The default `vpa.updatePolicy.updateMode: "Off"` reports recommendations.
  Set it to `"Initial"` to apply recommendations when pods are created.

## Mutual TLS to a cluster

Use a chart and application image that both support `clientCertFile` and
`clientKeyFile`. When testing from a checkout, point Helm at the local
`.helm` directory and set `image.repository` and `image.tag` to your build.

Configure each host independently. With `plugins.security.ssl.http.clientauth_mode: OPTIONAL`,
leave both client paths unset for Basic authentication alone or supply both
to present a certificate. With `REQUIRE`, both paths are mandatory.

Issue a dedicated client certificate trusted by the REST listener. Keep node and
admin keys out of Cerebra. Use [cert-manager](#issue-client-certificates-with-cert-manager)
or create the Secret in the release namespace before installing or upgrading the chart.

```sh
kubectl -n cerebra create secret generic search-tls \
  --from-file=ca.crt=root-ca.pem \
  --from-file=tls.crt=cerebra.pem \
  --from-file=tls.key=cerebra-key.pem
```

Add these paths to the existing `search` host and keep its role mappings.
Keep `auth.hostCredentials.search` if OpenSearch also requires Basic authentication.

```yaml
hosts:
  - name: search
    url: https://search.example.com:9200
    caCertFile: /etc/search-tls/ca.crt
    clientCertFile: /etc/search-tls/tls.crt
    clientKeyFile: /etc/search-tls/tls.key
    roleMapping:
      basicUsers: {operator: viewer}
extraVolumes:
  - name: search-tls
    secret:
      secretName: search-tls
extraVolumeMounts:
  - name: search-tls
    mountPath: /etc/search-tls
    readOnly: true
```

Use an unencrypted PEM key. Restart the Cerebra pods after rotating the Secret
because Cerebra reads these files at startup.

### Issue client certificates with cert-manager

Install cert-manager and configure an issuer trusted by the cluster's REST
listener. The example uses a ClusterIssuer named `selfsigned`. Check its
actual signing CA. A [SelfSigned issuer](https://cert-manager.io/docs/configuration/selfsigned/)
alone does not establish trust in OpenSearch.

Each entry in `clientCertificates` requests a [Certificate](https://cert-manager.io/docs/usage/certificate/)
with `digital signature` and `client auth` usages, independently of Ingress TLS.
The Secret name defaults to the Certificate name. For an issuer in the release
namespace, set `issuerRef.kind: Issuer`.

```yaml
clientCertificates:
  - name: cerebra-client
    commonName: cerebra
    issuerRef:
      kind: ClusterIssuer
      name: selfsigned
hosts:
  - name: search
    url: https://opendistro:9200
    requestTimeoutSeconds: 120
    caCertFile: /etc/search-ca/ca.crt
    clientCertFile: /etc/search-client/tls.crt
    clientKeyFile: /etc/search-client/tls.key
    roleMapping:
      basicUsers: {operator: viewer}
extraVolumes:
  - name: search-client
    secret:
      secretName: cerebra-client
  - name: search-ca
    secret:
      secretName: search-ca
extraVolumeMounts:
  - name: search-client
    mountPath: /etc/search-client
    readOnly: true
  - name: search-ca
    mountPath: /etc/search-ca
    readOnly: true
```

Provide the server CA in a separate `search-ca` Secret with a `ca.crt` key.
For a publicly trusted server omit that volume, mount and `caCertFile`.
Keep existing client mounts if they already point to the requested Secret.
When replacing a custom template, remove the duplicate Certificate definition.

After installation check `kubectl -n cerebra wait --for=condition=Ready certificate/cerebra-client --timeout=120s`.
Restart Cerebra pods after cert-manager renews the Secret.
