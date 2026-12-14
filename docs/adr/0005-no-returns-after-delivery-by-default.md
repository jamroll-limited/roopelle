# No returns after delivery by default

Goods come back only when refused at the door (full return or Partial delivery). After delivery, customers cannot return goods. An App setting "Late returns" can switch returns on later; when on, returned goods are checked fit or Unfit, and any money given back is a Refund record. We chose this because opened cosmetics cannot be resold. Supporting refunds as a normal flow would add a customer-refund ledger the business does not want to run yet.

A generic status edit cannot close a delivery. The delivery outcome records cash and kept units. If the courier reports a partial delivery without an item breakdown, an omitted line stays unknown; explicit zero returned means the Customer kept that whole line. A late Return reduces spending when checked. Reverse the Delivered count once, only when every late Return has been checked and the Customer kept nothing.
