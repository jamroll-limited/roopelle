import type { Paginated, ReturnDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { Prisma } from '../src/generated/prisma/client.js';
import type { Order } from '../src/generated/prisma/client.js';
import { SOLD_ORDERS } from '../src/modules/reports/sold.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const DEFAULT_REASONS = ['Customer refused at the door', 'Customer not reachable', 'Wrong or damaged product', 'Ordered by mistake', 'Delivery took too long', 'Other'];
const HEAD = 'Received,Order,Delivery date,Delivery partner,Product,Variant,SKU,Qty,Unit price,Amount,Fit,Unfit,Missing,Late,Reason,Note';

interface Staff { id: string; c: TestClient }
interface Man extends Staff { partner: { id: string; name: string } }
const staff = async (roles: string[]): Promise<Staff> => {
  const email = `${uniq('rr')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return { id, c };
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('OC '), phone: '01811111111', employeeId: u.id }).expect(201)).body as { id: string; name: string };
  return { ...u, partner };
};
const stocked = async (s: { id: string }, quantity = 30) => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 0 })).expect(201)).body as { id: string; name: string; variants: { id: string }[] };
  const variantId = p.variants[0].id;
  await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [{ variantId, quantity, unitCost: '25', batchCode: uniq('B') }] }).expect(201);
  return { productId: p.id, variantId, name: p.name };
};
const buyer = async () => {
  const c = t.client(); const email = `${uniq('buyer')}@test.local`;
  await t.register(c, { name: 'Buyer One', email, password });
  return { c, id: (await t.db.user.findUniqueOrThrow({ where: { email } })).id };
};
/** The Customer counts the admin sees. */
const customer = async (id: string) => {
  const b = (await admin.get(`/admin/customers/${id}`).expect(200)).body;
  return { delivered: b.deliveredCount as number, returned: b.returnedCount as number, spent: Math.round(Number(b.totalSpent) * 100) };
};

/** A Confirmed, Packed COD order scanned into a Handover `m` accepted: Handed over. Guest unless `as` is a signed-in Customer. */
const handedOver = async (m: Man, lines: [string, number][], as?: TestClient): Promise<Order> => {
  const c = as ?? t.client();
  for (const [variantId, quantity] of lines) await c.post('/cart/items').send({ variantId, quantity }).expect(201);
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
const items = (o: Order) => t.db.orderItem.findMany({ where: { orderId: o.id }, orderBy: { id: 'asc' } });
const returned = (m: Man, o: Order) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'RETURNED', cashCollected: '0' }).expect(200);
const deliver = (m: Man, o: Order) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'DELIVERED', cashCollected: String(o.grandTotal) }).expect(200);
const intake = (c: TestClient, o: Order, lines: { orderItemId: string; quantity: number }[], extra: Record<string, unknown> = { reason: 'Other' }) => c.post(`/admin/orders/${o.id}/returns`).send({ lines, ...extra });
const check = (c: TestClient, r: ReturnDTO, lines: { fit: number; unfit: number; reason?: string }[]) => c.post(`/admin/returns/${r.id}/check`).send({ lines: r.lines.map((l, n) => ({ lineId: l.id, ...lines[n] })) });
const setLate = (value: boolean) => admin.put('/admin/settings/returns.late').send({ value }).expect(200);
const setReasons = (value: string[]) => admin.put('/admin/settings/returns.reasons').send({ value }).expect(200);
/** The value, in minor units, the Sold report takes off this order for its late Returns: the SQL every report shares. */
const reportLate = async (orderId: string) => Number((await t.db.$queryRaw<{ late: bigint | null }[]>(Prisma.sql`WITH x AS (${SOLD_ORDERS}) SELECT late FROM x WHERE id = ${orderId}`))[0].late ?? 0);

/** A registered Customer's Delivered order of `qty` units at 1000 each, with `discount` taken off the order. */
const deliveredTo = async (m: Man, v: { variantId: string }, qty: number, discount?: string) => {
  const b = await buyer(); const o = await handedOver(m, [[v.variantId, qty]], b.c);
  if (discount) await t.db.order.update({ where: { id: o.id }, data: { discountTotal: discount } });
  await deliver(m, o);
  return { b, o, line: (await items(o))[0] };
};

afterAll(async () => {
  await setLate(false); await setReasons(DEFAULT_REASONS);
  await t.db.partnerLedgerEntry.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.missingGoods.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'OC ' } } });
  await t.app.close();
});

// ---------------------------------------------------------------- list filters and the CSV

const s = (await admin.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201)).body as { id: string }; const m1 = await man(); const m2 = await man();
const v1 = await stocked(s); const v2 = await stocked(s);
await setLate(true);
/** r1: Partner 1, both products, waiting. r2: Partner 2, product 2, checked. r3: Partner 1, product 1, a late Return on a Delivered order, waiting. */
const o1 = await handedOver(m1, [[v1.variantId, 2], [v2.variantId, 1]]); await returned(m1, o1);
const l1 = await items(o1);
const r1 = (await intake(admin, o1, l1.map((l) => ({ orderItemId: l.id, quantity: 1 })), { reason: 'Customer refused at the door' }).expect(200)).body as ReturnDTO;
const o2 = await handedOver(m2, [[v2.variantId, 1]]); await returned(m2, o2);
const r2 = (await intake(admin, o2, [{ orderItemId: (await items(o2))[0].id, quantity: 1 }], { reason: 'Wrong or damaged product' }).expect(200)).body as ReturnDTO;
await check(admin, r2, [{ fit: 1, unfit: 0 }]).expect(200);
const o3 = await handedOver(m1, [[v1.variantId, 3]]); await deliver(m1, o3);
const r3 = (await intake(admin, o3, [{ orderItemId: (await items(o3))[0].id, quantity: 1 }], { reason: 'Customer not reachable', note: 'Left at the gate' }).expect(200)).body as ReturnDTO;
await setLate(false);

const ids = async (q: string) => ((await admin.get(`/admin/returns?perPage=100&${q}`).expect(200)).body as Paginated<ReturnDTO>).items.map((r) => r.id).sort();
const want = (...r: ReturnDTO[]) => r.map((x) => x.id).sort();

describe('Returns list filters', () => {
  it('filters by Delivery partner, the one who carried the order', async () => {
    expect(await ids(`partnerId=${m1.partner.id}`)).toEqual(want(r1, r3));
    expect(await ids(`partnerId=${m2.partner.id}`)).toEqual(want(r2));
    expect(await ids('partnerId=nobody')).toEqual([]);
  });

  it('filters by product and by variant, on any line of the Return', async () => {
    expect(await ids(`productId=${v1.productId}`)).toEqual(want(r1, r3));
    expect(await ids(`productId=${v2.productId}`)).toEqual(want(r1, r2));
    expect(await ids(`variantId=${v2.variantId}`)).toEqual(want(r1, r2));
    expect(await ids(`variantId=${v1.variantId}&partnerId=${m2.partner.id}`)).toEqual([]);
  });

  it('filters by late, and ignores a value that is neither true nor false', async () => {
    expect(await ids(`partnerId=${m1.partner.id}&late=true`)).toEqual(want(r3));
    expect(await ids(`partnerId=${m1.partner.id}&late=false`)).toEqual(want(r1));
    expect(await ids(`partnerId=${m1.partner.id}&late=maybe`)).toEqual(want(r1, r3));
    expect(r3.late).toBe(true);
  });

  it('filters by status: OPEN, CHECKED, ALL, and every status when it is left out or unknown', async () => {
    const q = `productId=${v2.productId}`;
    expect(await ids(`${q}&status=OPEN`)).toEqual(want(r1));
    expect(await ids(`${q}&status=CHECKED`)).toEqual(want(r2));
    expect(await ids(`${q}&status=ALL`)).toEqual(want(r1, r2));
    expect(await ids(q)).toEqual(want(r1, r2));
    expect(await ids(`${q}&status=BOGUS`)).toEqual(want(r1, r2));
  });

  it('combines filters, and reports the total of the whole match', async () => {
    const res = (await admin.get(`/admin/returns?perPage=1&partnerId=${m1.partner.id}&productId=${v1.productId}&late=true&status=OPEN`).expect(200)).body as Paginated<ReturnDTO>;
    expect(res.items.map((r) => r.id)).toEqual(want(r3));
    expect((await admin.get(`/admin/returns?perPage=1&partnerId=${m1.partner.id}`).expect(200)).body).toMatchObject({ total: 2, totalPages: 2 });
  });

  it('filters by the day the Return was received, as a Bangladesh day, both ends included', async () => {
    const at = (iso: string) => t.db.return.update({ where: { id: r2.id }, data: { createdAt: new Date(iso) } });
    const q = (from?: string, to?: string) => ids(`partnerId=${m2.partner.id}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`);
    try {
      await at('2021-03-09T18:00:00Z'); // 10 March 00:00 in Dhaka, still 9 March in UTC
      expect(await q('2021-03-10', '2021-03-10')).toEqual(want(r2));
      expect(await q(undefined, '2021-03-09')).toEqual([]);
      await at('2021-03-10T17:59:59Z'); // 10 March 23:59:59 in Dhaka
      expect(await q('2021-03-10', '2021-03-10')).toEqual(want(r2));
      expect(await q('2021-03-11')).toEqual([]);
      await at('2021-03-10T18:00:00Z'); // 11 March 00:00 in Dhaka
      expect(await q('2021-03-10', '2021-03-10')).toEqual([]);
      expect(await q('2021-03-11', '2021-03-11')).toEqual(want(r2));
      expect(await q('2021-03-01')).toEqual(want(r2));
      expect(await q(undefined, '2021-03-31')).toEqual(want(r2));
      expect(await q('not-a-day')).toEqual(want(r2)); // ignored, like any value it cannot read
    } finally { await at(new Date().toISOString()); }
  });

  it('shows the reason, and null on a Return received before reasons existed', async () => {
    const list = (await admin.get(`/admin/returns?perPage=100&partnerId=${m1.partner.id}`).expect(200)).body as Paginated<ReturnDTO>;
    expect(list.items.map((r) => [r.id, r.reason]).sort()).toEqual([[r1.id, 'Customer refused at the door'], [r3.id, 'Customer not reachable']].sort());
    expect((await admin.get(`/admin/returns/${r2.id}`).expect(200)).body).toMatchObject({ reason: 'Wrong or damaged product' });
    await t.db.return.update({ where: { id: r2.id }, data: { reason: null } });
    try { expect((await admin.get(`/admin/returns/${r2.id}`).expect(200)).body).toMatchObject({ reason: null }); }
    finally { await t.db.return.update({ where: { id: r2.id }, data: { reason: 'Wrong or damaged product' } }); }
  });

  it('lists Delivery partners for the filter, and needs the check permission', async () => {
    expect(((await admin.get('/admin/returns/partners').expect(200)).body as { id: string }[]).map((p) => p.id)).toEqual(expect.arrayContaining([m1.partner.id, m2.partner.id]));
    const team = await staff(['ORDER_TEAM']);
    await team.c.get('/admin/returns/partners').expect(403);
    await team.c.get('/admin/returns').expect(403);
  });
});

describe('Returns CSV', () => {
  const rows = (text: string) => text.replace(/^\ufeff/, '').trim().split('\r\n').map((r) => r.split(','));

  it('has the header, one row per Return line with the Customer-charged amount, and is audited and sent as a download', async () => {
    const before = await t.db.auditLog.count({ where: { action: 'return.export' } });
    const res = await admin.get(`/admin/returns/export.csv?partnerId=${m1.partner.id}`).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="returns-start-to-today.csv"');
    const all = rows(res.text);
    expect(all[0].join(',')).toBe(HEAD);
    expect(all).toHaveLength(1 + 3); // r1 has two lines, r3 one
    const item3 = (await items(o3))[0]; const row3 = all.find((r) => r[1] === `RP-${o3.number}`)!;
    const placed3 = await t.db.return.findUniqueOrThrow({ where: { id: r3.id } });
    expect(row3).toEqual([
      placed3.createdAt.toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }), `RP-${o3.number}`, o3.deliveryDate?.toISOString().slice(0, 10) ?? '', m1.partner.name, item3.productName, item3.variantName ?? '', item3.sku ?? '',
      '1', '1000.00', '1000.00', '', '', '', 'Yes', 'Customer not reachable', 'Left at the gate',
    ]);
    expect(row3[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const lines1 = all.filter((r) => r[1] === `RP-${o1.number}`);
    expect(lines1.map((r) => [r[4], r[7], r[9], r[13], r[14], r[15]]).sort()).toEqual(l1.map((l) => [l.productName, '1', '1000.00', 'No', 'Customer refused at the door', '']).sort());
    expect(await t.db.auditLog.count({ where: { action: 'return.export' } })).toBe(before + 1);
    const log = await t.db.auditLog.findFirstOrThrow({ where: { action: 'return.export' }, orderBy: { createdAt: 'desc' } });
    expect(log.after).toMatchObject({ partnerId: m1.partner.id, rows: 3 });
  });

  it('takes the same filters as the list and shows what the check found; a Return without a reason leaves it empty', async () => {
    const all = rows((await admin.get(`/admin/returns/export.csv?partnerId=${m2.partner.id}&status=CHECKED&from=2000-01-01&to=2099-12-31`).expect(200)).text);
    expect(all).toHaveLength(2);
    expect(all[1].slice(1, 2)).toEqual([`RP-${o2.number}`]);
    expect(all[1].slice(7, 15)).toEqual(['1', '1000.00', '1000.00', '1', '0', '0', 'No', 'Wrong or damaged product']);
    expect(rows((await admin.get(`/admin/returns/export.csv?partnerId=${m2.partner.id}&status=OPEN`).expect(200)).text)).toHaveLength(1); // header only
    expect((await admin.get('/admin/returns/export.csv?from=2000-01-01&to=2000-01-02').expect(200)).headers['content-disposition']).toBe('attachment; filename="returns-2000-01-01-to-2000-01-02.csv"');
    await t.db.return.update({ where: { id: r2.id }, data: { reason: null } });
    try { expect(rows((await admin.get(`/admin/returns/export.csv?partnerId=${m2.partner.id}`).expect(200)).text)[1][14]).toBe(''); }
    finally { await t.db.return.update({ where: { id: r2.id }, data: { reason: 'Wrong or damaged product' } }); }
  });

  it('is for return.check only', async () => {
    for (const roles of [['ORDER_TEAM'], ['ACCOUNTS']]) await (await staff(roles)).c.get('/admin/returns/export.csv').expect(403);
    await m1.c.get('/admin/returns/export.csv').expect(403);
    await (await staff(['STORE'])).c.get('/admin/returns/export.csv').expect(200);
    await t.client().get('/admin/returns/export.csv').expect(401);
  });
});

// ---------------------------------------------------------------- reasons

describe('Return reasons', () => {
  const lineOf = async (m: Man, v: { variantId: string }) => { const o = await handedOver(m, [[v.variantId, 2]]); await returned(m, o); return { o, line: (await items(o))[0] }; };

  it('offers the default list, to anyone who can receive or check a Return and nobody else', async () => {
    expect((await admin.get('/admin/returns/reasons').expect(200)).body).toEqual({ reasons: DEFAULT_REASONS });
    await m1.c.get('/admin/returns/reasons').expect(200);
    await (await staff(['STORE'])).c.get('/admin/returns/reasons').expect(200);
    await (await staff(['ACCOUNTS'])).c.get('/admin/returns/reasons').expect(403);
  });

  it('requires a reason that is in the list, and keeps it with the Return, the order log and the audit entry', async () => {
    const { o, line } = await lineOf(m1, v1); const lines = [{ orderItemId: line.id, quantity: 1 }];
    for (const body of [{ lines }, { lines, reason: '' }, { lines, reason: '   ' }, { lines, reason: 'Because' }, { lines, reason: 'other' }]) {
      const res = await admin.post(`/admin/orders/${o.id}/returns`).send(body).expect(400);
      expect(res.body.errors.map((e: { path: string }) => e.path)).toEqual(['reason']);
    }
    expect(await t.db.return.count({ where: { orderId: o.id } })).toBe(0);
    const ret = (await intake(admin, o, lines, { reason: 'Ordered by mistake', note: 'Rang twice' }).expect(200)).body as ReturnDTO;
    expect(ret).toMatchObject({ reason: 'Ordered by mistake', note: 'Rang twice' });
    expect((await t.db.return.findUniqueOrThrow({ where: { id: ret.id } })).reason).toBe('Ordered by mistake');
    const log = await t.db.orderLog.findFirstOrThrow({ where: { orderId: o.id, field: 'return', toValue: 'received' } });
    expect(log.note).toContain('Reason: Ordered by mistake');
    expect((await t.db.auditLog.findFirstOrThrow({ where: { action: 'return.receive', entityId: ret.id } })).after).toMatchObject({ reason: 'Ordered by mistake' });
    expect(((await admin.get(`/admin/orders/${o.id}/returns`).expect(200)).body.returns as ReturnDTO[])[0].reason).toBe('Ordered by mistake');
  });

  it('accepts what the edited list says, and no longer what it dropped', async () => {
    const { o, line } = await lineOf(m1, v2); const lines = [{ orderItemId: line.id, quantity: 1 }];
    try {
      await setReasons(['Lost in transit', 'Other']);
      expect((await admin.get('/admin/returns/reasons').expect(200)).body).toEqual({ reasons: ['Lost in transit', 'Other'] });
      await intake(admin, o, lines, { reason: 'Customer refused at the door' }).expect(400);
      await intake(admin, o, lines, { reason: 'Lost in transit' }).expect(200);
    } finally { await setReasons(DEFAULT_REASONS); }
    expect((await admin.get('/admin/returns/reasons').expect(200)).body.reasons).toEqual(DEFAULT_REASONS);
  });

  it('an empty list takes no Return, and a setting that is not a list reads as empty', async () => {
    const { o, line } = await lineOf(m2, v2); const lines = [{ orderItemId: line.id, quantity: 1 }];
    try {
      await setReasons([]);
      await intake(admin, o, lines, { reason: 'Other' }).expect(400);
      await admin.put('/admin/settings/returns.reasons').send({ value: 'Other' }).expect(200);
      expect((await admin.get('/admin/returns/reasons').expect(200)).body).toEqual({ reasons: [] });
    } finally { await setReasons(DEFAULT_REASONS); }
    await intake(admin, o, lines).expect(200);
  });
});

// ---------------------------------------------------------------- Customer counts of a late Return

describe('A late Return changes the Customer counts when it is checked', () => {
  it('lowers Total spent by exactly the late value the Sold report takes off, and leaves the counts when the Customer keeps some', async () => {
    await setLate(true);
    try {
      const { b, o, line } = await deliveredTo(m1, v1, 3, '300'); // 3 x 1000 less 300: 900 a unit
      const before = await customer(b.id);
      expect(before).toMatchObject({ delivered: 1, returned: 0 });
      const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
      expect(await customer(b.id)).toEqual(before); // received, not checked: nothing moves yet
      await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200);
      const after = await customer(b.id);
      const late = await reportLate(o.id);
      expect(late).toBe(90_000);
      expect(before.spent - after.spent).toBe(late);
      expect(after).toMatchObject({ delivered: 1, returned: 0 });
      expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('DELIVERED');
    } finally { await setLate(false); }
  });

  it('counts once: a second check, even a simultaneous one, is a 409 and moves nothing', async () => {
    await setLate(true);
    try {
      const { b, o, line } = await deliveredTo(m1, v1, 2);
      const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 2 }]).expect(200)).body as ReturnDTO;
      const before = await customer(b.id); const store = await staff(['STORE']);
      const res = await Promise.all([check(admin, ret, [{ fit: 2, unfit: 0 }]), check(store.c, ret, [{ fit: 2, unfit: 0 }])]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      const after = await customer(b.id);
      expect(after).toEqual({ delivered: 0, returned: 1, spent: before.spent - (await reportLate(o.id)) });
      await check(admin, ret, [{ fit: 2, unfit: 0 }]).expect(409);
      await check(store.c, ret, [{ fit: 2, unfit: 0 }]).expect(409);
      expect(await customer(b.id)).toEqual(after);
    } finally { await setLate(false); }
  });

  it('turns the Delivered count into a Returned one when nothing is kept, in the check that returns the last unit', async () => {
    await setLate(true);
    try {
      const { b, o, line } = await deliveredTo(m1, v2, 3);
      const start = await customer(b.id);
      const first = (await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
      await check(admin, first, [{ fit: 1, unfit: 0 }]).expect(200);
      const mid = await customer(b.id);
      expect(mid).toMatchObject({ delivered: 1, returned: 0 });
      expect(start.spent - mid.spent).toBe(await reportLate(o.id)); // one Return: the report's figure
      const second = (await intake(admin, o, [{ orderItemId: line.id, quantity: 2 }]).expect(200)).body as ReturnDTO;
      expect(await customer(b.id)).toEqual(mid);
      const list = async () => (await admin.get(`/admin/orders?customer=${b.id}`).expect(200)).body.items[0].success;
      expect(await list()).toMatchObject({ total: 1, delivered: 1, rate: 100, last: [true] });
      await check(admin, second, [{ fit: 1, unfit: 1, reason: 'Seal broken' }]).expect(200);
      const end = await customer(b.id);
      expect(end).toMatchObject({ delivered: 0, returned: 1 });
      expect(await list()).toMatchObject({ total: 1, delivered: 0, rate: 0, last: [false] });
      expect((await admin.get(`/admin/orders/${o.id}/customer`).expect(200)).body).toMatchObject({ delivered: 0, returned: 1, success: { rate: 0, last: [false] } });
      expect(start.spent - end.spent).toBe(await reportLate(o.id)); // the steps add up to the report's figure for the order
      expect(start.spent - end.spent).toBe(3 * 100_000);
    } finally { await setLate(false); }
  });

  it('counts only what came back: a Return that is short brings the missing units back into what the Customer kept', async () => {
    await setLate(true);
    try {
      const { b, o, line } = await deliveredTo(m1, v1, 3);
      const before = await customer(b.id);
      const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 3 }]).expect(200)).body as ReturnDTO;
      await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200); // 2 missing: the Customer still has them
      const after = await customer(b.id);
      expect(before.spent - after.spent).toBe(100_000);
      expect(before.spent - after.spent).toBe(await reportLate(o.id));
      expect(after).toMatchObject({ delivered: 1, returned: 0 });
      expect((await items(o))[0].keptQuantity).toBe(2);
    } finally { await setLate(false); }
  });

  it('keeps the Delivered count of a Partial delivery that still keeps something, and leaves a plain Return alone', async () => {
    const b = await buyer(); const o = await handedOver(m2, [[v1.variantId, 2]], b.c); const [line] = await items(o);
    await m2.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: line.id, keptQuantity: 1 }] }).expect(200);
    const before = await customer(b.id);
    expect(before).toMatchObject({ delivered: 1, returned: 0 });
    const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
    expect(ret.late).toBe(false);
    await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200);
    expect(await customer(b.id)).toEqual(before);
    expect(await reportLate(o.id)).toBe(0);
  });

  it('leaves the counts of a Returned order alone when its Return is checked', async () => {
    const b = await buyer(); const o = await handedOver(m2, [[v2.variantId, 2]], b.c); await returned(m2, o);
    const before = await customer(b.id);
    expect(before).toMatchObject({ delivered: 0, returned: 1 });
    const [line] = await items(o);
    const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 2 }]).expect(200)).body as ReturnDTO;
    await check(admin, ret, [{ fit: 2, unfit: 0 }]).expect(200);
    expect(await customer(b.id)).toEqual(before);
  });

  it('skips an order that has no Customer user', async () => {
    await setLate(true);
    try {
      const { b, o, line } = await deliveredTo(m2, v1, 1);
      await t.db.order.update({ where: { id: o.id }, data: { userId: null } });
      const before = await customer(b.id);
      const ret = (await intake(admin, o, [{ orderItemId: line.id, quantity: 1 }]).expect(200)).body as ReturnDTO;
      await check(admin, ret, [{ fit: 1, unfit: 0 }]).expect(200);
      expect((await t.db.return.findUniqueOrThrow({ where: { id: ret.id } })).status).toBe('CHECKED');
      expect(await customer(b.id)).toEqual(before);
    } finally { await setLate(false); }
  });
});
