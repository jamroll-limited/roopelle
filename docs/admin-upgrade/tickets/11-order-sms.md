# 11: Order SMS for placed, Rejected, Confirmed, Handed over and Delivered

**What to build:** The Customer gets an SMS when an order is placed, Rejected (with reason), Confirmed (with invoice number and Delivery date), Handed over (with the Delivery man's name and phone, or the Pathao tracking link) and Delivered. Messages are sent after the order change is saved, so an SMS failure never undoes an order change; failures show in the SMS log and can be resent. An Admin edits the five templates in App settings, with placeholders. Ticket 11 wires the first three; the Handed over and Delivered messages fire from the transitions added in tickets 16, 17 and 18 using the same mechanism.

**Blocked by:** 02, 08, 09

**Status:** done

- [x] Placing, Rejecting and Confirming an order each produce exactly one SMS in the memory driver, with the right placeholders filled
- [x] A gateway failure leaves the order change saved and marks the SMS failed in the log; an Employee can resend it
- [x] Templates are editable in App settings and an unknown placeholder is refused on save
- [x] The Handed over and Delivered templates exist and a single send call is available for those transitions to use
- [x] No SMS is sent for orders without a valid Customer phone, and the skip is logged

## Comments

- Mechanism: `OrderSmsService.send(orderId, event, handover?)` (`apps/backend/src/modules/orders/order-sms.service.ts`) is the single call. Events are `placed`, `rejected`, `confirmed`, `handedOver`, `delivered`; tickets 16, 17 and 18 call `send(id, 'handedOver', { deliveryManName, deliveryManPhone })` (or `{ trackingUrl }` for Pathao) and `send(id, 'delivered')` after their transition commits. Nothing in this ticket moves an order to Shipped or Delivered, so those two are not wired to a status yet. It never throws: a failure is logged and shows as a FAILED row.
- Where it fires: COD checkout after the order and email; manual orders after the transaction; online-payment orders when the payment is confirmed (not at checkout, because an unpaid Awaiting payment order is not placed yet); Reject after the change; Confirm after the change, only when the Customer is notified (a status change made without notifying sends nothing).
- Data: migration `20261214110000_order_sms` adds `SmsLog.orderId` (nullable, `ON DELETE SET NULL`, indexed). `SmsLog.result` gains the text value `SKIPPED`. No seed change: templates are not inserted, the defaults in `packages/shared/src/sms.ts` apply until an Admin saves their own, and the Store settings page shows the default text in each box.
- Template keys are camelCase (`sms.template.handedOver`), because the setting key check allows no underscore. Saving through `PUT /admin/settings/sms.template.<event>` is refused with 400 for an unknown placeholder, a placeholder of another message, an empty message, or more than 480 characters. The Store settings page has an Order SMS block with the allowed placeholders under each box.
- Opt-out: the Customer's `smsOptOut` only stops campaigns, so it is not checked for order messages (they are transactional). Covered by a test.
- Resend: `POST /admin/sms-log/:id/resend` needs `sms.view`, which Admin and Manager hold. The Order team Roles do not have it, so "an Employee can resend" means any Employee whose Role has `sms.view`. It sends the same text again as one new row, and answers 409 if that message was already sent again, so two clicks never text the Customer twice. Only failed order messages can be resent (400 otherwise).
- Skip rule: a phone that is not a valid Bangladesh mobile number writes one `SKIPPED` row (with the order and the reason) and sends nothing.
- Admin: Store settings (templates), SMS log (Skipped filter, order filter, Resend button on failed order rows, purpose links to the order) and a small "SMS to the customer" panel on the order screen.
- Ticket 09: not needed here; the order queue and this ticket do not touch each other.
- Tests: `apps/backend/test/order-sms.test.ts` (8 tests). Run together with `order-confirm`, `shop`, `sms-campaign`, `manual-orders`, `admin` and `otp`: 97 passed.
- Browser check (headless Chromium on a dev DB, 1280 and 390 wide, no horizontal page overflow at either): edited and saved the Order placed template in Store settings, and a new order then sent that text; a template with an unknown placeholder was refused with the message under its own box (this showed the text twice at first, so the API error now names the setting key); SMS log Skipped filter, the purpose link to the order, the order's "SMS to the customer" panel, and Resend on a failed row (one new Sent row, a second click says "This message was already sent again"). At 390 the log table scrolls sideways inside its own box and the Resend button is reachable.
