# Helm chart

Run commands from the [repository root](../AGENTS.md).
Keep this guide out of the packaged chart through `.helmignore`.

## Development

- Edit [README.md](README.md) directly for installation steps and examples.
  Keep defaults and option descriptions in [values.yaml](values.yaml).
  When changing chart versions, check the example against [Chart.yaml](Chart.yaml).
- Run `make chart-test` for strict linting and synthetic render tests.
  Docker supplies Helm, Python and PyYAML.
- Follow the [PR scope rules](../CONTRIBUTING.md#release-scope). Chart-only
  changes use `scope:chart-only` and mixed changes use `scope:both`.

## Configuration

- `image.tag` defaults to `appVersion` in [Chart.yaml](Chart.yaml). Keep the
  default image available for Linux amd64 and arm64. For a mirror, override
  `image.repository`, `image.tag` or `imagePullSecrets` as needed.
- Supply hosts, role mappings, sign-in credentials and a unique session key
  in deployment values. Ingress requires a hostname. A ClusterIssuer, VPA,
  managed Dex and PodMonitor need their corresponding controllers.
