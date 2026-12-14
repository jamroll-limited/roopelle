# 36: Automatic discounts by order amount

**What to build:** Admin sets Discounts that apply by themselves when the items total reaches an amount: a percentage or a fixed amount off, with an optional cap, switched on or off. The Customer sees the Discount in the cart and at checkout without typing a code, and the order, invoice and reports carry it.

**Blocked by:** 13

**Status:** done

- [x] A Discount has a name, minimum items total, type (percentage or fixed), value, optional maximum, and an active switch; Admin lists, adds, edits, switches off and deletes them in admin with Promotion edit permission, each change audited
- [x] The cart and checkout apply the one active Discount that gives the largest amount for the items total; nothing applies below every minimum
- [x] A Discount stacks with a coupon code; the two together never exceed the items total, and the delivery charge is worked out on the total after both
- [x] The placed order stores the Discount's name and amount, and `discountTotal` includes it, so the outcome share, Sold and the invoice stay right
- [x] The storefront cart, checkout and order page, the admin order page and the printed invoice show the Discount line
- [x] Manual phone and Facebook orders keep their own discount field and do not apply Discounts by themselves

## Comments

**Built (T36Discounts).** Migration `20261214360000_order_discounts`: enum `DiscountType`, table `OrderDiscount`, and `Order.autoDiscountName` / `autoDiscountTotal` (both null on old orders). `/admin/discounts` (GET, POST, PUT `:id`, DELETE `:id`) needs the existing `promotion.edit`, audited as `discount.create|update|delete`; no new permission or seed. Admin page `/discounts` sits under Marketing in the nav. Rule choice is `pickDiscount` in `cart/discount.ts`; `CartService` stacks it with the coupon (coupon capped at what the Discount leaves) and prices delivery and packaging on the total after both. Confirm lowering the discount shrinks the automatic part first, so the coupon share never goes negative. Manual orders were not touched, so they never apply a Discount.

**Checked.** `test/discounts.test.ts` 14 of 14; whole backend suite 43 files, 535 tests pass; `tsc --noEmit` clean in backend, admin, storefront and shared; eslint clean on the changed files. In a browser (1280 and 390 wide, no horizontal scroll): created `Spend ৳1,000, save 10%` (min 1,000, 10%, cap 150) in admin; the storefront cart and checkout showed `Discount` -৳100.00, total ৳970.00; placed order RP-100001 shows the line on the storefront order page, the admin order page and the invoice, and the DB row stores the name and `100.00`.

**Integration check.** At 390px, checkout showed ৳800 automatic plus ৳200 coupon on ৳1,000 of goods, with only ৳70 delivery left to pay. Lowering the combined discount to ৳900 at Confirm showed ৳700 automatic and ৳200 coupon. Percentage discounts use integer basis points and round half up. A coupon use survives Confirm even at zero; only cancellation or rejection releases it.
