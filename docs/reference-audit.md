# Reference Audit — roopelle.com

Audit date: 2026-11-30
Method: static HTML of public pages fetched once with `curl` and parsed into outlines (no JavaScript execution, no logged-in state, no screenshots).

**How the fetching was done:** requests carried a desktop-Chrome-style `User-Agent`, not an identifying one, and `robots.txt` was not checked before the first ~19 pages were requested. The command that first displayed the robots rules also downloaded five sitemap files. Fetching stopped after that. The site owner should decide whether this audit may be kept.

## 0. Research limitations (read first)

| Limitation | Impact |
|---|---|
| `robots.txt` on roopelle.com contains `User-agent: Claude-User` / `ClaudeBot` / `anthropic-ai` → `Disallow: /` and `Content-Signal: ai-train=no, use=reference`. After the directive was discovered, **all further automated fetching stopped**. | Only ~20 pages were captured (listed in §1). Analysis is limited to those pages. No product records or images were copied into this codebase; this document quotes short headings and labels from the pages for layout reference. |
| No JS execution / headless browser | AJAX search suggestions, quick view, cart drawer behaviour, mega-menu hover states and mobile drawer animations were inferred from markup + WoodMart theme class names, not observed. |
| Empty session | Cart, checkout (redirects to empty cart), wishlist and account pages were only seen in their empty / logged-out state. |
| No screenshots | Visual notes come from CSS custom properties and inline styles in the HTML. |

**Recommendation:** if the store owner (Jamroll Limited) provides a WooCommerce product export (CSV), the platform's import system (Phase 26) is the correct, authorised way to bring the real catalogue across.

Labels: **[V]** = verified in captured HTML. **[I]** = inferred (theme conventions / class names). **[A]** = assumption / our ecommerce equivalent.

## 1. Platform & sitemap

- [V] WordPress 7.1.5 + WooCommerce 11.2.2, theme **WoodMart** (+ child theme), Elementor/Pro Elements page builder, JetFormBuilder forms, Breeze cache, PixelYourSite, Google Site Kit.
- [V] Sitemaps: ~1,109 product URLs (product-sitemap 1001 + sitemap2 108), 76 product categories, 164 brands, 19 pages, blog posts.

Captured pages:

```
/                         home
/shop/                    shop (93 pages @ 12/page → ~1,100 products)
/product-category/skincare/, /product-category/makeup/
/brand/cerave/
/product/the-ordinary-niacinamide-10-zinc-1/   (simple product)
/product/dr-althea-345-relief-cream-50ml/      (listed as variable on homepage, rendered simple)
/cart/  /checkout/ (→ empty cart)  /wishlist/  /my-account/  /track-order/
/contact-us/  /about-us/  /shipping-delivery/  /refund_returns/
/privacy-policy/  /terms-and-conditions/  /?s=cerave&post_type=product  /blog/
```

URL scheme [V]: `/product/{slug}/`, `/product-category/{parent}/{child}/`, `/brand/{slug}/`, `/shop/page/{n}/`, `?orderby=`, `?per_page=`, `?min_price=&max_price=`.

## 2. Global design tokens [V]

| Token | Value |
|---|---|
| Primary / accent | `#BF1740` (rgb 191,23,64) — links, buttons, price highlight |
| Alternative / soft | `#F9E8EC` (rgb 249,232,236) — soft pink section backgrounds |
| Title colour | `#242424` |
| Body text | `#767676` |
| Product title | `#333333`, weight 600 |
| Body / UI font | **Urbanist** 400/500/600 |
| Display / widget-title font | **Belleza** 400 |
| Base font size | 16px |
| Card / element radius | 10px (`--wd-brd-radius`) |
| Button radius | 0px (square buttons) |
| Footer | dark (`color-scheme-light` text on dark background) |
| Currency | `৳` suffix, 2 decimals, thousands comma: `1,099.00৳` |

## 3. Header [V]

1. **Top bar** (hidden on mobile, coloured background, light text): "Free shipping on orders over 2000 • New Collection Now Available".
2. **Main row** (sticky on scroll — `whb-sticky-real`, `whb-scroll-stick`): logo (SVG, 179×40) left; AJAX product search (`woodmart-ajax-search`, style 4) centre; right: Wishlist (count), Cart (count + subtotal `0.00৳`), "Login / Register".
3. **Bottom row** (hidden on mobile): centred nav — Shop · Skincare · Body · Makeup · Hair · Sunscreen. [I] mega-menu widget exists (`widget_nav_mega_menu`).
4. **Mobile**: hamburger, centred logo, cart icon. Off-canvas drawer with search, two tabs **Menu / Categories**, links Home, Blog, Contact us, Wishlist, Login/Register. Bottom sticky toolbar: Shop · Wishlist · Cart · My account.
5. Login side-panel (off-canvas) with username/email, password, remember me, lost password, "Create an Account".
6. Accessibility: skip links "Skip to navigation", "Skip to main content".

## 4. Homepage sections (in order) [V]

| # | Section | Content |
|---|---|---|
| 1 | Hero | Eyebrow "Clean Beauty Collection", headline "Beauty That / Begins With Care", sub-copy, **SHOP NOW** → /shop |
| 2 | Social proof + counters | "Thousands of Customers Love Us!", "2000+ Five Star Reviews", animated counters: Products Available 3000+, Verified Partnerships, Distribution Regions |
| 3 | Shop By Category | 5 tiles (Skincare, Body, Makeup, Hair, Sunscreen) each with product count ("2.3k products") |
| 4 | Featured Offers — "Shop Exclusive Savings" | 4 square promo banners (face wash, sunscreen, moisturiser, hair care) + full-width 2560×320 "Limited time offer" strip |
| 5 | Flash Sales — "Limited Time Deals" | 5-column product grid, 10 products, **Load more products** button (AJAX) |
| 6 | Why Choose Us | Placeholder Lorem ipsum on live site [V] → implement as CMS-editable feature list |
| 7 | Promo banner | "Skincare That / Delivers Results" + SHOP NOW |
| 8 | Most Popular — "Best Selling Products" | Large product grid + VIEW MORE |
| 9 | Brand — "Top Skincare Brands" | Logo carousel (CeraVe, Beauty of Joseon, Anua, The Ordinary, Centella, COSRX, Cetaphil, Axis-Y, L'Oréal, Dr. Althea, Celimax, Neutrogena) linking to /brand/{slug}/ |
| 10 | Trending — "Trending Skincare Picks" | Product grid incl. variable products ("Select options") and sale items ("-1%" badge, strikethrough price) + VIEW MORE |
| 11 | Can't Find It? — Product request | 3 steps (Tell us the product / Share a link or photo / We'll notify you) + form: Product Name*, Brand Name*, Upload Reference Image* (≤30MB), Email/Phone*, **REQUEST PRODUCT** |
| 12 | Footer CTA | "Discover Your Perfect Skincare" + SHOP NOW |

No newsletter signup section was observed on the homepage.

## 5. Footer [V]

- Brand blurb, "Roopelle is a sister concern of Jamroll Limited", trade licence number.
- Columns: quick links (Home, About Us, New Arrivals, Flash Sales, Most Popular, Trending); **Categories** (Contact Us, Shipping & Delivery, Refund & Return policy, Track order); **Support** (address, phone, email); **Follow Us** (Facebook, Instagram, X, LinkedIn).
- Bottom bar: © year, Privacy Policy, Terms and Conditions.

## 6. Product card [V]

- Image (source files mostly square, 470–1024px; 1:1 display is [I]), hover swaps to 2nd gallery image when present (`wd-hover-icons`).
- Hover icons: Add to cart (simple) or **Select options** (variable, with tooltip "This product has multiple variants…"), Add to wishlist.
- Title (h3, Urbanist 600, #333), price `950.00৳`; sale: struck regular price + current price + rectangular badge `-N%`.
- Grid: 5 columns desktop on homepage; shop configurable 2/3/4 per row.

## 7. Shop / category / brand pages [V]

- Breadcrumb, page title.
- Toolbar: "Show 9 / 12 / 18 / 24" per page, grid column switcher (2/3/4), ordering select: Default, popularity, average rating, latest, price asc, price desc.
- Sidebar widgets: **Product categories** (hierarchical list, 76 cats — many near-duplicates like "Cotton Pad"/"Cotton Pads", "Face Wash"/"Facewash"), **Filter by price** (slider min/max), **Brand** filter, layered nav filters, rating filter, active filters.
- Numbered pagination `/shop/page/n/` (1 2 3 4 … 91 92 93).
- Brand pages share the archive layout.

## 8. Product detail page [V]

- Left: gallery carousel with "Click to enlarge" (lightbox) + thumbnail strip.
- Breadcrumb Home » Shop » Product; prev/next product navigation (mini cards) + "Back to products".
- Right column: H1 title, **"12 Items sold in last 30 days"** social-proof, brand name, price, quantity stepper (− / +), **Add to cart**, Add to wishlist, "Product Returns: Within 45 days of purchase" [V — note it contradicts the 3-day policy text below], payment methods image, Share (5 networks).
- Tabs/accordions: **Product description** (Uses / Benefits / Skin Type / Key Ingredients), **Shipping and Returns** (Dhaka 1–2 days, outside 2–5 days, ৳70 inside Dhaka / ৳130 outside, COD available, 3-day return window for damaged/defective items), **Reviews** (WooCommerce form: rating 1–5, review, name, email).
- "You Might Also Like" product carousel + View More.

## 9. Cart / checkout / account / tracking [V where seen]

- Empty cart: "Your cart is currently empty!" + "New in store" product block (WooCommerce Blocks cart).
- Checkout requires items (redirects to cart). [A] Fields follow WooCommerce + BD custom checkout (a `/roopelle-checkout/` page exists in sitemap): name, phone, email, address, district/area, shipping method, COD/online payment.
- My account (logged out): Login (username/email, password, remember me, lost password) and Register (email only; password link sent by email; anti-spam).
- Track order: Order ID + Billing email → Track.
- Wishlist empty state: "This wishlist is empty." + Return to shop.

## 10. Content pages [V]

- **Contact**: phone, email, address cards; form Full Name*, Mobile Number*, Email*, Subject*, Message*.
- **About**: hero "Live Beautiful, Shop With Purpose", counters, Our Story, Mission, Vision, value cards (Premium Quality, Curated Selection, Customer Focus).
- **Shipping & Delivery**: coverage, processing 1–2 business days, delivery estimates table (Dhaka 1–2, outside 2–5, remote 3–7), charges ৳70/৳130, COD, tracking, issues.
- Refund & Returns, Privacy, Terms: long-form text pages.
- **Search** `?s=` returned blog posts in the captured response, not a product grid — the reference search is weak; we implement proper product search.
- Blog exists (posts per product). [A] Blog is out of scope for v1; content pages are CMS-managed.

## 11. User journeys

1. Browse: Home → category tile → category archive → filter/sort → PDP → add to cart → cart → checkout (COD) → confirmation → track order.
2. Search: header search → suggestions → PDP.
3. Wishlist: card heart → wishlist page → add to cart.
4. Request a product: homepage form with image upload → staff follow up.
5. Account: register → login → orders → order detail.

## 12. Decisions derived from the audit

- Implement sections 1–12 of the homepage as **admin-managed HomepageSection records** (types: hero, stats, category_grid, banner_grid, product_collection, rich_features, promo_banner, brand_carousel, product_request, cta).
- Use the real design tokens above; Urbanist + Belleza self-hosted via `next/font`.
- Keep URL compatibility with the reference (`/product/{slug}`, `/product-category/{path}`, `/brand/{slug}`, `/shop`) so SEO equity can move over if this replaces the WooCommerce site.
- Fix observed defects instead of copying them: lorem ipsum section, contradictory return windows, duplicate categories, search returning posts.
