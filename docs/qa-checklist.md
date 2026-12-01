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
- Guests could reuse a one-per-customer coupon by leaving the email empty; uses are now counted by phone too.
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
