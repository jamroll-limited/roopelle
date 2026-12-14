import { fromMinor, toMinor, type AreaReportDTO, type AreaRowDTO, type HandoverReportDTO, type MerchandiseReportDTO, type ReturnDTO, type SummaryReportDTO, type UnfitItemDTO } from '@roopelle/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const mirpur = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const reason = ((await admin.get('/admin/adjustments/reasons').expect(200)).body as string[])[0];
const at = (dhaka: string) => new Date(`${dhaka}:00+06:00`);

// The chosen days are 10 to 19 March 2021, so the days right before are 28 February to 9 March. Nothing else in the test database is dated then.
const from = '2021-03-10'; const to = '2021-03-19'; const previousFrom = '2021-02-28'; const previousTo = '2021-03-09';

interface Staff { id: string; c: TestClient }
interface Man extends Staff { partner: { id: string } }
const staff = async (roles: string[]): Promise<Staff> => {
  const email = `${uniq('rp')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return { id, c };
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('RP29 '), phone: '01811111111', employeeId: u.id }).expect(201)).body as { id: string };
  return { ...u, partner };
};
const supplier = async () => (await admin.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201)).body as { id: string };

/** A product with one Batch of 100 units at 25.00 bought on 12 March 2021 (inside the chosen days). */
const stocked = async (s: { id: string }, brandId?: string) => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 0 })).expect(201)).body as { id: string; variants: { id: string }[] };
  const variantId = p.variants[0].id;
  const r = (await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: '2021-03-12', lines: [{ variantId, quantity: 100, unitCost: '25', batchCode: uniq('B') }] }).expect(201)).body as { lines: { batchId: string }[] };
  if (brandId) await t.db.product.update({ where: { id: p.id }, data: { brandId } });
  return { variantId, batchId: r.lines[0].batchId };
};

const packed = async (lines: { variantId: string; quantity: number }[], phone: string, discount?: string): Promise<Order> => {
  const c = t.client();
  for (const line of lines) await c.post('/cart/items').send(line).expect(201);
  const method = (await c.put('/cart/shipping').send({ policeStationId: mirpur.id }).expect(200)).body.selectedShippingMethodId;
  const r = await c.post('/checkout').send({ email: `c${phone}@test.local`, phone, shippingAddress: { ...address, phone, policeStationId: mirpur.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const { id } = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  await admin.post(`/admin/orders/${id}/confirm`).send({ discount }).expect(200);
  await admin.post('/admin/orders/print').send({ ids: [id] }).expect(200);
  return t.db.order.findUniqueOrThrow({ where: { id } });
};
const scan = async (m: Man, orders: Order[]): Promise<string> => {
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: tomorrow() }).expect(201)).body;
  for (const o of orders) await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(o.invoiceNumber) }).expect(200);
  return h.id;
};
const accept = (m: Man, id: string, flagged: { orderId: string }[] = []) => m.c.post(`/admin/me/handovers/${id}/accept`).send({ flagged }).expect(200);
const handedOver = async (m: Man, variantId: string, quantity: number, phone: string): Promise<Order> => {
  const o = await packed([{ variantId, quantity }], phone);
  await accept(m, await scan(m, [o]));
  return t.db.order.findUniqueOrThrow({ where: { id: o.id } });
};
const items = (o: Order) => t.db.orderItem.findMany({ where: { orderId: o.id }, orderBy: { id: 'asc' } });
const intake = (o: Order, orderItemId: string, quantity: number) => admin.post(`/admin/orders/${o.id}/returns`).send({ lines: [{ orderItemId, quantity }], reason: 'Other' });
const check = (r: ReturnDTO, line: { fit: number; unfit: number; reason?: string }) => admin.post(`/admin/returns/${r.id}/check`).send({ lines: [{ lineId: r.lines[0].id, ...line }] });
const setLate = (value: boolean) => admin.put('/admin/settings/returns.late').send({ value }).expect(200);

/** One order per row. `at` is when it was delivered (Bangladesh time), `placed` when the Customer ordered. */
interface Spec { k: string; product: 'A' | 'B'; qty: number; station: 'ta1' | 'ta2' | 'tb' | 'tc' | null; phone: string; placed: string; at: string; outcome: 'DELIVERED' | 'PARTIAL_DELIVERY' | 'RETURNED'; kept?: number; late?: boolean; history?: boolean }
const SPECS: Spec[] = [
  { k: 'o1', product: 'A', qty: 2, station: 'ta1', phone: '01710000001', placed: '2021-03-10T00:10', at: '2021-03-10T00:30', outcome: 'DELIVERED' }, // first minute of the first day, which is still 9 March in UTC
  { k: 'o2', product: 'A', qty: 1, station: 'ta1', phone: '01710000001', placed: '2021-03-19T20:00', at: '2021-03-19T23:59', outcome: 'DELIVERED' }, // last minute of the last day
  { k: 'o3', product: 'A', qty: 1, station: 'ta2', phone: '01710000002', placed: '2021-03-20T00:00', at: '2021-03-20T00:00', outcome: 'DELIVERED' }, // midnight after the last day: in neither period
  { k: 'o4', product: 'A', qty: 1, station: 'ta2', phone: '01710000003', placed: '2021-03-05T10:00', at: '2021-03-09T23:59', outcome: 'DELIVERED', history: true }, // no outcome time: the day it moved to Delivered
  { k: 'o5', product: 'A', qty: 2, station: 'tb', phone: '01710000003', placed: '2021-03-15T10:00', at: '2021-03-15T12:00', outcome: 'PARTIAL_DELIVERY', kept: 1 },
  { k: 'o6', product: 'A', qty: 1, station: 'tc', phone: '01710000004', placed: '2021-02-28T09:00', at: '2021-02-28T12:00', outcome: 'DELIVERED' }, // first day of the days before
  { k: 'o6b', product: 'A', qty: 3, station: 'tc', phone: '01710000005', placed: '2021-03-12T09:00', at: '2021-03-14T12:00', outcome: 'DELIVERED' },
  { k: 'o7', product: 'B', qty: 2, station: null, phone: '01710000006', placed: '2021-03-11T09:00', at: '2021-03-13T12:00', outcome: 'DELIVERED' },
  { k: 'o8', product: 'A', qty: 3, station: 'ta1', phone: '01710000003', placed: '2021-03-16T09:00', at: '2021-03-17T12:00', outcome: 'RETURNED' },
  { k: 'o9', product: 'B', qty: 3, station: 'tb', phone: '01710000007', placed: '2021-03-14T09:00', at: '2021-03-15T15:00', outcome: 'DELIVERED', late: true }, // 1 of 3 units taken back by a Late return
];

const S: Record<string, number> = {}; // sold, in minor units
const C: Record<string, number> = {}; // charged to the Customer
const O: Record<string, Order> = {};
const geo = {} as { divA: string; divB: string; d1: string; d2: string; d3: string; ta1: string; ta2: string; tb: string; tc: string; names: Record<string, string> };
let brandId = ''; let brandName = ''; let vA = ''; let vB = ''; let batchA = '';

beforeAll(async () => {
  const mk = uniq('T29');
  const dv = (n: string) => t.db.division.create({ data: { code: `${mk}${n}`, name: `${mk} Div ${n}`, bnName: 'x' } });
  const di = (n: string, divisionId: string) => t.db.district.create({ data: { code: `${mk}D${n}`, name: `${mk} District ${n}`, bnName: 'x', divisionId } });
  const ps = (n: string, districtId: string) => t.db.policeStation.create({ data: { name: `${mk} Station ${n}`, districtId } });
  const [dA, dB] = [await dv('A'), await dv('B')];
  const [d1, d2, d3] = [await di('1', dA.id), await di('2', dA.id), await di('3', dB.id)];
  const [ta1, ta2, tb, tc] = [await ps('a1', d1.id), await ps('a2', d1.id), await ps('b', d2.id), await ps('c', d3.id)];
  Object.assign(geo, { divA: dA.id, divB: dB.id, d1: d1.id, d2: d2.id, d3: d3.id, ta1: ta1.id, ta2: ta2.id, tb: tb.id, tc: tc.id, names: { [dA.id]: dA.name, [dB.id]: dB.name, [d1.id]: d1.name, [d2.id]: d2.name, [d3.id]: d3.name, [ta1.id]: ta1.name, [ta2.id]: ta2.name, [tb.id]: tb.name, [tc.id]: tc.name } });

  brandName = uniq('T29 Brand ');
  brandId = (await t.db.brand.create({ data: { name: brandName, slug: uniq('t29-brand-') } })).id;
  const s = await supplier();
  const a = await stocked(s, brandId); const b = await stocked(s);
  vA = a.variantId; vB = b.variantId; batchA = a.batchId;
  const variant = { A: vA, B: vB };

  for (const sp of SPECS) {
    const m = await man();
    let o = await handedOver(m, variant[sp.product], sp.qty, sp.phone);
    const [line] = await items(o);
    const send = (body: object) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send(body).expect(200);
    if (sp.outcome === 'DELIVERED') await send({ outcome: 'DELIVERED', cashCollected: String(o.grandTotal) });
    else if (sp.outcome === 'RETURNED') await send({ outcome: 'RETURNED', cashCollected: '0' });
    else await send({ outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: line.id, keptQuantity: sp.kept }] });

    if (sp.late) {
      await setLate(true);
      try {
        const ret = (await intake(o, line.id, 1).expect(200)).body as ReturnDTO;
        await check(ret, { fit: 1, unfit: 0 }).expect(200);
      } finally { await setLate(false); }
    }
    if (sp.k === 'o8') { // Returned, 3 units come back: 1 fit, 1 Unfit, 1 missing; the Unfit unit goes back to the Supplier
      const ret = (await intake(o, line.id, 3).expect(200)).body as ReturnDTO;
      await check(ret, { fit: 1, unfit: 1, reason: 'Crushed box' }).expect(200);
      const u = ((await admin.get('/admin/unfit').expect(200)).body as UnfitItemDTO[]).find((x) => x.orderId === o.id)!;
      await admin.post(`/admin/unfit/${u.id}/supplier-return`).send({ quantity: 1 }).expect(200);
    }

    o = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
    C[sp.k] = toMinor(String(o.outcomeTotal ?? o.grandTotal));
    S[sp.k] = sp.outcome === 'RETURNED' ? 0 : C[sp.k] - (sp.late ? 100_000 : 0);
    O[sp.k] = o;

    await t.db.order.update({ where: { id: o.id }, data: { placedAt: at(sp.placed), outcomeAt: sp.history ? null : at(sp.at) } });
    if (sp.history) {
      await t.db.orderStatusHistory.deleteMany({ where: { orderId: o.id, toStatus: 'DELIVERED' } });
      await t.db.orderStatusHistory.create({ data: { orderId: o.id, fromStatus: 'HANDED_OVER', toStatus: 'DELIVERED', createdAt: at(sp.at) } });
    }
    await t.db.orderAddress.updateMany({ where: { orderId: o.id, type: 'SHIPPING' }, data: { policeStationId: sp.station ? geo[sp.station] : null } });
    await t.db.stockMovement.updateMany({ where: { referenceType: 'order', referenceId: o.id, kind: 'SALE' }, data: { createdAt: at(sp.at) } });
  }

  // 2 units of Product A written off by a Manager's Adjustment
  const adj = await admin.post('/admin/adjustments').field('variantId', vA).field('batchId', batchA).field('direction', 'MINUS').field('quantity', '2').field('reason', reason).field('note', 'Broke in the shelf');
  expect([200, 201]).toContain(adj.status);

  // The ledger rows and decisions of these two products are dated inside the chosen days
  const both = { variantId: { in: [vA, vB] } };
  await t.db.stockMovement.updateMany({ where: { ...both, kind: 'PURCHASE' }, data: { createdAt: at('2021-03-12T10:00') } });
  await t.db.stockMovement.updateMany({ where: { ...both, kind: 'ADJUSTMENT' }, data: { createdAt: at('2021-03-16T10:00') } });
  await t.db.stockMovement.updateMany({ where: { ...both, kind: 'RETURN' }, data: { createdAt: at('2021-03-18T10:00') } });
  await t.db.adjustment.updateMany({ where: both, data: { decidedAt: at('2021-03-16T10:00') } });
  await t.db.return.updateMany({ where: { orderId: { in: [O.o8.id, O.o9.id] } }, data: { checkedAt: at('2021-03-18T10:00') } });
  await t.db.supplierReturn.updateMany({ where: { variantId: vA }, data: { createdAt: at('2021-03-18T11:00') } });
}, 300_000);

afterAll(async () => {
  await setLate(false);
  const stations = [geo.ta1, geo.ta2, geo.tb, geo.tc];
  await t.db.orderAddress.updateMany({ where: { policeStationId: { in: stations } }, data: { policeStationId: null } });
  await t.db.policeStation.deleteMany({ where: { id: { in: stations } } });
  await t.db.district.deleteMany({ where: { id: { in: [geo.d1, geo.d2, geo.d3] } } });
  await t.db.division.deleteMany({ where: { id: { in: [geo.divA, geo.divB] } } });
  await t.db.brand.deleteMany({ where: { id: brandId } });
  await t.db.partnerLedgerEntry.deleteMany({ where: { partner: { name: { startsWith: 'RP29 ' } } } });
  await t.db.missingGoods.deleteMany({ where: { partner: { name: { startsWith: 'RP29 ' } } } });
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'RP29 ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'RP29 ' } } });
  await t.app.close();
});

const sum = (keys: string[], by: Record<string, number>) => keys.reduce((n, k) => n + by[k], 0);
/** What one row of the report must say for the orders delivered in the chosen days (`now`) and in the days before (`before`). */
const want = (now: string[], before: string[]) => {
  const sold = sum(now, S); const prev = sum(before, S);
  return { orders: now.length, sold: fromMinor(sold), previousOrders: before.length, previousSold: fromMinor(prev), change: fromMinor(sold - prev), changePercent: prev === 0 ? null : (Math.round(((sold - prev) * 1000) / prev) / 10).toFixed(1) };
};
const pick = (r: AreaReportDTO, name: string): AreaRowDTO => r.rows.find((x) => x.name === name)!;
const area = async (q: Record<string, string> = {}, c: TestClient = admin) => (await c.get('/admin/reports/area').query({ from, to, ...q }).expect(200)).body as AreaReportDTO;
const noStation = 'No Police station';

describe('Area-wise report', () => {
  it('shows Divisions with the delivered orders and sold value of the chosen days beside the days before, change and percent', async () => {
    const r = await area();
    expect(r).toMatchObject({ level: 'DIVISION', from, to, previousFrom, previousTo, division: null, district: null });
    expect(pick(r, geo.names[geo.divA])).toMatchObject({ id: geo.divA, ...want(['o1', 'o2', 'o5', 'o9'], ['o4']) });
    expect(pick(r, geo.names[geo.divB])).toMatchObject({ id: geo.divB, ...want(['o6b'], ['o6']) });
    expect(pick(r, noStation)).toMatchObject({ id: null, ...want(['o7'], []) });
    expect(r.rows).toHaveLength(3);
    expect(r.totals).toEqual(want(['o1', 'o2', 'o5', 'o9', 'o6b', 'o7'], ['o4', 'o6']));
    expect(r.rows[r.rows.length - 1].name).toBe(noStation);
    const sold = r.rows.filter((x) => x.id).map((x) => toMinor(x.sold));
    expect(sold).toEqual([...sold].sort((a, b) => b - a));
  });

  it('drills from a Division to its Districts and from a District to its Police stations, each level adding up to the row above', async () => {
    const top = await area();
    const districts = await area({ divisionId: geo.divA });
    expect(districts).toMatchObject({ level: 'DISTRICT', division: { id: geo.divA, name: geo.names[geo.divA] }, district: null });
    expect(pick(districts, geo.names[geo.d1])).toMatchObject({ id: geo.d1, ...want(['o1', 'o2'], ['o4']) });
    expect(pick(districts, geo.names[geo.d2])).toMatchObject({ id: geo.d2, ...want(['o5', 'o9'], []) });
    expect(districts.rows).toHaveLength(2);
    const { id: _a, name: _b, ...divA } = pick(top, geo.names[geo.divA]);
    expect(districts.totals).toEqual(divA);

    const stations = await area({ districtId: geo.d1 });
    expect(stations).toMatchObject({ level: 'STATION', division: { id: geo.divA }, district: { id: geo.d1, name: geo.names[geo.d1] } });
    expect(pick(stations, geo.names[geo.ta1])).toMatchObject({ id: geo.ta1, ...want(['o1', 'o2'], []) }); // the returned order o8 is not a sale
    expect(pick(stations, geo.names[geo.ta2])).toMatchObject({ id: geo.ta2, ...want([], ['o4']) }); // o3 was delivered the day after: in neither period
    expect(pick(stations, geo.names[geo.ta2]).changePercent).toBe('-100.0');
    const { id: _c, name: _d, ...d1 } = pick(districts, geo.names[geo.d1]);
    expect(stations.totals).toEqual(d1);

    const tb = await area({ districtId: geo.d2 });
    expect(tb.rows).toHaveLength(1);
    expect(pick(tb, geo.names[geo.tb])).toMatchObject({ ...want(['o5', 'o9'], []), changePercent: null });
    const dB = await area({ divisionId: geo.divB });
    expect(dB.rows.map((x) => x.name)).toEqual([geo.names[geo.d3]]);
    expect(pick(await area({ districtId: geo.d3 }), geo.names[geo.tc])).toMatchObject(want(['o6b'], ['o6']));
  });

  it('counts a delivered order in the day it was delivered in Bangladesh time, first and last minute of the days included and midnight after them out', async () => {
    const r = await area({ divisionId: geo.divA });
    expect(r.totals.orders).toBe(4); // o1 at 00:30 on the first day (still 9 March in UTC) and o2 at 23:59 on the last day are in; o3 at 00:00 the day after is out
    const wide = await area({ from, to: '2021-03-20' });
    expect(wide.totals).toMatchObject({ orders: 7, previousOrders: 2 }); // o3 is in once the last day moves, and the 11 days before start on 27 February: o4 and o6
    const one = await area({ from: '2021-03-20', to: '2021-03-20' });
    expect(one.totals).toMatchObject({ orders: 1, previousOrders: 1 }); // 20 March: o3; 19 March: o2
  });

  it('uses the same number of days right before as the days chosen, and defaults to this month so far', async () => {
    const r = await area({ from: '2021-03-10', to: '2021-03-10' });
    expect(r).toMatchObject({ previousFrom: '2021-03-09', previousTo: '2021-03-09' });
    expect(r.totals).toMatchObject({ orders: 1, previousOrders: 1 });
    const now = (await admin.get('/admin/reports/area').expect(200)).body as AreaReportDTO;
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
    expect(now).toMatchObject({ from: `${today.slice(0, 8)}01`, to: today });
  });

  it('refuses days the wrong way round and unknown Divisions or Districts', async () => {
    await admin.get('/admin/reports/area').query({ from: '2021-03-19', to: '2021-03-10' }).expect(400);
    await admin.get('/admin/reports/area').query({ divisionId: 'nope' }).expect(404);
    await admin.get('/admin/reports/area').query({ districtId: 'nope' }).expect(404);
    await admin.get('/admin/reports/area').query({ from: 'garbage' }).expect(200); // an edited link still opens: the bad day is ignored
  });
});

const cells = (line: string) => {
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
};
const table = (text: string) => text.replace(/^\ufeff/, '').trimEnd().split('\r\n').map(cells);

describe('CSV export', () => {
  it('has exactly the rows of the screen at every level, with a Total row, and is logged', async () => {
    const before = await t.db.auditLog.count({ where: { action: 'report.export' } });
    const levels: Record<string, string>[] = [{}, { divisionId: geo.divA }, { districtId: geo.d1 }];
    for (const q of levels) {
      const json = await area(q);
      const res = await admin.get('/admin/reports/area/export.csv').query({ from, to, ...q }).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain(`${from}-to-${to}.csv`);
      const rows = table(res.text);
      expect(rows[0]).toEqual(['Name', `Orders ${from} to ${to}`, `Sold ${from} to ${to}`, `Orders ${previousFrom} to ${previousTo}`, `Sold ${previousFrom} to ${previousTo}`, 'Change', 'Change %']);
      const line = (name: string, x: { orders: number; sold: string; previousOrders: number; previousSold: string; change: string; changePercent: string | null }) => [name, String(x.orders), x.sold, String(x.previousOrders), x.previousSold, x.change, x.changePercent ?? ''];
      expect(rows.slice(1)).toEqual([...json.rows.map((x) => line(x.name, x)), line('Total', json.totals)]);
    }
    expect(await t.db.auditLog.count({ where: { action: 'report.export' } })).toBe(before + 3);
  });
});

const fig = (r: SummaryReportDTO, section: string, label: string) => {
  const x = r.rows.find((y) => y.section === section && y.label === label);
  if (!x) throw new Error(`No figure ${section} / ${label}`);
  return [x.quantity, x.value];
};
const summary = async (c: TestClient = admin) => (await c.get('/admin/reports/summary').query({ from, to }).expect(200)).body as SummaryReportDTO;

describe('Monthly summary', () => {
  it('sums sales for the days: delivered, partial, Late returns taken off, and the orders sent back, equal to the Area-wise total', async () => {
    const r = await summary();
    expect(r).toMatchObject({ from, to });
    const delivered = ['o1', 'o2', 'o6b', 'o7', 'o9'];
    expect(fig(r, 'Sales', 'Delivered orders')).toEqual([5, fromMinor(sum(delivered, C))]);
    expect(fig(r, 'Sales', 'Partial deliveries')).toEqual([1, fromMinor(C.o5)]);
    expect(fig(r, 'Sales', 'Late returns deducted')).toEqual([null, '1000.00']);
    const soldValue = fromMinor(sum(['o1', 'o2', 'o5', 'o9', 'o6b', 'o7'], S));
    expect(fig(r, 'Sales', 'Sold value')).toEqual([6, soldValue]);
    expect(fig(r, 'Sales', 'Returned orders')).toEqual([1, fromMinor(toMinor(String(O.o8.grandTotal)))]);
    expect((await area()).totals.sold).toBe(soldValue);
  });

  it('takes purchases, stock, returns and loss from the same figures as their own lists', async () => {
    const r = await summary();
    const bought = (await admin.get('/admin/reports/purchases').query({ by: 'supplier', from, to }).expect(200)).body as { totals: { purchases: number; units: number; total: string } };
    expect(bought.totals).toEqual({ purchases: 2, units: 200, total: '5000.00' });
    expect(fig(r, 'Purchases', 'Purchases')).toEqual([bought.totals.purchases, bought.totals.total]);
    expect(fig(r, 'Purchases', 'Units bought')).toEqual([bought.totals.units, null]);

    // 200 bought, 18 sold by the last day (all but o3), 2 written off and 2 put back
    const sales = SPECS.filter((s) => s.at <= '2021-03-19T23:59').reduce((n, s) => n + s.qty, 0);
    expect(sales).toBe(18);
    expect(fig(r, 'Stock', 'On hand at the end of the last day, at Batch cost')).toEqual([200 - 18 - 2 + 2, fromMinor((200 - 18 - 2 + 2) * 2500)]);
    expect(fig(r, 'Stock', 'In: Purchases')).toEqual([200, '5000.00']);
    expect(fig(r, 'Stock', 'Out: Sales')).toEqual([16, '400.00']); // o4 and o6 left before the first day, o3 after the last
    expect(fig(r, 'Stock', 'In: Customer returns')).toEqual([2, '50.00']);
    expect(fig(r, 'Stock', 'Out: Adjustments')).toEqual([2, '50.00']);

    expect(fig(r, 'Returns', 'Returns checked')).toEqual([2, null]);
    expect(fig(r, 'Returns', 'Fit units (back on hand), at Batch cost')).toEqual([2, '50.00']);
    expect(fig(r, 'Returns', 'Unfit units, at Batch cost')).toEqual([1, '25.00']);
    expect(fig(r, 'Returns', 'Missing units, at sale price')).toEqual([1, '1000.00']); // the Late return that was not short adds none
    expect(fig(r, 'Returns', 'Sent back to Suppliers, at Batch cost')).toEqual([1, '25.00']);

    const loss = (await admin.get('/admin/adjustments/report').query({ from: '2021-03', to: '2021-03' }).expect(200)).body as { totalQuantity: number; totalValue: string; rows: { reason: string; quantity: number; value: string }[] };
    expect([loss.totalQuantity, loss.totalValue]).toEqual([2, '50.00']);
    expect(fig(r, 'Adjustments', `Loss: ${reason}`)).toEqual([loss.rows[0].quantity, loss.rows[0].value]);
    expect(fig(r, 'Adjustments', 'Total loss')).toEqual([loss.totalQuantity, loss.totalValue]);
  });

  it('splits customers into new (first order in the days) and returning (ordered in the days and before), and sales per Brand', async () => {
    const r = await summary();
    expect(fig(r, 'Customers', 'New customers (first order in these days)')).toEqual([4, null]);
    expect(fig(r, 'Customers', 'Returning customers (ordered in these days and before)')).toEqual([1, null]);
    // Brand: o1 2 + o2 1 + o5 kept 1 + o6b 3 = 7 units of 1000; no Brand: o7 2 + o9 kept 2 = 4 units
    expect(fig(r, 'Sales per Brand', brandName)).toEqual([7, '7000.00']);
    expect(fig(r, 'Sales per Brand', 'No Brand')).toEqual([4, '4000.00']);
    const brands = r.rows.filter((x) => x.section === 'Sales per Brand').map((x) => x.label);
    expect(brands).toEqual([brandName, 'No Brand']);
  });

  it('is empty and exact for days with nothing in them', async () => {
    const r = (await admin.get('/admin/reports/summary').query({ from: '2019-01-01', to: '2019-01-31' }).expect(200)).body as SummaryReportDTO;
    expect(fig(r, 'Sales', 'Sold value')).toEqual([0, '0.00']);
    expect(fig(r, 'Stock', 'On hand at the end of the last day, at Batch cost')).toEqual([0, '0.00']);
    expect(fig(r, 'Adjustments', 'Total loss')).toEqual([0, '0.00']);
    expect(r.rows.some((x) => x.section === 'Sales per Brand')).toBe(false);
  });

  it('exports exactly the rows of the screen', async () => {
    const json = await summary();
    const res = await admin.get('/admin/reports/summary/export.csv').query({ from, to }).expect(200);
    expect(res.headers['content-disposition']).toContain(`monthly-summary-${from}-to-${to}.csv`);
    const rows = table(res.text);
    expect(rows[0]).toEqual(['Section', 'Figure', 'Quantity', 'Value']);
    expect(rows.slice(1)).toEqual(json.rows.map((x) => [x.section, x.label, x.quantity === null ? '' : String(x.quantity), x.value ?? '']));
    expect(await t.db.auditLog.count({ where: { action: 'report.export', after: { path: ['report'], equals: 'summary' } } })).toBeGreaterThan(0);
  });
});

describe('Permissions', () => {
  it('lets the Order team see Area-wise only, Managers and Accounts see both, others see neither, and signed-out visitors nothing', async () => {
    const team = await staff(['ORDER_TEAM']);
    expect((await area({}, team.c)).totals.orders).toBe(6);
    await team.c.get('/admin/reports/area/export.csv').query({ from, to }).expect(200);
    await team.c.get('/admin/reports/summary').query({ from, to }).expect(403);
    await team.c.get('/admin/reports/summary/export.csv').query({ from, to }).expect(403);
    for (const route of ['merchandise', 'handovers', 'pathao', 'pathao/export.csv']) {
      await team.c.get(`/admin/reports/${route}`).query({ from, to }).expect(403);
      await t.client().get(`/admin/reports/${route}`).query({ from, to }).expect(401);
    }

    for (const role of ['MANAGER', 'ACCOUNTS']) {
      const u = await staff([role]);
      await u.c.get('/admin/reports/area').query({ from, to }).expect(200);
      await u.c.get('/admin/reports/summary').query({ from, to }).expect(200);
      await u.c.get('/admin/reports/summary/export.csv').query({ from, to }).expect(200);
      for (const route of ['merchandise', 'handovers', 'pathao']) await u.c.get(`/admin/reports/${route}`).query({ from, to }).expect(200);
    }
    const m = await man();
    await m.c.get('/admin/reports/area').expect(403);
    await m.c.get('/admin/reports/area/export.csv').expect(403);
    await m.c.get('/admin/reports/summary').expect(403);
    await t.client().get('/admin/reports/area').expect(401);
    await t.client().get('/admin/reports/summary').expect(401);
  });
});

describe('Category and brand sales', () => {
  it('keeps partial and late-return units on their Dhaka delivery days, crediting primary ancestors but never extra categories or duplicating totals', async () => {
    const category = async (parentId?: string) => (await admin.post('/admin/categories').send({ name: uniq('Sales '), parentId }).expect(201)).body.id as string;
    const root = await category(); const parent = await category(root); const leaf = await category(parent); const extra = await category();
    const productId = (await items(O.o1))[0].productId!;
    try {
      await t.db.productCategory.createMany({ data: [leaf, parent, extra].map((categoryId) => ({ productId, categoryId, isPrimary: categoryId === leaf })) });
      const report = async (start: string, end: string) => (await admin.get('/admin/reports/merchandise').query({ from: start, to: end }).expect(200)).body as MerchandiseReportDTO;
      const r = await report(from, to);
      expect(r.totals).toEqual({ units: 11, value: '11000.00' });
      expect(r.brands).toEqual([{ id: brandId, name: brandName, units: 7, value: '7000.00' }, { id: null, name: 'No Brand', units: 4, value: '4000.00' }]);
      expect(r.categories).toHaveLength(4);
      for (const id of [root, parent, leaf]) expect(r.categories.find((x) => x.id === id)).toMatchObject({ units: 7, value: '7000.00' });
      expect(r.categories.find((x) => x.id === null)).toMatchObject({ units: 4, value: '4000.00' });
      expect((await report(previousTo, previousTo)).totals).toEqual({ units: 1, value: '1000.00' }); // history fallback
      expect((await report(from, from)).totals.units).toBe(2);
      expect((await report(to, to)).totals.units).toBe(1);
    } finally {
      for (const id of [leaf, parent, root, extra]) await t.db.category.delete({ where: { id } });
    }
  });

  it('allocates the kept share of an odd-poisha discount across brands, excluding all fees, also in the monthly summary', async () => {
    const m = await man(); const o = await packed([{ variantId: vA, quantity: 2 }, { variantId: vB, quantity: 1 }], '01739000001', '100.01');
    await accept(m, await scan(m, [o]));
    const lines = await items(o);
    await m.c.post(`/admin/me/orders/${o.id}/outcome`).send({ outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: lines.map((l) => ({ itemId: l.id, keptQuantity: 1 })) }).expect(200);
    const when = '2021-05-13'; const q = { from: when, to: when };
    await t.db.order.update({ where: { id: o.id }, data: { outcomeAt: at(`${when}T00:00`), shippingTotal: '90', packagingTotal: '25', taxTotal: '10' } });
    const r = (await admin.get('/admin/reports/merchandise').query(q).expect(200)).body as MerchandiseReportDTO;
    expect(r.totals).toEqual({ units: 2, value: '1933.33' }); // 2/3 of 100.01 is 66.67, not twice 33.34
    expect(r.brands.map((b) => b.value)).toEqual(['966.67', '966.66']);
    const month = (await admin.get('/admin/reports/summary').query(q).expect(200)).body as SummaryReportDTO;
    for (const b of r.brands) expect(fig(month, 'Sales per Brand', b.name)).toEqual([1, b.value]);
  });
});

describe('Delivery man handover report', () => {
  it('counts a flagged parcel once when rescanned, and reports acceptance-time COD, not later advances, collections or paid status', async () => {
    const m = await man(); const partnerId = m.partner.id; const phone = '01745000001';
    const a = await packed([{ variantId: vA, quantity: 2 }], phone, '100.01'); const b = await packed([{ variantId: vB, quantity: 1 }], phone);
    const advance = async (amount: string) => {
      const res = await admin.post(`/admin/orders/${a.id}/advances`).send({ method: 'BKASH', transactionId: uniq('Custody'), amount }).expect(201);
      await admin.post(`/admin/advances/${res.body.id}/verify`).expect(201);
    };
    await advance('125.25');
    const first = await scan(m, [a, b]); const accepted = await accept(m, first, [{ orderId: b.id }]);
    const second = await scan(m, [b]); await advance('10.00');
    await m.c.post(`/admin/me/orders/${a.id}/outcome`).send({ outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: (await items(a))[0].id, keptQuantity: 1 }] }).expect(200);
    await t.db.handover.update({ where: { id: first }, data: { deliveryDate: new Date(from) } });
    await t.db.handover.update({ where: { id: second }, data: { deliveryDate: new Date(to) } });
    const get = async (q: Record<string, string>) => (await admin.get('/admin/reports/handovers').query({ from, to, ...q }).expect(200)).body as HandoverReportDTO;
    const all = await get({}); expect(all.handovers).toEqual([]);
    expect(all.rows).toMatchObject([{ partnerId, customers: 1, invoices: 2, discount: '100.01', deliveryCharge: a.shippingTotal.plus(b.shippingTotal).toFixed(2), delivered: '949.99', returned: '950.00' }]);
    const r = await get({ partnerId }); const due = a.grandTotal.minus('125.25');
    expect(r.handovers).toEqual([
      { id: second, deliveryDate: to, status: 'OPEN', acceptedAt: null, scanned: 1, flagged: 0, expected: b.grandTotal.toFixed(2), accepted: '0.00', difference: b.grandTotal.toFixed(2) },
      { id: first, deliveryDate: from, status: 'ACCEPTED', acceptedAt: accepted.body.acceptedAt, scanned: 2, flagged: 1, expected: due.plus(b.grandTotal).toFixed(2), accepted: due.toFixed(2), difference: b.grandTotal.toFixed(2) },
    ]);
    expect((await get({ partnerId, to: from })).rows).toMatchObject([{ invoices: 1, deliveryCharge: a.shippingTotal.toFixed(2) }]);
    expect((await get({ partnerId: 'other' })).rows).toEqual([]);
    await admin.get('/admin/reports/handovers').query({ from: to, to: from }).expect(400);
  });
});
