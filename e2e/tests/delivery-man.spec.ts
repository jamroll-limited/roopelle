import { expect, test, type Page } from '@playwright/test';
// ADMIN_URL, ADMIN_EMAIL and ADMIN_PASSWORD only let the spec run against another stack; the defaults are the e2e stack.
const BASE = process.env.ADMIN_URL ?? 'http://localhost:3101';
test.use({ baseURL: BASE });
const id = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const signIn = async (page: Page, email: string, password: string) => { await page.goto('/'); await page.getByLabel('Email').fill(email); await page.getByLabel('Password', { exact: true }).fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByRole('button', { name: 'Sign in' })).toBeHidden(); };
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('an Admin adds a Delivery partner; the Delivery man sees only his three pages on a phone', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const s = id(); const name = `Rider ${s}`; const email = `rider${s}@e2e.local`; const password = 'Rider12345';

  await signIn(page, process.env.ADMIN_EMAIL ?? 'admin@e2e.local', process.env.ADMIN_PASSWORD ?? 'E2eAdmin123');
  await page.goto('/staff'); await page.getByRole('button', { name: 'Add Employee' }).click(); const e = page.getByRole('dialog', { name: 'Add Employee' });
  await e.getByLabel('Contact phone').fill('01700000000'); await e.getByLabel('Joining date').fill('2024-01-01');
  await e.getByLabel('Name').fill(name); await e.getByLabel('Email').fill(email); await e.getByLabel('Temporary password').fill(password); await e.getByLabel(/^Delivery man\b/).check(); await e.getByRole('button', { name: 'Add Employee', exact: true }).click(); await expect(e).toBeHidden();

  // A phone, signed in as the Delivery man before he is a Delivery partner: lands on the first of his three pages.
  const dm = await (await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 844 } })).newPage();
  await signIn(dm, email, password);
  await expect(dm).toHaveURL(/\/my-handovers$/); await expect(dm.getByRole('heading', { level: 1, name: 'My handovers' })).toBeVisible();
  await expect(dm.getByText('Your Employee account is not set up as a Delivery partner yet.')).toBeVisible();
  await dm.getByRole('button', { name: 'Open menu' }).click();
  await expect(dm.getByRole('navigation', { name: 'Admin' }).getByRole('link')).toHaveText(['My handovers', 'My orders', 'My ledger']);
  await dm.getByRole('button', { name: 'Close menu' }).click();

  // The Admin links him: add the in-house Delivery partner, then the Employee is no longer on offer.
  await page.goto('/delivery-partners'); await page.getByRole('button', { name: 'Add Delivery partner' }).click(); const d = page.getByRole('dialog', { name: 'Add Delivery partner' });
  await d.getByLabel('Employee').selectOption(`${name}, ${email}`); await d.getByLabel('Name').fill(name); await d.getByLabel('Phone').fill('01712345678'); await d.getByRole('button', { name: 'Save Delivery partner' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) }); await expect(row).toContainText('In-house'); await expect(row).toContainText('Active');
  await page.getByRole('button', { name: 'Add Delivery partner' }).click(); await expect(d.getByLabel('Employee').locator('option', { hasText: email })).toHaveCount(0); await page.keyboard.press('Escape');

  for (const [path, title] of [['/my-handovers', 'My handovers'], ['/my-orders', 'My orders'], ['/my-ledger', 'My ledger']] as const) {
    await dm.goto(path); await expect(dm.getByRole('heading', { level: 1, name: title })).toBeVisible(); if (path === '/my-orders') await expect(dm.getByRole('combobox', { name: 'Show' })).toBeEnabled();
    await expect(dm.locator('main [role=alert]')).toHaveCount(0); expect(await overflow(dm), path).toBeLessThanOrEqual(0);
  }
  await expect(dm.getByText('No ledger entries yet.')).toBeVisible();

  // Every other admin page is refused by the API, only his own pages answer.
  for (const url of ['/api/v1/admin/staff', '/api/v1/admin/orders', '/api/v1/admin/products', '/api/v1/admin/delivery-partners', '/api/v1/admin/overview']) expect((await dm.request.get(url)).status(), url).toBe(403);
  for (const url of ['/api/v1/admin/me/handovers', '/api/v1/admin/me/orders', '/api/v1/admin/me/ledger']) expect((await dm.request.get(url)).status(), url).toBe(200);
  await dm.goto('/delivery-partners'); await expect(dm.locator('main').getByRole('alert')).toContainText('You do not have permission'); expect(await overflow(dm)).toBeLessThanOrEqual(0);

  // Turning the partner off keeps the row (its history) and shows it as inactive.
  await page.goto('/delivery-partners'); await page.getByRole('button', { name: `Edit ${name}` }).click(); const f = page.getByRole('dialog', { name: `Edit ${name}` });
  await f.getByLabel(/^Can receive new deliveries/).uncheck(); await f.getByRole('button', { name: 'Save Delivery partner' }).click(); await expect(row).toContainText('Disabled');
});
