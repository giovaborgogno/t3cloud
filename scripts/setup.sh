#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bun install --frozen-lockfile
if [ ! -f .env ]; then
  umask 077
  {
    echo "T3CLOUD_MASTER_KEY=$(openssl rand -base64 32)"
    echo "DATABASE_URL=postgres://t3cloud:t3cloud@127.0.0.1:5433/t3cloud"
    echo "T3CLOUD_URL=http://localhost:8787"
    echo "T3CLOUD_DEV_LOGIN=1"
    echo "E2B_API_KEY="
  } > .env
  echo "wrote .env with a new T3CLOUD_MASTER_KEY; keep it, it encrypts everything t3cloud stores"
fi
docker compose up -d --wait
echo "ready: bun run dev"
