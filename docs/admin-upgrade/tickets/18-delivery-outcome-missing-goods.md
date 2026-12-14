# 18: Delivery outcome by the Delivery man and Missing goods

**What to build:** On his phone the Delivery man marks each of his Handed-over orders Delivered, Partial delivery (choosing kept quantities per line) or Returned, entering cash collected. Each outcome writes the Order log, updates the Customer's counts and tag, and sends the Delivered SMS where it applies. Refused items are expected back at the store. If a refused item is not brought back when the Return is checked, Store records it as Missing goods: the stock is written off as Lost and the value at sale price is recorded against the Delivery man for his Partner ledger.

**Blocked by:** 16

**Status:** done

- [x] A Delivery man can set Delivered, Partial delivery or Returned only on his own Handed-over orders
- [x] Partial delivery requires kept quantities per line not above ordered; the order total to collect is recomputed from kept quantities
- [x] Each outcome updates the Customer's counts, Success rate and tag and writes the Order log
- [x] Delivered and Partial delivery send the Delivered SMS once
- [x] Recording Missing goods posts a Lost stock movement on the original Batch and records the sale-price value against the Delivery man
- [x] An outcome cannot be changed after it is set except by a Manager, with a note

## Comments

- Outcome: `POST /admin/me/orders/:id/outcome` (Delivery man, own orders only; another man's order is 404) and `POST /admin/orders/:id/outcome` (`delivery.update`, Admin). Written by `OrdersService.recordOutcomeIn` in one transaction: status move, Order log, kept quantity per line (`OrderItem.keptQuantity`), `Order.outcomeAt`/`outcomeTotal`/`cashCollected`, COD payment, Customer counts and tag. The Delivered SMS (once per order) and email go out after the commit.
- Partial delivery total (`orders/outcome.ts`): kept lines pro rata to the kept quantity, the discount shared by the kept share of the items total, delivery, packaging and tax in full. A paid order collects 0; cash may be short, never over. `cashToCollect` (packing.service.ts) uses `outcomeTotal` once set.
- Missing goods: `POST /admin/orders/:id/missing-goods` (`return.check`) writes a `MissingGoods` row (quantity x sale price against the Delivery partner of the accepted Handover; ticket 20 posts the Partner ledger from it) and a `LOST` Stock movement of quantity 0 on the original Batch(es). Quantity 0 because the goods already left on-hand at the Sale. Ticket 23 (Return check) can call `MissingGoodsService.record`.
- Change: `POST /admin/orders/:id/outcome/change` needs the new permission `order.outcome.change` (Admin, Manager; added by the migration) and a note of 3 or more characters. The Customer's old outcome is taken back and the new one counted. Refused with 400 when it would leave more Missing goods recorded than the line now has refused.
- Admin UI: Delivery man "My orders" at 390px (outcome sheet with kept quantities and cash), the Refused goods card and Record missing goods dialog on the order page, and "Missing goods" for `LOST` on the product stock card.
- Known limit: `PATCH /admin/orders/:id/status` and bulk (`order.edit`) can still move Handed over to Delivered, Partial delivery or Returned without kept quantities or cash (the existing order-cancel-status tests rely on it). Those orders show no outcome data; use the outcome endpoints. Closing that route is a follow-up if wanted.
- Tests: `apps/backend/test/delivery-outcome.test.ts` (14 tests, one or more per checkbox). Docs: api-documentation.md and database-architecture.md.
