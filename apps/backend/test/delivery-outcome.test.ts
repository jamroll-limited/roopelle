import type { DeliveryOrderDTO, OrderRefusedDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { Prisma, type Order } from '../src/generated/prisma/client.js';
import { partialTotal } from '../src/modules/orders/outcome.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const product = async (price: string) => (await admin.post('/admin/products').send(productBody({}, { regularPrice: price, stockQuantity: 500 })).expect(201)).body.variants[0].id as string;
const [vA, vB] = [await product('1000'), await product('500')];

interface Man { id: string; c: TestClient; partner: { id: string; name: string } }
const login = async (email: string) => { const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c; };
const staff = async (roles: string[]) => {
  const email = `${uniq('oc')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  return { id, c: await login(email) };
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('OC '), phone: '01811111111', employeeId: u.id }).expect(201)).body;
  return { ...u, partner };
};
/** A registered Customer, so the Customer counts move. */
const buyer = async () => {
  const c = t.client(); const email = `${uniq('buyer')}@test.local`;
  await t.register(c, { name: 'Buyer One', email, password });
  return { c, id: (await t.db.user.findUniqueOrThrow({ where: { email } })).id };
};
const customer = async (id: string) => {
  const b = (await admin.get(`/admin/customers/${id}`).expect(200)).body;
  return { orders: b.ordersCount, delivered: b.deliveredCount, returned: b.returnedCount, rejected: b.rejectedCount, tag: b.tag, success: b.successRate, spent: Number(b.totalSpent) };
};

/** A Confirmed, Packed COD order (2 x 1000 and 3 x 500 unless told otherwise), scanned into a Handover the Delivery man accepted: Handed over. */
const handedOver = async (m: Man, o: { lines?: [string, number][]; as?: { c: TestClient } } = {}): Promise<Order> => {
  const c = o.as?.c ?? t.client();
  for (const [variantId, quantity] of o.lines ?? [[vA, 2], [vB, 3]]) await c.post('/cart/items').send({ variantId, quantity }).expect(201);
  const method = (await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200)).body.selectedShippingMethodId;
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const { id } = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await admin.post(`/admin/orders/${id}/confirm`).send({}).expect(200);
  await admin.post('/admin/orders/print').send({ ids: [id] }).expect(200);
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: tomorrow() }).expect(201)).body;
  const placed = await t.db.order.findUniqueOrThrow({ where: { id } });
  await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(placed.invoiceNumber) }).expect(200);
  await m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged: [] }).expect(200);
  return t.db.order.findUniqueOrThrow({ where: { id } });
};
const items = (o: Order) => t.db.orderItem.findMany({ where: { orderId: o.id }, orderBy: { unitPrice: 'desc' } });
const outcome = (m: Man, o: Order, body: object) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send(body);
const cash = (n: Prisma.Decimal | number | string) => Number(n).toFixed(2);
const smsFor = (o: Order) => t.db.smsLog.findMany({ where: { orderId: o.id, purpose: 'ORDER_DELIVERED' } });
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const text = (r: { body: unknown }) => JSON.stringify(r.body);

afterAll(async () => {
  await t.db.partnerLedgerEntry.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.missingGoods.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'OC ' } } });
  await t.app.close();
});

describe('Only his own Handed-over orders', () => {
  it('lists his Handed-over orders with lines and cash to collect, nobody else\'s; Store and Managers see any Delivery man\'s through the office route', async () => {
    const [a, b] = [await man(), await man()];
    const mine = await handedOver(a); const theirs = await handedOver(b);
    const list = (await a.c.get('/admin/me/orders').expect(200)).body as { items: DeliveryOrderDTO[]; total: number; partner: { id: string } };
    expect(list.partner.id).toBe(a.partner.id);
    expect(list.items.map((o) => o.id)).toEqual([mine.id]);
    expect(list.items[0]).toMatchObject({ status: 'HANDED_OVER', cashToCollect: cash(mine.grandTotal), outcomeTotal: null, address: expect.stringContaining('Mirpur'), policeStation: station.name });
    expect(list.items[0].lines.map((l) => [l.quantity, l.keptQuantity, l.refused, l.missing])).toEqual([[2, null, 0, 0], [3, null, 0, 0]]);
    expect((await admin.get(`/admin/delivery-men/${b.partner.id}/orders`).expect(200)).body.items.map((o: { id: string }) => o.id)).toEqual([theirs.id]);
    await a.c.get(`/admin/delivery-men/${b.partner.id}/orders`).expect(403);
  });

  it('refuses another Delivery man\'s order, an order not Handed over, and a missing one, all with 404, and changes nothing', async () => {
    const [a, b] = [await man(), await man()];
    const o = await handedOver(a);
    await outcome(b, o, { outcome: 'DELIVERED', cashCollected: cash(o.grandTotal) }).expect(404);
    await outcome(a, { ...o, id: 'nope' }, { outcome: 'DELIVERED', cashCollected: '0' }).expect(404);
    const packed = await (async () => { // Packed, in an open Handover for him, not accepted
      const c = t.client(); await c.post('/cart/items').send({ variantId: vA, quantity: 1 }).expect(201);
      const method = (await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200)).body.selectedShippingMethodId;
      const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
      const { id } = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
      await admin.post(`/admin/orders/${id}/confirm`).send({}).expect(200); await admin.post('/admin/orders/print').send({ ids: [id] }).expect(200);
      const h = (await admin.post('/admin/handovers').send({ partnerId: a.partner.id, deliveryDate: tomorrow() }).expect(201)).body;
      const p = await t.db.order.findUniqueOrThrow({ where: { id } });
      await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(p.invoiceNumber) }).expect(200);
      return p;
    })();
    await outcome(a, packed, { outcome: 'DELIVERED', cashCollected: cash(packed.grandTotal) }).expect(404);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('HANDED_OVER');
    expect((await t.db.order.findUniqueOrThrow({ where: { id: packed.id } })).status).toBe('PACKED');
  });

  it('is permission-gated: Store may record any order\'s outcome only with delivery.update (Admin), a Delivery man cannot use the office routes, and only roles with return.check record Missing goods', async () => {
    const a = await man(); const store = await staff(['STORE']); const manager = await staff(['MANAGER']); const team = await staff(['ORDER_TEAM']);
    const o = await handedOver(a);
    await a.c.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(403);
    await store.c.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(403);
    await manager.c.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(403);
    await admin.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
    const [line] = await items(o);
    await team.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: line.id, quantity: 1 }).expect(403);
    await a.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: line.id, quantity: 1 }).expect(403);
    await a.c.get(`/admin/orders/${o.id}/missing-goods`).expect(403);
  });
});

describe('Delivered and Returned', () => {
  it('Delivered: status, kept quantities, cash, payment, Order log with who and cash collected, Customer counts and tag, one Delivered SMS', async () => {
    const m = await man(); const b = await buyer();
    const o = await handedOver(m, { as: b });
    expect(await customer(b.id)).toMatchObject({ orders: 1, delivered: 0, returned: 0 });
    const res = await outcome(m, o, { outcome: 'DELIVERED', cashCollected: cash(o.grandTotal), note: 'Handed to the Customer' }).expect(200);
    expect(res.body).toMatchObject({ id: o.id, status: 'DELIVERED', outcomeTotal: cash(o.grandTotal), cashCollected: cash(o.grandTotal), paymentStatus: 'PAID' });
    expect(res.body.lines.map((l: { keptQuantity: number; refused: number }) => [l.keptQuantity, l.refused])).toEqual([[2, 0], [3, 0]]);
    const row = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(row).toMatchObject({ status: 'DELIVERED', paymentStatus: 'PAID' }); expect(row.outcomeAt).not.toBeNull();
    expect(await t.db.payment.findFirstOrThrow({ where: { orderId: o.id, provider: 'cod' } })).toMatchObject({ status: 'PAID' });
    const log = await t.db.orderLog.findMany({ where: { orderId: o.id }, orderBy: { createdAt: 'asc' } });
    expect(log.find((l) => l.field === 'status' && l.toValue === 'DELIVERED')).toMatchObject({ fromValue: 'HANDED_OVER', actorId: m.id });
    expect(log.find((l) => l.field === 'cashCollected')).toMatchObject({ toValue: cash(o.grandTotal), actorId: m.id });
    expect(await customer(b.id)).toMatchObject({ orders: 1, delivered: 1, returned: 0, tag: 'NEW', success: 100, spent: Number(o.grandTotal) });
    expect(await smsFor(o)).toHaveLength(1);
    expect(await t.db.shipment.count({ where: { orderId: o.id, status: { not: 'DELIVERED' } } })).toBe(0);
  });

  it('Returned: nothing collected, every line refused (expected back), Customer return counted, no Delivered SMS, payment stays unpaid', async () => {
    const m = await man(); const b = await buyer();
    const o = await handedOver(m, { as: b });
    expect(text(await outcome(m, o, { outcome: 'RETURNED', cashCollected: '10' }).expect(400))).toContain('Nothing is to be collected');
    const res = await outcome(m, o, { outcome: 'RETURNED', cashCollected: '0', note: 'Customer not home' }).expect(200);
    expect(res.body).toMatchObject({ status: 'RETURNED', outcomeTotal: '0.00', cashCollected: '0.00', paymentStatus: 'UNPAID' });
    expect(res.body.lines.map((l: { keptQuantity: number; refused: number }) => [l.keptQuantity, l.refused])).toEqual([[0, 2], [0, 3]]);
    expect(await customer(b.id)).toMatchObject({ delivered: 0, returned: 1, spent: 0, success: 0 });
    expect(await smsFor(o)).toHaveLength(0);
    expect((await t.db.payment.findFirstOrThrow({ where: { orderId: o.id, provider: 'cod' } })).status).not.toBe('PAID');
  });

  it('cash collected: not above what is to be collected, may be less (a shortfall is recorded), and a paid order collects nothing', async () => {
    const m = await man();
    const o = await handedOver(m);
    expect(text(await outcome(m, o, { outcome: 'DELIVERED', cashCollected: cash(Number(o.grandTotal) + 1) }).expect(400))).toContain('cashCollected');
    await outcome(m, o, { outcome: 'DELIVERED', cashCollected: '-5' }).expect(400);
    await outcome(m, o, { outcome: 'DELIVERED' }).expect(400);
    await outcome(m, o, { outcome: 'CANCELLED', cashCollected: '0' }).expect(400);
    await outcome(m, o, { outcome: 'DELIVERED', cashCollected: cash(Number(o.grandTotal) - 100) }).expect(200);
    expect(await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: 'DELIVERED', cashCollected: new Prisma.Decimal(Number(o.grandTotal) - 100) });
    const paid = await handedOver(m); await t.db.order.update({ where: { id: paid.id }, data: { paymentStatus: 'PAID' } });
    await outcome(m, paid, { outcome: 'DELIVERED', cashCollected: '1' }).expect(400);
    await outcome(m, paid, { outcome: 'DELIVERED', cashCollected: '0' }).expect(200);
  });
});

describe('Partial delivery', () => {
  it('needs every line, kept not above ordered, at least one kept and at least one refused', async () => {
    const m = await man(); const o = await handedOver(m);
    const [a, b] = await items(o);
    const send = (lines: { itemId: string; keptQuantity: number }[]) => outcome(m, o, { outcome: 'PARTIAL_DELIVERY', lines, cashCollected: '0' });
    expect(text(await send([{ itemId: a.id, keptQuantity: 3 }, { itemId: b.id, keptQuantity: 1 }]).expect(400))).toContain('cannot be more than the 2 ordered');
    expect(text(await send([{ itemId: a.id, keptQuantity: 1 }]).expect(400))).toContain('every line');
    expect(text(await send([{ itemId: a.id, keptQuantity: 1 }, { itemId: a.id, keptQuantity: 1 }]).expect(400))).toContain('twice');
    expect(text(await send([{ itemId: a.id, keptQuantity: 1 }, { itemId: 'other-order-line', keptQuantity: 1 }]).expect(400))).toContain('does not belong');
    expect(text(await send([{ itemId: a.id, keptQuantity: 0 }, { itemId: b.id, keptQuantity: 0 }]).expect(400))).toContain('mark the order Returned');
    expect(text(await send([{ itemId: a.id, keptQuantity: 2 }, { itemId: b.id, keptQuantity: 3 }]).expect(400))).toContain('mark the order Delivered');
    await send([{ itemId: a.id, keptQuantity: -1 }, { itemId: b.id, keptQuantity: 1 }]).expect(400);
    await send([]).expect(400);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('HANDED_OVER');
    expect((await items(o)).every((i) => i.keptQuantity === null)).toBe(true);
  });

  it('recomputes the total from the kept quantities (delivery charge and packaging charged in full), stores kept per line, marks the refused quantity, and counts the Customer for what they kept', async () => {
    const m = await man(); const b = await buyer();
    const o = await handedOver(m, { as: b });
    const [a, c] = await items(o);
    const keptSubtotal = 1000 * 1 + 500 * 2; // one of the two 1000s, two of the three 500s
    const expected = keptSubtotal + Number(o.shippingTotal) + Number(o.packagingTotal) + Number(o.taxTotal) - 0; // no order discount here
    expect(Number(o.discountTotal)).toBe(0);
    expect(expected).toBeLessThan(Number(o.grandTotal));
    expect(text(await outcome(m, o, { outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: a.id, keptQuantity: 1 }, { itemId: c.id, keptQuantity: 2 }], cashCollected: cash(expected + 0.01) }).expect(400))).toContain(`more than ${cash(expected)}`);
    const res = await outcome(m, o, { outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: a.id, keptQuantity: 1 }, { itemId: c.id, keptQuantity: 2 }], cashCollected: cash(expected), note: 'Kept some' }).expect(200);
    expect(res.body).toMatchObject({ status: 'PARTIAL_DELIVERY', outcomeTotal: cash(expected), cashCollected: cash(expected), paymentStatus: 'PAID', cashToCollect: '0.00' });
    expect(res.body.lines.map((l: { quantity: number; keptQuantity: number; refused: number }) => [l.quantity, l.keptQuantity, l.refused])).toEqual([[2, 1, 1], [3, 2, 1]]);
    expect((await items(o)).map((i) => i.keptQuantity)).toEqual([1, 2]);
    expect(await t.db.payment.findFirstOrThrow({ where: { orderId: o.id, provider: 'cod' } })).toMatchObject({ status: 'PAID', amount: new Prisma.Decimal(expected) });
    expect(await customer(b.id)).toMatchObject({ delivered: 1, returned: 0, spent: expected });
    const log = await t.db.orderLog.findMany({ where: { orderId: o.id } });
    expect(log.filter((l) => l.field === 'keptQuantity').map((l) => [l.fromValue, l.toValue]).sort()).toEqual([['2', '1'], ['3', '2']]);
    expect(log.find((l) => l.field === 'status' && l.toValue === 'PARTIAL_DELIVERY')).toMatchObject({ fromValue: 'HANDED_OVER', actorId: m.id });
    expect(await smsFor(o)).toHaveLength(1);
  });

  it('shares the order discount by the kept share of the items and rounds each part to the nearest poisha', () => {
    const d = (n: string) => new Prisma.Decimal(n);
    const o = { paymentStatus: 'UNPAID', subtotal: d('4000'), discountTotal: d('400'), shippingTotal: d('100'), packagingTotal: d('20'), taxTotal: d('0'), grandTotal: d('3720'), items: [{ id: 'a', quantity: 2, lineTotal: d('2000') }, { id: 'b', quantity: 4, lineTotal: d('2000') }] };
    // keeps 1 of a (1000) and 2 of b (1000): 2000 of 4000 kept, so 200 of the 400 discount
    expect(partialTotal(o, new Map([['a', 1], ['b', 2]]))).toBe((2000 - 200 + 100 + 20) * 100);
    // 1 of 3 at 100.00: 33.33 kept; the discount share 10% of the subtotal of 100.00 = 10.00 * 33.33/100 = 3.33
    const odd = { ...o, subtotal: d('100'), discountTotal: d('10'), shippingTotal: d('0'), packagingTotal: d('0'), items: [{ id: 'x', quantity: 3, lineTotal: d('100') }] };
    expect(partialTotal(odd, new Map([['x', 1]]))).toBe(3333 - 333);
  });
});

describe('Outcome is final', () => {
  it('a second report by the Delivery man or Store is refused and nothing changes; two reports racing record exactly one', async () => {
    const m = await man(); const b = await buyer();
    const o = await handedOver(m, { as: b });
    await outcome(m, o, { outcome: 'DELIVERED', cashCollected: cash(o.grandTotal) }).expect(200);
    expect(text(await outcome(m, o, { outcome: 'RETURNED', cashCollected: '0' }).expect(400))).toContain('Only a Manager can change it');
    await admin.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(400);
    expect(await customer(b.id)).toMatchObject({ delivered: 1, returned: 0 });

    const race = await handedOver(m, { as: await buyer() });
    const res = await Promise.all([outcome(m, race, { outcome: 'DELIVERED', cashCollected: cash(race.grandTotal) }), outcome(m, race, { outcome: 'DELIVERED', cashCollected: cash(race.grandTotal) })]);
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status !== 200).every((r) => r.status === 400 || r.status === 409)).toBe(true);
    expect(await smsFor(race)).toHaveLength(1);
    expect(await t.db.orderLog.count({ where: { orderId: race.id, field: 'status', toValue: 'DELIVERED' } })).toBe(1);
  });

  it('a Manager changes it with a required note: counts are corrected not doubled, payment follows, the change is in the Order log and audit log, and the Delivered SMS is not sent twice', async () => {
    const m = await man(); const b = await buyer(); const manager = await staff(['MANAGER']);
    const o = await handedOver(m, { as: b });
    await outcome(m, o, { outcome: 'DELIVERED', cashCollected: cash(o.grandTotal) }).expect(200);
    await m.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0', note: 'Taken back' }).expect(403);
    await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(400);
    await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0', note: 'ab' }).expect(400);
    expect(await customer(b.id)).toMatchObject({ delivered: 1, returned: 0 });

    const res = await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0', note: 'Customer sent it back at the door' }).expect(200);
    expect(res.body).toMatchObject({ status: 'RETURNED', outcomeTotal: '0.00', paymentStatus: 'UNPAID' });
    expect(await customer(b.id)).toMatchObject({ delivered: 0, returned: 1, spent: 0, success: 0 });
    expect((await t.db.payment.findFirstOrThrow({ where: { orderId: o.id, provider: 'cod' } })).status).not.toBe('PAID');
    const log = await t.db.orderLog.findMany({ where: { orderId: o.id, field: 'status' }, orderBy: { createdAt: 'asc' } });
    expect(log.at(-1)).toMatchObject({ fromValue: 'DELIVERED', toValue: 'RETURNED', actorId: manager.id });
    expect(log.at(-1)!.note).toContain('Customer sent it back at the door');
    expect(await t.db.auditLog.count({ where: { entityId: o.id, action: 'order.outcome.change', actorId: manager.id } })).toBe(1);

    const [a, c] = await items(o);
    await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: a.id, keptQuantity: 1 }, { itemId: c.id, keptQuantity: 0 }], cashCollected: '0', note: 'Customer kept one after all' }).expect(200);
    expect(await customer(b.id)).toMatchObject({ delivered: 1, returned: 0 });
    expect((await customer(b.id)).spent).toBeLessThan(Number(o.grandTotal));
    expect(await smsFor(o)).toHaveLength(1); // sent at the first Delivered, never again on a change

    const open = await handedOver(m);
    await manager.c.post(`/admin/orders/${open.id}/outcome/change`).send({ outcome: 'DELIVERED', cashCollected: '0', note: 'No outcome yet' }).expect(400);
  });

  it('a Returned order a Manager turns into Delivered sends the Delivered SMS then, once', async () => {
    const m = await man(); const manager = await staff(['MANAGER']);
    const o = await handedOver(m);
    await outcome(m, o, { outcome: 'RETURNED', cashCollected: '0' }).expect(200);
    expect(await smsFor(o)).toHaveLength(0);
    await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'DELIVERED', cashCollected: cash(o.grandTotal), note: 'It was delivered after all' }).expect(200);
    expect(await smsFor(o)).toHaveLength(1);
  });
});

describe('Missing goods', () => {
  it('needs an outcome first; records at most what was refused and not yet recorded, per line; Lost on the original Batch at quantity 0, value at sale price against the Delivery man, on-hand untouched', async () => {
    const m = await man(); const store = await staff(['STORE']);
    const o = await handedOver(m);
    const [a, c] = await items(o);
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 1 }).expect(400);

    const total = 3 * 500 + Number(o.shippingTotal) + Number(o.packagingTotal) + Number(o.taxTotal);
    await outcome(m, o, { outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: a.id, keptQuantity: 0 }, { itemId: c.id, keptQuantity: 3 }], cashCollected: cash(total) }).expect(200);
    const sale = await t.db.stockMovement.findFirstOrThrow({ where: { referenceType: 'order', referenceId: o.id, variantId: vA, kind: 'SALE' } });
    const before = await onHand(vA); const movementsBefore = await t.db.stockMovement.count({ where: { variantId: vA } });

    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 3 }).expect(400); // only 2 refused
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: c.id, quantity: 1 }).expect(400); // nothing refused on that line
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 0 }).expect(400);
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: 'nope', quantity: 1 }).expect(404);
    expect(await t.db.missingGoods.count({ where: { orderId: o.id } })).toBe(0);

    const res = await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 1, note: 'Not in the bag' }).expect(200);
    expect(res.body as OrderRefusedDTO).toMatchObject({ orderId: o.id, partner: { id: m.partner.id }, missingGoods: [{ orderItemId: a.id, quantity: 1, unitPrice: '1000.00', amount: '1000.00', note: 'Not in the bag', createdBy: 'Rafiq Hossain' }] });
    expect(res.body.lines).toEqual([expect.objectContaining({ itemId: a.id, refused: 2, missing: 1 })]);
    const row = await t.db.missingGoods.findFirstOrThrow({ where: { orderId: o.id } });
    expect(row).toMatchObject({ deliveryPartnerId: m.partner.id, orderItemId: a.id, quantity: 1, createdById: store.id });
    expect(row.amount.toFixed(2)).toBe('1000.00');
    const lost = await t.db.stockMovement.findFirstOrThrow({ where: { variantId: vA, kind: 'LOST' } });
    expect(lost).toMatchObject({ batchId: sale.batchId, quantity: 0, referenceType: 'missing-goods', referenceId: row.id, actorId: store.id });
    expect(lost.note).toContain('Lost 1');
    expect(await onHand(vA)).toBe(before); // the goods left on-hand at Sale; no second write-off
    expect(await t.db.stockMovement.count({ where: { variantId: vA } })).toBe(movementsBefore + 1);

    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 2 }).expect(400); // 1 left
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 1 }).expect(200);
    await store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 1 }).expect(400); // all accounted for
    expect((await t.db.missingGoods.findMany({ where: { orderId: o.id } })).reduce((s, r) => s + Number(r.amount), 0)).toBe(2000);
    const seen = (await store.c.get(`/admin/orders/${o.id}/missing-goods`).expect(200)).body as OrderRefusedDTO;
    expect(seen.lines).toEqual([expect.objectContaining({ itemId: a.id, refused: 2, missing: 2 })]);
    expect(seen.missingGoods).toHaveLength(2);
  });

  it('a Returned order refuses every line; two Store users racing for the last unit record it once; a Manager cannot cut the refusal below what is recorded', async () => {
    const m = await man(); const store = await staff(['STORE']); const manager = await staff(['MANAGER']);
    const o = await handedOver(m, { lines: [[vA, 2]] });
    await outcome(m, o, { outcome: 'RETURNED', cashCollected: '0' }).expect(200);
    const [a] = await items(o);
    const res = await Promise.all([1, 2].map(() => store.c.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: a.id, quantity: 2 })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 400)).toHaveLength(1);
    expect(await t.db.missingGoods.count({ where: { orderId: o.id } })).toBe(1);
    expect(await t.db.stockMovement.count({ where: { variantId: vA, kind: 'LOST', referenceType: 'missing-goods', referenceId: (await t.db.missingGoods.findFirstOrThrow({ where: { orderId: o.id } })).id } })).toBe(1);

    const res2 = await manager.c.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'DELIVERED', cashCollected: cash(o.grandTotal), note: 'Customer kept both' }).expect(400);
    expect(text(res2)).toContain('Missing goods recorded');
    expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('RETURNED');
  });
});
