# 27: Drop-customer batches, Call outcomes and Recovered credit

**What to build:** A Manager builds a Drop batch from Customers with no order in the last 30, 60 or 90 days, optionally filtered by area or tag, and splits it among callers; Customers can be moved to another caller. A caller records a Call outcome from the list in App settings with a required note and optional screenshot. An order by the Customer within 15 days after the call counts as Recovered for that caller. Each batch shows contacted %, new orders and amount recovered.

**Blocked by:** 04, 08

**Status:** done

- [x] A batch built for 30, 60 or 90 days contains exactly the matching Customers at build time, and a Customer is in at most one open batch
- [x] Splitting assigns Customers evenly to the chosen callers; moving a Customer to another caller keeps call history
- [x] A Call outcome needs an outcome and a note; the screenshot is optional
- [x] An order within 15 days after a call is marked Recovered for that caller; later orders are not
- [x] Batch totals for contacted %, new orders and amount recovered match the contacts

## Comments

- Data: migration `20261214270000_drop_batches` (schema `apps/backend/prisma/drop.prisma`) adds `DropBatch`, `DropContact` and `DropCall` and inserts the `drop.callOutcomes` setting (6 defaults, kept if it exists; the seed adds it to new databases). No existing row is moved. A partial unique index `DropContact_one_open` (raw SQL) is what keeps a Customer in one open batch; `DropContact.open` mirrors the batch being open.
- Permissions: `drop.assign` (Manager, Admin) builds, splits, moves, closes and reads batches; `drop.call` (Order team, Admin) lists the caller's own contacts and records calls. Both were already in `packages/shared`; run the seed on an existing database so the system Roles pick them up.
- API: `/admin/drop/*` in `apps/backend/src/modules/drop/` (documented in `docs/api-documentation.md`). A build matches active Customers with an order and none in the last N days, skips those already in an open batch (reported as `skipped`), and deals oldest last order first, one to each caller in turn, so callers differ by at most one. Moving only changes `callerId`; calls stay on the contact.
- Recovered is computed, never stored (`recovery()` in `drop.service.ts`): the Customer's first order after their first call that is not Cancelled or Failed, placed at most 15 Bangladesh calendar days after that call (day 15 counts, day 16 does not); credit goes to the caller of that first call, even if the contact was moved later. Batch totals and contacts are both built from it, so they agree.
- Call outcome: `outcome` must be in the App-settings list (400), `note` is required, the screenshot (`image`) is optional and served only to staff through `GET /admin/drop/image/:file`. A caller reaching another caller's contact gets 404.
- Admin: Drop customers menu (`/drop-batches`, `/drop-batches/[id]`: build with day range, tag, area and callers; per-caller split; move; close; contacts with call history and Recovered) and `/my-calls` for callers (own contacts only, call dialog, own totals). Checked in a browser at 1280 and 390 wide.
- Tests: `apps/backend/test/drop-batches.test.ts` (15) covers every box, including day 15 against day 16, cancelled orders, a move after the first call, and a caller reading another caller's contact.
- Known limit: a Customer whose last order was placed at exactly the cutoff instant (now minus N days, to the millisecond) is counted as lapsed and included (`placedAt > cutoff` is what counts as recent). A test cannot hit that instant against a real clock, so it is not tested.
