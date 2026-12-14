# 20: Partner ledger and Cash receipt paid oldest first

**What to build:** Each Delivery partner has an append-only Partner ledger: cash collected on each Delivered or Partial delivery order, delivery charges, Missing goods charges and cash received, each line linked to its order or Payment, with a running balance. At the counter Accounts types the amount a Delivery man hands over; the Cash receipt pays off his oldest unpaid orders first, part-paying the last, and prints a numbered voucher. A wrong Payment is reversed with a note, never deleted. The Delivery man sees the same ledger on his My ledger page. The receivable report shows what each partner still holds, oldest first.

**Blocked by:** 18

**Status:** done

- [x] Outcomes from ticket 18 post matching ledger entries; the balance always equals the sum of entries
- [x] A Cash receipt allocates to oldest unpaid orders first, part-pays the last one and leaves any remainder as an unallocated credit
- [x] Each Cash receipt gets the next voucher number and prints a voucher listing the orders it paid
- [x] Reversing a Payment posts opposite entries, restores the exact previous balance and keeps both rows visible
- [x] Missing goods charges appear in the Delivery man's ledger at sale price
- [x] The receivable report lists each partner's unpaid orders oldest first and its totals equal ledger balances
- [x] A Delivery man sees only his own ledger

## Comments

- Added: `PartnerLedgerEntry`, `PartnerPayment`, `PartnerPaymentAllocation` and enum `PartnerLedgerKind` (`prisma/partner-ledger.prisma`, migration `20261214200000_partner_ledger`). Entries are signed and append-only; the balance is always `SUM(amount)` and is never stored, so the ledger, the voucher, My ledger and the receivable report cannot disagree. A Cash receipt is a numbered `PartnerPayment` (gapless `CR-<n>` from `Counter` key `cash-receipt`) with one allocation row per order it paid. The migration moves no data: outcomes and Missing goods recorded before it are not back-filled, so every partner starts at 0.
- Posting (`delivery/partner-ledger.ts`, in the caller's transaction): `OrdersService.recordOutcomeIn` and `changeOutcomeIn` post `CASH_COLLECTED` for the cash taken on a Delivered or Partial delivery order (a Manager's change posts one opposite `REVERSAL` and the new cash; the same cash posts nothing), `MissingGoodsService.record` posts `MISSING_GOODS` at the sale-price amount. Only an order on an accepted Handover has a ledger; an in-house delivery charge is already inside the cash collected, so `DELIVERY_CHARGE` is reserved for the Pathao deduction of ticket 21 and nothing writes it yet.
- API (`partner-ledger.service.ts` and `.controller.ts`): `POST /admin/delivery-partners/:partnerId/cash-receipts`, `POST /admin/cash-receipts/:id/reverse` and `GET /admin/cash-receipts/partners` (`ledger.receive`), `GET /admin/cash-receipts/:id`, `GET /admin/reports/receivable` and `/export.csv` (`ledger.view`), and the existing `GET /admin/me/ledger` (`ledger.own`) and `GET /admin/delivery-men/:partnerId/ledger` (`ledger.view`) now return real lines. The partner row is locked during a receipt or reversal, so two entered together cannot pay one order twice. A reversal mirrors the allocations, is allowed once (409) and cannot itself be reversed (409). Receipts, reversals and exports are audited.
- Admin: `/cash-receipt` (pick a partner, see his unpaid orders oldest first, take cash), a printable voucher at `/cash-receipts/[id]/voucher` (a reversed receipt says so), `/receivable-report`, `/partner-ledger/[id]` (with Reverse) and the Delivery man's `/my-ledger` (signed lines, no links he cannot open). Accounts nav gained "Cash receipt" and "Receivable report". A balance below 0 reads "credit", never as a negative amount.
- No permission keys were added: `ledger.view`, `ledger.receive` and `ledger.own` already existed.
- Proof: `apps/backend/test/partner-ledger.test.ts` (14 tests) covers all seven items, including the Delivery man getting 403 on every other partner's ledger. Browser check on a dev stack: Cash receipt at 1280px (৳1,500 paid RP-100001 in full and part-paid RP-100002), the voucher and its print view, Reverse through the dialog, the receivable report and `/my-ledger` at 390px with no horizontal overflow.
- Not in this ticket: the Pathao delivery charge entry and payouts (ticket 21).
