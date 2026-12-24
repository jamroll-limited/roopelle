import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { address, boot, checkoutAddress, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const day = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`) : null);
const dhaka = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const password = 'Password123';

const product = (async () => (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 500 })).expect(201)).body.variants[0].id as string)();
/** A Confirmed COD order for one unit, with the given Delivery date (null for none), Police station and payment status. */
const confirmed = async (o: { date?: string | null; station?: string; paid?: boolean } = {}) => {
  const c = t.client();
  await c.post('/cart/items').send({ variantId: await product, quantity: 1 }).expect(201);
  await c.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const order = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  return { order, confirm: async () => {
    await admin.post(`/admin/orders/${order.id}/confirm`).send({}).expect(200);
    await t.db.order.update({ where: { id: order.id }, data: { deliveryDate: day(o.date === undefined ? dhaka(1) : o.date), ...(o.paid ? { paymentStatus: 'PAID' } : {}) } });
    // Checkout now always stores a Police station; orders from before that rule (and imported ones) have none, so the helper clears it unless one is given.
    await t.db.orderAddress.updateMany({ where: { orderId: order.id, type: 'SHIPPING' }, data: { policeStationId: o.station ?? null } });
    return order.id;
  } };
};
const make = async (o: Parameters<typeof confirmed>[0] = {}) => (await confirmed(o)).confirm();
const pending = async () => (await confirmed()).order.id;
const list = async (q = '') => (await admin.get(`/admin/packing${q}`).expect(200)).body as { groups: { date: string | null; kind: string; stations: { policeStationId: string | null; name: string; partner: { id: string } | null; orders: { id: string; invoiceNumber: number; customerName: string; cashToCollect: string }[] }[] }[]; total: number };
const print = (ids: string[], as: TestClient = admin) => as.post('/admin/orders/print').send({ ids });
const statusOf = async (id: string) => (await t.db.order.findUniqueOrThrow({ where: { id } })).status;
const logs = (orderId: string) => t.db.orderLog.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('PACK_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('pack')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Pack Tester', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200);
  return c;
};

const stations = (await t.db.policeStation.findMany({ where: { district: { name: 'Dhaka' }, isActive: true }, take: 40 })).sort((a, b) => a.name.localeCompare(b.name));
const [sA, sB] = stations;
const partnerIds: string[] = [];
afterAll(async () => {
  await t.db.policeStation.updateMany({ where: { id: { in: [sA.id, sB.id] } }, data: { deliveryPartnerId: null } });
  await t.db.deliveryPartner.deleteMany({ where: { id: { in: partnerIds } } });
  await t.app.close();
});

describe('Packing list', () => {
  it('lists only Confirmed orders: tomorrow, then later dates, then today and earlier, then undated; stations A to Z, none last; by invoice number', async () => {
    const [b1, a1, none1, later3, later2, today, past, undated] = [
      await make({ station: sB.id }), await make({ station: sA.id }), await make({}), await make({ date: dhaka(3), station: sA.id }), await make({ date: dhaka(2) }),
      await make({ date: dhaka(0) }), await make({ date: dhaka(-2) }), await make({ date: null }),
    ];
    const notConfirmed = await pending(); const packed = await make(); await print([packed]).expect(200);
    const a2 = await make({ station: sA.id });

    const mine = new Set([b1, a1, none1, later3, later2, today, past, undated, a2]);
    const res = await list();
    const shape = res.groups.map((g) => ({ date: g.date, kind: g.kind, stations: g.stations.map((s) => ({ name: s.name, ids: s.orders.map((o) => o.id).filter((id) => mine.has(id)) })).filter((s) => s.ids.length) })).filter((g) => g.stations.length);
    expect(shape).toEqual([
      { date: dhaka(1), kind: 'tomorrow', stations: [{ name: sA.name, ids: [a1, a2] }, { name: sB.name, ids: [b1] }, { name: 'No Police station', ids: [none1] }] },
      { date: dhaka(2), kind: 'later', stations: [{ name: 'No Police station', ids: [later2] }] },
      { date: dhaka(3), kind: 'later', stations: [{ name: sA.name, ids: [later3] }] },
      { date: dhaka(-2), kind: 'overdue', stations: [{ name: 'No Police station', ids: [past] }] },
      { date: dhaka(0), kind: 'overdue', stations: [{ name: 'No Police station', ids: [today] }] },
      { date: null, kind: 'none', stations: [{ name: 'No Police station', ids: [undated] }] },
    ]);
    const every = res.groups.flatMap((g) => g.stations.flatMap((s) => s.orders.map((o) => o.id)));
    expect(every).not.toContain(notConfirmed); expect(every).not.toContain(packed);
    expect(res.total).toBe(every.length);
    const tomorrow = res.groups.find((g) => g.kind === 'tomorrow')!.stations.find((s) => s.name === sA.name)!.orders;
    expect(tomorrow.map((o) => o.invoiceNumber)).toEqual([...tomorrow.map((o) => o.invoiceNumber)].sort((x, y) => x - y));
    expect(tomorrow[0]).toMatchObject({ customerName: address.fullName, cashToCollect: expect.stringMatching(/^\d+\.\d{2}$/) });
  });

  it('keeps one Delivery date when asked, and ignores a date that is not a date', async () => {
    const id = await make({ date: dhaka(5) });
    const one = await list(`?date=${dhaka(5)}`);
    expect(one.groups.map((g) => g.date)).toEqual([dhaka(5)]);
    expect(one.groups[0].stations.flatMap((s) => s.orders.map((o) => o.id))).toContain(id);
    expect((await list('?date=soon')).groups.length).toBeGreaterThan(1);
  });

  it('names the Delivery partner of each Police station', async () => {
    const p = (await admin.post('/admin/delivery-partners').send({ kind: 'COURIER', name: uniq('PK '), courierCode: uniq('PK') }).expect(201)).body; partnerIds.push(p.id);
    await t.db.policeStation.update({ where: { id: sB.id }, data: { deliveryPartnerId: p.id } });
    const id = await make({ date: dhaka(6), station: sB.id });
    const group = (await list(`?date=${dhaka(6)}`)).groups[0].stations.find((s) => s.policeStationId === sB.id)!;
    expect(group.partner).toMatchObject({ id: p.id });
    const r = (await print([id]).expect(200)).body.results[0];
    expect(r.order).toMatchObject({ policeStation: sB.name, partner: { id: p.id, name: p.name } });
  });
});

describe('Printing', () => {
  it('packs a Confirmed order, returns what the invoice and label show, and sends the Customer nothing', async () => {
    const id = await make({ station: sA.id }); const sent = t.mail.sent.length;
    const res = await print([id]).expect(200);
    const r = res.body.results[0];
    const o = await t.db.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
    expect(r).toMatchObject({ id, ok: true, action: 'packed', order: { id, invoiceNumber: o.invoiceNumber, deliveryDate: dhaka(1), customerName: address.fullName, phone: '01712345678', policeStation: sA.name, paymentMethod: 'cod', grandTotal: o.grandTotal.toFixed(2), cashToCollect: o.grandTotal.toFixed(2) } });
    expect(r.order.address).toContain('House 1, Road 2'); expect(r.order.items).toHaveLength(1);
    expect(r.order.items[0]).toMatchObject({ productName: o.items[0].productName, quantity: 1 });
    // What the printed invoice needs besides the label's data.
    expect(r.order).toMatchObject({ confirmedAt: o.confirmedAt!.toISOString(), status: 'PACKED', outcomeTotal: null, paidInAdvance: '0.00', customerNote: o.customerNote }); expect(r.order.items[0]).toHaveProperty('imageUrl', o.items[0].imageUrl);
    expect(r.order.addressLines[0]).toContain('House 1, Road 2'); expect(r.order.addressLines.at(-1)).toMatch(/Bangladesh$/);
    expect(await statusOf(id)).toBe('PACKED');
    expect(t.mail.sent.length).toBe(sent);
    expect(await t.db.orderStatusHistory.count({ where: { orderId: id, fromStatus: 'CONFIRMED', toStatus: 'PACKED' } })).toBe(1);
    const adminId = (await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } })).id;
    expect((await logs(id)).filter((l) => l.toValue === 'PACKED').map((l) => [l.field, l.fromValue, l.actorId])).toEqual([['status', 'CONFIRMED', adminId]]);
    expect(await t.db.auditLog.findFirst({ where: { action: 'order.print', actorId: adminId }, orderBy: { createdAt: 'desc' } })).toMatchObject({ after: { packed: 1, reprinted: 0, refused: 0 } });
    expect((await list()).groups.flatMap((g) => g.stations.flatMap((s) => s.orders.map((x) => x.id)))).not.toContain(id);
  });

  it('a reprint returns the same data, stays Packed and is logged as a print, not a status change', async () => {
    const id = await make(); const first = (await print([id]).expect(200)).body.results[0];
    const again = (await print([id]).expect(200)).body.results[0];
    expect(again).toMatchObject({ ok: true, action: 'reprinted' }); expect(again.order).toEqual(first.order);
    expect(await statusOf(id)).toBe('PACKED');
    expect(await t.db.orderStatusHistory.count({ where: { orderId: id, toStatus: 'PACKED' } })).toBe(1);
    expect((await logs(id)).filter((l) => l.field === 'print').map((l) => [l.fromValue, l.toValue, l.note])).toEqual([['PACKED', 'reprinted', 'Reprinted']]);
  });

  it('shows no cash to collect on an order already paid', async () => {
    const [cod, paid] = [await make(), await make({ paid: true })];
    const rows = (await print([cod, paid]).expect(200)).body.results;
    expect(rows[0].order.cashToCollect).toBe(rows[0].order.grandTotal);
    expect(rows[1].order).toMatchObject({ paymentStatus: 'PAID', cashToCollect: '0.00' }); expect(rows[1].order.grandTotal).not.toBe('0.00');
  });

  it('each order stands alone: others are refused with a reason and the rest still print, once even when listed twice', async () => {
    const [ok, waiting, gone] = [await make(), await pending(), await make()];
    await t.db.order.update({ where: { id: gone }, data: { status: 'CANCELLED' } });
    const res = (await print([waiting, ok, 'missing-id', gone, ok]).expect(200)).body.results as { id: string; ok: boolean; reason?: string; orderNumber: string | null }[];
    expect(res.map((r) => [r.id, r.ok])).toEqual([[waiting, false], [ok, true], ['missing-id', false], [gone, false], ]);
    expect(res[0].reason).toMatch(/PENDING/); expect(res[0].orderNumber).toMatch(/^RP-\d+$/);
    expect(res[2]).toMatchObject({ reason: 'Order not found', orderNumber: null }); expect(res[3].reason).toMatch(/CANCELLED/);
    expect(await statusOf(waiting)).toBe('PENDING'); expect(await statusOf(gone)).toBe('CANCELLED'); expect(await statusOf(ok)).toBe('PACKED');
    expect(await t.db.orderLog.count({ where: { orderId: { in: [waiting, gone] }, OR: [{ field: 'print' }, { toValue: 'PACKED' }] } })).toBe(0);
  });

  it('two prints of one order at once pack it exactly once', async () => {
    const id = await make();
    const both = await Promise.all([print([id]), print([id])]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const rows = both.map((r) => r.body.results[0]);
    expect(rows.filter((r) => r.ok && r.action === 'packed')).toHaveLength(1);
    expect(await t.db.orderStatusHistory.count({ where: { orderId: id, toStatus: 'PACKED' } })).toBe(1);
    expect(await statusOf(id)).toBe('PACKED');
  });

  it('refuses a request with no orders or more than 100', async () => {
    await print([]).expect(400);
    await print(Array.from({ length: 101 }, (_, i) => `id-${i}`)).expect(400);
    await admin.post('/admin/orders/print').send({}).expect(400);
  });
});

describe('Who may pack', () => {
  it('needs Pack manage for the list and the print; a signed-out visitor gets 401', async () => {
    const id = await make();
    const viewer = await staff([P.ORDER_VIEW]); const packer = await staff([P.PACK_MANAGE]);
    await viewer.get('/admin/packing').expect(403); await print([id], viewer).expect(403);
    await t.client().get('/admin/packing').expect(401); await print([id], t.client()).expect(401);
    expect(await statusOf(id)).toBe('CONFIRMED');
    await packer.get('/admin/packing').expect(200);
    expect((await print([id], packer).expect(200)).body.results[0]).toMatchObject({ ok: true, action: 'packed' });
    expect(await statusOf(id)).toBe('PACKED');
  });
});
