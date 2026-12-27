#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DOCKER_DIR="$ROOT_DIR/infrastructure/docker"
ENV_FILE="$DOCKER_DIR/.env.production"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$DOCKER_DIR/docker-compose.prod.yml")

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE"
  echo "Run: cp infrastructure/docker/.env.production.example infrastructure/docker/.env.production"
  echo "Then fill in your production secrets and re-run ./scripts/deploy-vps.sh"
  exit 1
fi

read_env_var() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)"
  printf '%s' "${line#*=}" | tr -d '\r'
}

for var in SITE_DOMAIN ADMIN_DOMAIN DATABASE_URL REVALIDATE_SECRET; do
  if [[ -z "$(read_env_var "$var")" ]]; then
    echo "Error: $var is empty in $ENV_FILE"
    exit 1
  fi
done

SITE_DOMAIN="$(read_env_var SITE_DOMAIN)"
ADMIN_DOMAIN="$(read_env_var ADMIN_DOMAIN)"
BACKEND_HOST_PORT="$(read_env_var BACKEND_HOST_PORT)"
STOREFRONT_HOST_PORT="$(read_env_var STOREFRONT_HOST_PORT)"
ADMIN_HOST_PORT="$(read_env_var ADMIN_HOST_PORT)"
BACKEND_HOST_PORT="${BACKEND_HOST_PORT:-4200}"
STOREFRONT_HOST_PORT="${STOREFRONT_HOST_PORT:-3200}"
ADMIN_HOST_PORT="${ADMIN_HOST_PORT:-3201}"

echo "==> Building production Docker images..."
"${COMPOSE[@]}" build backend storefront admin

echo "==> Starting Redis..."
"${COMPOSE[@]}" up -d redis

echo "==> Applying Prisma database migrations..."
"${COMPOSE[@]}" run --rm --no-deps backend ./node_modules/.bin/prisma migrate deploy

echo "==> Starting production services (backend, worker, storefront, admin)..."
"${COMPOSE[@]}" up -d --remove-orphans

echo "==> Checking service status..."
"${COMPOSE[@]}" ps

echo "==> Verifying backend health..."
for i in {1..15}; do
  if "${COMPOSE[@]}" exec -T backend node -e "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>r.json()).then(d=>{console.log(JSON.stringify(d));process.exit(d.status==='ok'&&d.redis==='up'?0:1)}).catch(()=>process.exit(1))"; then
    echo ""
    echo "Deployment complete!"
    echo "  Local upstreams (for Host Nginx):"
    echo "    Backend API: http://127.0.0.1:${BACKEND_HOST_PORT}"
    echo "    Storefront:  http://127.0.0.1:${STOREFRONT_HOST_PORT}"
    echo "    Admin:       http://127.0.0.1:${ADMIN_HOST_PORT}"
    echo "  Public URLs (once Nginx + Certbot are configured):"
    echo "    Storefront:  https://${SITE_DOMAIN}"
    echo "    Admin:       https://${ADMIN_DOMAIN}"
    exit 0
  fi
  sleep 2
done

echo "Health check failed after waiting. Inspect logs with:"
echo "  docker compose --env-file infrastructure/docker/.env.production -f infrastructure/docker/docker-compose.prod.yml logs -f backend worker"
exit 1
