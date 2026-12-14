import { expect, request, test, type Page } from '@playwright/test';
// ADMIN_URL, API_URL, STOREFRONT_ORIGIN, ADMIN_EMAIL and ADMIN_PASSWORD only let the spec run against another stack; the defaults are the e2e stack.
const BASE = process.env.ADMIN_URL ?? 'http://localhost:3101';
const API = process.env.API_URL ?? 'http://localhost:4100/api/v1';
const SHOP = process.env.STOREFRONT_ORIGIN ?? 'http://localhost:3100';
test.use({ baseURL: BASE });
const id = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const signIn = async (page: Page, email: string, password: string) => { await page.goto('/'); await page.getByLabel('Email').fill(email); await page.getByLabel('Password', { exact: true }).fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByRole('button', { name: 'Sign in' })).toBeHidden(); };
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const taka = (v: string) => `৳${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
interface Detail { status: string; logs: { field: string; toValue: string; note: string | null }[] }
interface Tree { districts: { name: string; stations: { id: string; name: string }[] }[] }

test('Store scans Packed parcels into a Handover; the Delivery man accepts it on a phone and reports one missing', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const s = id(); const headers = { origin: new URL(BASE).origin };
  const admin = (path: string, method: 'get' | 'post', data?: unknown) => page.request[method](`/api/v1${path}`, { headers, data });
  await signIn(page, process.env.ADMIN_EMAIL ?? 'admin@e2e.local', process.env.ADMIN_PASSWORD ?? 'E2eAdmin123');

  // A Delivery man (Employee + in-house partner) and three Packed orders.
  const name = `Handover Rider ${s}`; const email = `ho${s}@e2e.local`; const password = 'Rider12345';
  const rider: { id: string } = await (await admin('/admin/staff', 'post', { phone: '01700000000', joiningDate: '2024-01-01', name, email, password, roles: ['DELIVERY_MAN'] })).json();
  await admin('/admin/delivery-partners', 'post', { kind: 'IN_HOUSE', name, phone: '01711111111', employeeId: rider.id });
  const sku = `HO-${s}`;
  const product: { variants: { id: string }[] } = await (await admin('/admin/products', 'post', { name: `Handover ${sku}`, type: 'SIMPLE', status: 'ACTIVE', variants: [{ sku, regularPrice: '1200', stockQuantity: 50 }] })).json();
  const shopApi = await request.newContext({ baseURL: `${API}/`, extraHTTPHeaders: { origin: SHOP } });
  const station = ((await (await shopApi.get('locations')).json()) as { districts: Tree['districts'] }[]).flatMap((d) => d.districts).find((d) => d.name === 'Dhaka')!.stations.find((x) => x.name === 'Mirpur Model')!;
  const order = async () => {
    const shop = await request.newContext({ baseURL: `${API}/`, extraHTTPHeaders: { origin: SHOP } });
    await shop.post('cart/items', { data: { variantId: product.variants[0].id, quantity: 1 } });
    const method = (await (await shop.put('cart/shipping', { data: { policeStationId: station.id } })).json()).selectedShippingMethodId;
    const placed = await (await shop.post('checkout', { data: { email: `ho${id()}@e2e.local`, phone: '01712345678', shippingAddress: { fullName: 'Handover Buyer', phone: '01712345678', line1: 'House 1, Road 2', area: 'Mirpur', district: 'Dhaka', policeStationId: station.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true } })).json();
    await shop.dispose();
    const found = (await (await admin(`/admin/orders?q=${placed.orderNumber}`, 'get')).json()).items.find((o: { orderNumber: string }) => o.orderNumber === placed.orderNumber);
    const confirmed = await (await admin(`/admin/orders/${found.id}/confirm`, 'post', {})).json();
    await admin('/admin/orders/print', 'post', { ids: [found.id] });
    return { id: found.id as string, number: placed.orderNumber as string, invoice: String(confirmed.invoiceNumber) };
  };
  const [a, b, c] = [await order(), await order(), await order()]; await shopApi.dispose();

  // Store, desktop: open a Handover for him.
  await page.goto('/handovers'); await expect(page.getByRole('heading', { level: 1, name: 'Handovers' })).toBeVisible();
  await page.getByRole('button', { name: 'Open a Handover' }).click(); const d = page.getByRole('dialog', { name: 'Open a Handover' });
  await d.getByLabel('Delivery man').selectOption({ label: name }); await d.getByRole('button', { name: 'Open Handover' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Handover for ${name}` })).toBeVisible();
  const scan = page.getByLabel('Scan invoice number'); const added = page.locator('main').getByRole('status'); const alert = page.locator('main').getByRole('alert'); await expect(scan).toBeFocused();

  // A scanner types the number and Enter: each good scan is counted, each bad one says why, and the box is ready again every time.
  await scan.fill(a.invoice); await scan.press('Enter'); await expect(added).toContainText(`${a.number} added`);
  await expect(scan).toHaveValue(''); await expect(scan).toBeFocused();
  await scan.fill('999999999'); await scan.press('Enter'); await expect(alert).toContainText('No order has invoice number 999999999'); await expect(scan).toHaveValue(''); await expect(scan).toBeFocused();
  await scan.fill(a.invoice); await scan.press('Enter'); await expect(alert).toContainText('already scanned into this Handover');
  await scan.fill(b.invoice); await scan.press('Enter'); await expect(added).toContainText(`${b.number} added`); await expect(alert).toHaveCount(0);
  await scan.fill(c.invoice); await scan.press('Enter'); await expect(added).toContainText(`${c.number} added`);
  await expect(page.getByRole('row', { name: new RegExp(c.number) })).toBeVisible();

  // The mis-scan is taken back; count and cash follow.
  await page.getByRole('button', { name: `Remove ${c.number}` }).click(); await expect(page.getByRole('row', { name: new RegExp(c.number) })).toHaveCount(0);
  const handoverId = page.url().split('/').pop()!; const open: { parcels: number; cashToCollect: string } = await (await admin(`/admin/handovers/${handoverId}`, 'get')).json();
  expect(open.parcels).toBe(2); await expect(page.getByText('Parcels', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText('2'); await expect(page.getByText('Cash to collect', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(taka(open.cashToCollect));
  expect((await (await admin(`/admin/orders/${c.id}`, 'get')).json() as Detail).status).toBe('PACKED');

  // Manager's list: the Handover waits, not accepted.
  await page.goto('/handovers'); const waiting = page.getByRole('row', { name: new RegExp(name) });
  await expect(waiting).toContainText('Waiting'); await expect(waiting).toContainText('2'); await expect(waiting).toContainText(/\d+ min/);

  // Store on a phone: the scan screen fits.
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto(`/handovers/${handoverId}`);
  await expect(page.getByLabel('Scan invoice number')).toBeVisible(); expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.goto('/handovers'); await expect(waiting).toBeVisible(); expect(await overflow(page)).toBeLessThanOrEqual(0);

  // The Delivery man, on a phone: sees both parcels, reports one missing, accepts the other.
  const dm = await (await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 844 } })).newPage();
  await signIn(dm, email, password); await expect(dm).toHaveURL(/\/my-handovers$/);
  const card = dm.getByRole('region', { name: /^Handover for/ }); await expect(card).toContainText('2 parcels'); await expect(card).toContainText(taka(open.cashToCollect));
  const parcel = (invoice: string) => card.getByRole('listitem').filter({ hasText: new RegExp(`^${invoice} · `) });
  await expect(parcel(a.invoice)).toBeVisible(); await expect(parcel(b.invoice)).toBeVisible(); expect(await overflow(dm)).toBeLessThanOrEqual(0);
  await parcel(b.invoice).getByLabel('I did not receive this parcel').check();
  await dm.getByLabel(`Why ${b.invoice} was not received`).fill('Box was damaged');
  await expect(card.getByRole('button', { name: 'Accept 1 of 2, report 1 missing' })).toBeVisible(); expect(await overflow(dm)).toBeLessThanOrEqual(0);
  await card.getByRole('button', { name: 'Accept 1 of 2, report 1 missing' }).click(); await expect(dm.getByText('No handovers waiting for you.')).toBeVisible();

  // Store again: accepted, the flagged parcel shows why, orders moved on, the order log tells it.
  await page.setViewportSize({ width: 1280, height: 900 }); await page.goto(`/handovers/${handoverId}`);
  await expect(page.getByText(/Accepted .* by Handover Rider/)).toBeVisible(); await expect(page.getByLabel('Scan invoice number')).toHaveCount(0);
  await expect(page.getByRole('row', { name: new RegExp(b.number) })).toContainText('Not received: Box was damaged'); await expect(page.getByRole('row', { name: new RegExp(a.number) })).toContainText('Handed over');
  await page.goto('/handovers'); await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);
  await page.getByLabel('Show').selectOption('ACCEPTED'); await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText('Accepted');
  expect((await (await admin(`/admin/orders/${a.id}`, 'get')).json() as Detail).status).toBe('HANDED_OVER');
  const flagged: Detail = await (await admin(`/admin/orders/${b.id}`, 'get')).json(); expect(flagged.logs.some((l) => l.field === 'handover' && l.toValue === 'flagged' && /Box was damaged/.test(l.note ?? ''))).toBe(true);
  await page.goto(`/orders/${b.id}`); await expect(page.getByText('did not receive this parcel')).toBeVisible();
});
