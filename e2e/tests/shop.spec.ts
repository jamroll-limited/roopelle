import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { registerCustomer, smsCode } from './register';
const unique = () => `e2e${Date.now()}${Math.floor(Math.random() * 1e6)}@test.local`;
const addFirst = async (page: Page) => { await page.goto('/shop?inStock=true'); await page.getByRole('button', { name: /^Add to cart: / }).first().click(); await expect(page.getByRole('dialog', { name: 'Shopping cart' })).toBeVisible(); };

test('homepage shows dynamic sections and links work', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.getByTestId('product-card').count()).toBeGreaterThan(5);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Skincare' }).click();
  await expect(page).toHaveURL(/product-category\/skincare/);
  await expect(page.getByRole('heading', { level: 1, name: 'Skincare' })).toBeVisible();
});
test('search: suggestions, keyboard, results, SKU, empty', async ({ page }) => {
  await page.goto('/');
  const box = page.getByRole('combobox', { name: 'Search products' }).first();
  await box.fill('hydrating'); await expect(page.getByRole('option').first()).toBeVisible();
  await box.press('ArrowDown'); await box.press('Enter'); await expect(page).toHaveURL(/\/product\//);
  await box.fill('FX-11-50ml'); await box.press('Enter'); await expect(page).toHaveURL(/search/);
  await expect(page.getByTestId('product-card')).toHaveCount(1);
  await box.fill('zzqqxxyy'); await expect(page.getByText(/No products match/).first()).toBeVisible();
  await box.press('Enter'); await expect(page.getByText('No products match these filters.')).toBeVisible();
});
test('shop: sort, brand, price, pagination, clear', async ({ page }) => {
  await page.goto('/shop'); // admin tests add products, so the catalogue total is read, not assumed
  const total = /of [\d,]+/.exec(await page.getByTestId('result-count').innerText())![0]; expect(Number(total.replace(/\D/g, ''))).toBeGreaterThanOrEqual(1600);
  await page.getByRole('combobox', { name: 'Sort products' }).selectOption('price-asc'); await expect(page).toHaveURL(/sort=price-asc/);
  const price = async () => Number(/(?<=৳)[\d,]+\.\d{2}(?=\s*–|$)/m.exec(await page.getByTestId('product-card').first().locator('span.text-brand').first().innerText())![0].replace(/,/g, ''));
  const low = await price();
  await page.getByRole('combobox', { name: 'Sort products' }).selectOption('price-desc'); await expect(page).toHaveURL(/price-desc/);
  await expect.poll(price).toBeGreaterThan(low);
  await page.goto('/shop'); await page.getByRole('checkbox', { name: /Fixture Aurelle/ }).first().check();
  await expect(page.getByTestId('result-count')).toContainText(/of 20\d/);
  await page.getByLabel('Maximum price').first().fill('1000'); await page.getByRole('button', { name: 'Apply price' }).first().click();
  await expect(page).toHaveURL(/maxPrice=1000/); await expect(page.getByTestId('active-filters')).toContainText('Up to ৳1000');
  await page.getByRole('link', { name: 'Clear filters' }).click(); await expect(page.getByTestId('result-count')).toContainText(/of 1,6\d\d/);
  await page.getByRole('link', { name: 'Next' }).click(); await expect(page.getByTestId('result-count')).toContainText('13–24');
});
test('product: variation changes price, SKU and stock; gallery works', async ({ page }) => {
  await page.goto('/product/fixture-11');
  const price = await page.getByTestId('price').innerText();
  await page.getByText('100ml', { exact: true }).click();
  await expect(page.getByTestId('sku')).toHaveText('FX-11-100ml'); expect(await page.getByTestId('price').innerText()).not.toBe(price);
  await expect(page.getByTestId('stock')).toContainText('Only 5 left');
  const src = await page.getByTestId('main-image').getAttribute('src');
  await page.getByRole('button', { name: 'Show image 2' }).click(); await expect(page.getByTestId('main-image')).not.toHaveAttribute('src', src!);
  await page.getByRole('button', { name: 'Increase quantity' }).click(); await page.getByRole('button', { name: 'Add to cart', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Shopping cart' }); await expect(d).toContainText('Size: 100ml'); await expect(d.getByRole('group')).toContainText('2');
});
test('out of stock product cannot be added', async ({ page }) => {
  await page.goto('/product/fixture-30'); await expect(page.getByTestId('stock')).toContainText('Out of stock'); await expect(page.getByRole('button', { name: 'Add to cart', exact: true })).toBeDisabled();
});
test('cart persists, updates, removes', async ({ page }) => {
  await addFirst(page); await page.goto('/cart');
  const sub = page.getByTestId('subtotal'); const before = await sub.innerText();
  await page.getByRole('button', { name: 'Increase quantity' }).click(); await expect(sub).not.toHaveText(before);
  await page.reload(); await expect(page.getByTestId('cart-line')).toHaveCount(1);
  await page.getByRole('button', { name: /^Remove / }).click(); await expect(page.getByText('Your cart is currently empty.')).toBeVisible();
});
test('wishlist add, page, remove', async ({ page }) => {
  await page.goto('/product/fixture-3'); const main = page.getByRole('region', { name: 'Product information' });
  await main.getByRole('button', { name: /to wishlist/ }).click(); await expect(main.getByRole('button', { name: /from wishlist/ })).toBeVisible();
  await page.goto('/wishlist'); await expect(page.getByTestId('product-card')).toHaveCount(1);
  await page.getByRole('button', { name: /from wishlist/ }).click(); await expect(page.getByText('This wishlist is empty.')).toBeVisible();
});
test('guest COD checkout, validation, confirmation, tracking', async ({ page, browser }) => {
  await addFirst(page); await page.goto('/checkout');
  const email = unique(); await page.getByLabel(/^Email/).fill(email); await page.getByLabel('Full Name').fill('Test Buyer'); await page.getByLabel('Mobile Number').fill('123'); await page.getByLabel('Street address').fill('House 1, Road 2');
  await page.getByLabel('Division').selectOption('Dhaka'); await page.getByLabel('District').selectOption('Dhaka'); await expect(page.getByTestId('shipping')).toHaveText('Choose a Police station'); await page.getByLabel('Police station', { exact: true }).selectOption({ label: 'Mirpur Model' }); await expect(page.getByTestId('shipping')).toHaveText(/৳70/); await page.getByLabel('Area', { exact: true }).selectOption('Dhanmondi'); await page.getByRole('checkbox', { name: /I agree to the/ }).check();
  await page.getByRole('button', { name: 'Place order' }).click(); await expect(page.getByText(/valid Bangladeshi mobile/).first()).toBeVisible();
  await page.getByLabel('Mobile Number').fill('01712345678'); await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByTestId('order-heading')).toHaveText('Thank you for your order'); const n = await page.getByTestId('order-number').innerText();
  const other = await (await browser.newContext()).newPage(); await other.goto(`/order/${n}`); await expect(other.getByText('We can’t show this order')).toBeVisible();
  await other.goto('/track-order'); await other.getByLabel('Order number').fill(n); await other.getByLabel(/Email/).fill(email); await other.getByRole('button', { name: 'Track order' }).click(); await expect(other.getByTestId('tracking')).toContainText('Pending');
});
test('register, order history, logout, login; cart survives login', async ({ page }) => {
  await addFirst(page); const email = unique(); await registerCustomer(page, { name: 'New Person', email });
  await expect(page).toHaveURL(/\/account$/); await expect(page.getByText('You haven’t placed any orders yet.')).toBeVisible();
  await page.goto('/cart'); await expect(page.getByTestId('cart-line')).toHaveCount(1);
  await page.goto('/account'); await page.getByRole('button', { name: 'Log out' }).click(); await expect(page.getByRole('link', { name: /^Login$|Account/ }).first()).toBeVisible();
  await page.goto('/my-account'); const log = page.locator('section', { hasText: 'Remember me' }); await log.getByLabel('Email').fill(email); await log.getByLabel('Password').fill('wrongpass1'); await log.getByRole('button', { name: 'Log in' }).click(); await expect(log.getByRole('alert')).toBeVisible();
  await log.getByLabel('Password').fill('Password1'); await log.getByRole('button', { name: 'Log in' }).click(); await expect(page).toHaveURL(/\/account$/);
});
test('a customer changes their mobile number with a replacement SMS code', async ({ page }) => {
  await registerCustomer(page, { name: 'Phone Change', email: unique() });
  const details = page.getByRole('button', { name: 'Account details' });
  await details.click();
  const phone = `018${Math.floor(1e7 + Math.random() * 9e7)}`;
  await page.getByLabel('Mobile number').fill(`+88${phone}`);
  await page.getByRole('button', { name: 'Send SMS code', exact: true }).click();
  await page.getByLabel('SMS code').fill('000000');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText(/SMS code is incorrect/)).toBeVisible();
  await page.getByRole('button', { name: 'Resend SMS code' }).click();
  await expect(page.getByLabel('SMS code')).toHaveValue('');
  await page.getByLabel('SMS code').fill(await smsCode(phone, 'phone change', 2));
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByLabel('SMS code')).toHaveCount(0);
  await page.reload(); await details.click();
  await expect(page.getByLabel('Mobile number')).toHaveValue(phone);
});
test('SEO: server HTML, canonical, schema, 404, noindex on filters', async ({ request }) => {
  const h = await (await request.get('/product/fixture-5')).text();
  expect(h).toContain('"@type":"Product"'); expect(h).toContain('rel="canonical"'); expect(h).toContain('"priceCurrency":"BDT"'); expect(h).not.toContain('aggregateRating');
  expect((await request.get('/product/nope')).status()).toBe(404); expect((await request.get('/nope-page')).status()).toBe(404);
  expect(await (await request.get('/shop?brand=x')).text()).toContain('noindex'); expect(await (await request.get('/shop')).text()).not.toContain('noindex');
  expect((await (await request.get('/sitemap.xml')).text()).match(/<loc>/g)!.length).toBeGreaterThan(1600);
  expect((await request.get('/shop?minPrice=abc&page=-4&sort=evil')).status()).toBe(200);
});
test('homepage follows the Home v2 design: order, countdown, rows, quick view, hero controls', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.setViewportSize({ width: 1440, height: 900 }); await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Beauty That\s+Begins With Care/);
  expect((await page.locator('main h2').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))).toEqual(['Shop By Category', 'Shop Exclusive Savings', 'Limited Time Deals', 'New In Store', 'Skincare That Delivers Real Results', 'Best Selling Products', 'Trending Skincare Picks', 'Top Skincare Brands', 'Discover Your Perfect Skincare']);
  await expect(page.getByRole('timer')).toContainText(/2\d\s*Days/);
  const row = page.getByRole('list', { name: 'Best Selling Products' }); const next = page.getByRole('button', { name: 'Next: Best Selling Products' }); const prev = page.getByRole('button', { name: 'Previous: Best Selling Products' });
  await expect(prev).toHaveAttribute('aria-disabled', 'true'); await next.click(); await expect.poll(() => row.evaluate((e) => e.scrollLeft)).toBeGreaterThan(200); await expect(prev).toHaveAttribute('aria-disabled', 'false'); await prev.click(); await expect.poll(() => row.evaluate((e) => e.scrollLeft)).toBe(0);
  const card = page.locator('[data-section=PRODUCT_COLLECTION]').first().getByTestId('product-card').first(); await card.hover(); await card.getByRole('button', { name: /^Quick view/ }).click(); const d = page.getByRole('dialog', { name: 'Quick view' }); await expect(d).toContainText('৳1,350.00'); await d.getByRole('button', { name: 'Add to cart' }).click(); await expect(page.getByRole('dialog', { name: 'Shopping cart' })).toContainText('COSRX Salicylic'); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Show slide 2 of 3' }).click(); await expect(page.getByRole('button', { name: 'Show slide 2 of 3' })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('list', { name: 'New In Store' }).getByRole('listitem').first()).toBeVisible(); await expect(page.getByRole('contentinfo').getByRole('navigation', { name: 'Useful Links' })).toBeVisible();
});
test('checkout design: steps, edit lines, coupon without submitting, packaging, zones, other area, phone-only order', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message)); await addFirst(page); await page.goto('/checkout'); const money = async (id: string) => Number((await page.getByTestId(id).innerText()).replace(/[^\d.]/g, '') || 0);
  await expect(page.locator('[aria-current=step]')).toHaveText('Delivery'); await expect(page.getByLabel('Area', { exact: true })).toBeDisabled(); await page.getByLabel('Division').selectOption('Sylhet'); await page.getByLabel('District').selectOption('Sylhet'); await expect(page.getByRole('listitem').filter({ hasText: 'Outside Dhaka' })).toContainText('(selected)'); await page.getByLabel('Division').selectOption('Dhaka'); await page.getByLabel('District').selectOption('Dhaka'); await expect(page.getByRole('listitem').filter({ hasText: 'Inside Dhaka' })).toContainText('(selected)');
  await page.getByLabel('Have a coupon code?').fill('NOPE'); await page.getByLabel('Have a coupon code?').press('Enter'); await expect(page.getByText('This coupon code is not valid')).toBeVisible(); await expect(page).toHaveURL(/checkout$/);
  const line = page.getByTestId('checkout-line'); const one = await money('subtotal'); await line.getByRole('button', { name: 'Increase quantity' }).click(); await expect.poll(() => money('subtotal')).toBe(one * 2); await line.getByRole('button', { name: 'Decrease quantity' }).click(); await expect.poll(() => money('subtotal')).toBe(one);
  const before = await money('total'); await page.getByRole('radio', { name: 'Gift-Ready Box' }).check(); const gift = one >= 5000 ? 0 : 100; await expect.poll(() => money('total')).toBe(before + gift);
  await expect(page.getByRole('radio', { name: 'PayStation' })).toBeDisabled(); await expect(page.getByRole('radio', { name: 'Cash on delivery' })).toBeChecked();
  const a = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze(); expect(a.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target).join(' | ')}`)).toEqual([]);
  await page.getByLabel('Full Name').fill('Phone Only'); await page.getByLabel('Mobile Number').fill('01812-345678'); await page.getByLabel('Street address').fill('House 9'); await page.getByLabel('Police station', { exact: true }).selectOption({ label: 'Mirpur Model' }); await page.getByLabel('Area', { exact: true }).selectOption('Other area'); await page.getByLabel('Area name').fill('Somewhere new');
  await page.getByRole('button', { name: 'Place order' }).click(); await expect(page).toHaveURL(/checkout$/); // terms not accepted
  await page.getByRole('checkbox', { name: /permission to save/ }).check(); await page.getByRole('checkbox', { name: /I agree to the/ }).check(); await page.getByRole('button', { name: 'Place order' }).click(); await expect(page.getByText('Enter your email to receive offers')).toBeVisible(); await page.getByRole('checkbox', { name: /permission to save/ }).uncheck();
  await page.getByRole('button', { name: 'Place order' }).click(); await expect(page.getByTestId('order-heading')).toHaveText('Thank you for your order'); await expect(page.locator('[aria-current=step]')).toHaveText('Order complete'); await expect(page.getByText('Packaging: Gift-Ready Box')).toBeVisible(); await expect(page.getByText(/Somewhere new/)).toBeVisible(); const n = await page.getByTestId('order-number').innerText();
  await page.goto('/track-order'); await page.getByLabel('Order number').fill(n); await page.getByLabel(/mobile number used/).fill('01812345678'); await page.getByRole('button', { name: 'Track order' }).click(); await expect(page.getByTestId('tracking')).toContainText('Pending'); expect(errors).toEqual([]);
});
test('product page follows the video: gallery, zoom, viewer, neighbours, sections, buy bar, related row', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message)); await page.setViewportSize({ width: 1440, height: 800 }); await page.goto('/product/fixture-12'); const gallery = page.getByRole('region', { name: 'Product images' }); const main = page.getByTestId('main-image'); const src = () => main.getAttribute('src');
  const prev = gallery.getByRole('button', { name: 'Previous image' }); const next = gallery.getByRole('button', { name: 'Next image' }); await expect(prev).toBeDisabled(); const a = await src(); await next.click(); await expect(main).not.toHaveAttribute('src', a!); await gallery.getByRole('button', { name: 'Show image 3' }).click(); await expect(next).toBeDisabled(); await expect(gallery.getByRole('button', { name: 'Show image 3' })).toHaveAttribute('aria-current', 'true');
  const r = (await main.boundingBox())!; await page.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.4); await expect(main).toHaveAttribute('style', /scale\(2\)/); await page.mouse.move(5, 5); await expect(main).not.toHaveAttribute('style', /scale/);
  await gallery.getByRole('button', { name: 'Click to enlarge' }).click(); const v = page.getByRole('dialog', { name: /^Images of/ }); await expect(v).toContainText('3 / 3'); await page.keyboard.press('ArrowLeft'); await expect(v).toContainText('2 / 3'); await v.getByRole('button', { name: 'Next image' }).click(); await expect(v).toContainText('3 / 3'); await expect(v.getByRole('button', { name: 'Full screen' })).toBeVisible(); await v.getByRole('button', { name: 'Close images' }).click(); await expect(v).toBeHidden(); await expect(gallery.getByRole('button', { name: 'Click to enlarge' })).toBeFocused();
  const others = page.getByRole('navigation', { name: 'Other products' }); await others.getByRole('link', { name: /^Next product/ }).click(); await expect(page).toHaveURL(/fixture-13$/); await page.getByRole('navigation', { name: 'Other products' }).getByRole('link', { name: /^Previous product/ }).click(); await expect(page).toHaveURL(/fixture-12$/);
  const ship = page.getByText('Nationwide delivery across Bangladesh.'); await expect(ship).toBeHidden(); await page.getByRole('heading', { name: 'Shipping and Returns' }).click(); await expect(ship).toBeVisible(); await expect(page.getByText(/Inside Dhaka: /)).toContainText('৳70.00'); await page.getByRole('heading', { name: 'Product description' }).click(); await expect(page.getByText('Fixture product used for automated tests.').last()).toBeHidden();
  await expect(page.getByText('Within 45 days of purchase')).toBeVisible(); await expect(page.getByRole('link', { name: 'Share on Facebook' })).toHaveAttribute('href', /fixture-12/); await expect(page.getByText('to write a review')).toBeVisible();
  const bar = page.getByRole('region', { name: 'Buy this product' }); await page.evaluate(() => window.scrollTo(0, 0)); await expect(bar).toHaveCount(0); await page.locator('#reviews').scrollIntoViewIfNeeded(); await expect(bar).toBeVisible(); await bar.getByRole('button', { name: 'Increase quantity' }).click(); await bar.getByRole('button', { name: /^Add to cart/ }).click(); const d = page.getByRole('dialog', { name: 'Shopping cart' }); await expect(d.getByRole('group')).toContainText('2'); await page.keyboard.press('Escape');
  const row = page.getByRole('list', { name: 'You might also like' }); const nextRow = page.getByRole('button', { name: 'Next: You might also like' }).locator('visible=true'); await nextRow.click(); await expect.poll(() => row.evaluate((e) => e.scrollLeft)).toBeGreaterThan(100); await expect(page.getByRole('link', { name: 'View more' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze(); expect(axe.violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((n) => n.target).join(' | ')}`)).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 }); await page.locator('#reviews').scrollIntoViewIfNeeded(); await expect(bar).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); expect(errors).toEqual([]);
});
test('a signed-in customer reviews with stars; staff approve; it shows on the page', async ({ page, request }) => {
  await registerCustomer(page, { name: 'Star Giver', email: unique() });
  await page.goto('/product/fixture-14'); const said = `Lovely ${Date.now()}`; await page.getByLabel('Your review').fill(said); await page.getByRole('button', { name: 'Submit' }).click(); await expect(page.getByText('Choose a rating from 1 to 5 stars.')).toBeVisible(); await page.getByRole('radio', { name: '4 stars' }).check({ force: true }); await page.getByRole('button', { name: 'Submit' }).click(); await expect(page.getByText('Your review will appear after it is approved.')).toBeVisible();
  const A = 'http://localhost:4100/api/v1', O = { Origin: 'http://localhost:3101' }; await request.post(`${A}/auth/login`, { headers: O, data: { email: 'admin@e2e.local', password: 'E2eAdmin123' } }); const list = (await (await request.get(`${A}/admin/reviews`)).json()) as { id: string; body: string; rating: number }[]; const rv = list.find((x) => x.body === said)!; expect(rv.rating).toBe(4); await request.patch(`${A}/admin/reviews/${rv.id}`, { headers: O, data: { status: 'APPROVED' } });
  await expect.poll(async () => { await page.reload(); return page.getByText(said).count(); }, { timeout: 20_000 }).toBe(1); await expect(page.getByRole('img', { name: '4 out of 5 stars' })).toBeVisible(); await expect(page.getByRole('heading', { name: 'Reviews (1)' })).toBeVisible();
});
test('more than three product images: thumbnails slide with arrows, on desktop and phone', async ({ page, request }) => {
  const A = 'http://localhost:4100/api/v1', O = { Origin: 'http://localhost:3101' }; await page.setViewportSize({ width: 1440, height: 900 }); const g = page.getByRole('region', { name: 'Product images' }); const list = g.getByRole('list', { name: 'Product thumbnails' }); const more = g.getByRole('button', { name: 'More thumbnails' }); const earlier = g.getByRole('button', { name: 'Earlier thumbnails' });
  await page.goto('/product/fixture-17'); await expect(g.getByRole('button', { name: /^Show image/ })).toHaveCount(3); await expect(more).toHaveCount(0); // three fit
  await request.post(`${A}/auth/login`, { headers: O, data: { email: 'admin@e2e.local', password: 'E2eAdmin123' } }); const id = (await (await request.get(`${A}/products/fixture-18`)).json()).id; const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'); for (let n = 0; n < 3; n++) expect((await request.post(`${A}/admin/products/${id}/images`, { headers: O, multipart: { image: { name: 'a.png', mimeType: 'image/png', buffer: png } } })).ok()).toBe(true);
  await expect.poll(async () => { await page.goto('/product/fixture-18'); return g.getByRole('button', { name: /^Show image/ }).count(); }, { timeout: 20_000 }).toBe(6);
  const shown = () => list.evaluate((u) => { const b = u.getBoundingClientRect(); return [...u.children].map((c, i) => [i + 1, c.getBoundingClientRect()] as const).filter(([, r]) => r.top >= b.top - 2 && r.bottom <= b.bottom + 2 && r.left >= b.left - 2 && r.right <= b.right + 2).map(([i]) => i); });
  expect(await shown()).toEqual([1, 2, 3]); await expect(earlier).toHaveAttribute('aria-disabled', 'true'); const y = await page.evaluate(() => scrollY); await more.click(); await expect.poll(shown).toEqual([2, 3, 4]); await more.click(); await more.click(); // quick taps add up
  await expect.poll(shown).toEqual([4, 5, 6]); await expect(more).toHaveAttribute('aria-disabled', 'true');
  await g.getByRole('button', { name: 'Show image 6' }).click(); await expect(g.getByRole('button', { name: 'Next image' })).toBeDisabled(); for (let n = 0; n < 5; n++) await g.getByRole('button', { name: 'Previous image' }).click(); await expect.poll(shown).toEqual([1, 2, 3]); expect(await page.evaluate(() => scrollY)).toBe(y);
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/product/fixture-18'); await expect(more).toBeVisible(); expect((await shown()).length).toBeGreaterThanOrEqual(3); await more.click(); await more.click(); await expect.poll(shown).toContain(6); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).include('section[aria-label="Product images"]').analyze(); expect(axe.violations.map((x) => x.id)).toEqual([]);
});
