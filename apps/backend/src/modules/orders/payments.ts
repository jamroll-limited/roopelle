import { BadGatewayException } from '@nestjs/common';
import { toMinor, type PaymentMethodDTO } from '@roopelle/shared';
import { config } from '../../config.js';
import type { Order, OrderAddress } from '../../generated/prisma/client.js';

export type Validation = { valid: boolean; amountMinor: number; currency: string; transactionId: string; raw: Record<string, unknown> };

export const cod = { id: 'cod' as const, label: 'Cash on delivery', description: 'Pay in cash when your order arrives.', enabled: () => true };

/** SSLCommerz hosted checkout. Card data never reaches this server. Enabled only when credentials exist. */
export const sslcommerz = {
  id: 'sslcommerz' as const,
  label: 'SSL Commerz',
  description: 'Pay securely by card, internet banking or mobile banking through SSL Commerz.',
  enabled: () => !!(config.SSLCOMMERZ_STORE_ID && config.SSLCOMMERZ_STORE_PASSWORD),
  base: () => (config.SSLCOMMERZ_SANDBOX ? 'https://sandbox.sslcommerz.com' : 'https://securepay.sslcommerz.com'),
  async init(order: Order & { addresses: OrderAddress[] }, paymentId: string, productNames: string): Promise<{ url: string; sessionKey: string }> {
    const a = order.addresses.find((x) => x.type === 'SHIPPING')!;
    const cb = `${config.PUBLIC_API_URL}/api/v1/payments/sslcommerz`;
    const body = new URLSearchParams({
      store_id: config.SSLCOMMERZ_STORE_ID!, store_passwd: config.SSLCOMMERZ_STORE_PASSWORD!, total_amount: order.grandTotal.toFixed(2), currency: order.currency, tran_id: paymentId,
      success_url: `${cb}/return`, fail_url: `${cb}/return`, cancel_url: `${cb}/return`, ipn_url: `${cb}/ipn`,
      cus_name: a.fullName, cus_email: order.email ?? (/<([^>]+)>/.exec(config.MAIL_FROM)?.[1] ?? config.MAIL_FROM), // the gateway requires one
      cus_phone: order.phone, cus_add1: a.line1, cus_city: a.city ?? a.district, cus_postcode: a.postcode ?? '0000', cus_country: 'Bangladesh',
      shipping_method: 'Courier', num_of_item: '1', ship_name: a.fullName, ship_add1: a.line1, ship_city: a.city ?? a.district, ship_postcode: a.postcode ?? '0000', ship_country: 'Bangladesh',
      product_name: productNames.slice(0, 250), product_category: 'Beauty', product_profile: 'physical-goods',
    });
    const r = await fetch(`${this.base()}/gwprocess/v4/api.php`, { method: 'POST', body, signal: AbortSignal.timeout(15_000) });
    const j = (await r.json()) as { status?: string; GatewayPageURL?: string; sessionkey?: string };
    if (j.status !== 'SUCCESS' || !j.GatewayPageURL) throw new BadGatewayException('Online payment is temporarily unavailable');
    return { url: j.GatewayPageURL, sessionKey: j.sessionkey ?? '' };
  },
  /** Never trust the callback body: ask the provider's validation API. */
  async validate(valId: string): Promise<Validation> {
    const qs = new URLSearchParams({ val_id: valId, store_id: config.SSLCOMMERZ_STORE_ID!, store_passwd: config.SSLCOMMERZ_STORE_PASSWORD!, format: 'json' });
    const r = await fetch(`${this.base()}/validator/api/validationserverAPI.php?${qs}`, { signal: AbortSignal.timeout(15_000) });
    const j = (await r.json()) as Record<string, string>;
    const ok = j.status === 'VALID' || j.status === 'VALIDATED';
    return { valid: ok, amountMinor: ok ? toMinor(j.currency_amount || j.amount) : 0, currency: j.currency_type || j.currency || '', transactionId: j.tran_id ?? '', raw: { store_amount: j.store_amount, status: j.status, bank_tran_id: j.bank_tran_id, amount: j.amount, currency: j.currency, card_type: j.card_type, risk_level: j.risk_level } };
  },
};
type PaystationReply = { status_code?: string | number; status?: string; message?: string; payment_url?: string; data?: Record<string, unknown> | null };
/** Taka from the gateway ("844.00" or 844) in minor units; 0 for anything else, which never matches an order. */
const taka = (v: unknown) => { const n = Math.round(Number(v ?? Number.NaN) * 100); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
const field = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 100) || undefined : undefined);

/**
 * PayStation hosted checkout (bKash, Nagad, cards, internet banking). The invoice number is our Payment id. Neither its return URL nor its IPN is signed,
 * so both only say "look now": `validate` asks PayStation itself. It answers "processing" for an attempt that is open and also for one the customer cancelled.
 */
export const paystation = {
  id: 'paystation' as const,
  label: 'PayStation',
  description: 'Pay securely by Credit/Debit card, Internet banking or Mobile banking through PayStation.',
  enabled: () => !!(config.PAYSTATION_MERCHANT_ID && config.PAYSTATION_PASSWORD),
  base: () => (config.PAYSTATION_SANDBOX ? 'https://sandbox.paystation.com.bd' : 'https://api.paystation.com.bd'),
  async post(path: string, body: Record<string, string>, headers: Record<string, string> = {}): Promise<PaystationReply> {
    const r = await fetch(`${this.base()}/${path}`, { method: 'POST', body: new URLSearchParams(body), headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) });
    try { return (await r.json()) as PaystationReply; } catch (cause) { throw new BadGatewayException('PayStation returned an unexpected response', { cause }); }
  },
  async init(order: Order & { addresses: OrderAddress[] }, paymentId: string, productNames: string): Promise<{ url: string; sessionKey: string }> {
    const a = order.addresses.find((x) => x.type === 'SHIPPING')!;
    const j = await this.post('initiate-payment', {
      merchantId: config.PAYSTATION_MERCHANT_ID!, password: config.PAYSTATION_PASSWORD!, invoice_number: paymentId, currency: order.currency, payment_amount: order.grandTotal.toFixed(2), pay_with_charge: '0', emi: '0',
      reference: `RP-${order.number}`, cust_name: a.fullName, cust_phone: order.phone, cust_email: order.email ?? (/<([^>]+)>/.exec(config.MAIL_FROM)?.[1] ?? config.MAIL_FROM), // the gateway requires one
      cust_address: [a.line1, a.area, a.district].filter(Boolean).join(', ').slice(0, 250), checkout_items: productNames.slice(0, 250), callback_url: `${config.PUBLIC_API_URL}/api/v1/payments/paystation/return`,
    });
    // The reason (a wrong password, say) is for the log, never for the customer.
    if (String(j.status_code) !== '200' || !j.payment_url) throw new BadGatewayException('Online payment is temporarily unavailable', { cause: `PayStation ${j.status_code}: ${j.message}` });
    return { url: j.payment_url, sessionKey: '' };
  },
  /** What PayStation says about this invoice now. Throws when it cannot be asked, so "unknown" is never read as "not paid". */
  async validate(paymentId: string): Promise<Validation> {
    const j = await this.post('transaction-status', { invoice_number: paymentId }, { merchantId: config.PAYSTATION_MERCHANT_ID! });
    if (j.status_code === undefined) throw new BadGatewayException('PayStation did not answer the payment check');
    const d = j.data ?? {}; const ok = String(j.status_code) === '200' && /^success(ful)?$/i.test(String(d.trx_status ?? '').trim());
    // A customer who also pays the gateway's charge pays more than was asked for; the order is owed what was asked. Paying less is never accepted.
    const paid = taka(d.payment_amount); const asked = taka(d.request_amount) || paid;
    return { valid: ok, amountMinor: ok ? Math.min(paid, asked) : 0, currency: 'BDT', transactionId: field(d.invoice_number) ?? '', raw: { status: field(d.trx_status), bank_tran_id: field(d.trx_id), card_type: field(d.payment_method), payer_phone: field(d.payer_mobile_no), amount: field(d.payment_amount), request_amount: field(d.request_amount), paid_at: field(d.trx_date) ?? field(d.order_date_time) } };
  },
  /** Read-only connectivity probe for Admin Settings: asks transaction-status for a non-existent invoice without creating any payment. */
  async check(): Promise<{ reachable: boolean; mode: 'sandbox' | 'production'; message: string }> {
    const mode = config.PAYSTATION_SANDBOX ? 'sandbox' : 'production';
    const j = await this.post('transaction-status', { invoice_number: `probe-${Date.now()}` }, { merchantId: config.PAYSTATION_MERCHANT_ID! });
    if (j.status_code === undefined) throw new BadGatewayException('PayStation did not answer the status check');
    if (String(j.status_code) === '1001') throw new BadGatewayException(j.message || 'PayStation rejected the merchant credentials');
    return { reachable: true, mode, message: `PayStation ${mode} API responded (${j.status_code})` };
  },
};
export const gateways = { paystation, sslcommerz };
export type GatewayId = keyof typeof gateways;
export const paymentMethods = () => [paystation, sslcommerz, cod].filter((p) => p.enabled());
/** Customers only ever see methods that work. Outside production the others are listed as unavailable, so the page can be reviewed. */
export const paymentCatalogue = (): PaymentMethodDTO[] => [paystation, sslcommerz, cod].map((p) => ({ id: p.id, label: p.label, description: p.description, available: p.enabled() })).filter((p) => p.available || config.NODE_ENV !== 'production');
