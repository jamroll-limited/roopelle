# Database architecture

PostgreSQL 16, Prisma 7. Schema: `apps/backend/prisma/schema.prisma`. One migration (`init`) with hand-written SQL at the end.

## Decisions
- **Every product has at least one variant.** Price, SKU and stock live on the variant, so cart, order and inventory code has a single path.
- **Money** is `Decimal(12,2)`; arithmetic uses integer poisha (`packages/shared/src/money.ts`).
- **Orders are snapshots**: name, SKU, price, options, image and addresses are copied. Editing a product never changes a past order.
- **Stock** changes only through `moveStock`, which writes an `InventoryMovement`. Saving a product form never overwrites stock.
- **Denormalised listing columns** (price range, sale, stock, counts, rating) are maintained by `AggregateService`.
- **Soft delete** on products only. Coupons that were used are switched off instead of deleted.
- Timestamps are `timestamptz`. Order numbers start at 100001 and are shown as `RP-100001`.

## Enforced by the database
Unique SKU, slug, coupon code, category path; one default variant per product; sale price below regular; stock not negative unless backorders are allowed; cart quantity 1–99; rating 1–5; a cart or wishlist belongs to exactly one of user or guest; one coupon use per order.

## Search
Triggers keep `Product.searchVector` (name and SKU, then brand, category, short description) and refresh it when a variant SKU, category, or brand name changes. GIN index for full text, GIN trigram index on name for typos.

## Differences from the requested model list
Added: Session, VerificationToken, RolePermission, Tag, ProductAttributeAssignment, MediaAsset, OrderStatusHistory, OrderNote, ShippingZone, ShippingMethod, PackagingOption, PromotionProduct, Page. `Settings` is `Setting` (key/value).
