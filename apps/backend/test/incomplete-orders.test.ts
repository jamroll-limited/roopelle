import { randomInt } from 'node:crypto';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { address, boot, dhakaStationId, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(() => t.app.close());

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const base = '/admin/drop/incomplete-orders';
const phoneNo = () => `019${randomInt(10000000, 100000000)}`;
const station = await dhakaStationId(t.db);
const variant = async (v = {}) => (await admin.post('/admin/products').send(productBody({}, { regularPrice: '500', stockQuantity: 10, ...v })).expect(201)).body.variants[0].id as string;
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const leads = (phone: string) => t.db.incompleteOrder.findMany({ where: { phone }, orderBy: { createdAt: 'asc' } });
const one = async (phone: string) => { const l = await leads(phone); expect(l).toHaveLength(1); return l[0]!; };
const capture = async (c: TestClient, body: object) => (await c.post('/checkout/incomplete').send(body).expect(200)).body.saved as boolean;
const fields = (phone: string, o: object = {}) => ({ phone, fullName: 'Nadia Left', line1: 'House 9, Road 4', area: 'Mirpur', district: 'Dhaka', policeStationId: station, customerNote: 'Call first', paymentMethod: 'cod', ...o });
/** A shopper with items in the cart. */
const shopper = async (variantId: string, quantity = 2) => { const c = t.client(); await c.post('/cart/items').send({ variantId, quantity }).expect(201); return c; };
const checkout = (c: TestClient, phone: string) => c.post('/checkout').send({ phone, shippingAddress: { ...address, phone, policeStationId: station }, paymentMethod: 'cod', acceptTerms: true });
/** A saved incomplete order: its shopper, phone, variant and id. */
const lead = async (v = {}, quantity = 2, o: object = {}) => { const variantId = await variant(v); const c = await shopper(variantId, quantity); const phone = phoneNo(); expect(await capture(c, fields(phone, o))).toBe(true); return { c, phone, variantId, id: (await one(phone)).id }; };
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('lead')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: uniq('Lead Staff '), email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200);
  return { c, id: (await t.db.user.findUniqueOrThrow({ where: { email } })).id };
};

describe('incomplete orders: saving from checkout', () => {
  it('saves the form and a server-priced cart, and later edits update the same record', async () => {
    const v = await variant(); const c = await shopper(v, 2); const phone = phoneNo();
    // Prices sent by the browser are not read.
    expect(await capture(c, { phone: `+88${phone}`, fullName: 'Nadia', subtotal: '1', items: [{ variantId: v, quantity: 99, unitPrice: '1' }] })).toBe(true);
    const first = await one(phone);
    expect(first).toMatchObject({ status: 'NEW', fullName: 'Nadia', line1: null, convertedOrderId: null });
    expect(first.subtotal.toFixed(2)).toBe('1000.00');
    expect(first.items).toMatchObject([{ variantId: v, unitPrice: '500.00', quantity: 2, lineTotal: '1000.00' }]);

    await c.post('/cart/items').send({ variantId: v, quantity: 1 }).expect(201);
    expect(await capture(c, fields(phone))).toBe(true);
    const second = await one(phone);
    expect(second).toMatchObject({ id: first.id, fullName: 'Nadia Left', line1: 'House 9, Road 4', district: 'Dhaka', policeStationId: station, customerNote: 'Call first', paymentMethod: 'cod' });
    expect(second.subtotal.toFixed(2)).toBe('1500.00');
    expect(second.lastActivityAt.getTime()).toBeGreaterThanOrEqual(first.lastActivityAt.getTime());
    // A corrected phone stays the same record; so does the same phone from another device.
    const fixed = phoneNo(); await capture(c, fields(fixed));
    expect((await one(fixed)).id).toBe(first.id); expect(await leads(phone)).toHaveLength(0);
    await capture(await shopper(v, 1), fields(fixed));
    expect((await one(fixed)).id).toBe(first.id);
  });

  it('simultaneous saves of one cart make one record', async () => {
    const c = await shopper(await variant()); const phone = phoneNo();
    await Promise.all(Array.from({ length: 5 }, () => capture(c, fields(phone))));
    await one(phone);
  });

  it('saves nothing without a valid phone, without a cart, or from another origin, and drops bad optional values', async () => {
    const v = await variant(); const c = await shopper(v); const before = await t.db.incompleteOrder.count();
    for (const phone of ['', '0171234', '01212345678', '888801712345678', 'hello']) expect(await capture(c, fields(phone))).toBe(false);
    const phone = phoneNo();
    expect(await capture(t.client(), fields(phone))).toBe(false);
    const emptied = await shopper(v); const cart = (await emptied.get('/cart').expect(200)).body; await emptied.delete(`/cart/items/${cart.items[0].id}`).expect(200);
    expect(await capture(emptied, fields(phone))).toBe(false);
    await t.raw().post('/api/v1/checkout/incomplete').set('Origin', 'https://evil.example').send(fields(phone)).expect(403);
    expect(await t.db.incompleteOrder.count()).toBe(before);
    expect(await capture(c, fields(phone, { email: 'half@', policeStationId: 'nope', paymentMethod: 'gold' }))).toBe(true);
    expect(await one(phone)).toMatchObject({ email: null, policeStationId: null, paymentMethod: null, district: 'Dhaka' });
  });
});

describe('incomplete orders: the customer finishes', () => {
  it('a normal checkout closes the record without a staff name, and a late save does not bring it back', async () => {
    const l = await lead();
    const { orderNumber } = (await checkout(l.c, l.phone).expect(201)).body;
    const order = await t.db.order.findUniqueOrThrow({ where: { number: Number(orderNumber.slice(3)) } });
    const done = await one(l.phone);
    expect(done).toMatchObject({ status: 'CONVERTED', convertedOrderId: order.id, convertedById: null });
    expect(done.convertedAt).not.toBeNull();
    expect(await capture(l.c, fields(l.phone))).toBe(false);
    await one(l.phone);
    const s = (await admin.get(`${base}?q=${l.phone}`).expect(200)).body;
    expect(s.items[0]).toMatchObject({ selfConverted: true, convertedOrder: { orderNumber } });
    expect(s.summary).toMatchObject({ total: 0, convertedCount: 0, selfCompletedCount: 1, convertedAmount: '0.00', conversionRate: 0 });
  });

  it('one order closes one record: others with the phone become duplicates, older ones stay', async () => {
    const l = await lead(); const row = await t.db.incompleteOrder.findUniqueOrThrow({ where: { id: l.id } });
    const copy = (o: object) => t.db.incompleteOrder.create({ data: { phone: l.phone, items: row.items as object[], subtotal: 1, grandTotal: 1, ...o } });
    const dup = await copy({ cartId: uniq('cart') }); const old = await copy({ lastActivityAt: new Date(Date.now() - 25 * 3_600_000) });
    await checkout(l.c, l.phone).expect(201);
    const by = Object.fromEntries((await leads(l.phone)).map((x) => [x.id, x]));
    expect(by[l.id]).toMatchObject({ status: 'CONVERTED' });
    expect(by[dup.id]).toMatchObject({ status: 'DISMISSED', dismissReason: 'Duplicate', dismissedById: null });
    expect(by[old.id]).toMatchObject({ status: 'NEW' });
    expect((await admin.get(`${base}?q=${l.phone}`).expect(200)).body.summary).toMatchObject({ total: 1, newCount: 1, dismissedCount: 0, duplicateCount: 1, selfCompletedCount: 1 });
  });

  it('an online payment that runs out of time gives the customer back to the callers, unless they started again', async () => {
    const orders = t.app.get(OrdersService);
    const expire = async (phone: string) => { await t.db.order.updateMany({ where: { phone }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'PENDING', placedAt: new Date(Date.now() - 2 * 3_600_000) } }); await orders.expireUnpaid(); };
    const l = await lead(); await checkout(l.c, l.phone).expect(201); await expire(l.phone);
    expect(await t.db.order.findFirstOrThrow({ where: { phone: l.phone } })).toMatchObject({ status: 'CANCELLED' });
    expect(await one(l.phone)).toMatchObject({ id: l.id, status: 'NEW', convertedOrderId: null, convertedAt: null });

    const again = await lead(); await checkout(again.c, again.phone).expect(201);
    await again.c.post('/cart/items').send({ variantId: again.variantId, quantity: 1 }).expect(201); expect(await capture(again.c, fields(again.phone))).toBe(true);
    await expire(again.phone);
    expect((await leads(again.phone)).map((x) => x.status)).toEqual(['CONVERTED', 'NEW']);
  });
});

describe('incomplete orders: follow-up', () => {
  it('lists with filters, numbers, the known Customer and live stock', async () => {
    const l = await lead(); const list = async (q: string) => (await admin.get(`${base}?${q}`).expect(200)).body;
    const all = await list(`q=${l.phone}&status=NEW`);
    expect(all.items).toHaveLength(1);
    expect(all.items[0]).toMatchObject({ id: l.id, isRecent: true, customer: null, policeStationName: 'Mirpur Model', status: 'NEW' });
    expect(all.items[0]).not.toHaveProperty('ip');
    expect(all.summary).toMatchObject({ total: 1, newCount: 1 }); expect(all.outcomes).toContain('No answer');
    expect((await list(`q=${l.phone}&status=CONTACTED`)).items).toHaveLength(0);
    expect((await list(`q=${l.phone}&mine=1`)).items).toHaveLength(0);
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
    expect((await list(`q=${l.phone}&from=${today}&to=${today}`)).items).toHaveLength(1);
    expect((await list(`q=${l.phone}&to=2020-01-01`)).items).toHaveLength(0);

    const count = async () => (await admin.get(`${base}/new-count`).expect(200)).body.count as number; const before = await count();
    await t.db.incompleteOrder.update({ where: { id: l.id }, data: { lastActivityAt: new Date(Date.now() - 4 * 60_000) } });
    expect(await count()).toBe(before + 1);
    await t.db.user.create({ data: { name: 'Known', phone: l.phone, phoneKey: l.phone, tag: 'NEW', ordersCount: 3 } });
    await t.db.inventory.update({ where: { variantId: l.variantId }, data: { quantity: 1 } });
    const d = (await admin.get(`${base}/${l.id}`).expect(200)).body;
    expect(d).toMatchObject({ isRecent: false, customer: { name: 'Known', ordersCount: 3 }, items: [{ quantity: 2, current: { onHand: 1, price: '500.00' } }] });
    await admin.get(`${base}/missing`).expect(404);
  });

  it('a call needs a listed outcome and a note, moves NEW to CONTACTED and takes the unassigned record', async () => {
    const l = await lead(); const a = await staff([P.DROP_CALL]); const b = await staff([P.DROP_CALL]);
    await a.c.post(`${base}/${l.id}/call`).send({ outcome: 'Made up', note: 'x' }).expect(400);
    await a.c.post(`${base}/${l.id}/call`).send({ outcome: 'No answer' }).expect(400);
    expect((await one(l.phone)).status).toBe('NEW');
    const r = (await a.c.post(`${base}/${l.id}/call`).field('outcome', 'Call back later').field('note', 'After lunch').attach('image', PNG, 'shot.png').expect(201)).body;
    expect(r).toMatchObject({ status: 'CONTACTED', callerId: a.id, calls: [{ outcome: 'Call back later', note: 'After lunch', callerId: a.id }] });
    await a.c.get(`/admin/drop/image/${r.calls[0].screenshot}`).expect(200);
    const second = (await b.c.post(`${base}/${l.id}/call`).send({ outcome: 'Will order', note: 'Yes' }).expect(201)).body;
    expect([second.callerId, second.calls.length]).toEqual([a.id, 2]);
    // The customer editing the form again does not undo the callers' work.
    await capture(l.c, fields(l.phone)); expect(await one(l.phone)).toMatchObject({ status: 'CONTACTED', callerId: a.id });
  });

  it('assign and dismiss: permissions, reason, and no work on a closed record', async () => {
    const l = await lead(); const m = await staff([P.DROP_ASSIGN]); const a = await staff([P.DROP_CALL]); const seller = await staff([P.ORDER_CREATE]); const none = await staff([P.ORDER_VIEW]);
    await none.c.get(base).expect(403); await seller.c.get(base).expect(200);
    await a.c.post(`${base}/${l.id}/assign`).send({ callerId: a.id }).expect(403);
    await m.c.post(`${base}/${l.id}/call`).send({ outcome: 'No answer', note: 'x' }).expect(403);
    await seller.c.post(`${base}/${l.id}/dismiss`).send({ reason: 'Duplicate' }).expect(403);
    await a.c.post(`${base}/${l.id}/convert`).send({}).expect(403);
    await m.c.post(`${base}/${l.id}/assign`).send({ callerId: seller.id }).expect(400);
    expect((await m.c.post(`${base}/${l.id}/assign`).send({ callerId: a.id }).expect(200)).body.callerId).toBe(a.id);
    expect((await a.c.get(`${base}?mine=1`).expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([l.id]);

    await a.c.post(`${base}/${l.id}/dismiss`).send({ reason: ' ' }).expect(400);
    expect((await a.c.post(`${base}/${l.id}/dismiss`).send({ reason: 'Not interested' }).expect(200)).body).toMatchObject({ status: 'DISMISSED', dismissReason: 'Not interested' });
    expect(await one(l.phone)).toMatchObject({ dismissedById: a.id });
    await a.c.post(`${base}/${l.id}/dismiss`).send({ reason: 'Again' }).expect(409);
    await a.c.post(`${base}/${l.id}/call`).send({ outcome: 'No answer', note: 'x' }).expect(409);
    await m.c.post(`${base}/${l.id}/assign`).send({ callerId: a.id }).expect(409);
    // The same cart does not come back for a day; a changed cart is a new chance.
    expect(await capture(l.c, fields(l.phone))).toBe(false);
    await l.c.post('/cart/items').send({ variantId: l.variantId, quantity: 1 }).expect(201);
    expect(await capture(l.c, fields(l.phone))).toBe(true);
    expect((await leads(l.phone)).map((x) => x.status)).toEqual(['DISMISSED', 'NEW']);
  });
});

describe('incomplete orders: accepting as an order', () => {
  it('creates a Pending order from what was captured, once', async () => {
    const l = await lead({}, 2, { email: 'nadia@test.local' });
    const o = (await admin.post(`${base}/${l.id}/convert`).send({}).expect(201)).body;
    expect(o.status).toBe('PENDING');
    const order = await t.db.order.findUniqueOrThrow({ where: { id: o.id }, include: { items: true, addresses: true } });
    expect(order).toMatchObject({ status: 'PENDING', source: 'PHONE', paymentMethod: 'cod', phone: l.phone, email: 'nadia@test.local', customerNote: 'Call first' });
    expect(order.items).toMatchObject([{ variantId: l.variantId, quantity: 2 }]);
    expect(order.addresses[0]).toMatchObject({ fullName: 'Nadia Left', line1: 'House 9, Road 4', area: 'Mirpur', district: 'Dhaka', policeStationId: station });
    const me = await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    expect(await one(l.phone)).toMatchObject({ status: 'CONVERTED', convertedOrderId: o.id, convertedById: me.id });
    expect(await t.db.auditLog.count({ where: { action: 'incomplete.convert', entityId: l.id } })).toBe(1);
    expect(await onHand(l.variantId)).toBe(10);
    expect((await admin.post(`${base}/${l.id}/convert`).send({}).expect(409)).body.message).toContain(o.orderNumber);
    expect(await capture(l.c, fields(l.phone))).toBe(false); // the cart is still full, but the order exists

    const sum = async () => (await admin.get(`${base}?q=${l.phone}`).expect(200)).body.summary;
    expect(await sum()).toMatchObject({ total: 1, convertedCount: 1, convertedAmount: o.grandTotal, conversionRate: 100 });
    await t.db.order.update({ where: { id: o.id }, data: { status: 'REJECTED' } });
    expect((await sum()).convertedAmount).toBe('0.00');
  });

  it('two people accepting at once make one order', async () => {
    const l = await lead();
    const r = await Promise.all([1, 2, 3].map(() => admin.post(`${base}/${l.id}/convert`).send({})));
    expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409]);
    expect(await t.db.order.count({ where: { phone: l.phone } })).toBe(1);
  });

  it('confirms with staff changes and takes the stock', async () => {
    const l = await lead(); const extra = await variant({ regularPrice: '100' }); const phone = phoneNo();
    const o = (await admin.post(`${base}/${l.id}/convert`).send({ fullName: 'Nadia Fixed', phone, items: [{ variantId: l.variantId, quantity: 3 }, { variantId: extra, quantity: 1 }], discount: '100', deliveryCharge: '50', confirm: true }).expect(201)).body;
    expect(o).toMatchObject({ status: 'CONFIRMED', grandTotal: '1550.00' }); expect(o.invoiceNumber).toBeGreaterThan(0);
    expect([await onHand(l.variantId), await onHand(extra)]).toEqual([7, 9]);
    expect(await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ phone, status: 'CONFIRMED' });
  });

  it('short stock keeps the order Pending and linked; confirming needs its permission', async () => {
    const l = await lead(); const items = [{ variantId: l.variantId, quantity: 11 }]; // 10 in stock
    const seller = await staff([P.ORDER_CREATE]);
    await seller.c.post(`${base}/${l.id}/convert`).send({ confirm: true }).expect(403);
    const r = (await admin.post(`${base}/${l.id}/convert`).send({ items, confirm: true }).expect(409)).body;
    expect(r.saved.orderNumber).toMatch(/^RP-/); expect(r.short).toHaveLength(1);
    expect(await one(l.phone)).toMatchObject({ status: 'CONVERTED', convertedOrderId: r.saved.id });
    expect(await t.db.order.findUniqueOrThrow({ where: { id: r.saved.id } })).toMatchObject({ status: 'PENDING' });
  });

  it('missing details are reported by field and leave it open; a dismissed one can still be accepted', async () => {
    const l = await lead({}, 1, { fullName: '', line1: '' });
    const e = (await admin.post(`${base}/${l.id}/convert`).send({}).expect(400)).body.errors.map((x: { path: string }) => x.path);
    expect(e.sort()).toEqual(['fullName', 'line1']);
    expect((await one(l.phone)).status).toBe('NEW');
    await admin.post(`${base}/${l.id}/dismiss`).send({ reason: 'Not interested' }).expect(200);
    await admin.post(`${base}/${l.id}/convert`).send({ fullName: 'Called Back', line1: 'House 1' }).expect(201);
    expect(await one(l.phone)).toMatchObject({ status: 'CONVERTED', dismissReason: null, dismissedById: null });
  });
});
