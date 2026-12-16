#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export NODE_PATH="$PWD/web/frontend/node_modules"
(cd web/frontend && npm run build)
"$NODE_PATH/.bin/playwright" test -c scripts/demo/playwright.config.ts "$@"
