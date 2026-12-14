# Admin upgrade: gap matrix

Sources: the PRD (18 modules, six roles, 31 tables, three phases), a read-only review of the reference panel (admin.medigobd.com, 13 Dec 2026), and a source audit of this repository. The domain words follow `GLOSSARY.md`. The decisions behind each row are in `docs/adr/0001`–`0007` and in the spec (`02-spec.md`).

The reference panel is a B2B pharmacy marketplace. It collects goods from many merchants and delivers to shops. Roopelle sells its own stock to consumers, so the panel's collector, merchant and referral screens are left out. What we take from it: barcode handover, Delivery man acceptance, Cash receipts that pay oldest orders first, a numbered voucher, Pathao webhooks with paid-invoice matching, the Unfit list, drop batches with call outcomes, area-wise sales drill-down, and today and tomorrow cards grouped by Delivery date.

## How everything links

```
Supplier ──Purchase──► Batch (expiry, unit cost) ──Stock movement (+)──► on-hand stock
                                                       ▲      │
       Adjustment (reason, approval) ─────────────────┘      │ Confirm takes first-expiry-first-out
       Return: fit ──────────────────────────────────────────┘ (cost copied onto the order line)
       Return: Unfit ──► Unfit list ──► Write-off (loss) | Supplier return (cuts Supplier ledger)

Customer (unique phone) ──places──► Order: Pending ──► Rejected (SMS, reason)
   │ Success rate, tag                     └──► Confirmed (stock out, invoice no., Delivery date, SMS)
   │                                              ├─► Cancelled (before Handover; stock back to its Batch)
   │                                              └─► Packed (invoice + label barcode)
   │                                                    └─► Handed over: scan → Delivery man accepts | Pathao Consignment (SMS)
   │                                                          ├─► Delivered (SMS) / Partial delivery ─► Return of refused items
   │                                                          └─► Returned ─► Return (fit/Unfit); Missing goods → Partner ledger
   └─ outcomes update Success rate, tags, Drop customer lists, Area-wise sales, Target achievement

Delivered cash ──► Partner ledger ──Cash receipt (oldest first, voucher)──► office cash
Pathao payout (webhook | paid-invoice file) ──► settles Consignments on Pathao's Partner ledger
Supplier ledger ◄── Purchases (+) − Supplier payments − Supplier returns
Net profit = delivered sales − cost of goods (Batch cost) − Expenses − Adjustment loss
```

Every balance (Partner ledger, Supplier ledger, receivable, payable) is a running sum of entries that link back to Orders, Purchases or Payments. No screen edits a balance or a stock number directly.

## Module matrix

Status key: **Have** is usable as is, **Partial** means something exists but changes, **Missing** means nothing exists.

| # | PRD module | Reference panel | Roopelle today | Status | Gap to close | Decision | Tickets |
|---|---|---|---|---|---|---|---|
| 1 | Employees, roles, login | 25 roles, 38 designations; the permission matrix returns 403 for our account | Staff page, 6 fixed roles, 20 permission keys, read-only role endpoint, sessions keep IP and browser, last login, audit log | Partial | PRD's six roles, an editable module × action matrix, a per-employee login history screen, an action log per employee, and deactivation that ends sessions at once | Module × action keys; Admin can add roles | 01 |
| 2 | Locations | Division/district, about 500 Police stations, each with delivery charge, cost %, courier vendor and a responsible person | ShippingZone holds district name strings, ShippingMethod holds the charge; addresses are free text | Missing | Division, district and Police station lists; Zones group stations; a per-station charge and partner override; checkout and order forms accept only listed stations | Zones plus per-station override; no responsible person | 03, 13 |
| 3 | Customers | Shops as users; no success rate | Email-unique User with optional phone; customer list and detail; success shown on the order by phone lookup | Partial | Phone-unique Customer; guest checkout creates or reuses the account; cached counts; Success rate; automatic tags; Risky flag before Confirm | ADR 0003; tag thresholds editable | 04 |
| 4 | Products, categories | Drug master with MRP, company, generic and type | Products, variants, attributes, category tree, barcode and cost price on the variant, WooCommerce import | Partial | MRP on the variant; stock shown from the ledger only; set-exact stock editing removed | Stock never typed (ADR 0002) | 05, 06 |
| 5 | Manufacturers | Company list | Brand (name, logo, active, product count) | Partial | Country on Brand; product count, stock value and sales per Brand; deactivate instead of delete when products exist | Brand stays the word in the UI; the PRD's "manufacturer" maps to Brand | 05 |
| 6 | Suppliers | Supplier list (1,105); no ledger, no payments | None | Missing | Supplier list, opening balance, Supplier ledger, Pay button | — | 05, 07, 22 |
| 7 | Purchase | Prediction upload, then buy cart, then supplier invoice; no batch, expiry or payment | None | Missing | One-page Purchase with quick-add, a Batch and optional expiry per line, paid-now amount, stock in; opening stock entered as Purchases | Expiry optional; Purchase plan added | 06, 07, 31 |
| 8 | Orders | Status per item only, no manual order (create page returns 500), no reject reason | List, detail, print, bulk status, courier fields, history and notes; stock taken at checkout; cancel allowed from Shipped | Partial | New statuses (Pending, Rejected, Confirmed, Packed, Handed over, Delivered, Returned, Cancelled); stock out at Confirm; reject reasons; Delivery date; discount and charge edits logged; Order log; manual phone/FB order; Target credit | ADR 0001; cancel only before Handover | 08, 09, 10 |
| 9 | Order SMS | SMS history holds login OTPs only | Nothing; Muthofun driver copied from b-store | Partial | SMS log; five order SMS; OTP sign-in verify and reset | ADR 0007 | 02, 11 |
| 10 | Delivery and handover | Assign DM per shop and date, barcode handover scan, DM accepts, delivery outcome per Delivery ID, couriers set up as pseudo delivery men | Manual carrier and tracking fields; Shipment with tracking events | Missing | Delivery partners (in-house and Pathao); invoice and label barcodes; packing list by Delivery date; Handover scan and acceptance; Delivery man phone pages; delivered, partial and returned outcomes; Missing goods | Barcode handover; DM pages in the admin; no courier-restricted flag | 14, 15, 16, 18 |
| 11 | Pathao | Booking previewed by Delivery date; webhooks; Resync; paid invoices with collectable, fee, COD fee and payout | None | Missing | Map Police stations to Pathao areas; book Consignments; webhooks; Resync; payout matching from webhooks and file upload | Both webhooks and file upload | 17, 21 |
| 12 | Returns | Return pending, then received with missing qty; Unfit Products list | RETURN movement reason only | Missing | Return of refused items checked fit or Unfit; Unfit list; Write-off or Supplier return; Late returns setting | ADR 0005 | 23 |
| 13 | Stock adjustment | Missing, Damage, Plus, Minus; note of at least 20 characters; no approval | Instant adjust or set-exact, with a note | Partial | Batch-level adjustment; reason list; photo; Store's wait for approval; loss value report by reason | Manager or Admin applies at once | 19 |
| 14 | Payment ledgers | Pending receive (typed amount), numbered voucher, append-only DM ledger, Handover Accept Status | Order payments only | Missing | Partner ledger; Cash receipt paid oldest first; voucher; reversal; Supplier payments; Advance and Refund records | ADR 0006; refunds recorded only | 20, 22, 24 |
| 15 | Expense | None seen | None | Missing | Expense categories and entries, receipt photo, monthly report | — | 28 |
| 16 | Reports | Merchant daily, area-wise sell drill-down, DM ledger, adjustment and purchase reports | Dashboard charts only | Missing | Receivable, payable, area-wise with previous period, monthly summaries, net profit | Compare periods; no area owner | 07, 19, 28, 29 |
| 17 | Dashboard and targets | Today and tomorrow cards, handover-not-accepted and loss-sale alerts, 3-hour cache | Overview cards, sales chart, needs-attention list | Partial | Today's counts by status; delivered value sold; target bar; seven alerts with editable thresholds | Alert thresholds editable | 25, 26 |
| 18 | Drop customers | Uploaded batch, change caller, 10 outcomes, 1–5 photos required | None | Missing | System-built batches from 30/60/90-day filters; split among callers; outcomes; Recovered within 15 days | Outcome and note required, photo optional | 27 |
| 19 | Banners | — | Placement, schedule, link URL, mobile image | Partial | Link types (product, category, brand, offer page, URL); popup position; click count | — | 30 |
| 20 | Product requests | Read-only list with a bell count | Requests page, status NEW / IN_PROGRESS / RESOLVED / CLOSED | Partial | Bell count of New requests; links into the Purchase plan | Keep, with status and bell | 12, 31 |
| 21 | SMS campaign | Campaign sends app push only | None | Missing | Promotional SMS to Customers filtered by tag, area or last order, logged | Phase 3 | 32 |
| 22 | Storefront | — | Next.js shop; email sign-in; district-based shipping; COD and SSLCommerz | Partial | Police station picker; phone sign-in with OTP; checkout creates a Pending order without taking stock; WooCommerce retired | ADR 0003, 0004 | 13 |

## Code that changes behaviour (not just new screens)

- **Stock at checkout.** The checkout code takes stock (`ORDER_PLACED`) at order time. That moves to Confirm (ticket 08), and cancelling or failing an order no longer releases stock that was never taken.
- **Order statuses.** `AWAITING_PAYMENT`, `PROCESSING`, `SHIPPED`, `REFUNDED` and `FAILED` are replaced by the glossary's set; existing rows are mapped across (ticket 09). Prepaid SSLCommerz orders still wait for payment before they show up as Pending.
- **Customer identity.** `User.email` stops being unique and required; `User.phone` becomes unique and required for customers. Staff keep email sign-in (ticket 04).
- **Inventory.** `Inventory.quantity` becomes a cached total of Batch movements; the set-exact control and free adjustments are removed (tickets 06, 19).
- **Shipping.** District-string zones become Zones of Police stations; the storefront's district picker becomes a Police station picker (tickets 03, 13).

## Left out on purpose

Merchant, collector, referral, buyer and pharmacy user types; collector commission; prediction-file import and buy cart; generics and drug types; Pre-order (stock never goes negative); departments and designations; push campaigns; a responsible person per area; several stock locations; a second SMS gateway; refunds through SSLCommerz's API; Steadfast or other courier APIs; importing WooCommerce customers and orders.
