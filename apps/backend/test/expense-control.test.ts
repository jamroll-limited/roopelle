import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { sslcommerz } from '../src/modules/orders/payments.js';
import { address, boot, productBody, uniq } from './helpers.js';
import type { TestClient } from './helpers.js';

/** Phase 4 of Accounts: Expenses and their wallets, approval, templates, budgets, months, and the fuller Net profit. */
const t = await boot(); const admin = await t.admin();
const password = 'Password123';
const dayAt = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const today = dayAt(0); const month = today.slice(0, 7);
const lastMonthDay = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 15)).toISOString().slice(0, 10); const lastMonth = lastMonthDay.slice(0, 7);
const wallet = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/accounts/wallets').send({ name: uniq('EC Wallet '), type: 'BANK', openingBalance: '10000', openingDate: dayAt(-90), ...o }).expect(201)).body.id as string;
const balance = async (id: string) => (await admin.get(`/admin/accounts/wallets/${id}`).expect(200)).body.balance as string;
const add = (o: Record<string, unknown> = {}, c: TestClient = admin) => c.post('/admin/expenses').send({ category: 'Other', amount: '100', date: today, paidBy: 'EC Person', ...o });
const edit = (id: string, o: Record<string, unknown> = {}) => admin.patch(`/admin/expenses/${id}`).send({ category: 'Other', amount: '100', date: today, paidBy: 'EC Person', ...o });
const policy = (o: Record<string, unknown> = {}) => admin.put('/admin/expenses/policy').send({ approvalThreshold: null, courierCategories: ['Courier', 'Pathao'], ...o });
const spent = async (category = 'Other') => Number((await admin.get('/admin/reports/expenses').expect(200)).body.rows.find((r: { category: string }) => r.category === category)?.total ?? 0);
const staff = async (roles: string[]): Promise<TestClient> => {
  const email = `${uniq('ec')}@test.local`;
  await admin.post('/admin/staff').send({ name: 'EC Staff', phone: '01700000000', joiningDate: '2024-01-01', email, password, roles }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
let manager: TestClient;
beforeAll(async () => { manager = await staff(['MANAGER']); });
afterAll(async () => {
  await t.db.setting.deleteMany({ where: { key: { in: ['expenses.approvalThreshold', 'expense.courierCategories'] } } }); await t.db.expenseMonth.deleteMany({}); await t.db.expenseBudget.deleteMany({});
  await t.db.expense.deleteMany({ where: { paidBy: { startsWith: 'EC ' } } }); await t.db.recurringExpense.deleteMany({ where: { paidBy: { startsWith: 'EC ' } } });
  await t.db.financialAccount.updateMany({ where: { name: { startsWith: 'EC Wallet ' } }, data: { isActive: false, defaultForMethod: null } });
  await t.app.close();
});

describe('Expenses and wallets', () => {
  it('leaves the wallet, follows every edit with opposite rows, and comes back when deleted', async () => {
    const [a, b] = [await wallet(), await wallet()];
    const e = (await add({ amount: '250.75', paymentMethod: 'BANK', accountId: a }).expect(201)).body; expect(e).toMatchObject({ status: 'APPROVED', paymentMethod: 'BANK', account: { id: a } }); expect(await balance(a)).toBe('9749.25');
    await edit(e.id, { amount: '250.75', note: 'Only words' }).expect(200); expect(await t.db.accountTransaction.count({ where: { referenceId: e.id } })).toBe(1); // nothing about the money changed
    await edit(e.id, { amount: '300', paymentMethod: 'BANK', accountId: b }).expect(200); expect([await balance(a), await balance(b)]).toEqual(['10000.00', '9700.00']);
    expect(await t.db.accountTransaction.count({ where: { referenceId: e.id } })).toBe(3);
    const before = await spent();
    await admin.delete(`/admin/expenses/${e.id}`).send({ note: 'Entered twice' }).expect(204);
    expect(await balance(b)).toBe('10000.00'); expect(await spent()).toBe(before - 300);
    expect(await t.db.expense.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ deleteReason: 'Entered twice', deletedAt: expect.any(Date) });
    expect((await admin.get('/admin/expenses?perPage=100').expect(200)).body.items.some((x: { id: string }) => x.id === e.id)).toBe(false);
    await add({ accountId: 'nope' }).expect(400);
  });

  it('filters and exports the list', async () => {
    const w = await wallet(); await add({ amount: '11', paymentMethod: 'BANK', accountId: w, note: '=1+1' }).expect(201); await add({ amount: '22' }).expect(201);
    expect((await admin.get('/admin/expenses').query({ accountId: w, method: 'BANK', status: 'APPROVED' }).expect(200)).body).toMatchObject({ total: 1, totalAmount: '11.00' });
    const csv = (await admin.get('/admin/expenses/export.csv').query({ accountId: w }).expect(200)).text; expect(csv).toContain("'=1+1"); expect(csv).toContain('Total,,11.00');
  });
});

describe('Approval', () => {
  it('holds an expense above the limit out of the wallet and the reports until it is approved', async () => {
    const w = await wallet(); await manager.put('/admin/expenses/policy').send({ approvalThreshold: '1', courierCategories: [] }).expect(403); await policy({ approvalThreshold: '500' }).expect(200);
    try {
      expect((await add({ amount: '500', accountId: w }).expect(201)).body.status).toBe('APPROVED');
      const before = await spent();
      const e = (await add({ amount: '500.01', accountId: w }, manager).expect(201)).body; expect(e).toMatchObject({ status: 'PENDING_APPROVAL', account: { id: w } });
      expect(await balance(w)).toBe('9500.00'); expect(await spent()).toBe(before);
      expect((await admin.get('/admin/expenses').query({ accountId: w }).expect(200)).body.waiting).toEqual({ count: 1, amount: '500.01' });
      await manager.post(`/admin/expenses/${e.id}/approve`).send({}).expect(403);
      await admin.post('/admin/expenses/months').send({ month, open: false }).expect(409); // it would be stuck in a closed month
      const both = await Promise.all([1, 2].map(() => admin.post(`/admin/expenses/${e.id}/approve`).send({}))); expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await balance(w)).toBe('8999.99'); expect(await spent()).toBeCloseTo(before + 500.01, 2);
      // Raising an approved amount above the limit asks again; lowering it does not.
      expect((await edit(e.id, { amount: '900' }).expect(200)).body.status).toBe('PENDING_APPROVAL'); expect(await balance(w)).toBe('9500.00');
      await admin.post(`/admin/expenses/${e.id}/reject`).send({}).expect(400);
      expect((await admin.post(`/admin/expenses/${e.id}/reject`).send({ note: 'Too much' }).expect(200)).body).toMatchObject({ status: 'REJECTED', rejectReason: 'Too much' });
      expect((await edit(e.id, { amount: '400' }).expect(200)).body).toMatchObject({ status: 'APPROVED', rejectReason: null }); expect(await balance(w)).toBe('9100.00');
      expect((await t.db.auditLog.findMany({ where: { entityType: 'Expense', entityId: e.id }, orderBy: { createdAt: 'asc' } })).map((x) => x.action)).toEqual(['expense.create', 'expense.approve', 'expense.update', 'expense.reject', 'expense.update']);
    } finally { await policy().expect(200); }
  });

  it('refuses a courier fee entered by hand', async () => {
    const list = (await admin.get('/admin/expenses/categories').expect(200)).body as string[];
    await admin.put('/admin/expenses/categories').send({ categories: [...list, 'Courier'] }).expect(200);
    try {
      expect((await add({ category: 'Courier' }).expect(400)).body.errors[0].path).toBe('category');
      await policy({ courierCategories: [] }).expect(200); await add({ category: 'Courier' }).expect(201);
      await policy().expect(200); expect(Number((await admin.get('/admin/reports/net-profit').expect(200)).body.courierExpenses)).toBeGreaterThanOrEqual(100);
    } finally { await admin.put('/admin/expenses/categories').send({ categories: list }).expect(200); await policy().expect(200); }
  });
});

describe('Recurring expenses', () => {
  it('makes each due one once a month, also when two people press the button, and not again after a delete', async () => {
    const w = await wallet(); const body = { category: 'Rent', defaultAmount: '1500', paymentMethod: 'BANK', accountId: w, dayOfMonth: 1, paidBy: 'EC Landlord' };
    const r = (await admin.post('/admin/expenses/recurring').send(body).expect(201)).body; expect(r).toMatchObject({ due: true, made: false, dueOn: `${month}-01` });
    await admin.post('/admin/expenses/recurring').send({ ...body, dayOfMonth: 32 }).expect(400); await manager.post('/admin/expenses/recurring').send(body).expect(403);
    const off = (await admin.post('/admin/expenses/recurring').send({ ...body, isActive: false }).expect(201)).body;
    const runs = await Promise.all([1, 2].map(() => admin.post('/admin/expenses/recurring/generate').expect(200)));
    expect(runs.flatMap((x) => x.body.made).filter((x: { account: { id: string } | null }) => x.account?.id === w)).toHaveLength(1); expect(await balance(w)).toBe('8500.00');
    const e = await t.db.expense.findFirstOrThrow({ where: { recurringId: r.id } }); expect(e.date.toISOString().slice(0, 10)).toBe(`${month}-01`);
    await admin.delete(`/admin/expenses/${e.id}`).expect(204); await admin.post('/admin/expenses/recurring/generate').expect(200); expect(await balance(w)).toBe('10000.00');
    await admin.delete(`/admin/expenses/recurring/${r.id}`).expect(409); await admin.delete(`/admin/expenses/recurring/${off.id}`).expect(204);
    await admin.put(`/admin/expenses/recurring/${r.id}`).send({ ...body, isActive: false }).expect(200);
  });
});

describe('Budgets', () => {
  it('warns at 90%, says over only above the limit, and replaces the month as a whole', async () => {
    const used = await spent('Utility'); const save = (limitAmount: string) => admin.put('/admin/expenses/budgets').send({ month, items: [{ category: 'Utility', limitAmount }] });
    await add({ category: 'Utility', amount: '90' }).expect(201); const now = used + 90;
    const row = (b: { rows: { category: string }[] }) => b.rows.find((r) => r.category === 'Utility');
    expect(row((await save((now * 2).toFixed(2)).expect(200)).body)).toMatchObject({ level: 'ok', percent: 50, spent: now.toFixed(2) });
    expect(row((await save((now / 0.9).toFixed(2)).expect(200)).body)).toMatchObject({ level: 'warn' });
    expect(row((await save(now.toFixed(2)).expect(200)).body)).toMatchObject({ level: 'warn', percent: 100 });
    expect(row((await save((now - 1).toFixed(2)).expect(200)).body)).toMatchObject({ level: 'over' });
    expect((await admin.get('/admin/accounts/overview').expect(200)).body.expenses).toMatchObject({ budget: (now - 1).toFixed(2), overBudget: ['Utility'] });
    expect((await admin.put('/admin/expenses/budgets').send({ month, items: [] }).expect(200)).body.totals.limit).toBe('0.00');
    await manager.put('/admin/expenses/budgets').send({ month, items: [] }).expect(403); await admin.put('/admin/expenses/budgets').send({ month, items: [{ category: 'Rent', limitAmount: '1' }, { category: 'Rent', limitAmount: '2' }] }).expect(400);
  });
});

describe('Month close', () => {
  it('reopens a past month with a reason, takes changes in it, and closes it again', async () => {
    const set = (b: object, c = admin) => c.post('/admin/expenses/months').send(b);
    await add({ date: lastMonthDay }).expect(400); await set({ month: lastMonth, open: true }).expect(400); await set({ month: lastMonth, open: true, note: 'Late bill' }, manager).expect(403);
    await set({ month: '2099-01', open: true, note: 'x' }).expect(400); await set({ month: lastMonth, open: false }).expect(409);
    const list = (await set({ month: lastMonth, open: true, note: 'Late bill' }).expect(200)).body; expect(list.find((m: { month: string }) => m.month === lastMonth)).toMatchObject({ open: true, reason: 'Late bill' });
    const e = (await add({ date: lastMonthDay }).expect(201)).body; expect(e.editable).toBe(true);
    await set({ month: lastMonth, open: false }).expect(200); await admin.delete(`/admin/expenses/${e.id}`).expect(409); await edit(e.id, { date: today }).expect(409);
    await set({ month, open: false }).expect(200); await add().expect(400); await set({ month, open: true, note: 'Too early' }).expect(200); await add().expect(201);
    expect((await t.db.auditLog.findMany({ where: { entityType: 'ExpenseMonth', entityId: lastMonth }, orderBy: { createdAt: 'asc' } })).map((x) => x.action)).toEqual(['expense.month.reopen', 'expense.month.close']);
  });
});

describe('Net profit with fees', () => {
  const variant = (async () => (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 50 })).expect(201)).body.variants[0].id as string)();
  const placed = async () => {
    const station = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } } }); const c = t.client();
    await c.post('/cart/items').send({ variantId: await variant, quantity: 1 }).expect(201);
    const r = await c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: { ...address, policeStationId: station.id }, paymentMethod: 'cod', acceptTerms: true }).expect(201);
    return t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } });
  };
  const at = (day: string) => new Date(`${day}T06:00:00Z`);
  const report = async (from: string, to: string) => (await admin.get('/admin/reports/net-profit').query({ from, to }).expect(200)).body;

  it('takes Pathao fees from the payout, else from what it reported, for Returned orders too, and compares with the days before', async () => {
    const [paid, told, back, silent] = [await placed(), await placed(), await placed(), await placed()];
    const deliver = async (id: string, status: 'DELIVERED' | 'RETURNED', day: string, fee: { totalFee?: string; deliveryFee?: string }) => {
      await t.db.order.update({ where: { id }, data: { status, outcomeAt: at(day) } }); await t.db.consignment.create({ data: { orderId: id, state: 'BOOKED', consignmentId: uniq('EC').slice(-14), ...fee } });
    };
    await deliver(paid.id, 'DELIVERED', '2034-02-11', { totalFee: '999' }); await deliver(told.id, 'DELIVERED', '2034-02-20', { totalFee: '90', deliveryFee: '60' }); await deliver(back.id, 'RETURNED', '2034-02-12', { totalFee: '45.50' }); await deliver(silent.id, 'DELIVERED', '2034-02-05', {});
    const c = await t.db.consignment.findUniqueOrThrow({ where: { orderId: paid.id } });
    await t.db.pathaoPayoutLine.create({ data: { invoiceId: uniq('INV'), consignmentId: c.consignmentId!, orderId: paid.id, source: 'FILE', collected: '1000', deliveryCharge: '70', codFee: '10', payout: '920' } });
    const r = await report('2034-02-11', '2034-02-20'); const sum = (n: number) => n.toFixed(2);
    expect(r).toMatchObject({ courierDelivery: '175.50', courierCod: '40.00', unknown: { courier: 0, gateway: 0 }, gatewayFees: '0.00' });
    expect(r.netProfit).toBe(sum(Number(r.grossProfit) - 215.5)); expect(r.grossProfit).toBe(sum(Number(r.netSale) - Number(r.cogs))); expect(r.netMargin).toBe((Math.round((Number(r.netProfit) * 1000) / Number(r.netSale)) / 10).toFixed(1));
    const ship = Number(paid.shippingTotal) + Number(told.shippingTotal); expect(r.delivery).toEqual({ orders: 3, charged: sum(ship), cost: '215.50', result: sum(ship - 215.5) });
    expect(r.previous).toMatchObject({ from: '2034-02-01', to: '2034-02-10', netSale: sum(Number(silent.grandTotal)) }); expect((await report('2034-02-01', '2034-02-10')).unknown.courier).toBe(1);
    expect(r.change.netSale).toBe('100.0'); expect((await report('2034-03-01', '2034-03-02')).change.netSale).toBeNull();
    const csv = (await admin.get('/admin/reports/net-profit/export.csv').query({ from: '2034-02-11', to: '2034-02-20' }).expect(200)).text; expect(csv).toContain('Pathao delivery fees,-175.50'); expect(csv).toContain(`Net profit,${r.netProfit}`);
    const trend = (await admin.get('/admin/reports/net-profit/trend').expect(200)).body; expect(trend).toHaveLength(6); expect(trend.at(-1).month).toBe(month); await (await staff(['STORE'])).get('/admin/reports/net-profit/trend').expect(403);
  });

  it('puts a confirmed online payment in the gateway wallet with its fee, and never fails the payment over a wallet', async () => {
    config.SSLCOMMERZ_STORE_ID = 'test'; config.SSLCOMMERZ_STORE_PASSWORD = 'test';
    const others = await t.db.financialAccount.findMany({ where: { type: 'GATEWAY', isActive: true }, select: { id: true } }); await t.db.financialAccount.updateMany({ where: { id: { in: others.map((x) => x.id) } }, data: { isActive: false } });
    try {
      const pay = async () => {
        const o = await placed(); await t.db.order.update({ where: { id: o.id }, data: { paymentMethod: 'sslcommerz', paymentStatus: 'UNPAID' } }); await t.db.payment.deleteMany({ where: { orderId: o.id } });
        const p = await t.db.payment.create({ data: { orderId: o.id, provider: 'sslcommerz', amount: o.grandTotal } }); const store = (Number(o.grandTotal) - 25).toFixed(2);
        vi.spyOn(sslcommerz, 'validate').mockResolvedValue({ valid: true, amountMinor: Math.round(Number(p.amount) * 100), currency: p.currency, transactionId: p.id, raw: { store_amount: store } });
        for (let i = 0; i < 2; i++) await t.raw().post('/api/v1/payments/sslcommerz/ipn').type('form').send({ tran_id: p.id, val_id: 'v' });
        expect((await t.db.order.findUniqueOrThrow({ where: { id: o.id } })).paymentStatus).toBe('PAID'); return { o, p, store };
      };
      const fees = async () => Number((await report(today, today)).gatewayFees); const before = await fees();
      const w = await wallet({ type: 'GATEWAY', openingBalance: '0' }); const a = await pay(); expect(await balance(w)).toBe(a.store); expect(await fees()).toBe(before + 25);
      await admin.post('/admin/accounts/closings').send({ accountId: w, day: today, countedBalance: a.store }).expect(201);
      const b = await pay(); expect(await balance(w)).toBe(a.store); // paid, but the wallet's day is closed: it waits in the list
      const list = (await admin.get('/admin/accounts/unplaced?perPage=200').expect(200)).body; expect(list.items.some((x: { id: string }) => x.id === b.p.id)).toBe(true);
      const other = await wallet({ type: 'GATEWAY', openingBalance: '0' }); await admin.post('/admin/accounts/unplaced/place').send({ type: 'payment', id: b.p.id, accountId: other }).expect(200); expect(await balance(other)).toBe(b.store);
      await admin.post('/admin/accounts/unplaced/place').send({ type: 'payment', id: b.p.id, accountId: other }).expect(409);
    } finally { config.SSLCOMMERZ_STORE_ID = undefined; config.SSLCOMMERZ_STORE_PASSWORD = undefined; vi.restoreAllMocks(); await t.db.financialAccount.updateMany({ where: { id: { in: others.map((x) => x.id) } }, data: { isActive: true } }); }
  });
});

describe('Money in no wallet', () => {
  it('lists each kind of record, places it once on its own day, and leaves reversed ones out', async () => {
    const w = await wallet(); const list = async () => (await admin.get('/admin/accounts/unplaced?perPage=200').expect(200)).body.items as { id: string; type: string }[]; const has = async (id: string) => (await list()).some((x) => x.id === id);
    const place = (type: string, id: string, c = admin) => c.post('/admin/accounts/unplaced/place').send({ type, id, accountId: w });
    const e = (await add({ amount: '70' }).expect(201)).body; const s = (await admin.post('/admin/suppliers').send({ name: uniq('EC Shop ') }).expect(201)).body;
    const [p, q] = await Promise.all([1, 2].map(async () => (await admin.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '30', method: 'CASH', confirmAdvance: true, paidAt: dayAt(-3) }).expect(201)).body as { id: string }));
    await admin.post(`/admin/supplier-payments/${q!.id}/reverse`).send({ note: 'x' }).expect(201);
    expect([await has(e.id), await has(p!.id), await has(q!.id)]).toEqual([true, true, false]);
    await place('expense', e.id, manager).expect(403); await place('expense', e.id).expect(200); const both = await Promise.all([1, 2].map(() => place('supplier-payment', p!.id))); expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await place('supplier-payment', q!.id).expect(409); await place('refund', 'none').expect(404);
    expect(await balance(w)).toBe('9900.00'); expect([await has(e.id), await has(p!.id)]).toEqual([false, false]);
    expect((await t.db.accountTransaction.findFirstOrThrow({ where: { referenceId: p!.id } })).occurredAt.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' })).toBe(dayAt(-3));
  });
});
