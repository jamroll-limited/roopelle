# 35: Dashboard day cards and Current month summary

**What to build:** The Dashboard shows one card for today and one for tomorrow, by Delivery date, with the number of Customers, invoices, units and total value of the orders going out that day. Below them a Current month summary shows the month's figures as tiles: orders, Customers, units ordered, units Rejected, units Cancelled, units delivered, new Customers, units purchased, purchase amount and delivered amount.

**Blocked by:** 07, 09, 25

**Status:** done

- [x] `DashboardFiguresDTO` gains `days`: today and tomorrow (Bangladesh days) by Delivery date, each with Customers (distinct), invoices (orders with an invoice number), units and total value, counting orders that are Confirmed or later and not Rejected or Cancelled
- [x] `DashboardFiguresDTO` gains `month`: the current Bangladesh month with Total orders (placed), Total Customers (distinct, placed), Order units, Rejected units, Cancelled units, Delivered units (kept quantity), New Customers (registered), Purchase units, Purchase amount, and Delivered amount
- [x] Delivered amount is the Reports' Sold for the month (`modules/reports/sold.ts`), so the Dashboard, Reports and Targets agree
- [x] Each part follows the existing per-part permissions: order figures need Order view, money figures Report view, purchase figures Purchase view; a part the Role may not see is left out and its tiles are hidden
- [x] The figures use the Dashboard's existing cache and Refresh, and each day card links to the Orders list filtered by that Delivery date
- [x] Both blocks work at 1280px and 390px

## Comments

- **Permissions.** `days` needs Order view and its `value` also Report view (the Customers, invoices and units tiles show without it). `month.orders` needs Order view, `month.deliveredAmount` Report view, `month.purchases` Purchase view; `month` is left out when the Role has none of the three, and each tile group is hidden when its part is missing. The cache key now holds those three Permissions, so two Roles never share a payload. No Permission, Role or migration changed.
- **Rules chosen.** A day card counts orders by Delivery date in Confirmed, Packed, Handed over, Delivered, Partial delivery or Returned (not Pending, Rejected or Cancelled). Customers are distinct by user, or by phone for a guest, and staff accounts are left out; invoices are the orders with an invoice number; units are the ordered quantity; value is the order total. The month runs from the 1st to today (Dhaka days). Orders, Customers and units are of orders placed in the month; Rejected and Cancelled units are those of the orders placed in the month and now in that status; Delivered units are the kept quantity on the Reports' delivery day (`SOLD_ORDERS`); New Customers are non-staff users registered in the month; Delivered amount is `soldBetween` (the same as the `sold.month` card); Purchase units and amount are the totals of the Purchases report by Supplier.
- **Checked.** Dashboard tests (36 pass, 12 new for this ticket plus the extended Permissions test). Browser at 1280px and 390px with a seeded dev database: both blocks show, no sideways scroll, and the Today card opens `/orders?deliveryFrom=D&deliveryTo=D` listing that day's orders.
- **Refresh (ticket 49).** Refresh bypasses the five-minute figures cache. Both monthly sales figures use one Sold result. Staff accounts are not Customers; Rejected and Cancelled units are grouped by placement date.
- Partial deliveries count toward units delivered and product cost only once the kept quantities are confirmed. A courier status alone does not establish which units were sold.
