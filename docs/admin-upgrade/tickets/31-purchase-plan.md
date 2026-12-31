# 31: Purchase plan from low stock and Product requests

**What to build:** Store sees a Purchase plan built from variants at or below their alert level and from open Product requests, with suggested quantity. Store edits lines, adds items, and moves chosen lines into a new Purchase when buying; the Product requests behind them move on with a note.

**Blocked by:** 07, 12

**Status:** done, then removed on 2026-12-31 (database table kept)

- [x] The plan lists every variant at or below its alert level and every open Product request
- [x] Lines can be edited, removed and added by hand
- [x] Moving lines into a Purchase pre-fills the Purchase page from ticket 07 without saving it
- [x] Saving that Purchase marks the plan lines done and moves the linked Product requests on with a note

## Comments
- Alert level is `Inventory.lowStockThreshold` (default 5), the same rule the Low stock page uses; the query now lives in `StockService.lowStock` and both use it. Suggested quantity is `max(1, 2 × alert level − on hand)`, a Product request line starts at 1.
- The plan is a table (`PurchasePlanLine`, migration `20261214310000_purchase_plan`) filled by `GET /admin/purchase-plan`: stale automatic lines whose reason is gone are deleted, missing ones are created. No separate refresh route. Removing an automatic line keeps it off while its reason lasts and forgets it once the variant is above its alert level or the request is closed.
- A Product request line has no variant until Store gives it one (PATCH `variantId`), because a Purchase buys a variant. Such a line cannot be chosen until then.
- Moving into a Purchase writes the chosen lines into the existing unsaved draft (`localStorage` key `admin:purchase-draft`, the ticket 07 form's own draft) and opens `/purchases/new`; asks first when an unsaved draft is there. Each draft line carries its `planLineId`, so removing a row in the form leaves that plan line open, and saving sends `planLineIds`.
- Saving with `planLineIds` marks those lines `DONE` with the Purchase and moves each linked request that is New or In progress to Resolved with the note "Bought in PU-n", all in the one transaction. A line already bought, removed, unassigned or tied to a variant missing from the invoice fails the whole save with 400 on `planLineIds`. A Closed or Resolved request is not touched.
