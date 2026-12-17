#!/usr/bin/env bash
set -euo pipefail
: "${BERTH_WORKSPACE:?BERTH_WORKSPACE is required}"
mkdir -p "$BERTH_WORKSPACE" "$BERTH_HOME"
cd "$BERTH_WORKSPACE"
if [ ! -d .git ]; then
  git init -q
fi
exec t3 serve --host 0.0.0.0 --port 3773 --base-dir "$BERTH_HOME"
