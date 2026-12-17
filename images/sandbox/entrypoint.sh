#!/usr/bin/env bash
set -euo pipefail
: "${BERTH_WORKSPACE:?BERTH_WORKSPACE is required}"
mkdir -p "$BERTH_HOME" "$(dirname "$BERTH_WORKSPACE")"
if [ -n "${GITHUB_TOKEN:-}" ]; then
  git config --global url."https://x-access-token:${GITHUB_TOKEN}@github.com/".insteadOf "https://github.com/"
fi
if [ -n "${BERTH_REPO:-}" ] && [ ! -d "$BERTH_WORKSPACE/.git" ]; then
  git clone "$BERTH_REPO" "$BERTH_WORKSPACE"
fi
mkdir -p "$BERTH_WORKSPACE"
cd "$BERTH_WORKSPACE"
if [ ! -d .git ]; then
  git init -q
fi
exec t3 serve --host 0.0.0.0 --port 3773 --base-dir "$BERTH_HOME"
