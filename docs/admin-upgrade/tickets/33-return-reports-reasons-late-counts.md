# 33: Return report filters and CSV, return reasons, and late returns in Customer counts

**What to build:** Store filters the Returns list by Delivery partner, received date range, product or variant, late, and status, and downloads the filtered list as CSV for the delivery company. Every Return taken in has a reason chosen from a list Admin edits in App settings. A late Return (a parcel that came back after the order was Delivered) also corrects the Customer's counts: the returned value comes off Total spent, and an order that keeps nothing moves from delivered to returned in the Customer's Success rate.

**Blocked by:** 04, 23

**Status:** done

- [x] `GET /admin/returns` filters by `partnerId`, `from`/`to` (received, Bangladesh day), `productId` or `variantId`, `late`, and `status` (all statuses when omitted), combined with the existing filters
- [x] `GET /admin/returns/export.csv` returns the same filtered rows as CSV with the columns Received, Order, Delivery date, Delivery partner, Product, Variant, SKU, Qty, Unit price, Amount, Fit, Unfit, Missing, Late, Reason, Note; it needs `return.check` and is audited as `return.export`
- [x] The admin Returns page has a filter bar for those filters, kept in the URL, and a Download CSV button for the current filters
- [x] Taking in a Return requires a `reason` from the setting list `returns.reasons`; `GET /admin/returns/reasons` lists it; Admin edits the list in App settings; a migration and the seed add the default reasons
- [x] `Return.reason` is stored (null on Returns taken in before this ticket) and shown on the Returns list, the Return detail, the Order log, and the CSV
- [x] Checking a late Return lowers the Customer's Total spent by the fit and unfit value at the line's discounted price, through `CustomersService` only
- [x] When a late Return leaves the order with nothing kept, the Customer's delivered count is reversed and a returned count is recorded, so Success rate = delivered / (delivered + returned + refused) stays right

## Comments

- `status` is an explicit enum `OPEN | CHECKED | ALL` in the list and export queries. `ALL` and an omitted `status` both mean every status; any other value is ignored (same as omitted). The admin page treats no `status` in the URL as the Returns waiting for the check (`OPEN`) and sends `status=ALL` for its All option.
- The partner filter and the CSV Delivery partner column both use `deliveryPartnersOf`, so they name the partner that carried the order. `GET /admin/returns/partners` lists every partner, active or not.
- Filtering by product or variant matches a Return when any of its lines match, and the CSV then lists every line of that Return, one row per line, oldest first. Amount is unit price x Qty received (not the discounted line total). The file has a byte order mark and CRLF lines, and an empty result is the header row alone.
- A late Return check corrects the Customer only when the order has a Customer (guest or no-user orders are skipped). A repeated check is rejected with 409 and counts once. A non-late check changes nothing on the Customer. When nothing is kept the order moves from delivered to returned; a partial delivery keeps its DELIVERED count.
- The Customer correction removes exactly the value the Sold report stops counting for the late Return, and it goes through `CustomersService` only.
- `Return.reason` is nullable (Returns taken in before this ticket have none). The migration `20261214330000_return_reasons` and the seed add the default reasons: Customer refused at the door, Customer not reachable, Wrong or damaged product, Ordered by mistake, Delivery took too long, Other. `GET /admin/returns/reasons` is open to `return.create` or `return.check` because a Delivery man cannot read settings.
- Docs: api-documentation.md (Returns and Customers rows) and database-architecture.md (`## Return reasons and late-return Customer counts`).
- Mobile fix found in the browser check: the open Return card pushed the page to 510px at a 390px width; `min-w-0` on the card fixed it (page width now 390, nothing past the edge).

Checks run:
- `apps/backend/test/return-reports.test.ts` is new. vitest on it plus returns, reports, dashboard, expenses, targets and customers: 7 files, 103 tests passed.
- `eslint --max-warnings 0` on every changed source and test file: clean (re-run on `returns.tsx` after the mobile fix).
- Browser check of `/returns` at 1280 and 390: status, partner, late, date range and product filters each updated the URL and the list; Download CSV saved `returns.csv` with the expected header and rows (header only for an empty filter); the intake form refused an empty reason and recorded one with a reason, which then showed in the order's Returns section and its log.
- Integration check: saved an additional Return reason in App settings, verified it was offered by the intake API, then restored the original list. Checked a refused unit as Unfit and followed the credit from the Supplier ledger. Separate late Returns reverse a Delivered order only after all checks finish and nothing is kept.
