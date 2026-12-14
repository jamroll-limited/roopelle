# Switch-over runbook: roopelle.com from WooCommerce to the new shop

Ticket 13. Read it top to bottom before the day. Steps 1 to 4 are done on staging and can be repeated as often as needed; DNS is not touched until the checklist in step 4 passes. Facts about the live site are in `research/live-roopelle-site.md`.

What moves across: the catalogue (products, variations, images, categories, brands) and opening stock. What does not: WooCommerce customers, past orders, coupons, reviews. The new shop starts with no orders and no Customers; a Customer is created by their first order or registration, identified by phone.

## Open decisions for the owner (needed before DNS moves)

Nothing below is decided in the code. Until the owner answers, the current behaviour is the one in the right-hand column.

| # | Decision | Current behaviour |
|---|---|---|
| 1 | Return window: the live policy says 3 days, the new default text says 45 days | The new default text (45 days). Edit the `refund-returns` page or a Product's returns text once decided |
| 2 | Is "free delivery over Tk 2,000" a real rule? | The seed gives both Zones a free-delivery amount of Tk 2,000, so the rule is on. If it is not real, clear "Free for orders over" on both Zones in Admin → Setup → Locations → Zones (a checkout then always pays the Zone's charge) |
| 3 | Keep or drop the 6 blog posts | Not migrated; their addresses will show the 404 page |
| 4 | How email-only live accounts move to phone sign-in | Not migrated. A returning Customer registers once with their phone and an SMS code |
| 5 | Which CMS pages must exist: about, shipping, terms, privacy, refund, FAQ | The footer links to `/faq`, which is 404 on the live site too. Create every page the owner wants in Admin before DNS moves |
| 6 | Tracking: the live site has the Google tag, the Meta pixel and Clarity; the new site has none | None installed. The Content Security Policy only allows scripts from the shop's own host, so adding a tag is a code change, not a setting |

## 1. Staging with the real catalogue

1. Deploy as in `docs/deployment-guide.md` to a staging host with its own database. `API_INTERNAL_URL` and `NEXT_PUBLIC_SITE_URL` are read at build time.
2. `npx prisma migrate deploy` (this includes `20261214130000_redirects`), then `pnpm seed` once.
3. Import the catalogue: Admin → Product migration with `docs/wc-product-export-30-11-2026-1796055817345.csv` (see `docs/woocommerce-product-migration.md`). Set the storage driver first.
4. Enter opening stock as Opening stock Purchases (Admin → Purchases, Supplier "Opening stock", no payment). There is no other way to put stock on a shelf: stock only changes through movements.
5. Check the Zones and charges: Tk 70 inside Dhaka and Tk 130 outside (ticket 03), and that every Police station that should ship is active.
6. Load the redirects, from the import's own report:
   ```
   curl -b <admin session> -o report.csv https://<staging-api>/api/v1/admin/imports/<id>/report.csv
   pnpm --filter @roopelle/backend exec tsx src/scripts/load-redirects.ts report.csv docs/admin-upgrade/research/data/woocommerce-redirects.csv --dry-run
   ```
   The dry run prints how many redirects it would load (about 206: 200 products, 1 category, 5 brands) and every address it could not match, with the reason. Run it again without `--dry-run` to load them. The same can be done in the browser or with `POST /admin/redirects/import` (multipart fields `report` and `woocommerce`). It is safe to repeat. Rows are built from the report (old product id to new page), never from the research CSV's predicted `new_path`.
   - Expected unmatched: the one product with no public page, the one category with no equivalent. Anything else is read and fixed by hand (add the row, or fix the catalogue) before DNS.

## 2. Checks that need no one to click

Run on staging and keep the output in the ticket:

- `curl -sI https://<staging>/product/<an old slug>/` answers `301` to the new page, and the same for the category and the 5 brands.
- The 24 Bangla percent-encoded product addresses (rows of the research CSV whose `old_url` contains `%`) each answer `301`.
- `curl -sI "https://<staging>/?s=tulsi&post_type=product"` answers `301` to `/search?q=tulsi`.
- `/product-tag/anything`, `/roopelle-checkout/`, `/sss/`, `/refund_returns/`, `/sitemap_index.xml`, `/wp-sitemap.xml` and `/product-sitemap2.xml` answer `301`.
- `/robots.txt` and `/sitemap.xml` answer 200 and use the canonical domain.

## 3. Checklist by hand (the ticket's dry run)

All on staging, on a phone-sized window and a desktop one. Each line passes or the switch waits.

1. Place: add a product, open checkout, choose division, district and Police station, see the delivery charge change with the station, pay on delivery. The order is Pending, no stock is taken, and the order placed SMS arrives (or is in the SMS log with the sent result).
2. Confirm: in Admin → Orders, confirm the order. It gets an invoice number and stock is taken from a Batch.
3. Cancel: cancel another order. Its stock, if any was taken, returns.
4. Sign in: register with a phone and the SMS code, sign out, sign in with phone and password.
5. Reset: "Forgot password" with the phone, enter the SMS code, set a new password, sign in with it.
6. Checkout without a Police station is refused with a message on that field.
7. The catalogue count in Admin equals the import report's, and a product with a variation shows its price range.

## 4. Before DNS

- Lower the DNS TTL of `roopelle.com` and `www` to 300 seconds at least 24 hours ahead (note the old values).
- Take a full backup of the WooCommerce database and uploads and store it away from the old host. This is what the rollback uses.
- Final catalogue sync: the product export is from 2026-11-30. If products, prices or stock changed on WooCommerce since, export again and import it, or change them in Admin, then re-run step 1.6 (the redirect rows depend on the import report).
- Production variables as in the deployment guide (`COOKIE_SECURE=true`, `ALLOWED_ORIGINS`, `STOREFRONT_URL`, `REVALIDATE_SECRET`, SMS provider keys).
- Open decisions above are answered and acted on.

## 5. The switch

1. Put WooCommerce in **read-only** first: disable checkout and the cart (maintenance mode with the shop browsable, or "catalog mode"), and remove the payment gateways, so no order lands on the old site while DNS spreads. Do not delete anything. Note the time.
2. Do a last check of staging's checklist against production (steps 2 and 3), placing one real test order and cancelling it.
3. Move DNS (`roopelle.com`, `www`, and the API host if separate) to the new servers.
4. After it spreads: repeat step 2's redirect checks against `https://roopelle.com`. Check an order SMS arrives.
5. Search Console: add the new `https://roopelle.com/sitemap.xml`, remove the old `sitemap_index.xml`, and request indexing of the home page. The old sitemap addresses redirect to the new one, so a stale submission still resolves.
6. Watch for 24 hours: orders arriving in Admin, SMS results, API errors, and 404s in the access log for old addresses that were not redirected (add them as rows with `source = manual`).
7. Keep WooCommerce read-only and reachable on a private address for at least 30 days, then archive it.

## 6. Rollback

Use it when orders cannot be taken on the new shop and it cannot be fixed within the hour.

1. Point DNS back to the WooCommerce host (the old values were noted in step 4). With a 300 second TTL this takes about five minutes to spread.
2. Turn WooCommerce back to normal: re-enable the cart, checkout and payment gateways, and leave maintenance mode. If the site was damaged in any way, restore the step 4 backup.
3. Orders taken on the new shop while it was live are not in WooCommerce. Download them with the orders export (`GET /admin/orders/export.csv`, filtered by date, up to 10,000 orders) and enter the ones still open into WooCommerce by hand, or phone the Customers. Do this before the new shop is turned off.
4. Leave the new shop running on staging's address for the fix. Do not delete its database: the orders in it are the record.
5. Know the cost: the 301 redirects for the ~206 changed addresses are permanent, so browsers that saw them keep going to the new address and get a 404 from WooCommerce until the cache clears. This is why the checklist is done first and why a rollback has to be decided early.

## What is checked by tests, and what is not

Covered by the backend tests (run against a real database): checkout requires an active Police station of the chosen district and makes a Pending order with no stock movement; phone sign-in, OTP register and reset; the redirect lookup, normalisation, the 24 Bangla addresses, the import and its permission. The storefront proxy and the fixed rules in `next.config.ts` are checked by hand in step 2, and the browser specs under `e2e/` were updated for the required station but have to be run against staging. Not covered by anything automated: the staging dry run, DNS, WooCommerce read-only, the SMS provider's real delivery, and the tracking tags.
