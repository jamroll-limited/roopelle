import { randomInt } from 'node:crypto';
import { PERMISSIONS as P, toMinor } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { CustomerTag, OrderStatus } from '../src/generated/prisma/client.js';
import { address, boot, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const made: World[] = [];
afterAll(async () => {
  // Hand the location tree back as found: locations.test counts every division and district.
  const stationIds = made.map((w) => w.station.id);
  await t.db.address.updateMany({ where: { policeStationId: { in: stationIds } }, data: { policeStationId: null } });
  await t.db.policeStation.deleteMany({ where: { id: { in: stationIds } } });
  await t.db.district.deleteMany({ where: { id: { in: made.map((w) => w.district.id) } } });
  await t.db.division.deleteMany({ where: { id: { in: made.map((w) => w.division.id) } } });
  await t.app.close();
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const password = 'Password123';
const DEFAULT_OUTCOMES = ['Will order', 'Not interested', 'No answer', 'Phone off', 'Wrong number', 'Call back later'];

interface Call { id: string; callerId: string; callerName: string; outcome: string; note: string; screenshot: string | null; calledAt: string }
interface Contact { id: string; customerId: string; customerName: string; callerId: string; callerName: string; open: boolean; tag: string; ordersCount: number; totalSpent: string; phone: string; lastOrderAt: string; calls: Call[]; recovered: { orderNumber: number; amount: string; callerId: string } | null }
interface Row { callerId: string; callerName: string; assigned: number; contacted: number; contactedPct: number; calls: number; newOrders: number; amountRecovered: string }
interface Totals { contacts: number; contacted: number; contactedPct: number; calls: number; newOrders: number; amountRecovered: string }
interface World { division: { id: string }; district: { id: string }; station: { id: string } }
interface Staff { c: TestClient; id: string; name: string }

/** Staff with exactly these permissions. */
const staff = async (permissions: string[], name = uniq('Staff ')): Promise<Staff> => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('drop')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name, email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200);
  return { c, id: (await t.db.user.findUniqueOrThrow({ where: { email } })).id, name };
};
const manager = () => staff([P.DROP_ASSIGN], uniq('Manager '));
const caller = () => staff([P.DROP_CALL], uniq('Caller '));

/** A division, district and Police station of their own, so a build in it never meets other tests' Customers. */
const world = async (): Promise<World> => {
  const division = await t.db.division.create({ data: { code: uniq('T'), name: uniq('Division '), bnName: 'x' } });
  const district = await t.db.district.create({ data: { code: uniq('T'), name: uniq('District '), bnName: 'x', divisionId: division.id } });
  const station = await t.db.policeStation.create({ data: { name: uniq('Thana '), districtId: district.id } });
  made.push({ division, district, station });
  return { division, district, station };
};
let phoneSeq = randomInt(10_000_000, 80_000_000);
/** `days` and `minutes` are how long before now; negative minutes is a little less than `days`. */
const ago = (days: number, minutes = 0) => new Date(Date.now() - days * 86_400_000 - minutes * 60_000);
interface Placed { at: Date; status?: OrderStatus; total?: string }
interface CustomerOptions { tag?: CustomerTag; spent?: string; disabled?: boolean; staff?: boolean }
const customer = async (w: World, name: string, orders: Placed[], o: CustomerOptions = {}) => {
  const phone = `018${phoneSeq++}`;
  const u = await t.db.user.create({ data: { name, phone, ...(o.staff ? { isStaff: true, email: `${uniq('s')}@test.local` } : { phoneKey: phone }), ...(o.tag && { tag: o.tag }), ...(o.spent && { totalSpent: o.spent }), ...(o.disabled && { status: 'DISABLED' as const }) } });
  await t.db.address.create({ data: { ...address, userId: u.id, phone, district: 'Test', policeStationId: w.station.id } });
  for (const x of orders) await t.db.order.create({ data: { userId: u.id, phone, paymentMethod: 'cod', subtotal: x.total ?? '1000', grandTotal: x.total ?? '1000', placedAt: x.at, status: x.status ?? 'DELIVERED' } });
  return u;
};
const place = (userId: string, at: Date, total = '1000', status: OrderStatus = 'DELIVERED') => t.db.order.create({ data: { userId, phone: '01800000000', paymentMethod: 'cod', subtotal: total, grandTotal: total, placedAt: at, status } });

const build = (c: TestClient, body: Record<string, unknown>) => c.post('/admin/drop/batches').send({ days: 30, ...body });
const contactsOf = async (batchId: string, q = ''): Promise<Contact[]> => (await admin.get(`/admin/drop/batches/${batchId}/contacts?perPage=100${q}`).expect(200)).body.items;
const names = (items: { customerName: string }[]) => items.map((i) => i.customerName).sort();
const close = (c: TestClient, id: string) => c.post(`/admin/drop/batches/${id}/close`);
const callOn = (c: TestClient, contactId: string, outcome = 'No answer', note = 'Rang, nobody picked up') => c.post(`/admin/drop/contacts/${contactId}/call`).send({ outcome, note });
const setOutcomes = (value: string[]) => admin.put('/admin/settings/drop.callOutcomes').send({ value }).expect(200);

describe('drop: building a batch', () => {
  it('holds exactly the Customers with an order but none in the last 30, 60 or 90 days, at the moment it is built', async () => {
    const m = await manager(); const a = await caller(); const w = await world();
    await customer(w, 'd31', [{ at: ago(31) }]);
    await customer(w, 'd61', [{ at: ago(61) }]);
    await customer(w, 'd91', [{ at: ago(91) }]);
    await customer(w, 'd10', [{ at: ago(10) }]);
    await customer(w, 'ordered again', [{ at: ago(100) }, { at: ago(5) }]);
    await customer(w, 'cancelled recently', [{ at: ago(100) }, { at: ago(5), status: 'CANCELLED' }]); // any order, whatever became of it, is an order
    await customer(w, 'never ordered', []);
    await customer(w, 'disabled', [{ at: ago(100) }], { disabled: true });
    await customer(w, 'staff member', [{ at: ago(100) }], { staff: true });
    await customer(w, 'just over 30', [{ at: ago(30, 10) }]);
    await customer(w, 'just under 30', [{ at: ago(30, -10) }]);

    const expected = { 30: ['d31', 'd61', 'd91', 'just over 30'], 60: ['d61', 'd91'], 90: ['d91'] } as const;
    for (const days of [30, 60, 90] as const) {
      const b = (await build(m.c, { days, policeStationId: w.station.id, callerIds: [a.id] }).expect(201)).body;
      expect(b).toMatchObject({ days, status: 'OPEN', skipped: 0, createdByName: m.name });
      expect(names(await contactsOf(b.id))).toEqual([...expected[days]].sort());
      await close(m.c, b.id).expect(200);
    }
  });

  it('keeps a snapshot of each Customer as they were when the batch was built', async () => {
    const m = await manager(); const a = await caller(); const w = await world();
    const last = ago(100);
    const u = await customer(w, 'Snap Shot', [{ at: last }, { at: ago(120) }], { tag: 'LOYAL', spent: '2500.00' });
    const b = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }).expect(201)).body;
    await t.db.user.update({ where: { id: u.id }, data: { name: 'Renamed Later', tag: 'RISKY' } });
    await place(u.id, new Date());
    const [c] = await contactsOf(b.id);
    expect(c).toMatchObject({ customerName: 'Snap Shot', phone: u.phone, tag: 'LOYAL', ordersCount: 2, totalSpent: '2500.00', callerId: a.id, open: true, calls: [] });
    expect(new Date(c!.lastOrderAt).getTime()).toBe(last.getTime());
    await close(m.c, b.id).expect(200);
  });

  it('filters by area (Police station, District or Division) and by tag, and says so on the batch', async () => {
    const m = await manager(); const a = await caller(); const w1 = await world(); const w2 = await world();
    await customer(w1, 'one risky', [{ at: ago(100) }], { tag: 'RISKY' });
    await customer(w1, 'one loyal', [{ at: ago(100) }], { tag: 'LOYAL' });
    await customer(w2, 'two risky', [{ at: ago(100) }], { tag: 'RISKY' });
    await customer(w2, 'two new', [{ at: ago(100) }]);
    const run = async (filter: Record<string, unknown>) => {
      const b = (await build(m.c, { ...filter, callerIds: [a.id] }).expect(201)).body;
      const got = names(await contactsOf(b.id)); await close(m.c, b.id).expect(200); return { got, b };
    };
    expect((await run({ policeStationId: w1.station.id })).got).toEqual(['one loyal', 'one risky']);
    expect((await run({ districtId: w2.district.id })).got).toEqual(['two new', 'two risky']);
    expect((await run({ divisionId: w1.division.id, tag: 'RISKY' })).got).toEqual(['one risky']);
    const both = await run({ divisionId: w2.division.id, tag: 'RISKY' });
    expect(both.got).toEqual(['two risky']);
    expect(both.b.filter).toMatchObject({ tag: 'RISKY', divisionId: w2.division.id });
    await build(m.c, { policeStationId: w1.station.id, districtId: w2.district.id, callerIds: [a.id] }).expect(400); // a station of another district matches nobody
    await build(m.c, { policeStationId: 'nope', callerIds: [a.id] }).expect(400);
    await build(m.c, { divisionId: w1.division.id, tag: 'NOPE', callerIds: [a.id] }).expect(400);
  });

  it('puts a Customer in at most one open batch: skipped with a clear message, and refused by the database', async () => {
    const m = await manager(); const a = await caller(); const w = await world();
    const x1 = await customer(w, 'x1', [{ at: ago(100) }]); await customer(w, 'x2', [{ at: ago(101) }]);
    const first = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }).expect(201)).body;
    const again = await build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }).expect(400);
    expect(again.body.message).toContain('2 already in an open batch');
    await customer(w, 'x3', [{ at: ago(102) }]);
    const second = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }).expect(201)).body;
    expect(second.skipped).toBe(2);
    expect(names(await contactsOf(second.id))).toEqual(['x3']);

    const stray = await t.db.dropBatch.create({ data: { days: 30, filter: {} } });
    const row = { batchId: stray.id, customerId: x1.id, callerId: a.id, customerName: 'x1', tag: 'NEW' as const, ordersCount: 1, totalSpent: 0 };
    await expect(t.db.dropContact.create({ data: row })).rejects.toMatchObject({ code: 'P2002' });
    expect(await t.db.dropContact.count({ where: { customerId: x1.id } })).toBe(1);

    await close(m.c, first.id).expect(200);
    expect(await t.db.dropContact.count({ where: { batchId: first.id, open: true } })).toBe(0);
    await close(m.c, first.id).expect(409);
    await close(m.c, 'missing').expect(404);
    const third = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }).expect(201)).body;
    expect(third.skipped).toBe(1); // x3 is still in the second batch
    expect(names(await contactsOf(third.id))).toEqual(['x1', 'x2']);
    await close(m.c, second.id).expect(200); await close(m.c, third.id).expect(200);
  });

  it('lets only one of two simultaneous builds take a Customer', async () => {
    const m = await manager(); const a = await caller(); const w = await world();
    await customer(w, 'solo', [{ at: ago(100) }]);
    const results = await Promise.all([build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }), build(m.c, { policeStationId: w.station.id, callerIds: [a.id] })]);
    const won = results.filter((r) => r.status === 201); const lost = results.filter((r) => r.status !== 201);
    expect(won).toHaveLength(1);
    expect([400, 409]).toContain(lost[0]!.status);
    expect(await t.db.dropContact.count({ where: { customer: { name: 'solo' }, open: true } })).toBe(1);
    await close(m.c, results.find((r) => r.status === 201)!.body.id).expect(200);
  });

  it('splits Customers evenly among the chosen callers, oldest last order first, with a difference of at most one', async () => {
    const m = await manager(); const [a, b, c] = [await caller(), await caller(), await caller()]; const w = await world();
    for (let i = 0; i < 7; i++) await customer(w, `n${100 + i}`, [{ at: ago(100 + i) }]); // n106 is the oldest
    const made = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id, b.id, c.id, a.id] }).expect(201)).body;
    const items = await contactsOf(made.id);
    expect(items.map((i) => [i.customerName, i.callerId])).toEqual([['n106', a.id], ['n105', b.id], ['n104', c.id], ['n103', a.id], ['n102', b.id], ['n101', c.id], ['n100', a.id]]);
    const counts = [a, b, c].map((x) => items.filter((i) => i.callerId === x.id).length);
    expect(counts).toEqual([3, 2, 2]);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    expect(made.perCaller.map((r: Row) => r.assigned).sort()).toEqual([2, 2, 3]);
    await close(m.c, made.id).expect(200);

    const w2 = await world();
    for (let i = 0; i < 4; i++) await customer(w2, `e${i}`, [{ at: ago(100 + i) }]);
    const even = (await build(m.c, { policeStationId: w2.station.id, callerIds: [a.id, b.id] }).expect(201)).body;
    expect(even.perCaller.map((r: Row) => r.assigned)).toEqual([2, 2]);
    const one = await world(); await customer(one, 'lonely', [{ at: ago(100) }]);
    await close(m.c, even.id).expect(200);
    const small = (await build(m.c, { policeStationId: one.station.id, callerIds: [a.id, b.id] }).expect(201)).body;
    expect(small.perCaller.map((r: Row) => r.assigned)).toEqual([1]);
    await close(m.c, small.id).expect(200);
  });

  it('accepts only active staff who can make Drop calls as callers', async () => {
    const m = await manager(); const a = await caller(); const off = await caller(); const w = await world();
    await customer(w, 'who', [{ at: ago(100) }]);
    await t.db.user.update({ where: { id: off.id }, data: { status: 'DISABLED' } });
    const listed: { id: string }[] = (await m.c.get('/admin/drop/callers').expect(200)).body;
    expect(listed.map((x) => x.id)).toContain(a.id);
    expect(listed.map((x) => x.id)).not.toContain(m.id); // a Manager without drop.call is not a caller
    expect(listed.map((x) => x.id)).not.toContain(off.id);
    for (const callerIds of [[m.id], [off.id], ['nobody'], [a.id, m.id], []]) await build(m.c, { policeStationId: w.station.id, callerIds }).expect(400);
    await build(m.c, { days: 45, policeStationId: w.station.id, callerIds: [a.id] }).expect(400);
    expect(await t.db.dropBatch.count({ where: { createdById: m.id } })).toBe(0);
    const admins = (await m.c.get('/admin/drop/callers').expect(200)).body as { id: string }[];
    const adminId = (await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } })).id;
    expect(admins.map((x) => x.id)).toContain(adminId); // Admin holds every permission
  });
});

describe('drop: calling', () => {
  /** A batch of two Customers split between two callers. */
  const setup = async () => {
    const m = await manager(); const a = await caller(); const b = await caller(); const w = await world();
    await customer(w, 'older', [{ at: ago(101) }]); await customer(w, 'newer', [{ at: ago(100) }]);
    const batch = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id, b.id] }).expect(201)).body;
    const items = await contactsOf(batch.id);
    return { m, a, b, batch, mineA: items.find((i) => i.callerId === a.id)!, mineB: items.find((i) => i.callerId === b.id)! };
  };

  it('shows a caller only their own contacts, with the outcomes from App settings', async () => {
    const { a, b, mineA, mineB, batch, m } = await setup();
    const seenA = (await a.c.get('/admin/drop/my').expect(200)).body;
    expect(seenA.items.map((i: Contact) => i.id)).toEqual([mineA.id]);
    expect(seenA.outcomes).toEqual(DEFAULT_OUTCOMES);
    expect((await b.c.get('/admin/drop/my').expect(200)).body.items.map((i: Contact) => i.id)).toEqual([mineB.id]);
    await callOn(a.c, mineA.id).expect(201);
    expect((await a.c.get('/admin/drop/my?status=todo').expect(200)).body.items).toEqual([]);
    expect((await a.c.get('/admin/drop/my?status=done').expect(200)).body.items.map((i: Contact) => i.id)).toEqual([mineA.id]);
    await close(m.c, batch.id).expect(200);
    expect((await a.c.get('/admin/drop/my').expect(200)).body.items).toEqual([]); // a closed batch is no longer work to do
  });

  it('needs an outcome from the list and a note; the screenshot is optional', async () => {
    const { a, mineA } = await setup();
    const url = `/admin/drop/contacts/${mineA.id}/call`;
    await a.c.post(url).send({ note: 'No outcome' }).expect(400);
    await a.c.post(url).send({ outcome: 'No answer' }).expect(400);
    await a.c.post(url).send({ outcome: 'No answer', note: '   ' }).expect(400);
    await callOn(a.c, mineA.id, 'Made up outcome', 'Not on the list').expect(400);
    expect(await t.db.dropCall.count({ where: { contactId: mineA.id } })).toBe(0);

    const plain = (await callOn(a.c, mineA.id, 'Will order', 'Said he will order on Friday').expect(201)).body;
    expect(plain.calls).toHaveLength(1);
    expect(plain.calls[0]).toMatchObject({ callerId: a.id, callerName: a.name, outcome: 'Will order', note: 'Said he will order on Friday', screenshot: null });
    const shot = (await a.c.post(url).field('outcome', 'Not interested').field('note', 'Prices too high').attach('image', PNG, 'chat.png').expect(201)).body;
    expect(shot.calls).toHaveLength(2);
    const file = shot.calls[1].screenshot as string;
    expect(file).toMatch(/^[a-f0-9-]+\.webp$/);
    expect((await t.db.dropCall.findUniqueOrThrow({ where: { id: shot.calls[1].id } })).screenshotKey).toBe(`public/drop/${file}`);

    await a.c.post(url).field('outcome', 'No answer').field('note', 'x').attach('image', Buffer.from('<svg onload=alert(1)>'), { filename: 'a.png', contentType: 'image/png' }).expect(400);
    expect(await t.db.dropCall.count({ where: { contactId: mineA.id } })).toBe(2);
    expect((await t.db.auditLog.findMany({ where: { action: 'drop.call', entityId: mineA.id } }))).toHaveLength(2);
  });

  it('serves a screenshot only to staff who build or call, never through /media', async () => {
    const { a, m, mineA } = await setup();
    const call = (await a.c.post(`/admin/drop/contacts/${mineA.id}/call`).field('outcome', 'No answer').field('note', 'x').attach('image', PNG, 'chat.png').expect(201)).body;
    const file = call.calls[0].screenshot as string;
    const got = await a.c.get(`/admin/drop/image/${file}`).expect(200).expect('content-type', 'image/webp');
    expect(got.body.length).toBeGreaterThan(10);
    await m.c.get(`/admin/drop/image/${file}`).expect(200);
    await t.client().get(`/admin/drop/image/${file}`).expect(401);
    await (await staff([P.PRODUCT_VIEW])).c.get(`/admin/drop/image/${file}`).expect(403);
    await t.client().get(`/media/drop/${file}`).expect(404);
    await a.c.get('/admin/drop/image/..%2Fx.webp').expect(404);
    await a.c.get('/admin/drop/image/ffffffff-ffff-ffff-ffff-ffffffffffff.webp').expect(404);
  });

  it('refuses a caller another caller\'s contact, a closed batch, and anyone without the permission', async () => {
    const { a, b, m, mineA, mineB, batch } = await setup();
    await callOn(b.c, mineA.id).expect(404); // not found, so ids do not leak
    await callOn(a.c, mineB.id).expect(404);
    await callOn(a.c, 'missing').expect(404);
    await callOn(m.c, mineA.id).expect(403);
    await t.client().post(`/admin/drop/contacts/${mineA.id}/call`).send({ outcome: 'No answer', note: 'x' }).expect(401);
    await m.c.get('/admin/drop/my').expect(403);
    await a.c.post('/admin/drop/batches').send({ days: 30, callerIds: [a.id] }).expect(403);
    await a.c.get('/admin/drop/batches').expect(403);
    await a.c.get(`/admin/drop/batches/${batch.id}`).expect(403);
    await a.c.get('/admin/drop/callers').expect(403);
    await a.c.post('/admin/drop/contacts/move').send({ contactIds: [mineA.id], callerId: b.id }).expect(403);
    await a.c.post(`/admin/drop/batches/${batch.id}/close`).expect(403);
    expect(await t.db.dropCall.count({ where: { contactId: { in: [mineA.id, mineB.id] } } })).toBe(0);
    await close(m.c, batch.id).expect(200);
    await callOn(a.c, mineA.id).expect(409);
  });

  it('reads the outcomes from App settings, so editing the list changes what can be recorded but not what was', async () => {
    const { a, mineA } = await setup();
    try {
      const before = (await callOn(a.c, mineA.id, 'No answer', 'First try').expect(201)).body;
      await setOutcomes(['Interested', 'Maybe later']);
      expect((await a.c.get('/admin/drop/my').expect(200)).body.outcomes).toEqual(['Interested', 'Maybe later']);
      await callOn(a.c, mineA.id, 'No answer', 'Old outcome').expect(400);
      const after = (await callOn(a.c, mineA.id, 'Interested', 'Second try').expect(201)).body;
      expect(after.calls.map((c: Call) => c.outcome)).toEqual([before.calls[0].outcome, 'Interested']);
    } finally { await setOutcomes(DEFAULT_OUTCOMES); }
  });
});

describe('drop: moving and closing', () => {
  it('moves Customers to another caller and keeps their call history, with the credit staying with who called', async () => {
    const m = await manager(); const [a, b, c] = [await caller(), await caller(), await caller()]; const w = await world();
    for (let i = 0; i < 4; i++) await customer(w, `m${i}`, [{ at: ago(100 + i) }]);
    const batch = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id, b.id] }).expect(201)).body;
    const items = await contactsOf(batch.id);
    const [x, y] = items.filter((i) => i.callerId === a.id) as [Contact, Contact];
    await callOn(a.c, x.id, 'Will order', 'Wants a discount').expect(201);

    const moved = (await m.c.post('/admin/drop/contacts/move').send({ contactIds: [x.id, y.id], callerId: c.id }).expect(200)).body;
    expect(moved).toEqual({ moved: 2 });
    expect((await a.c.get('/admin/drop/my').expect(200)).body.items).toEqual([]);
    const theirs = (await c.c.get('/admin/drop/my').expect(200)).body.items as Contact[];
    expect(theirs.map((i) => i.id).sort()).toEqual([x.id, y.id].sort());
    const kept = theirs.find((i) => i.id === x.id)!;
    expect(kept.callerId).toBe(c.id);
    expect(kept.calls.map((k) => [k.callerId, k.outcome, k.note])).toEqual([[a.id, 'Will order', 'Wants a discount']]);
    expect((await callOn(c.c, x.id, 'No answer', 'Second call').expect(201)).body.calls.map((k: Call) => k.callerId)).toEqual([a.id, c.id]);
    expect((await m.c.post('/admin/drop/contacts/move').send({ contactIds: [x.id], callerId: c.id }).expect(200)).body).toEqual({ moved: 0 });

    await place(x.customerId, new Date(), '800.00');
    const after = (await m.c.get(`/admin/drop/batches/${batch.id}`).expect(200)).body;
    const row = (id: string) => after.perCaller.find((r: Row) => r.callerId === id) as Row;
    expect(row(a.id)).toMatchObject({ assigned: 0, contacted: 0, calls: 1, newOrders: 1, amountRecovered: '800.00' }); // credit stays with the first call
    expect(row(c.id)).toMatchObject({ assigned: 2, contacted: 1, calls: 1, newOrders: 0, amountRecovered: '0.00' });
    expect(after.totals).toMatchObject({ contacts: 4, contacted: 1, newOrders: 1, amountRecovered: '800.00' });

    await m.c.post('/admin/drop/contacts/move').send({ contactIds: [x.id], callerId: m.id }).expect(400); // a Manager is not a caller
    await m.c.post('/admin/drop/contacts/move').send({ contactIds: [x.id, 'missing'], callerId: b.id }).expect(404);
    await m.c.post('/admin/drop/contacts/move').send({ contactIds: [], callerId: b.id }).expect(400);
    expect((await contactsOf(batch.id)).find((i) => i.id === x.id)!.callerId).toBe(c.id);

    await close(m.c, batch.id).expect(200);
    await m.c.post('/admin/drop/contacts/move').send({ contactIds: [x.id], callerId: b.id }).expect(409);
    const closed = (await contactsOf(batch.id)).find((i) => i.id === x.id)!;
    expect(closed).toMatchObject({ open: false, calls: expect.arrayContaining([expect.objectContaining({ note: 'Wants a discount' })]) }); // history is still readable
    expect((await t.db.auditLog.findMany({ where: { actorId: m.id }, orderBy: { createdAt: 'asc' } })).map((l) => l.action)).toEqual(['drop.build', 'drop.move', 'drop.close']);
  });
});

describe('drop: Recovered credit and batch totals', () => {
  /** 2 November 2026, 02:00 in Bangladesh (UTC+6); the first Bangladesh calendar day of the window. */
  const CALLED = new Date('2026-11-01T20:00:00Z');

  it('counts the first order within 15 Bangladesh days after the call, for the caller, and nothing later', async () => {
    const m = await manager(); const a = await caller(); const w = await world();
    const old = [{ at: ago(100) }];
    const made = {
      in15: await customer(w, 'in15', old), out16: await customer(w, 'out16', old), first: await customer(w, 'first', old), before: await customer(w, 'before', old),
      cancelled: await customer(w, 'cancelled', old), uncalled: await customer(w, 'uncalled', old),
    };
    const batch = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id] }).expect(201)).body;
    const items = await contactsOf(batch.id);
    for (const i of items.filter((x) => x.customerName !== 'uncalled')) await callOn(a.c, i.id, 'Will order', `Called ${i.customerName}`).expect(201);
    await t.db.dropCall.updateMany({ where: { contact: { batchId: batch.id } }, data: { calledAt: CALLED } });

    // 17 November 23:59 in Bangladesh is day 15: in, although the UTC dates are 16 days apart. One minute later is day 16: out.
    await place(made.in15.id, new Date('2026-11-17T17:59:00Z'), '700.00');
    await place(made.out16.id, new Date('2026-11-17T18:00:00Z'), '650.00');
    await place(made.first.id, new Date('2026-11-05T10:00:00Z'), '500.00');
    await place(made.first.id, new Date('2026-11-06T10:00:00Z'), '900.00'); // a later order does not count
    await place(made.before.id, new Date('2026-11-01T19:00:00Z'), '400.00'); // placed before the call
    await place(made.cancelled.id, new Date('2026-11-03T10:00:00Z'), '300.00', 'CANCELLED'); // brought in nothing
    await place(made.cancelled.id, new Date('2026-11-05T10:00:00Z'), '450.00');
    await place(made.uncalled.id, new Date('2026-11-05T10:00:00Z'), '999.00'); // never called, so nobody's credit

    const by = Object.fromEntries((await contactsOf(batch.id)).map((i) => [i.customerName, i]));
    expect(by.in15!.recovered).toMatchObject({ amount: '700.00', callerId: a.id });
    expect(by.out16!.recovered).toBeNull();
    expect(by.first!.recovered).toMatchObject({ amount: '500.00', callerId: a.id });
    expect(by.before!.recovered).toBeNull();
    expect(by.cancelled!.recovered).toMatchObject({ amount: '450.00', callerId: a.id });
    expect(by.uncalled!.recovered).toBeNull();
  });

  it('shows batch totals, in the list, in the batch and per caller, that match the contacts', async () => {
    const m = await manager(); const a = await caller(); const b = await caller(); const w = await world();
    const users = [];
    for (let i = 0; i < 6; i++) users.push(await customer(w, `t${i}`, [{ at: ago(100 + i) }]));
    const batch = (await build(m.c, { policeStationId: w.station.id, callerIds: [a.id, b.id] }).expect(201)).body;
    const items = await contactsOf(batch.id);
    expect(batch.totals).toMatchObject({ contacts: 6, contacted: 0, contactedPct: 0, calls: 0, newOrders: 0, amountRecovered: '0.00' });

    const called = items.slice(0, 4);
    for (const i of called) await callOn(items.find((x) => x.id === i.id)!.callerId === a.id ? a.c : b.c, i.id).expect(201);
    await t.db.dropCall.updateMany({ where: { contact: { batchId: batch.id } }, data: { calledAt: new Date(Date.now() - 3 * 86_400_000) } });
    const amounts = ['1200.50', '799.25', '300.00'];
    for (const [n, i] of called.slice(0, 3).entries()) await place(i.customerId, new Date(Date.now() - 86_400_000), amounts[n]);
    await place(items[5]!.customerId, new Date(), '5000.00'); // ordered, but was never called

    const fresh = await contactsOf(batch.id);
    const mine = {
      contacts: fresh.length,
      contacted: fresh.filter((i) => i.calls.length).length,
      newOrders: fresh.filter((i) => i.recovered).length,
      minor: fresh.reduce((n, i) => n + (i.recovered ? toMinor(i.recovered.amount) : 0), 0),
    };
    expect(mine).toEqual({ contacts: 6, contacted: 4, newOrders: 3, minor: toMinor('2299.75') });

    const shown = (await m.c.get(`/admin/drop/batches/${batch.id}`).expect(200)).body as { totals: Totals; perCaller: Row[] };
    expect(shown.totals).toMatchObject({ contacts: 6, contacted: 4, contactedPct: 66.7, calls: 4, newOrders: 3, amountRecovered: '2299.75' });
    const rows = shown.perCaller;
    expect(rows.reduce((n, r) => n + r.assigned, 0)).toBe(mine.contacts);
    expect(rows.reduce((n, r) => n + r.contacted, 0)).toBe(mine.contacted);
    expect(rows.reduce((n, r) => n + r.newOrders, 0)).toBe(mine.newOrders);
    expect(rows.reduce((n, r) => n + toMinor(r.amountRecovered), 0)).toBe(mine.minor);
    for (const r of rows) {
      const own = fresh.filter((i) => i.callerId === r.callerId);
      expect(r).toMatchObject({
        assigned: own.length, contacted: own.filter((i) => i.calls.length).length, calls: own.reduce((n, i) => n + i.calls.length, 0),
        newOrders: own.filter((i) => i.recovered).length, amountRecovered: (own.reduce((n, i) => n + (i.recovered ? toMinor(i.recovered.amount) : 0), 0) / 100).toFixed(2),
      });
    }
    const listed = (await m.c.get('/admin/drop/batches?status=OPEN').expect(200)).body.items.find((x: { id: string }) => x.id === batch.id);
    expect(listed.totals).toEqual(shown.totals);
    expect((await a.c.get('/admin/drop/my').expect(200)).body.summary.contacts).toBe(rows.find((r) => r.callerId === a.id)!.assigned);
    await m.c.get('/admin/drop/batches/missing').expect(404);
    await close(m.c, batch.id).expect(200);
    expect((await m.c.get(`/admin/drop/batches/${batch.id}`).expect(200)).body).toMatchObject({ status: 'CLOSED', totals: shown.totals }); // closing keeps the numbers
  });
});
