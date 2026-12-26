#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -e .env ]; then
  echo "deploy/.env already exists. Edit it to change settings and keep the original master key." >&2
  exit 1
fi

address="${1:-}"
email="${2:-}"
[ -n "$address" ] || read -rp "Enter your domain or press Enter to use localhost: " address
[ -n "$email" ] || read -rp "Email address for your t3cloud account: " email
address="${address:-localhost}"
address="${address#http://}"
address="${address#https://}"
address="$(printf %s "${address%%/*}" | tr "[:upper:]" "[:lower:]")"

if ! [[ "$email" =~ ^[^[:space:],@\'\"\$]+@[^[:space:],@\'\"\$]+$ ]]; then
  echo "Enter a valid email address in place of \"$email\" and run setup again." >&2
  exit 1
fi
if [[ "$address" =~ ^(localhost|127\.0\.0\.1)(:8787)?$ ]]; then
  url="http://localhost:8787"
elif [[ "$address" =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$ ]]; then
  url="https://$address"
else
  echo "Could not use \"$address\". Enter a domain such as t3.example.com or use localhost." >&2
  exit 1
fi

umask 077
{
  echo "T3CLOUD_URL=$url"
  echo "T3CLOUD_ALLOWED_EMAILS=$email"
  echo "T3CLOUD_SIGNUP=closed"
  echo "T3CLOUD_PASSWORD_LOGIN=1"
  echo "T3CLOUD_MASTER_KEY=$(openssl rand -base64 32)"
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
  if [[ "$url" == https://* ]]; then
    echo "COMPOSE_PROFILES=https"
    echo "T3CLOUD_CLIENT_IP_HEADER=x-real-ip"
  fi
} > .env.new
mv .env.new .env

echo "Created deploy/.env. Back up T3CLOUD_MASTER_KEY separately from Postgres. You need it to restore saved credentials."
echo "Run docker compose up -d in deploy/. Open $url and register as $email right away. t3cloud doesn't verify email addresses."
