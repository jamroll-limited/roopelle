import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
const pages = ['/', '/shop', '/product/fixture-11', '/cart', '/checkout', '/my-account', '/track-order'];
for (const width of [1920, 1440, 1280, 1024, 768, 430, 390, 360]) test(`no horizontal overflow at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  for (const p of pages) { await page.goto(p); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), p).toBeLessThanOrEqual(0); }
});
test('mobile menu, filters drawer and toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/shop');
  await page.getByRole('button', { name: 'Open menu' }).click(); const m = page.getByRole('dialog', { name: 'Menu' }); await m.getByRole('button', { name: 'Categories' }).click(); await m.getByRole('link', { name: 'Hair', exact: true }).click(); await expect(page).toHaveURL(/product-category\/hair/);
  await page.getByRole('button', { name: /^Filters/ }).click(); const f = page.getByRole('dialog', { name: 'Filters' }); await f.getByRole('checkbox', { name: /On sale/ }).check(); await expect(page).toHaveURL(/onSale=true/);
  await page.keyboard.press('Escape'); await expect(f).toBeHidden(); await expect(page.getByRole('navigation', { name: 'Shortcuts' })).toBeVisible();
});
for (const p of [...pages, '/wishlist']) test(`accessibility (axe WCAG 2.2 AA) ${p}`, async ({ page }) => {
  await page.goto(p); await page.waitForLoadState('networkidle');
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target).join(' | ')}`)).toEqual([]);
});
