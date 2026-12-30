# Feature checklist

✅ built and covered by an automated test · 🟡 built, not fully verified · ❌ not built. Updated 2026-12-01.

| Area | State | Notes |
|---|---|---|
| Registration, login, logout, password reset, roles | ✅ | |
| Email verification | 🟡 | Link works by code; not tested end to end |
| Simple and variable products, images, stock history | ✅ | |
| Scheduled sale prices | 🟡 | Refreshed every minute; not tested over time |
| Categories, brands, attributes | ✅ | |
| Search (name, SKU, brand, typo), suggestions | ✅ | |
| Filters, sorting, pagination, URL state | ✅ | Attribute filter: API built, not browser-tested |
| Quick view | ✅ | On product cards |
| Grid column switcher, "load more" button | ❌ | Observed on the reference. "View more" links instead |
| Product page (to the video reference): gallery, hover zoom, full-screen viewer, neighbours, sharing, sections, star reviews, buy bar, related row | ✅ | Payment marks show only when an online method works, or outside production |
| Wishlist, cart, merge on login, coupons | ✅ | |
| Checkout (guest and account), COD | ✅ | Built to the checkout design: packaging, coupon, District and Area (the area decides the Police station and delivery charge), terms. Email is optional; no SMS is sent |
| PayStation | 🟡 | Hosted checkout, return page, IPN and a 5-minute check of open payments. Sandbox verified; the live account is not. Shown once `PAYSTATION_MERCHANT_ID` and `PAYSTATION_PASSWORD` are set |
| Online payment (SSLCommerz) | 🟡 | Written from its public interface; **never run against the gateway**. Needs your credentials |
| Stripe | ❌ | Not added: no credentials or stated need |
| Order status rules, stock return, tracking | ✅ | Refund records only; it does not send money |
| Shipping zones and rules | ✅ | |
| Tax | ❌ | Always 0 |
| Emails | 🟡 | Order and reset emails tested with a test mailer; tracking email tested the same way; SMTP never used |
| Admin (23 screens, SKU optional), permissions, audit, own password | ✅ | Products, categories, banners and promotions are picked by name |
| Admin dashboard, order and product screens (to the owner's three PDF designs) | ✅ | Every figure comes from the database. Delivery success is this store's own history only |
| Order bulk actions, filters, CSV export, invoice and packing slip | ✅ | |
| Designed but not built: sellers, POS, affiliate, club points, wholesale, refund requests, OTP, blog, VAT, product video and PDF, external link, frequently bought, minimum quantity, courier-network data, creating, editing or deleting orders in admin, language switch | ❌ | Not shown in the interface. Each needs its own feature first |
| Reports beyond the dashboard | ❌ | |
| Product migration (CSV/XLSX/ZIP), images, reports, retry, resume | ✅ | Real WooCommerce export imported: 1,517 products, 359 variations, 1,827 images. ZIP and XLSX not used with real files |
| Homepage (Home v2 design), managed in admin | ✅ | Hero slides, countdown, scrolling rows, showcase tiles, banners. Heading font is a stand-in |
| Content pages | ✅ | **No page text exists yet**: footer links 404 until you add it |
| Newsletter | 🟡 | API only (the reference has no form) |
| Blog | ❌ | Out of scope |
| SEO: server HTML, canonical, schema, sitemap, robots, noindex | ✅ | |
| Accessibility: axe WCAG 2.2 AA on 7 store + 23 admin pages | ✅ | Automated only; no screen-reader test |
| Responsive 360–1920 px | ✅ | Store at 8 widths; admin at 390 and 1280 |
| S3 storage | 🟡 | Tested against a local stand-in; **never run against a real bucket** |
| OpenAPI / Swagger | ❌ | `api-documentation.md` instead |
| Docker images, CI, deployment | 🟡 | Never run |
| Visual comparison with roopelle.com | ❌ | The site blocks AI agents; needs the owner's approval or screenshots |
| Logo | ✅ | From the Home v2 design |
| Real catalogue | ✅ | Migrated in development. `DEMO-*` products are samples from the design |
