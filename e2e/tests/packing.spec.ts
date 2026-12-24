import { expect, request, test, type Locator, type Page } from '@playwright/test';
// ADMIN_URL, API_URL, STOREFRONT_ORIGIN, ADMIN_EMAIL and ADMIN_PASSWORD only let the spec run against another stack; the defaults are the e2e stack.
const BASE = process.env.ADMIN_URL ?? 'http://localhost:3101';
const API = process.env.API_URL ?? 'http://localhost:4100/api/v1';
const SHOP = process.env.STOREFRONT_ORIGIN ?? 'http://localhost:3100';
test.use({ baseURL: BASE });
const id = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const dhaka = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
/** Checkout needs a Police station: the first listed one of Dhaka. */
const station = async (shop: { get: (url: string) => Promise<{ json: () => Promise<unknown> }> }) => ((await (await shop.get('locations')).json()) as { districts: { name: string; stations: { id: string }[] }[] }[]).flatMap((d) => d.districts).find((d) => d.name === 'Dhaka')!.stations[0].id;
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
interface Detail { status: string; logs: { field: string; toValue: string }[] }

// Code 128 bar and space widths of symbols 0 to 105, then the stop symbol, from the specification (not from the app).
const TABLE = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
/** Reads a drawn barcode back: bar positions to widths, widths to Code 128 symbols, symbols to text; checks the start, the check symbol, the stop and the quiet zone. */
async function scan(svg: Locator) {
  const bars = await svg.locator('rect').evaluateAll((rs) => rs.map((r) => ({ x: Number(r.getAttribute('x')), w: Number(r.getAttribute('width')) })).sort((a, b) => a.x - b.x));
  const runs = bars.flatMap((b, i) => (i ? [b.x - bars[i - 1].x - bars[i - 1].w, b.w] : [b.w]));
  const symbols: number[] = []; let at = 0;
  for (; runs.length - at > 7; at += 6) symbols.push(TABLE.indexOf(runs.slice(at, at + 6).join('')));
  expect(runs.slice(at).join(''), 'stop symbol').toBe(TABLE[106]);
  const [start, ...rest] = symbols; const check = rest.pop();
  expect(start, 'start code B').toBe(104);
  expect((start + rest.reduce((s, c, i) => s + c * (i + 1), 0)) % 103, 'check symbol').toBe(check);
  expect(bars[0].x, 'quiet zone').toBeGreaterThanOrEqual(10);
  return rest.map((c) => String.fromCharCode(c + 32)).join('');
}

test('Store packs Confirmed orders from the packing list, prints invoices and labels, and reprints without repacking', async ({ page, context }) => {
  test.setTimeout(150_000);
  await context.addInitScript(() => { window.print = () => {}; }); // the print dialog is not what is under test
  const headers = { origin: new URL(BASE).origin };
  const admin = (path: string, method: 'get' | 'post', data?: unknown) => page.request[method](`/api/v1${path}`, { headers, data });
  const detail = async (orderId: string) => { const d: Detail = await (await admin(`/admin/orders/${orderId}`, 'get')).json(); return d; };

  await page.goto('/'); await page.getByLabel('Email').fill(process.env.ADMIN_EMAIL ?? 'admin@e2e.local'); await page.getByLabel('Password', { exact: true }).fill(process.env.ADMIN_PASSWORD ?? 'E2eAdmin123'); await page.getByRole('button', { name: 'Sign in' }).click();
  const nav = page.getByRole('navigation', { name: 'Admin' }); await nav.getByRole('button', { name: 'Orders' }).click(); await expect(nav.getByRole('link', { name: 'Packing list' })).toBeVisible();

  // Four Confirmed orders: three for tomorrow, one three days on.
  const sku = `PACK-${id()}`;
  const product: { variants: { id: string }[] } = await (await admin('/admin/products', 'post', { name: `Packing ${sku}`, type: 'SIMPLE', status: 'ACTIVE', variants: [{ sku, regularPrice: '1200', stockQuantity: 50 }] })).json();
  const order = async (deliveryDate?: string) => {
    const shop = await request.newContext({ baseURL: `${API}/`, extraHTTPHeaders: { origin: SHOP } });
    await shop.post('cart/items', { data: { variantId: product.variants[0].id, quantity: 2 } });
    await shop.put('cart/shipping', { data: { district: 'Dhaka' } });
    const placed = await (await shop.post('checkout', { data: { email: `pack${id()}@e2e.local`, phone: '01712345678', shippingAddress: { fullName: 'Packing Buyer', phone: '01712345678', line1: 'House 1, Road 2', area: 'Mirpur', district: 'Dhaka', policeStationId: await station(shop) }, paymentMethod: 'cod', acceptTerms: true } })).json();
    await shop.dispose();
    const found = (await (await admin(`/admin/orders?q=${placed.orderNumber}`, 'get')).json()).items.find((o: { orderNumber: string }) => o.orderNumber === placed.orderNumber);
    const confirmed = await (await admin(`/admin/orders/${found.id}/confirm`, 'post', deliveryDate ? { deliveryDate } : {})).json();
    return { id: found.id, number: placed.orderNumber, invoice: confirmed.invoiceNumber };
  };
  const [a, b, c] = [await order(), await order(), await order()]; const later = await order(dhaka(3));

  // The list: tomorrow first, then the later day; the date filter narrows it.
  await page.goto('/packing'); await expect(page.getByRole('heading', { level: 1, name: 'Packing list' })).toBeVisible();
  for (const o of [a, b, c, later]) await expect(page.getByRole('row', { name: new RegExp(o.number) })).toBeVisible();
  const tomorrow = page.getByRole('region', { name: /Tomorrow/ }).first();
  await expect(tomorrow.getByRole('row', { name: new RegExp(a.number) })).toBeVisible(); await expect(tomorrow.getByRole('row', { name: new RegExp(later.number) })).toHaveCount(0);
  await page.getByLabel('Delivery date').fill(dhaka(3));
  await expect(page.getByRole('row', { name: new RegExp(later.number) })).toBeVisible(); await expect(page.getByRole('row', { name: new RegExp(a.number) })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show all dates' }).click();

  // Print two orders: nothing is packed until the button on the print page is pressed.
  await page.getByLabel(`Select ${a.number}`).check(); await page.getByLabel(`Select ${b.number}`).check();
  const [print] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Print 2 selected' }).click()]);
  await expect(print.getByRole('button', { name: 'Print 2 orders' })).toBeVisible();
  expect((await detail(a.id)).status).toBe('CONFIRMED');
  await print.getByRole('button', { name: 'Print 2 orders' }).click();
  await expect(print.getByText(/^Packed 2/)).toBeVisible();

  for (const o of [a, b]) {
    const invoice = print.getByRole('article', { name: `Invoice ${o.invoice}` }); const label = print.getByRole('article', { name: `Label ${o.invoice}` });
    await expect(invoice).toContainText(o.number); await expect(invoice).toContainText('Packing Buyer'); await expect(invoice).toContainText(`Packing ${sku}`); await expect(invoice).toContainText('Balance Due');
    await expect(label).toContainText('Cash to collect'); await expect(label).toContainText('Delivery partner');
    expect(await scan(label.getByRole('img', { name: `Barcode of invoice number ${o.invoice}` })), 'label barcode').toBe(String(o.invoice));
    const d = await detail(o.id);
    expect(d.status).toBe('PACKED'); expect(d.logs.some((l) => l.field === 'status' && l.toValue === 'PACKED')).toBe(true);
  }
  expect(await overflow(print)).toBeLessThanOrEqual(0);
  await print.setViewportSize({ width: 390, height: 844 }); expect(await overflow(print)).toBeLessThanOrEqual(0);

  // Reprint: logged, status unchanged.
  await print.getByRole('button', { name: 'Print again' }).click(); await expect(print.getByText(/reprinted 2/)).toBeVisible();
  for (const o of [a, b]) { const d = await detail(o.id); expect(d.status).toBe('PACKED'); expect(d.logs.filter((l) => l.field === 'print')).toHaveLength(1); }
  await print.close();

  // Packed orders leave the list; the rest stay. The list also fits a phone.
  await page.reload();
  for (const o of [a, b]) await expect(page.getByRole('row', { name: new RegExp(o.number) })).toHaveCount(0);
  for (const o of [c, later]) await expect(page.getByRole('row', { name: new RegExp(o.number) })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 }); await page.reload(); await expect(page.getByRole('heading', { level: 1, name: 'Packing list' })).toBeVisible(); expect(await overflow(page)).toBeLessThanOrEqual(0);
});
