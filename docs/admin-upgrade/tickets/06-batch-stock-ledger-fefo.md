# 06: Batch stock ledger, first-expiry-first-out and stock card

**What to build:** All stock lives in Batches (variant, batch code, optional expiry, unit cost). Every change to stock is a Stock movement on a Batch, posted through one stock ledger, and a variant's on-hand total is a cached sum kept in step with its movements. Stock is never typed by hand: the set-exact control and free adjustments are removed. One allocator takes stock first-expiry-first-out: Batches with an expiry first, soonest first, then undated Batches oldest received first; it reports a shortage rather than going negative. Each variant has a stock card listing every movement, its Batch, reason, reference and running balance. The Brand list gains stock value (on-hand × Batch cost). Existing inventory moves into one opening Batch per variant at zero cost, to be replaced by the physical count entered as Opening stock Purchases.

**Blocked by:** 05

**Status:** done

- [x] Every stock change goes through the stock ledger; no endpoint sets a stock number directly
- [x] A variant's cached on-hand always equals the sum of its movements; a test asserts this after each kind of movement
- [x] The allocator returns Batch allocations in first-expiry-first-out order, including when several Batches are needed, and a shortage when there is not enough
- [x] No movement can make a Batch or variant negative, including under concurrent requests on the same variant
- [x] The stock card shows movements, Batch, expiry, reason, reference and running balance, and its last balance matches on-hand
- [x] The product screens show stock read-only from the ledger; the old set-exact and adjust controls are gone
- [x] The Brand list shows stock value from Batch costs
- [x] Existing inventory quantities migrate into opening Batches without changing on-hand totals

## Comments

- Data moved: migration `20261214060000_stock_batches` turns each variant's `Inventory.quantity` into one undated, zero-cost `OPENING` Batch under the built-in "Opening stock" Supplier (`supplier_opening_stock`), with one `OPENING` movement. On-hand totals are unchanged (tested on a scratch database). `InventoryMovement` is dropped; its history is not carried over.
- Removed: `POST /admin/inventory/adjust`, `GET /admin/inventory/:variantId/movements`, `stockAdjustmentSchema`, the admin Adjust stock dialog and the storefront in-page stock edit. Orders, imports and product creation post through `StockService`.
- Added: `GET /admin/inventory/:variantId/stock-card` (`product.view`), admin page `/stock/[variantId]`, `stockValue` on `GET /admin/brands` (`null` without `product.cost`) and a Stock value column on the Brand list.
- Cancelling an order puts units back into the Batches it took them from. An order placed before this ticket has no Batch record, so a cancel returns its units to the variant's opening Batch.
- The `adjustment.approve` permission is untouched; Adjustments and their approval come with ticket 19. Purchases (07) will add Batches with real cost and expiry.
