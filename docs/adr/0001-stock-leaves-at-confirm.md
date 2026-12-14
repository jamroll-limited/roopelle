# Stock leaves at Confirm, not at checkout

Placing an Order (website or manual) holds no stock; stock moves out only when the order team Confirms it, and Confirm is blocked if any line is short. Most fake and duplicate orders in Bangladesh COD retail get Rejected, and deducting at checkout would make on-hand counts wrong until someone rejects them. This replaces the current checkout-time `ORDER_PLACED` deduction. The trade-off: the last units can sell twice on the website, and the order team then Rejects one order as "out of stock".
