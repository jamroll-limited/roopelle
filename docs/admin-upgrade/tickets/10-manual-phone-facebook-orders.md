# 10: Manual phone and Facebook orders

**What to build:** The order team enters orders taken by phone or Facebook. They search a Customer by phone or create one on the spot (name, phone, Police station, address), add variants with live stock and price, set discount and delivery charge (prefilled from the Police station), choose the source (phone or Facebook) and save. The order enters Pending like any other, credited to its creator for Targets, and can be confirmed in the same step if the Employee holds the Confirm Permission.

**Blocked by:** 08

**Status:** done

- [x] Searching a known phone fills in the Customer and their saved addresses; an unknown phone creates a Customer
- [x] The delivery charge prefills from the chosen Police station and can be changed
- [x] The saved order records its source (phone or Facebook) and creating Employee and appears in Pending
- [x] "Save and confirm" runs the same Confirm rules as ticket 08, including the stock check
- [x] An Employee without the create-order Permission cannot open the form or call the endpoint

## Comments
- Backend: `Order.source` (`OrderSource`: WEBSITE, PHONE, FACEBOOK; default WEBSITE; migration `20261214100000_order_source`). `OrdersService.createManual` shares `countPlaced` with checkout, so Customer counts, Pending status and "no stock taken" are the same path. `confirm: true` calls `OrdersService.confirm` in the same request; when it refuses, the order stays Pending and the 409 body carries `short` and `saved`.
- Endpoints (all `order.create`, declared before `orders/:id`): `GET orders/customer-lookup`, `GET orders/variants`, `GET orders/delivery-charge`, `POST orders/manual`. `confirm: true` also needs `order.confirm`; without it the request is a 403 before anything is created.
- Admin: `/orders/new` (`ManualOrderForm`), nav entry "New order" under Orders gated by `order.create`, "Save and confirm" shown only with `order.confirm`. Orders list and detail show the source. `RequestError` now carries the whole response `body` so the form can read `saved` and `short`.
- Tests: `apps/backend/test/manual-orders.test.ts` (8 tests) plus order-confirm, shop and customers: 74 passed.
