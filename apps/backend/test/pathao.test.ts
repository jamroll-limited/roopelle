import { readFileSync } from 'node:fs';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import type { MemorySmsDriver } from '../src/infra/sms.service.js';
import { HttpPathaoAdapter, missingPathaoConfig, PathaoError, PathaoTimeoutError, trackingUrl } from '../src/modules/pathao/adapter.js';
import type { FakePathaoAdapter } from '../src/modules/pathao/fake-adapter.js';
import { pathaoAdapterProvider } from '../src/modules/pathao/pathao.providers.js';
import { RedisService } from '../src/infra/redis.service.js';
import { PathaoService } from '../src/modules/pathao/pathao.service.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const pathao = t.app.get(PathaoService); const fake = pathao.adapter as FakePathaoAdapter; const driver = t.sms.driver as MemorySmsDriver;
const SECRET = 'test-pathao-webhook-secret';
const HANDSHAKE = 'f3992ecc-59da-4cbe-a049-a13da2018d51';
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });

const variantId: string = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 5000 })).expect(201)).body.variants[0].id;
const mirpur = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const savar = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Savar', isActive: true, district: { name: 'Dhaka' } } });
const pathaoPartner = await t.db.deliveryPartner.upsert({ where: { courierCode: 'PATHAO' }, create: { kind: 'COURIER', name: 'Pathao', courierCode: 'PATHAO' }, update: { isActive: true } });
await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: pathaoPartner.id } });
await t.db.policeStation.update({ where: { id: savar.id }, data: { deliveryPartnerId: null } });
afterAll(async () => {
  await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: null, pathaoCityId: null, pathaoZoneId: null, pathaoAreaId: null } });
  await t.app.close();
});
beforeEach(() => { fake.failNext.length = 0; fake.failZones.clear(); });

/** A Confirmed COD order for one unit (or `qty`) that has been printed, so it is Packed. */
const packed = async (o: { station?: typeof mirpur; paid?: boolean; qty?: number; as?: TestClient; print?: boolean } = {}) => {
  const station = o.station ?? mirpur; const c = o.as ?? t.client();
  await c.post('/cart/items').send({ variantId, quantity: o.qty ?? 1 }).expect(201);
  await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200);
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const order = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await admin.post(`/admin/orders/${order.id}/confirm`).send({}).expect(200);
  await t.db.order.update({ where: { id: order.id }, data: { deliveryDate: day(tomorrow()), ...(o.paid ? { paymentStatus: 'PAID' } : {}) } });
  if (o.print !== false) await admin.post('/admin/orders/print').send({ ids: [order.id] }).expect(200);
  return order.id;
};
const book = (ids: string[], as: TestClient = admin) => as.post('/admin/pathao/book').send({ orderIds: ids });
type Result = { orderId: string; ok: boolean; consignmentId?: string; trackingUrl?: string; reason?: string };
const bookOne = async (id: string) => (await book([id]).expect(200)).body.results[0] as Result;
/** A Packed order, booked with the fake: its id, consignment id and order. */
const booked = async (o: Parameters<typeof packed>[0] = {}) => {
  const id = await packed(o); const r = await bookOne(id);
  expect(r).toMatchObject({ ok: true });
  return { id, cid: r.consignmentId!, order: await t.db.order.findUniqueOrThrow({ where: { id } }) };
};
const statusOf = async (id: string) => (await t.db.order.findUniqueOrThrow({ where: { id } })).status;
const consignment = (orderId: string) => t.db.consignment.findUniqueOrThrow({ where: { orderId } });
const pathaoLogs = (orderId: string) => t.db.orderLog.findMany({ where: { orderId, field: 'pathao' }, orderBy: { createdAt: 'asc' } });
const smsRows = (orderId: string, purpose: string) => t.db.smsLog.findMany({ where: { orderId, purpose } });
const hook = (b: Record<string, unknown>, signature: string | null = SECRET) => {
  const r = t.raw().post('/api/v1/webhooks/pathao');
  if (signature !== null) r.set('X-PATHAO-Signature', signature);
  return r.send(b);
};
const evt = (cid: string, event: string, at = '2026-12-15 12:00:00', extra: Record<string, unknown> = {}) => ({ consignment_id: cid, merchant_order_id: 'RP-0', event, updated_at: at, ...extra });
const queue = async () => (await admin.get('/admin/pathao').expect(200)).body as { driver: string; missingConfig: string[]; ready: { id: string; mapped: boolean; cashToCollect: string; consignment: null | { state: string; failureReason: string | null; canClear: boolean } }[]; open: { orderId: string; state: string; needsStaffCheck: boolean; canClear: boolean; trackingUrl: string }[] };
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('PTH_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('pth')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Pathao Tester', email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200);
  return c;
};

describe('Pathao locations and the station mapping', () => {
  it('fetches the city, zone and area lists in a background job and stores them', async () => {
    expect((await admin.get('/admin/pathao/locations').expect(200)).body).toMatchObject({ status: { state: 'idle' }, cities: [] });
    expect(fake.calls).not.toContain('cities'); // reading the lists never calls Pathao
    const started = await admin.post('/admin/pathao/locations/sync').expect(202);
    expect(['running', 'done']).toContain(started.body.state);
    const done = await vi.waitFor(async () => { const b = (await admin.get('/admin/pathao/locations?cityId=1&zoneId=10').expect(200)).body; expect(b.status.state).not.toBe('running'); return b; }, { timeout: 15_000, interval: 100 });
    expect(done.status).toMatchObject({ state: 'done', cities: 2, zones: 3, areas: 4, failedZones: 0 });
    expect(done.cities).toEqual([{ id: 2, name: 'Chattogram' }, { id: 1, name: 'Dhaka' }]);
    expect(done.zones.map((z: { name: string }) => z.name)).toEqual(['Dhanmondi', 'Mirpur']);
    expect(done.areas).toMatchObject([{ id: 100, name: 'Mirpur 1', homeDeliveryAvailable: true, pickupAvailable: true }, { id: 101, name: 'Mirpur 10', pickupAvailable: false }]);
    expect(await t.db.auditLog.count({ where: { action: 'pathao.locations.sync' } })).toBe(1);
  });

  it('a zone Pathao fails to list is counted and skipped, and what was stored stays', async () => {
    fake.failZones.set(2, 'Pathao is slow today');
    await pathao.syncLocations();
    expect(await pathao.syncStatus()).toMatchObject({ state: 'done', cities: 2, failedZones: 1 });
    expect((await pathao.locations(2)).zones).toEqual([{ id: 20, cityId: 2, name: 'Kotwali' }]);
    fake.failZones.clear();
    expect(await pathao.syncStatus()).toMatchObject({ state: 'done' });
  });

  it('an Admin maps a Police station to a stored city, zone and area, and clears it again', async () => {
    const patch = (b: Record<string, unknown>) => admin.patch(`/admin/locations/stations/${mirpur.id}`).send(b);
    const row = async () => (await admin.get(`/admin/locations/stations?q=${encodeURIComponent('Mirpur Model')}`).expect(200)).body.items.find((s: { id: string }) => s.id === mirpur.id);
    expect((await row()).pathao).toEqual({ cityId: null, zoneId: null, areaId: null, cityName: null, zoneName: null, areaName: null });

    await patch({ pathaoCityId: 1, pathaoZoneId: 10, pathaoAreaId: 100 }).expect(200);
    expect((await row()).pathao).toEqual({ cityId: 1, zoneId: 10, areaId: 100, cityName: 'Dhaka', zoneName: 'Mirpur', areaName: 'Mirpur 1' });
    await patch({ pathaoCityId: 1, pathaoZoneId: 10, pathaoAreaId: null }).expect(200); // the area is optional
    expect((await row()).pathao).toMatchObject({ cityId: 1, zoneId: 10, areaId: null, areaName: null });

    await patch({ pathaoCityId: 1, pathaoZoneId: 20, pathaoAreaId: null }).expect(400); // zone of another city
    await patch({ pathaoCityId: 2, pathaoZoneId: 10, pathaoAreaId: null }).expect(400);
    await patch({ pathaoCityId: 1, pathaoZoneId: 10, pathaoAreaId: 200 }).expect(400); // area of another zone
    await patch({ pathaoCityId: 1, pathaoZoneId: 999, pathaoAreaId: null }).expect(400); // not in the stored lists
    await patch({ pathaoCityId: 1, pathaoZoneId: 10 }).expect(400); // the three ids travel together
    await patch({ pathaoCityId: null, pathaoZoneId: 10, pathaoAreaId: null }).expect(400); // a zone needs its city
    await patch({ pathaoCityId: 'one', pathaoZoneId: 10, pathaoAreaId: null }).expect(400);
    expect((await row()).pathao).toMatchObject({ cityId: 1, zoneId: 10 }); // every refusal left it alone

    await patch({ isActive: true }).expect(200); // other edits do not touch the mapping
    expect((await row()).pathao).toMatchObject({ cityId: 1, zoneId: 10 });
    await patch({ pathaoCityId: null, pathaoZoneId: null, pathaoAreaId: null }).expect(200);
    expect((await row()).pathao).toMatchObject({ cityId: null, zoneId: null, areaId: null });
  });

  it('keeps the Pathao screens and the mapping behind their own permissions', async () => {
    const handover = await staff([P.HANDOVER_MANAGE]); const locations = await staff([P.LOCATION_MANAGE]);
    await t.client().get('/admin/pathao').expect(401);
    await handover.get('/admin/pathao').expect(200);
    await handover.post('/admin/pathao/resync').expect(200);
    await handover.get('/admin/pathao/locations').expect(403);
    await handover.post('/admin/pathao/locations/sync').expect(403);
    await handover.patch(`/admin/locations/stations/${mirpur.id}`).send({ isActive: true }).expect(403);
    await locations.get('/admin/pathao/locations').expect(200);
    await locations.get('/admin/pathao').expect(403);
    await locations.post('/admin/pathao/book').send({ orderIds: ['x'] }).expect(403);
    await locations.post('/admin/pathao/resync').expect(403);
    await locations.post('/admin/pathao/orders/x/clear-check').send({}).expect(403);
    const buyer = t.client(); await t.register(buyer, { name: 'Just Customer', email: `${uniq('cu')}@test.local`, password: 'Password1' });
    await buyer.get('/admin/pathao').expect(403);
  });
});

describe('Booking a Consignment', () => {
  it('books a mapped station with its Pathao ids, an unmapped one with the address text only', async () => {
    const plain = await packed(); const plainResult = await bookOne(plain);
    expect(plainResult).toMatchObject({ ok: true });
    const input = fake.bookings.get(plainResult.consignmentId!)!.input;
    expect(input).not.toHaveProperty('recipientCity'); expect(input).not.toHaveProperty('recipientZone'); expect(input).not.toHaveProperty('recipientArea');
    expect(input).toMatchObject({ recipientName: address.fullName, recipientPhone: '01712345678', itemQuantity: 1, merchantOrderId: expect.stringMatching(/^RP-\d+$/) });
    expect(input.recipientAddress).toContain(address.line1);

    await t.db.policeStation.update({ where: { id: mirpur.id }, data: { pathaoCityId: 1, pathaoZoneId: 10, pathaoAreaId: 100 } });
    const mapped = await packed(); expect((await queue()).ready.find((r) => r.id === mapped)!.mapped).toBe(true);
    expect(fake.bookings.get((await bookOne(mapped)).consignmentId!)!.input).toMatchObject({ recipientCity: 1, recipientZone: 10, recipientArea: 100 });
    await t.db.policeStation.update({ where: { id: mirpur.id }, data: { pathaoCityId: 1, pathaoZoneId: 10, pathaoAreaId: null } });
    const noArea = await packed(); const bookedNoArea = fake.bookings.get((await bookOne(noArea)).consignmentId!)!.input;
    expect(bookedNoArea).toMatchObject({ recipientCity: 1, recipientZone: 10 }); expect(bookedNoArea).not.toHaveProperty('recipientArea');
    await t.db.policeStation.update({ where: { id: mirpur.id }, data: { pathaoCityId: null, pathaoZoneId: null, pathaoAreaId: null } });
  });

  it('stores the consignment ID, hands the order over and sends one SMS with the tracking link', async () => {
    const id = await packed(); const before = await t.db.order.findUniqueOrThrow({ where: { id } });
    expect(before.status).toBe('PACKED');
    const r = await bookOne(id);
    expect(r).toMatchObject({ ok: true, consignmentId: expect.stringMatching(/^DL\d{6}FK$/), trackingUrl: trackingUrl(r.consignmentId!, '01712345678') });
    expect(await statusOf(id)).toBe('HANDED_OVER');
    expect(await consignment(id)).toMatchObject({ state: 'BOOKED', consignmentId: r.consignmentId, trackingUrl: r.trackingUrl, pathaoStatus: 'Pending', failureReason: null, needsStaffCheck: false, bookedAt: expect.any(Date) });
    expect((await consignment(id)).deliveryFee?.toFixed(2)).toBe('70.00');
    expect(await t.db.shipment.findFirst({ where: { orderId: id } })).toMatchObject({ carrier: 'PATHAO', trackingNumber: r.consignmentId, trackingUrl: r.trackingUrl });

    const sms = await smsRows(id, 'ORDER_HANDED_OVER');
    expect(sms).toHaveLength(1);
    expect(sms[0]).toMatchObject({ result: 'SENT', phone: '01712345678' });
    expect(sms[0].message).toContain(r.trackingUrl!);
    expect(driver.sent.filter((m) => m.message.includes(r.trackingUrl!))).toHaveLength(1);
    expect(await pathaoLogs(id)).toMatchObject([{ toValue: 'booked', note: `Consignment ${r.consignmentId}` }]);
    expect(await t.db.auditLog.count({ where: { action: 'pathao.book' } })).toBeGreaterThan(0);

    // The cash to collect is the whole total for an unpaid COD order, and nothing once paid.
    expect(fake.bookings.get(r.consignmentId!)!.input.amountToCollect).toBe(Number(before.grandTotal));
    expect((await consignment(id)).amountToCollect.toFixed(2)).toBe(before.grandTotal.toFixed(2));
    const paid = await bookOne(await packed({ paid: true }));
    expect(fake.bookings.get(paid.consignmentId!)!.input.amountToCollect).toBe(0);
  });

  it('a second booking of the same order is refused and never reaches Pathao again', async () => {
    const { id, cid } = await booked();
    fake.calls.length = 0;
    expect(await bookOne(id)).toMatchObject({ ok: false, reason: expect.stringContaining('HANDED_OVER') });
    await t.db.order.update({ where: { id }, data: { status: 'PACKED' } }); // even if the order were Packed again, the Consignment stands
    expect(await bookOne(id)).toMatchObject({ ok: false, reason: expect.stringContaining(cid) });
    expect(fake.calls.filter((c) => c.startsWith('createOrder'))).toEqual([]);
    await t.db.order.update({ where: { id }, data: { status: 'HANDED_OVER' } });
    expect(await smsRows(id, 'ORDER_HANDED_OVER')).toHaveLength(1);
  });

  it('two clicks at once book once', async () => {
    const id = await packed(); fake.calls.length = 0;
    const both = await Promise.all([bookOne(id), bookOne(id)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)!.reason).toMatch(/in progress|just started|Handed over|Already booked/);
    expect(fake.calls.filter((c) => c.startsWith('createOrder'))).toHaveLength(1);
    expect(await smsRows(id, 'ORDER_HANDED_OVER')).toHaveLength(1);
  });

  it('a refused booking leaves the order Packed, shows the reason, and can be booked again', async () => {
    const id = await packed();
    fake.failNext.push({ kind: 'error', message: 'The recipient address could not be found' });
    const r = await bookOne(id);
    expect(r).toMatchObject({ ok: false, reason: 'The recipient address could not be found' });
    expect(await statusOf(id)).toBe('PACKED');
    expect(await consignment(id)).toMatchObject({ state: 'FAILED', failureReason: 'The recipient address could not be found', consignmentId: null, needsStaffCheck: false });
    expect(await smsRows(id, 'ORDER_HANDED_OVER')).toHaveLength(0);
    expect(await t.db.shipment.count({ where: { orderId: id } })).toBe(0);
    expect(await pathaoLogs(id)).toMatchObject([{ toValue: 'booking failed', note: 'The recipient address could not be found' }]);
    const shown = (await queue()).ready.find((o) => o.id === id)!;
    expect(shown.consignment).toMatchObject({ state: 'FAILED', failureReason: 'The recipient address could not be found', canClear: false });

    expect(await bookOne(id)).toMatchObject({ ok: true });
    expect(await statusOf(id)).toBe('HANDED_OVER');
    expect(await consignment(id)).toMatchObject({ state: 'BOOKED', failureReason: null });
  });

  it('Pathao\'s own field limits fail the booking and not the order', async () => {
    const id = await packed(); await t.db.orderAddress.updateMany({ where: { orderId: id, type: 'SHIPPING' }, data: { fullName: 'Al' } });
    expect(await bookOne(id)).toMatchObject({ ok: false, reason: 'The recipient name must be 3 to 100 characters' });
    expect(await statusOf(id)).toBe('PACKED');
  });

  it('after no answer from Pathao the order is blocked until staff have checked the panel', async () => {
    const id = await packed();
    fake.failNext.push({ kind: 'timeout', created: true });
    const r = await bookOne(id);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('Check the Pathao panel') });
    expect(await statusOf(id)).toBe('PACKED');
    expect(await consignment(id)).toMatchObject({ state: 'TIMED_OUT', needsStaffCheck: true, consignmentId: null });
    expect(await smsRows(id, 'ORDER_HANDED_OVER')).toHaveLength(0);
    expect((await queue()).ready.find((o) => o.id === id)!.consignment).toMatchObject({ state: 'TIMED_OUT', canClear: true });
    expect((await queue()).open.find((o) => o.orderId === id)).toMatchObject({ needsStaffCheck: true });

    fake.calls.length = 0;
    expect(await bookOne(id)).toMatchObject({ ok: false, reason: expect.stringContaining('clear the check') });
    expect(fake.calls).toEqual([]);

    const cleared = await admin.post(`/admin/pathao/orders/${id}/clear-check`).send({ note: 'Not in the panel' }).expect(200);
    expect(cleared.body).toMatchObject({ state: 'FAILED', needsStaffCheck: false });
    expect(await pathaoLogs(id)).toMatchObject([{ toValue: 'booking timed out' }, { toValue: 'check cleared', note: 'Not in the panel' }]);
    expect(await bookOne(id)).toMatchObject({ ok: true });
    await admin.post(`/admin/pathao/orders/${id}/clear-check`).send({}).expect(400); // nothing left to check
    await admin.post('/admin/pathao/orders/nope/clear-check').send({}).expect(404);
  });

  it('a booking cut off for good (a crash) is shown as stuck and staff may clear it', async () => {
    const id = await packed();
    await t.db.consignment.create({ data: { orderId: id, state: 'STARTED', startedAt: new Date(Date.now() - 600_000), amountToCollect: '100' } });
    expect((await queue()).ready.find((o) => o.id === id)!.consignment).toMatchObject({ state: 'STARTED', canClear: true });
    expect(await bookOne(id)).toMatchObject({ ok: false, reason: expect.stringContaining('in progress') });
    await admin.post(`/admin/pathao/orders/${id}/clear-check`).send({}).expect(200);
    expect(await consignment(id)).toMatchObject({ state: 'FAILED' });
    expect(await bookOne(id)).toMatchObject({ ok: true });
    // A fresh STARTED booking is not stuck: nobody may clear it.
    const fresh = await packed(); await t.db.consignment.create({ data: { orderId: fresh, state: 'STARTED', amountToCollect: '100' } });
    await admin.post(`/admin/pathao/orders/${fresh}/clear-check`).send({}).expect(400);
  });

  it('an order that changed while Pathao answered is flagged for staff, not lost', async () => {
    const id = await packed();
    const real = fake.createOrder.bind(fake);
    fake.createOrder = async (i) => { const res = await real(i); await t.db.order.update({ where: { id }, data: { status: 'CANCELLED' } }); return res; };
    let r: Result;
    try { r = await bookOne(id); } finally { fake.createOrder = real; }
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('could not move to Handed over') });
    expect(await consignment(id)).toMatchObject({ state: 'BOOKED', needsStaffCheck: true, staffCheckNote: expect.stringContaining('could not move to Handed over'), consignmentId: expect.stringMatching(/^DL/) });
    expect(await smsRows(id, 'ORDER_HANDED_OVER')).toHaveLength(0);
    expect((await queue()).open.find((o) => o.orderId === id)).toMatchObject({ needsStaffCheck: true });
  });

  it('refuses what cannot be booked and keeps each order of a bulk booking on its own', async () => {
    const [a, b] = [await packed(), await packed()]; const elsewhere = await packed({ station: savar }); const confirmedOnly = await packed({ print: false });
    const res = (await book([a, 'missing-order', elsewhere, b, confirmedOnly, a]).expect(200)).body.results as Result[];
    expect(res.map((r) => r.orderId)).toEqual([a, 'missing-order', elsewhere, b, confirmedOnly]); // each order once, in the order asked
    expect(res.map((r) => r.ok)).toEqual([true, false, false, true, false]);
    expect(res[1].reason).toBe('Order not found');
    expect(res[2].reason).toContain('not Pathao');
    expect(res[4].reason).toContain('Only a Packed order');
    expect(await statusOf(elsewhere)).toBe('PACKED'); expect(await statusOf(confirmedOnly)).toBe('CONFIRMED');
    expect(await t.db.consignment.count({ where: { orderId: { in: [elsewhere, confirmedOnly] } } })).toBe(0);
    expect(await statusOf(a)).toBe('HANDED_OVER'); expect(await statusOf(b)).toBe('HANDED_OVER');

    // One refused by Pathao does not stop the next.
    const [c, d] = [await packed(), await packed()];
    fake.failNext.push({ kind: 'error', message: 'Pathao says no' });
    expect((await book([c, d]).expect(200)).body.results.map((r: Result) => r.ok)).toEqual([false, true]);

    await book([]).expect(400); await book(Array.from({ length: 101 }, (_, i) => `o${i}`)).expect(400);
    await book(['x'], await staff([P.ORDER_VIEW])).expect(403);
  });

  it('lists only Packed orders whose Delivery partner is Pathao, with the cash to collect', async () => {
    const [mine, other, paid] = [await packed(), await packed({ station: savar }), await packed({ paid: true })];
    const q = await queue(); const ids = q.ready.map((o) => o.id);
    expect(ids).toContain(mine); expect(ids).toContain(paid); expect(ids).not.toContain(other);
    expect(q.ready.find((o) => o.id === paid)!.cashToCollect).toBe('0.00');
    expect(q.ready.find((o) => o.id === mine)!.cashToCollect).toBe((await t.db.order.findUniqueOrThrow({ where: { id: mine } })).grandTotal.toFixed(2));
    expect(q).toMatchObject({ driver: 'fake', missingConfig: [] });
    await bookOne(mine);
    expect((await queue()).ready.map((o) => o.id)).not.toContain(mine);
    expect((await queue()).open.find((o) => o.orderId === mine)).toMatchObject({ state: 'BOOKED', trackingUrl: expect.stringContaining('tracking') });
  });
});

describe('Pathao webhook', () => {
  it('answers the webhook_integration handshake with 202 and Pathao\'s header, in time and before any signature check', async () => {
    for (const signature of [null, 'wrong', SECRET]) {
      const started = Date.now();
      const r = await hook({ event: 'webhook_integration' }, signature).expect(202);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(r.headers['x-pathao-merchant-webhook-integration-secret']).toBe(HANDSHAKE);
    }
  });

  it('refuses a missing, wrong or unconfigured signature and changes nothing', async () => {
    const { id, cid } = await booked();
    for (const signature of [null, '', 'wrong-secret', `${SECRET}x`, SECRET.slice(1)]) await hook(evt(cid, 'order.delivered'), signature).expect(401);
    expect(await statusOf(id)).toBe('HANDED_OVER');
    expect(await t.db.pathaoWebhookEvent.count({ where: { consignmentId: cid } })).toBe(0);
    expect(await pathaoLogs(id)).toHaveLength(1); // only the booking

    const real = config.PATHAO_WEBHOOK_SECRET; config.PATHAO_WEBHOOK_SECRET = undefined;
    try { await hook(evt(cid, 'order.delivered'), 'undefined').expect(401); await hook(evt(cid, 'order.delivered'), '').expect(401); } finally { config.PATHAO_WEBHOOK_SECRET = real; }
    expect(await statusOf(id)).toBe('HANDED_OVER');
  });

  it('a valid delivered event updates the order, writes the Order log and texts the Customer once', async () => {
    const { id, cid, order } = await booked();
    const total = order.grandTotal.toFixed(0);
    const r = await hook(evt(cid, 'order.delivered', '2026-12-15 12:00:00', { collected_amount: total, delivery_fee: '70', reason: 'Handed to the customer' })).expect(202);
    expect(r.body).toEqual({ ok: true, result: 'applied' });
    expect(await statusOf(id)).toBe('DELIVERED');
    expect(await consignment(id)).toMatchObject({ pathaoStatus: 'order.delivered', lastEventAt: new Date('2026-12-15T06:00:00Z') });
    expect((await consignment(id)).collectedAmount?.toFixed(2)).toBe(`${total}.00`);
    expect((await consignment(id)).deliveryFee?.toFixed(2)).toBe('70.00');
    const logs = await pathaoLogs(id);
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ actorId: null, fromValue: 'Pending', toValue: 'order.delivered', note: expect.stringContaining('Handed to the customer') });
    expect(await t.db.orderStatusHistory.findFirst({ where: { orderId: id, toStatus: 'DELIVERED' } })).toMatchObject({ fromStatus: 'HANDED_OVER' });
    expect(await smsRows(id, 'ORDER_DELIVERED')).toMatchObject([{ result: 'SENT' }]);
  });

  it('the same event twice (same consignment, event and updated_at) changes nothing the second time', async () => {
    const { id, cid } = await booked(); const body = evt(cid, 'order.delivered', '2026-12-15 12:30:00', { collected_amount: '500' });
    expect((await hook(body).expect(202)).body.result).toBe('applied');
    const snapshot = async () => ({ status: await statusOf(id), consignment: await consignment(id), logs: await pathaoLogs(id), history: await t.db.orderStatusHistory.count({ where: { orderId: id } }), sms: await smsRows(id, 'ORDER_DELIVERED'), events: await t.db.pathaoWebhookEvent.count({ where: { consignmentId: cid } }) });
    const first = await snapshot();
    expect((await hook(body).expect(202)).body.result).toBe('duplicate');
    expect((await hook(body).expect(202)).body.result).toBe('duplicate');
    expect(await snapshot()).toEqual(first);
    expect(first.events).toBe(1); expect(first.sms).toHaveLength(1);
  });

  it('keeps a later event with another updated_at, and never moves an order that already left Handed over', async () => {
    const { id, cid } = await booked();
    await hook(evt(cid, 'order.delivered', '2026-12-15 12:00:00')).expect(202);
    const again = await hook(evt(cid, 'order.returned', '2026-12-15 13:00:00', { reason: 'Customer refused' })).expect(202);
    expect(again.body.result).toBe('applied');
    expect(await statusOf(id)).toBe('DELIVERED');
    expect((await pathaoLogs(id)).at(-1)).toMatchObject({ toValue: 'order.returned', note: expect.stringContaining('Order stays DELIVERED') });
    expect(await smsRows(id, 'ORDER_DELIVERED')).toHaveLength(1);
  });

  it('ignores an event older than the newest one applied, but still counts it as seen', async () => {
    const { id, cid } = await booked();
    await hook(evt(cid, 'order.on-hold', '2026-12-15 12:00:00', { reason: 'Customer not answering' })).expect(202);
    expect(await consignment(id)).toMatchObject({ pathaoStatus: 'order.on-hold', needsStaffCheck: true, staffCheckNote: 'Customer not answering' });
    const logs = (await pathaoLogs(id)).length;
    expect((await hook(evt(cid, 'order.updated', '2026-12-15 11:00:00')).expect(202)).body.result).toBe('applied');
    expect(await pathaoLogs(id)).toHaveLength(logs);
    expect(await consignment(id)).toMatchObject({ pathaoStatus: 'order.on-hold' });
    // Pathao posts `updated_at` in Bangladesh time: 12:00 there is 06:00 UTC.
    expect((await consignment(id)).lastEventAt).toEqual(new Date('2026-12-15T06:00:00Z'));
    // A newer plain update is logged: same event name, new updated_at, not dropped.
    await hook(evt(cid, 'order.updated', '2026-12-15 12:05:00')).expect(202);
    await hook(evt(cid, 'order.updated', '2026-12-15 12:10:00')).expect(202);
    expect(await pathaoLogs(id)).toHaveLength(logs + 2);
  });

  it('pickup, transit and hold events only write the Order log; failures and holds flag the order for staff', async () => {
    const { id, cid } = await booked();
    for (const [i, event] of ['order.pickup-requested', 'order.assigned-for-pickup', 'order.picked', 'order.at-the-sorting-hub', 'order.in-transit', 'order.received-at-last-mile-hub', 'order.assigned-for-delivery'].entries()) {
      await hook(evt(cid, event, `2026-12-15 10:0${i}:00`)).expect(202);
    }
    expect(await statusOf(id)).toBe('HANDED_OVER');
    expect(await consignment(id)).toMatchObject({ needsStaffCheck: false, pathaoStatus: 'order.assigned-for-delivery' });
    expect(await pathaoLogs(id)).toHaveLength(8);
    await hook(evt(cid, 'order.delivery-failed', '2026-12-15 11:00:00', { reason: 'Nobody home' })).expect(202);
    expect(await statusOf(id)).toBe('HANDED_OVER');
    expect(await consignment(id)).toMatchObject({ needsStaffCheck: true, staffCheckNote: 'Nobody home' });
    expect((await queue()).open.find((o) => o.orderId === id)).toMatchObject({ needsStaffCheck: true, canClear: true });
  });

  it('order.paid only links the payout invoice', async () => {
    const { id, cid } = await booked();
    await hook(evt(cid, 'order.paid', '2026-12-16 09:00:00', { invoice_id: 'INV-77' })).expect(202);
    expect(await consignment(id)).toMatchObject({ invoiceId: 'INV-77', pathaoStatus: 'Pending' });
    expect(await statusOf(id)).toBe('HANDED_OVER');
    expect(await pathaoLogs(id)).toHaveLength(1);
  });

  it('acknowledges events for unknown consignments and malformed bodies without creating anything', async () => {
    const before = await t.db.pathaoWebhookEvent.count();
    expect((await hook(evt('DL000000XX', 'order.delivered')).expect(202)).body).toEqual({ ok: true, result: 'unknown' });
    expect((await hook({ event: 'order.delivered' }).expect(202)).body.result).toBe('ignored');
    expect((await hook({ consignment_id: 'DL1' }).expect(202)).body.result).toBe('ignored');
    expect((await hook({}).expect(202)).body.result).toBe('ignored');
    expect(await t.db.pathaoWebhookEvent.count()).toBe(before);
  });

  it('delivered, partial and returned map to Delivered, Partial delivery and Returned and update the Customer counts', async () => {
    const c = t.client(); const email = `${uniq('pcust')}@test.local`;
    await t.register(c, { name: 'Pathao Buyer', email, password: 'Password1' });
    const counts = async () => { const u = await t.db.user.findUniqueOrThrow({ where: { email } }); return { orders: u.ordersCount, delivered: u.deliveredCount, returned: u.returnedCount, rejected: u.rejectedCount, spent: u.totalSpent.toFixed(2) }; };
    const [a, b, r] = [await booked({ as: c }), await booked({ as: c }), await booked({ as: c })];
    expect(await counts()).toEqual({ orders: 3, delivered: 0, returned: 0, rejected: 0, spent: '0.00' });

    await hook(evt(a.cid, 'order.delivered', '2026-12-15 12:00:00')).expect(202);
    expect(await statusOf(a.id)).toBe('DELIVERED');
    expect(await counts()).toMatchObject({ delivered: 1, returned: 0, spent: a.order.grandTotal.toFixed(2) });

    await hook(evt(b.cid, 'order.partial-delivery', '2026-12-15 12:01:00', { collected_amount: '400' })).expect(202);
    expect(await statusOf(b.id)).toBe('PARTIAL_DELIVERY');
    expect(await counts()).toMatchObject({ delivered: 2, returned: 0 });
    expect((await consignment(b.id)).collectedAmount?.toFixed(2)).toBe('400.00');
    expect(await smsRows(b.id, 'ORDER_DELIVERED')).toHaveLength(1); // Partial delivery also sends the Delivered SMS (ticket 18)

    await hook(evt(r.cid, 'order.returned', '2026-12-15 12:02:00', { reason: 'Customer refused' })).expect(202);
    expect(await statusOf(r.id)).toBe('RETURNED');
    expect(await counts()).toMatchObject({ orders: 3, delivered: 2, returned: 1, rejected: 0 });
    expect((await pathaoLogs(r.id)).at(-1)).toMatchObject({ toValue: 'order.returned', note: expect.stringContaining('Customer refused') });

    // Replays change no counts.
    await hook(evt(a.cid, 'order.delivered', '2026-12-15 12:00:00')).expect(202);
    await hook(evt(r.cid, 'order.returned', '2026-12-15 12:02:00', { reason: 'Customer refused' })).expect(202);
    expect(await counts()).toMatchObject({ delivered: 2, returned: 1 });
  });
});

describe('Resync', () => {
  it('pulls the status of open Consignments, applies each like a webhook and reports what changed', async () => {
    const [delivered, pending, missing, returned, partial, hold] = [await booked(), await booked(), await booked(), await booked(), await booked(), await booked()];
    fake.setStatus(delivered.cid, 'Delivered', 'Delivered', '2026-12-15 11:00:00');
    fake.setStatus(returned.cid, 'Return', 'Return', '2026-12-15 11:05:00');
    fake.setStatus(partial.cid, 'Partial Delivery', 'Partial_Delivery', '2026-12-15 11:06:00');
    fake.setStatus(hold.cid, 'On Hold', 'On_Hold', '2026-12-15 11:07:00');
    fake.bookings.delete(missing.cid);
    fake.calls.length = 0;
    const mine = [delivered, pending, missing, returned, partial, hold];

    const res = (await admin.post('/admin/pathao/resync').expect(200)).body as { checked: number; changed: { orderNumber: string; consignmentId: string; from: string; to: string }[]; unchanged: number; errors: { orderNumber: string; reason: string }[] };
    expect(res.checked).toBeGreaterThanOrEqual(6);
    const ours = <T extends { consignmentId: string }>(list: T[]) => list.filter((c) => mine.some((m) => m.cid === c.consignmentId));
    expect(ours(res.changed).map((c) => [c.consignmentId, c.from, c.to]).sort()).toEqual([
      [delivered.cid, 'Pending', 'DELIVERED'], [hold.cid, 'Pending', 'order.on-hold'], [partial.cid, 'Pending', 'PARTIAL_DELIVERY'], [returned.cid, 'Pending', 'RETURNED'],
    ].sort());
    expect(res.changed.find((c) => c.consignmentId === delivered.cid)!.orderNumber).toBe(`RP-${delivered.order.number}`);
    expect(res.errors.filter((e) => e.orderNumber === `RP-${missing.order.number}`)).toEqual([{ orderNumber: `RP-${missing.order.number}`, reason: 'Pathao does not know this consignment' }]);
    expect(res.unchanged).toBeGreaterThanOrEqual(1);
    expect(res.checked).toBe(res.changed.length + res.unchanged + res.errors.length);

    expect(await statusOf(delivered.id)).toBe('DELIVERED'); expect(await statusOf(returned.id)).toBe('RETURNED'); expect(await statusOf(partial.id)).toBe('PARTIAL_DELIVERY');
    expect(await statusOf(pending.id)).toBe('HANDED_OVER'); expect(await statusOf(hold.id)).toBe('HANDED_OVER'); expect(await statusOf(missing.id)).toBe('HANDED_OVER');
    expect(await consignment(hold.id)).toMatchObject({ needsStaffCheck: true, pathaoStatus: 'order.on-hold' });
    expect(await consignment(pending.id)).toMatchObject({ pathaoStatus: 'Pending' });
    expect(await smsRows(delivered.id, 'ORDER_DELIVERED')).toHaveLength(1);
    expect((await pathaoLogs(delivered.id)).at(-1)).toMatchObject({ actorId: null, toValue: 'order.delivered' });
    expect(await pathaoLogs(pending.id)).toHaveLength(1); // nothing happened, nothing is logged
    expect(fake.calls.filter((c) => c.startsWith('orderInfo:') && c.endsWith(delivered.cid))).toHaveLength(1);
    expect(await t.db.auditLog.count({ where: { action: 'pathao.resync' } })).toBeGreaterThan(0);

    // A second run finds nothing new: the settled orders are no longer open and the unchanged ones stay unchanged.
    const again = (await admin.post('/admin/pathao/resync').expect(200)).body as typeof res;
    expect(ours(again.changed)).toEqual([]);
    expect(again.errors.filter((e) => e.orderNumber === `RP-${missing.order.number}`)).toHaveLength(1);
    expect(await pathaoLogs(hold.id)).toHaveLength(2);
    expect(await smsRows(delivered.id, 'ORDER_DELIVERED')).toHaveLength(1);

    // A webhook that already applied the same news makes Resync a no-op for that order.
    await hook(evt(pending.cid, 'order.delivered', '2026-12-15 14:00:00')).expect(202);
    fake.setStatus(pending.cid, 'Delivered', 'Delivered', '2026-12-15 14:00:00');
    expect(ours((await admin.post('/admin/pathao/resync').expect(200)).body.changed)).toEqual([]);
    expect(await smsRows(pending.id, 'ORDER_DELIVERED')).toHaveLength(1);
  });

  it('does not take a status older than the newest one already applied', async () => {
    const { id, cid } = await booked();
    await hook(evt(cid, 'order.on-hold', '2026-12-15 15:00:00', { reason: 'Hold' })).expect(202);
    fake.setStatus(cid, 'Delivered', 'Delivered', '2026-12-15 09:00:00'); // Pathao's info is older than the webhook we hold
    const res = await pathao.resync();
    expect(res.changed.filter((c) => c.consignmentId === cid)).toEqual([]);
    expect(await statusOf(id)).toBe('HANDED_OVER');
  });

  it('refreshes an open order page at most once a minute, and audits only a change', async () => {
    const { id, cid } = await booked(); const audits = () => t.db.auditLog.count({ where: { action: 'pathao.resync', entityId: id } });
    fake.setStatus(cid, 'In Transit', 'In_Transit');
    expect((await admin.post(`/admin/pathao/orders/${id}/auto-resync`).expect(200)).body).toEqual({ changed: true });
    expect((await admin.get(`/admin/orders/${id}`).expect(200)).body.consignment).toMatchObject({ pathaoStatus: 'In_Transit', trackingUrl: expect.stringContaining(cid) });
    const row = (await admin.get(`/admin/orders?perPage=100&status=HANDED_OVER`).expect(200)).body.items.find((o: { id: string }) => o.id === id);
    expect(row.consignment).toMatchObject({ state: 'BOOKED', pathaoStatus: 'In_Transit', trackingUrl: expect.any(String) });
    fake.setStatus(cid, 'Delivered', 'Delivered', '2026-12-15 12:00:00');
    expect((await admin.post(`/admin/pathao/orders/${id}/auto-resync`).expect(200)).body).toEqual({ changed: false });
    expect(await statusOf(id)).toBe('HANDED_OVER'); expect(await audits()).toBe(1);
    await t.app.get(RedisService).client.del(`pathao:auto:${id}`);
    expect((await admin.post(`/admin/pathao/orders/${id}/auto-resync`).expect(200)).body).toEqual({ changed: true });
    expect(await statusOf(id)).toBe('DELIVERED');
  });

  it('counts the work waiting for the menu, and only for pages the Employee may open', async () => {
    const counts = async () => (await admin.get('/admin/orders/menu-counts').expect(200)).body as Record<'orders' | 'packing' | 'handovers' | 'pathao', number>;
    const before = await counts();
    expect(before).toEqual({ orders: expect.any(Number), packing: await t.db.order.count({ where: { status: 'CONFIRMED' } }), handovers: await t.db.handover.count({ where: { status: 'OPEN' } }), pathao: expect.any(Number), returns: expect.any(Number) });
    const q = await queue(); const ready = q.ready.map((o) => o.id);
    expect(before.pathao).toBe(ready.length + (await t.db.consignment.count({ where: { needsStaffCheck: true, orderId: { notIn: ready } } })));
    const { cid } = await booked(); expect((await counts()).pathao).toBe(before.pathao);
    await hook(evt(cid, 'order.on-hold', '2026-12-15 15:00:00', { reason: 'Hold' })).expect(202);
    expect((await counts()).pathao).toBe(before.pathao + 1);
  });

  it('puts returns from Pathao and from a delivery man chosen on the order page on the same Return pending list, and each into stock once verified', async () => {
    const pending = async (id: string) => ((await admin.get('/admin/returns/pending?perPage=100').expect(200)).body.items as { orderId: string; status: string; carrier: { name: string } | null; lines: { itemId: string; room: number }[] }[]).find((x) => x.orderId === id);
    const byMan = async (man: Record<string, unknown>) => {
      const id = await packed({ qty: 2 }); await admin.put(`/admin/orders/${id}/delivery-man`).send(man).expect(200);
      await admin.post(`/admin/orders/${id}/hand-over`).send({}).expect(200); expect(await pending(id)).toBeUndefined();
      await admin.post(`/admin/orders/${id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200); return id;
    };
    const employee = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Existing Man', email: `${uniq('man')}@test.local`, password: 'Password123', roles: ['DELIVERY_MAN'] }).expect(201)).body as { id: string };
    const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('Existing man '), phone: '01811111111', employeeId: employee.id }).expect(201)).body as { id: string; name: string };
    const { id: viaPathao, cid } = await booked({ qty: 2 }); expect(await pending(viaPathao)).toBeUndefined();
    await hook(evt(cid, 'order.returned', '2026-12-15 13:00:00', { reason: 'Customer refused' })).expect(202);
    const cases: [string, string][] = [[viaPathao, 'Pathao'], [await byMan({ partnerId: partner.id }), partner.name], [await byMan({ name: 'Rahim Rider', phone: '01799887766' }), 'Rahim Rider']];
    for (const [id, carrier] of cases) {
      const row = await pending(id); expect(row).toMatchObject({ status: 'RETURNED', carrier: { name: expect.stringContaining(carrier) }, lines: [{ room: 2 }] });
      const onHand = async () => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity; const before = await onHand();
      await admin.post(`/admin/orders/${id}/returns/receive`).send({ lines: [{ orderItemId: row!.lines[0].itemId, fit: 2, unfit: 0 }], reason: 'Other' }).expect(200);
      expect(await onHand()).toBe(before + 2); expect(await pending(id)).toBeUndefined();
    }
  });

  it('a flagged Consignment stays on the queue until staff clear it', async () => {
    const { id, cid } = await booked();
    await hook(evt(cid, 'order.delivery-failed', '2026-12-15 16:00:00', { reason: 'Wrong address' })).expect(202);
    expect((await queue()).open.find((o) => o.orderId === id)).toMatchObject({ needsStaffCheck: true });
    await admin.post(`/admin/pathao/orders/${id}/clear-check`).send({ note: 'Called the customer' }).expect(200);
    expect(await consignment(id)).toMatchObject({ needsStaffCheck: false, staffCheckNote: null });
    expect((await pathaoLogs(id)).at(-1)).toMatchObject({ toValue: 'check cleared', fromValue: 'Wrong address', note: 'Called the customer', actorId: expect.any(String) });
    expect(await consignment(id)).toMatchObject({ state: 'BOOKED' }); // clearing a flag never reopens a booked parcel
    expect((await queue()).open.find((o) => o.orderId === id)).toMatchObject({ needsStaffCheck: false, state: 'BOOKED' });
  });
});

describe('The Pathao adapter', () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; });
  const creds = { baseUrl: 'https://pathao.invalid/', clientId: 'cid', clientSecret: 'csecret', username: 'shop@test.local', password: 'pw', storeId: 4242 };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const token = (n: number) => reply(200, { access_token: `tok${n}`, refresh_token: `ref${n}`, expires_in: 3600 });
  type Call = { url: string; method: string; auth: string | null; body: Record<string, unknown> | null };
  const stub = (answer: (c: Call, n: number) => Response) => {
    const calls: Call[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const c: Call = { url: String(url), method: init?.method ?? 'GET', auth: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(String(init.body)) : null };
      calls.push(c); return answer(c, calls.length);
    }) as typeof fetch;
    return calls;
  };
  const parcel = { merchantOrderId: 'RP-1', recipientName: 'Test Buyer', recipientPhone: '01712345678', recipientAddress: 'House 1, Road 2, Mirpur, Dhaka', itemQuantity: 1, itemWeight: 0.5, amountToCollect: 1070 };

  describe('Pathao store setup', () => {
    const saved = {
      PATHAO_DRIVER: config.PATHAO_DRIVER, PATHAO_BASE_URL: config.PATHAO_BASE_URL, PATHAO_STORE_ID: config.PATHAO_STORE_ID,
      PATHAO_CLIENT_ID: config.PATHAO_CLIENT_ID, PATHAO_CLIENT_SECRET: config.PATHAO_CLIENT_SECRET,
      PATHAO_USERNAME: config.PATHAO_USERNAME, PATHAO_PASSWORD: config.PATHAO_PASSWORD,
      PATHAO_WEBHOOK_SECRET: config.PATHAO_WEBHOOK_SECRET, PUBLIC_API_URL: config.PUBLIC_API_URL,
    };
    beforeEach(() => {
      Object.assign(config, {
        PATHAO_DRIVER: 'http', PATHAO_BASE_URL: creds.baseUrl, PATHAO_STORE_ID: creds.storeId,
        PATHAO_CLIENT_ID: creds.clientId, PATHAO_CLIENT_SECRET: creds.clientSecret,
        PATHAO_USERNAME: creds.username, PATHAO_PASSWORD: creds.password,
        PATHAO_WEBHOOK_SECRET: SECRET, PUBLIC_API_URL: 'https://user:pass@shop.invalid/?private=1#secret',
      });
      Object.assign(pathao, { adapter: pathaoAdapterProvider.useFactory() });
    });
    afterEach(() => { Object.assign(config, saved); Object.assign(pathao, { adapter: fake }); });

    it('requires settings access, shows only local setup details and never calls Pathao for fake or missing credentials', async () => {
      const calls = stub(() => reply(500, {}));
      const handover = await staff([P.HANDOVER_MANAGE]); const editor = await staff([P.SETTINGS_EDIT]);
      await handover.get('/admin/pathao/setup').expect(403);
      await handover.post('/admin/pathao/check').expect(403);
      const setup = async () => (await editor.get('/admin/pathao/setup').expect(200)).body;
      expect(await setup()).toEqual({ mode: 'custom', missingConfig: [], storeId: 4242, webhookConfigured: true, webhookUrl: 'https://shop.invalid/api/v1/webhooks/pathao' });
      config.PATHAO_BASE_URL = 'https://api-hermes.pathao.com/';
      expect((await setup()).mode).toBe('production');
      config.PATHAO_BASE_URL = 'https://api-hermes.pathao.com.example.org/';
      expect((await setup()).mode).toBe('custom');
      config.PATHAO_BASE_URL = 'https://courier-api-sandbox.pathao.com';
      expect((await setup()).mode).toBe('sandbox');
      config.PATHAO_DRIVER = 'fake';
      expect((await setup()).mode).toBe('fake');
      expect((await editor.post('/admin/pathao/check').expect(400)).text).toContain('PATHAO_DRIVER');
      config.PATHAO_DRIVER = 'http'; config.PATHAO_CLIENT_SECRET = undefined; config.PATHAO_STORE_ID = undefined;
      config.PATHAO_WEBHOOK_SECRET = undefined; config.PUBLIC_API_URL = 'not a URL';
      expect(await setup()).toEqual({ mode: 'sandbox', missingConfig: ['PATHAO_CLIENT_SECRET', 'PATHAO_STORE_ID'], storeId: null, webhookConfigured: false, webhookUrl: '' });
      expect((await editor.post('/admin/pathao/check').expect(400)).text).toContain('PATHAO_CLIENT_SECRET');
      expect(calls).toEqual([]);
    });

    it('reads stores across pages and returns only the active configured store name without booking', async () => {
      const calls = stub((c, n) => {
        if (c.url.endsWith('/issue-token')) return token(1);
        const store = n === 2 ? { store_id: 1, store_name: 'Other store', is_active: 1 } : { store_id: '4242', store_name: 'Mirpur', is_active: 1, store_address: 'Private' };
        return reply(200, { data: { data: [store], last_page: 2 } });
      });
      expect((await admin.post('/admin/pathao/check').expect(200)).body).toEqual({ storeName: 'Mirpur' });
      expect(calls.map((c) => [c.method, c.url, c.auth])).toEqual([
        ['POST', 'https://pathao.invalid/aladdin/api/v1/issue-token', null],
        ['GET', 'https://pathao.invalid/aladdin/api/v1/stores?per_page=1000&page=1', 'Bearer tok1'],
        ['GET', 'https://pathao.invalid/aladdin/api/v1/stores?per_page=1000&page=2', 'Bearer tok1'],
      ]);
    });

    it('rejects absent or inactive stores and never relays merchant data or provider errors', async () => {
      const check = async () => (await admin.post('/admin/pathao/check').expect(400)).text;
      stub(() => reply(400, { message: 'private login details' }));
      expect(await check()).not.toContain('private');
      stub((c) => c.url.endsWith('/issue-token') ? token(1) : reply(500, { message: 'private tok1' }));
      expect(await check()).not.toMatch(/private|tok1/);
      stub(() => reply(200, { data: { data: [{ store_id: 42, store_name: 'Other store', is_active: true }] } }));
      expect(await check()).toContain('does not match');
      stub(() => reply(200, { data: { data: [{ store_id: 4242, store_name: 'Private store', is_active: '0' }] } }));
      const inactive = await check();
      expect(inactive).toContain('inactive');
      expect(inactive).not.toContain('Private store');
      stub(() => reply(200, { data: { data: [{ store_id: 4242, store_name: 'Private store' }] } }));
      const unknown = await check();
      expect(unknown).toContain('Could not read Pathao stores');
      expect(unknown).not.toContain('Private store');
    });
  });

  it('logs in with the password grant, books with the documented fields and reuses the token', async () => {
    const calls = stub((c) => (c.url.endsWith('/issue-token') ? token(1) : reply(200, { code: 200, data: { consignment_id: 'DL1', delivery_fee: 70 } })));
    const a = new HttpPathaoAdapter(creds);
    expect(await a.createOrder(parcel)).toEqual({ consignmentId: 'DL1', deliveryFee: '70' });
    await a.createOrder({ ...parcel, recipientCity: 1, recipientZone: 10, recipientArea: 100 });
    expect(calls.map((c) => c.url)).toEqual(['https://pathao.invalid/aladdin/api/v1/issue-token', 'https://pathao.invalid/aladdin/api/v1/orders', 'https://pathao.invalid/aladdin/api/v1/orders']);
    expect(calls[0].body).toEqual({ client_id: 'cid', client_secret: 'csecret', grant_type: 'password', username: 'shop@test.local', password: 'pw' });
    expect(calls[1]).toMatchObject({ method: 'POST', auth: 'Bearer tok1' });
    expect(calls[1].body).toEqual({ store_id: 4242, merchant_order_id: 'RP-1', recipient_name: 'Test Buyer', recipient_phone: '01712345678', recipient_address: 'House 1, Road 2, Mirpur, Dhaka', delivery_type: 48, item_type: 2, item_quantity: 1, item_weight: 0.5, amount_to_collect: 1070 });
    expect(calls[2].body).toMatchObject({ recipient_city: 1, recipient_zone: 10, recipient_area: 100 });
  });

  it.each(['{"data":', '{}', '{"data":{"consignment_id":"  "}}'])('treats HTTP success without a usable booking as uncertain: %s', async (body) => {
    stub((c) => c.url.endsWith('/issue-token') ? token(1) : new Response(body, { status: 200 }));
    await expect(new HttpPathaoAdapter(creds).createOrder(parcel)).rejects.toBeInstanceOf(PathaoTimeoutError);
  });

  it('logs in again after a 401, and turns refusals, 5xx and silence into the right errors', async () => {
    let orders = 0;
    const calls = stub((c, n) => (c.url.endsWith('/issue-token') ? token(n) : ++orders === 1 ? reply(401, { message: 'Unauthenticated' }) : reply(200, { data: { consignment_id: 'DL2' } })));
    expect(await new HttpPathaoAdapter(creds).createOrder(parcel)).toEqual({ consignmentId: 'DL2', deliveryFee: null });
    expect(calls.filter((c) => c.url.endsWith('/issue-token'))).toHaveLength(2);
    expect(calls.at(-1)!.auth).toBe('Bearer tok3');

    stub((c) => (c.url.endsWith('/issue-token') ? token(1) : reply(422, { message: 'The given data was invalid.', errors: { recipient_phone: ['The recipient phone must be 11 digits.'] } })));
    await expect(new HttpPathaoAdapter(creds).createOrder(parcel)).rejects.toThrow(/invalid.*recipient phone must be 11 digits/s);
    await expect(new HttpPathaoAdapter(creds).createOrder(parcel)).rejects.toBeInstanceOf(PathaoError);

    stub((c) => (c.url.endsWith('/issue-token') ? token(1) : reply(502, { message: 'Bad gateway' })));
    await expect(new HttpPathaoAdapter(creds).createOrder(parcel)).rejects.toBeInstanceOf(PathaoTimeoutError);

    globalThis.fetch = (async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }) as typeof fetch;
    await expect(new HttpPathaoAdapter(creds).createOrder(parcel)).rejects.toThrow(/did not answer within/);

    stub(() => reply(400, { message: 'Invalid credentials' }));
    await expect(new HttpPathaoAdapter(creds).createOrder(parcel)).rejects.toThrow(/refused the login: Invalid credentials/);
  });

  it('reads the lists and the order info, and never sends a request while a credential is missing', async () => {
    const calls = stub((c) => {
      if (c.url.endsWith('/issue-token')) return token(1);
      if (c.url.endsWith('/city-list')) return reply(200, { data: { data: [{ city_id: 1, city_name: 'Dhaka' }, { city_id: 'x', city_name: 'Bad' }] } });
      if (c.url.endsWith('/cities/1/zone-list')) return reply(200, { data: { data: [{ zone_id: 10, zone_name: 'Mirpur' }] } });
      if (c.url.endsWith('/zones/10/area-list')) return reply(200, { data: { data: [{ area_id: 100, area_name: 'Mirpur 1', home_delivery_available: true, pickup_available: false }] } });
      if (c.url.endsWith('/orders/DL1/info')) return reply(200, { data: { consignment_id: 'DL1', order_status: 'Delivered', order_status_slug: 'Delivered', updated_at: '2026-12-15 11:00:00', invoice_id: null } });
      return reply(404, { message: 'Not found' });
    });
    const a = new HttpPathaoAdapter(creds);
    expect(await a.cities()).toEqual([{ id: 1, name: 'Dhaka' }]);
    expect(await a.zones(1)).toEqual([{ id: 10, name: 'Mirpur' }]);
    expect(await a.areas(10)).toEqual([{ id: 100, name: 'Mirpur 1', homeDeliveryAvailable: true, pickupAvailable: false }]);
    expect(await a.orderInfo('DL1')).toEqual({ consignmentId: 'DL1', status: 'Delivered', statusSlug: 'Delivered', updatedAt: '2026-12-15 11:00:00', invoiceId: null });
    await expect(a.orderInfo('DL404')).rejects.toThrow('Pathao does not know this consignment');
    expect(calls.filter((c) => c.method === 'GET').every((c) => c.auth === 'Bearer tok1')).toBe(true);

    const none = stub(() => reply(200, {}));
    const partial = { ...creds, clientSecret: undefined, storeId: undefined };
    expect(missingPathaoConfig(partial)).toEqual(['PATHAO_CLIENT_SECRET', 'PATHAO_STORE_ID']);
    expect(missingPathaoConfig({})).toHaveLength(6);
    await expect(new HttpPathaoAdapter(partial).createOrder(parcel)).rejects.toThrow('Pathao is not configured: set PATHAO_CLIENT_SECRET, PATHAO_STORE_ID');
    expect(none).toEqual([]);
  });

  it('reads credentials from configuration only: the example env file holds names, never values', () => {
    const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
    for (const key of ['PATHAO_BASE_URL', 'PATHAO_CLIENT_ID', 'PATHAO_CLIENT_SECRET', 'PATHAO_USERNAME', 'PATHAO_PASSWORD', 'PATHAO_STORE_ID', 'PATHAO_WEBHOOK_SECRET']) expect(example).toMatch(new RegExp(`^${key}=$`, 'm'));
    const configSource = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
    for (const key of ['BASE_URL', 'CLIENT_ID', 'CLIENT_SECRET', 'USERNAME', 'PASSWORD', 'STORE_ID', 'WEBHOOK_SECRET']) expect(configSource).toContain(`PATHAO_${key}:`);
    const source = readFileSync(new URL('../src/modules/pathao/adapter.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/client_secret:\s*['"`][^'"`]+['"`]|password:\s*['"`][^'"`]+['"`]/);
  });
});

describe('Pathao customer success check', () => {
  // A fresh phone per run, so nothing cached by an earlier run answers.
  const phone = () => `017${String(Date.now() * 1000 + Math.floor(Math.random() * 1000)).slice(-8)}`;
  afterEach(() => { fake.failSuccess = null; });

  it('gives each phone Pathao’s record once, then serves it from the cache', async () => {
    const a = phone(); const b = phone(); const none = phone();
    fake.success.set(a, { total: 20, delivered: 17, rating: 'excellent_customer' }); fake.success.set(b, { total: 3, delivered: 1, rating: null });
    const before = fake.calls.length;
    const r = await admin.get(`/admin/pathao/success?phones=${a},+88${a},${b},${none},12345`).expect(200);
    expect(r.body).toEqual({ available: true, rates: { [a]: { total: 20, delivered: 17, rating: 'excellent_customer', rate: 85 }, [b]: { total: 3, delivered: 1, rating: null, rate: 33 }, [none]: { total: 0, delivered: 0, rating: null, rate: null } } });
    expect(fake.calls.slice(before).sort()).toEqual([`customerSuccess:${a}`, `customerSuccess:${b}`, `customerSuccess:${none}`].sort());
    await admin.get(`/admin/pathao/success?phones=${a}`).expect(200);
    expect(fake.calls.length).toBe(before + 3);
  });

  it('shows a failed check as unknown and does not fail the page', async () => {
    fake.failSuccess = 'Pathao gave no success rate';
    const a = phone();
    expect((await admin.get(`/admin/pathao/success?phones=${a}`).expect(200)).body).toEqual({ available: true, rates: { [a]: null } });
  });

  it('is for staff who may view orders', async () => {
    await t.client().get('/admin/pathao/success?phones=01712345678').expect(401);
  });
});

describe('The Pathao merchant panel', () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; });
  const creds = { baseUrl: 'https://pathao.invalid/', clientId: 'cid', clientSecret: 'csecret', username: 'shop@test.local', password: 'pw', storeId: 4242 };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('logs in to the panel once, reads the customer record and logs in again after a 401', async () => {
    const calls: { url: string; auth: string | null; body: unknown }[] = []; let logins = 0;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
      if (String(url).endsWith('/login')) return reply(200, { access_token: `panel${++logins}`, expires_in: 3600 });
      if (calls.length === 4) return reply(401, { message: 'Unauthenticated' });
      return reply(200, { data: { customer_rating: 'Good_Customer', customer: { total_delivery: 12, successful_delivery: 9 } } });
    }) as typeof fetch;
    const a = new HttpPathaoAdapter(creds);
    expect(await a.customerSuccess('01712345678')).toEqual({ total: 12, delivered: 9, rating: 'good_customer' });
    expect(await a.customerSuccess('01812345678')).toEqual({ total: 12, delivered: 9, rating: 'good_customer' });
    expect(await a.customerSuccess('01912345678')).toEqual({ total: 12, delivered: 9, rating: 'good_customer' });
    expect(calls.map((c) => c.url.replace('https://merchant.pathao.com/api/v1', ''))).toEqual(['/login', '/user/success', '/user/success', '/user/success', '/login', '/user/success']);
    expect(calls[0].body).toEqual({ username: 'shop@test.local', password: 'pw' });
    expect(calls[1]).toMatchObject({ auth: 'Bearer panel1', body: { phone: '01712345678' } });
    expect(calls[5].auth).toBe('Bearer panel2');
  });

  it('refuses an answer without numbers', async () => {
    globalThis.fetch = (async (url: string | URL) => (String(url).endsWith('/login') ? reply(200, { access_token: 'p' }) : reply(200, { data: {} }))) as typeof fetch;
    await expect(new HttpPathaoAdapter(creds).customerSuccess('01712345678')).rejects.toBeInstanceOf(PathaoError);
  });
});
