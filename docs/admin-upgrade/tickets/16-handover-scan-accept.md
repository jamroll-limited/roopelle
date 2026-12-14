# 16: Handover by barcode scan and Delivery man acceptance

**What to build:** Store opens a Handover for one in-house Delivery man and Delivery date and scans each parcel's barcode into it. Only Packed orders can be scanned, an order can be in one open Handover only, and the screen shows scanned count and cash to collect. The Delivery man sees the Handover on his phone and accepts it, or flags a parcel he did not receive, which goes back to Packed. Acceptance moves the accepted orders to Handed over and sends the Handed over SMS with his name and phone. A Manager sees Handovers not yet accepted.

**Blocked by:** 11, 14, 15

**Status:** done

- [x] Scanning a Packed order's barcode adds it; scanning an unknown, non-Packed or already-handed-over order shows a clear error and adds nothing (Playwright scan check)
- [x] The Handover shows scanned count and total cash to collect
- [x] The Delivery man can accept the whole Handover or flag individual parcels from his phone; flagged parcels return to Packed with an Order log row
- [x] Acceptance moves accepted orders to Handed over, records who and when, and sends one Handed over SMS per order with the Delivery man's name and phone
- [x] A Manager list shows Handovers not accepted, with their age
- [x] A Delivery man cannot see or accept another Delivery man's Handover

## Comments

- Store opens a Handover for an active in-house Delivery man and a Delivery date (`/handovers`, `/handovers/:id`), scans invoice numbers (the label barcode value; a scanner types it and Enter) and can take a mis-scan back or cancel the Handover while it is open. Scanning moves nothing: orders stay Packed until the Delivery man accepts.
- "Flagged parcels return to Packed": a flagged parcel never leaves Packed, since the order only moves on acceptance. It stays on the Handover as a record, is freed to be scanned into another Handover, and gets an Order log row (`handover`, scanned to flagged, with the reason). A parcel whose order was Cancelled between scan and accept is set aside the same way, without a log row.
- The Manager list is the default view of `/handovers` (not accepted yet, oldest first, with age); it needs `handover.manage`, held by Admin, Manager and the Store Role. The Delivery man's page `/my-handovers` shows only his own Handovers; another's is 404.
- Cash to collect is the order total of each unflagged parcel not already Paid, less its verified Advances (ticket 24, `cashToCollect` in `packing.service.ts`).
- Handed over SMS goes out after the acceptance commits, one per moved order, with the Delivery man's name and phone (partner phone, else his Employee phone); the "on its way" email goes with it.
- Checks: `test/handover.test.ts` (10 tests), `e2e/tests/handover.spec.ts` (Store scans at 1280, Delivery man accepts and flags on a 390 phone, no horizontal overflow), `e2e/tests/delivery-man.spec.ts` still passes. Browser screenshots checked at 1280 (Store) and 390 (Store and Delivery man).
