# Architecture

## 1. Overview

```
Browser ──► Storefront (Next.js 16, :3000) ──┐   /api/* rewrite (same origin, cookies first-party)
Browser ──► Admin      (Next.js 16, :3001) ──┤
                                             ▼
                               Backend API (NestJS 12, :4000, /api/v1)
                                   │            │
                         PostgreSQL 16     Redis 7/8 ──► BullMQ workers (import, email, search-sync)
                         (Prisma 7)            (cache, sessions cache, rate limits, queues)
                                   │
                    Object storage (S3/MinIO or local disk driver) · Email (SMTP/console) · Payments (COD, SSLCommerz, Stripe adapters)
```

- The **backend is the single source of truth** for price, stock, totals, coupons, shipping, payment status.
- Browsers never talk to PostgreSQL; Next.js server components call the API over an internal URL (`API_INTERNAL_URL`).
- Browser → API calls go through a Next.js rewrite (`/api/v1/*` → backend), so auth cookies are first-party and no CORS is needed. In production a reverse proxy (Caddy/Nginx) can route `/api` directly.

## 2. Monorepo

```
apps/
  backend/     NestJS API + BullMQ workers (same codebase, WORKER_MODE flag)
  storefront/  Next.js App Router customer site
  admin/       Next.js App Router admin dashboard (separate deployable)
packages/
  shared/      zod schemas, enums, money helpers, API types shared by all apps
  config/      tsconfig / eslint presets
infrastructure/docker/   docker-compose, Dockerfiles
scripts/                 dev tooling (seed fixtures, perf runs)
docs/
```

Tooling: pnpm workspaces + Turborepo, TypeScript 6, ESLint 9 flat config, Prettier.

## 3. Key decisions (ADR summary)

| # | Decision | Reason |
|---|---|---|
| 1 | **NestJS REST + OpenAPI** at `/api/v1`, Swagger at `/api/docs` | Required by brief; modular, DI, guards for RBAC. |
| 2 | **Prisma 7** with `@prisma/adapter-pg` | Typed queries, migrations. Money = `Decimal(12,2)`; never float. |
| 3 | **Auth: opaque session tokens in HttpOnly cookies**, stored hashed (SHA-256) in `Session` table, password hashing with **argon2id** | Simplest secure option for a first-party web app: instant revocation (logout, password reset invalidates all sessions), no JWT refresh/rotation complexity, no tokens in localStorage. Sliding expiry with periodic rotation. |
| 4 | **CSRF**: `SameSite=Lax` cookies + Origin/Referer allow-list check on every state-changing request | Same-origin proxy means no cross-site cookie need; Origin check blocks cross-site form posts. |
| 5 | **Guest cart/wishlist**: random token in HttpOnly cookie `rp_cart` / `rp_wl`, hashed in DB; merged on login | Secure, persistent, no client-side price state. |
| 6 | **Search: PostgreSQL full-text (`tsvector`) + `pg_trgm`** behind a `SearchProvider` interface; Meilisearch adapter optional | Catalogue is ~1.1k products (target 1.5k–20k). Postgres FTS+trigram with GIN indexes gives <20ms queries at this scale, no extra infra to keep in sync. Meilisearch becomes worthwhile beyond ~100k products or for typo-tolerant faceting; the interface allows the swap. |
| 7 | **Cache: Redis** read-through with tag invalidation for categories, brands, homepage, product detail, listings. Next.js ISR with `revalidateTag` webhooks from the backend. | Never caches carts, checkout, account data. |
| 8 | **Jobs: BullMQ** queues `import`, `email`, `media`, `search` | Imports run in batches of 100 rows, each batch its own transaction, retries with backoff. |
| 9 | **Storage driver interface**: `local` (dev) and `s3` (prod, MinIO/S3/R2) | Docker daemon is not always available in dev. |
| 10 | **Payments: provider adapter interface** — `cod` implemented; `sslcommerz`, `stripe` adapters activated only when credentials are configured; success only via provider validation/IPN | Never fakes payment success. |
| 11 | **Shipping: zone-based rules in DB** (zone → districts, method, flat rate, free-over threshold, COD allowed) | Admin-configurable; BD defaults seeded (Inside Dhaka ৳70, Outside Dhaka ৳130). |
| 12 | **Order state machine** in backend with allowed transitions and audit log | Prevents invalid transitions. |
| 13 | **Storefront rendering**: RSC by default; client components only for interactive islands (cart button, add-to-cart, variant picker, filters drawer, search box). Product/category pages ISR (revalidate 300s + on-demand tags). | Performance target (LCP < 2s). |

## 4. Backend module layout

```
src/
  main.ts, app.module.ts
  common/        guards (Session, Permissions, Origin), decorators, filters, pipes (zod), interceptors
  infra/         prisma, redis, cache, queue, storage, mail
  modules/
    auth/ users/ roles/          (RBAC)
    catalog/ products/ categories/ brands/ attributes/ inventory/ media/
    search/
    cart/ wishlist/ checkout/ orders/ payments/ shipping/ coupons/ promotions/
    customers/ content/ (banners, homepage sections, pages, settings)
    requests/ (contact, product request, newsletter)
    imports/ reports/ audit/
  workers/       BullMQ processors
```

Validation: zod schemas from `@roopelle/shared` via a `ZodValidationPipe` — one schema definition used by API, storefront forms and admin forms.

## 5. Security baseline

Helmet headers, rate limiting (`@nestjs/throttler` with Redis store; stricter on auth endpoints), argon2id, HttpOnly+Secure+SameSite cookies, Origin check, RBAC guard checking permissions on every admin route, upload MIME sniffing + size limits, Prisma parameterised queries only, audit log for admin mutations, secrets only in env. See `security.md`.

## 6. Environments

| | Dev (this machine) | Production |
|---|---|---|
| DB | Homebrew PostgreSQL 16 on :5432 or docker-compose | Managed Postgres |
| Redis | Homebrew Redis or docker-compose | Managed Redis |
| Storage | `local` driver (`apps/backend/uploads`) | `s3` driver |
| Email | `console` driver (logs) / Mailpit in compose | SMTP provider |

## 7. As built (supersedes anything above that differs)

- The backend is **ESM**, because NestJS 12 ships ESM only. Node 22 LTS: Prisma 7 does not list Node 26 as supported. Prisma is pinned to 7.10.1 because npm `latest` pointed to an 8.0 release candidate, and TypeScript to 6.0.3.
- **Rate limiting** is a small Redis counter in `AppGuard`; `@nestjs/throttler` and `@nestjs/bullmq` are not used. Queues: `email`, `import`, `import-images`, `sale-schedule` (every 60 s), `expire-unpaid` (every 5 min).
- **Sessions**: 1 day, or 30 days with "remember me". Fixed expiry, no rotation. Password reset and change end other sessions.
- **Storage**: local disk or S3 (`STORAGE_DRIVER`). The bucket is private; the API serves every file. **Payments**: COD and SSLCommerz; no Stripe adapter. **Search**: PostgreSQL full text + trigram; no Meilisearch.
- **Cache**: Redis entries carry a version per tag; changing data bumps the version. The backend also calls `POST /internal/revalidate` on the storefront (shared secret), so pages update at once; without the secret they refresh after 60 s.
- **Checkout** locks cart, coupon and stock rows in a fixed order. **Imports** hold a Redis lease, commit progress per batch of 50 and resume after a crash.
- Actual module layout: `src/{common,infra,modules/{auth,catalog,cart,orders,content,imports,admin}}`.
- Admin components live in the admin app; `packages/shared` holds non-UI logic only. `packages/ui` was deliberately not created.
- `apps/admin/src/components/shell.tsx` owns navigation. List pages use `Filters` or compose `Find`, `Pick` and `Range` from `ui.tsx` inside `.filterbar`. Keep frequent filters visible and show an active count for collapsed filters. Shared styling and reduced-motion rules live in `apps/admin/src/app/globals.css`.
