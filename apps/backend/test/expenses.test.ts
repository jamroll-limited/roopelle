import { PERMISSIONS as P, type ReturnDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import type request from 'supertest';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const password = 'Password123';
const DEFAULT_CATEGORIES = ['Rent', 'Salary', 'Ads', 'Packaging', 'Fuel', 'Utility', 'Other'];
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const [year, month] = today.split('-').map(Number);
const lastMonth = new Date(Date.UTC(year, month - 2, 15)).toISOString().slice(0, 10);
const nextMonth = new Date(Date.UTC(year, month, 15)).toISOString().slice(0, 10);
const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } });
const reason = ((await admin.get('/admin/adjustments/reasons').expect(200)).body as string[])[0];

interface Staff { id: string; c: TestClient }
interface Man extends Staff { partner: { id: string } }
const staff = async (roles: string[]): Promise<Staff> => {
  const email = `${uniq('ex')}@test.local`;
  const id: string = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Rafiq Hossain', email, password, roles }).expect(201)).body.id;
  const c = t.client();
  await c.post('/auth/login').send({ email, password }).expect(200);
  return { id, c };
};
/** A staff member whose only role holds exactly `permissions`. */
const only = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  return (await staff([role.name])).c;
};
const man = async (): Promise<Man> => {
  const u = await staff(['DELIVERY_MAN']);
  const partner = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('OC '), phone: '01811111111', employeeId: u.id }).expect(201)).body as { id: string };
  return { ...u, partner };
};
const supplier = async () => (await admin.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201)).body as { id: string };

/** A fresh product with one purchased Batch of `quantity` units at cost 25. */
const stocked = async (s: { id: string }, quantity: number) => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 0 })).expect(201)).body as { variants: { id: string }[] };
  const variantId = p.variants[0].id;
  const r = (await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [{ variantId, quantity, unitCost: '25', batchCode: uniq('B') }] }).expect(201)).body as { lines: { batchId: string }[] };
  return { variantId, batchId: r.lines[0].batchId };
};
const handedOver = async (m: Man, lines: [string, number][]): Promise<Order> => {
  const c = t.client();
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
const outcome = (m: Man, o: Order, body: object) => m.c.post(`/admin/me/orders/${o.id}/outcome`).send(body).expect(200);
const setLate = (value: boolean) => admin.put('/admin/settings/returns.late').send({ value }).expect(200);
const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);
const money = (c: number) => (c / 100).toFixed(2);

const body = (o: Record<string, string | undefined> = {}) => ({ category: 'Rent', amount: '1200.50', date: today, paidBy: 'ET Landlord', note: 'December rent', ...o });
/** Receipts travel with the form fields, so every write is multipart. */
const fields = (r: request.Test, b: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(b)) if (v !== undefined) r.field(k, v); return r; };
const add = (c: TestClient, o: Record<string, string | undefined> = {}) => fields(c.post('/admin/expenses'), body(o));
const edit = (c: TestClient, id: string, o: Record<string, string | undefined> = {}) => fields(c.patch(`/admin/expenses/${id}`), body(o));
const created = async (c: TestClient, o: Record<string, string | undefined> = {}) => (await add(c, o).expect(201)).body as { id: string; receipt: string | null; editable: boolean };
const audit = async (id: string) => (await t.db.auditLog.findMany({ where: { entityType: 'Expense', entityId: id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);

afterAll(async () => {
  await setLate(false);
  await admin.put('/admin/expenses/categories').send({ categories: DEFAULT_CATEGORIES }).expect(200);
  await t.db.expense.deleteMany({ where: { paidBy: { startsWith: 'ET ' } } });
  await t.db.partnerLedgerEntry.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.missingGoods.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.handover.deleteMany({ where: { partner: { name: { startsWith: 'OC ' } } } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'OC ' } } });
  await t.app.close();
});

describe('Expenses in the open month', () => {
  it('adds, lists, edits and deletes an Expense, each with an audit row, and refuses what is not a positive amount', async () => {
    const accounts = await staff(['ACCOUNTS']);
    const e = (await add(accounts.c).expect(201)).body;
    expect(e).toMatchObject({ category: 'Rent', amount: '1200.50', date: today, paidBy: 'ET Landlord', note: 'December rent', receipt: null, createdByName: 'Rafiq Hossain', editable: true });
    const list = (await accounts.c.get(`/admin/expenses?q=landlord&category=Rent&from=${today}&to=${today}`).expect(200)).body;
    expect(list.items.map((x: { id: string }) => x.id)).toContain(e.id);
    expect(list.totalAmount).toBe(money(list.items.reduce((n: number, x: { amount: string }) => n + cents(x.amount), 0)));
    expect((await accounts.c.get('/admin/expenses?category=Nobody').expect(200)).body).toMatchObject({ items: [], total: 0, totalAmount: '0.00', totalPages: 0 });

    const changed = (await edit(accounts.c, e.id, { category: 'Utility', amount: '1300', note: '' }).expect(200)).body;
    expect(changed).toMatchObject({ id: e.id, category: 'Utility', amount: '1300.00', note: null, updatedByName: 'Rafiq Hossain' });
    await accounts.c.delete(`/admin/expenses/${e.id}`).expect(204);
    await accounts.c.delete(`/admin/expenses/${e.id}`).expect(404);
    await edit(accounts.c, e.id).expect(404);
    expect(await audit(e.id)).toEqual(['expense.create', 'expense.update', 'expense.delete']);

    for (const amount of ['0', '0.00', '-5', 'abc', '10.555']) expect((await add(accounts.c, { amount }).expect(400)).body.errors[0].path).toBe('amount');
    await add(accounts.c, { paidBy: ' ' }).expect(400);
    await add(accounts.c, { date: '2026-13-45' }).expect(400);
  });

  it('only takes categories from the App setting and dates in the current Bangladesh month', async () => {
    const accounts = await staff(['ACCOUNTS']);
    expect((await add(accounts.c, { category: 'Gifts' }).expect(400)).body.errors[0].path).toBe('category');
    for (const date of [lastMonth, nextMonth]) expect((await add(accounts.c, { date }).expect(400)).body.errors[0].path).toBe('date');
    const e = await created(accounts.c);
    expect((await edit(accounts.c, e.id, { date: lastMonth }).expect(400)).body.errors[0].path).toBe('date'); // cannot be moved into a closed month
    expect((await edit(accounts.c, e.id, { category: 'Gifts' }).expect(400)).body.errors[0].path).toBe('category');
    await edit(accounts.c, e.id, { date: today }).expect(200);
  });

  it('cannot change or delete an Expense once its month has closed, and shows it as not editable', async () => {
    const accounts = await staff(['ACCOUNTS']);
    const old = await t.db.expense.create({ data: { category: 'Rent', amount: '700', date: new Date(`${lastMonth}T00:00:00Z`), paidBy: 'ET Old landlord' } });
    await edit(accounts.c, old.id).expect(409);
    await accounts.c.delete(`/admin/expenses/${old.id}`).expect(409);
    const item = (await accounts.c.get(`/admin/expenses?from=${lastMonth}&to=${lastMonth}&q=old+landlord`).expect(200)).body.items[0];
    expect(item).toMatchObject({ id: old.id, amount: '700.00', editable: false });
    expect(await t.db.expense.count({ where: { id: old.id } })).toBe(1);
  });

  it('keeps the category list in App settings: Accounts edits it on its own route, with an audit row, and a removed category stops being accepted', async () => {
    const accounts = await staff(['ACCOUNTS']); const manager = await staff(['MANAGER']);
    expect((await manager.c.get('/admin/expenses/categories').expect(200)).body).toEqual(DEFAULT_CATEGORIES);
    await manager.c.put('/admin/expenses/categories').send({ categories: ['Rent'] }).expect(403);
    await accounts.c.put('/admin/expenses/categories').send({ categories: [] }).expect(400);
    await accounts.c.put('/admin/expenses/categories').send({ categories: ['Rent', 'rent'] }).expect(400);
    try {
      await admin.put('/admin/settings/expense.categories').send({ value: [] }).expect(400);
      await admin.put('/admin/settings/expense.categories').send({ value: ['Rent', ' rent '] }).expect(400);
      await admin.put('/admin/settings/expense.categories').send({ value: [' Rent ', 'Paper'] }).expect(200);
      expect((await accounts.c.get('/admin/expenses/categories').expect(200)).body).toEqual(['Rent', 'Paper']);
      expect((await accounts.c.put('/admin/expenses/categories').send({ categories: ['Rent', 'Bribes'] }).expect(200)).body).toEqual(['Rent', 'Bribes']);
      expect((await t.db.setting.findUniqueOrThrow({ where: { key: 'expense.categories' } })).value).toEqual(['Rent', 'Bribes']);
      expect(await t.db.auditLog.count({ where: { action: 'setting.update', entityId: 'expense.categories', actorId: accounts.id } })).toBe(1);
      await created(accounts.c, { category: 'Bribes' });
      await add(accounts.c, { category: 'Fuel' }).expect(400);
    } finally { await admin.put('/admin/expenses/categories').send({ categories: DEFAULT_CATEGORIES }).expect(200); }
  });
});

describe('Receipts', () => {
  it('stores an optional photo, serves it to Expense staff only, never through /media, and replaces or removes it with the Expense', async () => {
    const accounts = await staff(['ACCOUNTS']); const manager = await staff(['MANAGER']); const store = await staff(['STORE']);
    const e = (await add(manager.c).attach('image', PNG, 'r.png').expect(201)).body;
    expect(e.receipt).toMatch(/^[a-f0-9-]+\.webp$/);
    expect(JSON.stringify(e)).not.toContain('public/expenses');
    expect((await t.db.expense.findUniqueOrThrow({ where: { id: e.id } })).receiptKey).toBe(`public/expenses/${e.receipt}`);
    const got = await accounts.c.get(`/admin/expenses/image/${e.receipt}`).expect(200).expect('content-type', 'image/webp');
    expect(got.body.length).toBeGreaterThan(10);
    await manager.c.get(`/admin/expenses/image/${e.receipt}`).expect(200);
    await store.c.get(`/admin/expenses/image/${e.receipt}`).expect(403);
    await t.client().get(`/admin/expenses/image/${e.receipt}`).expect(401);
    await t.client().get(`/media/expenses/${e.receipt}`).expect(404);
    await accounts.c.get('/admin/expenses/image/..%2Fx.webp').expect(404);
    await accounts.c.get('/admin/expenses/image/ffffffff-ffff-ffff-ffff-ffffffffffff.webp').expect(404);

    expect((await edit(accounts.c, e.id, { note: 'No new photo' }).expect(200)).body.receipt).toBe(e.receipt); // kept
    const next = (await edit(accounts.c, e.id).attach('image', PNG, 'r2.png').expect(200)).body;
    expect(next.receipt).not.toBe(e.receipt);
    await accounts.c.get(`/admin/expenses/image/${e.receipt}`).expect(404); // the old file is gone
    await accounts.c.get(`/admin/expenses/image/${next.receipt}`).expect(200);
    await accounts.c.delete(`/admin/expenses/${e.id}`).expect(204);
    await accounts.c.get(`/admin/expenses/image/${next.receipt}`).expect(404);

    const before = await t.db.expense.count();
    await add(accounts.c).attach('image', Buffer.from('<svg onload=alert(1)>'), { filename: 'a.png', contentType: 'image/png' }).expect(400);
    expect(await t.db.expense.count()).toBe(before);
  });
});

describe('Monthly report by category', () => {
  it('totals each category for a range of Expense dates, sorts by total, and exports the same rows as CSV', async () => {
    const [rent, fuel, ads] = [['Rent', '4000.00', '2030-06-02'], ['Fuel', '120.25', '2030-06-30'], ['Fuel', '80.00', '2030-06-15']];
    for (const [category, amount, date] of [rent, fuel, ads, ['Ads', '5.00', '2030-07-01']]) await t.db.expense.create({ data: { category, amount, date: new Date(`${date}T00:00:00Z`), paidBy: 'ET Report' } });
    const accounts = await staff(['ACCOUNTS']);
    const r = (await accounts.c.get('/admin/reports/expenses?from=2030-06-01&to=2030-06-30').expect(200)).body;
    expect(r).toEqual({ from: '2030-06-01', to: '2030-06-30', rows: [{ category: 'Rent', count: 1, total: '4000.00' }, { category: 'Fuel', count: 2, total: '200.25' }], totals: { count: 3, total: '4200.25' } });
    expect((await accounts.c.get('/admin/reports/expenses?from=2030-06-30&to=2030-06-30').expect(200)).body.totals).toEqual({ count: 1, total: '120.25' }); // both ends are included
    expect((await accounts.c.get('/admin/reports/expenses?from=2030-08-01&to=2030-08-31').expect(200)).body).toMatchObject({ rows: [], totals: { count: 0, total: '0.00' } });
    await accounts.c.get('/admin/reports/expenses?from=2030-06-30&to=2030-06-01').expect(400);

    const e = await created(accounts.c, { amount: '33.30' });
    const month = (await accounts.c.get('/admin/reports/expenses?from=badday').expect(200)).body; // a bad day is ignored: the month so far
    const listed = (await accounts.c.get(`/admin/expenses?from=${month.from}&to=${month.to}&perPage=100`).expect(200)).body;
    expect(month.totals.total).toBe(listed.totalAmount);
    expect(month.from).toBe(`${today.slice(0, 7)}-01`);
    await accounts.c.delete(`/admin/expenses/${e.id}`).expect(204);

    const before = await t.db.auditLog.count({ where: { action: 'expense.export' } });
    const res = await accounts.c.get('/admin/reports/expenses/export.csv?from=2030-06-01&to=2030-06-30').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="expenses-2030-06-01-to-2030-06-30.csv"');
    expect(res.text.replace(/^\ufeff/, '').trim().split('\r\n')).toEqual(['Category,Expenses,Total', 'Rent,1,4000.00', 'Fuel,2,200.25', 'Total,3,4200.25']);
    expect(await t.db.auditLog.count({ where: { action: 'expense.export' } })).toBe(before + 1);
  });
});

describe('Net profit', () => {
  it('is delivered sales less returns, refunds beyond them, cost of goods, Expenses and Adjustment loss for the Bangladesh days asked, to the taka', async () => {
    const m = await man(); const s = await supplier(); const v = await stocked(s, 40);
    const lines = async (o: Order) => t.db.orderItem.findMany({ where: { orderId: o.id } });
    const a = await handedOver(m, [[v.variantId, 3]]);
    await outcome(m, a, { outcome: 'DELIVERED', cashCollected: String(a.grandTotal) });
    const b = await handedOver(m, [[v.variantId, 2]]);
    await outcome(m, b, { outcome: 'PARTIAL_DELIVERY', cashCollected: '0', lines: [{ itemId: (await lines(b))[0].id, keptQuantity: 1 }] });
    const c = await handedOver(m, [[v.variantId, 1]]);
    await outcome(m, c, { outcome: 'RETURNED', cashCollected: '0' });
    const d = await handedOver(m, [[v.variantId, 1]]);
    await outcome(m, d, { outcome: 'DELIVERED', cashCollected: String(d.grandTotal) });

    // One unit of A comes back late and fit: it is returned money, and its cost is not spent.
    await setLate(true);
    try {
      const [lineA] = await lines(a);
      const ret = (await admin.post(`/admin/orders/${a.id}/returns`).send({ lines: [{ orderItemId: lineA.id, quantity: 1 }], reason: 'Other' }).expect(200)).body as ReturnDTO;
      await admin.post(`/admin/returns/${ret.id}/check`).send({ lines: [{ lineId: ret.lines[0].id, fit: 1, unfit: 0 }] }).expect(200);
    } finally { await setLate(false); }
    // A is refunded 1,200 in two Refund records: 1,000 pays back the returned unit (already out of net sale), 200 more lowers it.
    for (const amount of ['1000', '200']) await admin.post(`/admin/orders/${a.id}/refunds`).send({ amount, method: 'BANK', reference: 'ET-REF' }).expect(201);

    // Two losses, one of them on Bangladesh's 1 April; Expenses on 1 and 31 March and one in April.
    const loss = async (quantity: number, decidedAt: string) => {
      const adj = (await admin.post('/admin/adjustments').field('variantId', v.variantId).field('batchId', v.batchId).field('direction', 'MINUS').field('quantity', String(quantity)).field('reason', reason).field('note', 'Fixture').expect(201)).body;
      await t.db.adjustment.update({ where: { id: adj.id }, data: { decidedAt: new Date(decidedAt) } });
    };
    await loss(2, '2033-03-10T06:00:00Z');
    await loss(1, '2033-03-31T18:30:00Z');
    for (const [category, amount, date] of [['Rent', '500.00', '2033-03-01'], ['Ads', '250.50', '2033-03-15'], ['Rent', '100.00', '2033-03-31'], ['Fuel', '9.00', '2033-04-01']]) await t.db.expense.create({ data: { category, amount, date: new Date(`${date}T00:00:00Z`), paidBy: 'ET Net profit' } });
    for (const [o, at] of [[a, '2033-03-10T06:00:00Z'], [b, '2033-03-31T17:30:00Z'], [c, '2033-03-12T06:00:00Z'], [d, '2033-03-31T18:30:00Z']] as const) await t.db.order.update({ where: { id: o.id }, data: { outcomeAt: new Date(at) } });

    const sale = async (o: Order) => { const row = await t.db.order.findUniqueOrThrow({ where: { id: o.id } }); return cents(row.outcomeTotal ?? row.grandTotal); };
    const [saleA, saleB, saleD] = [await sale(a), await sale(b), await sale(d)];
    const accounts = await staff(['ACCOUNTS']);
    expect(saleB).toBeLessThan(cents(b.grandTotal)); // the refused unit is not sold

    const march = (await accounts.c.get('/admin/reports/net-profit?from=2033-03-01&to=2033-03-31').expect(200)).body;
    expect(march).toMatchObject({ from: '2033-03-01', to: '2033-03-31', sales: money(saleA + saleB), returns: '1000.00', refunds: '200.00', netSale: money(saleA + saleB - 100000 - 20000), cogs: '75.00', expenses: '850.50', adjustmentLoss: '50.00' });
    expect(march.netProfit).toBe(money(saleA + saleB - 100000 - 20000 - 7500 - 85050 - 5000));
    expect(march.orders.items).toEqual([
      { id: b.id, number: `RP-${b.number}`, status: 'PARTIAL_DELIVERY', deliveredAt: '2033-03-31T17:30:00.000Z', sales: money(saleB), returned: '0.00', refunded: '0.00', cost: '25.00' },
      { id: a.id, number: `RP-${a.number}`, status: 'DELIVERED', deliveredAt: '2033-03-10T06:00:00.000Z', sales: money(saleA), returned: '1000.00', refunded: '1200.00', cost: '50.00' },
    ]);
    expect(march.expenseRows).toEqual([{ category: 'Rent', count: 2, total: '600.00' }, { category: 'Ads', count: 1, total: '250.50' }]);
    expect(march.lossRows).toEqual([{ month: '2033-03', reason, quantity: 2, value: '50.00' }]);
    expect(JSON.stringify(march.orders)).not.toContain(c.id); // Returned: nothing sold, nothing spent

    const april = (await accounts.c.get('/admin/reports/net-profit?from=2033-04-01&to=2033-04-30').expect(200)).body;
    expect(april).toMatchObject({ sales: money(saleD), returns: '0.00', refunds: '0.00', cogs: '25.00', expenses: '9.00', adjustmentLoss: '25.00', netProfit: money(saleD - 2500 - 900 - 2500) });
    const page = (await accounts.c.get('/admin/reports/net-profit?from=2033-03-01&to=2033-03-31&perPage=1&page=2').expect(200)).body;
    expect(page.sales).toBe(march.sales); // paging never changes the figures
    expect(page.orders).toMatchObject({ total: 2, page: 2, perPage: 1, totalPages: 2, items: [{ id: a.id }] });
    expect(await t.db.orderItem.aggregate({ where: { orderId: { in: [a.id, b.id] } }, _sum: { keptQuantity: true } })).toMatchObject({ _sum: { keptQuantity: 3 } }); // 2 of A + 1 of B
    expect((await accounts.c.get('/admin/reports/net-profit?from=2033-05-01&to=2033-05-31').expect(200)).body).toMatchObject({ sales: '0.00', netProfit: '0.00', orders: { items: [], total: 0 } });
    await accounts.c.get('/admin/reports/net-profit?from=2033-05-02&to=2033-05-01').expect(400);
  });
});

describe('Permissions', () => {
  it('lets Managers add but not change, Accounts do everything, Reports readers only read, and nobody else or anonymous in', async () => {
    const [manager, accounts, store, delivery] = [await staff(['MANAGER']), await staff(['ACCOUNTS']), await staff(['STORE']), await staff(['DELIVERY_MAN'])];
    const e = await created(manager.c);
    await edit(manager.c, e.id).expect(403);
    await manager.c.delete(`/admin/expenses/${e.id}`).expect(403);
    await manager.c.get('/admin/expenses').expect(200);
    for (const path of ['/admin/reports/expenses', '/admin/reports/expenses/export.csv', '/admin/reports/net-profit']) { await manager.c.get(path).expect(200); await accounts.c.get(path).expect(200); await admin.get(path).expect(200); }
    await edit(accounts.c, e.id).expect(200);

    const creator = await only([P.EXPENSE_CREATE]);
    await created(creator);
    for (const path of ['/admin/reports/expenses', '/admin/reports/expenses/export.csv', '/admin/reports/net-profit']) await creator.get(path).expect(403);
    await edit(creator, e.id).expect(403);

    const manage = await only([P.EXPENSE_MANAGE]); // sees the Expense report but not Net profit
    await manage.get('/admin/reports/expenses').expect(200);
    await manage.get('/admin/reports/net-profit').expect(403);
    await edit(manage, e.id).expect(200);

    const reader = await only([P.REPORT_VIEW]);
    await reader.get('/admin/reports/net-profit').expect(200);
    await reader.get('/admin/reports/expenses/export.csv').expect(200);
    await reader.get('/admin/expenses').expect(403);
    await reader.get('/admin/expenses/categories').expect(403);
    await add(reader).expect(403);

    for (const c of [store.c, delivery.c]) {
      await c.get('/admin/expenses').expect(403);
      await c.get('/admin/expenses/categories').expect(403);
      await add(c).expect(403);
      await edit(c, e.id).expect(403);
      await c.delete(`/admin/expenses/${e.id}`).expect(403);
      for (const path of ['/admin/reports/expenses', '/admin/reports/expenses/export.csv', '/admin/reports/net-profit']) await c.get(path).expect(403);
    }
    const anon = t.client();
    await anon.get('/admin/expenses').expect(401);
    await add(anon).expect(401);
    await anon.get('/admin/reports/net-profit').expect(401);
    await anon.get('/admin/reports/expenses/export.csv').expect(401);
  });
});
