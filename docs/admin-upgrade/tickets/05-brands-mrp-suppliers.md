# 05: Brand details, variant MRP and Suppliers

**What to build:** Brands carry country, logo and active flag, and their list shows product count. A Brand that has products can be deactivated but not deleted. Each variant carries MRP beside its sale price, SKU and barcode. Store keeps a Supplier list (shop name, owner, phone, address, opening balance, active flag), and each Supplier page shows total purchased, total paid and balance to pay (only the opening balance until Purchases and Supplier payments exist). A system Supplier named "Opening stock" is seeded. (Brand stock value arrives with ticket 06; sales per Brand with ticket 29.)

**Blocked by:** 01

**Status:** done

- [x] An Admin can set country and logo on a Brand; the Brand list shows product count
- [x] Deleting a Brand with products is refused with a message offering deactivation; deactivated Brands disappear from storefront filters
- [x] A variant can store an MRP; the admin warns if sale price is above MRP
- [x] Store can create, edit and deactivate Suppliers; phone numbers are normalised
- [x] A Supplier's opening balance appears as the first line of their ledger and in their balance to pay
- [x] An "Opening stock" Supplier exists after migration and cannot be deleted
- [x] Supplier screens and endpoints require the matching Permissions

## Comments

- Data: migration `20261214050000_brands_mrp_suppliers` adds `Brand.country`, `ProductVariant.mrp` and the `Supplier` table, and inserts the built-in "Opening stock" Supplier (`isSystem`, id `supplier_opening_stock`); `seed.ts` upserts it too. No new Permission keys: `product.view` lists Suppliers, `supplier.edit` changes them, `ledger.view` opens the ledger, `catalog.edit` edits Brands.
- The built-in Supplier can be neither edited nor deleted (409). A Supplier with an opening balance can only be deactivated. The ledger's total purchased and total paid stay zero until Purchases (07) and Supplier payments (22) post to it.
- The sale-above-MRP check is a warning in the admin product form only; the API accepts it.
- Not built: barcode input, and CSV import of MRP.
- Tests: `apps/backend/test/suppliers.test.ts` (12 tests). Admin pages browser-checked at 1280px and 390px.
