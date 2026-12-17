# Build and test Cerebra

Run commands from the repository root unless a step changes directories. The [Makefile](../Makefile) uses Docker Buildx for the [production build](../Dockerfile). The integration suites also need Python 3, Bash, OpenSSL 3 and Docker Compose.

Before opening a PR, check the [title and scope guidelines](../CONTRIBUTING.md).

## Build the binary

```sh
make build
./out/cerebra version
```

Run the exported binary on Linux with `./out/cerebra -config config.yaml` after preparing [configuration and secrets](configuration.md). `make build-frontend` exports only the embedded assets to `web/frontend/dist`.

To cross-compile for arm64, use `make build PLATFORM=linux/arm64`. It replaces `out/cerebra`. On an amd64 host, run `make build` again before launching the binary locally.

For a native build, use the Go version declared in [go.mod](../go.mod) and npm with Node.js 22.12 or later. The Dockerfile uses Node 26. Build the UI before compiling the server because [go:embed](../web/embed.go) reads the generated directory.

```sh
(cd web/frontend && npm ci && npm run build)
mkdir -p out
go build -o out/cerebra ./cmd/cerebra
```

## Third-party licenses

Run `make notices` after changing Go dependencies, production npm packages or bundled fonts.
Review and commit the updated [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES).
The [generator](../scripts/notices.py) reads both Linux targets, the npm lockfile and the font licenses in [public/fonts](../web/frontend/public/fonts).
When adding a component, check for extra attribution files and include them in the generator.

The application archives include `LICENSE` and `THIRD_PARTY_NOTICES` alongside the binary.
The image stores both under `/usr/share/doc/cerebra/`. The chart archive includes the chart's Apache license.

## Source map

| Area | Start here |
| --- | --- |
| Startup and HTTP listeners | [cmd/cerebra](../cmd/cerebra) |
| YAML loader and role definitions | [internal/config](../internal/config) |
| Sign-in, session cookies and policy | [internal/authn](../internal/authn) |
| Routes, validation, audit and permissions | [internal/httpapi](../internal/httpapi) |
| Search API client and snapshot cache | [internal/elastic](../internal/elastic) |
| Shared service documents and leases | [internal/storage](../internal/storage) |
| Metrics and dashboard | [internal/metrics](../internal/metrics), [monitoring](../monitoring) |
| React pages and API types | [web/frontend/src](../web/frontend/src), [Go models](../internal/models) |
| Browser fixtures and interaction tests | [web/frontend/e2e](../web/frontend/e2e) |
| Behavior and verification references | [OpenSpec](../openspec/specs), [tests](../tests) |

## Run the UI during development

Start the [local stack](quickstart.md) or a configured Cerebra process on `127.0.0.1:5173`. In another terminal run the following from the root.

```sh
(cd web/frontend && npm ci && npm run dev)
```

Open [the Vite server](http://127.0.0.1:5174). It forwards `/api` and `/auth` with the original Host. Set `CEREBRA_API_TARGET` before starting Vite to use a different backend. Use a matching callback origin for local OIDC. Production preview disables the development proxy.

## Test suites

| Command | Coverage |
| --- | --- |
| `make notices-check` | Compare the committed third-party notices with the build inputs |
| `make lint` | Go vet, frontend and E2E type checks, frontend lint |
| `make test` | Go unit and HTTP tests with the race detector, OpenSpec verification references |
| `make chart-test` | Strict Helm lint and render tests with synthetic values |
| `make ui-test` | Playwright layout, interaction and contrast checks in Docker |
| `make cluster-test` | Two OpenSearch nodes use `REQUIRE`, one uses `OPTIONAL`. CI and local runs check connections with and without a certificate, then exercise storage, leases, shard relocation and two Cerebra replicas with mTLS and Basic authentication. |
| `make test-all` | All of the above and the full compatibility matrix |

Run `python3 -B .github/test_releases.py` to check version selection, PR scopes and release configurations offline. CI runs these tests in the `changes` job.

In GitHub Actions, [the change selector](../.github/changes.py) reads `BASE_SHA` to choose suites for a pull request. Manual runs select all suites. When `CI` is set, the [browser configuration](../web/frontend/e2e/playwright.config.ts) retries failures once.

The [UI checks](../.github/workflows/ci.yml) run in parallel on a shared build. `ui-render-small`, `ui-render-medium` and `ui-render-large` check layouts for the S, M and L fixtures respectively. `ui-functional` runs the remaining Playwright tests, E2E type checks, lint and contrast checks. Each job uploads its own report for 14 days.

The Docker test and vet stages use [an overlay](../scripts/go-checks.json) so they can run without a built UI. Integration tests use the real bundle. Run `python3 tests/test_specs.py` to check references after renaming tests. Keep chart defaults and descriptions together in [values.yaml](../.helm/values.yaml). Edit the [chart README](../.helm/README.md) directly when the installation steps change.

For a quick [browser check](../web/frontend/e2e/AGENTS.md), render the Overview table with the small fixture at 1440 × 900 in dark mode.

```sh
E2E_SCENARIOS=S E2E_VIEWPORTS=1440x900 E2E_STATES=overview-table web/frontend/e2e/run.sh render.spec.ts
```

Open `web/frontend/e2e/out/summary.md` and `web/frontend/e2e/out/S/overview-table/1440x900-dark.png`. The state filter accepts prefixes. Passing `render.spec.ts` keeps interaction tests out of this run. The quick check reports layout and contrast findings. Use `make ui-test` to enforce the CI checks.

## Vulnerability checks

The [Vulnerability checks workflow](../.github/workflows/vulnerabilities.yml) runs on Mondays at 06:17 UTC, on demand and on pull requests that change Go code, dependency manifests or scan inputs. Each job reports separately in GitHub Actions. The workflow has read-only access and never changes dependencies or opens pull requests.

- `make go-vulncheck` uses `govulncheck` to check reachable Go code against the Go vulnerability database. A reachable vulnerability fails the job.
- `make npm-audit` checks the frontend lockfile, including development dependencies. The npm registry receives package names and versions. High and critical findings fail the job. Lower severities appear in the report.

Both commands require network access. They run separately from `make test-all` and the release workflow.

## Compatibility tests

```sh
python3 scripts/test-compatibility.py --list
make compatibility-test TARGETS="opensearch:2.19.4 elasticsearch:8.0.0"
```

Run `make compatibility-test` to test all [listed versions](../README.md#compatibility) sequentially. Make builds the shared test binaries once. The [runner](../scripts/test-compatibility.py) starts a fresh single-node backend per version on an internal Docker network and removes it after the case. Each case waits 90 seconds for a lease to expire. Allow additional time for image pulls, startup and the tests themselves.

> [!CAUTION]
> The [integration tests](../internal/integration) write data, change settings, exercise snapshot deletion and restore, and terminate a Cerebra process during a leased write. Use only disposable backends started by the runner.

## Regenerate the demonstrations

Install Bash, Node.js, npm and FFmpeg with the `palettegen` and `paletteuse` filters. Install the pinned Playwright version from the frontend lockfile and its Chromium build. On a minimal Linux host, install Chromium's system libraries as well.

```sh
(cd web/frontend && npm ci && npx playwright install chromium)
bash scripts/demo/record.sh
```

To regenerate one file, use `bash scripts/demo/record.sh --grep templates` (or `shards` or `restore`). The [launcher](../scripts/demo/record.sh) builds the production UI. The [recorder](../scripts/demo/capture.spec.ts) serves its files through Playwright routing. The [six-node fixture](../scripts/demo/cluster.ts) reuses the E2E generator and mock API with a fixed clock. No server, credentials or search cluster are required.

The runner adds the cursor in the browser's top layer and records frames at 1440 × 900. FFmpeg encodes looping GIFs in [docs/assets](assets). Intermediate frames live in `out/demo`. Review the final GIFs before replacing the published examples.
