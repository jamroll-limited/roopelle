# Admin upgrade tickets

Each file is one tracer-bullet ticket that cuts through database, API, admin and tests. Read `../02-spec.md` and `GLOSSARY.md` before starting any ticket. Work the **frontier**: any ticket whose blockers are all done. Blockers always have lower numbers.

| # | Phase | Ticket | Blocked by |
|---|---|---|---|
| [01](01-roles-permissions-login-history.md) | 1 | Roles, permission matrix, login history and instant deactivation | — |
| [02](02-sms-log-otp-signin.md) | 1 | SMS log, test driver and customer OTP for registration and password reset | — |
| [03](03-locations-zones-charges.md) | 1 | Police stations, Zones and per-station delivery charge | — |
| [04](04-phone-customers-success-tags.md) | 1 | Phone-unique Customers, guest merge, Success rate and tags | 03 |
| [05](05-brands-mrp-suppliers.md) | 1 | Brand details, variant MRP and Suppliers | 01 |
| [06](06-batch-stock-ledger-fefo.md) | 1 | Batch stock ledger, first-expiry-first-out and stock card | 05 |
| [07](07-purchases-supplier-ledger.md) | 1 | One-page Purchase with quick-add, Supplier ledger and purchase reports | 06 |
| [08](08-order-confirm-reject-log.md) | 1 | Pending orders, Reject and Confirm with stock out, Order log and Target credit | 04, 06 |
| [09](09-cancel-status-migration-tabs.md) | 1 | Cancel before Handover, status migration and order list tabs | 08 |
| [10](10-manual-phone-facebook-orders.md) | 1 | Manual phone and Facebook orders | 08 |
| [11](11-order-sms.md) | 1 | Order SMS for placed, Rejected, Confirmed, Handed over and Delivered | 02, 08, 09 |
| [12](12-product-request-bell.md) | 1 | Product request bell and status workflow | 01 |
| [13](13-storefront-cutover.md) | 1 | Storefront switch-over: Police station checkout, phone sign-in, WooCommerce retired | 03, 04, 08, 11 |
| [14](14-delivery-partners-dm-pages.md) | 2 | Delivery partners, default partner per area and Delivery man phone pages | 01, 03 |
| [15](15-packing-invoice-label.md) | 2 | Packing list, invoice and barcode label, Packed status | 08, 09 |
| [16](16-handover-scan-accept.md) | 2 | Handover by barcode scan and Delivery man acceptance | 11, 14, 15 |
| [17](17-pathao-consignments.md) | 2 | Pathao Consignments, webhooks and Resync | 11, 14, 15 |
| [18](18-delivery-outcome-missing-goods.md) | 2 | Delivery outcome by the Delivery man and Missing goods | 16 |
| [19](19-adjustments-approval.md) | 2 | Adjustments with reasons, photo and approval | 06 |
| [20](20-partner-ledger-cash-receipt.md) | 2 | Partner ledger and Cash receipt paid oldest first | 18 |
| [21](21-pathao-payout-matching.md) | 2 | Pathao payout matching from webhooks and paid-invoice files | 17, 20 |
| [22](22-supplier-payments.md) | 2 | Supplier payments and payable report | 07 |
| [23](23-returns-fit-unfit.md) | 2 | Returns checked fit or Unfit, Unfit list, Write-off and Supplier return | 07, 17, 18, 19 |
| [24](24-advance-refund-records.md) | 2 | Advances and Refund records | 08, 17, 20 |
| [25](25-dashboard-alerts.md) | 3 | Dashboard figures and alerts | 06, 08, 16, 20, 21, 23 |
| [26](26-monthly-targets.md) | 3 | Monthly Targets and progress | 08, 23, 25 |
| [27](27-drop-customer-batches.md) | 3 | Drop-customer batches, Call outcomes and Recovered credit | 04, 08 |
| [28](28-expenses-net-profit.md) | 3 | Expenses and net profit | 01, 19, 23 |
| [29](29-area-monthly-reports.md) | 3 | Area-wise sales and monthly summaries | 03, 07, 08, 19, 23 |
| [30](30-banner-links-clicks.md) | 3 | Banner link types, popup position and click counts | — |
| [31](31-purchase-plan.md) | 3 | Purchase plan from low stock and Product requests | 07, 12 |
| [32](32-sms-campaign.md) | 3 | SMS campaigns to filtered Customers | 02, 04 |
| [33](33-return-reports-reasons-late-counts.md) | 3 | Return report filters and CSV, return reasons, late returns in Customer counts | 04, 23 |
| [34](34-barcode-purchase-save-handover-warning.md) | 3 | Variant barcode, stay on New purchase after save, Handover partner warning | 05, 07, 16 |
| [35](35-dashboard-day-cards-month-summary.md) | 3 | Dashboard day cards and Current month summary | 07, 09, 25 |
| [36](36-order-amount-discounts.md) | 3 | Automatic discounts by order amount | 13 |
| [37](37-customer-list.md) | 3 | Customer list and rates | 04, 33 |
| [38](38-employee-profile.md) | 3 | Employee records and account profile | 01 |
| [39](39-merchandise-sales.md) | 3 | Category and brand sales | 23, 29 |
| [40](40-confirm-destination.md) | 3 | Correct the destination at Confirm | 03, 08, 14 |
| [41](41-delivery-outcomes.md) | 3 | Require delivery outcomes | 18 |
| [42](42-mobile-banners.md) | 3 | Mobile banner artwork | 30 |
| [43](43-supplier-return-detail.md) | 3 | Supplier return details | 07, 23 |
| [44](44-cancellations.md) | 3 | Cancellation report | 09 |
| [45](45-handover-report.md) | 3 | Delivery man handover report | 16, 18, 24 |
| [46](46-pathao-shipments.md) | 3 | Pathao shipments by delivery day | 17, 21, 23 |
| [47](47-order-list.md) | 3 | Order list filters and totals | 03, 04, 09 |
| [48](48-purchase-issues.md) | 3 | Purchase issues and one-off buying | 07, 34 |
| [49](49-dashboard-refresh.md) | 3 | Dashboard Refresh | 35 |

## Frontier waves

Tickets in the same wave can run in parallel once the waves before them are done.

1. 01, 02, 03, 30
2. 04, 05, 12, 14
3. 06, 32
4. 07, 08, 19
5. 09, 10, 22, 27, 31
6. 11, 15
7. 13, 16, 17
8. 18
9. 20, 23
10. 21, 24, 28, 29
11. 25
12. 26
13. 33, 34, 35, 36
14. 37–49 (independent rules; coordinate edits to shared forms and fixtures)

Phase 1 ends at 13 (storefront switch-over, WooCommerce retired). Ticket 30 has no blockers and can be picked up at any time.

## Needed from outside

Research for the plan is in `../research/` (Pathao API, live roopelle.com and redirects, Bangladesh locations).

- 17, 21: Pathao production credentials, store ID, and a webhook secret typed into the Pathao panel (the env var names are in ticket 17).
- 21: one real Pathao paid-invoice file with personal data removed; its format is not public.
- 13: owner decisions on the return window, free delivery over Tk 2,000, blog posts, moving email accounts to phone sign-in, CMS pages and tracking.
- 03: owner decision on which Police stations the Tk 70 "Inside Dhaka" Zone covers; a local check of 29 city Police station names; an Admin adds missing stations such as Fatullah, Siddhirganj and Ashulia.
- 32: an approved Muthofun promotional sender.
- Every ticket: PostgreSQL and Redis to run the backend suite (Docker works; import tests are slow on WSL port forwarding).
