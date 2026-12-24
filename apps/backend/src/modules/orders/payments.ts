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
/** In the design, but not integrated: its API documentation and credentials are needed first. */
const paystation = { id: 'paystation' as const, label: 'PayStation', description: 'Pay securely by Credit/Debit card, Internet banking or Mobile banking through PayStation.', enabled: () => false };
export const paymentMethods = () => [sslcommerz, cod].filter((p) => p.enabled());
/** Customers only ever see methods that work. Outside production the others are listed as unavailable, so the page can be reviewed. */
export const paymentCatalogue = (): PaymentMethodDTO[] => [paystation, sslcommerz, cod].map((p) => ({ id: p.id, label: p.label, description: p.description, available: p.enabled() })).filter((p) => p.available || config.NODE_ENV !== 'production');
