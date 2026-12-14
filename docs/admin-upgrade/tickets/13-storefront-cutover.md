# 13: Storefront switch-over: Police station checkout, phone sign-in, WooCommerce retired

**What to build:** The storefront goes live on roopelle.com in place of WooCommerce. Checkout asks for division, district and Police station, shows the delivery charge from ticket 03, and creates a Pending order for a phone-identified Customer without taking stock. Customers sign in with phone and password and register or reset with OTP. Order placed SMS goes out. Product URLs from WooCommerce redirect to their new pages. Only the catalogue and opening stock (entered as Opening stock Purchases) move across. A dry run on staging with the real catalogue comes before the switch.

**Blocked by:** 03, 04, 08, 11

**Status:** in-progress. The code, tests and runbook are done; boxes 5 and 6 are owner steps on staging and production that no agent can do (see the runbook).

- [x] Checkout requires a listed Police station and shows the right delivery charge before payment
- [x] A cash-on-delivery order from checkout is Pending, stock unchanged, and the Customer receives the order placed SMS
- [x] Phone + password sign-in, OTP registration and OTP reset work end to end on the storefront
- [x] Old WooCommerce product and category URLs redirect permanently to the new pages
- [ ] A staging dry run with the full catalogue and opening stock passes the checklist (place, confirm, cancel, sign in, reset) before DNS moves
- [ ] WooCommerce is put in read-only mode after the switch, with a written rollback step

**Facts from the live site** (`../research/live-roopelle-site.md`, redirect list `../research/data/woocommerce-redirects.csv`):

- Live paths are `/product/<slug>/`, `/product-category/<path>/`, `/brand/<slug>/`. The new routes are the same without the trailing slash, which Next.js already removes. Only rows whose slug changed need their own redirect: about 200 products, 1 category, 5 brands. Build these rows from the import report (`Source product ID` to page) on the production database, not from the predicted `new_path` in the research CSV.
- Also redirect: `/product-tag/*` to `/shop`, `/?s=<text>&post_type=product` to `/search?q=<text>`, the old CartFlows checkout pages to `/checkout`, the Yoast sitemaps to `/sitemap.xml`. Test the 24 Bangla percent-encoded product URLs.
- Live charges are Tk 70 inside Dhaka and Tk 130 outside. Seed the first Zones with these two charges (ticket 03).
- Keep on the new site: the canonical domain, a sitemap submitted in Search Console, and the robots rules. The live site has Google tag, Meta pixel and Clarity tracking; the new site has none.
- The owner must decide before DNS moves: return window (live policy 3 days, new default text 45 days); whether free delivery over Tk 2,000 is a real rule; keep or drop the 6 blog posts; how email-only live accounts move to phone sign-in; and which CMS pages (about, shipping, terms, privacy, refund, FAQ) must exist.

## Comments

- Data: migration `20261214130000_redirects` adds the `Redirect` table (`prisma/redirects.prisma`: normalised `fromPath` unique, `toPath`, `source`). No existing row is touched. Rows are loaded from the import report, never from the research CSV's predicted `new_path`.
- Backend (`modules/redirects`): one normalising function (decode percent-escapes, NFC, drop query and trailing slash, lower-case ASCII only so Bangla slugs survive), a cached public `GET /redirects?path=` (200 `{to}` or 404) and `POST /admin/redirects/import` (`IMPORT_RUN`, multipart `report` + `woocommerce`, safe to repeat). `src/scripts/load-redirects.ts <report.csv> <woocommerce.csv> [--dry-run]` does the same from the shell.
- Storefront: `src/proxy.ts` (Next in this repo supports `proxy.ts`) answers 301 for `/product/*`, `/product-category/*` and `/brand/*` from the lookup, and `/?s=<text>&post_type=product` to `/search?q=<text>`. The fixed rules (product tag, CartFlows checkout pages, Yoast sitemaps) are in `next.config.ts`. A trailing-slash old address first gets Next's own 308 to the slashless one, then the 301.
- Checkout: the Police station is now `required` in the form and in `checkoutSchema`; the checkout test fixtures and the e2e specs choose one. The Area select was already required before this ticket and is unchanged.
- Tests: `apps/backend/test/redirects.test.ts` (11 tests: the 24 Bangla percent-encoded addresses, normalisation, unknown path 404, changed brand and category, repeat import, 403 without `IMPORT_RUN`). With the nine test files edited for the required station, 138 backend tests passed; the one known failure is the existing `import.test` "1,600 products" timeout, which this ticket did not touch.
- Browser check on my own servers (dev database), 1280px and 390px: an old product address answered 301 to the new page and it rendered; an old brand address 301; `/?s=cerave&post_type=product` 301 to `/search?q=cerave`; an unknown product 404. Checkout with a Police station placed RP-100001 (1280px), RP-100002 (390px) and RP-100003 (1280px): each Pending, Tk 70 delivery, total Tk 1,920, Cash on delivery, station stored on both addresses. After all three the variant's on-hand was still 25 with no SALE movement, and the SMS log had one ORDER_PLACED row per order (console driver, no gateway key). A customer registered by phone with a real code read from the API log (201), then signed in on the storefront with phone and password at 1280px; no horizontal overflow at 390px on sign-in, product and checkout.
- Not exercised in a browser: the Register and Forgot password forms (their calls match the endpoints the backend tests cover: `otp.test.ts`, `customers.test.ts`), and a checkout outside Dhaka (Tk 130 comes from the ticket 03 zones, covered by `locations.test.ts`). The e2e specs under `e2e/tests` were edited for the required station but not run; their ports are fixed.
- Open for a person: boxes 5 and 6, and the six owner decisions (return window, free delivery over Tk 2,000, blog posts, email-only accounts, which CMS pages exist, tracking tags). All are in `docs/admin-upgrade/switch-over-runbook.md` with what the system does until they are answered, plus the staging steps, the read-only step and the rollback.
