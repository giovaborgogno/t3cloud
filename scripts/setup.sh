#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bun install --frozen-lockfile
PIN="$(cat T3_PIN)"
V=vendor/t3code
if [ "$(git -C "$V" rev-parse HEAD 2>/dev/null || true)" != "$PIN" ]; then
  mkdir -p "$V"
  git -C "$V" init -q
  git -C "$V" remote add origin https://github.com/pingdotgg/t3code 2>/dev/null || true
  GIT_LFS_SKIP_SMUDGE=1 git -C "$V" fetch -q --depth 1 origin "$PIN"
  git -C "$V" checkout -q FETCH_HEAD
fi
(cd "$V" && npx -y pnpm@12.26.0 install --filter @t3tools/contracts... --filter @t3tools/shared... \
  --ignore-scripts --frozen-lockfile)
EFFECT="$(ls -d "$PWD/$V"/node_modules/.pnpm/effect@*/node_modules/effect | head -1)"
PNODE="$(ls -d "$PWD/$V"/node_modules/.pnpm/@effect+platform-node@*/node_modules/@effect/platform-node | head -1)"
mkdir -p node_modules/@effect "$V/apps/server/node_modules/@t3tools"
ln -sfn "$EFFECT" node_modules/effect
ln -sfn "$PNODE" node_modules/@effect/platform-node
ln -sfn "$EFFECT" "$V/apps/server/node_modules/effect"
ln -sfn ../../../../packages/shared "$V/apps/server/node_modules/@t3tools/shared"
ln -sfn ../../../../packages/contracts "$V/apps/server/node_modules/@t3tools/contracts"
echo "T3 Code vendored at $PIN"
