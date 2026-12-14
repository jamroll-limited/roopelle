# 26: Monthly Targets and progress

**What to build:** An Admin sets one Target per month (sales value and optional order count), optionally split per order-team member or Delivery man. Achievement counts delivered value minus returns, credited by Target credit. The dashboard shows a target bar with achieved %, amount left and daily amount needed for the rest of the month; each order-team member sees their own progress. Past months lock.

**Blocked by:** 08, 23, 25

**Status:** done

- [x] An Admin can set the month Target and per-Employee splits; editing a past month is refused
- [x] Achievement uses delivered value minus returns and the Target credit Employee from ticket 08
- [x] Daily amount needed = amount left ÷ days left in the month, and is zero once the Target is met
- [x] An order-team member sees only their own progress; a Manager sees everyone's

## Comments

- Built: `Target` and `TargetSplit` tables (`prisma/targets.prisma`), `GET /admin/targets/progress`, `PUT /admin/targets/:month` (`apps/backend/src/modules/targets`), the Targets page under Reports and a target bar on the Dashboard (`apps/admin/src/components/targets.tsx`). Tests: `apps/backend/test/targets.test.ts`.
- Decision: splits do not have to add up to the month total. The API returns `splitsTotal` and `difference` and the page shows the gap.
- Decision: the current and future months can be saved; a past month (Bangladesh calendar) is 409. Each save replaces the splits and is audited as `target.save`.
- Decision: achievement is Sold (delivered minus late returns; Refund records are not taken off yet, as in the other reports) for orders whose Bangladesh delivery day is in the month. An Employee is credited by `Order.targetCreditId` or by an accepted, unflagged Handover of their in-house Delivery partner, so split rows can overlap; the month total counts every delivered order.
- Decision: daily amount = left ÷ days left including today, rounded up to the paisa; 0 once met or when no day is left. The percentage is real (above 100 when beaten); only the bar stops at 100.
- Decision: a caller without `target.manage` gets only their own split row, filtered on the server (no month total, no other names). A Delivery man has neither `target.manage` nor `dashboard.view`, so he gets 403 and does not see his progress yet; only a Manager sees his split.
- Split candidates: active staff who are the Employee behind an in-house Delivery partner, or whose Roles hold `order.confirm` or `order.create` (or Admin).
- Backend suites run against the t26 test DB: `dashboard`, `delivery-partners` (route census: Delivery man gets 403 on both Targets routes), `admin`, `order-status-migration`, `order-cancel-status`, `order-confirm`, `order-sms`, `manual-orders`, `reports`, `expenses`, `roles`, `targets`: all pass (116 tests in the first eleven; `targets` 13/13 after making one credit assertion order-independent). The `findMany` there had no `orderBy`, so the test, not the code, was flaky.
- Browser-checked (own dev servers, Chromium, DB `roopelle_t26_dev`; month Target 40,000 / 20 orders with splits for Karim, Rina and a Delivery man, and 3 delivered orders so the bars are non-zero): sign-in and Targets page at 1280 (month total, splits table, saved values come back in the form, no horizontal overflow); month picker to a past month shows the figures with no form and no Save button, and the API answers 409 to a save for it; Dashboard target bar at 1280 and at 390 as Admin (no overflow, wraps cleanly); Dashboard "Your target" bar at 390 as an order-team member (own split only, no month total, no overflow); an order-team member opening `/targets` gets the "no permission" page and has no Targets nav link. Found and fixed in the browser: "1 orders" read wrong, now "1 order".
- Not browser-checked: the Targets page at 390 with a Delivery man signed in (he has no Dashboard, so there is no bar to see), a month with no Target on the Dashboard at 390 (covered by the API test only), and dark mode or any width other than 1280 and 390. Seeding the dev DB did not use `fixtures`, which refuses any database not ending in `_e2e`; the data was created through the API (and the past-month Target by one SQL insert, since the API refuses past months).
