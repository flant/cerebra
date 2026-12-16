# AGENTS.md

**Cerebra** is a web admin tool for one or more Elasticsearch or OpenSearch
clusters. A single static Go binary combines the API proxy and embedded React UI.
The Go module is `github.com/flant/cerebra`.

## Architecture

Start with this file for repository-wide conventions. Follow the linked guide
for each area you change, including changes that span several directories.

| Area | Guide |
| --- | --- |
| Go packages, `cmd/cerebra/`, `web/embed.go`, API, auth and storage | [Backend](internal/AGENTS.md) |
| Vite, layout, polling and browser behavior | [Frontend](web/frontend/AGENTS.md) |
| React pages, components and API client | [Application UI](web/frontend/src/AGENTS.md) |
| Playwright, test fixtures and contrast | [UI checks](web/frontend/e2e/AGENTS.md) |
| Helm deployment, chart documentation and tests | [Helm](.helm/AGENTS.md) |

Keep Go response types, TypeScript types and permissions in sync. For UI
changes consult the browser check guide before modifying test hooks.

## Development

- Use `config.example.yaml` as a starting point for the ignored `config.yaml`.
  From the root, run `make build` with Docker Buildx. It exports the static
  Linux binary with the embedded UI from the Dockerfile's `binaries` stage
  to `out/cerebra`. Run `./out/cerebra -config config.yaml` on Linux.
  Use `make build PLATFORM=linux/arm64` to cross-compile for arm64, or
  `make build-frontend` to export just the UI to `web/frontend/dist/`.
  For frontend development see [the Vite instructions](web/frontend/AGENTS.md).
- An optional private stack lives entirely under the ignored `local/`.
  When `local/Makefile` exists, `make up`, `make down` and `make check-version`
  delegate to it. Keep local credentials, volumes and provider fixtures
  out of version control. The CI cluster is independent of this directory.
- Run `make lint`, `make test` and `make chart-test` from the repository root.
  Buildx caches dependencies and reruns the requested checks on each invocation.
  Run `make ui-test` for Playwright and contrast checks in Docker.
  `make test-all` also runs `make notices-check`, `make compatibility-test` and
  `make cluster-test`. The two integration suites share the static binaries
  exported by `make integration-tools` to `out/integration/`. They start
  disposable Docker services independently of the private stack.
  Playwright uses the same UI exported to `out/frontend/` during `make test-all`.
  Standalone `make ui-test` builds its own bundle. See the Helm guide for
  chart edits and validation.

## Conventions

- Use one or two lines to explain why a decision matters. Include a relevant
  measurement, platform quirk or trade-off. Prefer a clearer name or helper
  when the code itself is hard to follow. Avoid restating the code.
- Reuse shared utilities such as `formatBytesShort` from `web/frontend/src/format.ts`.
- Skip redundant resets when a value is already zero or about to be overwritten.
- Prefer strict types over `any` and use idiomatic Go HTTP status checks.
- Run `npm run build`, `npm run e2e:typecheck` and `npm run lint` in
  `web/frontend`. Compare existing `set-state-in-effect` warnings with the
  base revision and investigate any new diagnostics.

## Testing

- Run `make notices` after dependency or font changes. CI checks the result with
  `make notices-check`. See [third-party licenses](docs/development.md#third-party-licenses).
- On a fresh checkout, `make test` runs Go and OpenSpec checks without Node.
  For tests and vet, `scripts/go-checks.json` supplies a virtual index page
  to `go:embed` and leaves `web/frontend/dist` untouched. The integration
  suites use Cerebra with the production UI built by the Dockerfile.
- Each active OpenSpec requirement records its automated checks under
  `Verification:`. Keep external checks specific to the provider, device
  or deployment. `python3 tests/test_specs.py` from the repository root
  checks references when tests move. It does not evaluate their assertions.
- Run `make chart-test` to reproduce strict Helm lint and render tests in Docker.
  Keep defaults and option descriptions in [values.yaml](.helm/values.yaml).
  Edit the [chart README](.helm/README.md) directly for installation changes.

## GitHub Actions

- GitHub Actions selects checks for open pull requests from their complete
  diff in `.github/changes.py`. A manual run, a release tag, or a change to
  `.github/workflows/ci.yml` or `.github/changes.py` runs every suite.
- `go-test` runs `make go-vet go-test integration-tools` and uploads the
  shared binaries once. The `cluster-test` job uses the same scripts as
  the local target. Each `compatibility-test` job runs one matrix entry.
- `make compatibility-test` runs all supported versions sequentially.
  Python 3 controls Docker on the host. To select versions, run
  `make compatibility-test TARGETS="opensearch:2.19.4 elasticsearch:8.0.0"`.
  `python3 scripts/test-compatibility.py --list` prints the CI matrix.
  `TestBackendIntegration` requires a fresh, isolated single node named
  `cerebra-compatibility` with `path.repo=/tmp/cerebra-backups`. It writes
  service storage, changes temporary settings and kills a test process.
  Never point it at a shared cluster. The runner removes its network and
  containers after the checks.
- Keep PR builds read-only. The separate `pull_request_target` job runs
  only `.github/release_scope.py` from the trusted base revision with PR write access.
  Read file names through the API. Never execute PR code in that job.
  Update the [scope rules](CONTRIBUTING.md#release-scope) when moving files.
- Limit package and release write permissions to tag workflows.
- Check workflow changes with `python3 -B .github/test_releases.py` and
  `actionlint .github/workflows/*.yml`.
