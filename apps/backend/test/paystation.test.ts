import { randomInt } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { address, boot, dhakaStationId, productBody } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const orders = t.app.get(OrdersService);
afterAll(async () => { await t.app.close(); });

/** PayStation as its sandbox answers: `state` is what transaction-status says about each invoice. */
type Trx = { trx_status: string; trx_id?: string; payment_amount?: string; request_amount?: string; payment_method?: string };
const state = new Map<string, Trx>(); let calls: { url: string; body: URLSearchParams; merchantId: string | null }[] = []; let down = false; let badLogin = false;
beforeAll(() => {
  config.PAYSTATION_MERCHANT_ID = 'merchant-1'; config.PAYSTATION_PASSWORD = 'secret-pass';
  vi.stubGlobal('fetch', async (url: string, init: { body: URLSearchParams; headers: Record<string, string> }) => {
    calls.push({ url, body: init.body, merchantId: init.headers.merchantId ?? null });
    if (down) throw new TypeError('fetch failed');
    const id = init.body.get('invoice_number')!;
    if (url.endsWith('/initiate-payment')) {
      if (badLogin) return Response.json({ status_code: '1001', status: 'failed', message: 'Invalid Credential.' });
      state.set(id, { trx_status: 'processing', request_amount: init.body.get('payment_amount')!, payment_amount: init.body.get('payment_amount')! });
      return Response.json({ status_code: '200', status: 'success', payment_url: `https://sandbox.paystation.com.bd/checkout/${id}` });
    }
    const x = state.get(id);
    return Response.json(x ? { status_code: '200', status: 'success', data: { invoice_number: id, trx_id: '', payment_method: '', ...x } } : { status_code: '2001', status: 'failed', message: 'Transaction not found in system' });
  });
});
beforeEach(() => { calls = []; down = false; badLogin = false; });
afterEach(() => { config.PAYSTATION_SANDBOX = true; });
afterAll(() => { vi.unstubAllGlobals(); config.PAYSTATION_MERCHANT_ID = undefined; config.PAYSTATION_PASSWORD = undefined; });

const checkout = async () => {
  const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 100 })).expect(201)).body; const c = t.client(); const phone = `018${randomInt(10000000, 100000000)}`; const policeStationId = await dhakaStationId(t.db);
  await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: 1 }).expect(201); await c.put('/cart/shipping').send({ policeStationId }).expect(200);
  return { c, r: await c.post('/checkout').send({ phone, shippingAddress: { ...address, phone, policeStationId }, paymentMethod: 'paystation', acceptTerms: true }) };
};
const start = async () => {
  const { r } = await checkout(); expect(r.status).toBe(201);
  const order = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) }, include: { payments: true } });
  return { ...order, pay: order.payments[0]!, token: r.body.accessToken as string, redirectUrl: r.body.redirectUrl as string };
};
const paid = (o: { pay: { id: string } }, x: Partial<Trx> = {}) => state.set(o.pay.id, { ...state.get(o.pay.id)!, trx_status: 'Success', trx_id: 'TRX9', payment_method: 'bKash', ...x });
const fresh = (id: string) => t.db.order.findUniqueOrThrow({ where: { id }, include: { payments: true } });
const back = async (id: string, status: string) => (await t.raw().get('/api/v1/payments/paystation/return').query({ status, invoice_number: id, trx_id: '' }).expect(303)).headers.location as string;
const ipn = (body: object) => t.raw().post('/api/v1/payments/paystation/ipn').send(body);
const age = (o: { id: string; pay: { id: string } }, minutes: number) => { const at = new Date(Date.now() - minutes * 60_000); return Promise.all([t.db.order.update({ where: { id: o.id }, data: { placedAt: at } }), t.db.payment.update({ where: { id: o.pay.id }, data: { createdAt: at } })]); };

describe('PayStation', () => {
  it('is offered once its credentials are set, and sends the customer to its page for exactly the order total', async () => {
    const methods = (await t.client().get('/checkout/payment-methods').expect(200)).body; expect(methods.find((m: { id: string }) => m.id === 'paystation')).toMatchObject({ available: true });
    const o = await start(); expect(o.redirectUrl).toBe(`https://sandbox.paystation.com.bd/checkout/${o.pay.id}`);
    expect(o).toMatchObject({ status: 'PENDING', paymentStatus: 'PENDING', paymentMethod: 'paystation' });
    expect(Object.fromEntries(calls[0]!.body)).toMatchObject({ merchantId: 'merchant-1', password: 'secret-pass', invoice_number: o.pay.id, payment_amount: o.grandTotal.toFixed(2), currency: 'BDT', pay_with_charge: '0', reference: `RP-${o.number}`, callback_url: `${config.PUBLIC_API_URL}/api/v1/payments/paystation/return` });
    expect((await admin.get(`/admin/orders?awaiting=1&perPage=100`).expect(200)).body.items.some((x: { id: string }) => x.id === o.id)).toBe(true);
  });

  it('marks the order paid once when the customer returns and the IPN arrives together, and shows the transaction to staff and the customer', async () => {
    const o = await start(); paid(o);
    const [url] = await Promise.all([back(o.pay.id, 'Successful'), ipn({ invoice_number: o.pay.id, trx_status: 'Success', trx_amount: 1 }).expect(200)]);
    expect(url).toBe(`${config.STOREFRONT_URL}/order/RP-${o.number}?payment=success`);
    expect(await fresh(o.id)).toMatchObject({ status: 'PENDING', paymentStatus: 'PAID', payments: [{ status: 'PAID' }] });
    expect(await t.db.orderLog.count({ where: { orderId: o.id, note: 'Payment confirmed' } })).toBe(1);
    expect(calls.at(-1)).toMatchObject({ merchantId: 'merchant-1' });
    const seen = { transactionId: 'TRX9', cardType: 'bKash' };
    expect((await t.client().get(`/orders/RP-${o.number}?token=${o.token}`).expect(200)).body.onlinePayment).toEqual(seen);
    expect((await admin.get(`/admin/orders/${o.id}`).expect(200)).body).toMatchObject({ paymentStatus: 'PAID', onlinePayment: seen });
    await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
  });

  it('never believes the callback or the IPN: only what PayStation answers counts', async () => {
    const o = await start(); await ipn({ invoice_number: o.pay.id, trx_status: 'Success', trx_id: 'FORGED', trx_amount: Number(o.grandTotal) }).expect(200);
    expect(await back(o.pay.id, 'Successful')).toMatch(/payment=pending$/); expect(await fresh(o.id)).toMatchObject({ status: 'PENDING', paymentStatus: 'PENDING' });
    paid(o, { payment_amount: '1.00' }); await ipn({ invoice_number: o.pay.id }).expect(200); expect((await fresh(o.id)).paymentStatus).toBe('PENDING');
    paid(o, { payment_amount: '1.00', request_amount: '1.00' }); await ipn({ invoice_number: o.pay.id }).expect(200); expect((await fresh(o.id)).paymentStatus).toBe('PENDING');
    await ipn({ invoice_number: 'nope' }).expect(404); await ipn({}).expect(404);
    expect((await t.raw().get('/api/v1/payments/paystation/return').expect(303)).headers.location).toBe(`${config.STOREFRONT_URL}/track-order`);
  });

  it('accepts a payment that also carried the gateway charge, for the order total only', async () => {
    const o = await start(); const total = o.grandTotal.toFixed(2); paid(o, { request_amount: total, payment_amount: (Number(total) + 15).toFixed(2) });
    await ipn({ invoice_number: o.pay.id }).expect(200); expect((await fresh(o.id)).paymentStatus).toBe('PAID');
    expect((await t.db.paymentTransaction.findFirstOrThrow({ where: { paymentId: o.pay.id, status: 'VALID' } })).amount?.toFixed(2)).toBe(total);
  });

  it('ends the order when the customer cancels or the payment fails, although PayStation still says processing', async () => {
    for (const [status, word] of [['Canceled', 'cancelled'], ['Failed', 'failed']] as const) {
      const o = await start(); expect(await back(o.pay.id, status)).toBe(`${config.STOREFRONT_URL}/order/RP-${o.number}?payment=${word}`);
      expect(await fresh(o.id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'FAILED', payments: [{ status: 'FAILED' }] });
    }
    const o = await start(); paid(o); expect(await back(o.pay.id, 'Failed')).toMatch(/payment=success$/); // PayStation's own answer wins over the link
  });

  it('finds a payment by itself when the browser was closed and no IPN came', async () => {
    const o = await start(); const open = await start(); paid(o); await age(o, 5); await age(open, 5);
    await orders.expireUnpaid();
    expect(await fresh(o.id)).toMatchObject({ status: 'PENDING', paymentStatus: 'PAID' }); expect(await fresh(open.id)).toMatchObject({ status: 'PENDING', paymentStatus: 'PENDING' });
  });

  it('after the payment window ends the unpaid order, keeps the paid one, and waits while PayStation cannot be asked', async () => {
    const unpaid = await start(); const late = await start(); await age(unpaid, 70); await age(late, 70); paid(late);
    down = true; await orders.expireUnpaid(); expect((await fresh(unpaid.id)).status).toBe('PENDING'); expect((await fresh(late.id)).status).toBe('PENDING');
    down = false; await orders.expireUnpaid(); expect(await fresh(unpaid.id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'FAILED' }); expect(await fresh(late.id)).toMatchObject({ status: 'PENDING', paymentStatus: 'PAID' });
    const old = await start(); await age(old, 25 * 60); down = true; await orders.expireUnpaid(); expect((await fresh(old.id)).status).toBe('CANCELLED');
  });

  it('money that arrives after the order ended is recorded and flagged for a refund, not lost', async () => {
    const o = await start(); await back(o.pay.id, 'Canceled'); paid(o); await age(o, 90); await orders.expireUnpaid();
    expect(await fresh(o.id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'PAID', payments: [{ status: 'PAID' }] });
    expect(await t.db.orderNote.count({ where: { orderId: o.id, body: { contains: 'Refund or review required' } } })).toBe(1);
  });

  it('when PayStation is down: the IPN asks to be sent again, the customer still gets a page, and nothing is decided', async () => {
    const o = await start(); paid(o); down = true;
    expect((await ipn({ invoice_number: o.pay.id })).status).toBeGreaterThanOrEqual(500); expect(await back(o.pay.id, 'Failed')).toMatch(/payment=pending$/);
    expect(await fresh(o.id)).toMatchObject({ status: 'PENDING', paymentStatus: 'PENDING' });
  });

  it('a payment that cannot start cancels the order and tells the customer nothing about the credentials', async () => {
    for (const set of [() => { badLogin = true; }, () => { badLogin = false; down = true; }]) {
      set(); const { r } = await checkout(); expect(r.status).toBe(502); expect(r.body.message).toBe('Online payment is temporarily unavailable'); expect(JSON.stringify(r.body)).not.toMatch(/credential|1001|secret/i);
    }
    const last = await t.db.order.findFirstOrThrow({ where: { paymentMethod: 'paystation' }, orderBy: { number: 'desc' } }); expect(last).toMatchObject({ status: 'CANCELLED', paymentStatus: 'FAILED' });
  });

  it('goes to the gateway wallet, or waits under "not in any wallet" when there is none', async () => {
    const others = await t.db.financialAccount.findMany({ where: { type: 'GATEWAY', isActive: true }, select: { id: true } }); await t.db.financialAccount.updateMany({ where: { id: { in: others.map((x) => x.id) } }, data: { isActive: false } });
    try {
      const wallet = (await admin.post('/admin/accounts/wallets').send({ name: `PayStation ${randomInt(1e9)}`, type: 'GATEWAY', openingBalance: '0', openingDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), isActive: true }).expect(201)).body.id;
      const o = await start(); paid(o); await ipn({ invoice_number: o.pay.id }).expect(200); await ipn({ invoice_number: o.pay.id }).expect(200);
      const rows = await t.db.accountTransaction.findMany({ where: { accountId: wallet } }); expect(rows.map((x) => [x.direction, x.category, x.amount.toFixed(2)])).toEqual([['IN', 'ONLINE_PAYMENT', o.grandTotal.toFixed(2)]]);
      await t.db.financialAccount.update({ where: { id: wallet }, data: { type: 'CASH' } });
      const b = await start(); paid(b); await ipn({ invoice_number: b.pay.id }).expect(200);
      expect((await admin.get('/admin/accounts/unplaced?perPage=200').expect(200)).body.items.some((x: { id: string }) => x.id === b.pay.id)).toBe(true);
    } finally { await t.db.financialAccount.updateMany({ where: { id: { in: others.map((x) => x.id) } }, data: { isActive: true } }); }
  });

  it('keeps guest access via cookie after checkout, live-checks on ?check=1, accepts form-encoded IPN, and supports admin sync & setup endpoints', async () => {
    // 1. Guest cookie lets the same browser read the order after returning from PayStation, and ?check=1 confirms live without IPN.
    const { c, r } = await checkout();
    expect(r.status).toBe(201);
    const num = r.body.orderNumber as string;
    const o1 = await t.db.order.findUniqueOrThrow({ where: { number: Number(num.slice(3)) }, include: { payments: true } });
    expect((await c.get(`/orders/${num}`).expect(200)).body.paymentStatus).toBe('PENDING');
    paid({ pay: o1.payments[0]! }, { trx_id: 'TRX-LIVE-1', payment_method: 'Nagad' });
    const checked = (await c.get(`/orders/${num}?check=1`).expect(200)).body;
    expect(checked).toMatchObject({ paymentStatus: 'PAID', onlinePayment: { transactionId: 'TRX-LIVE-1', cardType: 'Nagad' } });

    // 2. Form-urlencoded IPN body works as well as JSON.
    const o2 = await start(); paid(o2, { trx_id: 'TRX-FORM-2', payment_method: 'bKash' });
    await t.raw().post('/api/v1/payments/paystation/ipn').type('form').send({ invoice_number: o2.pay.id }).expect(200);
    expect((await fresh(o2.id)).paymentStatus).toBe('PAID');

    // 3. Admin single-order sync, method filter, setup summary, connection check, and bulk sync.
    const o3 = await start(); paid(o3, { trx_id: 'TRX-SYNC-3', payment_method: 'Visa' });
    const synced = (await admin.post(`/admin/orders/${o3.id}/sync-payment`).expect(200)).body;
    expect(synced).toMatchObject({ paymentStatus: 'PAID', changed: true, onlinePayment: { transactionId: 'TRX-SYNC-3', cardType: 'Visa' } });

    const listed = (await admin.get('/admin/orders?method=paystation&perPage=50').expect(200)).body;
    expect(listed.items.some((x: { id: string }) => x.id === o3.id)).toBe(true);
    expect(listed.items.every((x: { paymentMethod: string }) => x.paymentMethod === 'paystation')).toBe(true);

    const o4 = await start(); paid(o4, { trx_id: 'TRX-BULK-4', payment_method: 'bKash' });
    const setup = (await admin.get('/admin/payments/paystation/setup').expect(200)).body;
    expect(setup).toMatchObject({ configured: true, mode: 'sandbox', merchantId: 'merchant-1', missingConfig: [] });
    expect(setup.awaitingCount).toBeGreaterThanOrEqual(1);
    expect((await admin.post('/admin/payments/paystation/check').expect(200)).body).toMatchObject({ reachable: true, mode: 'sandbox' });
    const bulk = (await admin.post('/admin/payments/paystation/sync').expect(200)).body;
    expect(bulk.confirmed).toBeGreaterThanOrEqual(1);
    expect((await fresh(o4.id)).paymentStatus).toBe('PAID');
  });
});
