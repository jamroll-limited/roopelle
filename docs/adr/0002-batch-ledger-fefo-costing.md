# Stock is a batch ledger costed first-expiry-first-out

On-hand stock is the sum of signed Stock movements per Batch, and no screen edits a stock number directly. On Confirm the system takes from the Batch expiring soonest and records that Batch's unit cost on the order line. That cost drives cost of goods, net profit and the loss-sale alert. We chose per-batch cost over weighted average so expiry alerts, supplier returns and below-cost alerts all point at a real Batch. The existing per-variant `Inventory.quantity` becomes a cached total of the ledger, not the source of truth.
