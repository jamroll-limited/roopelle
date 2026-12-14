# 04: Phone-unique Customers, guest merge, Success rate and tags

**What to build:** A Customer is identified by a unique normalised Bangladeshi mobile number. Email becomes optional for Customers (staff keep email sign-in). Checking out as a guest creates the Customer by phone, or reuses the existing one, and links the order to them; a guest can later set a password through OTP. Each Customer keeps counts (orders, delivered, returned, rejected, total spent, last order date), computed from their existing orders at migration and afterwards updated through one path that order transitions call. From them come a Success rate, a return rate and a tag: New, Regular, Loyal or Risky, with thresholds editable in App settings. The Customers list sorts and filters by any of these, by area and by tag, and the order team can edit a Customer's name and address. Duplicate phones among existing rows are reported for a person to resolve rather than merged silently.

**Blocked by:** 03

**Status:** done

- [x] Two Customers cannot share a normalised phone number; numbers in any common format (+880, 880, 0) normalise to the same value
- [x] A guest checkout with a new phone creates a Customer; one with a known phone attaches the order to the existing Customer and does not change their password
- [x] A guest Customer can set a password through OTP and then sign in with phone and password
- [x] Counts are correct for existing orders after migration, and the single update path changes them, the Success rate (delivered ÷ (delivered + returned)) and the return rate when called with an outcome
- [x] Tags follow the settings: New 0–1 delivered, Regular 2–4, Loyal ≥5 with Success rate ≥80%, Risky Success rate <60% with ≥2 finished orders, Risky overriding the rest; changing a threshold re-tags Customers
- [x] The Customers list filters by tag, Police station, district and division and sorts by every count column
- [x] The order team can edit a Customer's name and addresses; changing the phone checks uniqueness
- [x] The migration reports existing duplicate phones and leaves those rows for a person to merge

## Comments

- **Data moved.** Migration `20261214040000_phone_customers` normalises every `User.phone`, sets `User.phoneKey` (unique) for each Customer whose valid number is held by no other Customer, creates a passwordless Customer for every guest-order phone that had none (named from the latest shipping address) and links all guest orders to the Customer with that phone. The counts (orders, delivered, returned = cancelled after Shipped, rejected = cancelled while Pending, total spent, last order) and tags are computed from the existing orders and their status history. `User.email` and `ProductReview.email` became nullable. `test/customers-migration.test.ts` runs the real migration SQL on a scratch database built at the previous migration, with duplicate phones and guest orders.
- **Duplicate-phone design.** A unique index cannot hold two rows with the same number, and merging two people automatically could join the wrong orders, addresses and passwords. So the identity is a separate nullable unique column, `phoneKey`. Customers that share a phone keep `phoneKey` null, stay as they are, are reported by a NOTICE in the migration and by `GET /admin/customers/duplicates`, and are never merged by code. A guest order on a number that is still shared is not linked to any of them. When a person changes the phone on all but one of the rows, the last row becomes the owner of the number. Nothing writes a duplicate again: register, profile, admin edit and guest checkout all go through the same uniqueness check (409 on a conflict).
- **Login history.** `LoginHistory.email` holds what the person signed in with, so for a phone sign-in it stores the normalised phone (reasons `UNKNOWN_PHONE` / `INVALID_PASSWORD` / `DISABLED`). No column was added or renamed.
- **Single update path.** `CustomersService.record(tx, userId, outcome, amount)` is the only code that changes the counts and the tag; order placement and every status transition call it in their own transaction. Success rate is delivered ÷ (delivered + returned) and is empty before a first finished order; return rate is returned ÷ orders.
- **Permissions.** Reading the list, a Customer and the duplicates report needs `customer.view`. Editing a name, phone, status or address needs `customer.edit`. The tag thresholds are the `customers.*` rows of App settings and are saved with `settings.edit`; saving one validates it (whole numbers in range) and re-tags every Customer.
- **Not built.** No merge tool for duplicate phones (a person changes a number instead), no phone verification for guest checkout (a guest proves the number by setting a password through OTP), no email-only guest Customers, and no history of past tags.
