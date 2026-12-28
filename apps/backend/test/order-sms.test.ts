import { randomInt } from 'node:crypto';
import { ORDER_SMS_DEFAULTS, ORDER_SMS_EVENTS, orderSmsKey, PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MemorySmsDriver } from '../src/infra/sms.service.js';
import { OrderSmsService } from '../src/modules/orders/order-sms.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { boot, checkoutAddress, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const driver = t.sms.driver as MemorySmsDriver; const svc = t.app.get(OrderSmsService);
afterAll(async () => {
  await t.db.setting.deleteMany({ where: { key: { startsWith: 'sms.template.' } } });
  await t.db.zone.deleteMany({ where: { name: { startsWith: 'OS ' } } });
  await t.app.close();
});

const variant = async () => (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 50 })).expect(201)).body.variants[0].id as string;
const place = async (variantId: string, as: TestClient = t.client()) => {
  await as.post('/cart/items').send({ variantId, quantity: 2 }).expect(201);
  await as.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
  const r = await as.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const order = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  // Checkout answers without waiting for the gateway, so the SMS may still be on its way.
  await vi.waitFor(async () => expect(await t.db.smsLog.count({ where: { orderId: order.id, purpose: 'ORDER_PLACED', result: { not: 'PENDING' } } })).toBe(1), { timeout: 5000 });
  return order;
};
/** The messages the memory driver got for one order (matched by its number, so other tests' orders never count). */
const sentFor = (o: { number: number }) => driver.sent.filter((m) => new RegExp(`\\bRP-${o.number}\\b`).test(m.message));
const rows = (orderId: string) => t.db.smsLog.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const failing = async <T>(run: () => Promise<T>) => {
  const real = driver.send.bind(driver); driver.send = async () => { throw new Error('gateway refused'); };
  try { return await run(); } finally { driver.send = real; }
};
const password = 'Password123';
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('osms')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'SMS Tester', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200);
  return c;
};

describe('order SMS: placed, rejected, confirmed', () => {
  it('placing, rejecting and confirming each send exactly one SMS with the placeholders filled', async () => {
    const v = await variant();
    const a = await place(v); const b = await place(v);
    const tag = (o: { number: number }) => `RP-${o.number}`;

    expect(sentFor(a)).toEqual([{ to: '01712345678', message: `Hi Test Buyer, we received your Roopelle order ${tag(a)} (Tk ${a.grandTotal.toFixed(2)}). We will contact you to confirm it.` }]);
    expect(await rows(a.id)).toMatchObject([{ purpose: 'ORDER_PLACED', result: 'SENT', orderId: a.id, phone: '01712345678' }]);

    const confirmed = (await admin.post(`/admin/orders/${a.id}/confirm`).send({}).expect(200)).body;
    const [, mConfirm, ...rest] = sentFor(a);
    expect(rest).toEqual([]);
    expect(mConfirm.message).toBe(`Hi Test Buyer, your Roopelle order ${tag(a)} is confirmed. Invoice ${confirmed.invoiceNumber}. Delivery on ${confirmed.deliveryDate.slice(0, 10)}. Total Tk ${Number(confirmed.grandTotal).toFixed(2)}.`);
    expect(confirmed.deliveryDate.slice(0, 10)).toBe(tomorrow());
    expect((await rows(a.id)).map((r) => [r.purpose, r.result])).toEqual([['ORDER_PLACED', 'SENT'], ['ORDER_CONFIRMED', 'SENT']]);

    await admin.post(`/admin/orders/${b.id}/reject`).send({ reason: 'Out of stock' }).expect(200);
    const [, mReject, ...more] = sentFor(b);
    expect(more).toEqual([]);
    expect(mReject.message).toBe(`Hi Test Buyer, sorry, we could not process your Roopelle order ${tag(b)}: Out of stock.`);
    expect((await rows(b.id)).map((r) => [r.purpose, r.result])).toEqual([['ORDER_PLACED', 'SENT'], ['ORDER_REJECTED', 'SENT']]);

    // The order screen and the SMS log both show them.
    expect((await admin.get(`/admin/orders/${a.id}`).expect(200)).body.smsLogs).toHaveLength(2);
    expect((await admin.get(`/admin/sms-log?orderId=${b.id}`).expect(200)).body).toMatchObject({ total: 2 });
  });

  it('checkout answers while the SMS gateway is still busy', async () => {
    const v = await variant(); const c = t.client(); const real = driver.send.bind(driver); let release = () => {};
    const busy = new Promise<void>((done) => { release = done; }); driver.send = async (to, message) => { await busy; return real(to, message); };
    try {
      await c.post('/cart/items').send({ variantId: v, quantity: 1 }).expect(201);
      const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201);
      const o = { number: Number(r.body.orderNumber.slice(3)) };
      expect(sentFor(o)).toEqual([]); release();
      await vi.waitFor(() => expect(sentFor(o)).toHaveLength(1), { timeout: 5000 });
    } finally { release(); driver.send = real; }
  });

  it('sends nothing when the order change is saved without notifying the Customer', async () => {
    const o = await place(await variant()); const before = sentFor(o).length;
    await t.app.get(OrdersService).transition(o.id, 'CONFIRMED', null, undefined, false);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('CONFIRMED');
    expect(sentFor(o)).toHaveLength(before);
  });

  it('sends the placed SMS for a manual order, and still sends to a Customer who opted out of campaigns', async () => {
    const district = (await t.db.policeStation.findFirstOrThrow({ where: { district: { name: 'Pirojpur' } } })).districtId;
    const stn = (await admin.post('/admin/locations/stations').send({ districtId: district, name: uniq('Sms ') }).expect(201)).body;
    const z = (await admin.post('/admin/zones').send({ name: uniq('OS '), charge: '95' }).expect(201)).body;
    await admin.post(`/admin/zones/${z.id}/stations`).send({ stationIds: [stn.id] }).expect(201);
    const v = await variant(); const phone = `017${randomInt(10000000, 100000000)}`;
    const manual = async () => {
      const r = (await admin.post('/admin/orders/manual').send({ phone, name: 'Phone Buyer', policeStationId: stn.id, line1: 'House 5, Road 3', items: [{ variantId: v, quantity: 1 }], source: 'PHONE' }).expect(201)).body;
      return t.db.order.findUniqueOrThrow({ where: { id: r.id } });
    };
    const first = await manual();
    expect(sentFor(first)).toMatchObject([{ to: phone, message: expect.stringContaining(`Hi Phone Buyer, we received your Roopelle order RP-${first.number}`) }]);
    expect(await rows(first.id)).toMatchObject([{ purpose: 'ORDER_PLACED', result: 'SENT' }]);

    expect((await t.db.user.updateMany({ where: { phoneKey: phone }, data: { smsOptOut: true } })).count).toBe(1);
    const second = await manual();
    expect(sentFor(second)).toHaveLength(1);
  });
});

describe('order SMS failures', () => {
  it('a gateway failure keeps the order change and logs FAILED; an Employee with SMS log access resends it once', async () => {
    const v = await variant(); const o = await place(v);
    await failing(() => admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200));
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('CONFIRMED');
    const failed = (await rows(o.id)).find((r) => r.purpose === 'ORDER_CONFIRMED')!;
    expect(failed).toMatchObject({ result: 'FAILED', orderId: o.id, error: 'SMS gateway did not accept the message' });
    expect(sentFor(o).map((m) => m.message).some((m) => m.includes('is confirmed'))).toBe(false);

    // Placing under a failing gateway also saves the order.
    const placed = await failing(() => place(v));
    expect((await rows(placed.id))[0]).toMatchObject({ purpose: 'ORDER_PLACED', result: 'FAILED' });

    const blind = await staff([P.ORDER_VIEW]); const employee = await staff([P.SMS_VIEW]);
    await blind.post(`/admin/sms-log/${failed.id}/resend`).expect(403);
    await employee.post(`/admin/sms-log/${failed.id}/resend`).expect(201).then((r) => expect(r.body).toEqual({ sent: true }));
    expect(sentFor(o).filter((m) => m.message.includes('is confirmed'))).toEqual([{ to: '01712345678', message: failed.message }]);
    const after = await rows(o.id);
    expect(after.filter((r) => r.purpose === 'ORDER_CONFIRMED').map((r) => r.result)).toEqual(['FAILED', 'SENT']);
    expect(await t.db.auditLog.count({ where: { action: 'sms.resend', entityId: failed.id } })).toBe(1);

    // A second click, or a second Employee, cannot text the Customer twice.
    await employee.post(`/admin/sms-log/${failed.id}/resend`).expect(409);
    // Only failed order messages can be resent.
    await employee.post(`/admin/sms-log/${after.find((r) => r.result === 'SENT' && r.purpose === 'ORDER_CONFIRMED')!.id}/resend`).expect(400);
    await employee.post('/admin/sms-log/nope/resend').expect(404);
    const other = await t.db.smsLog.create({ data: { phone: '01712345678', purpose: 'GENERAL', message: 'hi', result: 'FAILED' } });
    await employee.post(`/admin/sms-log/${other.id}/resend`).expect(400);
  });

  it('a resend that fails again leaves the message resendable', async () => {
    const o = await place(await variant());
    await failing(() => admin.post(`/admin/orders/${o.id}/reject`).send({ reason: 'Out of stock' }).expect(200));
    const failed = (await rows(o.id)).find((r) => r.purpose === 'ORDER_REJECTED')!;
    expect(await failing(() => admin.post(`/admin/sms-log/${failed.id}/resend`).expect(201).then((r) => r.body))).toEqual({ sent: false });
    expect((await admin.post(`/admin/sms-log/${failed.id}/resend`).expect(201)).body).toEqual({ sent: true });
  });

  it('skips and logs an order without a valid Customer phone', async () => {
    const o = await place(await variant());
    await t.db.order.update({ where: { id: o.id }, data: { phone: '12345' } });
    const before = driver.sent.length;
    await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
    expect(driver.sent).toHaveLength(before);
    const skipped = (await rows(o.id)).find((r) => r.purpose === 'ORDER_CONFIRMED')!;
    expect(skipped).toMatchObject({ result: 'SKIPPED', orderId: o.id, phone: '12345', error: 'Not sent: the order has no valid Customer phone number' });
    expect((await admin.get(`/admin/sms-log?result=SKIPPED&orderId=${o.id}`).expect(200)).body).toMatchObject({ total: 1 });
    await admin.post(`/admin/sms-log/${skipped.id}/resend`).expect(400);
  });
});

describe('order SMS templates', () => {
  it('keeps the whole settings change out when a template or mandatory choice fails validation', async () => {
    const original = (await admin.get('/admin/settings').expect(200)).body;
    for (const invalid of [{ 'sms.template.placed': '{unknown}' }, { 'order.rejectReasons': [] }, { 'order.cancelReasons': [' '] }, { 'adjustment.reasons': [] }, { 'drop.callOutcomes': [] }]) {
      await admin.patch('/admin/settings').send({ 'store.name': 'Should not save', ...invalid }).expect(400);
    }
    expect((await admin.get('/admin/settings').expect(200)).body).toEqual(expect.arrayContaining(original));
  });

  it('saves a template with its own placeholders, refuses unknown ones, and uses the saved wording', async () => {
    const put = (event: string, value: unknown) => admin.put(`/admin/settings/sms.template.${event}`).send({ value });
    const bad = await put('placed', 'Hi {name}, {nope}').expect(400);
    expect(bad.body).toMatchObject({ message: 'Validation failed', errors: [{ path: orderSmsKey('placed'), message: expect.stringContaining('Unknown placeholder {nope}') }] });
    await put('placed', 'Hi {name} {reason}').expect(400); // {reason} belongs to the rejected message only
    await put('delivered', '{deliveryManName}').expect(400);
    await put('placed', '   ').expect(400);
    await put('placed', 'x'.repeat(481)).expect(400);
    await put('placed', 5).expect(400);
    await admin.put('/admin/settings/sms.template.bogus').send({ value: 'x' }).expect(400);
    expect(await t.db.setting.count({ where: { key: 'sms.template.placed' } })).toBe(0);

    await put('placed', 'Salam {name}: {orderNumber} costs {total}').expect(200);
    const o = await place(await variant());
    expect(sentFor(o)).toEqual([{ to: '01712345678', message: `Salam Test Buyer: RP-${o.number} costs ${o.grandTotal.toFixed(2)}` }]);
    for (const e of ORDER_SMS_EVENTS) await put(e, ORDER_SMS_DEFAULTS[e]).expect(200); // every default is itself a valid template
    expect(await t.db.setting.findUniqueOrThrow({ where: { key: orderSmsKey('placed') } })).toMatchObject({ value: ORDER_SMS_DEFAULTS.placed });
  });
});

describe('order SMS for handover and delivery', () => {
  it('has one send call for the Handed over and Delivered messages', async () => {
    const o = await place(await variant()); const tag = `RP-${o.number}`;
    await svc.send(o.id, 'handedOver', { deliveryManName: 'Rafiq', deliveryManPhone: '01811111111' });
    await svc.send(o.id, 'handedOver', { trackingUrl: 'https://pathao.example/track/1' });
    await svc.send(o.id, 'delivered');
    const [, byMan, byLink, done, ...rest] = sentFor(o);
    expect(rest).toEqual([]);
    expect(byMan.message).toBe(`Hi Test Buyer, your Roopelle order ${tag} is on its way. Delivery man: Rafiq 01811111111`);
    expect(byLink.message).toBe(`Hi Test Buyer, your Roopelle order ${tag} is on its way. Track: https://pathao.example/track/1`);
    expect(done.message).toBe(`Hi Test Buyer, your Roopelle order ${tag} was delivered. Thank you for shopping with Roopelle!`);
    expect((await rows(o.id)).map((r) => r.purpose)).toEqual(['ORDER_PLACED', 'ORDER_HANDED_OVER', 'ORDER_HANDED_OVER', 'ORDER_DELIVERED']);
    await expect(svc.send('missing', 'delivered')).resolves.toBeUndefined(); // never throws
  });
});
