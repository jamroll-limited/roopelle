import { randomInt } from 'node:crypto';
import { fromMinor, toMinor, type ReturnDTO, type TargetProgressDTO } from '@roopelle/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { daysInMonth, daysLeft, figures } from '../src/modules/targets/progress.js';
import { TargetsService } from '../src/modules/targets/targets.service.js';
import { boot, checkoutAddress, dhakaStationId, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const targets = t.app.get(TargetsService);
const password = 'Password123';
const MAY = '2031-05'; const JUNE = '2031-06'; const JULY = '2031-07';
const dhaka = (plus = 0) => new Date(Date.now() + plus * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
/** The one clock the Targets code reads: pretend it is this Bangladesh day (the session cookies keep working, unlike a faked Date). */
const clock = (day: string) => vi.spyOn(targets, 'today').mockReturnValue(day);
const phone = () => `017${randomInt(10000000, 100000000)}`;

interface Staff { id: string; name: string; c: TestClient }
const staff = async (name: string, roles: string[]): Promise<Staff> => {
  const email = `${uniq('tgt')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name, email, password, roles }).expect(201)).body.id;
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return { id, name, c };
};
const progress = async (c: TestClient, month?: string) => (await c.get(`/admin/targets/progress${month ? `?month=${month}` : ''}`).expect(200)).body as TargetProgressDTO;
const save = (c: TestClient, month: string, body: object) => c.put(`/admin/targets/${month}`).send(body);
/** Sold for the order, as the Reports count it: what the Customer kept (the outcome total, else the order total). */
const keptValue = (o: Order) => toMinor((o.outcomeTotal ?? o.grandTotal).toFixed(2));

let A: Staff; let B: Staff; let C: Staff; let manager: Staff; let store: Staff; let M: Staff & { partnerId: string }; let M2: Staff & { partnerId: string };
let variantId = ''; let stationId = '';
const S = {} as Record<'a1' | 'a2' | 'b1' | 'x' | 'out', number>; // sold per order, minor units
const created: string[] = [];

const man = async (name: string) => {
  const u = await staff(name, ['DELIVERY_MAN']);
  const partnerId: string = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('T26 '), phone: '01811111111', employeeId: u.id }).expect(201)).body.id;
  return { ...u, partnerId };
};
/** An order the staff member entered and confirmed in one go: he is its Target credit Employee. */
const manual = async (who: Staff, quantity: number) => {
  const r = await who.c.post('/admin/orders/manual').send({ phone: phone(), name: 'Phone Buyer', policeStationId: stationId, line1: 'House 5, Road 3', items: [{ variantId, quantity }], source: 'PHONE', confirm: true }).expect(201);
  return r.body.id as string;
};
/** A website order, confirmed by `who` (the Target credit goes to whoever confirms it). */
const website = async (who: Staff | null, quantity: number) => {
  const shopper = t.client();
  await shopper.post('/cart/items').send({ variantId, quantity }).expect(201);
  await shopper.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
  const r = await shopper.post('/checkout').send({ email: `${uniq('buyer')}@test.local`, phone: phone(), shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const o = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await (who?.c ?? admin).post(`/admin/orders/${o.id}/confirm`).send({}).expect(200);
  return o.id;
};
/** The Delivery man takes the orders on one accepted Handover. */
const handOver = async (m: Staff & { partnerId: string }, ids: string[]) => {
  await admin.post('/admin/orders/print').send({ ids }).expect(200);
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partnerId, deliveryDate: dhaka(1) }).expect(201)).body as { id: string };
  for (const id of ids) await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String((await t.db.order.findUniqueOrThrow({ where: { id } })).invoiceNumber) }).expect(200);
  await m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged: [] }).expect(200);
};
const deliver = async (m: Staff, id: string, outcome: 'DELIVERED' | 'PARTIAL_DELIVERY', day: string) => {
  const o = await t.db.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
  const body = outcome === 'DELIVERED' ? { outcome, cashCollected: o.grandTotal.toFixed(2) } : { outcome, cashCollected: '0', lines: [{ itemId: o.items[0].id, keptQuantity: 1 }] };
  await m.c.post(`/admin/me/orders/${id}/outcome`).send(body).expect(200);
  const done = await t.db.order.update({ where: { id }, data: { outcomeAt: new Date(`${day}+06:00`) } });
  return keptValue(done);
};

beforeAll(async () => {
  A = await staff('Asha Orders', ['ORDER_TEAM']); B = await staff('Babul Orders', ['ORDER_TEAM']); C = await staff('Chaya Orders', ['ORDER_TEAM']);
  manager = await staff('Mina Manager', ['MANAGER']); store = await staff('Sabbir Store', ['STORE']);
  M = await man('Mahbub Rider'); M2 = await man('Mizan Rider');
  variantId = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '250', stockQuantity: 100 })).expect(201)).body.variants[0].id;
  stationId = await dhakaStationId(t.db);

  // Five orders. a1 and a2 are A's (entered and confirmed by him), b1 B's (confirmed by him), x was confirmed by the Admin, who has no split; out is A's but delivered in June.
  const [a1, a2, out] = [await manual(A, 2), await manual(A, 3), await manual(A, 1)];
  const b1 = await website(B, 2); const x = await website(null, 1);
  const credits = new Map((await t.db.order.findMany({ where: { id: { in: [a1, a2, out, b1] } }, select: { id: true, targetCreditId: true } })).map((o) => [o.id, o.targetCreditId]));
  expect([a1, a2, out, b1].map((id) => credits.get(id))).toEqual([A.id, A.id, A.id, B.id]);
  await handOver(M, [a1, x]); await handOver(M2, [a2, b1, out]);
  // The day edges: a1 in the first minute of May and x in the last one (Bangladesh time, an hour either side of UTC midnight), out just after May ended.
  S.a1 = await deliver(M, a1, 'DELIVERED', `${MAY}-01T00:10:00`);
  S.x = await deliver(M, x, 'DELIVERED', `${MAY}-31T23:50:00`);
  S.a2 = await deliver(M2, a2, 'DELIVERED', `${MAY}-15T12:00:00`);
  S.b1 = await deliver(M2, b1, 'PARTIAL_DELIVERY', `${MAY}-20T09:00:00`);
  S.out = await deliver(M2, out, 'DELIVERED', `${JUNE}-01T00:05:00`);
  // a2 is 3 units at 250: a Late return of one takes 250.00 back.
  await admin.put('/admin/settings/returns.late').send({ value: true }).expect(200);
  try {
    const [line] = await t.db.orderItem.findMany({ where: { orderId: a2 } });
    const ret = (await admin.post(`/admin/orders/${a2}/returns`).send({ lines: [{ orderItemId: line.id, quantity: 1 }], reason: 'Other' }).expect(200)).body as ReturnDTO;
    await admin.post(`/admin/returns/${ret.id}/check`).send({ lines: [{ lineId: ret.lines[0].id, fit: 1, unfit: 0 }] }).expect(200);
  } finally { await admin.put('/admin/settings/returns.late').send({ value: false }).expect(200); }
  S.a2 -= 25_000;
  expect(S.b1).toBeLessThan(2 * 250 * 100 + 10_000); // a Partial delivery counts only what was kept
}, 600_000);

afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await t.db.target.deleteMany({ where: { month: { in: [MAY, JUNE, JULY, ...created] } } }); await t.app.close(); });

describe('progress figures', () => {
  it('counts the days left in the month, today included, and none in a past month', () => {
    expect(daysInMonth('2031-05')).toBe(31); expect(daysInMonth('2028-02')).toBe(29); expect(daysInMonth('2031-02')).toBe(28);
    expect(daysLeft('2031-05', '2031-05-22')).toBe(10);
    expect(daysLeft('2031-05', '2031-05-31')).toBe(1);
    expect(daysLeft('2031-05', '2031-05-01')).toBe(31);
    expect(daysLeft('2031-06', '2031-05-22')).toBe(30);
    expect(daysLeft('2031-04', '2031-05-22')).toBe(0);
  });

  it('daily amount needed = amount left / days left, and zero once the Target is met', () => {
    const goal = { sales: 3_100_000, orders: 10 }; // 31,000.00 and 10 orders
    const part = figures(goal, { sold: 1_000_000, delivered: 4 }, 10);
    expect(part).toMatchObject({ salesValue: '31000.00', achieved: '10000.00', delivered: 4, percent: 32.26, orderPercent: 40, left: '21000.00', perDay: '2100.00', ordersLeft: 6, ordersPerDay: 1 });
    expect(figures(goal, { sold: 3_100_000, delivered: 10 }, 10)).toMatchObject({ left: '0.00', perDay: '0.00', ordersLeft: 0, ordersPerDay: 0, percent: 100 });
    // Beaten: the real percentage stays above 100, left and daily stop at 0.
    expect(figures(goal, { sold: 3_200_000, delivered: 12 }, 10)).toMatchObject({ percent: 103.23, orderPercent: 120, left: '0.00', perDay: '0.00', ordersLeft: 0, ordersPerDay: 0 });
    // The last day carries everything that is left; a past month has no day to ask it of.
    expect(figures(goal, { sold: 1_000_000, delivered: 0 }, 1)).toMatchObject({ perDay: '21000.00', ordersPerDay: 10 });
    expect(figures(goal, { sold: 1_000_000, delivered: 0 }, 0)).toMatchObject({ left: '21000.00', perDay: '0.00', ordersPerDay: 0 });
    // Rounded up to the paisa so that many days of it do reach the goal; no order goal, no order figures.
    expect(figures({ sales: 1_000, orders: null }, { sold: 0, delivered: 3 }, 3)).toMatchObject({ perDay: '3.34', orderCount: null, orderPercent: null, ordersLeft: null, ordersPerDay: null });
  });
});

describe('setting Targets', () => {
  it('saves the month Target with splits, replaces them on the next save, and audits each save', async () => {
    clock(`${MAY}-20`);
    const first = await save(admin, MAY, { salesValue: '100000', orderCount: 10, splits: [{ employeeId: A.id, salesValue: '40000', orderCount: 4 }, { employeeId: B.id, salesValue: '30000' }, { employeeId: M.id, salesValue: '20000.50', orderCount: 2 }] }).expect(200);
    expect(first.body).toMatchObject({ month: MAY, salesValue: '100000', orderCount: 10 });
    expect(first.body.splits).toHaveLength(3);
    const row = await t.db.target.findUniqueOrThrow({ where: { month: MAY }, include: { splits: true } });
    expect([row.salesValue.toFixed(2), row.orderCount, row.splits.length]).toEqual(['100000.00', 10, 3]);
    expect(row.createdById).toBe(row.updatedById);

    // A Manager saves again: the month changes in place, the order goal goes, and the split that is no longer listed is dropped.
    await save(manager.c, MAY, { salesValue: '110000', splits: [{ employeeId: A.id, salesValue: '45000', orderCount: 4 }, { employeeId: M.id, salesValue: '20000.50', orderCount: 2 }] }).expect(200);
    const again = await t.db.target.findUniqueOrThrow({ where: { month: MAY }, include: { splits: true } });
    expect(again.id).toBe(row.id); expect(again.salesValue.toFixed(2)).toBe('110000.00'); expect(again.orderCount).toBeNull();
    expect(again.updatedById).toBe(manager.id); expect(again.createdById).toBe(row.createdById);
    expect(await t.db.target.count({ where: { month: MAY } })).toBe(1);
    expect(again.splits.map((s) => s.employeeId).sort()).toEqual([A.id, M.id].sort());
    expect(again.splits.find((s) => s.employeeId === A.id)!.salesValue.toFixed(2)).toBe('45000.00');

    // The Target the other tests read: 100,000.00 and 10 orders, split three ways.
    await save(admin, MAY, { salesValue: '100000', orderCount: 10, splits: [{ employeeId: A.id, salesValue: '40000', orderCount: 4 }, { employeeId: B.id, salesValue: '30000' }, { employeeId: M.id, salesValue: '20000', orderCount: 2 }] }).expect(200);

    const logs = (await t.db.auditLog.findMany({ where: { action: 'target.save', entityType: 'Target', entityId: MAY }, orderBy: { createdAt: 'asc' } })).slice(-3);
    expect(logs.map((l) => l.actorId)).toEqual([row.createdById, manager.id, row.createdById]);
    expect(logs[0].before).toBeNull(); expect(logs[0].after).toMatchObject({ month: MAY, salesValue: '100000', orderCount: 10, splits: expect.any(Array) });
    expect(logs[1].before).toMatchObject({ salesValue: '100000' }); expect(logs[1].after).toMatchObject({ salesValue: '110000', orderCount: null });
    expect(logs[2].before).toMatchObject({ salesValue: '110000' }); expect(logs[2].after).toMatchObject({ salesValue: '100000' });
  });

  it('refuses a past month and leaves nothing behind, while the current and future months stay open', async () => {
    const real = dhaka().slice(0, 7);
    const body = { salesValue: '5000', splits: [] };
    const old = await save(admin, '2021-03', body).expect(409);
    expect(old.body.message).toContain('past month');
    expect(await t.db.target.count({ where: { month: '2021-03' } })).toBe(0);
    // The month before the current one is locked; the current month and later ones are not (the real date).
    const [y, m] = real.split('-').map(Number);
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    await save(admin, prev, body).expect(409);
    await save(admin, real, body).expect(200);
    created.push(real);
    expect((await progress(admin, real)).locked).toBe(false);

    // The same through a fake clock: once June has begun May cannot be changed, not even by an Admin, and its figures stay readable.
    const before = await t.db.target.findUniqueOrThrow({ where: { month: MAY } });
    clock(`${JUNE}-01`);
    await save(admin, MAY, { salesValue: '1', splits: [] }).expect(409);
    await save(admin, JUNE, body).expect(200);
    expect((await t.db.target.findUniqueOrThrow({ where: { month: MAY } })).salesValue).toEqual(before.salesValue);
    const may = await progress(admin, MAY);
    expect(may).toMatchObject({ locked: true, daysLeft: 0, today: `${JUNE}-01` });
    expect(may.target!.total).toMatchObject({ perDay: '0.00' });
    await t.db.target.delete({ where: { month: JUNE } });
  });

  it('validates the body: amounts above zero, whole order counts, one split per Employee, and only people who can be credited', async () => {
    clock(`${MAY}-20`);
    const problem = async (b: object, path: string) => expect((await save(admin, JULY, b).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain(path);
    await problem({ salesValue: '0', splits: [] }, 'salesValue');
    await problem({ salesValue: '-5', splits: [] }, 'salesValue');
    await problem({ splits: [] }, 'salesValue');
    await problem({ salesValue: '100', orderCount: 0, splits: [] }, 'orderCount');
    await problem({ salesValue: '100', orderCount: 2.5, splits: [] }, 'orderCount');
    await problem({ salesValue: '100', splits: [{ employeeId: A.id, salesValue: '0' }] }, 'splits.0.salesValue');
    await problem({ salesValue: '100', splits: [{ employeeId: A.id, salesValue: '5' }, { employeeId: A.id, salesValue: '6' }] }, 'splits');
    // A shopper, a missing user and a Store employee (cannot enter or confirm orders, not a Delivery man) cannot take a split.
    const shopperId = (await t.db.user.create({ data: { name: 'Shopper', email: `${uniq('sh')}@test.local`, isStaff: false } })).id;
    await problem({ salesValue: '100', splits: [{ employeeId: shopperId, salesValue: '5' }] }, 'splits.0.employeeId');
    await problem({ salesValue: '100', splits: [{ employeeId: 'nobody', salesValue: '5' }] }, 'splits.0.employeeId');
    await problem({ salesValue: '100', splits: [{ employeeId: store.id, salesValue: '5' }] }, 'splits.0.employeeId');
    await save(admin, '2031-13', { salesValue: '100', splits: [] }).expect(400);
    await save(admin, 'next-month', { salesValue: '100', splits: [] }).expect(400);
    expect(await t.db.target.count({ where: { month: JULY } })).toBe(0);
    // Splits do not have to add up to the month total: any split sum is accepted and the difference is reported.
    await save(admin, JULY, { salesValue: '100', splits: [{ employeeId: A.id, salesValue: '500' }] }).expect(200);
    expect((await progress(admin, JULY)).target).toMatchObject({ splitsTotal: '500.00', difference: '-400.00' });
  });

  it('answers 403 without Target management and 401 without a session, and writes nothing', async () => {
    clock(`${MAY}-20`);
    const body = { salesValue: '777', splits: [] };
    for (const who of [A, store, M]) await save(who.c, MAY, body).expect(403);
    await save(t.client(), MAY, body).expect(401);
    await t.client().get('/admin/targets/progress').expect(401);
    expect((await t.db.target.findUniqueOrThrow({ where: { month: MAY } })).salesValue.toFixed(2)).toBe('100000.00');
    // The body is not read before the permission is checked.
    await save(A.c, MAY, { nonsense: true }).expect(403);
  });
});

describe('achievement', () => {
  it('is delivered value minus returns by delivery day, credited by Target credit and by Handover, and the month counts every order', async () => {
    clock(`${MAY}-20`);
    const p = await progress(manager.c);
    expect(p).toMatchObject({ month: MAY, today: `${MAY}-20`, daysLeft: 12, daysInMonth: 31, locked: false, canManage: true });
    const total = S.a1 + S.a2 + S.b1 + S.x;
    // The month: a1 (first minute of May), x (last minute), a2 less its Late return, b1's kept part. `out` is June's; a Returned or Cancelled order adds nothing.
    expect(p.target!.total).toMatchObject({ salesValue: '100000.00', orderCount: 10, achieved: fromMinor(total), delivered: 4, left: fromMinor(10_000_000 - total), ordersLeft: 6 });
    expect(p.target!.total!.percent).toBeCloseTo(total / 100_000, 2);
    expect(S.a2).toBeGreaterThan(0); expect(S.a1).toBeGreaterThan(0);

    const rows = Object.fromEntries(p.target!.splits.map((s) => [s.employeeId, s]));
    // A: the orders he entered and confirmed (a1, a2). B: the one he confirmed (b1). M: the orders on his Handover, whoever confirmed them (a1, x).
    expect(rows[A.id]).toMatchObject({ name: 'Asha Orders', kind: 'ORDER_TEAM', achieved: fromMinor(S.a1 + S.a2), delivered: 2, salesValue: '40000.00', orderCount: 4, ordersLeft: 2 });
    expect(rows[B.id]).toMatchObject({ name: 'Babul Orders', kind: 'ORDER_TEAM', achieved: fromMinor(S.b1), delivered: 1, orderCount: null, ordersLeft: null, orderPercent: null });
    expect(rows[M.id]).toMatchObject({ name: 'Mahbub Rider', kind: 'DELIVERY_MAN', achieved: fromMinor(S.a1 + S.x), delivered: 2, orderCount: 2, ordersLeft: 0, ordersPerDay: 0 });
    expect(rows[A.id].percent).toBeCloseTo((S.a1 + S.a2) / 40_000, 2);
    // The Admin's own order and Mizan (no split) are in the month and nobody's row.
    expect(Object.keys(rows).sort()).toEqual([A.id, B.id, M.id].sort());
    expect(p.target).toMatchObject({ splitsTotal: '90000.00', difference: '10000.00' });
    expect(p.target!.splits.reduce((n, s) => n + toMinor(s.achieved), 0)).toBeGreaterThan(total); // a1 is both A's and M's: credit is per Employee, so the rows overlap on purpose
  });

  it('daily amount needed spreads what is left over the days left, today included', async () => {
    clock(`${MAY}-20`);
    const p = await progress(manager.c);
    const a = p.target!.splits.find((s) => s.employeeId === A.id)!;
    expect(a.perDay).toBe(fromMinor(Math.ceil((4_000_000 - S.a1 - S.a2) / 12)));
    expect(p.target!.total!.perDay).toBe(fromMinor(Math.ceil((10_000_000 - (S.a1 + S.a2 + S.b1 + S.x)) / 12)));
    expect(a.ordersPerDay).toBe(1); // 2 orders left over 12 days
    // The same Target on the last day: everything left is due today.
    clock(`${MAY}-31`);
    expect((await progress(manager.c)).target!.total!.perDay).toBe(fromMinor(10_000_000 - (S.a1 + S.a2 + S.b1 + S.x)));
    // And a month that has not started has all its days.
    clock(`${MAY}-20`);
    expect(await progress(manager.c, JUNE)).toMatchObject({ daysLeft: 30, target: null });
  });

  it('is zero per day once the Target is met, and the real percentage is kept above 100', async () => {
    clock(`${MAY}-20`);
    const total = S.a1 + S.a2 + S.b1 + S.x;
    const small = fromMinor(Math.floor(total / 2)); // half of what was achieved
    await save(admin, MAY, { salesValue: small, orderCount: 2, splits: [{ employeeId: A.id, salesValue: '1000' }] }).expect(200);
    const p = await progress(manager.c);
    expect(p.target!.total).toMatchObject({ left: '0.00', perDay: '0.00', ordersLeft: 0, ordersPerDay: 0, delivered: 4 });
    expect(p.target!.total!.percent).toBeGreaterThan(190);
    expect(p.target!.splits[0]).toMatchObject({ left: '0.00', perDay: '0.00' });
    expect(p.target!.splits[0].percent).toBeGreaterThan(100);
    // Back to the fixture's Target for the remaining tests.
    await save(admin, MAY, { salesValue: '100000', orderCount: 10, splits: [{ employeeId: A.id, salesValue: '40000', orderCount: 4 }, { employeeId: B.id, salesValue: '30000' }, { employeeId: M.id, salesValue: '20000', orderCount: 2 }] }).expect(200);
  });

  it('puts an order delivered after midnight of the next month in that month', async () => {
    clock(`${MAY}-20`);
    await save(admin, JUNE, { salesValue: '1000', splits: [{ employeeId: A.id, salesValue: '1000' }] }).expect(200);
    const p = await progress(manager.c, JUNE);
    expect(p.target!.total).toMatchObject({ achieved: fromMinor(S.out), delivered: 1 });
    expect(p.target!.splits[0]).toMatchObject({ employeeId: A.id, achieved: fromMinor(S.out), delivered: 1 });
  });
});

describe('who sees what', () => {
  it('gives an order-team member only their own row, with no month total and no other names', async () => {
    clock(`${MAY}-20`);
    const mine = await progress(A.c);
    expect(mine).toMatchObject({ month: MAY, canManage: false });
    expect(mine.target!.splits).toHaveLength(1);
    expect(mine.target!.splits[0]).toMatchObject({ employeeId: A.id, name: 'Asha Orders', salesValue: '40000.00', achieved: fromMinor(S.a1 + S.a2), delivered: 2 });
    expect(mine.target!.total).toBeUndefined(); expect(mine.target!.splitsTotal).toBeUndefined(); expect(mine.target!.difference).toBeUndefined(); expect(mine.candidates).toBeUndefined();
    // Filtered on the server: nothing of the month total or the colleagues is anywhere in the response text.
    const raw = (await A.c.get('/admin/targets/progress').expect(200)).text;
    for (const secret of [B.id, M.id, 'Babul', 'Mahbub', '100000', '30000']) expect(raw).not.toContain(secret);
    // Another month where A has no split: nothing at all, not even that a Target exists.
    await save(admin, JULY, { salesValue: '900', splits: [{ employeeId: B.id, salesValue: '900' }] }).expect(200);
    const other = await progress(A.c, JULY);
    expect(other.target).toBeNull();
    expect((await A.c.get(`/admin/targets/progress?month=${JULY}`).expect(200)).text).not.toContain('900');

    expect((await progress(B.c)).target!.splits.map((s) => s.employeeId)).toEqual([B.id]);
    // Someone with no split, and a Role that sees the Dashboard but is not credited: no Target to show.
    expect((await progress(C.c)).target).toBeNull();
    expect((await progress(store.c)).target).toBeNull();
  });

  it('gives a Manager the month total, every split and the people a split can go to', async () => {
    clock(`${MAY}-20`);
    const p = await progress(manager.c);
    expect(p.canManage).toBe(true);
    expect(p.target!.total).toBeDefined();
    expect(p.target!.splits.map((s) => s.employeeId).sort()).toEqual([A.id, B.id, M.id].sort());
    const names = Object.fromEntries(p.candidates!.map((c) => [c.employeeId, c]));
    expect(names[A.id]).toMatchObject({ name: 'Asha Orders', kind: 'ORDER_TEAM' });
    expect(names[M.id]).toMatchObject({ name: 'Mahbub Rider', kind: 'DELIVERY_MAN' });
    expect(names[manager.id]).toMatchObject({ kind: 'ORDER_TEAM' }); // a Manager confirms orders too
    expect(names[store.id]).toBeUndefined();
    expect(await progress(admin)).toMatchObject({ canManage: true, target: { total: expect.anything() } });
    // The month with no Target: nothing to show, but the Manager can still start one.
    const empty = await progress(manager.c, '2031-09');
    expect(empty).toMatchObject({ target: null, canManage: true });
    expect(empty.candidates!.length).toBeGreaterThan(0);
  });

  it('answers the current month when none is asked for, and 403 to a Role without the Dashboard or Target management', async () => {
    const real = dhaka().slice(0, 7);
    expect((await progress(manager.c)).month).toBe(real);
    expect((await progress(manager.c, MAY)).month).toBe(MAY);
    await M.c.get('/admin/targets/progress').expect(403); // a Delivery man has neither permission
    await admin.get('/admin/targets/progress?month=2031-13').expect(400);
    await admin.get('/admin/targets/progress?month=May').expect(400);
  });
});
