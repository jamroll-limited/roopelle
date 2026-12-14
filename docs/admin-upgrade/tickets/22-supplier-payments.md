# 22: Supplier payments and payable report

**What to build:** Accounts pays a Supplier by cash, bank or bKash with a reference, and prints a receipt. The payment lowers the Supplier's balance to pay on their ledger. A wrong payment is reversed with a note. The payable report shows what is owed to each Supplier, each balance linking to its Purchases and payments.

**Blocked by:** 07

**Status:** done

- [x] A Supplier payment posts a ledger entry and lowers the balance by the paid amount
- [x] Method and reference are recorded; a printable receipt shows the Supplier, amount, method and new balance
- [x] Paying more than the balance is allowed only with a confirm step and shows as an advance to the Supplier
- [x] Reversal restores the previous balance and keeps both rows
- [x] The payable report totals equal the sum of Supplier balances and link to the underlying Purchases and payments

## Comments

- Added: `SupplierPayment.reversalOfId` (nullable, unique, self-relation) and migration `20261214220000_supplier_payment_reversal`. It moves no data. A payment is never edited or deleted; a reversal is a second row with the negative amount, the same Supplier, Purchase link, method and reference, a required note and `reversalOfId` pointing back, so every total (ledger, Purchase paid amount, payable report) is still a plain sum.
- API (`supplier-payments.service.ts` and `.controller.ts`): `POST /admin/suppliers/:id/payments` and `POST /admin/supplier-payments/:id/reverse` (`ledger.pay`), `GET /admin/supplier-payments/:id` (the receipt data), `GET /admin/reports/payable` and `/export.csv` (`ledger.view`; payments and exports audited). More than the balance is refused with 409 and `requiresConfirmation` until sent again with `confirmAdvance`; the Supplier row is locked during a payment so two entered together each see the other. Nothing can be paid to "Opening stock". The Supplier ledger gained a `REVERSAL` kind, a `reversed` flag on the first row and `isAdvance`.
- Admin: Pay supplier and Reverse buttons and an advance card on the Supplier page, a printable receipt at `/supplier-payments/[id]/receipt`, and `/payable-report` (an Accounts group in the nav) whose balances link to the Supplier's ledger, Purchases and payments. A balance below 0 reads "advance", never as a negative amount.
- No permission keys were added: `ledger.view` and `ledger.pay` already existed.
- Not in this ticket: Supplier returns.
