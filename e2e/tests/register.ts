import { existsSync, readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/** The e2e API has no SMS gateway key, so it prints every SMS to its log (scripts/e2e-up.sh): the code is read from there. */
const API_LOG = process.env.E2E_API_LOG ?? '/tmp/roopelle-e2e/api.log';
export async function smsCode(phone: string, purpose: 'registration' | 'phone change', occurrence = 1) {
  const pattern = new RegExp(`to=${phone}\\s+Your Roopelle ${purpose} code is (\\d{6})`, 'g');
  let code = '';
  await expect.poll(() => {
    if (!existsSync(API_LOG)) return '';
    const matches = [...readFileSync(API_LOG, 'utf8').matchAll(pattern)];
    code = matches.length >= occurrence ? matches.at(-1)?.[1] ?? '' : '';
    return code;
  }, { timeout: 15_000, message: `no ${purpose} code for ${phone} in ${API_LOG}` }).not.toBe('');
  return code;
}

/** Registers a customer through the storefront form: phone, SMS code, then the account details. Ends signed in on /account. */
export async function registerCustomer(page: Page, { name, email, password = 'Password1' }: { name: string; email: string; password?: string }) {
  await page.goto('/my-account');
  const reg = page.locator('section', { hasText: 'Register' });
  const phone = `017${Math.floor(1e7 + Math.random() * 9e7)}`;
  await reg.getByLabel('Mobile number').fill(phone);
  await reg.getByRole('button', { name: 'Send registration code' }).click();
  const code = await smsCode(phone, 'registration');
  await reg.getByLabel('Full name').fill(name); await reg.getByLabel('Email').fill(email); await reg.getByLabel('SMS code').fill(code); await reg.getByLabel('Password').fill(password);
  await reg.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account$/);
}
