import { randomInt } from 'node:crypto';
import { DASHBOARD_ALERTS, DASHBOARD_QUEUES, toMinor, type BelowCostAlertDTO, type DashboardAlertName, type DashboardFiguresDTO, type ExpiryAlertDTO, type HandoverRowDTO, type LowStockAlertDTO, type PathaoUnpaidDTO, type PendingAlertDTO, type ReceivablePartnerDTO, type ReturnDTO, type SummaryReportDTO } from '@roopelle/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { config } from '../src/config.js';
import { RedisService } from '../src/infra/redis.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { address, boot, buyStock, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const redis = t.app.get(RedisService);
const password = 'Password123'; const SECRET = 'test-pathao-webhook-secret';
const DAY = 86_400_000; const HOUR = 3_600_000;
const dhaka = (plus = 0) => new Date(Date.now() + plus * DAY).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const today = dhaka(); const tomorrow = dhaka(1); const yesterday = dhaka(-1);
const at = (day: string, time: string) => new Date(`${day}T${time}+06:00`);
const ago = (ms: number) => new Date(Date.now() - ms);
const mirpur = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const pathaoPartner = await t.db.deliveryPartner.upsert({ where: { courierCode: 'PATHAO' }, create: { kind: 'COURIER', name: 'Pathao', courierCode: 'PATHAO' }, update: { isActive: true } });

interface Staff { id: string; c: TestClient }
interface Man extends Staff { partner: { id: string } }
type Placed = Order & { label: string };
type Alert<T> = { threshold: number | null; items: T[] };
const staff = async (roles: string[]): Promise<Staff> => {
  const email = `${uniq('dash')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return { id, c };
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('DB25 '), phone: '01811111111', employeeId: u.id }).expect(201)).body as { id: string };
  return { ...u, partner };
};
const roleStaff = async (permissions: string[]) => {
  const name = uniq('T25_').toUpperCase();
  await admin.post('/admin/roles').send({ name, permissions }).expect(201);
  return staff([name]);
};

/** A product with one Batch of `quantity` units at `unitCost`, bought today. */
let supplierId = '';
const stock = async (quantity: number, unitCost: string, expiresAt?: string): Promise<Prod> => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 0 })).expect(201)).body as { id: string; name: string; variants: { id: string; sku: string }[] };
  const variantId = p.variants[0].id;
  const r = (await buyStock(admin, { supplierId, purchasedAt: today, lines: [{ variantId, quantity, unitCost, batchCode: uniq('B'), ...(expiresAt ? { expiresAt } : {}) }] })) as { lines: { batchId: string }[] };
  return { productId: p.id, name: p.name, variantId, sku: p.variants[0].sku, batchId: r.lines[0].batchId };
};

const placed = async (variantId: string, quantity: number): Promise<Placed> => {
  const phone = `0179${randomInt(1_000_000, 9_999_999)}`;
  const c = t.client();
  await c.post('/cart/items').send({ variantId, quantity }).expect(201);
  const method = (await c.put('/cart/shipping').send({ policeStationId: mirpur.id }).expect(200)).body.selectedShippingMethodId;
  const r = await c.post('/checkout').send({ email: `c${phone}@test.local`, phone, shippingAddress: { ...address, phone, policeStationId: mirpur.id }, shippingMethodId: method, paymentMethod: 'cod', acceptTerms: true }).expect(201);
  const o = await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  return { ...o, label: r.body.orderNumber as string };
};
const reload = async (o: Placed): Promise<Placed> => ({ ...(await t.db.order.findUniqueOrThrow({ where: { id: o.id } })), label: o.label });
const confirmed = async (variantId: string, quantity: number) => { const o = await placed(variantId, quantity); await admin.post(`/admin/orders/${o.id}/confirm`).send({}).expect(200); return reload(o); };
/** Handed over to `m` on a Handover for tomorrow, accepted by him; returns the Handover id. */
const handOver = async (m: Man, o: Placed) => {
  await admin.post('/admin/orders/print').send({ ids: [o.id] }).expect(200);
  const h = (await admin.post('/admin/handovers').send({ partnerId: m.partner.id, deliveryDate: tomorrow }).expect(201)).body as { id: string };
  const { invoiceNumber } = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
  await admin.post(`/admin/handovers/${h.id}/scan`).send({ code: String(invoiceNumber) }).expect(200);
  await m.c.post(`/admin/me/handovers/${h.id}/accept`).send({ flagged: [] }).expect(200);
  return h.id;
};
const report = (m: Man, o: Placed, body: object) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send(body).expect(200);
const sold = (o: Order) => toMinor((o.outcomeTotal ?? o.grandTotal).toFixed(2));

const figures = async (c: TestClient = admin) => (await c.get('/admin/dashboard/figures').expect(200)).body as DashboardFiguresDTO;
/** Figures read from the database rather than the cache. */
const fresh = async (c: TestClient = admin) => { await redis.invalidate('dashboard'); return figures(c); };
const alert = async <T>(path: string, c: TestClient = admin) => (await c.get(`/admin/dashboard/alerts/${path}`).expect(200)).body as Alert<T>;
const setting = (key: string, value: unknown) => admin.put(`/admin/settings/dashboard.${key}`).send({ value });
const listAll = async (query: string) => {
  const items: { id: string; orderNumber: string }[] = [];
  for (let page = 1; ; page++) {
    const b = (await admin.get(`/admin/orders?${query}&page=${page}&perPage=100`).expect(200)).body as { items: { id: string; orderNumber: string }[]; total: number; totalPages: number };
    items.push(...b.items);
    if (page >= b.totalPages) return { total: b.total, ids: items.map((i) => i.id) };
  }
};
const among = (ids: string[], of: Placed[]) => of.filter((o) => ids.includes(o.id)).map((o) => o.label).sort();
const labels = (of: Placed[]) => of.map((o) => o.label).sort();
const tomorrowDate = new Date(`${tomorrow}T00:00:00.000Z`);
const rowCount = (f: DashboardFiguresDTO, status: string) => f.orders!.tomorrow.rows.find((r) => r.status === status)?.count ?? 0;

interface Prod { productId: string; name: string; variantId: string; sku: string; batchId: string }
const O = {} as Record<'E' | 'F' | 'G' | 'K' | 'PA' | 'PB' | 'P0' | 'U' | 'R1' | 'R2' | 'D' | 'D2' | 'D3' | 'PTH', Placed>;
const prod = {} as Record<'main' | 'cost' | 'soon' | 'far' | 'past' | 'low' | 'level', Prod>;
const men = {} as Record<'E' | 'F' | 'G' | 'K' | 'H1' | 'H2', Man>;
const ids = {} as { h1: string; h2: string; h3: string };
const openHandovers: string[] = [];
let base: DashboardFiguresDTO; let soldAfter: DashboardFiguresDTO; let soldExpected = 0;
let cashAmount = '0';

beforeAll(async () => {
  // Keep the overdue online order in Awaiting payment while testing its exclusion from staff alerts.
  vi.spyOn(t.app.get(OrdersService), 'expireUnpaid').mockResolvedValue(undefined);
  supplierId = (await admin.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201)).body.id;
  const rejectReasons: string[] = (await admin.get('/admin/orders/reject-reasons').expect(200)).body.reasons;
  const cancelReasons: string[] = (await admin.get('/admin/orders/cancel-reasons').expect(200)).body.reasons;

  prod.main = await stock(500, '25'); prod.cost = await stock(50, '1500');
  prod.soon = await stock(10, '25', dhaka(30)); prod.far = await stock(10, '25', dhaka(200)); prod.past = await stock(10, '25', dhaka(5));
  await t.db.stockBatch.update({ where: { id: prod.past.batchId }, data: { expiresAt: new Date(`${yesterday}T00:00:00.000Z`) } });
  prod.low = await stock(3, '25'); prod.level = await stock(10, '25');
  await t.db.inventory.update({ where: { variantId: prod.level.variantId }, data: { lowStockThreshold: 10 } });
  base = await fresh();

  // Value sold: E (3 units delivered, 1 taken back by a Late return), F (Partial delivery, 1 of 2 kept), G (Returned, adds nothing)
  men.E = await man(); men.F = await man(); men.G = await man();
  O.E = await confirmed(prod.main.variantId, 3); await handOver(men.E, O.E); await report(men.E, O.E, { outcome: 'DELIVERED', cashCollected: O.E.grandTotal.toFixed(2) });
  await admin.put('/admin/settings/returns.late').send({ value: true }).expect(200);
  try {
    const [line] = await t.db.orderItem.findMany({ where: { orderId: O.E.id } });
    const ret = (await admin.post(`/admin/orders/${O.E.id}/returns`).send({ lines: [{ orderItemId: line.id, quantity: 1 }], reason: 'Other' }).expect(200)).body as ReturnDTO;
    await admin.post(`/admin/returns/${ret.id}/check`).send({ lines: [{ lineId: ret.lines[0].id, fit: 1, unfit: 0 }] }).expect(200);
  } finally { await admin.put('/admin/settings/returns.late').send({ value: false }).expect(200); }
  O.F = await confirmed(prod.main.variantId, 2); ids.h3 = await handOver(men.F, O.F);
  const [fLine] = await t.db.orderItem.findMany({ where: { orderId: O.F.id } });
  await report(men.F, O.F, { outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: fLine.id, keptQuantity: 1 }] });
  O.G = await confirmed(prod.main.variantId, 1); await handOver(men.G, O.G); await report(men.G, O.G, { outcome: 'RETURNED', cashCollected: '0' });
  [O.E, O.F, O.G] = [await reload(O.E), await reload(O.F), await reload(O.G)];
  soldExpected = sold(O.E) - 100_000 + sold(O.F);
  soldAfter = await fresh();

  // Pending: over 2 hours, 90 minutes, just now, and an unpaid online order that is old but has its own tab
  O.PA = await placed(prod.main.variantId, 1); await t.db.order.update({ where: { id: O.PA.id }, data: { placedAt: ago(3 * HOUR) } });
  O.PB = await placed(prod.main.variantId, 1); await t.db.order.update({ where: { id: O.PB.id }, data: { placedAt: ago(90 * 60_000) } });
  O.P0 = await placed(prod.main.variantId, 1);
  O.U = await placed(prod.main.variantId, 1); await t.db.order.update({ where: { id: O.U.id }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'UNPAID', placedAt: ago(5 * HOUR), deliveryDate: tomorrowDate } });

  // Rejected: R1 at the first minute of today (Bangladesh), R2 in the last minute of yesterday
  O.R1 = await placed(prod.main.variantId, 1); O.R2 = await placed(prod.main.variantId, 1);
  for (const o of [O.R1, O.R2]) await admin.post(`/admin/orders/${o.id}/reject`).send({ reason: rejectReasons[0] }).expect(200);
  await t.db.orderStatusHistory.updateMany({ where: { orderId: O.R1.id, toStatus: 'REJECTED' }, data: { createdAt: at(today, '00:00:10') } });
  await t.db.orderStatusHistory.updateMany({ where: { orderId: O.R2.id, toStatus: 'REJECTED' }, data: { createdAt: at(yesterday, '23:59:50') } });

  // Sold below cost: D now, D2 forty days ago (all its history too), D3 Cancelled
  O.D = await confirmed(prod.cost.variantId, 1);
  O.D2 = await confirmed(prod.cost.variantId, 1);
  await t.db.order.update({ where: { id: O.D2.id }, data: { placedAt: ago(40 * DAY) } });
  await t.db.orderStatusHistory.updateMany({ where: { orderId: O.D2.id }, data: { createdAt: ago(40 * DAY) } });
  O.D3 = await confirmed(prod.cost.variantId, 1);
  await admin.post(`/admin/orders/${O.D3.id}/cancel`).send({ reason: cancelReasons[0] }).expect(200);

  // Cash: K delivered three days ago and still held by his Delivery man
  men.K = await man(); O.K = await confirmed(prod.main.variantId, 1); await handOver(men.K, O.K);
  await report(men.K, O.K, { outcome: 'DELIVERED', cashCollected: O.K.grandTotal.toFixed(2) });
  cashAmount = O.K.grandTotal.toFixed(2);
  await t.db.order.update({ where: { id: O.K.id }, data: { outcomeAt: ago(3 * DAY) } });

  // Handovers: H1 open for yesterday, H2 open for today, F's accepted Handover dated yesterday
  men.H1 = await man(); men.H2 = await man();
  ids.h1 = (await admin.post('/admin/handovers').send({ partnerId: men.H1.partner.id, deliveryDate: yesterday }).expect(201)).body.id;
  ids.h2 = (await admin.post('/admin/handovers').send({ partnerId: men.H2.partner.id, deliveryDate: today }).expect(201)).body.id;
  openHandovers.push(ids.h1, ids.h2);
  await t.db.handover.update({ where: { id: ids.h3 }, data: { deliveryDate: new Date(`${yesterday}T00:00:00.000Z`) } });

  // Pathao: delivered ten days ago, no payout posted
  await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: pathaoPartner.id } });
  try {
    O.PTH = await confirmed(prod.main.variantId, 1);
    await admin.post('/admin/orders/print').send({ ids: [O.PTH.id] }).expect(200);
    const cid = ((await admin.post('/admin/pathao/book').send({ orderIds: [O.PTH.id] }).expect(200)).body.results[0] as { consignmentId: string }).consignmentId;
    await t.raw().post('/api/v1/webhooks/pathao').set('X-PATHAO-Signature', SECRET)
      .send({ consignment_id: cid, merchant_order_id: 'RP-0', event: 'order.delivered', updated_at: `${today} 12:00:00`, collected_amount: O.PTH.grandTotal.toFixed(2), delivery_fee: '70', total_fee: '100' }).expect(202);
    await t.db.consignment.updateMany({ where: { orderId: O.PTH.id }, data: { deliveredAt: ago(10 * DAY) } });
  } finally { await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: null } }); }
}, 600_000);

afterEach(async () => {
  await t.db.setting.deleteMany({ where: { key: { startsWith: 'dashboard.' } } });
  await redis.invalidate('dashboard');
});
afterAll(async () => {
  await t.db.policeStation.update({ where: { id: mirpur.id }, data: { deliveryPartnerId: null } });
  await admin.put('/admin/settings/returns.late').send({ value: false });
  for (const id of openHandovers) await admin.delete(`/admin/handovers/${id}`);
  await t.db.setting.deleteMany({ where: { key: { startsWith: 'dashboard.' } } });
  await redis.invalidate('dashboard');
  await t.app.close();
  vi.restoreAllMocks();
});

/** What the fixtures put into each of today's counts. */
const entered = () => ({
  pending: [O.E, O.F, O.G, O.PA, O.PB, O.P0, O.U, O.R1, O.R2, O.D, O.D3, O.K, O.PTH],
  confirmed: [O.E, O.F, O.G, O.D, O.D3, O.K, O.PTH],
  rejected: [O.R1],
  delivered: [O.E, O.F, O.K, O.PTH],
  returned: [O.G],
});
const everyOrder = () => Object.values(O);
const STATUSES = { pending: 'PENDING', confirmed: 'CONFIRMED', rejected: 'REJECTED', delivered: 'DELIVERED,PARTIAL_DELIVERY', returned: 'RETURNED' } as const;

describe('Order figures', () => {
  it.each(['pending', 'confirmed', 'rejected', 'delivered', 'returned'] as const)('today\'s %s count is the Orders list for the same day', async (key) => {
    const f = await fresh();
    expect(f.day).toBe(today);
    const list = await listAll(`entered=${STATUSES[key]}&enteredFrom=${today}&enteredTo=${today}`);
    expect(f.orders!.today[key]).toBe(list.total);
    expect(among(list.ids, everyOrder())).toEqual(labels(entered()[key]));
    expect(f.orders!.today[key] - base.orders!.today[key]).toBe(entered()[key].length);
  });

  it('counts an order once however often it entered the status, and uses the Bangladesh day', async () => {
    const both = `entered=REJECTED&enteredFrom=${yesterday}&enteredTo=${today}`;
    expect(among((await listAll(both)).ids, everyOrder())).toEqual(labels([O.R1, O.R2]));
    expect(among((await listAll(`entered=REJECTED&enteredFrom=${yesterday}&enteredTo=${yesterday}`)).ids, everyOrder())).toEqual(labels([O.R2]));
    expect(among((await listAll(`entered=REJECTED&enteredFrom=${today}&enteredTo=${today}`)).ids, everyOrder())).toEqual(labels([O.R1]));
    expect(among((await listAll('entered=REJECTED')).ids, everyOrder())).toEqual(labels([O.R1, O.R2]));
    // D2 was ordered forty days ago: in none of today's counts
    expect(among((await listAll(`entered=PENDING,CONFIRMED&enteredFrom=${today}&enteredTo=${today}`)).ids, [O.D2])).toEqual([]);
    // an unknown status is ignored like any other bad filter value
    await admin.get('/admin/orders?entered=NOPE').expect(200);
  });

  it('tomorrow\'s workload is the Orders list for tomorrow\'s Delivery date, status by status', async () => {
    const f = await fresh();
    expect(f.orders!.tomorrow.day).toBe(tomorrow);
    for (const r of f.orders!.tomorrow.rows) {
      const filter = r.status === 'AWAITING_PAYMENT' ? 'awaiting=1' : `status=${r.status}`;
      expect(r.count, r.status).toBe((await listAll(`${filter}&deliveryFrom=${tomorrow}&deliveryTo=${tomorrow}`)).total);
    }
    expect(f.orders!.tomorrow.rows.map((r) => r.status)).not.toEqual(expect.arrayContaining(['CANCELLED']));
    expect(f.orders!.tomorrow.rows.some((r) => r.status === 'REJECTED')).toBe(false);
    const d = (s: string) => rowCount(f, s) - rowCount(base, s);
    expect([d('CONFIRMED'), d('DELIVERED'), d('PARTIAL_DELIVERY'), d('RETURNED'), d('AWAITING_PAYMENT'), d('PENDING')]).toEqual([2, 3, 1, 1, 1, 0]);
  });
});

describe('Value sold', () => {
  it('is delivered value minus returns: Partial delivery counts what was kept, a Late return comes off, a Returned order adds nothing', () => {
    expect(toMinor(soldAfter.sold!.today) - toMinor(base.sold!.today)).toBe(soldExpected);
    expect(toMinor(soldAfter.sold!.month) - toMinor(base.sold!.month)).toBe(soldExpected);
    expect(O.F.outcomeTotal).not.toBeNull();
    expect(sold(O.F)).toBeLessThan(toMinor(O.F.grandTotal.toFixed(2)));
  });

  it('equals the Monthly summary\'s Sold value for the same days', async () => {
    const f = await fresh();
    const summary = async (from: string, to: string) => ((await admin.get(`/admin/reports/summary?from=${from}&to=${to}`).expect(200)).body as SummaryReportDTO).rows.find((r) => r.label === 'Sold value')!.value;
    expect(f.sold!.monthFrom).toBe(`${today.slice(0, 8)}01`);
    expect(f.sold!.today).toBe(await summary(today, today));
    expect(f.sold!.month).toBe(await summary(f.sold!.monthFrom, today));
  });
});

describe('Alerts', () => {
  const count = async (name: DashboardAlertName) => (await fresh()).alerts[name];

  it('Pending over N hours lists the staff queue, with the same count on the figures; the threshold is a setting', async () => {
    const a = await alert<PendingAlertDTO>('pending');
    expect(a.threshold).toBe(2);
    const ofOurs = (r: Alert<PendingAlertDTO>) => r.items.filter((i) => everyOrder().some((o) => o.id === i.orderId)).map((i) => i.orderNumber).sort();
    expect(ofOurs(a)).toEqual(labels([O.PA])); // PB is 90 minutes old, P0 new, U is an unpaid online order, the rest are no longer Pending
    const pa = a.items.find((i) => i.orderId === O.PA.id)!;
    expect(pa).toMatchObject({ customerName: 'Test Buyer', total: O.PA.grandTotal.toFixed(2), phone: O.PA.phone });
    expect(pa.ageMinutes).toBeGreaterThanOrEqual(180); expect(pa.ageMinutes).toBeLessThan(200);
    expect(await count('pending')).toBe(a.items.length);

    await setting('pendingHours', 1).expect(200);
    const one = await alert<PendingAlertDTO>('pending');
    expect(one.threshold).toBe(1); expect(ofOurs(one)).toEqual(labels([O.PA, O.PB]));
    expect((await figures()).alerts.pending).toBe(one.items.length); // saving dropped the cached figures
    expect((await figures()).thresholds.pendingHours).toBe(1);
    await setting('pendingHours', 4).expect(200);
    expect(ofOurs(await alert<PendingAlertDTO>('pending'))).toEqual([]);
  });

  it('Handovers not accepted lists OPEN Handovers whose Delivery date has passed', async () => {
    const a = await alert<HandoverRowDTO>('handovers');
    expect(a.threshold).toBeNull();
    const mine = a.items.filter((h) => [ids.h1, ids.h2, ids.h3].includes(h.id));
    expect(mine.map((h) => h.id)).toEqual([ids.h1]); // H2 is for today, H3 was accepted
    expect(mine[0]).toMatchObject({ status: 'OPEN', deliveryDate: yesterday, partner: { id: men.H1.partner.id } });
    expect(a.items.every((h) => h.status === 'OPEN' && h.deliveryDate < today)).toBe(true);
    expect(await count('handovers')).toBe(a.items.length);
  });

  it('Delivery partners holding cash lists those whose oldest unpaid order is older than N days, until he pays it in', async () => {
    const ours = (a: Alert<ReceivablePartnerDTO>) => a.items.filter((p) => [men.E.partner.id, men.K.partner.id].includes(p.id));
    const a = await alert<ReceivablePartnerDTO>('cash');
    expect(a.threshold).toBe(1);
    expect(ours(a).map((p) => p.id)).toEqual([men.K.partner.id]); // E's cash is from today
    expect(ours(a)[0]).toMatchObject({ oldestDays: 3, balance: cashAmount });
    expect(await count('cash')).toBe(a.items.length);

    await setting('cashDays', 3).expect(200);
    expect(ours(await alert<ReceivablePartnerDTO>('cash'))).toEqual([]); // 3 days is not more than 3
    await setting('cashDays', 2).expect(200);
    expect(ours(await alert<ReceivablePartnerDTO>('cash')).map((p) => p.id)).toEqual([men.K.partner.id]);
    await setting('cashDays', 2).expect(200);
    await t.db.setting.deleteMany({ where: { key: 'dashboard.cashDays' } });

    const before = await count('cash');
    await admin.post(`/admin/delivery-partners/${men.K.partner.id}/cash-receipts`).send({ amount: cashAmount }).expect(201);
    expect(ours(await alert<ReceivablePartnerDTO>('cash'))).toEqual([]);
    expect(await count('cash')).toBe(before! - 1);
  });

  it('Pathao delivered but unpaid lists the same Consignments as the Pathao payouts page, over N days', async () => {
    const mine = (a: Alert<PathaoUnpaidDTO>) => a.items.filter((i) => i.orderId === O.PTH.id);
    const a = await alert<PathaoUnpaidDTO>('pathao');
    expect(a.threshold).toBe(7);
    expect(mine(a)).toHaveLength(1);
    expect(mine(a)[0]).toMatchObject({ orderNumber: O.PTH.label, ageDays: 10, collected: O.PTH.grandTotal.toFixed(2) });
    expect(a.items).toEqual((await admin.get('/admin/pathao/payouts/unpaid').expect(200)).body); // seven days is what that page has always used
    expect(await count('pathao')).toBe(a.items.length);

    await setting('pathaoDays', 11).expect(200);
    expect(mine(await alert<PathaoUnpaidDTO>('pathao'))).toEqual([]);
    await setting('pathaoDays', 10).expect(200);
    expect(mine(await alert<PathaoUnpaidDTO>('pathao'))).toHaveLength(1);
  });

  it('Low stock is the same list as the Inventory low-stock page and the overview count', async () => {
    const a = await alert<LowStockAlertDTO>('low-stock');
    expect(a.threshold).toBeNull();
    const mine = a.items.map((i) => i.variantId).filter((v) => Object.values(prod).some((p) => p.variantId === v)).sort();
    expect(mine).toEqual([prod.low.variantId, prod.level.variantId].sort()); // 3 left under the default level 5; 10 left at its own level 10
    expect(a.items.find((i) => i.variantId === prod.level.variantId)).toMatchObject({ quantity: 10, threshold: 10, name: prod.level.name, sku: prod.level.sku });
    const page = (await admin.get('/admin/inventory/low-stock').expect(200)).body as LowStockAlertDTO[];
    expect(a.items).toEqual(page);
    expect(await count('lowStock')).toBe(page.length);
    expect((await admin.get('/admin/overview').expect(200)).body.todo.lowStock).toBe(page.length);
  });

  it('Batches expiring lists Batches with stock expiring within N days, or already past', async () => {
    const ours = (a: Alert<ExpiryAlertDTO>) => a.items.filter((b) => Object.values(prod).some((p) => p.batchId === b.batchId)).map((b) => b.batchId).sort();
    const a = await alert<ExpiryAlertDTO>('expiry');
    expect(a.threshold).toBe(90);
    expect(ours(a)).toEqual([prod.soon.batchId, prod.past.batchId].sort()); // far is in 200 days, main has no expiry
    expect(a.items.find((b) => b.batchId === prod.soon.batchId)).toMatchObject({ expiresAt: dhaka(30), daysLeft: 30, quantity: 10, variantId: prod.soon.variantId, name: prod.soon.name });
    expect(a.items.find((b) => b.batchId === prod.past.batchId)!.daysLeft).toBe(-1);
    expect(a.items.map((b) => b.expiresAt)).toEqual([...a.items.map((b) => b.expiresAt)].sort());
    expect(await count('expiry')).toBe(a.items.length);

    await setting('expiryDays', 10).expect(200);
    expect(ours(await alert<ExpiryAlertDTO>('expiry'))).toEqual([prod.past.batchId]);
    await setting('expiryDays', 365).expect(200);
    expect(ours(await alert<ExpiryAlertDTO>('expiry'))).toEqual([prod.soon.batchId, prod.far.batchId, prod.past.batchId].sort());
  });

  it('Sold below cost lists lines under their Batch cost for orders placed in the last N days, not Cancelled ones', async () => {
    const ours = (a: Alert<BelowCostAlertDTO>) => a.items.filter((i) => everyOrder().some((o) => o.id === i.orderId)).map((i) => i.orderNumber).sort();
    const a = await alert<BelowCostAlertDTO>('below-cost');
    expect(a.threshold).toBe(30);
    expect(ours(a)).toEqual(labels([O.D])); // D2 is 40 days old, D3 Cancelled, everything else was sold above its cost of 25
    expect(a.items.find((i) => i.orderId === O.D.id)).toMatchObject({ orderNumber: O.D.label, quantity: 1, unitPrice: '1000.00', unitCost: '1500.00', lineTotal: '1000.00', name: prod.cost.name, sku: prod.cost.sku });
    expect(await count('belowCost')).toBe(a.items.length);

    await setting('belowCostDays', 60).expect(200);
    expect(ours(await alert<BelowCostAlertDTO>('below-cost'))).toEqual(labels([O.D, O.D2]));
    await setting('belowCostDays', 1).expect(200);
    expect(ours(await alert<BelowCostAlertDTO>('below-cost'))).toEqual(labels([O.D]));
  });

  it('every figure carries the thresholds in force, the defaults when nothing is saved', async () => {
    expect((await fresh()).thresholds).toEqual({ pendingHours: 2, cashDays: 1, pathaoDays: 7, expiryDays: 90, belowCostDays: 30 });
    await setting('expiryDays', 45).expect(200);
    expect((await figures()).thresholds.expiryDays).toBe(45);
  });
});

describe('Threshold settings', () => {
  it('accept whole numbers from 1 to 1000 and nothing else', async () => {
    for (const value of [0, 1001, 2.5, -1, '3', null, true]) expect((await setting('pendingHours', value).expect(400)).body.message, String(value)).toBe('dashboard.pendingHours must be a whole number from 1 to 1000');
    await setting('nothing', 5).expect(400);
    await setting('pendingHours', 1000).expect(200); await setting('pendingHours', 1).expect(200);
    expect((await t.db.setting.findUniqueOrThrow({ where: { key: 'dashboard.pendingHours' } })).value).toBe(1);
  });

  it('need Settings edit', async () => {
    const orders = await staff(['ORDER_TEAM']);
    await orders.c.put('/admin/settings/dashboard.pendingHours').send({ value: 3 }).expect(403);
  });
});

describe('Day cards and Current month summary (ticket 35)', () => {
  type Key = 'T1' | 'T2' | 'T3' | 'TS' | 'X1' | 'X2' | 'X3' | 'M1' | 'M2' | 'Y' | 'Z' | 'PD' | 'RT' | 'OLD1' | 'OLD2';
  const F = {} as Record<Key, Placed>;
  const monthFrom = `${today.slice(0, 8)}01`;
  const dayDate = (d: string) => new Date(`${d}T00:00:00.000Z`);
  const totals = (os: Placed[]) => os.reduce((s, o) => s + toMinor(o.grandTotal.toFixed(2)), 0);
  const summarySold = async (from: string, to: string) => ((await admin.get(`/admin/reports/summary?from=${from}&to=${to}`).expect(200)).body as SummaryReportDTO).rows.find((r) => r.label === 'Sold value')!.value;
  let before: DashboardFiguresDTO; let after: DashboardFiguresDTO; let guests = 0; let variantId = '';
  const mine = (quantity: number) => { guests++; return placed(variantId, quantity); }; // each guest order opens one new Customer account
  const due = async (quantity: number, deliveryDate: string) => { const o = await mine(quantity); await admin.post(`/admin/orders/${o.id}/confirm`).send({ deliveryDate }).expect(200); return reload(o); };
  const sameCustomer = (o: Placed, as: Placed) => t.db.order.update({ where: { id: o.id }, data: { userId: as.userId, phone: as.phone } });
  const setDay = (o: Placed, d: string) => t.db.order.update({ where: { id: o.id }, data: { deliveryDate: dayDate(d) } });
  const delta = (pick: (f: DashboardFiguresDTO) => number) => pick(after) - pick(before);
  const money = (pick: (f: DashboardFiguresDTO) => string) => toMinor(pick(after)) - toMinor(pick(before));

  beforeAll(async () => {
    const rejectReasons: string[] = (await admin.get('/admin/orders/reject-reasons').expect(200)).body.reasons;
    const cancelReasons: string[] = (await admin.get('/admin/orders/cancel-reasons').expect(200)).body.reasons;
    const mn = await man(); const teller = await staff(['ORDER_TEAM']);
    before = await fresh();
    variantId = (await stock(100, '25')).variantId; await stock(5, '12.50'); // 105 units, 2562.50 bought today
    await t.register(t.client(), { name: 'Month Newcomer', email: `${uniq('nc')}@test.local`, password });
    const deliver = async (o: Placed, body: object) => { await handOver(mn, o); await report(mn, o, body); };

    // Delivery today: T1 Confirmed, T2 Packed (same Customer as T1), T3 Delivered, TS Confirmed on a staff account; X1 Pending, X2 Rejected, X3 Cancelled all dated today too
    F.T1 = await due(2, today); F.T2 = await due(3, today); await admin.post('/admin/orders/print').send({ ids: [F.T2.id] }).expect(200); await sameCustomer(F.T2, F.T1);
    F.T3 = await due(2, today); await deliver(F.T3, { outcome: 'DELIVERED', cashCollected: F.T3.grandTotal.toFixed(2) });
    F.TS = await due(1, today); await t.db.order.update({ where: { id: F.TS.id }, data: { userId: teller.id } });
    F.X1 = await mine(1); await setDay(F.X1, today);
    F.X2 = await mine(2); await admin.post(`/admin/orders/${F.X2.id}/reject`).send({ reason: rejectReasons[0] }).expect(200); await setDay(F.X2, today);
    F.X3 = await due(3, today); await admin.post(`/admin/orders/${F.X3.id}/cancel`).send({ reason: cancelReasons[0] }).expect(200); await setDay(F.X3, today);
    // Delivery tomorrow: two Customers; other days: yesterday and in three days
    F.M1 = await due(4, tomorrow); F.M2 = await due(1, tomorrow);
    F.Y = await due(6, today); await setDay(F.Y, yesterday);
    F.Z = await due(5, dhaka(3));
    // Month only (Delivery date in two days): Partial delivery keeping 1 of 3, Returned, and one Delivered 40 days ago
    F.PD = await due(3, dhaka(2)); const [line] = await t.db.orderItem.findMany({ where: { orderId: F.PD.id } });
    await deliver(F.PD, { outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: line.id, keptQuantity: 1 }] });
    F.RT = await due(4, dhaka(2)); await deliver(F.RT, { outcome: 'RETURNED', cashCollected: '0' });
    F.OLD1 = await due(7, dhaka(2)); await deliver(F.OLD1, { outcome: 'DELIVERED', cashCollected: F.OLD1.grandTotal.toFixed(2) });
    await t.db.order.update({ where: { id: F.OLD1.id }, data: { outcomeAt: ago(40 * DAY) } });
    // Placed and registered before this month: counted nowhere
    F.OLD2 = await mine(1); await admin.post(`/admin/orders/${F.OLD2.id}/reject`).send({ reason: rejectReasons[0] }).expect(200);
    await t.db.order.update({ where: { id: F.OLD2.id }, data: { placedAt: ago(40 * DAY) } }); await t.db.user.update({ where: { id: F.OLD2.userId! }, data: { createdAt: ago(40 * DAY) } });

    after = await fresh();
    for (const k of Object.keys(F) as Key[]) F[k] = await reload(F[k]);
  }, 600_000);

  it('shows today and tomorrow by Delivery date, each with its Bangladesh day', () => {
    expect(after.days!.today.day).toBe(today); expect(after.days!.tomorrow.day).toBe(tomorrow);
    expect(after.day).toBe(today);
  });

  it('counts today\'s Delivery date: distinct Customers, invoices, units and total value of orders Confirmed or later', () => {
    const d = (pick: (c: NonNullable<DashboardFiguresDTO['days']>['today']) => number) => delta((f) => pick(f.days!.today));
    expect(d((c) => c.customers)).toBe(2); // T1 and T2 are one Customer, T3 another, the staff account's order none
    expect(d((c) => c.invoices)).toBe(4); // T1, T2, T3, TS: Confirmed, Packed, Delivered and Confirmed
    expect(d((c) => c.units)).toBe(2 + 3 + 2 + 1);
    expect(money((f) => f.days!.today.value!)).toBe(totals([F.T1, F.T2, F.T3, F.TS]));
    expect([F.T1.status, F.T2.status, F.T3.status, F.TS.status]).toEqual(['CONFIRMED', 'PACKED', 'DELIVERED', 'CONFIRMED']);
  });

  it('counts tomorrow\'s Delivery date the same way', () => {
    const d = (pick: (c: NonNullable<DashboardFiguresDTO['days']>['tomorrow']) => number) => delta((f) => pick(f.days!.tomorrow));
    expect(d((c) => c.customers)).toBe(2); expect(d((c) => c.invoices)).toBe(2); expect(d((c) => c.units)).toBe(4 + 1);
    expect(money((f) => f.days!.tomorrow.value!)).toBe(totals([F.M1, F.M2]));
  });

  it('leaves out Pending, Rejected and Cancelled orders and every other Delivery date', async () => {
    expect([F.X1.status, F.X2.status, F.X3.status]).toEqual(['PENDING', 'REJECTED', 'CANCELLED']);
    for (const o of [F.X1, F.X2, F.X3]) expect(o.deliveryDate!.toISOString().slice(0, 10)).toBe(today); // dated today, so only their status keeps them out
    expect(F.X3.invoiceNumber).not.toBeNull(); // even one that was invoiced
    expect(F.Y.deliveryDate!.toISOString().slice(0, 10)).toBe(yesterday); expect(F.Z.deliveryDate!.toISOString().slice(0, 10)).toBe(dhaka(3));
    // None of them is in the figures above: their units (1 + 2 + 3 + 6 + 5) would have shown
    expect(delta((f) => f.days!.today.units)).toBe(8); expect(delta((f) => f.days!.tomorrow.units)).toBe(5);
  });

  it('counts a Customer once however many orders, and never a staff account', () => {
    expect(F.T2.userId).toBe(F.T1.userId); expect(F.T3.userId).not.toBe(F.T1.userId);
    expect(delta((f) => f.days!.today.invoices)).toBe(4); expect(delta((f) => f.days!.today.customers)).toBe(2);
    expect(delta((f) => f.month!.orders!.customers)).toBe(12); // 14 placed orders: T1 and T2 share one Customer, TS is staff
  });

  it('opens the Orders list on the same Delivery date, listing every order the card counts', async () => {
    const todays = [F.T1, F.T2, F.T3, F.TS, F.X1, F.X2, F.X3];
    const list = await listAll(`deliveryFrom=${today}&deliveryTo=${today}`);
    expect(among(list.ids, todays)).toEqual(labels(todays));
    expect(among(list.ids, [F.M1, F.Y, F.Z])).toEqual([]);
    const next = await listAll(`deliveryFrom=${tomorrow}&deliveryTo=${tomorrow}`);
    expect(among(next.ids, [F.M1, F.M2, F.T1, F.Y])).toEqual(labels([F.M1, F.M2]));
  });

  it('has the month run from its first Bangladesh day to today', () => {
    expect(after.month!.from).toBe(monthFrom); expect(after.month!.to).toBe(today);
  });

  it('counts the orders placed this month: orders, Customers, units, and the Rejected and Cancelled units', () => {
    const o = (pick: (m: NonNullable<NonNullable<DashboardFiguresDTO['month']>['orders']>) => number) => delta((f) => pick(f.month!.orders!));
    expect(o((m) => m.orders)).toBe(14); // 15 orders were made, OLD2 was placed 40 days ago
    expect(o((m) => m.customers)).toBe(12);
    expect(o((m) => m.units)).toBe(2 + 3 + 2 + 1 + 1 + 2 + 3 + 4 + 1 + 6 + 5 + 3 + 4 + 7);
    expect(o((m) => m.rejectedUnits)).toBe(2); // X2; OLD2 was rejected but placed before the month
    expect(o((m) => m.cancelledUnits)).toBe(3); // X3
  });

  it('counts Delivered units as the quantity kept, by the day the outcome was set', () => {
    // T3 delivered 2 and PD kept 1 of 3; RT came back, OLD1 was delivered 40 days ago
    expect(delta((f) => f.month!.orders!.deliveredUnits)).toBe(2 + 1);
    expect([F.T3.status, F.PD.status, F.RT.status, F.OLD1.status]).toEqual(['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'DELIVERED']);
  });

  it('counts New Customers registered this month, staff and older accounts apart', () => {
    expect(delta((f) => f.month!.orders!.newCustomers)).toBe(guests /* one account per guest order */ + 1 /* registered */ - 1 /* OLD2's account is older */);
  });

  it('takes Purchase units and amount from the Purchase report for the month', async () => {
    expect(delta((f) => f.month!.purchases!.units)).toBe(105);
    expect(money((f) => f.month!.purchases!.amount)).toBe(256_250);
    const r = (await admin.get(`/admin/reports/purchases?by=supplier&from=${monthFrom}&to=${today}`).expect(200)).body as { totals: { units: number; total: string } };
    expect(after.month!.purchases).toEqual({ units: r.totals.units, amount: r.totals.total });
  });

  it('has a Delivered amount equal to the Reports\' Sold for the same month', async () => {
    expect(money((f) => f.month!.deliveredAmount!)).toBe(sold(F.T3) + sold(F.PD)); // OLD1 is outside the month and RT adds nothing
    expect(sold(F.PD)).toBeLessThan(toMinor(F.PD.grandTotal.toFixed(2)));
    expect(after.month!.deliveredAmount).toBe(await summarySold(monthFrom, today));
    expect(after.month!.deliveredAmount).toBe(after.sold!.month);
  });
});

describe('Permissions', () => {
  const ROUTE: Record<DashboardAlertName, string> = { pending: 'pending', handovers: 'handovers', cash: 'cash', pathao: 'pathao', lowStock: 'low-stock', expiry: 'expiry', belowCost: 'below-cost' };
  type Part = 'orders' | 'deliveredAmount' | 'purchases';
  /** `days`: no cards, cards without value, or cards with value. `month`: the parts of the Current month summary the Role sees (none: no `month` at all). */
  const check = async (s: Staff, expected: { orders: boolean; sold: boolean; alerts: DashboardAlertName[]; days: 'none' | 'counts' | 'value'; month: Part[] }) => {
    const f = await figures(s.c);
    expect(f.orders !== undefined).toBe(expected.orders); expect(f.sold !== undefined).toBe(expected.sold);
    expect(f.days === undefined).toBe(expected.days === 'none');
    for (const card of f.days ? [f.days.today, f.days.tomorrow] : []) expect(card.value !== undefined).toBe(expected.days === 'value');
    expect(f.month === undefined).toBe(expected.month.length === 0);
    expect(Object.keys(f.month ?? {}).filter((k) => k !== 'from' && k !== 'to').sort()).toEqual([...expected.month].sort());
    expect(Object.keys(f.alerts).sort()).toEqual([...expected.alerts].sort());
    expect(f.pipeline !== undefined).toBe(expected.orders);
    for (const name of ['pending', 'belowCost', 'expiry', 'cash', 'pathao'] as const) expect(f.queues.find((q) => q.key === name)?.count).toBe(f.alerts[name]); // the queue and the alert behind it are one list
    for (const name of DASHBOARD_ALERTS) await s.c.get(`/admin/dashboard/alerts/${ROUTE[name]}`).expect(expected.alerts.includes(name) ? 200 : 403);
  };

  it('each Role gets only the figures and lists its permissions guard, and never another Role\'s cached figures', async () => {
    const full = await fresh(); // the Admin's figures are cached first
    expect(full.orders).toBeDefined(); expect(full.sold).toBeDefined(); expect(full.days!.today.value).toBeDefined(); expect(Object.keys(full.month!).sort()).toEqual(['deliveredAmount', 'from', 'orders', 'purchases', 'to']);
    expect(Object.keys(full.alerts).sort()).toEqual([...DASHBOARD_ALERTS].sort());
    expect(full.queues.map((q) => q.key)).toEqual([...DASHBOARD_QUEUES]);
    const { counts } = (await admin.get('/admin/orders').expect(200)).body as { counts: Record<string, number> }; const { AWAITING_PAYMENT, ...stages } = full.pipeline!; expect({ awaiting: AWAITING_PAYMENT, ...stages, all: counts.all }).toEqual(counts);
    const menu = (await admin.get('/admin/orders/menu-counts').expect(200)).body as { handovers: number; pathao: number; returns: number }; const waits = (k: string) => full.queues.find((q) => q.key === k)!.count;
    expect([waits('handovers'), waits('pathaoSend') + waits('pathaoCheck'), waits('returns')]).toEqual([menu.handovers, menu.pathao, menu.returns]);
    await check(await staff(['ORDER_TEAM']), { orders: true, sold: false, alerts: ['pending', 'lowStock', 'expiry'], days: 'counts', month: ['orders'] });
    await check(await staff(['STORE']), { orders: true, sold: false, alerts: ['pending', 'handovers', 'lowStock', 'expiry', 'belowCost'], days: 'counts', month: ['orders', 'purchases'] });
    await check(await staff(['ACCOUNTS']), { orders: true, sold: true, alerts: ['pending', 'cash', 'pathao', 'lowStock', 'expiry', 'belowCost'], days: 'value', month: ['orders', 'deliveredAmount', 'purchases'] });
    await check(await staff(['MANAGER']), { orders: true, sold: true, alerts: [...DASHBOARD_ALERTS], days: 'value', month: ['orders', 'deliveredAmount', 'purchases'] });
    await check(await roleStaff(['dashboard.view']), { orders: false, sold: false, alerts: [], days: 'none', month: [] });
    await check(await roleStaff(['dashboard.view', 'report.view', 'product.cost']), { orders: false, sold: true, alerts: ['belowCost'], days: 'none', month: ['deliveredAmount'] });
    await check(await roleStaff(['dashboard.view', 'purchase.view']), { orders: false, sold: false, alerts: [], days: 'none', month: ['purchases'] });
    await check(await roleStaff(['dashboard.view', 'order.view', 'report.view']), { orders: true, sold: true, alerts: ['pending'], days: 'value', month: ['orders', 'deliveredAmount'] });
    expect(await figures()).toMatchObject({ orders: expect.anything(), sold: expect.anything() }); // still the full set for the Admin
  });

  it('needs Dashboard view for the figures, and the area\'s own permission for a list', async () => {
    const orderOnly = await roleStaff(['order.view']);
    await orderOnly.c.get('/admin/dashboard/figures').expect(403);
    await orderOnly.c.get('/admin/dashboard/alerts/pending').expect(200);
    await t.client().get('/admin/dashboard/figures').expect(401);
    await t.client().get('/admin/dashboard/alerts/pending').expect(401);
  });

  it('is closed to a Delivery man', async () => {
    await men.E.c.get('/admin/dashboard/figures').expect(403);
    for (const name of DASHBOARD_ALERTS) await men.E.c.get(`/admin/dashboard/alerts/${ROUTE[name]}`).expect(403);
  });
});

describe('Cache', () => {
  it('refreshes this role’s cached figures on demand before the TTL expires', async () => {
    const a = await fresh();
    await placed(prod.main.variantId, 1);
    const b = (await admin.get('/admin/dashboard/figures?refresh=1').expect(200)).body as DashboardFiguresDTO;
    expect(b.orders!.today.pending).toBe(a.orders!.today.pending + 1);
    expect((await figures()).updatedAt).toBe(b.updatedAt);
  });

  it('keeps the figures for 300 seconds, shows when they were made, and refreshes once the cache entry is gone or a setting is saved', async () => {
    const a = await fresh();
    expect(a.cacheSeconds).toBe(300);
    expect(Date.now() - Date.parse(a.updatedAt)).toBeLessThan(60_000);

    const o = await placed(prod.main.variantId, 1);
    expect(o.status).toBe('PENDING');
    const b = await figures();
    expect(b.updatedAt).toBe(a.updatedAt); // served from the cache: the new order is not in it yet
    expect(b.orders!.today.pending).toBe(a.orders!.today.pending);

    const keys = await redis.client.keys(`${config.REDIS_PREFIX}c:dashboard:*`); // ioredis does not prefix KEYS patterns, but returns full key names
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) { const ttl = await redis.client.ttl(k.slice(config.REDIS_PREFIX.length)); expect(ttl).toBeGreaterThan(0); expect(ttl).toBeLessThanOrEqual(300); }
    for (const k of keys) await redis.client.del(k.slice(config.REDIS_PREFIX.length)); // what the end of the interval does
    const c = await figures();
    expect(c.updatedAt).not.toBe(a.updatedAt);
    expect(c.orders!.today.pending).toBe(a.orders!.today.pending + 1);

    await placed(prod.main.variantId, 1);
    expect((await figures()).orders!.today.pending).toBe(c.orders!.today.pending); // cached again
    await setting('belowCostDays', 31).expect(200); // saving a threshold drops the cache
    const d = await figures();
    expect(d.orders!.today.pending).toBe(c.orders!.today.pending + 1);
    expect(d.thresholds.belowCostDays).toBe(31);
  });

  it('never caches the alert lists', async () => {
    const before = await alert<PendingAlertDTO>('pending');
    const o = await placed(prod.main.variantId, 1);
    await t.db.order.update({ where: { id: o.id }, data: { placedAt: ago(3 * HOUR) } });
    const after = await alert<PendingAlertDTO>('pending');
    expect(after.items.length).toBe(before.items.length + 1);
    expect(after.items.some((i) => i.orderId === o.id)).toBe(true);
  });
});
