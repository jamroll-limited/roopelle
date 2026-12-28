import { CUTOFF_DEFAULTS, CUTOFF_KEY, evaluateCutoff, extendedTime, orderCycle, PERMISSIONS as P, type CutoffOverride, type CutoffSettings, type CutoffStatusDTO } from '@roopelle/shared';
import { randomInt } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { address, boot, productBody, uniq, type TestClient } from './helpers.js';

/* ---------- the time rules, without a server ---------- */

const bd = (day: string, time: string) => new Date(`${day}T${time.length === 5 ? `${time}:00` : time}+06:00`);
// Monday 7 December 2026.
const MON = '2026-12-07'; const TUE = '2026-12-08'; const WED = '2026-12-09';
const on = (o: Partial<CutoffSettings> = {}): CutoffSettings => ({ ...CUTOFF_DEFAULTS, enabled: true, ...o });
const over = (o: Partial<CutoffOverride> & Pick<CutoffOverride, 'mode'>): CutoffOverride => ({ date: MON, reason: 'Courier is late', updatedByName: 'Owner', updatedAt: bd(MON, '12:00').toISOString(), ...o });
const state = (s: CutoffSettings, day: string, time: string) => evaluateCutoff(s, bd(day, time)).state;

describe('evaluateCutoff', () => {
  it('is DISABLED while off, whatever the time', () => {
    expect(evaluateCutoff(CUTOFF_DEFAULTS, bd(MON, '18:00'))).toMatchObject({ enabled: false, locked: false, state: 'DISABLED', secondsUntilChange: null, nextChangeIso: null, cycleCutoffIso: null });
  });

  it('locks 16:00 to 09:00 across midnight', () => {
    const s = on();
    expect([['14:59', 'OPEN'], ['15:00', 'WARNING'], ['15:59', 'WARNING'], ['15:59:59', 'WARNING'], ['16:00', 'LOCKED'], ['23:59', 'LOCKED']].map(([t]) => state(s, MON, t))).toEqual(['OPEN', 'WARNING', 'WARNING', 'WARNING', 'LOCKED', 'LOCKED']);
    expect(['00:00', '08:59', '08:59:59', '09:00'].map((t) => state(s, TUE, t))).toEqual(['LOCKED', 'LOCKED', 'LOCKED', 'OPEN']);
  });

  it('reopens at midnight when the reopen time is 00:00', () => {
    const s = on({ reopenTime: '00:00' });
    expect([state(s, MON, '15:59'), state(s, MON, '16:00'), state(s, MON, '23:59:59'), state(s, TUE, '00:00')]).toEqual(['WARNING', 'LOCKED', 'LOCKED', 'OPEN']);
  });

  it('locks only between the times when the reopen is later the same day', () => {
    const s = on({ reopenTime: '20:00' });
    expect(['15:59', '16:00', '19:59', '20:00', '23:59'].map((t) => state(s, MON, t))).toEqual(['WARNING', 'LOCKED', 'LOCKED', 'OPEN', 'OPEN']);
    expect(state(s, TUE, '00:00')).toBe('OPEN');
  });

  it('follows the weekday of the cycle: an inactive day has no cutoff, but the lock of the day before still runs into it', () => {
    const s = on({ activeDays: [1] }); // Mondays only
    expect([state(s, MON, '08:00'), state(s, MON, '16:00'), state(s, TUE, '08:59'), state(s, TUE, '09:00'), state(s, TUE, '16:00'), state(s, WED, '00:00')]).toEqual(['OPEN', 'LOCKED', 'LOCKED', 'OPEN', 'OPEN', 'OPEN']);
    expect(evaluateCutoff(s, bd(TUE, '16:00')).nextChangeIso).toBe(bd('2026-12-14', '16:00').toISOString());
  });

  it('counts the seconds to the cutoff, then to the reopening, and labels Bangladesh time', () => {
    expect(evaluateCutoff(on(), new Date('2026-12-07T09:42:00Z'))).toMatchObject({ bdTimeLabel: '3:42 PM', bdDate: MON, secondsUntilChange: 18 * 60, effectiveCutoffTime: '16:00', reopenTime: '09:00' });
    const locked = evaluateCutoff(on(), bd(MON, '17:00'));
    expect(locked).toMatchObject({ locked: true, secondsUntilChange: 16 * 3600, nextChangeIso: bd(TUE, '09:00').toISOString() });
    expect(locked.reasonText).toBe('Daily operations are locked (Cutoff: 4:00 PM BD). New orders continue to arrive and will be processed in the next cycle starting at 9:00 AM BD.');
    // 18:30 UTC is already the next day in Dhaka.
    expect(evaluateCutoff(on(), new Date('2026-12-07T18:30:00Z'))).toMatchObject({ bdDate: TUE, bdTimeLabel: '12:30 AM', locked: true });
  });

  it('EXTENDED moves the cutoff of that day only', () => {
    const s = on({ override: over({ mode: 'EXTENDED', extendedCutoffTime: '17:30' }) });
    expect(evaluateCutoff(s, bd(MON, '16:00'))).toMatchObject({ state: 'OPEN', effectiveCutoffTime: '17:30', cutoffTime: '16:00', secondsUntilChange: 5400 });
    expect([state(s, MON, '17:29'), state(s, MON, '17:30'), state(s, TUE, '08:59'), state(s, TUE, '09:00'), state(s, TUE, '16:00')]).toEqual(['WARNING', 'LOCKED', 'LOCKED', 'OPEN', 'LOCKED']);
    expect(evaluateCutoff(s, bd(TUE, '10:00'))).toMatchObject({ effectiveCutoffTime: '16:00', override: null });
  });

  it('EXTENDED past a same-day reopening leaves no lock that day', () => {
    const s = on({ reopenTime: '20:00', override: over({ mode: 'EXTENDED', extendedCutoffTime: '21:00' }) });
    expect([state(s, MON, '19:00'), state(s, MON, '21:30'), state(s, TUE, '16:00')]).toEqual(['OPEN', 'OPEN', 'LOCKED']);
  });

  it('UNLOCKED opens the rest of that day and ends at midnight', () => {
    const s = on({ override: over({ mode: 'UNLOCKED' }) });
    expect([state(s, MON, '08:00'), state(s, MON, '18:00'), state(s, MON, '23:30'), state(s, TUE, '00:00'), state(s, TUE, '16:00')]).toEqual(['OPEN', 'OPEN', 'WARNING', 'LOCKED', 'LOCKED']);
  });

  it('LOCKED locks at once, and midnight returns to the schedule', () => {
    const s = on({ override: over({ mode: 'LOCKED' }) });
    expect(evaluateCutoff(s, bd(MON, '12:00'))).toMatchObject({ locked: true, nextChangeIso: bd(TUE, '09:00').toISOString() });
    expect(state(s, TUE, '09:00')).toBe('OPEN');
    expect(evaluateCutoff({ ...s, reopenTime: '20:00' }, bd(MON, '21:00'))).toMatchObject({ locked: true, nextChangeIso: bd(TUE, '00:00').toISOString() });
    expect(evaluateCutoff({ ...s, activeDays: [3] }, bd(MON, '12:00'))).toMatchObject({ locked: true, nextChangeIso: bd(TUE, '00:00').toISOString() });
  });

  it('puts orders in the current cycle or the next by the moment they were placed', () => {
    const cycle = (s: CutoffSettings, now: Date, placed: Date) => orderCycle(evaluateCutoff(s, now), placed);
    const early = bd(MON, '15:59'); const late = bd(MON, '16:00');
    expect([cycle(on(), bd(MON, '18:00'), early), cycle(on(), bd(MON, '18:00'), late)]).toEqual(['before', 'after']);
    expect([cycle(on(), bd(TUE, '08:00'), early), cycle(on(), bd(TUE, '08:00'), late)]).toEqual(['before', 'after']);
    // Once the next cycle has opened, last evening's orders are its work.
    expect(cycle(on(), bd(TUE, '09:00'), late)).toBe('before');
    // An extension takes in the orders up to the new time; an early lock leaves out the ones after it.
    expect(cycle(on({ override: over({ mode: 'EXTENDED', extendedCutoffTime: '17:00' }) }), bd(MON, '18:00'), late)).toBe('before');
    expect(cycle(on({ override: over({ mode: 'LOCKED' }) }), bd(MON, '14:00'), bd(MON, '13:00'))).toBe('after');
    expect(orderCycle(evaluateCutoff(CUTOFF_DEFAULTS, late), late)).toBeNull();
  });

  it('extends from the cutoff, or from now once it has passed, and never past midnight', () => {
    expect(extendedTime('16:00', bd(MON, '12:00'), 30)).toBe('16:30');
    expect(extendedTime('16:00', bd(MON, '18:07:20'), 60)).toBe('19:08');
    expect(extendedTime('16:00', bd(MON, '23:30'), 30)).toBeNull();
  });
});

/* ---------- the server ---------- */

const t = await boot(); const admin = await t.admin(); const password = 'Password123';
const variantId: string = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 1000 })).expect(201)).body.variants[0].id;
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const pathao = await t.db.deliveryPartner.upsert({ where: { courierCode: 'PATHAO' }, create: { kind: 'COURIER', name: 'Pathao', courierCode: 'PATHAO' }, update: { isActive: true } });
await t.db.policeStation.update({ where: { id: station.id }, data: { deliveryPartnerId: pathao.id } });
const signIn = async (email: string) => { const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c; };
const employee = async (roles: string[]) => {
  const email = `${uniq('cut')}@test.local`;
  const { id } = (await admin.post('/admin/staff').send({ name: 'Cutoff Tester', phone: '01700000000', joiningDate: '2024-01-01', email, password, roles }).expect(201)).body as { id: string };
  return { id, c: await signIn(email) };
};
const office = (await employee([(await admin.post('/admin/roles').send({ name: uniq('CUT_').toUpperCase(), permissions: Object.values(P) }).expect(201)).body.name])).c;
const rider = await employee(['DELIVERY_MAN']);
const partnerId: string = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('Rider '), employeeId: rider.id, phone: '01811111111' }).expect(201)).body.id;

const reset = () => t.db.setting.deleteMany({ where: { key: CUTOFF_KEY } });
beforeEach(reset);
afterEach(reset);
afterAll(async () => {
  await t.db.policeStation.update({ where: { id: station.id }, data: { deliveryPartnerId: null } });
  await t.app.close();
});

/** Turns the cutoff on and locks it now, whatever time the test runs. */
const lock = async (o: object = {}) => {
  await admin.patch('/admin/cutoff').send({ enabled: true, ...o }).expect(200);
  expect((await admin.post('/admin/cutoff/override').send({ mode: 'LOCKED', reason: 'Test lock' }).expect(200)).body).toMatchObject({ locked: true, state: 'LOCKED' });
};
const place = async () => {
  const c = t.client();
  await c.post('/cart/items').send({ variantId, quantity: 1 }).expect(201);
  await c.put('/cart/shipping').send({ policeStationId: station.id }).expect(200);
  const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  return (await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } })).id;
};
const confirmed = async () => { const id = await place(); await admin.post(`/admin/orders/${id}/confirm`).send({}).expect(200); return id; };
const print = (ids: string[], c: TestClient = office) => c.post('/admin/orders/print').send({ ids });
const packed = async () => { const id = await confirmed(); await print([id]).expect(200); return id; };
const statusOf = async (id: string) => (await t.db.order.findUniqueOrThrow({ where: { id } })).status;
const manual = (o: object = {}) => ({ phone: `017${randomInt(10000000, 100000000)}`, name: 'Phone Buyer', policeStationId: station.id, line1: 'House 5', items: [{ variantId, quantity: 1 }], source: 'PHONE', ...o });
const openHandover = async () => (await office.post('/admin/handovers').send({ partnerId, deliveryDate: '2026-12-30' }).expect(201)).body.id as string;
const invoice = async (id: string) => String((await t.db.order.findUniqueOrThrow({ where: { id } })).invoiceNumber);
const hook = (cid: string, event: string) => t.raw().post('/api/v1/webhooks/pathao').set('X-PATHAO-Signature', 'test-pathao-webhook-secret').send({ consignment_id: cid, merchant_order_id: 'RP-0', event, updated_at: '2026-12-15 12:00:00' });
const LOCKED = (scope: string) => ({ code: 'CUTOFF_LOCKED', scope, cutoffTime: '16:00', reopenTime: '09:00' });

describe('cutoff settings', () => {
  it('starts off, is readable by every Employee and by nobody signed out, and shows the storefront only the times', async () => {
    expect((await rider.c.get('/admin/cutoff').expect(200)).body).toMatchObject({ enabled: false, state: 'DISABLED' });
    await t.client().get('/admin/cutoff').expect(401);
    expect((await t.client().get('/store/cutoff').expect(200)).body).toEqual({ enabled: false, locked: false, cutoffTime: '16:00', reopenTime: '09:00' });
    await lock();
    expect((await t.client().get('/store/cutoff').expect(200)).body).toEqual({ enabled: true, locked: true, cutoffTime: '16:00', reopenTime: '09:00' });
  });

  it('lets only a Super Admin change it: every permission is not enough, and the settings routes do not go around it', async () => {
    await office.patch('/admin/cutoff').send({ enabled: true }).expect(403);
    await office.post('/admin/cutoff/override').send({ mode: 'UNLOCKED', reason: 'Please' }).expect(403);
    await office.delete('/admin/cutoff/override').expect(403);
    await office.put(`/admin/settings/${CUTOFF_KEY}`).send({ value: CUTOFF_DEFAULTS }).expect(403);
    await office.patch('/admin/settings').send({ [CUTOFF_KEY]: CUTOFF_DEFAULTS }).expect(403);
    expect(await t.db.setting.count({ where: { key: CUTOFF_KEY } })).toBe(0);
  });

  it('saves part of the schedule, keeps the rest, and writes the audit log', async () => {
    const logs = (action: string) => t.db.auditLog.count({ where: { action, entityId: CUTOFF_KEY } });
    const before = [await logs('cutoff.update'), await logs('cutoff.override'), await logs('cutoff.override.clear')];
    await admin.patch('/admin/cutoff').send({ enabled: true, cutoffTime: '17:15', activeDays: [6, 0, 0, 1] }).expect(200);
    expect((await admin.patch('/admin/cutoff').send({ reopenTime: '00:00' }).expect(200)).body).toMatchObject({ enabled: true, cutoffTime: '17:15', reopenTime: '00:00', activeDays: [0, 1, 6] });
    await admin.post('/admin/cutoff/override').send({ mode: 'UNLOCKED', reason: 'Eid rush' }).expect(200);
    expect((await admin.get('/admin/cutoff').expect(200)).body).toMatchObject({ locked: false, override: { mode: 'UNLOCKED', reason: 'Eid rush' } });
    expect((await admin.delete('/admin/cutoff/override').expect(200)).body.override).toBeNull();
    expect([await logs('cutoff.update'), await logs('cutoff.override'), await logs('cutoff.override.clear')]).toEqual([before[0] + 2, before[1] + 1, before[2] + 1]);
  });

  it('refuses bad input', async () => {
    for (const b of [{ cutoffTime: '25:00' }, { cutoffTime: '9:00' }, { cutoffTime: '09:00', reopenTime: '09:00' }, { cutoffTime: '09:00' }, { activeDays: [] }, { activeDays: [7] }, { lockScope: { dispatch: false, packing: false, confirm: false } }, { override: null }]) await admin.patch('/admin/cutoff').send(b).expect(400);
    await admin.post('/admin/cutoff/override').send({ mode: 'LOCKED', reason: 'Off anyway' }).expect(400);
    await admin.patch('/admin/cutoff').send({ enabled: true }).expect(200);
    for (const b of [{ mode: 'LOCKED' }, { mode: 'LOCKED', reason: ' ' }, { mode: 'EXTENDED', reason: 'x' }, { mode: 'UNLOCKED', extendedCutoffTime: '18:00', reason: 'x' }, { mode: 'EXTENDED', extendedCutoffTime: '15:00', reason: 'x' }]) await admin.post('/admin/cutoff/override').send(b).expect(400);
  });

  it('extends today, and drops the extension when the regular cutoff moves past it', async () => {
    await admin.patch('/admin/cutoff').send({ enabled: true, cutoffTime: '00:01' }).expect(200);
    // The last minute of the day, so this holds at any other time the suite runs.
    const r = (await admin.post('/admin/cutoff/override').send({ mode: 'EXTENDED', extendedCutoffTime: '23:59', reason: 'Late pickup' }).expect(200)).body as CutoffStatusDTO;
    expect(r).toMatchObject({ effectiveCutoffTime: '23:59', override: { mode: 'EXTENDED' } });
    expect((await admin.patch('/admin/cutoff').send({ cutoffTime: '23:59' }).expect(200)).body.override).toBeNull();
  });
});

describe('while operations are locked', () => {
  it('refuses packing, and reprinting still works', async () => {
    const id = await confirmed(); const done = await packed();
    await lock();
    expect((await print([id]).expect(423)).body).toMatchObject(LOCKED('packing'));
    expect((await print([done, id]).expect(423)).body).toMatchObject(LOCKED('packing'));
    await office.patch(`/admin/orders/${id}/status`).send({ status: 'PACKED' }).expect(423);
    await office.post('/admin/orders/bulk').send({ ids: [id], status: 'PACKED' }).expect(423);
    expect(await statusOf(id)).toBe('CONFIRMED');
    expect((await print([done]).expect(200)).body.results[0]).toMatchObject({ ok: true, action: 'reprinted' });
    await admin.post('/admin/cutoff/override').send({ mode: 'UNLOCKED', reason: 'Open again' }).expect(200);
    expect((await print([id]).expect(200)).body.results[0]).toMatchObject({ ok: true, action: 'packed' });
  });

  it('refuses Pathao bookings', async () => {
    const id = await packed(); const ready = await confirmed();
    await lock();
    expect((await office.post('/admin/pathao/book').send({ orderIds: [id] }).expect(423)).body).toMatchObject(LOCKED('dispatch'));
    await office.post(`/admin/pathao/orders/${id}/send`).expect(423);
    // Packing alone locked: sending a Confirmed order would pack it.
    await admin.patch('/admin/cutoff').send({ lockScope: { dispatch: false, packing: true, confirm: false } }).expect(200);
    expect((await office.post(`/admin/pathao/orders/${ready}/send`).expect(423)).body).toMatchObject(LOCKED('packing'));
    expect(await t.db.consignment.count({ where: { orderId: { in: [id, ready] } } })).toBe(0);
    expect([await statusOf(id), await statusOf(ready)]).toEqual(['PACKED', 'CONFIRMED']);
  });

  it('refuses opening, scanning into and accepting a Handover, but lets one be undone', async () => {
    const a = await packed(); const b = await packed(); const h = await openHandover();
    await office.post(`/admin/handovers/${h}/scan`).send({ code: await invoice(a) }).expect(200);
    await lock();
    expect((await office.post('/admin/handovers').send({ partnerId, deliveryDate: '2026-12-30' }).expect(423)).body).toMatchObject(LOCKED('dispatch'));
    await office.post(`/admin/handovers/${h}/scan`).send({ code: await invoice(b) }).expect(423);
    expect((await rider.c.post(`/admin/me/handovers/${h}/accept`).send({ flagged: [] }).expect(423)).body).toMatchObject(LOCKED('dispatch'));
    expect(await statusOf(a)).toBe('PACKED');
    await office.delete(`/admin/handovers/${h}/items/${a}`).expect(200);
    await office.delete(`/admin/handovers/${h}`).expect(204);
  });

  it('refuses custom delivery dispatch, but not updates and outcomes of orders already out', async () => {
    const id = await packed(); const out = await packed();
    for (const x of [id, out]) await office.put(`/admin/orders/${x}/delivery-man`).send({ name: 'Rahim' }).expect(200);
    await office.post(`/admin/orders/${out}/hand-over`).send({}).expect(200);
    await lock();
    expect((await office.put(`/admin/orders/${id}/delivery-man`).send({ name: 'Karim' }).expect(423)).body).toMatchObject(LOCKED('dispatch'));
    await office.post(`/admin/orders/${id}/hand-over`).send({}).expect(423);
    await office.patch(`/admin/orders/${id}/delivery-status`).send({ status: 'OUT_FOR_DELIVERY' }).expect(423);
    expect(await statusOf(id)).toBe('PACKED');
    await office.put(`/admin/orders/${id}/delivery-man`).send({ partnerId: null, name: null }).expect(200);
    await office.patch(`/admin/orders/${out}/delivery-status`).send({ status: 'ON_HOLD' }).expect(200);
    await office.post(`/admin/orders/${out}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
  });

  it('locks Confirm and Reject only when chosen, and a customer can still cancel', async () => {
    const [a, b] = [await place(), await place()];
    await lock();
    await office.post(`/admin/orders/${a}/confirm`).send({}).expect(200);
    await admin.patch('/admin/cutoff').send({ lockScope: { dispatch: true, packing: true, confirm: true } }).expect(200);
    expect((await office.post(`/admin/orders/${b}/confirm`).send({}).expect(423)).body).toMatchObject(LOCKED('confirm'));
    await office.patch(`/admin/orders/${b}/status`).send({ status: 'CONFIRMED' }).expect(423);
    const [reason] = (await office.get('/admin/orders/reject-reasons').expect(200)).body.reasons;
    await office.post(`/admin/orders/${b}/reject`).send({ reason }).expect(423);
    await office.post('/admin/orders/bulk').send({ ids: [b], status: 'REJECTED', reason }).expect(423);
    expect(await statusOf(b)).toBe('PENDING');
  });

  it('never blocks new orders: checkout, manual orders and Pathao webhooks all succeed', async () => {
    const sent = await packed();
    const [r] = (await office.post('/admin/pathao/book').send({ orderIds: [sent] }).expect(200)).body.results;
    expect(r).toMatchObject({ ok: true });
    await lock({ lockScope: { dispatch: true, packing: true, confirm: true } });
    expect(await statusOf(await place())).toBe('PENDING');
    expect((await office.post('/admin/orders/manual').send(manual()).expect(201)).body).toMatchObject({ status: 'PENDING' });
    // Asked to confirm as well: the order is kept as Pending and says why.
    const m = (await office.post('/admin/orders/manual').send(manual({ confirm: true })).expect(201)).body;
    expect(m).toMatchObject({ status: 'PENDING', confirmLocked: expect.stringContaining('locked') });
    expect(await statusOf(m.id)).toBe('PENDING');
    const ack = await hook(r.consignmentId, 'order.returned'); expect(ack.status).toBeLessThan(300);
    expect(await statusOf(sent)).toBe('RETURNED');
    await office.get('/admin/pathao').expect(200);
    await office.post('/admin/pathao/resync').expect(200);
  });

  it('lets a Super Admin through only when the bypass is on, and logs it', async () => {
    const id = await confirmed();
    await lock();
    await print([id], admin).expect(423);
    await admin.patch('/admin/cutoff').send({ allowSuperAdminBypass: true }).expect(200);
    await print([id], office).expect(423);
    expect((await print([id], admin).expect(200)).body.results[0]).toMatchObject({ ok: true, action: 'packed' });
    expect(await t.db.auditLog.count({ where: { action: 'cutoff.bypass', entityId: id } })).toBe(1);
  });

  it('filters orders by cycle, and shows when each was placed on the packing list', async () => {
    const early = await confirmed(); await t.db.order.update({ where: { id: early }, data: { placedAt: new Date(Date.now() - 5 * 86_400_000) } });
    await lock();
    const late = await confirmed();
    // Looked up by number: other tests leave more orders than one page holds.
    const has = async (id: string, cycle: string) => { const { number } = await t.db.order.findUniqueOrThrow({ where: { id } }); return (await office.get(`/admin/orders?q=${number}&cycle=${cycle}`).expect(200)).body.items.some((o: { id: string }) => o.id === id) as boolean; };
    expect([await has(early, 'before'), await has(early, 'after')]).toEqual([true, false]);
    expect([await has(late, 'before'), await has(late, 'after')]).toEqual([false, true]);
    const list = (await office.get('/admin/packing').expect(200)).body as { groups: { stations: { orders: { id: string; placedAt: string }[] }[] }[] };
    expect(list.groups.flatMap((g) => g.stations.flatMap((s) => s.orders)).find((o) => o.id === late)?.placedAt).toBeTruthy();
    await reset();
    expect(await has(early, 'after')).toBe(true); // off: the filter does nothing
  });
});
