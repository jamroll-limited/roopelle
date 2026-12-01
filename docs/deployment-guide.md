# Deployment guide

**Status: prepared, not performed.** The Dockerfiles and CI workflow have not been run (Docker was not running on the development machine); the Compose file and workflow are only syntax-checked.

## Services
PostgreSQL 16 (with `pg_trgm`), Redis 7 (`noeviction`, persistent), API, worker, storefront, admin, a TLS reverse proxy, SMTP.

| Process | Command | Host |
|---|---|---|
| API | `node dist/main.js` | internal :4000 |
| Worker | `WORKER_MODE=true node dist/main.js` | none. **Required in production**, otherwise no emails or imports |
| Storefront | `next start` | roopelle.com |
| Admin | `next start` | admin.roopelle.com |

With `STORAGE_DRIVER=local`, API and worker must share the upload directory (a volume). With more than one API server use `STORAGE_DRIVER=s3` and set `S3_BUCKET`, `S3_REGION`, keys (or a server role) and, for other providers, `S3_ENDPOINT`. Keep the bucket private. Switching drivers does not move existing files: copy the upload directory into the bucket, keeping its paths. Not yet run against a real bucket, so upload and view one image before relying on it.

## Steps
1. Set production variables (`apps/*/.env.example`): `NODE_ENV=production`, `COOKIE_SECURE=true`, `ALLOWED_ORIGINS` (both sites), `STOREFRONT_URL`, `PUBLIC_API_URL`, `MAIL_DRIVER=smtp`, `SMTP_URL`, `TRUST_PROXY`, a random `REVALIDATE_SECRET` (API and storefront).
2. `API_INTERNAL_URL` and `NEXT_PUBLIC_SITE_URL` are read when the Next.js apps are **built**.
3. `npx prisma migrate deploy` (the migration `checkout_packaging` makes the order email optional), then `pnpm seed` once with `SEED_ADMIN_*`; remove those variables afterwards.
4. Proxy `/api/v1/payments/*` on the public host to the API for SSLCommerz callbacks.
5. Check `/api/v1/health`, place a COD order, receive the email, cancel it.
6. Import products, create the pages `about-us`, `shipping-delivery`, `refund-returns`, `privacy-policy`, `terms-and-conditions`.

## Moving from WooCommerce
Product, category and brand paths match the current site without the trailing slash (Next.js redirects). `/refund_returns` became `/refund-returns` and needs a redirect. Customers and past orders are not migrated.

## Backups
Daily `pg_dump` plus the upload directory (or bucket versioning); test a restore before launch.
