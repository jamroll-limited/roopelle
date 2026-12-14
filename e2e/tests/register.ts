import { existsSync, readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/** The e2e API has no SMS gateway key, so it prints every SMS to its log (scripts/e2e-up.sh): the code is read from there. */
const API_LOG = process.env.E2E_API_LOG ?? '/tmp/roopelle-e2e/api.log';
const codeFor = (phone: string) => {
  if (!existsSync(API_LOG)) return '';
  return [...readFileSync(API_LOG, 'utf8').matchAll(new RegExp(`to=${phone}\\s+Your Roopelle registration code is (\\d{6})`, 'g'))].at(-1)?.[1] ?? '';
};

/** Registers a customer through the storefront form: phone, SMS code, then the account details. Ends signed in on /account. */
export async function registerCustomer(page: Page, { name, email, password = 'Password1' }: { name: string; email: string; password?: string }) {
  await page.goto('/my-account');
  const reg = page.locator('section', { hasText: 'Register' });
  const phone = `017${Math.floor(1e7 + Math.random() * 9e7)}`;
  await reg.getByLabel('Mobile number').fill(phone);
  await reg.getByRole('button', { name: 'Send registration code' }).click();
  let code = '';
  await expect.poll(() => (code = codeFor(phone)), { timeout: 15_000, message: `no registration code for ${phone} in ${API_LOG}` }).not.toBe('');
  await reg.getByLabel('Full name').fill(name); await reg.getByLabel('Email').fill(email); await reg.getByLabel('SMS code').fill(code); await reg.getByLabel('Password').fill(password);
  await reg.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account$/);
}
