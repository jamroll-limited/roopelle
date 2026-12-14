# Spec: Roopelle admin for selling, buying, delivering and collecting

**Status:** ready-for-agent. Domain words follow `GLOSSARY.md`; decisions are recorded in `docs/adr/0001`–`0007`. The gaps are listed in `01-gap-matrix.md` and the tickets live in `tickets/`.

## Problem Statement

Roopelle sells its own cosmetics to consumers in Bangladesh through roopelle.com (WooCommerce) and by phone and Facebook, and delivers through its own Delivery men and Pathao. Today the team works across WooCommerce, spreadsheets and memory:

- Fake and duplicate cash-on-delivery orders take stock the moment they are placed. The order team cannot see which customers usually refuse parcels.
- Nobody knows the true cost of what was sold, which Batch expires next, or what was lost to damage, so profit is a guess.
- Purchases from Suppliers are not recorded against stock or against what Roopelle owes them.
- Parcels go out to Delivery men with no record of who took what. Cash comes back in bundles that nobody can match to orders. Pathao payouts are checked by hand.
- Refused goods come back without a check on whether they can be sold again.
- No one follows up customers who stopped ordering, and no one measures sales against a monthly target or by area.

The new admin in this repository already handles catalogue, orders, content and staff, but it works like a generic web shop. It takes stock at checkout, identifies customers by email, uses district-level shipping, and has no purchases, batches, delivery partners, ledgers, returns workflow, targets or reports.

## Solution

Upgrade this repository's storefront and admin into the one system that runs Roopelle's three flows, released in three phases. The storefront and admin replace WooCommerce together at the end of Phase 1.

- **Sell (Phase 1).** Customers are identified by a unique phone number. Orders arrive Pending without holding stock. The order team checks each one, with the customer's Success rate in front of them, and then Rejects it with a reason or Confirms it. Confirm takes stock first-expiry-first-out, records the Batch cost, sets a Delivery date and sends an SMS. Store enters Purchases on one page with quick-add, and every stock change is a Stock movement on a Batch.
- **Deliver and collect (Phase 2).** Store prints an invoice and a barcode label per order, scans parcels into a Handover for one Delivery man (who accepts it on his phone), or books a Pathao Consignment. Outcomes (Delivered, Partial delivery, Returned) drive Returns checks (fit or Unfit), the Partner ledger and Cash receipts that pay off the oldest orders first. Pathao payouts are matched automatically. Supplier payments, Adjustments with approval, Advances and Refund records complete the money side.
- **Grow (Phase 3).** A dashboard with today's figures, a target bar and seven alerts; monthly Targets; Drop-customer batches with Call outcomes and Recovered credit; Expenses and net profit; area-wise and monthly reports; banner click counts; a Purchase plan; and SMS campaigns.

## User Stories

### Employees and access
1. As an Admin, I want to create Employees with name, phone, email, Role, joining date and active flag, so that each staff member signs in with their own account.
2. As an Admin, I want six Roles seeded from the PRD (Admin, Manager, Order team, Store, Accounts, Delivery man), so that the team can start working without setup.
3. As an Admin, I want to tick Permissions per Role on a module × action matrix, so that each Role sees only its menus and buttons.
4. As an Admin, I want to create new Roles from the Permission list, so that new job types do not need a release.
5. As an Admin, I want to see each Employee's login history (time, IP address, browser, success or failure), so that I can spot shared or stolen accounts.
6. As an Admin, I want to see each Employee's action log, so that I know who changed what.
7. As an Admin, I want deactivating an Employee to sign them out everywhere at once, so that a departing staff member loses access immediately.
8. As an Employee, I want the menu to show only what my Role allows, so that I am not confused by screens I cannot use.

### Locations and delivery charges
9. As an Admin, I want the full Bangladesh list of divisions, districts and Police stations loaded once, so that addresses are consistent.
10. As an Admin, I want to add a missing Police station, so that a customer is never blocked by an incomplete list.
11. As an Admin, I want to group Police stations into Zones with one delivery charge and default Delivery partner, so that I set prices once per area type.
12. As an Admin, I want a Police station to override its Zone's charge or partner, so that awkward areas can be priced separately.
13. As a Customer, I want to pick my division, district and Police station at checkout and see the delivery charge, so that I know the full price before ordering.
14. As the order team, I want order forms to accept only a listed Police station, so that every order has a known area, charge and partner.

### Customers
15. As a Customer, I want my phone number to identify me whether or not I register, so that my past orders follow me.
16. As a Customer, I want to verify my phone with an OTP when I register and to reset my password by OTP, so that only I can use my account.
17. As a guest who ordered before, I want to set a password through OTP on my phone, so that I can sign in later and see my orders.
18. As the order team, I want each Customer to show total orders, delivered, returned, rejected, total spent and last order date, so that I can judge them at a glance.
19. As the order team, I want each Customer's Success rate and return rate, so that I know how likely they are to accept a parcel.
20. As the order team, I want Customers tagged New, Regular, Loyal or Risky automatically, so that I can prioritise and filter them.
21. As an Admin, I want to change the tag thresholds in App settings, so that the rules can follow the business.
22. As the order team, I want to sort and filter Customers by any column, area or tag, so that I can find the right group.
23. As the order team, I want to edit a Customer's name and address, so that their records stay correct.

### Catalogue, Brands and Suppliers
24. As Store, I want each variant to carry SKU, barcode, shade or size, sale price and MRP, so that labels and price checks are correct.
25. As Store, I want product stock shown from the ledger and never typed by hand, so that the number on screen is always the sum of real movements.
26. As an Admin, I want Brands to carry country, logo and active flag, plus product count, stock value and sales, so that I can see how each Brand performs.
27. As an Admin, I want a Brand with products to be deactivated rather than deleted, so that history stays intact.
28. As Store, I want a Supplier list with shop name, owner, phone, address and opening balance, so that I know who we buy from.
29. As Accounts, I want each Supplier to show total purchased, total paid and balance to pay, so that I know what we owe.

### Purchases and stock
30. As Store, I want to enter a whole supplier invoice on one page that never reloads, so that a half-entered invoice is never lost.
31. As Store, I want to search a product per row and, if it is missing, quick-add the Supplier, Brand, category or product in a small pop-up that drops it straight into the row, so that I do not leave the page.
32. As Store, I want each row to take quantity, unit cost, Batch number and an optional expiry date, so that stock carries its cost and expiry.
33. As Store, I want to enter the amount paid now and have the rest go on the Supplier ledger, so that what we owe is always current.
34. As Store, I want saving a Purchase to raise stock at once, so that the goods can be sold.
35. As Store, I want to enter go-live stock as Opening stock Purchases from a physical count, so that cost and expiry are right from day one.
36. As a Manager, I want purchase reports by Supplier, product and period, so that I see what we bought and at what cost.
37. As Store, I want a stock card per variant showing every movement, Batch and running balance, so that I can explain any number.

### Orders
38. As a Customer, I want placing an order to give me an order number and an SMS, so that I know it was received.
39. As the order team, I want new orders to arrive Pending without holding stock, so that fake orders never distort stock.
40. As the order team, I want to filter orders by status, date, Delivery date, Police station and phone, so that I can work my queue.
41. As the order team, I want the order screen to show the Customer's Success rate, previous returns and tag, and to flag a Customer under 60% before I confirm, so that I can call risky buyers first.
42. As the order team, I want to Reject a Pending order with a reason from a list, and have the Customer told by SMS, so that refusals are consistent and explained.
43. As the order team, I want to edit quantities, discount and delivery charge at Confirm with every change logged, so that I can fix orders after a call without hiding anything.
44. As the order team, I want Confirm to be blocked when any line is short of stock, so that we never promise goods we do not have.
45. As the order team, I want Confirm to take stock from the Batch expiring soonest, copy that Batch's cost onto the line, give the order an invoice number, set a Delivery date (tomorrow by default) and SMS the Customer, so that the order is ready to pack.
46. As the order team, I want to Cancel a Confirmed or Packed order before Handover with a reason, returning its stock to the same Batches, so that mistakes are undone cleanly.
47. As the order team, I want to enter phone and Facebook orders myself, picking or creating the Customer by phone, so that all sales are in one place.
48. As the order team, I want orders I create to count toward my Target, and website orders to count for whoever confirmed them, so that credit is fair.
49. As a Manager, I want every order change recorded in the Order log with who, when, from, to and why, so that disputes can be settled.
50. As the order team, I want status tabs with counts, so that I can see the queue at a glance.

### SMS
51. As the business, I want every SMS (OTP, order and campaign) sent through Muthofun and kept in the SMS log with number, purpose, message, gateway result and time, with OTP codes masked, so that we can prove what was sent.
52. As a Customer, I want SMS when my order is placed, Rejected, Confirmed, Handed over and Delivered, so that I always know where it is.
53. As an Admin, I want to edit the five order SMS texts, so that the wording can change without a release.

### Product requests
54. As a Customer, I want to ask for a product Roopelle does not stock, so that they may buy it.
55. As staff, I want a bell showing the count of New Product requests, and to move each through its statuses with a note, so that none are forgotten.

### Packing and Handover
56. As Store, I want a packing list of Confirmed orders grouped by Delivery date and Police station, so that I pack tomorrow's orders first.
57. As Store, I want to print an invoice and a label with a barcode for each order, which marks it Packed, so that every parcel can be scanned.
58. As an Admin, I want Delivery partners listed as in-house Delivery men or couriers, each with charge rules, so that every order has a carrier.
59. As Store, I want to scan each parcel's barcode into a Handover for one Delivery man, so that I have a record of exactly what he took.
60. As a Delivery man, I want to see a Handover on my phone and accept it, or flag a parcel I did not get, so that I am only charged for what I carry.
61. As a Manager, I want to see Handovers not yet accepted, so that I can chase them the same day.
62. As Store, I want to book Pathao Consignments for Packed orders, sending each Police station's Pathao area when it is mapped, so that courier parcels are Handed over without retyping.
63. As Store, I want Pathao status updates applied automatically by webhook, and a Resync button, so that orders track themselves.
64. As a Customer, I want an SMS with the Delivery man's name and phone or the Pathao tracking link when my order is Handed over, so that I can expect the parcel.

### Delivery outcome and returns
65. As a Delivery man, I want to mark each of my orders Delivered, Partial delivery (with kept quantities) or Returned, with the cash collected, so that my ledger is right.
66. As a Delivery man, I want my phone pages to show My handovers, My orders and My ledger only, so that the tool is simple.
67. As Store, I want refused goods brought back to be checked line by line as fit (back to their Batch) or Unfit (to the Unfit list), with cosmetics opened by a Customer always Unfit, so that unsellable stock is never sold.
68. As Store, I want goods a Delivery man reports refused but does not bring back to be recorded as Missing goods, charged to him at sale price and written off as Lost, so that the loss is not ours.
69. As a Manager, I want to Write off Unfit stock through an approved Adjustment or send it back to its Supplier as a Supplier return that reduces what we owe, so that the Unfit list is cleared correctly.
70. As an Admin, I want a Late returns setting, off by default, that allows returns after delivery when switched on, so that the policy can change later.
71. As the order team, I want a Customer's Success rate and tags to update automatically when an order is Delivered, Partial or Returned, so that the next order is judged correctly.

### Money
72. As Accounts, I want each Delivery partner's ledger to show cash collected, charges, cash received and running balance, each line linked to its order or payment, so that balances are explainable.
73. As Accounts, I want to type the amount a Delivery man hands over and have it pay off his oldest unpaid Delivered orders first, part-paying the last, and print a numbered voucher, so that the counter moves fast.
74. As Accounts, I want to reverse a wrong Payment with a note instead of deleting it, so that the ledger is never rewritten.
75. As Accounts, I want Pathao payouts recorded from webhooks or from an uploaded paid-invoice file and matched to Consignments with collected amount, delivery charge and COD fee, so that Pathao's balance is right without hand checks.
76. As Accounts, I want to see Pathao Consignments delivered but unpaid after 7 days, so that I can chase them.
77. As Accounts, I want to pay a Supplier by cash, bank or bKash with a reference and printed receipt, so that the Supplier ledger stays current.
78. As Accounts, I want receivable (what each Delivery partner still holds, oldest first) and payable (what we owe each Supplier) reports, each balance linking to its orders or invoices, so that money is never lost track of.
79. As the order team, I want to record an Advance (bKash, Nagad, bank or cash, with transaction ID) on an order so that the Delivery partner collects only the rest, so that prepaid delivery charges are honoured.
80. As Accounts, I want to verify Advances, so that fake transaction IDs are caught.
81. As Accounts, I want to record a Refund record (amount, method, reference) when money goes back to a Customer outside the system, so that sales figures stay true.

### Adjustments
82. As Store, I want to create an Adjustment on a variant's Batch (+ or −) with a reason from the list (damaged, expired, lost, sample or gift, count correction), a note and an optional photo, so that stock corrections are explained.
83. As a Manager or Admin, I want Store's Adjustments to wait for my approval, and mine to apply at once, so that losses are controlled without slowing me down.
84. As a Manager, I want an Adjustment report showing loss value by reason per month, so that I can see where stock goes.

### Dashboard and targets
85. As a Manager, I want today's counts of new Pending, Confirmed, Rejected, Delivered and Returned orders, plus tomorrow's Delivery date workload, so that I can plan the day.
86. As a Manager, I want value sold today and this month counted as delivered minus returns, so that the figure is not inflated.
87. As a Manager, I want a monthly target bar showing achieved %, amount left and daily amount needed, so that the team knows the pace.
88. As a Manager, I want alerts for Pending over 2 hours, Handovers not accepted, partners holding cash more than a day, Pathao unpaid over 7 days, low stock, expiry within 90 days and any line sold below Batch cost, with thresholds editable in App settings, so that problems surface early.
89. As an Admin, I want to set one Target per month (sales value and optional order count), optionally split per order-team member or Delivery man, locked after month end, so that goals are clear and history is fixed.
90. As an order-team member, I want to see my own target progress, so that I know where I stand.

### Drop customers
91. As a Manager, I want the system to build a Drop batch of Customers with no order in the last 30, 60 or 90 days, optionally filtered by area or tag, and split it among callers, so that follow-ups are shared fairly.
92. As a Manager, I want to move Customers in a batch to another caller, so that work can be rebalanced.
93. As a caller, I want to record a Call outcome from a list with a required note and an optional screenshot, so that every call is accounted for.
94. As a Manager, I want each batch to show contacted %, new orders and amount recovered, with an order within 15 days of a call counted as Recovered for that caller, so that follow-up pays off visibly.

### Expenses, reports, banners, plans, campaigns
95. As Accounts, I want to enter Expenses with a category (rent, salary, ads, packaging, fuel, utility, other), amount, date, paid by, note and receipt photo, so that running costs are tracked.
96. As an Admin, I want net profit computed as delivered sales minus cost of goods minus Expenses minus Adjustment loss, so that I know what the business makes.
97. As a Manager, I want Area-wise sales by division, district and Police station beside the previous period of the same length, so that I can see where we are growing.
98. As a Manager, I want monthly summaries of sales, purchases, stock, returns, adjustments and customers with date filters and export, so that I can report to owners.
99. As an Admin, I want banners with desktop and mobile images, link types (product, category, brand, offer page, URL), positions (home slider, category top, popup), sort order, start and end date and a click count, so that I know which banners work.
100. As Store, I want a Purchase plan built from variants at or below their alert level and from open Product requests, which I can move into a Purchase when bought, so that buying is driven by demand.
101. As a Manager, I want to send an SMS campaign to Customers filtered by tag, area or last order date, previewing the count and cost first, so that I can bring buyers back.

## Implementation Decisions

**Phasing and cutover.** Three phases as in the PRD. Phase 1 ends with the storefront switch-over and WooCommerce retired; only catalogue and opening stock move over (ADR 0004). Phase 2 and 3 tickets ship to the live system one by one.

**Identity (ADR 0003).** One user table for staff and Customers. A Customer is keyed by a unique, normalised Bangladeshi mobile number, using the existing normaliser in the shared package. Email becomes optional and non-unique for Customers; staff keep email sign-in. Guest checkout creates or reuses the Customer by phone and links the order. Customer sign-in is phone + password; OTP verifies the phone at registration and resets the password; a guest sets a password through OTP. Cached counters on the Customer (orders, delivered, returned, rejected, spent, last order) are updated by order transitions. Success rate and tag are derived from them, using thresholds kept in settings (New 0–1 delivered, Regular 2–4, Loyal ≥5 and Success rate ≥80%, Risky Success rate <60% with ≥2 finished orders, which overrides the others).

**Roles and permissions.** Permission keys become module × action pairs (for example `order.confirm`, `adjustment.approve`, `ledger.receive`), seeded from the PRD role matrix. Admin is a super-role that holds every key. The existing guard keeps checking declared keys. Old keys are mapped onto new ones in one migration and then deleted. Login history is its own table (successful and failed attempts). Deactivation revokes all sessions.

**Locations.** New division, district and Police station tables, seeded from the full Bangladesh list. Zones become sets of Police stations carrying charge and default Delivery partner; a Police station may override either. Delivery charge is resolved as station override, then Zone, then fallback. Addresses and orders store the Police station ID alongside the text. The district-string zones and the shipping-method charge are migrated and removed. Each Police station may also carry its Pathao city, zone and area IDs (filled in ticket 17). Pathao does not need them for booking.

**Stock (ADR 0001, 0002).** New Batch table (variant, batch code, expiry optional, unit cost, source Purchase line). Stock movements gain a Batch, a signed quantity, a type (purchase, sale, cancel, return, adjustment, supplier return, lost) and a reference. The variant's on-hand total is a cached sum kept in the same transaction as each movement, and cached totals never drift from the ledger. One store location. Stock never goes negative. The first-expiry-first-out allocator is one module with a small interface: given variant and quantity it returns Batch allocations or a shortage. Batches without an expiry are taken after dated ones, oldest received first. Confirm, Cancel, Return, Adjustment and Supplier return all post through one stock-ledger module, so no other code writes movements.

**Purchases.** Purchase and purchase-line tables. Saving a Purchase creates its Batches and movements and a Supplier ledger entry in one transaction; the paid-now amount creates a linked Supplier payment. Quick-add endpoints return the created record so the page inserts it without reloading. "Opening stock" is a seeded system Supplier.

**Order lifecycle.** Statuses become Pending, Rejected, Confirmed, Packed, Handed over, Delivered, Partial delivery (a Delivered order with returned quantities, shown as its own status), Returned and Cancelled. Prepaid online orders wait unpaid outside the Pending queue until the gateway confirms. A single transition module enforces the allowed moves:

```
Pending → Rejected | Confirmed
Confirmed → Packed | Cancelled
Packed → Handed over | Cancelled
Handed over → Delivered | Partial delivery | Returned
```

Every transition writes an Order log row (from, to, Employee, note, time) and, where listed, queues an SMS. Confirm runs in one transaction: lock the variants, allocate Batches, write sale movements and line costs, assign the next invoice number, set the Delivery date, set the Target credit Employee. Reject reasons and Cancel reasons are lists in settings. Discount and delivery-charge edits at Confirm have no limit and are logged. Existing orders are mapped to the new statuses in one migration and the old status values are deleted.

**SMS (ADR 0007).** The existing Muthofun driver and SMS service gain an SMS log table and a memory driver for tests (as the mail service has). Order SMS are sent from a queue after the order transaction commits, so a gateway failure never rolls back an order; failures show in the SMS log and can be retried. Message templates live in settings. OTP codes are hashed in storage and masked in the log, expire after a few minutes, and are rate-limited per phone and IP.

**Delivery partners and Handover.** Delivery partner table: type in-house (linked to a Delivery man Employee) or courier (Pathao). Handover table (partner, Delivery date, orders, created by, accepted at, flagged parcels). The barcode on the label encodes the invoice number. Scanning adds a Packed order to an open Handover; acceptance by the Delivery man moves its orders to Handed over and sends SMS. A flagged parcel goes back to Packed. Delivery man pages are mobile-first routes in the admin limited by his Role to his own records.

**Pathao.** One Pathao adapter module (token, location lists, create order, order info) behind an interface, with a fake for tests. Location lists are fetched in a background job and stored. Booking is one `POST /orders` per Consignment and is the Handover for that order. Webhooks are verified by the shared-secret header, answer Pathao's integration check, are idempotent by consignment ID, event and Pathao's `updated_at`, only move status forward, and map Pathao statuses onto ours. Resync pulls the current status for open Consignments. Payout matching accepts webhook invoice events and an uploaded paid-invoice file; both post the same ledger entries, and re-posting is a no-op. Pathao API facts are in `research/pathao-api.md`.

**Ledgers and payments (ADR 0006).** One append-only ledger-entry table per party type (Delivery partner, Supplier) with signed amounts and references to orders, purchases or payments. A Payment table (direction in or out, party, amount, method, reference, voucher number, reversed by). A Cash receipt posts one Payment and allocation rows to the Delivery man's oldest unpaid Delivered orders; a reversal posts the opposite entries and deletes nothing. Balances are sums over entries; receivable and payable read the same entries.

**Returns (ADR 0005).** Return and return-line tables (order, source: door refusal or late return, reason / variant, Batch, quantity, condition fit or Unfit). Fit lines post return movements to their original Batch; Unfit lines move to the Unfit list (Batch-level Unfit quantity outside sellable stock). Write-off is an approved Adjustment with a loss reason; a Supplier return posts a negative movement and a Supplier ledger credit. Late returns are blocked unless the setting is on.

**Adjustments.** Adjustment table (variant, Batch, quantity, reason, note, photo, status, created by, approved by). Created by Manager or Admin it applies at once; created by Store it waits for approval. Approval posts the movement. Loss value = quantity × Batch unit cost.

**Advance and Refund records.** Advance rows on an order (amount, method, transaction ID, verified by) reduce the cash to collect. Refund records (amount, method, reference) reduce the order's net sale and show in reports. Neither moves money through a gateway.

**Dashboard, targets, reports.** Report queries read the ledgers and order lines directly; dashboard figures are cached for a few minutes. "Sold" means delivered value minus returns. Targets: one row per month plus optional per-Employee rows; past months lock. Alert thresholds live in settings. Net profit = delivered sales − cost of goods (sum of line Batch costs on delivered quantities) − Expenses − Adjustment loss.

**Drop customers.** Drop batch and drop-contact tables (snapshot of Customers at build time, assigned caller, Call outcome, note, screenshot, called at, recovered order). Recovered = the Customer's first order within 15 days after the call; credit goes to the caller. Call outcomes are a list in settings.

**Banners, Product requests, Purchase plan, campaigns.** Banner gains link type and value, a popup position and a click counter (incremented by a redirect endpoint with basic bot and repeat filtering). Expired banners stop showing. The Product request bell counts New. The Purchase plan is a list of plan lines (variant or requested name, quantity, source) that become Purchase lines. A campaign is a stored audience filter plus message, sent in queued chunks and logged per number.

**Settings.** One App settings area holds tag thresholds, alert thresholds, reject, cancel and adjustment reasons, Call outcomes, expense categories, SMS templates, the Late returns toggle and the default Delivery date offset.

### Owner decisions for [tickets 37–49](tickets/README.md)

- Keep Manager access to content, promotions, product requests, SMS logs and campaigns as well as banners. An Adjustment requires a note; only the photo is optional.
- Staff contact phones are separate from Customer sign-in. Record the actual joining date, not the account creation date. Show Customers’ latest order area before saved addresses. Use the glossary rates on both Customers and Orders.
- Confirm may correct this order’s destination and override the new charge and packing partner. Handover or booking determines custody. Only delivery outcomes can close a delivery, never a generic status edit. Report cancellations by cancellation date, including automatic payment cancellations.
- Report delivered merchandise after returns and allocated discounts, without fees. Count primary categories and ancestors, not extra categories. Handover acceptance is not collection. Pathao underpayment is a negative difference after recorded fees, not an unpaid invoice.
- A Purchase issue can precede receiving, even for zero availability. One saved Purchase closes a positive offer. No automatic spending or CSV approval.
- The ticket index defines the remaining screen contracts: mobile banner fallback, Supplier return links, page totals and Dashboard Refresh.

## Testing Decisions

- **What a good test is.** It drives the system from outside, through an HTTP request as an Employee or Customer and assertions on HTTP responses and other public outputs. It never reaches into private functions or asserts on SQL. A test describes a rule from this spec ("Confirm blocked when short", "Cash receipt pays oldest first") so it survives refactoring.
- **Seam 1: the HTTP API.** The backend's existing test boot helper starts the real application against the test database, with a cookie-keeping browser-like client and a signed-in admin. Almost every ticket is tested here: create a fixture through the API, act through the API, assert through the API (order status, stock card, ledger balance, report row).
- **Seam 2: the SMS memory driver.** Like the mail service's memory driver, it records sent messages. Tests read OTP codes and order SMS from it and never call Muthofun. The existing SMS driver tests stay as they are.
- **Seam 3: the Pathao adapter.** Tests swap in a fake Pathao client (booking, status, payout) behind the same interface. Webhooks are posted to the real HTTP endpoint with valid and invalid signatures.
- **Seam 4: Playwright.** Used only where the screen is the behaviour: Delivery man phone pages, barcode scan into a Handover, and printing the invoice and label. The existing admin and shop specs are prior art.
- **Prior art.** The backend suite (admin, shop, import, product-patch, migration, storage and SMS tests) uses one shared global setup and `uniq` fixture names. New tests follow the same pattern and must be safe to run in the full suite.
- **Invariants every stock or money ticket must test.** Cached on-hand equals the sum of movements. Stock never goes negative. Ledger balance equals the sum of entries. A reversal brings a balance back exactly. Re-posting a webhook or file changes nothing.
- **Existing tests that change.** Shop and admin tests that assume stock leaves at checkout, email-unique customers, district shipping or old status names are rewritten to the new rules in the ticket that changes the rule, not deleted.

## Out of Scope

Merchant, collector, referral, buyer and pharmacy user types; collector commission; prediction-file import and buy cart; generics and drug types; Pre-order and negative stock; departments and designations; push-notification campaigns; a responsible person per area; several stock locations and transfers; a second SMS gateway; refunds through SSLCommerz's API; Steadfast, RedX or other courier APIs (any other courier is out until asked for); a courier-restricted product flag; importing WooCommerce customers or orders; a native mobile app for Delivery men; a cap or approval on discounts.

## Further Notes

- **Research done (2026-12-13), in `research/`:** Pathao API facts (`pathao-api.md`), live roopelle.com facts with a redirect list (`live-roopelle-site.md`, `data/woocommerce-redirects.csv`), and the Bangladesh location dataset (`bd-locations.md`, `data/bd-locations.json`).
- **Things still needed from outside before the matching tickets can finish:** Pathao production credentials, store ID and a webhook secret typed into the Pathao panel (tickets 17, 21); one real Pathao paid-invoice file with personal data removed, because its format is not public (ticket 21); an approved Muthofun promotional sender for campaigns (ticket 32). OTP and order SMS already work with the b-store Muthofun account.
- **Owner decisions before the switch-over (ticket 13):** return window (live policy 3 days, new default text 45 days); whether free delivery over Tk 2,000 is a real rule; keep or drop the 6 blog posts; how email-only live accounts move to phone sign-in; which CMS pages must exist; whether to rebuild Google, Meta and Clarity tracking; whether the Tk 70 "Inside Dhaka" Zone covers all of Dhaka district or only the 50 city Police stations (ticket 03).
- **Location data check before the switch-over (ticket 03):** someone who knows the cities checks the 29 city Police station rows marked for review in `data/bd-locations.json`, and an Admin adds the missing stations that are not upazilas (Fatullah, Siddhirganj, Ashulia and similar).
- **Infrastructure:** The backend suite needs PostgreSQL and Redis. On WSL with Docker, the 1,600-product queue import exceeded its 120-second test limit. An isolated run with a longer polling window and deadline completed in 171 seconds and passed the original count and category assertions. CI with native service containers is the reference run.
- **The storefront switch-over (ticket 13) is a one-way door.** After it, WooCommerce is retired and opening stock is counted. Do it after a dry run on staging with the real catalogue.
- **Medigo reference.** Report files with screen-level detail are in the separate scratch folder `.scratch/medigo/` (orders/delivery/returns; reports/purchase; accounts/catalogue/settings; dashboard/users). Treat them as reference only; they describe a B2B marketplace, not Roopelle.
