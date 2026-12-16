# Contributing to Cerebra

Start with the [build and test guide](docs/development.md). Describe the problem, the user-visible change and the checks you ran. Include upgrade steps for incompatible changes. For chart edits, follow the [Helm guide](.helm/AGENTS.md). Document options in [values.yaml](.helm/values.yaml), update the [installation guide](.helm/README.md) when the steps change and run `make chart-test`.

## Write a release-ready title

GitHub uses the pull request title in release notes. Write a short English sentence starting with a verb. Name the affected feature and describe the outcome. A mixed change needs a title that makes sense to both application users and chart operators. Conventional Commits are optional.

- `Fix snapshot restore when a target index already exists`
- `Allow a custom service account in the Helm chart`
- `Expose the session timeout in Cerebra and Helm values`

## Release scope

GitHub lists merged PRs by title in each release. The [scope workflow](.github/workflows/labels.yml) updates one label on open, reopen, new pushes and transition to ready for review.

| Label | Included in | Example |
| --- | --- | --- |
| `scope:app-only` | Application | A change to `Dockerfile`, `internal/` or `web/` |
| `scope:chart-only` | Chart | A template in `.helm/` or a chart render test |
| `scope:both` | Both | A server setting and its Helm value |

[Path rules](.github/release_scope.py) consider both sides of renames. Shared files such as the root README or deployment guide follow the component they accompany. A change to shared files alone defaults to both. Before merging, maintainers should check the scope after the last push and correct it if needed. Keep exactly one scope label. Applying both exclusive labels hides the PR from both releases. A PR without a scope label is eligible for both.
