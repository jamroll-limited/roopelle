# Environment setup

Needs Node 22 (`.nvmrc`), pnpm 10 (`corepack enable`), PostgreSQL 16, Redis 7+ (or Docker: run `docker compose -f infrastructure/docker/docker-compose.yml up -d` for first-time database setup; after that `pnpm dev` starts and stops the dev containers automatically).

```bash
pnpm install
createdb roopelle_dev && createdb roopelle_shadow && createdb roopelle_test
cp apps/backend/.env.example apps/backend/.env      # set DATABASE_URL, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD
cp apps/storefront/.env.example apps/storefront/.env.local
cp apps/admin/.env.example apps/admin/.env.local
pnpm --filter @roopelle/shared build
cd apps/backend && npx prisma migrate deploy && pnpm seed && cd ../..
pnpm dev            # starts dev containers + API :4200, storefront :3200, admin :3201; stops all on exit
```

The seed creates roles, the first Admin, Bangladesh delivery zones (৳80 / ৳120, free over ৳2,000), five menu categories and the homepage sections. **It creates no products**: import them in the admin.

On this machine `apps/backend/.env` already exists with a generated admin password.

## Design sample content

`cd apps/backend && pnpm build && pnpm design:home` loads the Home v2 homepage: banners, icons, brands, menu categories and 12 sample products (SKU `DEMO-*`). `pnpm design:home --remove` restores what was there before. It refuses to run in production. **Remove it before launch.** Assets: `design/home-v2`.

## Tests
| Command | What |
|---|---|
| `pnpm test` | Unit + API integration. Resets `roopelle_test`; refuses any database not ending in `_test` |
| `pnpm e2e:up && pnpm e2e` | Browser tests. Builds into `.next-e2e`, so a running `pnpm dev` is not disturbed. Recreates `roopelle_e2e` with 1,600 invented products. Needs `apps/backend/.env.e2e` (git-ignored; see below) |
| `pnpm perf` | Performance run against the e2e stack |
| `pnpm lint`, `pnpm typecheck` | Static checks |

`.env.e2e`: PORT=4100, DATABASE_URL to `roopelle_e2e`, REDIS_URL ending `/9`, REDIS_PREFIX=`roopelle-e2e:`, ALLOWED_ORIGINS for :3100 and :3101, STOREFRONT_URL=http://localhost:3100, UPLOAD_DIR=./.e2e-uploads, RATE_LIMIT_ENABLED=false, SEED_ADMIN_EMAIL=admin@e2e.local, SEED_ADMIN_PASSWORD=E2eAdmin123, REVALIDATE_SECRET=e2e-only-revalidate-secret.

Customer registration needs an SMS code. With no `MUTHOFUN_API_KEY` (and `SMS_DRIVER` left at `muthofun`) a non-production API prints each SMS to its log, and the e2e helper `e2e/tests/register.ts` reads the code from `/tmp/roopelle-e2e/api.log` (override with `E2E_API_LOG`). Keep `MUTHOFUN_API_KEY` out of `.env.e2e`. OTP requests are limited to 10 per IP per 15 minutes in Redis even when `RATE_LIMIT_ENABLED=false`, so run the browser suite at most three times in a quarter hour.

Run browser tests with one worker; do not run them on a heavily loaded machine (queue tests time out).
