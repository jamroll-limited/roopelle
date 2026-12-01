#!/bin/bash
# Recreates the roopelle_e2e database (never any other) and starts the isolated e2e stack: API :4100 (roopelle_e2e DB), storefront :3100, admin :3101 if built. Logs in /tmp/roopelle-e2e.
set -e
cd "$(dirname "$0")/.."
export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:/opt/homebrew/bin:$PATH"
LOG=/tmp/roopelle-e2e; mkdir -p $LOG
for p in 4100 3100 3101; do pid=$(lsof -tiTCP:$p -sTCP:LISTEN || true); [ -n "$pid" ] && kill $pid; done; sleep 1
if [ "$2" != "--keep-data" ]; then
  dropdb --if-exists --force roopelle_e2e && createdb roopelle_e2e
  redis-cli -n 9 --scan --pattern 'roopelle-e2e:*' | xargs -n 200 redis-cli -n 9 del >/dev/null 2>&1 || true
  (cd apps/backend && set -a && . ./.env.e2e && set +a && npx prisma migrate deploy >/dev/null && npx tsx prisma/seed.ts && npx tsx prisma/dev-fixtures.ts && node dist/scripts/design-home.js --keep-menu)
fi
(cd apps/backend && nohup node --env-file=.env.e2e dist/main.js > $LOG/api.log 2>&1 &)
for i in $(seq 60); do curl -sf localhost:4100/api/v1/health >/dev/null && break; sleep 1; done
# Own build folder, so a running `pnpm dev` and its .next are never touched.
export NEXT_DIST_DIR=.next-e2e
export REVALIDATE_SECRET=e2e-only-revalidate-secret API_INTERNAL_URL=http://localhost:4100 NEXT_PUBLIC_SITE_URL=http://localhost:3100
[ "$1" = "--build" ] && (cd apps/storefront && rm -rf .next-e2e && npx next build > $LOG/storefront-build.log 2>&1 || { tail -30 $LOG/storefront-build.log; exit 1; })
(cd apps/storefront && nohup npx next start -p 3100 > $LOG/storefront.log 2>&1 &)
if [ -d apps/admin/.next-e2e ] || [ "$1" = "--build" -a -f apps/admin/package.json ]; then
  [ "$1" = "--build" ] && (cd apps/admin && rm -rf .next-e2e && npx next build > $LOG/admin-build.log 2>&1 || { tail -30 $LOG/admin-build.log; exit 1; })
  (cd apps/admin && nohup npx next start -p 3101 > $LOG/admin.log 2>&1 &)
fi
for i in $(seq 60); do curl -sf -o /dev/null localhost:3100/ && break; sleep 1; done
echo "e2e stack up"
