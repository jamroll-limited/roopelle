# 29: Area-wise sales and monthly summaries

**What to build:** A Manager sees sales by division, then district, then Police station, next to the previous period of the same length with the change. Monthly summaries cover sales, purchases, stock, returns, adjustments, customers and sales per Brand, with date filters and CSV export.

**Blocked by:** 03, 07, 08, 19, 23

**Status:** done

- [x] Area-wise figures drill down from division to district to Police station and their sums match the level above
- [x] The comparison period is the same length immediately before the chosen one
- [x] Monthly summary figures match the source lists for the same dates
- [x] Every report exports to CSV with the same rows shown on screen

## Comments

- No migration, no new Permission and no index: `report.area` (Order team) and `report.view` already existed. Backend `modules/reports/` (`reports.service.ts`, `reports.controller.ts`), shared types `AreaReportDTO` and `SummaryReportDTO`, admin `components/reports.tsx` with pages `/reports/area` and `/reports/summary`, nav group "Reports". `apps/backend/test/reports.test.ts` covers every checkbox (12 tests).
- Access: Area-wise (and its CSV) opens with `report.area` or `report.view`; the Monthly summary holds purchase and stock cost and needs `report.view` alone. The nav shows "Area-wise" to either Permission and "Monthly summary" to `report.view` only, so an Order team user sees Area-wise alone. Both CSV exports are audited as `report.export`.
- Delivery-day rule: an order belongs to the Bangladesh day its delivery outcome was set (`outcomeAt`; an order moved to Delivered by hand has none, so the day of that status move, and as a last resort the day it was placed). Only Delivered and Partial delivery orders count in Area-wise.
- Sold = what the Customer was charged (`outcomeTotal`, else the order total) minus the value a Late return took back from a Delivered order. Sold value in the Monthly summary equals the Area-wise grand total for the same days.
- Orders with no Police station (and so no District or Division) are one "No Police station" row at Division level, so every level adds up to its total and to the row above; that row has no drill-down.
- Comparison: the same number of days right before `from`, with `change` (sold now minus sold before) and `changePercent` (empty when the previous period sold nothing). Days default to this month so far; malformed days are ignored and `from` after `to` is 400.
- Monthly summary sources: Purchases are the Purchase report's totals; Stock is on hand at the end of the last day plus movements in and out per kind, at Batch cost; Returns are checked Returns (fit and unfit at Batch cost, missing at sale price, not counting Late returns) and goods sent back to Suppliers; Adjustments are the applied loss at Batch cost per reason, as in the Adjustment report; Sales per Brand uses the kept lines of the orders delivered in the days (a line with no kept quantity counts in full) and "No Brand" for products without one.
- Customers: new = the Customer's first order of all time was placed in the days; returning = ordered in the days and before them. Guests are told apart by phone number; staff accounts are left out.
- Browser-checked (headless Chromium against a throwaway backend and DB seeded with March 2021 orders, days 2021-03-10 to 2021-03-19): at 1280 wide, signed in as the Admin, Area-wise showed the division rows (Div A 4 orders, ৳6,070.00; Div B 1, ৳3,000.00; No Police station 1, ৳2,000.00; total 6, ৳11,070.00 against 2, ৳2,140.00 before) and clicking Div A, then District 1, drilled to districts and Police stations whose totals equal the row above, with working breadcrumbs. "Export CSV" at Police station level downloaded `area-wise-station.csv` with the same rows and totals as the screen; the Monthly summary rendered all seven sections for the same days and its CSV downloaded as `monthly-summary-2021-03-10-to-2021-03-19.csv`. At 390 wide neither page scrolls sideways (document width 390 on both); the Area-wise table scrolls inside its own wrapper and the summary tables fit (checked by measurement, and by screenshot for Area-wise only). A user with only the Order team role (created with `POST /admin/staff` from the Admin session, not through the Staff screen) saw "Area-wise" alone under Reports, got the figures on `/reports/area`, and "You do not have permission to see reports." on `/reports/summary` (the API answered 200 for area and 403 for summary). Not opened in the browser: the Division and District level CSV downloads (same export code as the Police station one; the CSV routes and their access are covered by `reports.test.ts`) and the Order team user at 390.
