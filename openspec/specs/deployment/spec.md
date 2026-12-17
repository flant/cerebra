# deployment Specification

## Purpose
The chart isolates secrets and probes, configures authentication and runs interchangeable replicas. Chart defaults and descriptions live in `.helm/values.yaml`. The chart README covers installation. `make chart-test` runs strict Helm lint and `tests/test_chart.py` with synthetic values.

## Requirements
### Requirement: Configurable replicas behind a ClusterIP Service
The system SHALL deploy a Deployment with `replicaCount` pods (one by default, three revisions kept) and a ClusterIP Service exposing only the `http` port (default 5173). Service storage lives in each cluster that needs it.

Verification: `test_pod` compares the full renders for one and two replicas. `test_ports_and_discovery` checks the Service.

#### Scenario: Two pods
- **WHEN** an operator sets `replicaCount: 2`
- **THEN** both pods use the same mounted configuration and secret and the Service requires no session affinity

#### Scenario: Default render
- **WHEN** the chart is rendered
- **THEN** the Deployment has one replica and the Service has one port named `http`

### Requirement: The pod is hardened
The system SHALL run the pod non-root (UID/GID 65532, `RuntimeDefault` seccomp, no service-account token) in a container with privilege escalation off, a read-only root filesystem and all capabilities dropped, on a distroless non-root image.

Verification: `test_pod` checks the pod and container security contexts and service account token.

#### Scenario: Attempted write
- **WHEN** something tries to write to the container filesystem
- **THEN** the write fails because the root filesystem is read-only

### Requirement: Configuration is split between ConfigMap and Secret
The system SHALL keep non-sensitive settings in a ConfigMap mounted read-only at `/etc/cerebra/config.yaml` and all sensitive values in a Secret injected as `CEREBRA_*` environment variables that the application applies over the file.

Verification: `test_config_and_secret` checks mounted files and credential sources. `TestApplyEnvOverrides` checks precedence.

#### Scenario: Backend credentials
- **WHEN** `auth.hostCredentials` has an entry named after a configured host
- **THEN** the Secret carries `CEREBRA_HOST_<index>_AUTH_USER` and `_PASS` for that host's list position, and the ConfigMap carries no credentials

#### Scenario: ConfigMap contents
- **WHEN** the chart renders
- **THEN** the ConfigMap holds ports, metrics enablement, hosts (name, URL, `skipTlsVerify`, optional `caCertFile`, `clientCertFile`, `clientKeyFile`, `requestTimeoutSeconds`, `roleMapping` and `responseLimits`), thresholds, snapshot cache settings, OIDC issuers, redirect URLs, optional scopes and discovery hosts, session timeouts, cookie security and custom roles

### Requirement: Backend credentials are matched by host name
The system SHALL read per-host backend credentials from `auth.hostCredentials` keyed by host name, not list index, giving a host without an entry no `Authorization` header, and require both username and password when an entry exists.

Verification: `test_config_and_secret` and `TestApplyEnvOverrides` check indexed credentials.

#### Scenario: Entry without a password
- **WHEN** an entry has a username but no password
- **THEN** the render fails naming the host

### Requirement: Credentials follow the configured sign-in methods
The chart SHALL put Basic credentials and each external OIDC client's required ID and secret in its Secret. For managed Dex it SHALL derive `dex-client-<name>:<namespace>` and read the Deckhouse-managed Secret. The chart SHALL derive OIDC callbacks from the ingress host.

Verification: `test_oidc` checks redirects and secret references. `TestLoadOIDCProvidersWithEnvironmentCredentials` checks the application.

#### Scenario: Managed Dex and external providers are enabled together
- **WHEN** the operator enables a managed DexClient and configures Keycloak and GitLab
- **THEN** Dex uses the managed Secret and keeps its `/auth/callback` redirect
- **AND** Keycloak and GitLab read separate credentials from the chart Secret and have provider-specific callbacks

### Requirement: One session secret per deployment
The chart SHALL default `auth.session.secret` to an empty string and pass the supplied value to all replicas through `CEREBRA_AUTH_SESSION_SECRET` in the release Secret. Operators must use a unique signing key per installation.

Verification: `TestValidateAuth` rejects missing secrets. At deployment, verify that each installation has a separately generated key and protect the private values and Helm release records.

#### Scenario: Forgotten secret
- **WHEN** a release has a valid sign-in method and the default empty secret
- **THEN** the pod exits at startup with a message about the session secret and never becomes ready

### Requirement: Dex client and allowed groups come from the role mapping
The system SHALL, with Dex configured and `deployDexClient` enabled, create a Deckhouse DexClient whose redirect URI is `https://<ingress.host>/auth/callback` and whose `allowedGroups` contain the union of each cluster's `roleMapping.dexGroups`. Cerebra still checks each individual cluster assignment.

Verification: `test_oidc`, `TestRoleForGroups` and `TestDexLoginFlow`.

#### Scenario: Two mapped groups
- **WHEN** `roleMapping.dexGroups` maps `ops` and `read`
- **THEN** the DexClient lists exactly those two groups

#### Scenario: Existing DexClient
- **WHEN** `deployDexClient` is false
- **THEN** no DexClient is rendered and the credentials come from the Secret

### Requirement: Ingress and certificate
With `ingress.host` set, the chart SHALL expose the Service through a TLS Ingress at prefix `/` using Secret `<name>-tls`. It SHALL request a server Certificate only when `ingress.clusterIssuer` is specified. OIDC callbacks require the host.

Verification: `test_ingress` and `test_invalid_values`. After deployment, confirm that the Certificate for the configured hostname reaches `Ready=True`.

#### Scenario: Host missing
- **WHEN** `ingress.host` is empty
- **THEN** the chart omits Ingress and its server Certificate and fails rendering if OIDC is configured

### Requirement: The health endpoint is not exposed
The system SHALL declare the `health` container port (default 8081) and use it for the readiness probe (every 5 seconds) and liveness probe (every 20 seconds, three failures), and SHALL NOT include it in the Service or the Ingress, because `/healthz` carries no authentication.

Verification: `test_ports_and_discovery`, `test_ingress`, `TestMainBindFailureClosesHealthListener` and `TestGateWrapKeepsEncodedAuthPathsGated`.

#### Scenario: Service ports
- **WHEN** the Service is rendered
- **THEN** only the `http` port is present

### Requirement: Prometheus metrics on the probe listener
Cerebra SHALL serve `GET /metrics` without authentication on the probe port by default. `metrics.enabled: false` SHALL disable only metrics. The chart SHALL create a PodMonitor on `health` only if metrics and `metrics.podMonitor.enabled` are enabled. Service and Ingress SHALL expose only the app port.

Verification: `TestLoadMetricsEnabled`, `TestMetricsOnHealthListener`, `TestBackendIntegration/metrics` and `test_ports_and_discovery`.

#### Scenario: An existing installation upgrades
- **WHEN** the configuration has no metrics section
- **THEN** a collector can scrape the pod on the probe port
- **AND** requests to the public listener remain subject to authentication

#### Scenario: The operator disables collection
- **WHEN** metrics are disabled
- **THEN** the probe port returns HTTP 404 for `/metrics` and HTTP 200 for `/healthz`
- **AND** Helm omits the PodMonitor

### Requirement: Bounded operational telemetry
Cerebra SHALL export API and upstream counts, latency and outcomes, cache hits, misses and full refresh results, lease events, process memory and Go runtime metrics. Labels SHALL use configured hosts and bounded categories. Grafana SHALL filter by data source, job, cluster and replica.

Verification: `TestLeaseMetricsAndRegistryIsolation`, `TestUpstreamMetricLabels`, `TestRefreshSnapshotCacheLeavesFailedRepoAbsent` and `TestDashboardMetrics`.

#### Scenario: A repository fails during refresh
- **WHEN** some repository listings fail
- **THEN** the refresh increments the partial counter and preserves the timestamp of the last complete listing
- **AND** no repository name or backend error appears in metric labels

### Requirement: Real backend compatibility checks
On relevant pull requests and manual runs, CI SHALL run the Go race detector and build Cerebra and the integration tests once for the matrix. Each pinned version SHALL use those binaries with a fresh node. Before writing, tests SHALL verify the product, version, cluster name and node count.

Verification: `TestBackendIntegration` and `TestFaultUnknownMutationOutcomeIsNotReplayed`. Run `make compatibility-test` for the matrix and `make cluster-test` for the three-node cluster.

#### Scenario: A replica dies before committing a shared write
- **WHEN** a process holding a live lease is killed before forwarding the write
- **THEN** the survivor and replacement both refuse competing writes before expiry
- **AND** the survivor can commit after expiry and the replacement rejects the stale revision

#### Scenario: A cluster loses the response to a mutation
- **WHEN** the upstream accepts the request and its response is interrupted
- **THEN** Cerebra reports the failure and never automatically replays the mutation

### Requirement: Config and secret changes restart the pod
The system SHALL put checksums of the rendered ConfigMap and Secret into pod annotations so any change rolls the Deployment, since cerebra reads the file and environment only at startup.

Verification: `test_rollout_checksums` checks that each change updates the corresponding pod template annotation.

#### Scenario: Threshold edited
- **WHEN** a threshold value changes in the environment's values
- **THEN** a new pod is rolled out

### Requirement: Graceful shutdown drains before exit
The system SHALL, on SIGTERM or SIGINT, stop the health listener first so readiness fails and traffic stops, then let in-flight requests on the main listener finish for up to 15 seconds before exiting; a failed drain exits non-zero.

Verification: `TestShutdownDrainsActiveScrape` and `TestShutdownDrainsActiveAPI` verify completion and probe shutdown order.

#### Scenario: Rolling update
- **WHEN** the pod receives SIGTERM during a rollout
- **THEN** readiness fails first and running requests get up to 15 seconds

### Requirement: Resources, priority and scheduling
The system SHALL request 20m CPU and 128Mi memory with a default 256Mi memory limit and no CPU limit (to avoid throttling), accept optional priority, affinity, node selector, tolerations and pull secrets, and create a VerticalPodAutoscaler only when enabled. Its `vpa.updatePolicy.updateMode` SHALL default to `"Off"`.

Verification: `test_pod` checks resources and scheduling. `test_vpa` checks the default and custom modes.

#### Scenario: Default resources
- **WHEN** the chart is rendered with defaults
- **THEN** the container requests 128Mi of memory, limits it to 256Mi and has no CPU limit

### Requirement: A private CA is mounted, not generated
The system SHALL let a host's `caCertFile` point at a file mounted through `extraVolumes` and `extraVolumeMounts` from an existing Secret; the chart does not create the CA, and `skipTlsVerify` defaults to false per host.

Verification: `test_ca` checks the Secret mount. `TestBackendTrustCredentialsAndTimeout` connects to a server signed by a private CA.

#### Scenario: Internal CA
- **WHEN** a host sets `caCertFile` and the volume is mounted
- **THEN** cerebra trusts that CA in addition to the system store

### Requirement: Optional client certificate issuance
For each `clientCertificates` entry the chart SHALL request a cert-manager Certificate with digital signature and client auth usages, independent of Ingress. The list SHALL default to empty. Names and Secret targets SHALL be unique.

Verification: `test_client_certificates` and `test_invalid_client_certificates`. Check `Ready=True` and backend trust after deployment.

#### Scenario: A cluster and the Ingress use separate issuers
- **WHEN** the operator configures both client and Ingress certificates
- **THEN** each Certificate references its own issuer and writes to a separate Secret

### Requirement: Mutual TLS per cluster
The chart and Cerebra SHALL accept `clientCertFile` and `clientKeyFile` together on HTTPS hosts only. The chart SHALL render only paths. Cerebra SHALL load a matching PEM pair at startup and present the certificate on request independently of server verification and Basic authentication.

Verification: `test_client_tls`, `test_invalid_values`, `TestLoadClientTLS`, `TestBackendMutualTLS` and `make cluster-test` including `TestComposeOptionalClientTLS`.

#### Scenario: OpenSearch requires a client certificate and Basic authentication
- **WHEN** the REST listener requires a trusted client certificate and the host also has service credentials
- **THEN** Cerebra presents its certificate during the handshake and sends the Basic credentials with the HTTP request

#### Scenario: OpenSearch accepts optional client certificates
- **WHEN** a host uses Basic authentication with an `OPTIONAL` REST listener
- **THEN** Cerebra can connect with or without a configured client certificate

#### Scenario: A replacement host has the same name
- **WHEN** `CEREBRA_HOSTS` replaces a configured host
- **THEN** the replacement inherits no client certificate or key

### Requirement: Read-only vulnerability checks
GitHub Actions SHALL check Go and npm independently on relevant pull requests, weekly and on manual runs. The checks SHALL leave dependencies unchanged and open no pull requests.

Verification: Run `make go-vulncheck` and `make npm-audit`. Check the triggers and permissions in `.github/workflows/vulnerabilities.yml`.

#### Scenario: An advisory affects the application
- **WHEN** govulncheck finds a reachable vulnerability or npm reports a high or critical vulnerability in the frontend lockfile, including development packages
- **THEN** the affected job fails and the other job can finish

### Requirement: Multi-platform application releases
Only a stable `vX.Y.Z` tag SHALL publish the distroless image for Linux amd64 and arm64. The complete CI workflow SHALL pass on the tagged commit before publication. The release binaries and image SHALL reuse the UI built by `Dockerfile` and tested by Playwright.

Verification: `make notices-check` checks the third-party texts. `.github/workflows/release.yml` checks the native binary version. For each architecture run `cerebra version` in the published image and expect X.Y.Z.

#### Scenario: Application tag
- **WHEN** a maintainer pushes `v0.1.0` and its checks pass
- **THEN** the image is tagged `0.1.0` and the release includes both binary archives, configuration example, dashboard and checksums
- **AND** both archives and the image contain `LICENSE` and `THIRD_PARTY_NOTICES`, including the font licenses

### Requirement: Independent chart releases
The chart SHALL default to `ghcr.io/flant/cerebra` and `appVersion`, allow separate repository and tag overrides and omit empty pull secrets. Releases SHALL require a matching `chart-vX.Y.Z` tag, passing chart checks and a default image for Linux amd64 and arm64. Packages SHALL include the unchanged chart README and repository LICENSE.

Verification: Run `make chart-test` including `test_image`. Compare the packaged files with `.helm/README.md` and `LICENSE`.

#### Scenario: Chart-only fix
- **WHEN** a maintainer pushes `chart-v0.1.1` with chart version 0.1.1 and a published appVersion 0.1.0
- **THEN** the OCI chart and release archive use 0.1.1 and the default image stays at 0.1.0

### Requirement: Independent release notes
Each tag workflow SHALL use GitHub-generated notes with the greatest published stable version below the new version, restricted to reachable tags in the same family. It SHALL omit the start tag when none qualifies. Application notes SHALL include the image address. Chart notes SHALL include the install command and keep `--latest=false`.

Verification: Run `python3 -B .github/test_releases.py` and `actionlint .github/workflows/*.yml`.

#### Scenario: Interleaved releases
- **WHEN** the published versions are v1.9.9, v1.10.0 and chart-v2.0.0, all reachable
- **THEN** v1.11.0 starts at v1.10.0 and chart-v2.0.1 starts at chart-v2.0.0

#### Scenario: First release or missing tags
- **WHEN** no lower published stable tag in the same family exists in the commit history
- **THEN** the workflow requests GitHub's default range without passing a start tag

### Requirement: Pull request classification
The scope job SHALL read changed paths from GitHub without running PR code. Each release SHALL exclude only the opposite exclusive scope. GitHub SHALL list eligible PRs without requiring a change type label.

Verification: Run `python3 -B .github/test_releases.py`. Check the scope workflow on a fork PR after enabling Actions.

#### Scenario: A chart change expands to both components
- **WHEN** a PR editing Helm templates adds a backend change
- **THEN** the job replaces `scope:chart-only` with `scope:both` and preserves unrelated labels
- **AND** the PR is eligible for both releases

#### Scenario: Application-only change
- **WHEN** a PR has only `scope:app-only`
- **THEN** it appears in application notes and is excluded from chart notes
