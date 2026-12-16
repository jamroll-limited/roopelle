# QA checklist — results 2026-12-01

| Suite | Result |
|---|---|
| Unit (`packages/shared`) | 10 passed |
| API integration (`apps/backend`, real PostgreSQL + Redis) | 90 passed |
| Browser (`e2e`, production builds, Chromium only) | 55 tests: 54 passed in the full run from a clean database; one stopped because the disk was full and passed when its file was rerun |
| ESLint, TypeScript | clean |
| `pnpm audit --prod` | no known vulnerabilities |

Covered: every item in the brief's test list **except** payment gateway, real S3, real SMTP, banner links, XLSX, image download, and performance of concurrent users. Firefox, Safari and real phones were not tested.

Known sensitivity: one queue test timed out once on an overloaded machine (load average above 100); its limit was raised from 30 to 60 s.

## Bugs found and fixed during QA
- Times were stored 6 hours early when the database server used Asia/Dhaka: the driver sends UTC, and the connection did not say so. Every connection now sets its time zone to UTC. Stored development times were moved forward 6 hours once, after a backup (`backups/roopelle_dev-before-timezone-fix.dump`). Never repeat that shift: the new import for production starts correct.
- Product editor sent only the first of several chosen images; a session that ended threw away unsaved work.
- Checkout choices waited for the server before changing.
- Hand-picked homepage collections dropped the first choices when longer than the limit; promotions ignored their order.
- Tracking links accepted `javascript:`; an unreachable image store was reported as "not found".
- Server errors on hidden form fields were not shown.
- Running the browser tests deleted the `.next` folder a dev server may be using.
- Import retry lost failed rows (SQL `NULL <> 'images'`) and reported success.
- A failed order could be revived after its stock was released; refunds did not require a payment.
- An import whose worker crashed stayed "Processing" for ever.
- A simple product set to "not available" could never be saved again.
- Renaming a page left the old one live; adding a page could overwrite another.
- Import screen showed "skip existing" while the saved mode overwrote.
- Attribute values containing commas were split; renaming a value detached products.
- Editing a homepage section cleared its schedule; new sections landed mid-page after a deletion.
- `"false"` in a query string was read as true.
- Storefront showed deleted or changed products for up to 60 s.
- Filter checkboxes lagged; low contrast on "Out of stock"; button names did not match their labels; six admin pages overflowed on phones.

## Admin upgrade regression checks
- Request a replacement phone code twice. Only the newest code works for the requesting Customer. Until then the old phone remains active. After the change, a guest checkout with the new number and no email still observes that Customer's coupon limit.
- Save an unrelated setting while another admin edits return rules. The second change survives. Invalid templates or empty required choice lists must leave every setting unchanged.
- Remove the last return rule, save and reload. The rules stay empty even though required choice lists cannot be cleared.
- Select a Police station with a delivery override and compare the selected Zone, shipping line and order total.
- Confirm a migrated last-unit order after another order's cancellation covered its backorder. Confirmation leaves zero on hand. Cancelling restores one unit.
- Dismiss a shortage. A temporary stock increase inside one transaction must not reset it. A committed replenishment followed by a new shortage must list it again.
- Upload a payout for a partial delivery before either the collected amount or the kept split is known. Expect an unmatched row and no refundable cash from the file. Complete a valid split and upload the correct amount; verify a single posting and no open issue.
- Try rejecting an unpaid online order directly and in bulk. Neither action may change the order or payment.
