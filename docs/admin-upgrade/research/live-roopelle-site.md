# Live roopelle.com: facts for the switch-over (ticket 13)

## Summary

- The live site is WordPress 7.1.5 with WooCommerce 11.2.2 and the Woodmart theme. It has 1,108 products, 76 product categories, 164 brands and 3 tags.
- Product, category and brand paths are `/product/<slug>/`, `/product-category/<path>/` and `/brand/<slug>/`. The new storefront uses the same paths without the trailing slash. Only the trailing slash differs for most URLs.
- 200 of 1,108 product slugs are predicted to change, because the CSV import built new slugs from names. Every other product and category path is predicted to stay the same.
- Delivery charge is Tk 70 inside Dhaka and Tk 130 outside Dhaka. A "free shipping over 2000" banner shows on every page but no policy page backs it.
- The live return window is 3 days. The new storefront default text says "Within 45 days of purchase". This must be decided before the switch.
- Everything below was read with plain GET requests on 2026-12-13. No form was submitted, no cart was made, nothing was logged in. New-site `new_path` values are predictions from the repo code, not database reads.

## Findings

### 1. URL patterns and counts

All URLs below were fetched or listed on 2026-12-13. Canonical domain is `https://roopelle.com` (no `www`, https). `http://roopelle.com/` and `https://www.roopelle.com/` both return 301 to `https://roopelle.com/`. A URL without the trailing slash returns 301 to the slash version (checked on one product URL).

| Type | Live pattern | Count | Where listed |
|---|---|---|---|
| Product | `/product/<slug>/` | 1,108 | Store API `https://roopelle.com/wp-json/wc/store/v1/products` (X-WP-Total 1108: 1,049 simple, 59 variable) |
| Product category | `/product-category/<path>/` | 76 (69 top level, 7 with a parent) | `https://roopelle.com/wp-json/wc/store/v1/products/categories`, `https://roopelle.com/product_cat-sitemap.xml` |
| Brand | `/brand/<slug>/` | 164 | `https://roopelle.com/wp-json/wc/store/v1/products/brands`, `https://roopelle.com/product_brand-sitemap.xml` |
| Product tag | `/product-tag/<slug>/` | 3 (flash-sales, trending-now, limited-time; 14 products each) | `https://roopelle.com/wp-json/wc/store/v1/products/tags`, `https://roopelle.com/product_tag-sitemap.xml` |
| Shop | `/shop/` | 1 | `https://roopelle.com/page-sitemap.xml` |
| Pages | `/<slug>/` | 19 in the sitemap | `https://roopelle.com/page-sitemap.xml` |
| Blog posts | `/<slug>/` at the root, plus `/blog/` | 6 posts | `https://roopelle.com/post-sitemap.xml`, `https://roopelle.com/wp-json/wp/v2/posts` |
| Blog categories | `/category/<slug>/` | 5 (body, hair, makeup, skincare, sunscreen) | `https://roopelle.com/category-sitemap.xml` |
| Author | `/author/khalid/` | 1 | `https://roopelle.com/author-sitemap.xml` |
| Other sitemap entries | `/cms_block_cat/uncategorized/`, `/woodmart_slider/makeup-slider/` | 1 each | `https://roopelle.com/cms_block_cat-sitemap.xml`, `https://roopelle.com/woodmart_slider-sitemap.xml` |

Pages found in the page sitemap: `wishlist`, `my-account`, `shop`, `track-order`, `contact-us`, `terms-and-conditions`, `refund_returns`, `shipping-delivery`, `privacy-policy`, `lets-keep-in-touch`, `lets-keep-in-touch-2`, `manage-profile`, `manage-profile-2`, `roopelle-checkout`, `sss`, `checkout`, `cart`, `about-us`, plus the home page. Source: `https://roopelle.com/page-sitemap.xml`, `https://roopelle.com/wp-json/wp/v2/pages`.

Facts about the product list:

- The Store API has 1,108 unique ids and slugs. The product sitemap has 1,108 entries but only 1,106 unique URLs. Two slugs appear twice in the sitemap (`loreal-elvive-dream-long-straight-72h-straightening-conditioner-360ml`, `kodomo-gentle-soft-baby-bath-3-baby-400ml`). Two products are in the API but not in the sitemap (`lux-dream-delight-jasmine-sambac-orange-oil-fragrance-soap-165g`, `kodomo-baby-oil-0-baby-200ml`). Sources: `https://roopelle.com/product-sitemap.xml` (1,001 entries incl. `/shop/`), `https://roopelle.com/product-sitemap2.xml` (108 entries).
- 24 live product slugs contain percent-encoded Bangla text (example: `pistachio-oil-%e0%a6%aa...`). The CSV has one row per such product.
- The 1,108 live product ids equal the ids of the published rows in the repo export `docs/wc-product-export-30-11-2026-1796055817345.csv`. After HTML entities are decoded, every live product name gives the same slug as the CSV name.
- Cart and checkout: `/cart/` and `/checkout/` both end at the empty cart page. `/roopelle-checkout/` and `/sss/` are CartFlows pages with a `[cartflows_checkout]` shortcode, and they show nothing without a cart. Sources: `https://roopelle.com/cart/`, `https://roopelle.com/checkout/`, `https://roopelle.com/roopelle-checkout/`, `https://roopelle.com/sss/`.
- `/faq`, `/faqs`, `/shipping-policy` and `/return-policy` return HTTP 404 on the live site. The live 404 page returns a real 404 status. The new storefront footer links to `/faq`. Source: `https://roopelle.com/faq`.
- Bangla copy for shipping and refund sits on the same URL below the English text. There are no separate Bangla URLs. Sources: `https://roopelle.com/shipping-delivery/`, `https://roopelle.com/refund_returns/`.
- Live search is a GET form to `/?s=<text>&post_type=product`. Source: `https://roopelle.com/` (search form markup).
- Feeds exist at `/feed/` and `/comments/feed/`. Source: `https://roopelle.com/` page head.

### 2. New storefront routes (repo, read 2026-12-13)

Routes in `apps/storefront/src/app`: `/`, `/shop`, `/product/[slug]`, `/product-category/[...path]`, `/brand/[slug]`, `/cart`, `/checkout`, `/my-account`, `/account`, `/track-order`, `/wishlist`, `/search` (query `q`), `/contact-us`, `/order/[number]`, `/forgot-password`, `/reset-password`, `/verify-email`, and `/[page]` (CMS page by slug).

- There is no `/product-tag`, no `/blog`, no blog category and no author route.
- The research brief gave `/products/<slug>` as an example target. The real route is `/product/<slug>` (singular). No ticket names the target path.
- `next.config.ts` has one redirect only: `/refund_returns` to `/refund-returns` (permanent). Next.js redirects with `permanent: true` use status 308. Source: `https://nextjs.org/docs/app/api-reference/config/next-config-js/redirects`.
- Next.js by default redirects a URL with a trailing slash to the one without. Source: `https://nextjs.org/docs/app/api-reference/config/next-config-js/trailingSlash`.
- Next.js `redirects` match the source path case-insensitively. Source: `https://nextjs.org/docs/app/api-reference/config/next-config-js/redirects`.
- The footer links to `/about-us`, `/faq`, `/shipping-delivery`, `/refund-returns`, `/terms-and-conditions`, `/privacy-policy`. These resolve only if a CMS page with that slug exists. I did not check the database, so whether these pages exist is [UNVERIFIED].

### 3. How new slugs are made (so `new_path` can be predicted)

- Product slug: `uniqueSlug(slugify(name))` in `apps/backend/src/modules/admin/products.service.ts`. The CSV has no Slug column, so the importer builds the slug from the product name. A duplicate gets `-2`, `-3` in import order. Source: `docs/woocommerce-product-migration.md` ("slugs made from the names, so old product addresses may differ and need redirects").
- `slugify` (`packages/shared/src/slug.ts`) removes accents, drops apostrophes, turns `&` into ` and `, and turns every other non-letter, non-digit into `-`. It cuts at 180 characters.
- Category path: each name in the `A > B` chain is slugified and joined with `/`. Brand slug: `slugify(name)`.
- Products without a price in the CSV become DRAFT and are not on the storefront. One live product (id 8569, "Simple Daily Skin Detox Purifying Gel Wash 150ml") is in that state. One CSV row (id 8606, no name) failed to import.
- The import report (`reportCsv` in `apps/backend/src/modules/imports/imports.service.ts`) already maps `Source product ID` to the final `/product/<slug>`. That is the exact source for a real redirect map. [INFERENCE] My `new_path` values were simulated from the CSV instead, because the database was not available to me (the local API on port 4000 returned HTML for `/api/v1/...`).

### 4. Redirect rules (pattern level) and match counts

File: `docs/admin-upgrade/research/data/woocommerce-redirects.csv`. Columns: `old_url,type,slug,wc_id,name,new_path,match`. It has 1,383 rows, one per live URL found. Names are HTML-decoded. Bangla slugs stay percent-encoded as on the live site. 1,361 rows have a `new_path`. 22 rows have none.

| Type | Rows | slug-same | slug-differs | no new path |
|---|---|---|---|---|
| product | 1,108 | 907 | 200 | 1 (`no-public-page`, id 8569) |
| category | 76 | 74 | 1 | 1 (`uncategorized`) |
| brand | 164 | 159 | 5 | 0 |
| tag | 3 | 0 | 0 | 3 |
| page | 20 (19 in sitemap + `/blog/`) | n/a | n/a | 5 `no-equivalent`; 10 `route-equivalent`; 5 `cms-page-unverified` |
| post | 6 | n/a | n/a | 6 |
| blog category | 5 | n/a | n/a | 5 |
| author | 1 | n/a | n/a | 1 |

`match` values: `slug-same` (predicted new slug equals old slug), `slug-differs` (predicted new slug is different, so a per-row redirect is needed), `route-equivalent` (the new route exists in code), `cms-page-unverified` (new page must exist as a CMS page, not checked), `no-equivalent`, `no-public-page`. All `slug-*` matches are [INFERENCE] from the importer code and the CSV, not a database check.

Why 200 product slugs differ (counted by script):

- 117: `&` in the name. Live slug dropped it, new slug writes `and` (for example `dot-key-...` becomes `dot-and-key-...`).
- 38: the live slug is shorter or edited by hand (for example `medicube-triple-collagen-serum` against `medicube-triple-collagen-serum-55ml`).
- 24: Bangla text in the name. Live slug is percent-encoded. New slug keeps only the Latin part (example `/product/tulsi-powder-20g`).
- 19: hyphen placement (for example `carenel-...` against `care-nel-...`, `ahabha` against `aha-bha`).
- 2: duplicate-suffix swap. Id 8367 and id 1367 are the same name. Live gave `-2` to 8367. The new import gives `-2` to 1367.

Category and brand differences: `/product-category/baby-shampoo-shower-gel/` becomes `/product-category/baby-shampoo-and-shower-gel`. Five brands change: `clean-clear`, `dot-key`, `glow-lovely`, `hh`, `head-shoulders` become `clean-and-clear`, `dot-and-key`, `glow-and-lovely`, `h-and-h`, `head-and-shoulders`. The live `uncategorized` category (2 products) has no new category.

Proposed rules (for ticket 13 to build):

| Old pattern | New target | Note |
|---|---|---|
| `/product/:slug/` where slug-same (907) | `/product/:slug` | Next.js strips the trailing slash with 308. No rule needed. |
| `/product/:slug/` where slug-differs (200) | `/product/<new slug>` | One rule per CSV row. Generate from the import report, not from this CSV. |
| `/product-category/:path*/` | `/product-category/:path*` | One exception: `baby-shampoo-shower-gel`. |
| `/brand/:slug/` | `/brand/:slug` | Five exceptions above. |
| `/product-tag/:slug/` | `/shop` | [INFERENCE] There is no tag page. Each tag has only 14 products. |
| `/?s=<text>&post_type=product` | `/search?q=<text>` | Use a `has: query` rule on `/`. |
| `/refund_returns/` | `/refund-returns` | Already exists. |
| `/roopelle-checkout/`, `/sss/`, `/checkout/` | `/checkout` | Old CartFlows pages. |
| `/sitemap_index.xml`, `/wp-sitemap.xml`, and the `*-sitemap.xml` files | `/sitemap.xml` | Then submit the new sitemap in Search Console. |
| `/blog/`, the 6 post URLs, `/category/*`, `/author/*` | none | Decide: keep a blog or send to `/`. See open questions. |
| `lets-keep-in-touch*`, `manage-profile*` | none | These are email-preference pages with raw `[fka_contact_*]` shortcodes on screen. Low value. |

Notes: 24 percent-encoded Bangla sources need a test, because I did not verify how Next.js matches encoded paths [UNVERIFIED]. 200+ one-by-one redirects should be generated from data, not hand-written.

### 5. Shipping and payment (as shown to Customers)

- Charges (`https://roopelle.com/shipping-delivery/`): Inside Dhaka Tk 70. Outside Dhaka Tk 130. The page says charges "may change during promotional campaigns or based on courier service updates" and "are calculated during checkout".
- Delivery time (same page): Dhaka City 1-2 business days. Outside Dhaka 2-5 business days. Remote areas 3-7 business days. Order processing 1-2 business days. Orders on Fridays or public holidays go out the next business day.
- Coverage (same page): nationwide, including upazilas, "through trusted courier partners". The page names no Zone, no Police station and no other charge. So ticket 03's Zones start from only these two charges.
- Free shipping: the header banner on every page says "Free shipping on orders over 2000 • New Collection Now Available" (`https://roopelle.com/`). No currency is written. No policy page repeats it. The new storefront seed has "Free shipping on orders over ৳2,000" in the announcement setting (`apps/backend/prisma/seed.ts`). Whether the threshold is really enforced at checkout is [UNVERIFIED].
- COD fee: none found on any public page. COD is "available in most locations" (same page). Which locations do not have COD is not stated.
- Tracking (same page): by SMS, email or phone "where available". Delivery problems must be reported within 48 hours of receiving the parcel.
- Cart Store API shipping rates: not read, because that needs a cart and carts were not allowed.
- Payment methods: the cart page data lists three gateways: `paystation_payment_gateway`, `sslcommerz` and `cod` (title "Cash on delivery"). Source: `https://roopelle.com/cart/` (page source). The Terms page lists COD, bKash, Nagad, Rocket, debit/credit cards and bank transfer, "subject to availability". Source: `https://roopelle.com/terms-and-conditions/`.
- Currency: BDT, shown as `৳` after the number, 2 minor units. Source: Store API `prices` field.

### 6. Checkout and account fields

- Address fields come from the WooCommerce address rules in the `/cart/` page source (`https://roopelle.com/cart/`). Default fields: first name, last name, country, address line 1, address line 2 (optional), town/city (required), state, postcode, phone, email. For Bangladesh: the "state" label is "District", postcode is not required, 64 `BD-xx` districts are listed, default is `BD-13`.
- There is no division picker, no upazila picker and no Police station picker. No phone-format hint was found. The new storefront asks for full name, mobile number (placeholder `01712-345678`), district and area (source: `apps/storefront/src/components/checkout-view.tsx`).
- The live checkout form was never visible (empty cart), so extra CartFlows fields are [UNVERIFIED].
- Login (`https://roopelle.com/my-account/`): username or email plus password. Register by email only (a set-password link comes by email). There is anti-spam and a lost-password link. No phone login and no OTP. The new storefront identifies a Customer by phone number (GLOSSARY.md). So live account holders must be matched by email, which may be a gap.
- Track order (`https://roopelle.com/track-order/`): Order ID plus billing email.
- Contact form (`https://roopelle.com/contact-us/`, JetFormBuilder): full name, mobile number, email, subject, message, and a "request product" option. Business phone, email and address are on this page; I did not copy them.

### 7. Policies (what matters for Late returns and opened cosmetics)

- Refund and return (`https://roopelle.com/refund_returns/`): returns or exchanges only for wrong, damaged, expired or defective products. The Customer must contact the shop within 3 days of receiving the product. The product must be unused and unopened, unless the problem can only be seen after opening. Opened or used cosmetics, skincare and makeup are not accepted. Perfumes are not accepted after opening. Sale and clearance items are not accepted unless damaged. Photo or video proof is needed. Every return is inspected. Refund is normally paid in 5-10 business days by bKash, Nagad, Rocket, bank or the original method. COD refunds go by another method. If the Customer ordered the wrong product, an exchange "may be considered" and the Customer may pay return and re-delivery charges.
- Discrepancy: the new product page shows "Within 45 days of purchase" as the default return window next to the rule "contact us within 3 days". Sources: `apps/storefront/src/app/product/[slug]/page.tsx` (line 33, 25), `apps/backend/prisma/seed.ts` (setting `store.returnWindow`). Live policy says 3 days. The business must pick one.
- Privacy (`https://roopelle.com/privacy-policy/`): collects name, phone, email, address, billing details, order history, payment info and cookies. Does not sell data. Shares data with courier and payment gateway. Customer rights: access, correct, delete, opt out.
- The Bangla copy of shipping and refund text is on the same URL. The new CMS page must keep both languages, or the Bangla copy is lost.

### 8. SEO keep-list

- Canonical: every sampled page (home, product, category, brand, blog, post, tag) has a self-referencing canonical on `https://roopelle.com`. No `noindex` meta on those pages. Source: page source of `https://roopelle.com/`, a product page, `https://roopelle.com/product-category/skincare/`. The new storefront also sets a canonical on product, category, brand, shop and CMS pages.
- Sitemap: `https://roopelle.com/sitemap_index.xml` (Yoast SEO). `/sitemap.xml` and `/wp-sitemap.xml` end at it. It has 11 child sitemaps (post, page, product x2, category, cms_block_cat, woodmart_slider, product_brand, product_cat, product_tag, author). The new `apps/storefront/src/app/sitemap.ts` serves `/sitemap.xml` with home, `/shop`, categories, brands and products. It has no CMS pages.
- Robots (`https://roopelle.com/robots.txt`): `*` allows `/`. Disallows `wc-logs`, `woocommerce_transient_files`, `woocommerce_uploads`, `/*?add-to-cart=`, `/wp-admin/` (admin-ajax allowed). A Cloudflare managed block adds `Content-Signal` (search=yes, ai-train=no) and disallows many AI crawlers. Line `Sitemap: https://roopelle.com/sitemap_index.xml`. New `robots.ts` disallows `/cart`, `/checkout`, `/account`, `/my-account`, `/order/`, `/wishlist`, `/search`, `/api/` and points to `/sitemap.xml`. It has no AI-crawler rules. If Cloudflare stays in front, its managed block may still apply [UNVERIFIED].
- Structured data on live: Yoast JSON-LD graph (WebPage, ImageObject, BreadcrumbList, WebSite, Organization). Product with Offer and Brand on product pages. CollectionPage on category, brand, tag and blog pages. Article and Person on posts. New storefront emits Organization (all pages), Product with Offer and Brand, and BreadcrumbList. It has no WebSite or CollectionPage.
- Language: `<html lang="en-US">`, `og:locale` is `en_US`, no `hreflang` tags, no Bangla pages. New storefront `og:locale` is `en_BD`. Source: `https://roopelle.com/` page source, `apps/storefront/src/app/layout.tsx`.
- Tracking present on the live pages (type only, no IDs recorded): Google `gtag.js` through Site Kit by Google 1.191.0 (GA4 or Ads not confirmed), a Google Tag Manager noscript iframe, PixelYourSite with a Meta pixel noscript image (`facebook.com/tr`), and Microsoft Clarity. No TikTok. A text search of `apps/storefront/src` found no analytics, pixel or Clarity code. So the new site has no tracking yet.
- Live theme and plugins seen in page source: Woodmart, Elementor 4.3.6, Yoast SEO. Source: `https://roopelle.com/` meta generator tags.

## Open questions

1. Is there a Bangla page or Bangla search demand to keep? None found, so assumed no.
2. Is "Free shipping on orders over 2000" a real rule at the live checkout? No public page confirms it, and no cart was allowed. Ask the owner.
3. Which return window is right: 3 days (live policy) or 45 days (new default text)?
4. What does the live checkout add on top of the WooCommerce fields (CartFlows fields, phone rules)? It needs a real test Order by a person with permission.
5. Which locations have no COD? And is there any COD fee? None was found publicly.
6. Keep the 6 blog posts and `/blog/`, or drop them? The new storefront has no blog route. Dropping them loses 6 indexed articles.
7. Do the CMS pages `about-us`, `shipping-delivery`, `terms-and-conditions`, `privacy-policy`, `refund-returns` and `faq` exist in the new database? The footer links to them. `/faq` is a 404 on the live site, so its content has no source.
8. Real redirect map: run the import report (`Source product ID` to `Page`) against the production database and replace my predicted `new_path` for the 200 `slug-differs` rows.
9. Should the Google (GA4/Ads), Meta pixel and Clarity tracking be rebuilt on the new site? Who owns those accounts?
10. Will Cloudflare stay in front? That decides whether the AI-crawler block carries over.
11. Live accounts use email. The new site uses phone. How do existing registered Customers get across?
12. Seven categories are in the CSV but not on the live site (`baby-bar`, `baby-lotion`, `body-lotion`, `cleansing-gel`, `essential-oil`, `gel`, `glycerin`). Their CSV products are all unpublished (status -1), so I treated them as not live and gave them no row. [INFERENCE] The eighth CSV-only path, `baby-shampoo-and-shower-gel`, is the renamed live category `baby-shampoo-shower-gel`, and it is in the CSV as `slug-differs`.

## Sources

All fetched with plain GET or HEAD on 2026-12-13.

- `https://roopelle.com/`, `/shop/`, `/cart/`, `/checkout/`, `/roopelle-checkout/`, `/sss/`, `/my-account/`, `/track-order/`, `/wishlist/`, `/contact-us/`, `/about-us/`, `/lets-keep-in-touch/`, `/manage-profile/`
- `https://roopelle.com/shipping-delivery/`, `/refund_returns/`, `/terms-and-conditions/`, `/privacy-policy/`
- `https://roopelle.com/robots.txt`, `/sitemap_index.xml`, `/wp-sitemap.xml`, and the eleven child sitemaps (`post-sitemap.xml`, `page-sitemap.xml`, `product-sitemap.xml`, `product-sitemap2.xml`, `category-sitemap.xml`, `cms_block_cat-sitemap.xml`, `woodmart_slider-sitemap.xml`, `product_brand-sitemap.xml`, `product_cat-sitemap.xml`, `product_tag-sitemap.xml`, `author-sitemap.xml`)
- `https://roopelle.com/wp-json/wc/store/v1/products` (12 pages), `/products/categories`, `/products/brands`, `/products/tags`, `https://roopelle.com/wp-json/wp/v2/pages`, `/posts`, `/categories`
- One product page, one category page, one brand page, one tag page, one blog post page, and the 404 page (page source only)
- Repo (read 2026-12-13): `apps/storefront/src/app/**`, `apps/storefront/next.config.ts`, `apps/storefront/src/components/checkout-view.tsx`, `apps/storefront/src/components/footer.tsx`, `apps/backend/src/modules/admin/products.service.ts`, `apps/backend/src/modules/imports/imports.service.ts`, `apps/backend/src/modules/imports/parse.ts`, `apps/backend/prisma/seed.ts`, `packages/shared/src/slug.ts`, `docs/woocommerce-product-migration.md`, `docs/wc-product-export-30-11-2026-1796055817345.csv`, `docs/admin-upgrade/tickets/03-locations-zones-charges.md`, `GLOSSARY.md`
- `https://nextjs.org/docs/app/api-reference/config/next-config-js/redirects`
- `https://nextjs.org/docs/app/api-reference/config/next-config-js/trailingSlash`
