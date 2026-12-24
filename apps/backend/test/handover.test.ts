import type { HandoverDTO, HandoverRowDTO, HandoverScanDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const dhaka = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const variant = (async (): Promise<string> => (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 500 })).expect(201)).body.variants[0].id)();

/** A Confirmed COD order for one unit (invoice number set); unless `pack` is false it is also printed, so Packed; `paid` marks it paid online. */
const order = async (o: { pack?: boolean; paid?: boolean } = {}): Promise<Order> => {
  const c = t.client();
  await c.post('/cart/items').send({ variantId: await variant, quantity: 1 }).expect(201);
  const m = (await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200)).body.selectedShippingMethodId;
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, shippingMethodId: m, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const { id } = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await admin.post(`/admin/orders/${id}/confirm`).send({}).expect(200);
  if (o.paid) await t.db.order.update({ where: { id }, data: { paymentStatus: 'PAID' } });
  if (o.pack !== false) await admin.post('/admin/orders/print').send({ ids: [id] }).expect(200);
  return t.db.order.findUniqueOrThrow({ where: { id } });
};
const statusOf = async (id: string) => (await t.db.order.findUniqueOrThrow({ where: { id } })).status;

interface Man { id: string; c: TestClient; partner: { id: string; name: string } }
interface Page<T> { items: T[]; total: number; partner: { id: string } | null }
const login = async (email: string) => { const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c; };
const staff = async (roles: string[]) => {
  const email = `${uniq('ho')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  return { id, c: await login(email) };
};
/** An in-house Delivery man: an Employee with the Role, set up as a Delivery partner with a phone for the SMS. */
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('HO '), phone: '01811111111', employeeId: u.id }).expect(201)).body;
  return { ...u, partner };
};

const open = async (m: Man): Promise<HandoverDTO> => (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: dhaka(1) }).expect(201)).body;
const scan = (h: { id: string }, o: Order | string, as: TestClient = admin) => as.post(`/admin/handovers/${h.id}/scan`).send({ code: typeof o === 'string' ? o : String(o.invoiceNumber) });
const get = async (h: { id: string }): Promise<HandoverDTO> => (await admin.get(`/admin/handovers/${h.id}`).expect(200)).body;
const page = async <T>(c: TestClient, path: string): Promise<Page<T>> => (await c.get(path).expect(200)).body;
const accept = (m: Man, h: { id: string }, flagged: { orderId: string; reason?: string }[] = []) => m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged });
const handedOverSms = (orderId: string) => t.db.smsLog.findMany({ where: { orderId, purpose: 'ORDER_HANDED_OVER' } });

afterAll(async () => {
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'HO ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'HO ' } } });
  await t.app.close();
});

describe('Scanning parcels into a Handover', () => {
  it('adds a Packed order by its invoice number; every other scan is refused with the reason and adds nothing', async () => {
    const [a, b] = [await man(), await man()];
    const h = await open(a); const other = await open(b);
    expect(h).toMatchObject({ status: 'OPEN', parcels: 0, cashToCollect: '0.00', deliveryDate: dhaka(1), partner: { id: a.partner.id } });

    const packed = await order(); const confirmed = await order({ pack: false }); const delivered = await order();
    await t.db.order.update({ where: { id: delivered.id }, data: { status: 'DELIVERED' } });

    expect(JSON.stringify((await scan(h, '999999999').expect(400)).body)).toContain('No order has invoice number 999999999');
    expect(JSON.stringify((await scan(h, 'RP-12').expect(400)).body)).toContain('is not an invoice number');
    await scan(h, '').expect(400);
    expect(JSON.stringify((await scan(h, confirmed).expect(400)).body)).toContain('only a Packed order can be scanned');
    expect(JSON.stringify((await scan(h, delivered).expect(400)).body)).toContain('was already handed over');
    expect((await get(h)).items).toEqual([]);

    // Typed as the invoice prints it, not scanned from the barcode.
    const ok: HandoverDTO = (await scan(h, `INV-2026-${String(packed.invoiceNumber).padStart(6, '0')}`).expect(200)).body;
    expect(ok).toMatchObject({ parcels: 1, cashToCollect: packed.grandTotal.toFixed(2) });
    expect(ok.items[0]).toMatchObject({ orderId: packed.id, invoiceNumber: packed.invoiceNumber, customerName: address.fullName, policeStation: station.name, flagged: false });
    expect(JSON.stringify((await scan(h, packed).expect(400)).body)).toContain('already scanned into this Handover');
    expect(JSON.stringify((await scan(other, packed).expect(400)).body)).toContain(`already in an open Handover for ${a.partner.name}`);
    expect((await get(other)).items).toEqual([]);
    expect(await statusOf(packed.id)).toBe('PACKED'); // scanning never moves the order
  });

  it('adds a parcel for another Delivery man\'s Police station but warns who it is assigned to; no assigned partner, no warning', async () => {
    const [a, b] = [await man(), await man()];
    const h = await open(a);
    const assign = (partnerId: string | null) => t.db.policeStation.update({ where: { id: station.id }, data: { deliveryPartnerId: partnerId } });
    try {
      await assign(a.partner.id);
      const own: HandoverScanDTO = (await scan(h, await order()).expect(200)).body;
      expect(own).toMatchObject({ parcels: 1 }); expect(own.warning).toBeUndefined();

      await assign(b.partner.id);
      const other = await order();
      const warned: HandoverScanDTO = (await scan(h, other).expect(200)).body;
      expect(warned).toMatchObject({ parcels: 2, warning: { assignedPartner: { id: b.partner.id, name: b.partner.name } } });
      expect(warned.warning!.message).toContain(b.partner.name); expect(warned.warning!.message).toContain(`RP-${other.number}`);
      expect(warned.items[0].orderId).toBe(other.id);
      expect(await get(h)).not.toHaveProperty('warning'); // only the scan answers with it

      await assign(null);
      expect((await scan(h, await order()).expect(200)).body).toMatchObject({ parcels: 3 });
      expect((await scan(h, await order()).expect(200)).body).not.toHaveProperty('warning');
    } finally { await assign(null); }
  });

  it('shows scanned count and total cash to collect (a paid order collects nothing); a mis-scan can be removed and scanned elsewhere', async () => {
    const [a, b] = [await man(), await man()];
    const h = await open(a);
    const [cod, paid, third] = [await order(), await order({ paid: true }), await order()];
    const store = await staff(['STORE']);
    for (const o of [cod, paid, third]) await scan(h, o, store.c).expect(200);
    const now = await get(h);
    expect(now.parcels).toBe(3);
    expect(now.cashToCollect).toBe((Number(cod.grandTotal) + Number(third.grandTotal)).toFixed(2));
    expect(now.items.find((i) => i.orderId === paid.id)!.cashToCollect).toBe('0.00');

    expect((await admin.delete(`/admin/handovers/${h.id}/items/${third.id}`).expect(200)).body).toMatchObject({ parcels: 2, cashToCollect: cod.grandTotal.toFixed(2) });
    await admin.delete(`/admin/handovers/${h.id}/items/${third.id}`).expect(404);
    const scans = await t.db.auditLog.findMany({ where: { entityId: h.id, action: 'handover.scan' } });
    expect(scans).toHaveLength(3);
    expect(scans).toContainEqual(expect.objectContaining({ actorId: store.id, ip: expect.any(String), after: { orderId: third.id } }));
    await scan(await open(b), third).expect(200);
  });

  it('keeps an order in one open Handover only, even when two scans race', async () => {
    const [a, b] = [await man(), await man()];
    const [h1, h2] = [await open(a), await open(b)];
    for (let i = 0; i < 3; i++) {
      const o = await order();
      const res = await Promise.all([scan(h1, o), scan(h2, o)]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 400]);
      expect(await t.db.handoverItem.count({ where: { orderId: o.id, open: true } })).toBe(1);
      expect(await t.db.auditLog.count({ where: { action: 'handover.scan', after: { path: ['orderId'], equals: o.id } } })).toBe(1);
    }
    // The database says so too, not only the service.
    const o = await order(); await scan(h1, o).expect(200);
    await expect(t.db.handoverItem.create({ data: { handoverId: h2.id, orderId: o.id } })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('opens a Handover only for an active in-house Delivery man and a real date; an unaccepted one can be cancelled, an accepted one cannot', async () => {
    const m = await man();
    const courier = await t.db.deliveryPartner.findFirstOrThrow({ where: { kind: 'COURIER', isActive: true } });
    await admin.post('/admin/handovers').send({ partnerId: courier.id, deliveryDate: dhaka(1) }).expect(400);
    await admin.post('/admin/handovers').send({ partnerId: 'nope', deliveryDate: dhaka(1) }).expect(400);
    await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: '2026-13-45' }).expect(400);
    const listed: { id: string }[] = (await admin.get('/admin/handovers/partners').expect(200)).body;
    expect(listed.map((p) => p.id)).toContain(m.partner.id); expect(listed.map((p) => p.id)).not.toContain(courier.id);

    const mistake = await open(m); const o = await order(); await scan(mistake, o).expect(200);
    await admin.delete(`/admin/handovers/${mistake.id}`).expect(204);
    await admin.get(`/admin/handovers/${mistake.id}`).expect(404);
    expect(await statusOf(o.id)).toBe('PACKED');
    const again = await open(m); await scan(again, o).expect(200); // the order is free again
    await accept(m, again).expect(200);
    await admin.delete(`/admin/handovers/${again.id}`).expect(409);
    await scan(again, await order()).expect(409);
    await admin.delete(`/admin/handovers/${again.id}/items/${o.id}`).expect(409);
    await admin.delete('/admin/handovers/nope').expect(404);

    await admin.put(`/admin/delivery-partners/${m.partner.id}`).send({ name: m.partner.name, phone: '01811111111', isActive: false }).expect(200);
    await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: dhaka(1) }).expect(400);
  });
});

describe('Delivery man accepts or flags', () => {
  it('accepts the whole Handover: orders become Handed over with who and when, and each Customer gets exactly one SMS with his name and phone', async () => {
    const m = await man(); const h = await open(m);
    const orders = [await order(), await order()];
    for (const o of orders) await scan(h, o).expect(200);

    const mine = await page<HandoverDTO>(m.c, '/admin/me/handovers');
    expect(mine.partner!.id).toBe(m.partner.id);
    expect(mine.items.map((i) => i.id)).toEqual([h.id]); expect(mine.items[0].items).toHaveLength(2);
    expect((await m.c.get(`/admin/me/handovers/${h.id}`).expect(200)).body).toMatchObject({ id: h.id, parcels: 2 });

    const done: HandoverDTO = (await accept(m, h).expect(200)).body;
    expect(done).toMatchObject({ status: 'ACCEPTED', parcels: 2, flagged: 0, acceptedBy: 'Rafiq Hossain' });
    expect(done.acceptedAt).toBeTruthy();
    expect(await t.db.handover.findUniqueOrThrow({ where: { id: h.id } })).toMatchObject({ acceptedById: m.id });
    for (const o of orders) {
      expect(await statusOf(o.id)).toBe('HANDED_OVER');
      expect(await t.db.orderStatusHistory.findFirst({ where: { orderId: o.id, toStatus: 'HANDED_OVER' } })).toMatchObject({ fromStatus: 'PACKED', actorId: m.id });
      expect(await t.db.orderLog.count({ where: { orderId: o.id, field: 'status', toValue: 'HANDED_OVER', actorId: m.id } })).toBe(1);
      const sms = await handedOverSms(o.id);
      expect(sms).toHaveLength(1);
      expect(sms[0].message).toContain(`Delivery man: ${m.partner.name} 01811111111`);
      expect(sms[0].message).toContain(address.fullName);
    }
    expect(await t.db.auditLog.findFirst({ where: { action: 'handover.accept', entityId: h.id } })).toBeTruthy();

    // An accepted Handover leaves the "not accepted" list and cannot be accepted again.
    await accept(m, h).expect(409);
    for (const o of orders) expect(await handedOverSms(o.id)).toHaveLength(1);
    expect((await page(m.c, '/admin/me/handovers')).items).toEqual([]);
    expect((await page(m.c, '/admin/me/handovers?status=ACCEPTED')).items).toHaveLength(1);
    // A handed-over order cannot be scanned into a new Handover.
    expect(JSON.stringify((await scan(await open(m), orders[0]).expect(400)).body)).toContain('was already handed over');
  });

  it('flagging a parcel keeps it Packed with an Order log row, takes it out of the Handover and sends no SMS for it', async () => {
    const m = await man(); const h = await open(m);
    const [a, b, c] = [await order(), await order(), await order({ paid: true })];
    for (const o of [a, b, c]) await scan(h, o).expect(200);

    const res: HandoverDTO = (await accept(m, h, [{ orderId: b.id, reason: 'Parcel was not on the shelf' }]).expect(200)).body;
    expect(res).toMatchObject({ status: 'ACCEPTED', parcels: 2, flagged: 1, cashToCollect: a.grandTotal.toFixed(2) });
    expect(res.items.find((i) => i.orderId === b.id)).toMatchObject({ flagged: true, flagReason: 'Parcel was not on the shelf' });
    expect(await statusOf(a.id)).toBe('HANDED_OVER'); expect(await statusOf(c.id)).toBe('HANDED_OVER'); expect(await statusOf(b.id)).toBe('PACKED');
    const log = await t.db.orderLog.findMany({ where: { orderId: b.id, field: 'handover' } });
    expect(log).toHaveLength(1); expect(log[0]).toMatchObject({ actorId: m.id, toValue: 'flagged' }); expect(log[0].note).toContain('Parcel was not on the shelf');
    expect(await handedOverSms(b.id)).toHaveLength(0);
    expect(await handedOverSms(a.id)).toHaveLength(1);
    expect(await t.db.handoverItem.count({ where: { orderId: b.id, open: true } })).toBe(0);
    await scan(await open(m), b).expect(200); // back in the queue for the next Handover
  });

  it('refuses an empty Handover or an unknown flag and leaves it open; an order cancelled meanwhile is set aside', async () => {
    const m = await man(); const empty = await open(m);
    await accept(m, empty).expect(400);
    expect((await get(empty)).status).toBe('OPEN');

    const h = await open(m); const [a, b] = [await order(), await order()];
    await scan(h, a).expect(200); await scan(h, b).expect(200);
    await accept(m, h, [{ orderId: 'not-in-it' }]).expect(400);
    expect(await statusOf(a.id)).toBe('PACKED'); expect((await get(h)).status).toBe('OPEN');

    await t.db.order.update({ where: { id: b.id }, data: { status: 'CANCELLED' } });
    const res: HandoverDTO = (await accept(m, h).expect(200)).body;
    expect(res).toMatchObject({ parcels: 1, flagged: 1 });
    expect(res.items.find((i) => i.orderId === b.id)!.flagReason).toBe('Order is cancelled');
    expect(await statusOf(b.id)).toBe('CANCELLED'); expect(await handedOverSms(b.id)).toHaveLength(0);
    expect(await statusOf(a.id)).toBe('HANDED_OVER');
  });

  it('three accepts at the same moment move the orders once and send one SMS per order', async () => {
    const m = await man(); const h = await open(m);
    const orders = [await order(), await order(), await order()];
    for (const o of orders) await scan(h, o).expect(200);
    const res = await Promise.all([accept(m, h), accept(m, h), accept(m, h)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    for (const o of orders) {
      expect(await statusOf(o.id)).toBe('HANDED_OVER');
      expect(await handedOverSms(o.id)).toHaveLength(1);
      expect(await t.db.orderStatusHistory.count({ where: { orderId: o.id, toStatus: 'HANDED_OVER' } })).toBe(1);
    }
  });
});

describe('Who sees what', () => {
  it('lists the Handovers not accepted with their age, oldest first; accepted ones show only when asked', async () => {
    const [a, b] = [await man(), await man()];
    const [old, recent, done] = [await open(a), await open(b), await open(a)];
    await t.db.handover.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 3 * 3_600_000) } });
    await t.db.handover.update({ where: { id: recent.id }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });
    await scan(done, await order()).expect(200); await accept(a, done).expect(200);

    const pending = await page<HandoverRowDTO>(admin, '/admin/handovers?perPage=100');
    const mine = pending.items.filter((h) => [old.id, recent.id, done.id].includes(h.id));
    expect(mine.map((h) => h.id)).toEqual([old.id, recent.id]);
    expect(mine[0]).toMatchObject({ status: 'OPEN', partner: { name: a.partner.name }, parcels: 0 });
    expect(mine[0].ageMinutes).toBeGreaterThanOrEqual(180); expect(mine[0].ageMinutes).toBeLessThan(185);
    expect(mine[1].ageMinutes).toBeGreaterThanOrEqual(5); expect(mine[1].ageMinutes).toBeLessThan(10);
    expect(pending.items.every((h) => h.status === 'OPEN')).toBe(true);
    expect((await page<HandoverRowDTO>(admin, `/admin/handovers?partnerId=${b.partner.id}`)).items.map((h) => h.id)).toEqual([recent.id]);
    expect((await page<HandoverRowDTO>(admin, `/admin/handovers?status=ACCEPTED&partnerId=${a.partner.id}`)).items.map((h) => h.id)).toEqual([done.id]);
    expect((await page(admin, `/admin/handovers?status=all&partnerId=${a.partner.id}`)).total).toBe(2);
    // The office view of one Delivery man works too.
    expect(await page(admin, `/admin/delivery-men/${b.partner.id}/handovers`)).toMatchObject({ partner: { id: b.partner.id }, total: 1 });
  });

  it("a Delivery man cannot see, scan, accept or list another Delivery man's Handover, and cannot use the Store screens", async () => {
    const [a, b] = [await man(), await man()];
    const h = await open(a); const o = await order(); await scan(h, o).expect(200);

    await b.c.get(`/admin/me/handovers/${h.id}`).expect(404);
    await accept(b, h).expect(404);
    expect((await page(b.c, '/admin/me/handovers')).items).toEqual([]);
    await b.c.get(`/admin/handovers/${h.id}`).expect(403);
    await b.c.get('/admin/handovers').expect(403);
    await b.c.post('/admin/handovers').send({ partnerId: b.partner.id, deliveryDate: dhaka(1) }).expect(403);
    await scan(h, o, b.c).expect(403);
    await b.c.delete(`/admin/handovers/${h.id}`).expect(403);
    await b.c.get(`/admin/delivery-men/${a.partner.id}/handovers`).expect(403);
    expect(await statusOf(o.id)).toBe('PACKED'); expect((await get(h)).status).toBe('OPEN');

    // Store runs the scanning but is not a Delivery man: it cannot accept.
    const store = await staff(['STORE']);
    await store.c.get(`/admin/handovers/${h.id}`).expect(200);
    await store.c.post(`/admin/me/handovers/${h.id}/accept`).send({}).expect(403);
    // An Employee with the Role who is not set up as a partner has nothing and can accept nothing.
    const bare = await staff(['DELIVERY_MAN']);
    expect(await page(bare.c, '/admin/me/handovers')).toMatchObject({ items: [], partner: null });
    await bare.c.post(`/admin/me/handovers/${h.id}/accept`).send({}).expect(404);
    await t.client().get('/admin/handovers').expect(401);

    await accept(a, h).expect(200);
  });
});
