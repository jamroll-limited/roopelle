# 09: Cancel before Handover, status migration and order list tabs

**What to build:** A Confirmed or Packed order can be Cancelled with a reason from the settings list, which returns its stock to the same Batches it came from. Once an order is Handed over it cannot be Cancelled. Existing orders are mapped from the old statuses to the new ones in one migration and the old status values are removed from code and data. Prepaid online orders waiting for payment stay out of the Pending queue until the gateway confirms them. The order list shows status tabs with counts and filters by date, Delivery date, Police station and phone.

**Blocked by:** 08

**Status:** done

- [x] Cancel from Confirmed or Packed returns each line's quantity to its original Batch and writes an Order log row with the reason
- [x] Cancel from Handed over or later is refused
- [x] After migration every existing order has a new status, totals are unchanged, and no old status value remains
- [x] An unpaid online-payment order does not appear in Pending until the payment callback succeeds; a failed payment never reaches Pending
- [x] Status tabs show counts that match the filtered list
- [x] Filters for order date, Delivery date, Police station and phone combine correctly
- [x] Bulk status changes go through the same transition rules as single ones

## Comments

- 2026-12-14 (agent T09, done): migration `20261214090000_order_status_cancel` maps every old status in one step, on `Order`, `OrderStatusHistory` and the status rows of `OrderLog`, then swaps the enum so no old value remains. Totals, payment status and Customer counters are untouched. Mapping: PENDING stays; AWAITING_PAYMENT to PENDING; PROCESSING to CONFIRMED; CONFIRMED, PACKED, DELIVERED stay; SHIPPED to HANDED_OVER; FAILED to CANCELLED (its payment status stays FAILED); REFUNDED to the status it had before the refund (from the history row that refunded it), else CANCELLED (payment status stays REFUNDED); CANCELLED to RETURNED when it was cancelled after SHIPPED, to REJECTED when it was cancelled from Pending or carries a reject reason, otherwise CANCELLED. The new setting `order.cancelReasons` is inserted with six defaults. Tested on a scratch DB in `order-status-migration.test.ts`.
- Decision: a customer cancelling their own Pending order ends as `REJECTED` (the transition table has no Pending to Cancelled move, and the Customer already counted it as Rejected). An unpaid online order is held in Pending only by its payment state: the order list shows it as **Awaiting payment**, it is not in the Pending queue or tab until the callback succeeds, and one the customer cancels or whose payment fails or expires ends as `CANCELLED` with `paymentStatus` `FAILED` and no stock to return.
- Decision: Cancel reuses the existing `order.cancel` permission (no new permission). Bulk status changes run through the same single-order transition code, and a Cancel in bulk needs a reason from the same list. The dashboard order-status card gained an Awaiting payment slice and a Returned slice.
- Browser-checked at 1280 and 390 against a scratch DB: tabs with counts (All, Awaiting payment, Pending, Rejected, Confirmed, Packed, Handed over, Delivered, Partial delivery, Returned, Cancelled) matched the list; counts stayed correct with the Police station, order date and phone filters combined; the Cancel dialog with the reason picker cancelled a Confirmed order and the counts refreshed; the storefront order page shows Cancelled and Rejected; no horizontal overflow at 390.
- Not built or not checked: no Pending to Cancelled move for staff (use Reject). A live SSL Commerz callback was not run in the browser (the payment-gating rules are covered by backend tests only, because the gateway is not available in dev). Bulk Cancel in the admin UI was not clicked through in the browser (the endpoint is covered by tests).
