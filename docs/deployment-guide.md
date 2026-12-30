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

### Supabase
- Use the **session pooler** (port 5432), not the transaction pooler (6543). Connection string format: `apps/backend/.env.example`. The certificate is `apps/backend/certs/supabase-ca-2021.crt`; its path is relative to `apps/backend`, so start processes there.
- `DATABASE_POOL_MAX` of API and worker together must stay below the project's pool size (usually 15), for example 7 each.
- The migration `lock_down_public_api` enables row level security and removes the Data API roles' (`anon`, `authenticated`) access. Keep it that way: the shop never uses the Data API.
- Apply schema changes with `prisma migrate deploy`. Create them with `prisma migrate dev` against a local database only, because it can offer to reset the database it is connected to.

## Upgrading a populated shop

Stop API and worker writes, take a restorable database backup and rehearse on a copy. Apply the migrations in timestamp order. `20261214055900_capture_checkout_reservations` must run **before** `stock_batches` drops `InventoryMovement`. It applies receipts and cancellations through the closing inventory balance, allocating any remaining backorder deficit to the newest outstanding checkout deductions first. The forward migration pairs covered units with opening stock without changing on-hand, assigns missing Confirmed and Packed invoice numbers and advances the counter.

If `stock_batches` already dropped the table, **do not deploy over outstanding legacy orders without reconciliation**. Restore the pre-upgrade backup offline, run the capture SQL there, reconcile `_LegacyCheckoutReservation` against current orders and movements, and copy the reviewed table to the target before `migrate deploy`. Without the old evidence, reconcile physically; order quantities alone cannot distinguish backorders or untracked goods.

The partial-delivery migration corrects the sale, COD payment and customer spending once for booked Pathao orders with a complete, valid split and no `outcomeTotal`. Check unresolved partials against returns and receipts; all-kept or all-returned orders need an outcome correction. Previously posted payouts and refunds are not rewritten.

Before resuming writes, compare per-variant balances, check invoice/barcode continuity and confirm then cancel a reserved last unit on the rehearsal copy. If reconciliation fails, keep writes stopped and restore the database and application together.

## Steps
1. Set production variables (`apps/*/.env.example`): `NODE_ENV=production`, `COOKIE_SECURE=true`, `ALLOWED_ORIGINS` (both sites), `STOREFRONT_URL`, `PUBLIC_API_URL`, `MAIL_DRIVER=smtp`, `SMTP_URL`, `TRUST_PROXY`, a random `REVALIDATE_SECRET` (API and storefront).
2. `API_INTERNAL_URL` and `NEXT_PUBLIC_SITE_URL` are read when the Next.js apps are **built**.
3. `npx prisma migrate deploy` (the migration `checkout_packaging` makes the order email optional; `product_returns` adds the optional per-product returns text), then `pnpm seed` once with `SEED_ADMIN_*`; remove those variables afterwards.
4. Proxy `/api/v1/payments/*` on the public host to the API for SSLCommerz and PayStation callbacks. For PayStation set `PAYSTATION_MERCHANT_ID`, `PAYSTATION_PASSWORD` and `PAYSTATION_SANDBOX=false`, and ask PayStation to register `<PUBLIC_API_URL>/api/v1/payments/paystation/ipn` as the merchant IPN URL. The worker must run: it checks open payments every 5 minutes, so an order is still marked paid when the customer closes the browser. PayStation reports no fee, so enter its fee yourself in the wallet or as an expense.
5. Check `/api/v1/health`, place a COD order, receive the email, cancel it.
6. Import products, create the pages `about-us`, `shipping-delivery`, `refund-returns`, `privacy-policy`, `terms-and-conditions`.

## Editing products on the storefront
Staff with `product.edit` see an **Edit mode** switch and edit buttons on product pages (title, price, brand, variations, images, description, returns). Everyone else gets the normal page with none of it, and the editor's code is never sent to them. Every change goes through the admin API (`PATCH /api/v1/admin/products/:id`, image uploads, settings), which checks permissions again; returns text for every product also needs `settings.write`, stock changes `inventory.write`.

- **Sign-in.** The session cookie belongs to the host that set it. On localhost both apps share it, so signing in to the admin is enough. In production (`admin.roopelle.com` and `roopelle.com`) set `COOKIE_DOMAIN=roopelle.com` on the API so one sign-in covers both; otherwise staff sign in on the storefront's My account page. Both sites must be in `ALLOWED_ORIGINS`.
- **Returns text.** A product's own returns text overrides the store's (`store.returnWindow`, `store.returnRules`); clearing it brings the store's back.
- Optional `NEXT_PUBLIC_ADMIN_URL` (storefront build) adds an **Open in admin** link.

## Moving from WooCommerce
Product, category and brand paths match the current site without the trailing slash (Next.js redirects). `/refund_returns` became `/refund-returns` and needs a redirect. Customers and past orders are not migrated.

## Backups
Daily `pg_dump` plus the upload directory (or bucket versioning); test a restore before launch.
