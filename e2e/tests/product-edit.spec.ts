import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
const A = 'http://localhost:4100/api/v1'; const O = { Origin: 'http://localhost:3101' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const png = (n: string) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: PNG });
const id = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** A fresh simple product with no brand, description or images, made through the admin API. */
async function makeProduct(request: APIRequestContext) {
  await request.post(`${A}/auth/login`, { headers: O, data: { email: 'admin@e2e.local', password: 'E2eAdmin123' } }); const s = id();
  const r = await request.post(`${A}/admin/products`, { headers: O, data: { name: `Editable ${s}`, type: 'SIMPLE', status: 'ACTIVE', variants: [{ sku: `ED-${s}`, regularPrice: '1000', stockQuantity: 5 }] } });
  expect(r.status()).toBe(201); return (await r.json()) as { id: string; slug: string; name: string };
}
const signIn = async (page: Page, email: string, password: string) => {
  await page.goto('/my-account'); const log = page.locator('section', { hasText: 'Remember me' }); await log.getByLabel('Email').fill(email); await log.getByLabel('Password').fill(password); await log.getByRole('button', { name: 'Log in' }).click(); await expect(page).toHaveURL(/\/account$/);
};
/** Nothing staff-only on the page, and no admin API was called for it. */
const expectNoEditing = async (page: Page, slug: string) => {
  const admin: string[] = []; page.on('request', (r) => { if (r.url().includes('/api/v1/admin/') || r.headers()['next-action']) admin.push(r.url()); });
  await page.goto(`/product/${slug}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForLoadState('networkidle');
  await expect(page.locator('[data-edit]')).toHaveCount(0); await expect(page.getByRole('region', { name: 'Product editing' })).toHaveCount(0); await expect(page.getByRole('button', { name: /^(Edit|Add) (title|brand|price|variations|images|description|returns|shipping)/ })).toHaveCount(0);
  expect(admin).toEqual([]);
};

test('guests and customers see no editing on the product page', async ({ page, request }) => {
  const p = await makeProduct(request); await expectNoEditing(page, p.slug);
  await page.goto('/my-account'); const reg = page.locator('section', { hasText: 'Register' }); await reg.getByLabel('Full name').fill('Plain Customer'); await reg.getByLabel('Email').fill(`e2e${id()}@test.local`); await reg.getByLabel('Password').fill('Password1'); await reg.getByRole('button', { name: 'Create account' }).click(); await expect(page).toHaveURL(/\/account$/);
  await expectNoEditing(page, p.slug);
});

test('staff edit title, price, brand, description, images, variations and returns on the page; all of it survives a reload', async ({ page, request }) => {
  test.setTimeout(120_000);
  const p = await makeProduct(request); const name = `Edited ${id()}`; await signIn(page, 'admin@e2e.local', 'E2eAdmin123'); await page.goto(`/product/${p.slug}`);
  const bar = page.getByRole('region', { name: 'Product editing' }); await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Edit mode' }).click(); await expect(page.locator('[data-edit]')).toHaveCount(0); await bar.getByRole('button', { name: 'Edit mode' }).click(); await expect(page.getByRole('button', { name: 'Edit title' })).toBeVisible();
  const dialog = (n: string) => page.getByRole('dialog', { name: n });

  await page.getByRole('button', { name: 'Edit title' }).click(); let d = dialog('Edit title and summary'); await d.getByLabel('Product name').fill(name); await d.getByRole('button', { name: 'Save' }).click(); await expect(d).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);

  await page.getByRole('button', { name: 'Edit price' }).click(); d = dialog('Edit price and SKU'); await d.getByLabel('Regular price').fill('1200'); await d.getByLabel(/Sale price/).fill('1300'); await d.getByRole('button', { name: 'Save price' }).click();
  await expect(d.getByText('Sale price must be lower than the regular price')).toBeVisible(); await d.getByLabel(/Sale price/).fill('900'); await expect(d.getByRole('status')).toContainText('900'); await d.getByRole('button', { name: 'Save price' }).click(); await expect(d).toBeHidden();
  await expect(page.getByTestId('price')).toContainText('900'); await expect(page.getByTestId('price')).toContainText('1,200');

  await page.getByRole('button', { name: 'Add brand' }).click(); d = dialog('Edit brand'); await d.getByLabel(/Brand/).selectOption({ label: 'Fixture Aurelle' }); await d.getByRole('button', { name: 'Save brand' }).click(); await expect(d).toBeHidden();
  await expect(page.getByRole('link', { name: 'Fixture Aurelle', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Add description' }).click(); d = dialog('Edit description'); await d.getByRole('textbox', { name: /Product description/ }).fill('A light, fast-absorbing texture.'); await d.getByRole('button', { name: 'Save description' }).click(); await expect(d).toBeHidden();
  await expect(page.locator('details', { hasText: 'Product description' })).toContainText('A light, fast-absorbing texture.');

  await page.getByRole('button', { name: 'Edit images' }).click(); d = dialog('Edit images'); await d.getByLabel('Add images').setInputFiles([png('a'), png('b')]); await expect(d.getByTestId('edit-image')).toHaveCount(2);
  await d.getByRole('button', { name: 'Close edit images' }).click(); await expect(page.getByRole('button', { name: 'Show image 2' })).toBeVisible();

  await page.getByRole('button', { name: 'Edit variations' }).click(); d = dialog('Edit variations'); await d.getByLabel('Product type').selectOption('VARIABLE'); await d.getByLabel('Size', { exact: true }).check(); await d.getByRole('button', { name: 'Add variation' }).click();
  const v = d.getByTestId('edit-variant'); await v.nth(0).getByLabel('Size').selectOption('50ml');
  await v.nth(1).getByLabel('Size').selectOption('100ml'); await v.nth(1).getByLabel('Regular price').fill('1500'); await v.nth(1).getByLabel('Opening stock').fill('3');
  await v.nth(1).getByLabel('Upload an image for variation 2').setInputFiles(png('c')); await expect(v.nth(1).getByRole('radio', { name: 'Image 3' })).toBeChecked();
  await d.getByRole('button', { name: 'Save variations' }).click(); await expect(d).toBeHidden();
  await page.getByText('100ml', { exact: true }).click(); await expect(page.getByTestId('price')).toContainText('1,500'); await expect(page.getByRole('button', { name: 'Show image 3' })).toHaveAttribute('aria-current', 'true');

  await page.getByRole('button', { name: 'Edit returns', exact: true }).click(); d = dialog('Edit returns'); await expect(d.getByRole('radio', { name: /This product only/ })).toBeChecked(); await d.getByLabel(/Product returns/).fill('Within 7 days for this item'); await d.getByRole('button', { name: 'Save returns' }).click(); await expect(d).toBeHidden();
  await expect(page.getByText('Within 7 days for this item')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name); await expect(page.getByRole('link', { name: 'Fixture Aurelle', exact: true })).toBeVisible(); await expect(page.getByText('Within 7 days for this item')).toBeVisible();
  await expect(page.locator('details', { hasText: 'Product description' })).toContainText('A light, fast-absorbing texture.'); await expect(page.getByRole('button', { name: 'Show image 3' })).toBeVisible();
  await page.getByText('50ml', { exact: true }).click(); await expect(page.getByTestId('price')).toContainText('900');
  await page.getByText('100ml', { exact: true }).click(); await expect(page.getByTestId('price')).toContainText('1,500'); await expect(page.getByRole('button', { name: 'Show image 3' })).toHaveAttribute('aria-current', 'true');
  const api = await (await request.get(`${A}/products/${p.slug}`)).json(); expect([api.name, api.type, api.variants.length, api.images.length, api.returnWindow]).toEqual([name, 'VARIABLE', 2, 3, 'Within 7 days for this item']);
});
