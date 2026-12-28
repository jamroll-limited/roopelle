# Roopelle

Roopelle sells its own cosmetics stock to consumers in Bangladesh through its website and by phone/Facebook, then delivers through in-house riders or Pathao. This glossary covers the selling, buying, delivering and money-collection language shared by the storefront and admin.

## People

**Customer**:
A person who buys from Roopelle, identified by one unique phone number; guests and registered shoppers are the same Customer.
_Avoid_: Guest record, pharmacy, buyer, user

**Employee**:
A staff member who signs into the admin with one Role.
_Avoid_: Staff user, admin user

**Role**:
A named set of Permissions given to Employees; six are seeded from the PRD (Admin, Manager, Order team, Store, Delivery man, Accounts) and an Admin can create more.

**Permission**:
One module-and-action right, such as `order.confirm` or `adjustment.approve`; a Role is ticked from these in the Role matrix screen.

**Delivery man**:
An Employee who carries parcels and collects cash; also a Delivery partner of type in-house.
_Avoid_: Rider, DM (in UI text)

## Selling

**Order**:
One customer purchase, made on the website or entered by the order team for phone/Facebook buyers.
_Avoid_: Invoice (an Order gets an invoice number only when Confirmed)

**Pending**:
An Order that has been placed but not yet checked by the order team; it holds no stock.

**Rejected**:
A Pending Order the order team refused with a reason from the list; the Customer is told by SMS.
_Avoid_: Cancelled (for orders that never got confirmed)

**Confirmed**:
An Order the order team has checked and accepted; its stock has left the shelf and it has an invoice number.

**Delivery date**:
The day an Order is planned to reach the Customer, set at Confirm (next day by default); packing, Handover and the dashboard's today/tomorrow figures are grouped by it.

**Cancelled**:
A Confirmed or Packed Order withdrawn before Handover; its stock comes back.
_Avoid_: Rejected

**Packed**:
A Confirmed Order with its invoice and label printed and goods packed.

**Handed over**:
A Packed Order a Delivery partner has taken: accepted by a Delivery man, or booked with Pathao and given a Consignment.

**Delivered**:
An Order the Customer received and paid the Delivery partner for, fully or partly.

**Partial delivery**:
A delivery where the Customer keeps some items and refuses the rest at the door; the refused items come back as a Return.

**Order log**:
The record of every change to an Order: who, when, from what to what, and why.
_Avoid_: History, audit trail (for orders)

**Returned**:
An Order whose goods came back without payment, all or in part, refused at the door; customers cannot return goods after delivery unless the Late returns setting is turned on.

**Advance**:
Money a Customer pays before delivery (bKash, Nagad, bank or cash) against an Order; the Delivery partner collects only the rest as cash on delivery.

**Refund record**:
An entry stating that money paid for an Order went back to the Customer outside the system, with amount, method and reference.
_Avoid_: Refund (as if the system moved the money)

**Success rate**:
Delivered (including Partial delivery) divided by delivered plus returned orders. A door refusal is Returned once. Rejected orders do not count. With no outcomes the rate is undefined.

**Return rate**:
Returned orders divided by all placed orders, undefined when none were placed.

**Customer tag**:
An automatic label on a Customer (New, Regular, Loyal, Risky) derived from delivered count and Success rate.

**Target**:
A monthly delivered-sales goal for the business, optionally split per order-team member or Delivery man.

**Target credit**:
The order-team member an Order counts toward: its creator for phone/Facebook orders, otherwise the Employee who confirmed it.

## Buying and stock

**Supplier**:
A shop Roopelle buys stock from.
_Avoid_: Merchant, vendor

**Purchase**:
One supplier invoice with a line per variant and Batch. It is received, passes a quality check and is approved by an Admin; only then does it enter stock and the Supplier ledger.
_Avoid_: Purchase request (PR)

**On hold**:
A Purchase whose quality check found at least one damaged unit; none of it enters stock until the Supplier replaces the damaged units and it is checked again.

**Batch**:
A quantity of one variant received together, carrying its own expiry date and unit cost.
_Avoid_: Lot

**First-expiry-first-out**:
The rule that a Confirmed Order takes stock from the Batch expiring soonest, and costs it at that Batch's unit cost.
_Avoid_: FIFO

**Stock movement**:
One signed change to a Batch's quantity caused by a Purchase, Order, Cancellation, Return, Adjustment or Supplier return; on-hand stock is the sum of movements.

**Stock card**:
The list of every Stock movement of one variant, oldest first, with the balance after each; the last balance is the on-hand stock.

**Adjustment**:
A manual stock change with a reason from the list; a Manager's or Admin's applies at once, Store's waits for their approval.
_Avoid_: Stock edit, correction

**Product request**:
A Customer's ask for a product Roopelle does not stock or has run out of; the staff bell counts New ones, and they feed the Purchase plan.

**Purchase issue**:
A Supplier offer with insufficient quantity or a different unit price. It records a quote, not stock or debt. One saved Purchase closes the offer even if fewer units were bought.

**Purchase plan**:
The to-buy list Store works from, built from variants at or below their alert level and from open Product requests; items move into a Purchase when bought.
_Avoid_: Purchase prediction, buy cart

**Unfit**:
Returned stock that cannot be sold again (damaged, or a cosmetic opened by a customer); it waits on the Unfit list until written off or returned to its Supplier.
_Avoid_: Damaged stock, bad stock

**Write-off**:
Removing Unfit stock through an approved Adjustment; it counts as loss.

**Supplier return**:
Sending Unfit stock back to its Supplier; it reduces what Roopelle owes that Supplier.

## Delivering and money

**Delivery partner**:
Whoever carries an Order to the Customer: an in-house Delivery man or a courier.
_Avoid_: Courier (for in-house riders), 3PL

**Handover**:
Giving Packed Orders to a Delivery partner: store scans each parcel's barcode into a Handover for one Delivery man, who accepts it on his phone; for Pathao, booking the Consignment is the Handover.

**Daily cutoff**:
The time each day, in Bangladesh, after which staff cannot pack or dispatch until the next cycle opens; Orders keep arriving and wait for that cycle. Only a Super Admin changes it.
_Avoid_: Closing time, shop closed

**Consignment**:
Pathao's booking for one Order, identified by Pathao's consignment ID.

**Partner ledger**:
The running balance of cash a Delivery partner owes Roopelle: collected from Customers minus charges minus cash handed to the office.

**Supplier ledger**:
The running balance Roopelle owes a Supplier: approved Purchases minus payments minus Supplier returns.

**Payment**:
Money received from a Delivery partner or paid to a Supplier; never deleted, only reversed with a note.

**Cash receipt**:
Cash a Delivery man hands to the office; Accounts enters the amount, the system pays off his oldest unpaid delivered Orders first, and a numbered voucher is printed.
_Avoid_: Settlement, deposit

**Missing goods**:
Refused goods a Delivery man reports but does not bring back; their sale value is charged to his Partner ledger and the stock is written off as Lost.

**Pathao payout**:
Pathao's paid invoice settling Consignments: amount collected minus delivery charge and COD fee; recorded from webhooks or an uploaded paid-invoice file.

**Zone**:
A group of Police stations sharing one delivery charge and default Delivery partner.
_Avoid_: Shipping zone (when meaning a location group)

**Police station**:
The smallest location an order is delivered to; at checkout the Customer picks an Area and the system sets its Police station. It decides Zone, delivery charge, default Delivery partner and area-wise sales.
_Avoid_: Thana, area, upazila

**Wallet**:
A place where Roopelle's own money sits: a cash drawer, a bank account, a mobile banking account or the payment gateway. Its balance is its opening balance plus the money that moved since.
_Avoid_: Financial account (in UI text), customer wallet

**Cashbook**:
Every line of money in and out of the Wallets, in date order; a mistake is corrected with an opposite line, never by editing.

## Follow-up

**Drop customer**:
A Customer with no Order in the last 30, 60 or 90 days.

**Incomplete order**:
A checkout where a customer entered a valid phone number with items in the cart but did not place the Order; callers follow it up and can accept it as an Order.
_Avoid_: Abandoned cart, lead (in UI text)

**Drop batch**:
A snapshot of Drop customers the system builds from a day range and optional area or Customer tag, split among callers; a Manager can move customers to another caller.

**Call outcome**:
The result an Employee records after calling a Drop customer, picked from a list, with a required note and an optional screenshot.
_Avoid_: Comment category

**Recovered**:
A Drop customer who places an Order within 15 days of being called; credited to the caller.

**Area-wise sales**:
Delivered sales per Police station for a period, shown beside the previous period of the same length with growth.

**SMS log**:
Every SMS the system sent or failed to send: number, purpose, message and gateway result; OTP codes are masked.
_Avoid_: SMS history (Medigo's name for an OTP-only list)

**SMS campaign**:
A one-off promotional SMS to Customers filtered by tag, area or last-order date, sent through the gateway and kept in the SMS log.
