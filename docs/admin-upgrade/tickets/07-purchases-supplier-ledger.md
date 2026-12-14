# 07: One-page Purchase with quick-add, Supplier ledger and purchase reports

**What to build:** Store enters a whole supplier invoice on one page that never reloads. Each row searches a product variant and takes quantity, unit cost, Batch number and optional expiry date. If the Supplier, Brand, category or product does not exist, a small pop-up creates it and drops it straight into the form. Saving the Purchase creates its Batches and Stock movements, posts the total to the Supplier ledger and, if an amount was paid now, a linked Supplier payment, all in one transaction. Go-live stock is entered the same way against the "Opening stock" Supplier. Purchase reports show purchases by Supplier, product and period, with export.

**Blocked by:** 06

**Status:** done

- [x] A Purchase with several lines saves in one transaction: on-hand rises by each quantity, each line creates a Batch with its cost and expiry, and nothing is saved if any line fails
- [x] Quick-add for Supplier, Brand, category and product returns the new record and the page uses it without reloading or losing entered rows
- [x] The Supplier ledger shows the Purchase as a debit and the paid-now amount as a payment; balance to pay equals total minus paid
- [x] A draft in progress survives an accidental page refresh
- [x] A Purchase against "Opening stock" creates Batches without adding to any amount owed
- [x] Purchase reports by Supplier, product and date range match the sum of saved Purchases and export to CSV
- [x] Saved Purchases cannot be edited; a correction is made through an Adjustment or a Supplier return

## Comments

- Added: `Purchase`, `PurchaseLine` and `SupplierPayment` (`prisma/purchases.prisma`, `Supplier` and `StockBatch` relations). Each line becomes a Batch through `StockService.receive`; paid-now writes one `SupplierPayment` with the Purchase's id. Nothing is stored for the amount owed: the Supplier ledger adds opening balance, Purchase totals and payments.
- API: `POST/GET /admin/purchases`, `GET /admin/purchases/variants`, `GET /admin/purchases/:id` (`purchase.manage` to save, `purchase.view` to read), `GET /admin/reports/purchases` and `/export.csv` (`report.view`, exports audited). There is no edit or delete route for a saved Purchase.
- Admin: pages `/purchases`, `/purchases/new`, `/purchases/[id]`, `/purchase-reports` and a Purchases entry in the nav. The form keeps its draft in `localStorage` (cleared on save, with a "restored" banner after a refresh). Quick-add dialogs create a Supplier, Brand, category or product and put it into the form without touching the rows already typed. The Supplier detail page now shows the ledger with each Purchase linked to its page.
- "Opening stock" is the built-in Supplier: buying from it adds Batches but never an amount owed, and paid-now against it is rejected.
- Not in this ticket: paying a Supplier outside a Purchase and Supplier returns (their rows would be `SupplierPayment` without a Purchase), and Adjustments (ticket 19).
- Migration `20261214070000_purchases` adds the three tables, the `SupplierPaymentMethod` enum and the `PURCHASE` stock movement kind. It moves no data. No permission keys were added: `purchase.view`, `purchase.manage` and `report.view` already existed.
