#!/usr/bin/env bash
# One command: build the UI, mock the API, render every screen/state across the
# viewport x theme matrix, write PNGs and a layout-issue report to e2e/out/, then
# check WCAG contrast of the theme tokens (e2e/contrast.ts, same report).
#
#   e2e/run.sh                                   # full matrix
#   E2E_SCENARIOS=S E2E_VIEWPORTS=1920x1080 e2e/run.sh   # quick subset
#   E2E_STRICT=1 e2e/run.sh                      # checks fail the run
#   e2e/run.sh --grep overview-matrix            # extra args go to playwright
#
# Env (all optional): E2E_SCENARIOS, E2E_VIEWPORTS, E2E_THEMES, E2E_STATES,
# E2E_STRICT, E2E_STRICT_TYPES, E2E_WORKERS, E2E_SKIP_BUILD, E2E_DIST, E2E_KEEP, E2E_INSTALL=0.
#
# Keep node_modules in a named volume so container packages stay off the host.
set -euo pipefail

IMAGE="${E2E_IMAGE:-mcr.microsoft.com/playwright:v1.66.0-noble}"
VOLUME="${E2E_NM_VOLUME:-cerebra-fe-nm}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
frontend="$(cd "$here/.." && pwd)"
[[ "$VOLUME" != */* ]] || { echo "E2E_NM_VOLUME must name a Docker volume" >&2; exit 1; }

# Expose only frontend inputs. Build output stays inside the disposable
# container unless the caller provides an existing bundle.
mounts=()
for input in src public e2e index.html package.json package-lock.json tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts; do
  [[ -e "$frontend/$input" && ! -L "$frontend/$input" ]] || { echo "Missing or symlinked input: $input" >&2; exit 1; }
  mounts+=(-v "$frontend/$input:/w/$input:ro")
done
for output in out .pw-artifacts; do
  dir="$here/$output"
  if [[ -L "$dir" ]]; then
    echo "Refusing to mount a symlink as a report directory: $dir" >&2
    exit 1
  fi
  mkdir -p "$dir"
  mounts+=(-v "$dir:/w/e2e/$output")
done
if [[ "${E2E_SKIP_BUILD:-0}" == 1 ]]; then
  dist="${E2E_DIST:-$frontend/dist}"
  [[ ! -L "$dist" && -s "$dist/index.html" ]] || { echo "Invalid bundle at $dist" >&2; exit 1; }
  mounts+=(-v "$dist:/w/dist:ro")
fi

env_args=()
for v in E2E_SCENARIOS E2E_VIEWPORTS E2E_THEMES E2E_STATES E2E_STRICT E2E_STRICT_TYPES E2E_WORKERS E2E_SKIP_BUILD E2E_KEEP E2E_PORT E2E_INSTALL; do
  if [ -n "${!v:-}" ]; then env_args+=(-e "$v=${!v}"); fi
done

# npm ci only when the lockfile changed since the last install into the volume.
# Variables in this script expand inside the Playwright container.
# shellcheck disable=SC2016
inner='
set -e
if [ "${E2E_INSTALL:-1}" != "0" ] && [ "$(cat node_modules/.lock-hash 2>/dev/null)" != "$(sha256sum package-lock.json | cut -d" " -f1)" ]; then
  npm ci --no-audit --no-fund
  sha256sum package-lock.json | cut -d" " -f1 > node_modules/.lock-hash
fi
# Contrast reads tokens.css only; it runs even when the renders failed, and the first failure wins.
rc=0
npm run e2e:render -- "$@" || rc=$?
npm run e2e:contrast || rc=$((rc ? rc : $?))
exit $rc
'

exec docker run --rm --shm-size=2g --init \
  "${mounts[@]}" \
  -v "$VOLUME:/w/node_modules" \
  ${env_args[@]+"${env_args[@]}"} \
  -w /w \
  "$IMAGE" bash -c "$inner" e2e-render "$@"
