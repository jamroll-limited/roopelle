# API reference

Base path `/api/v1`. JSON. Money is a string with two decimals, in BDT. This table is generated from the controllers (147 endpoints); request schemas live in `packages/shared/src/schemas.ts` or next to the controller.

- **Auth:** HttpOnly cookie `rp_session`. State-changing requests must carry an allowed `Origin`, otherwise 403.
- **Errors:** `{ statusCode, message, errors?: [{ path, message }] }`. 400 validation, 401 not signed in, 403 no permission, 404 missing **or not yours**, 409 conflict (stock, price or coupon changed, already submitted), 429 rate limited.
- **Not available:** an OpenAPI/Swagger document. See feature-checklist.

## Store

| Method | Path | Access | Schema | Rate limit |
|---|---|---|---|---|
| GET | `/(no /api/v1) media/:folder/:file` | public |  |  |
| GET | `/account/addresses` | signed in |  |  |
| POST | `/account/addresses` | signed in | `addressSchema` |  |
| DELETE | `/account/addresses/:id` | signed in |  |  |
| PUT | `/account/addresses/:id` | signed in | `addressSchema` |  |
| GET | `/account/orders` | signed in |  |  |
| POST | `/account/orders/:number/cancel` | signed in |  |  |
| POST | `/account/password` | signed in | `changePasswordSchema` | 10 per 900s |
| PATCH | `/account/profile` | signed in | `updateProfileSchema` |  |
| POST | `/auth/forgot-password` | public | `forgotPasswordSchema` | 5 per 900s |
| POST | `/auth/login` | public | `loginSchema` | 10 per 900s |
| POST | `/auth/logout` | public |  |  |
| GET | `/auth/me` | public |  |  |
| POST | `/auth/register` | public | `registerSchema` | 10 per 3600s |
| POST | `/auth/reset-password` | public | `resetPasswordSchema` | 10 per 900s |
| POST | `/auth/verify-email` | public | `tokenSchema` | 10 per 900s |
| GET | `/brands` | public |  |  |
| GET | `/cart` | public |  |  |
| DELETE | `/cart/coupon` | public |  |  |
| POST | `/cart/coupon` | public | `applyCouponSchema` | 20 per 60s |
| POST | `/cart/items` | public | `addCartItemSchema` | 120 per 60s |
| DELETE | `/cart/items/:id` | public |  |  |
| PATCH | `/cart/items/:id` | public | `updateCartItemSchema` |  |
| PUT | `/cart/shipping` | public | `cartShippingSchema` |  |
| GET | `/categories` | public |  |  |
| POST | `/checkout` | public | `checkoutSchema` | 20 per 600s |
| GET | `/checkout/payment-methods` | public |  |  |
| POST | `/contact` | public | `contactRequestSchema` | 5 per 3600s |
| GET | `/delivery` | public |  |  |
| GET | `/homepage` | public |  |  |
| POST | `/newsletter` | public | `newsletterSchema` | 5 per 3600s |
| GET | `/orders/:number` | public |  | 60 per 600s |
| POST | `/orders/track` | public | `trackOrderSchema` | 15 per 600s |
| GET | `/pages/:slug` | public |  |  |
| POST | `/payments/sslcommerz/ipn` | public |  |  |
| POST | `/payments/sslcommerz/return` | public |  |  |
| POST | `/product-requests` | public | `productRequestSchema` | 5 per 3600s |
| GET | `/products` | public | `productListQuerySchema` |  |
| GET | `/products/:slug` | public |  |  |
| GET | `/products/:slug/related` | public |  |  |
| GET | `/products/:slug/reviews` | public |  |  |
| POST | `/products/:slug/reviews` | signed in | `reviewSchema` | 5 per 3600s |
| GET | `/search` | public | `productListQuerySchema` |  |
| GET | `/search/suggest` | public | `searchSuggestQuerySchema` |  |
| GET | `/settings` | public |  |  |
| GET | `/sitemap` | public |  |  |
| GET | `/wishlist` | public |  |  |
| POST | `/wishlist/items` | public | `wishlistItemSchema` | 60 per 60s |
| DELETE | `/wishlist/items/:productId` | public |  |  |

## Admin

| Method | Path | Access | Schema | Rate limit |
|---|---|---|---|---|
| GET | `/admin/attributes` | staff: `product.read` |  |  |
| POST | `/admin/attributes` | staff: `catalog.write` | `attributeInputSchema` |  |
| PUT | `/admin/attributes/:id` | staff: `catalog.write` | `attributeInputSchema` |  |
| GET | `/admin/audit` | staff: `audit.view` | `pageQuery` |  |
| GET | `/admin/banners` | staff: `content.write` |  |  |
| POST | `/admin/banners` | staff: `content.write` | `bannerInputSchema` |  |
| DELETE | `/admin/banners/:id` | staff: `content.write` |  |  |
| PUT | `/admin/banners/:id` | staff: `content.write` | `bannerInputSchema` |  |
| GET | `/admin/brands` | staff: `product.read` |  |  |
| POST | `/admin/brands` | staff: `catalog.write` | `brandInputSchema` |  |
| DELETE | `/admin/brands/:id` | staff: `catalog.write` |  |  |
| PUT | `/admin/brands/:id` | staff: `catalog.write` | `brandInputSchema` |  |
| GET | `/admin/categories` | staff: `product.read` |  |  |
| POST | `/admin/categories` | staff: `catalog.write` | `categoryInputSchema` |  |
| DELETE | `/admin/categories/:id` | staff: `catalog.write` |  |  |
| PUT | `/admin/categories/:id` | staff: `catalog.write` | `categoryInputSchema` |  |
| GET | `/admin/coupons` | staff: `promotion.write` |  |  |
| POST | `/admin/coupons` | staff: `promotion.write` | `couponInputSchema` |  |
| DELETE | `/admin/coupons/:id` | staff: `promotion.write` |  |  |
| PUT | `/admin/coupons/:id` | staff: `promotion.write` | `couponInputSchema` |  |
| GET | `/admin/customers` | staff: `customer.read` | `pageQuery` |  |
| GET | `/admin/customers/:id` | staff: `customer.read` |  |  |
| PATCH | `/admin/customers/:id` | staff: `customer.write` | `statusSchema` |  |
| GET | `/admin/dashboard` | staff: `order.read` (recent orders only) |  |  |
| GET | `/admin/dashboard/sales` | staff: `report.view` | `range=year\|month` |  |
| GET | `/admin/dashboard/status` | staff: `dashboard.view` | `range=all\|today\|week\|month` |  |
| GET | `/admin/dashboard/top` | staff: `report.view` | `by=category\|brand\|product`, `range` |  |
| GET | `/admin/homepage` | staff: `content.write` |  |  |
| POST | `/admin/homepage` | staff: `content.write` | `homepageSectionInputSchema` |  |
| DELETE | `/admin/homepage/:id` | staff: `content.write` |  |  |
| PUT | `/admin/homepage/:id` | staff: `content.write` | `homepageSectionInputSchema` |  |
| POST | `/admin/homepage/reorder` | staff: `content.write` | `orderSchema` |  |
| GET | `/admin/imports` | staff: `import.run` |  |  |
| POST | `/admin/imports` | staff: `import.run` |  |  |
| GET | `/admin/imports/:id` | staff: `import.run` |  |  |
| POST | `/admin/imports/:id/cancel` | staff: `import.run` |  |  |
| GET | `/admin/imports/:id/products` | staff: `import.run` |  |  |
| GET | `/admin/imports/:id/errors.csv` | staff: `import.run` |  |  |
| GET | `/admin/imports/:id/report.csv` | staff: `import.run` |  |  |
| POST | `/admin/imports/:id/retry-images` | staff: `import.run` |  |  |
| POST | `/admin/imports/:id/images-zip` | staff: `import.run` |  |  |
| GET | `/admin/imports/:id/errors` | staff: `import.run` |  |  |
| POST | `/admin/imports/:id/retry` | staff: `import.run` |  |  |
| POST | `/admin/imports/:id/start` | staff: `import.run` |  |  |
| POST | `/admin/imports/:id/validate` | staff: `import.run` | `validateSchema` |  |
| GET | `/admin/imports/fields` | staff: `import.run` |  |  |
| GET | `/admin/inventory/:variantId/movements` | staff: `product.read` |  |  |
| POST | `/admin/inventory/adjust` | staff: `inventory.write` | `stockAdjustmentSchema` |  |
| GET | `/admin/inventory/low-stock` | staff: `product.read` |  |  |
| POST | `/admin/media` | staff: `content.write` |  |  |
| GET | `/admin/orders` | staff: `order.read` | `orderQuery`: q, status, group, payment, courier, from, to, min, max, page, perPage |  |
| POST | `/admin/orders/bulk` | staff: `order.write` | `bulkSchema` |  |
| GET | `/admin/orders/couriers` | staff: `order.read` |  |  |
| GET | `/admin/orders/export.csv` | staff: `order.write` | `orderQuery`; 400 above 10,000 rows |  |
| GET | `/admin/orders/:id` | staff: `order.read` |  |  |
| PUT | `/admin/orders/:id/courier` | staff: `order.write` | `courierInputSchema` |  |
| GET | `/admin/orders/:id/customer` | staff: `order.read` |  |  |
| POST | `/admin/orders/:id/notes` | staff: `order.write` | `noteSchema` |  |
| POST | `/admin/orders/:id/shipments` | staff: `order.write` | `shipmentInputSchema` |  |
| PATCH | `/admin/orders/:id/status` | staff: `order.write` | `orderStatusUpdateSchema` |  |
| GET | `/admin/overview` | staff: `dashboard.view`; payments need `report.view`, top customers `customer.read`, each to-do its own permission |  |  |
| GET | `/admin/packaging` | staff: `settings.write` |  |  |
| POST | `/admin/packaging` | staff: `settings.write` | `packagingInputSchema` |  |
| PUT | `/admin/packaging/:id` | staff: `settings.write` | `packagingInputSchema` |  |
| DELETE | `/admin/packaging/:id` | staff: `settings.write` |  |  |
| GET | `/admin/pages` | staff: `content.write` |  |  |
| POST | `/admin/pages` | staff: `content.write` | `pageSchema` |  |
| PUT | `/admin/pages/:id` | staff: `content.write` | `pageSchema` |  |
| GET | `/admin/products` | staff: `product.read` | `pageQuery` |  |
| POST | `/admin/products` | staff: `product.write` | `productInputSchema` |  |
| DELETE | `/admin/products/:id` | staff: `product.delete` |  |  |
| GET | `/admin/products/lookup` | staff: `product.read` | `lookupQuery` |  |
| GET | `/admin/products/:id` | staff: `product.read` |  |  |
| PUT | `/admin/products/:id` | staff: `product.write` | `productInputSchema` |  |
| PATCH | `/admin/products/:id` | staff: `product.write` | `productPatchSchema` | Changes only the fields sent (null clears). `variants`, when sent, is the full list to keep: items with an id change only what they name, items without one are new, saved ones left out stop being sold. Used by the storefront's on-page editor. |
| POST | `/admin/products/:id/images` | staff: `product.write` |  |  |
| DELETE | `/admin/products/:id/images/:imageId` | staff: `product.write` |  |  |
| POST | `/admin/products/bulk` | staff: `product.write` | `bulkSchema` |  |
| GET | `/admin/promotions` | staff: `promotion.write` |  |  |
| POST | `/admin/promotions` | staff: `promotion.write` | `promotionSchema` |  |
| PUT | `/admin/promotions/:id` | staff: `promotion.write` | `promotionSchema` |  |
| GET | `/admin/requests/contact` | staff: `request.manage` |  |  |
| PATCH | `/admin/requests/contact/:id` | staff: `request.manage` | `requestStatus` |  |
| GET | `/admin/requests/image/:file` | staff: `request.manage` |  |  |
| GET | `/admin/requests/products` | staff: `request.manage` |  |  |
| PATCH | `/admin/requests/products/:id` | staff: `request.manage` | `requestStatus` |  |
| GET | `/admin/reviews` | staff: `request.manage` |  |  |
| PATCH | `/admin/reviews/:id` | staff: `request.manage` | `reviewStatus` |  |
| GET | `/admin/roles` | staff: `staff.manage` |  |  |
| GET | `/admin/settings` | staff: `settings.write` |  |  |
| PUT | `/admin/settings/:key` | staff: `settings.write` | `settingSchema` |  |
| POST | `/admin/shipping/methods` | staff: `settings.write` | `shippingMethodInputSchema` |  |
| PUT | `/admin/shipping/methods/:id` | staff: `settings.write` | `shippingMethodInputSchema` |  |
| GET | `/admin/shipping/zones` | staff: `settings.write` |  |  |
| POST | `/admin/shipping/zones` | staff: `settings.write` | `shippingZoneInputSchema` |  |
| PUT | `/admin/shipping/zones/:id` | staff: `settings.write` | `shippingZoneInputSchema` |  |
| GET | `/admin/staff` | staff: `staff.manage` |  |  |
| POST | `/admin/staff` | staff: `staff.manage` | `staffSchema` |  |
| PUT | `/admin/staff/:id` | staff: `staff.manage` | `rolesSchema` |  |
