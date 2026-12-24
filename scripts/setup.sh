#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bun install --frozen-lockfile
if [ ! -f .env ]; then
  umask 077
  {
    echo "BERTH_MASTER_KEY=$(openssl rand -base64 32)"
    echo "DATABASE_URL=postgres://berth:berth@127.0.0.1:5433/berth"
    echo "BERTH_URL=http://localhost:8787"
    echo "BERTH_DEV_LOGIN=1"
    echo "E2B_API_KEY="
  } > .env
  echo "wrote .env with a new BERTH_MASTER_KEY; keep it, it encrypts everything t3cloud stores"
fi
docker compose up -d --wait
echo "ready: bun run dev"
