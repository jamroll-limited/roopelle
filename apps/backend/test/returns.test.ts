import { PERMISSIONS as P, fromMinor, toMinor, type DeliveryPartnerDTO, type MerchandiseReportDTO, type PendingReturnDTO, type ReturnDTO, type ReturnRoomDTO, type ShipmentReportDTO, type UnfitItemDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { OPENING_SUPPLIER_ID } from '../src/modules/stock/stock.service.js';
import { address, boot, buyStock, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const reason = ((await admin.get('/admin/adjustments/reasons').expect(200)).body as string[])[0];
interface Staff { id: string; c: TestClient }
interface Man extends Staff { partner: { id: string } }
const staff = async (roles: string[]): Promise<Staff> => {
  const email = `${uniq('rt')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return { id, c };
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('OC '), phone: '01811111111', employeeId: u.id }).expect(201)).body as { id: string };
  return { ...u, partner };
};
const supplier = async () => (await admin.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201)).body as { id: string; name: string };

/** A fresh product with one purchased Batch of `quantity` units at `unitCost` from `s`, so on-hand and cost are exact. */
const stocked = async (s: { id: string }, quantity = 20, unitCost = '25') => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 0 })).expect(201)).body as { name: string; variants: { id: string }[] };
  const variantId = p.variants[0].id;
  const r = (await buyStock(admin, { supplierId: s.id, purchasedAt: today, lines: [{ variantId, quantity, unitCost, batchCode: uniq('B') }] })) as { lines: { batchId: string }[] };
  return { variantId, batchId: r.lines[0].batchId, name: p.name };
};
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;

const handedOver = async (m: Man, lines: [string, number][]): Promise<Order> => {
  const c = t.client();
  for (const [variantId, quantity] of lines) await c.post('/cart/items').send({ variantId, quantity }).expect(201);
  const method = (await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200)).body.selectedShippingMethodId;
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const { id } = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await admin.post(`/admin/orders/${id}/confirm`).send({}).expect(200);
  return packAndHandOver(m, id);
};
const packAndHandOver = async (m: Man, id: string) => {
  await admin.post('/admin/orders/print').send({ ids: [id] }).expect(200);
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: tomorrow() }).expect(201)).body;
  const placed = await t.db.order.findUniqueOrThrow({ where: { id } });
  await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(placed.invoiceNumber) }).expect(200);
  await m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged: [] }).expect(200);
  return t.db.order.findUniqueOrThrow({ where: { id } });
};
const items = (o: Order) => t.db.orderItem.findMany({ where: { orderId: o.id }, orderBy: { id: 'asc' } });
const returned = (m: Man, o: Order) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
const intake = (c: TestClient, o: { id: string }, lines: { orderItemId: string; quantity: number }[], note?: string) => c.post(`/admin/orders/${o.id}/returns`).send({ lines, note, reason: 'Other' });
const check = (c: TestClient, r: ReturnDTO, lines: { fit: number; unfit: number; opened?: boolean; reason?: string }[]) => c.post(`/admin/returns/${r.id}/check`).send({ lines: r.lines.map((l, n) => ({ lineId: l.id, ...lines[n] })) });
const unfitOf = async (c: TestClient, orderId: string) => ((await c.get('/admin/unfit').expect(200)).body as UnfitItemDTO[]).filter((u) => u.orderId === orderId);
const setLate = (value: boolean) => admin.put('/admin/settings/returns.late').send({ value }).expect(200);

/** One returned order of `qty` units of `v`, a Return of `n` units received, ready to check. */
const received = async (m: Man, v: { variantId: string }, qty: number, n = qty) => {
  const o = await handedOver(m, [[v.variantId, qty]]);
  await returned(m, o);
  const [line] = await items(o);
  const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: n }]).expect(200)).body as ReturnDTO;
  return { o, line, ret };
};

afterAll(async () => {
  await setLate(false);
  await t.db.partnerLedgerEntry.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.missingGoods.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'OC ' } } });
  await t.app.close();
});

describe('Fit goods go back on-hand on the original Batch', () => {
  it('does not let a correction count received goods as kept, before or after the check', async () => {
    const m = await man(); const v = await stocked(await supplier());
    const { o, line, ret } = await received(m, v, 3, 2);
    const revise = (keptQuantity: number) => admin.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'PARTIAL_DELIVERY', lines: [{ itemId: line.id, keptQuantity }], cashCollected: '0', note: 'Correcting units kept' });
    await revise(2).expect(400);
    await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200); // one fit and one recorded missing
    await revise(2).expect(400);
    await revise(1).expect(200);
    expect(await onHand(v.variantId)).toBe(18);
  });

  it('raises on-hand with RETURN movements on the Batch the order took them from, once, and logs received and checked on the order', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const { o, ret } = await received(m, v, 3);
    expect(ret).toMatchObject({ status: 'OPEN', orderNumber: `RP-${o.number}`, lines: [{ quantity: 3, fit: null, unfit: null, missing: null }] });
    expect(await onHand(v.variantId)).toBe(17);
    const done = (await check(admin, ret, [{ fit: 3, unfit: 0 }]).expect(200)).body as ReturnDTO;
    expect(done).toMatchObject({ status: 'CHECKED', lines: [{ fit: 3, unfit: 0, missing: 0 }] });
    expect(await onHand(v.variantId)).toBe(20);
    const moves = await t.db.stockMovement.findMany({ where: { referenceType: 'return', referenceId: ret.id } });
    expect(moves.map((x) => [x.kind, x.quantity, x.batchId])).toEqual([['RETURN', 3, v.batchId]]);
    expect((await t.db.stockBatch.findUniqueOrThrow({ where: { id: v.batchId } })).quantity).toBe(20);
    expect((await t.db.orderLog.findMany({ where: { orderId: o.id, field: 'return' }, orderBy: { createdAt: 'asc' } })).map((l) => l.toValue)).toEqual(['received', 'checked']);
    await check(admin, ret, [{ fit: 3, unfit: 0 }]).expect(409);
    expect(await onHand(v.variantId)).toBe(20);
  });

  it('lets only one of two simultaneous checks through, so stock is never raised twice', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const { ret } = await received(m, v, 2);
    const store = await staff(['STORE']);
    const res = await Promise.all([check(admin, ret, [{ fit: 2, unfit: 0 }]), check(store.c, ret, [{ fit: 2, unfit: 0 }])]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await onHand(v.variantId)).toBe(20);
    expect(await t.db.stockMovement.count({ where: { referenceType: 'return', referenceId: ret.id } })).toBe(1);
  });
});

describe('Unfit goods stay off the count', () => {
  it('lists Unfit units per Batch with the reason and the source order, without touching on-hand', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const { o, ret } = await received(m, v, 3);
    await check(admin, ret, [{ fit: 1, unfit: 2, reason: 'Crushed box' }]).expect(200);
    expect(await onHand(v.variantId)).toBe(18);
    const [u] = await unfitOf(admin, o.id);
    expect(u).toMatchObject({ variantId: v.variantId, batchId: v.batchId, orderNumber: `RP-${o.number}`, quantity: 2, remaining: 2, pending: 0, available: 2, reason: 'Crushed box', unitCost: '25.00', supplier: { id: s.id } });
    expect(await t.db.stockMovement.count({ where: { referenceType: 'return', referenceId: ret.id, kind: 'RETURN', quantity: 1 } })).toBe(1);
  });

  it('forces opened goods to be Unfit with the default reason, and refuses opened goods counted as fit', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const { o, ret } = await received(m, v, 2);
    await check(admin, ret, [{ fit: 1, unfit: 1, opened: true }]).expect(400);
    await check(admin, ret, [{ fit: 0, unfit: 1, reason: undefined }]).expect(400); // Unfit needs a reason unless opened
    await check(admin, ret, [{ fit: 0, unfit: 2, opened: true }]).expect(200);
    expect(await onHand(v.variantId)).toBe(18);
    expect(await unfitOf(admin, o.id)).toMatchObject([{ quantity: 2, reason: 'Opened by Customer' }]);
    expect((await t.db.returnLine.findFirstOrThrow({ where: { returnId: ret.id } })).opened).toBe(true);
  });
});

describe('Limits and missing goods', () => {
  it('limits a Return to what the Customer refused, less what Missing goods and earlier Returns account for, and one open Return per line', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const o = await handedOver(m, [[v.variantId, 3]]);
    const [line] = await items(o);
    await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(400); // still Handed over
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: line.id, keptQuantity: 1 }] }).expect(200);
    const over = await intake(admin, o, [{ orderItemId: line.id, quantity: 3 }]).expect(400);
    expect(over.body.errors[0].path).toBe('lines.0.quantity');
    await intake(admin, o, [{ orderItemId: line.id, quantity: 0 }]).expect(400);
    await intake(admin, o, [{ orderItemId: 'nope', quantity: 1 }]).expect(400);
    await admin.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: line.id, quantity: 1 }).expect(200); // 2 refused, 1 not coming back
    expect(((await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.room as ReturnRoomDTO).lines[0].room).toBe(1);
    await intake(admin, o, [{ orderItemId: line.id, quantity: 2 }]).expect(400);
    const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
    await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(400); // waiting for the check
    await check(admin, ret, [{ fit: 1, unfit: 1 }]).expect(400); // more than received
    await check(admin, { ...ret, lines: [] }, []).expect(400);
    await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200);
    const room = ((await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.room as ReturnRoomDTO);
    expect(room).toMatchObject({ allowed: true, lines: [{ room: 0, waiting: false }] });
    expect((await t.db.orderItem.findUniqueOrThrow({ where: { id: line.id } })).keptQuantity).toBe(1);
  });

  it('records what the check did not find as Missing goods owed by the Delivery partner, and Lost stock on the Batch', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const { o, line, ret } = await received(m, v, 3, 3);
    await check(admin, ret, [{ fit: 1, unfit: 1, reason: 'Leaking' }]).expect(200);
    const [mg] = await t.db.missingGoods.findMany({ where: { orderId: o.id } });
    expect(mg).toMatchObject({ orderItemId: line.id, quantity: 1, deliveryPartnerId: m.partner.id });
    expect(mg.amount.toFixed(2)).toBe('1000.00');
    const lost = await t.db.stockMovement.findMany({ where: { referenceType: 'missing-goods', referenceId: mg.id } });
    expect(lost.map((x) => [x.kind, x.batchId, x.quantity])).toEqual([['LOST', v.batchId, 0]]);
    expect(await onHand(v.variantId)).toBe(18); // 17 after the sale + 1 fit
    expect((await admin.get(`/admin/returns/${ret.id}`).expect(200)).body.lines[0]).toMatchObject({ fit: 1, unfit: 1, missing: 1 });
  });

  it('finds Returns by numeric phone as well as order number without overflowing the order field', async () => {
    const v = await stocked(await supplier());
    const { o, ret } = await received(await man(), v, 1);
    for (const q of [o.phone, String(o.number), ret.orderNumber]) {
      const list = await admin.get('/admin/returns').query({ q, variantId: v.variantId }).expect(200);
      expect(list.body.items).toMatchObject([{ id: ret.id }]);
    }
    const csv = await admin.get('/admin/returns/export.csv').query({ q: o.phone, variantId: v.variantId }).expect(200);
    expect(csv.text).toContain(ret.orderNumber);
    expect((await admin.get('/admin/returns').query({ q: '9999999999999999999999' }).expect(200)).body.items).toEqual([]);
  });

  it.each(['explicit zero', 'omitted'])('credits a fully kept second SKU only when confirmed at Pathao partial intake (%s)', async (entry) => {
    const s = await supplier(); const a = await stocked(s); const b = await stocked(s);
    const o = (await admin.post('/admin/orders/manual').send({
      phone: address.phone, name: address.fullName, policeStationId: station.id, line1: address.line1, source: 'PHONE', confirm: true,
      discount: entry === 'omitted' ? '300' : '0', deliveryCharge: '70',
      items: [{ variantId: a.variantId, quantity: 1 }, { variantId: b.variantId, quantity: 2 }],
    }).expect(201)).body as { id: string; orderNumber: string };
    const totals = async () => ((await admin.get('/admin/reports/merchandise').query({ from: today, to: today }).expect(200)).body as MerchandiseReportDTO).totals;
    const before = await totals();
    const detail = async () => (await admin.get(`/admin/orders/${o.id}`).expect(200)).body;
    const { userId } = await detail();
    const customer = async () => (await admin.get(`/admin/customers/${userId}`).expect(200)).body;
    const prior = await customer();
    const partners = (await admin.get('/admin/delivery-partners').expect(200)).body as DeliveryPartnerDTO[];
    const stationUrl = `/admin/locations/stations/${station.id}`;
    await admin.patch(stationUrl).send({ deliveryPartnerId: partners.find((p) => p.courierCode === 'PATHAO')!.id }).expect(200);
    try {
      await admin.post('/admin/orders/print').send({ ids: [o.id] }).expect(200);
      const booked = (await admin.post('/admin/pathao/book').send({ orderIds: [o.id] }).expect(200)).body.results[0];
      expect(booked.ok).toBe(true);
      await t.raw().post('/api/v1/webhooks/pathao').set('X-PATHAO-Signature', 'test-pathao-webhook-secret')
        .send({ consignment_id: booked.consignmentId, merchant_order_id: o.orderNumber, event: 'order.partial-delivery', updated_at: `${today} 12:00:00`, collected_amount: '2000' }).expect(202);
    } finally { await admin.patch(stationUrl).send({ deliveryPartnerId: station.deliveryPartnerId }).expect(200); }

    const room = (await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.room as ReturnRoomDTO;
    expect(room.status).toBe('PARTIAL_DELIVERY');
    expect(room.lines.map((l) => l.keptQuantity)).toEqual([null, null]);
    expect(await totals()).toEqual(before);
    const refused = { orderItemId: room.lines.find((l) => l.name === a.name)!.itemId, quantity: 1 };
    const retained = { orderItemId: room.lines.find((l) => l.name === b.name)!.itemId, quantity: 0 };
    await intake(admin, o, [{ ...refused, quantity: 0 }, retained]).expect(400);
    const duplicate = await intake(admin, o, [refused, retained, retained]).expect(400);
    expect(duplicate.body.errors[0].path).toBe('lines.2.orderItemId');

    const explicit = entry === 'explicit zero';
    const ret = (await intake(admin, o, explicit ? [refused, retained] : [refused]).expect(200)).body as ReturnDTO;
    expect(ret.lines).toMatchObject([refused]);
    const expected = explicit ? { units: before.units + 2, value: fromMinor(toMinor(before.value) + 200_000) } : before;
    expect(await totals()).toEqual(expected);
    await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200);
    expect(await totals()).toEqual(expected);
    const after = (await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.room as ReturnRoomDTO;
    expect(after.lines.find((l) => l.itemId === refused.orderItemId)).toMatchObject({ keptQuantity: 0, room: 0, waiting: false });
    expect(after.lines.find((l) => l.itemId === retained.orderItemId)).toMatchObject({ keptQuantity: explicit ? 2 : null, room: explicit ? 0 : 2, waiting: false });
    const order = await detail();
    if (explicit) expect(order.logs).toContainEqual(expect.objectContaining({ field: 'keptQuantity', itemId: retained.orderItemId, fromValue: null, toValue: '2' }));
    const day = order.deliveryDate.slice(0, 10);
    const shipments = (await admin.get('/admin/reports/pathao').query({ from: day, to: day, day }).expect(200)).body as ShipmentReportDTO;
    expect(shipments.consignments.find((c) => c.orderId === o.id)?.returned).toBe(explicit ? '1000.00' : null);
    if (!explicit) {
      expect(order.outcomeTotal).toBeNull();
      const allReturned = await intake(admin, o, [{ ...retained, quantity: 2 }]).expect(400);
      expect(allReturned.body.errors[0]).toMatchObject({ path: 'lines', message: 'Nothing was kept: mark the order Returned' });
      const unchanged = (await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body;
      expect(unchanged.returns).toHaveLength(1);
      expect(unchanged.room.lines).toEqual(after.lines);
      expect((await detail()).outcomeTotal).toBeNull();
      const second = (await intake(admin, o, [{ ...retained, quantity: 1 }]).expect(200)).body as ReturnDTO;
      await check(admin, second, [{ fit: 1, unfit: 0 }]).expect(200);
    }
    // Shipping stays in full. The later split keeps one of three units, hence one third of the discount.
    const sale = explicit ? 2070 : 970;
    const settled = await detail();
    expect(Number(settled.outcomeTotal)).toBe(sale);
    expect(settled.money).toMatchObject({ netSale: sale.toFixed(2), refundable: '2000.00' });
    expect(Number(settled.payments[0].amount)).toBe(sale);
    const current = await customer();
    expect(current.deliveredCount).toBe(prior.deliveredCount + 1);
    expect(toMinor(current.totalSpent) - toMinor(prior.totalSpent)).toBe(sale * 100);
  });

  it('takes the returned quantity at intake for orders with no kept quantity (Pathao, status PATCH) and sets it', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const o = await handedOver(m, [[v.variantId, 3]]);
    await returned(m, o);
    const [line] = await items(o);
    await t.db.orderItem.update({ where: { id: line.id }, data: { keptQuantity: null } });
    await intake(admin, o, [{ orderItemId: line.id, quantity: 4 }]).expect(400);
    await intake(admin, o, [{ orderItemId: line.id, quantity: 2 }]).expect(200);
    expect((await t.db.orderItem.findUniqueOrThrow({ where: { id: line.id } })).keptQuantity).toBe(0);
  });
});

describe('Return pending: verify and receive in one step', () => {
  const pending = async (o: Order, c: TestClient = admin) => ((await c.get('/admin/returns/pending').query({ q: `RP-${o.number}` }).expect(200)).body.items as PendingReturnDTO[]).find((x) => x.orderId === o.id);
  const receive = (c: TestClient, o: Order, lines: { orderItemId: string; fit: number; unfit: number; opened?: boolean; reason?: string }[], why = 'Other') => c.post(`/admin/orders/${o.id}/returns/receive`).send({ lines, reason: why });
  const waiting = async () => (await admin.get('/admin/orders/menu-counts').expect(200)).body.returns as number;

  it('lists an order as soon as it is Returned, and puts only what was verified in stock', async () => {
    const m = await man(); const v = await stocked(await supplier()); const o = await handedOver(m, [[v.variantId, 4]]);
    expect(await pending(o)).toBeUndefined(); const before = await waiting();
    await returned(m, o); const [line] = await items(o); expect(await waiting()).toBe(before + 1);
    expect(await pending(o)).toMatchObject({ orderNumber: `RP-${o.number}`, status: 'RETURNED', phone: '01712345678', carrier: { name: expect.stringMatching(/^OC /) }, lines: [{ itemId: line.id, room: 4 }], open: [] });
    expect(await onHand(v.variantId)).toBe(16);

    const first = (await receive(admin, o, [{ orderItemId: line.id, fit: 2, unfit: 1, reason: 'Broken cap' }]).expect(200)).body as ReturnDTO;
    expect(first).toMatchObject({ status: 'CHECKED', lines: [{ quantity: 3, fit: 2, unfit: 1, missing: 0 }] });
    expect(await onHand(v.variantId)).toBe(18); expect(await unfitOf(admin, o.id)).toMatchObject([{ remaining: 1, reason: 'Broken cap' }]);
    expect(await pending(o)).toMatchObject({ lines: [{ room: 1 }] }); // the fourth unit is still expected, and charged to nobody
    expect(await t.db.missingGoods.count({ where: { orderId: o.id } })).toBe(0);

    await receive(admin, o, [{ orderItemId: line.id, fit: 2, unfit: 0 }]).expect(400); expect(await onHand(v.variantId)).toBe(18);
    await receive(admin, o, [{ orderItemId: line.id, fit: 1, unfit: 0 }]).expect(200);
    expect(await onHand(v.variantId)).toBe(19); expect(await pending(o)).toBeUndefined(); expect(await waiting()).toBe(before);
    expect((await t.db.orderLog.findMany({ where: { orderId: o.id, field: 'return' }, orderBy: { createdAt: 'asc' } })).map((l) => l.toValue)).toEqual(['received', 'checked', 'received', 'checked']);
  });

  it('leaves the list when the rest is recorded as Missing goods, and keeps a Return taken in by the Delivery man on it until it is verified', async () => {
    const m = await man(); const v = await stocked(await supplier()); const o = await handedOver(m, [[v.variantId, 3]]); await returned(m, o); const [line] = await items(o);
    const ret = (await intake(m.c, o, [{ orderItemId: line.id, quantity: 2 }]).expect(200)).body as ReturnDTO;
    expect(await pending(o)).toMatchObject({ lines: [{ room: 0, waiting: true }], open: [{ id: ret.id, status: 'OPEN' }] });
    await receive(admin, o, [{ orderItemId: line.id, fit: 1, unfit: 0 }]).expect(400); // its line waits for the check
    await check(admin, ret, [{ fit: 2, unfit: 0 }]).expect(200); expect(await pending(o)).toMatchObject({ lines: [{ room: 1 }], open: [] });
    await admin.post(`/admin/orders/${o.id}/missing-goods`).send({ orderItemId: line.id, quantity: 1 }).expect((r) => { if (r.status >= 300) throw new Error(r.text); });
    expect(await pending(o)).toBeUndefined(); expect(await onHand(v.variantId)).toBe(19);
  });

  it('changes nothing when a line is refused, and needs a reason for Unfit units and the permission to check', async () => {
    const m = await man(); const v = await stocked(await supplier()); const o = await handedOver(m, [[v.variantId, 2]]); await returned(m, o); const [line] = await items(o); const l = { orderItemId: line.id };
    expect((await receive(admin, o, [{ ...l, fit: 1, unfit: 1 }]).expect(400)).body.errors[0].path).toBe('lines.0.reason');
    expect((await receive(admin, o, [{ ...l, fit: 1, unfit: 1, opened: true }]).expect(400)).body.errors[0].path).toBe('lines.0.fit');
    expect((await receive(admin, o, [{ ...l, fit: 2, unfit: 0 }], 'Not a listed reason').expect(400)).body.errors[0].path).toBe('reason');
    await receive(admin, o, [{ ...l, fit: 0, unfit: 0 }]).expect(400); await receive(m.c, o, [{ ...l, fit: 2, unfit: 0 }]).expect(403); await m.c.get('/admin/returns/pending').expect(403);
    expect(await t.db.return.count({ where: { orderId: o.id } })).toBe(0); expect(await onHand(v.variantId)).toBe(18);
    const store = await staff(['STORE']); expect(await pending(o, store.c)).toBeDefined(); await receive(store.c, o, [{ ...l, fit: 2, unfit: 0 }]).expect(200); expect(await onHand(v.variantId)).toBe(20);
  });
});

describe('Writing Unfit stock off', () => {
  it('goes through an Adjustment: Store\'s waits for approval and holds its units, a Manager approves, and the loss is at Batch cost', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s, 20, '25');
    const { o, ret } = await received(m, v, 4);
    await check(admin, ret, [{ fit: 0, unfit: 4, reason: 'Damaged' }]).expect(200);
    const [u] = await unfitOf(admin, o.id);
    const store = await staff(['STORE']); const manager = await staff(['MANAGER']);
    const before = (await admin.get(`/admin/adjustments/report?from=${today.slice(0, 7)}&to=${today.slice(0, 7)}`).expect(200)).body.totalValue as string;
    const a = (await store.c.post(`/admin/unfit/${u.id}/write-off`).send({ quantity: 3, reason, note: 'Cannot be sold' }).expect(200)).body;
    expect(a).toMatchObject({ status: 'PENDING', quantity: -3, unfitItemId: u.id, batchId: v.batchId });
    expect(await unfitOf(store.c, o.id)).toMatchObject([{ remaining: 4, pending: 3, available: 1 }]);
    await store.c.post(`/admin/unfit/${u.id}/write-off`).send({ quantity: 2, reason, note: 'Too many' }).expect(409);
    await store.c.post(`/admin/adjustments/${a.id}/approve`).expect(403);
    await store.c.post(`/admin/unfit/${u.id}/write-off`).send({ quantity: 1, reason: 'Not in settings', note: 'x' }).expect(400);
    expect(await onHand(v.variantId)).toBe(16);
    await manager.c.post(`/admin/adjustments/${a.id}/approve`).expect(200);
    expect(await unfitOf(admin, o.id)).toMatchObject([{ remaining: 1, pending: 0, available: 1 }]);
    expect(await onHand(v.variantId)).toBe(16); // Unfit was never counted, so the write-off moves nothing
    const after = (await admin.get(`/admin/adjustments/report?from=${today.slice(0, 7)}&to=${today.slice(0, 7)}`).expect(200)).body.totalValue as string;
    expect((Number(after) - Number(before)).toFixed(2)).toBe('75.00'); // 3 x Batch cost 25.00
    const mv = await t.db.stockMovement.findMany({ where: { referenceType: 'adjustment', referenceId: a.id } });
    expect(mv.map((x) => [x.kind, x.quantity, x.batchId])).toEqual([['ADJUSTMENT', 0, v.batchId]]);
    await manager.c.post(`/admin/unfit/${u.id}/write-off`).send({ quantity: 1, reason, note: 'Last one' }).expect(200); // applied at once
    expect(await unfitOf(admin, o.id)).toEqual([]);
  });

  it('releases the held units when a write-off is declined', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const { o, ret } = await received(m, v, 2);
    await check(admin, ret, [{ fit: 0, unfit: 2, reason: 'Damaged' }]).expect(200);
    const [u] = await unfitOf(admin, o.id);
    const store = await staff(['STORE']);
    const a = (await store.c.post(`/admin/unfit/${u.id}/write-off`).send({ quantity: 2, reason, note: 'Bad' }).expect(200)).body;
    await admin.post(`/admin/adjustments/${a.id}/decline`).send({ note: 'Keep it' }).expect(200);
    expect(await unfitOf(admin, o.id)).toMatchObject([{ remaining: 2, pending: 0, available: 2 }]);
  });
});

describe('Supplier return', () => {
  it('pays the oldest unpaid Purchase first on the payable report and skips one already paid in full', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s, 20, '25'); // 500.00 unpaid, bought today
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
    const other = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 0 })).expect(201)).body.variants[0].id as string;
    const buy = async (days: number, unitCost: string, o = {}) => (await buyStock(admin, { supplierId: s.id, purchasedAt: day(days), lines: [{ variantId: other, quantity: 1, unitCost, batchCode: uniq('B') }], ...o })).id as string;
    const oldest = await buy(20, '300'); await buy(10, '200', { paidNow: '200', paymentMethod: 'CASH' });
    const latest = (await t.db.purchase.findFirstOrThrow({ where: { supplierId: s.id, id: { not: oldest } }, orderBy: { number: 'asc' } })).id;
    const row = async () => {
      const r = (await admin.get('/admin/reports/payable').expect(200)).body.rows.find((x: { id: string }) => x.id === s.id) as { balance: string; open: { purchaseId: string; remaining: string }[] };
      expect(fromMinor(r.open.reduce((n, o) => n + toMinor(o.remaining), 0))).toBe(r.balance);
      return r.open.map((o) => [o.purchaseId, o.remaining]);
    };
    await admin.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '250', method: 'CASH' }).expect(201);
    expect(await row()).toEqual([[oldest, '50.00'], [latest, '500.00']]);
    const { o, ret } = await received(m, v, 4);
    await check(admin, ret, [{ fit: 0, unfit: 4, reason: 'Expired' }]).expect(200);
    const [u] = await unfitOf(admin, o.id);
    await admin.post(`/admin/unfit/${u.id}/supplier-return`).send({ quantity: 3 }).expect(200); // 75.00: 50 to the oldest, 25 to the next
    expect(await row()).toEqual([[latest, '475.00']]);
  });

  it('removes the units from the Unfit list and credits the Supplier ledger at Batch cost', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s, 20, '25');
    const store = await staff(['STORE']);
    const { o, ret } = await received(m, v, 4);
    await check(admin, ret, [{ fit: 0, unfit: 4, reason: 'Expired' }]).expect(200);
    const [u] = await unfitOf(admin, o.id);
    const before = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect([before.totalPurchased, before.totalReturned, before.balanceToPay]).toEqual(['500.00', '0.00', '500.00']);
    const r = (await store.c.post(`/admin/unfit/${u.id}/supplier-return`).send({ quantity: 3, note: 'Faulty lot' }).expect(200)).body;
    expect(r).toMatchObject({ supplierId: s.id, quantity: 3, unitCost: '25.00', amount: '75.00', batchCode: expect.any(String) });
    expect(await unfitOf(admin, o.id)).toMatchObject([{ remaining: 1 }]);
    const l = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect([l.totalPurchased, l.totalPaid, l.totalReturned, l.balanceToPay]).toEqual(['500.00', '0.00', '75.00', '425.00']);
    const credit = l.lines.at(-1);
    expect(credit).toMatchObject({ kind: 'RETURN', supplierReturnId: r.id, amount: '75.00', balance: '425.00' });
    const mv = await t.db.stockMovement.findMany({ where: { referenceType: 'supplier-return', referenceId: r.id } });
    expect(mv.map((x) => [x.kind, x.quantity, x.batchId])).toEqual([['SUPPLIER_RETURN', 0, v.batchId]]);
    expect(await onHand(v.variantId)).toBe(16);
    const payable = (await admin.get('/admin/reports/payable').expect(200)).body.rows.find((x: { id: string }) => x.id === s.id);
    expect(payable).toMatchObject({ totalPurchased: '500.00', totalReturned: '75.00', balance: '425.00' });
    await store.c.post(`/admin/unfit/${u.id}/supplier-return`).send({ quantity: 2 }).expect(409); // only 1 left
    const role = (await admin.post('/admin/roles').send({ name: uniq('RET_').toUpperCase(), permissions: [P.RETURN_CHECK, P.SUPPLIER_EDIT, P.LEDGER_VIEW] }).expect(201)).body;
    const limited = await staff([role.name]);
    const last = (await limited.c.post(`/admin/unfit/${u.id}/supplier-return`).send({ quantity: 1 }).expect(200)).body;
    for (const row of [last, (await limited.c.get(`/admin/supplier-returns/${last.id}`).expect(200)).body]) {
      expect(row).toMatchObject({ supplierId: s.id, quantity: 1, batchCode: r.batchCode });
      expect(row).not.toHaveProperty('unitCost');
      expect(row).not.toHaveProperty('amount');
    }
    expect(await unfitOf(admin, o.id)).toEqual([]);
    // Evidence stays reachable from the exact credit even after the Unfit item leaves the queue.
    const path = `/admin/supplier-returns/${credit.supplierReturnId}`;
    const accounts = await staff(['ACCOUNTS']);
    expect((await accounts.c.get(path).expect(200)).body).toMatchObject({
      id: r.id, supplierId: s.id, supplierName: s.name, variantId: v.variantId, productName: v.name,
      batchId: v.batchId, batchCode: r.batchCode, quantity: 3, unitCost: '25.00', amount: '75.00', createdAt: credit.date,
      note: 'Faulty lot', reason: 'Expired', createdByName: 'Rafiq Hossain', orderId: o.id, purchaseId: before.lines[1].purchaseId,
    });
    await store.c.get(path).expect(403);
    await t.client().get(path).expect(401);
    await admin.get('/admin/supplier-returns/missing').expect(404);
  });

  it('cannot go to the Opening stock Supplier, which is not a real Supplier', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    await t.db.stockBatch.update({ where: { id: v.batchId }, data: { supplierId: OPENING_SUPPLIER_ID } });
    const { o, ret } = await received(m, v, 1);
    await check(admin, ret, [{ fit: 0, unfit: 1, reason: 'Damaged' }]).expect(200);
    const [u] = await unfitOf(admin, o.id);
    expect(u.supplier).toBeNull();
    await admin.post(`/admin/unfit/${u.id}/supplier-return`).send({ quantity: 1 }).expect(400);
  });
});

describe('Late returns', () => {
  it('refuses a Delivered order while the setting is off, and takes the same flow when it is on', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s);
    const o = await handedOver(m, [[v.variantId, 3]]);
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: String(o.grandTotal) }).expect(200);
    const [line] = await items(o);
    const room = (await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.room as ReturnRoomDTO;
    expect(room).toMatchObject({ allowed: false, reason: expect.stringContaining('Late returns') });
    await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(400);
    await setLate(true);
    try {
      expect(((await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.room as ReturnRoomDTO)).toMatchObject({ allowed: true, lines: [{ room: 3 }] });
      await intake(admin, o, [{ orderItemId: line.id, quantity: 4 }]).expect(400); // not above delivered
      const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 2 }]).expect(200)).body as ReturnDTO;
      expect(ret.late).toBe(true);
      expect((await t.db.orderItem.findUniqueOrThrow({ where: { id: line.id } })).keptQuantity).toBe(1);
      await check(admin, ret, [{ fit: 1, unfit: 1, reason: 'Opened box' }]).expect(200);
      await admin.post(`/admin/orders/${o.id}/outcome/change`).send({ outcome: 'RETURNED', cashCollected: '0', note: 'Change after a late return' }).expect(400);
      expect((await items(o))[0].keptQuantity).toBe(1);
      expect(await onHand(v.variantId)).toBe(18); // 17 after the sale + 1 fit
      expect(await t.db.missingGoods.count({ where: { orderId: o.id } })).toBe(0);
      expect(await unfitOf(admin, o.id)).toMatchObject([{ quantity: 1 }]);
    } finally { await setLate(false); }
    await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(400);
  });

  it.each(['sequential', 'concurrent', 'short'])('settles two open late Returns on different lines once (%s)', async (mode) => {
    const s = await supplier(); const a = await stocked(s); const b = await stocked(s);
    // A one-poisha discount rounds away on either line alone, but must survive both checks together.
    const o = (await admin.post('/admin/orders/manual').send({
      phone: address.phone, name: address.fullName, line1: address.line1, policeStationId: station.id, source: 'PHONE', confirm: true,
      items: [a, b].map(({ variantId }) => ({ variantId, quantity: 1 })), discount: '0.01', deliveryCharge: '70',
    }).expect(201)).body;
    await packAndHandOver(await man(), o.id);
    await admin.post(`/admin/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: o.grandTotal }).expect(200);
    const { userId, items: [first, second] } = (await admin.get(`/admin/orders/${o.id}`).expect(200)).body;
    const customer = async () => {
      const c = (await admin.get(`/admin/customers/${userId}`).expect(200)).body;
      return { delivered: c.deliveredCount, returned: c.returnedCount, spent: toMinor(c.totalSpent) };
    };
    const before = await customer();
    await setLate(true);
    try {
      const one = (await intake(admin, o, [{ orderItemId: first.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
      const two = (await intake(admin, o, [{ orderItemId: second.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
      expect(await customer()).toEqual(before);
      const short = mode === 'short';
      const settle = (r: ReturnDTO, fit: number) => check(admin, r, [{ fit, unfit: 0 }]).expect(200);
      const partial = { ...before, spent: before.spent - 100_000 };
      if (mode === 'concurrent') await Promise.all([settle(one, 1), settle(two, 1)]);
      else {
        await settle(one, 1);
        expect((await admin.get(`/admin/returns/${two.id}`).expect(200)).body.status).toBe('OPEN');
        expect(await customer()).toEqual(partial);
        await settle(two, short ? 0 : 1);
      }
      expect(await customer()).toEqual(short ? partial : { delivered: before.delivered - 1, returned: before.returned + 1, spent: before.spent - 199_999 });
      expect((await admin.get(`/admin/inventory/${first.variantId}/stock-card`).expect(200)).body.onHand).toBe(20);
      expect((await admin.get(`/admin/inventory/${second.variantId}/stock-card`).expect(200)).body.onHand).toBe(short ? 19 : 20);
    } finally { await setLate(false); }
  });
});

describe('Permissions', () => {
  it('lets the Order team and the Delivery man who carried the order receive a Return, and only Store and Managers check it and see the Unfit list', async () => {
    const [a, b] = [await man(), await man()]; const s = await supplier(); const v = await stocked(s);
    const o = await handedOver(a, [[v.variantId, 2]]);
    await returned(a, o);
    const [line] = await items(o);
    const lines = [{ orderItemId: line.id, quantity: 1 }];
    const team = await staff(['ORDER_TEAM']); const store = await staff(['STORE']); const accounts = await staff(['ACCOUNTS']);
    await b.c.get(`/admin/orders/${o.id}/returns`).expect(404);
    await intake(b.c, o, lines).expect(404);
    await intake(store.c, o, lines).expect(403);
    await intake(accounts.c, o, lines).expect(403);
    await a.c.get(`/admin/orders/${o.id}/returns`).expect(200);
    const ret = (await intake(a.c, o, lines).expect(200)).body as ReturnDTO;
    expect(ret.createdBy).toBe('Rafiq Hossain');
    await intake(team.c, o, lines).expect(400); // that line already has a Return waiting
    for (const c of [a.c, team.c, accounts.c]) {
      await check(c, ret, [{ fit: 1, unfit: 0 }]).expect(403);
      await c.get('/admin/returns').expect(403);
      await c.get('/admin/unfit').expect(403);
    }
    expect(((await store.c.get('/admin/returns').expect(200)).body.items as ReturnDTO[]).map((r) => r.id)).toContain(ret.id);
    expect(JSON.stringify((await store.c.get('/admin/returns?status=CHECKED').expect(200)).body)).not.toContain(ret.id);
    await check(store.c, ret, [{ fit: 1, unfit: 0 }]).expect(200);
    const ret2 = (await intake(team.c, o, lines).expect(200)).body as ReturnDTO;
    expect(ret2.status).toBe('OPEN');
    await store.c.get('/admin/unfit').expect(200);
    await team.c.post('/admin/unfit/x/write-off').send({ quantity: 1, reason, note: 'x' }).expect(403);
    await accounts.c.post('/admin/unfit/x/supplier-return').send({ quantity: 1 }).expect(403);
    await store.c.post('/admin/unfit/missing/write-off').send({ quantity: 1, reason, note: 'x' }).expect(404);
    await t.client().get('/admin/returns').expect(401);
    expect(await onHand(v.variantId)).toBe(19);
  });
});
