# 12: Product request bell and status workflow

**What to build:** Product requests from the storefront stay, with their existing statuses. The admin header shows a bell with the count of New requests that links to the list. Staff move each request through its statuses with a note, and each request shows who changed it and when.

**Blocked by:** 01

**Status:** done

- [x] The bell count equals the number of New requests and updates when one is moved on
- [x] Changing a request's status needs a note and records the Employee and time
- [x] The bell and the list require the request Permission

## Comments

- Data: migration `20261214120000_product_request_history` adds `ProductRequestStatusChange` (request, from, to, required note, Employee, time) and drops `ProductRequest.staffNote`. Each non-blank old `staffNote` becomes one history row (from empty, to the request's current status, note trimmed, Employee empty because it was never recorded, time = the request's old `updatedAt`). Blank and null notes make no row. Checked on a scratch database with four old rows (padded note, null, spaces, empty): exactly one history row, and the column gone. No new Permission key and no seed change: the bell and list use `request.manage`.
- API: `GET /admin/requests/products` now carries `statusChanges`; new `GET /admin/requests/products/new-count`; `PATCH /admin/requests/products/:id` needs `{ status, note }` and writes the history row and a `request.status` audit entry in one transaction (400 same status, 404 gone, 409 changed by someone else first). Documented in `docs/api-documentation.md` and `docs/database-architecture.md`.
- Admin: the header bell is a link to `/requests` with the New count, shown only with `request.manage`, refreshed on every page change and after a status change. The old header popup (Needs attention) kept its role, so its icon is now a clipboard. The Requests page has a History column and a status dialog with a required note.
- Tests: `apps/backend/test/requests.test.ts` (4 tests: count follows every move including storefront submissions, note required, Employee and time recorded, Permission gates). `roles.test.ts` registers its customer through the `t.register` helper because `/auth/register` needs an OTP since ticket 02. `e2e/tests/admin.spec.ts` dashboard test asserts the bell link.
- Browser check on dev servers (4112/4312), Chromium: at 1280 px three New requests gave a bell of 3 and three New rows; saving with an empty note was refused; moving one to In progress with a note dropped the bell to 2 and the History column showed "New to In progress, Admin, 13 Dec 2026, 21:14, Asked the supplier for a quote". At 390 px the bell and Notifications popup sit in the header and the page has no horizontal overflow (the table scrolls inside its own box). axe (WCAG 2.0 to 2.2 A/AA) found no violations on `/requests` at both widths. An Employee on the Accounts role sees no bell and no Requests link, and `/requests` says "You do not have permission for this action".
- The e2e spec was not run: the e2e stack shares one `roopelle_e2e` database and ports 4100/3100/3101.
