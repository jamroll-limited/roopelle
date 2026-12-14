# 15: Packing list, invoice and barcode label, Packed status

**What to build:** Store sees a packing list of Confirmed orders grouped by Delivery date and Police station, with tomorrow's first. For each order, or a selection, Store prints an invoice and a label carrying a barcode of the invoice number, the Customer, the Police station, the Delivery partner and the cash to collect. Printing moves the order to Packed and writes the Order log. Reprinting is allowed and logged without changing status.

**Blocked by:** 08, 09

**Status:** done

- [x] The packing list shows only Confirmed orders, grouped by Delivery date then Police station, and filters by date
- [x] Printing one or many orders produces invoice and label pages with a scannable barcode of the invoice number (Playwright print check)
- [x] Printing moves each order from Confirmed to Packed with an Order log row; reprinting a Packed order does not change status but is logged
- [x] The label shows the cash to collect (order total less any verified Advance) and the Delivery partner for the Police station

## Comments

- No migration. `pack.manage` is reused for the page, the list and printing; the nav entry "Packing list" sits under Orders.
- Group order: tomorrow, later dates ascending, today and earlier (oldest first, shown as overdue), then orders with no Delivery date. Stations A to Z, "No Police station" last; orders by invoice number.
- Cash to collect: 0 when the order is PAID, otherwise the grand total less verified Advances (ticket 24), never below 0. One rule, `cashToCollect` in `packing.service.ts`; callers load the Advances with `verifiedAdvances` from `orders/advances.ts`.
- Nothing is packed until the Print button on the print page is pressed; the list refreshes when the tab regains focus. Packing sends no email to the customer.
- Only PENDING, CONFIRMED, PACKED, CANCELLED and DELIVERED are used, so ticket 09's renames of the later statuses do not touch this ticket.
- The barcode is Code 128 (set B) drawn as SVG from `apps/admin/src/lib/code128.ts`; checked against jsbarcode's CODE128B on 9 values.
- Browser proof (own stack, 1280 and 390): list, print one, reprint, print many. No horizontal page overflow at either width (scrollWidth minus clientWidth is 0 on every page); the invoice item table and the list table scroll inside their own card at 390. Print-many PDF has 4 pages (2 invoices and 2 labels), one per sheet. `e2e/tests/packing.spec.ts` passed 3 runs in a row.
