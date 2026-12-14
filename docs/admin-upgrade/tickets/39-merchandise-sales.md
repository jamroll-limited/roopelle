# 39: Category and brand sales

**What to build:** By delivery day, count kept units after returns and their value less proportional discounts; exclude delivery, packaging and tax.

**Blocked by:** 23, 29

**Status:** done

**Acceptance:** Credit primary category and each ancestor once; ignore extra categories. Grand totals count each sale once. Show this month on Brands with reporting access.

Staff with `report.view` alone see a read-only Brands table from the merchandise report. The catalog, including inactive brands and stock information, still requires `product.view`; stock value also requires `product.cost`.
