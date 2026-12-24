import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, productBody, uniq } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const password = 'Password123';
const as = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T22_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t22')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'T22 Employee', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const supplier = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/suppliers').send({ name: uniq('Shop '), ...o }).expect(201)).body;
const ledger = async (id: string) => (await admin.get(`/admin/suppliers/${id}/ledger`).expect(200)).body;
const pay = (supplierId: string, o: Record<string, unknown> = {}) => admin.post(`/admin/suppliers/${supplierId}/payments`).send({ amount: '100', method: 'CASH', ...o });
/** A Supplier we owe `owed` after one Purchase (on top of an opening balance of 0). */
const owing = async (owed: string, o: Record<string, unknown> = {}) => {
  const s = await supplier(); const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 0 })).expect(201)).body;
  const purchase = (await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [{ variantId: p.variants[0].id, quantity: 1, unitCost: owed, batchCode: uniq('B') }], ...o }).expect(201)).body;
  return { s, purchase };
};

describe('Pay a Supplier outside a Purchase', () => {
  it('takes the payment off the balance, keeps it on the ledger, gives a receipt and writes an audit entry', async () => {
    const { s, purchase } = await owing('500');
    const r = (await pay(s.id, { amount: '200', method: 'BKASH', reference: 'TX-77', note: 'Part payment' }).expect(201)).body;
    expect(r).toMatchObject({ supplier: { id: s.id, name: s.name }, amount: '200.00', method: 'BKASH', reference: 'TX-77', note: 'Part payment', balanceAfter: '300.00', isAdvance: false, reversalOfId: null, reversedBy: null });
    const l = await ledger(s.id);
    expect(l).toMatchObject({ totalPurchased: '500.00', totalPaid: '200.00', balanceToPay: '300.00', isAdvance: false });
    expect(l.lines.at(-1)).toMatchObject({ kind: 'PAYMENT', amount: '200.00', balance: '300.00', paymentId: r.id, reversed: false });
    // A later invoice on the same business day must not change a reprinted receipt.
    const { variantId } = purchase.lines[0];
    await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [{ variantId, quantity: 1, unitCost: '50', batchCode: uniq('B') }] }).expect(201);
    expect((await ledger(s.id)).balanceToPay).toBe('350.00');
    expect((await admin.get(`/admin/supplier-payments/${r.id}`).expect(200)).body).toMatchObject({ id: r.id, amount: '200.00', balanceAfter: '300.00', createdByName: expect.any(String) });
    await admin.get('/admin/supplier-payments/missing-id').expect(404);
    await admin.post('/admin/suppliers/missing-id/payments').send({ amount: '1', method: 'CASH' }).expect(404);
    expect(await t.db.auditLog.count({ where: { action: 'supplier.payment', entityId: r.id } })).toBe(1);
  });

  it('puts a back-dated payment on its own day and refuses a future date', async () => {
    const { s } = await owing('500');
    const r = (await pay(s.id, { amount: '50', paidAt: '2025-06-15' }).expect(201)).body;
    expect(r.paidAt).toBe('2025-06-15T06:00:00.000Z');
    expect(((await ledger(s.id)).lines as { kind: string; date: string }[]).find((x) => x.kind === 'PAYMENT')!.date).toBe('2025-06-15T06:00:00.000Z');
    expect((await pay(s.id, { paidAt: '2999-01-01' }).expect(400)).body.errors[0].path).toBe('paidAt');
  });

  it('rejects bad input with field errors and records nothing', async () => {
    const { s } = await owing('500');
    const err = async (body: Record<string, unknown>, path: string) => expect((await pay(s.id, body).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain(path);
    await err({ amount: '0' }, 'amount');
    await err({ amount: '0.00' }, 'amount');
    await err({ amount: '-5' }, 'amount');
    await err({ amount: 'ten' }, 'amount');
    await err({ amount: '10.505' }, 'amount');
    await err({ amount: '' }, 'amount');
    await err({ method: 'CHEQUE' }, 'method');
    await err({ method: 'BANK' }, 'reference');
    await err({ method: 'BKASH', reference: '  ' }, 'reference');
    await err({ paidAt: 'yesterday' }, 'paidAt');
    expect(await t.db.supplierPayment.count({ where: { supplierId: s.id } })).toBe(0);
    await pay(s.id, { method: 'BANK', reference: 'CHQ-1' }).expect(201);
    await pay(s.id, { method: 'CASH' }).expect(201);
  });

  it('asks for confirmation before more than the balance, then records an advance to the Supplier', async () => {
    const { s } = await owing('100');
    const refused = (await pay(s.id, { amount: '150' }).expect(409)).body;
    expect(refused).toMatchObject({ requiresConfirmation: true, balance: '100.00' });
    expect(await t.db.supplierPayment.count({ where: { supplierId: s.id } })).toBe(0);
    const r = (await pay(s.id, { amount: '150', confirmAdvance: true }).expect(201)).body;
    expect(r).toMatchObject({ balanceAfter: '-50.00', isAdvance: true });
    expect(await ledger(s.id)).toMatchObject({ balanceToPay: '-50.00', isAdvance: true, totalPaid: '150.00' });
    // Nothing is owed now, so any further payment is an advance and asks again.
    expect((await pay(s.id, { amount: '1' }).expect(409)).body).toMatchObject({ requiresConfirmation: true, balance: '-50.00' });
    expect((await t.db.auditLog.findFirstOrThrow({ where: { action: 'supplier.payment', entityId: r.id } })).after).toMatchObject({ advance: true, balanceAfter: '-50.00' });
  });

  it('lets only one of two payments entered together take the whole balance', async () => {
    const { s } = await owing('100');
    const results = await Promise.all([pay(s.id, { amount: '100' }), pay(s.id, { amount: '100' })]);
    expect(results.map((x) => x.status).sort()).toEqual([201, 409]);
    expect((await ledger(s.id)).balanceToPay).toBe('0.00');
  });

  it('never owes the built-in Opening stock Supplier, so it takes no payment', async () => {
    const opening = (await admin.get('/admin/suppliers').expect(200)).body.find((x: { isSystem: boolean }) => x.isSystem);
    await pay(opening.id, { confirmAdvance: true }).expect(409);
    expect(await t.db.supplierPayment.count({ where: { supplierId: opening.id } })).toBe(0);
  });
});

describe('Reverse a payment', () => {
  it('cancels it with a second row: both stay on the ledger, the balance returns, and it can be reversed only once', async () => {
    const { s } = await owing('500');
    const first = (await pay(s.id, { amount: '200', method: 'BANK', reference: 'CHQ-9' }).expect(201)).body;
    await admin.post(`/admin/supplier-payments/${first.id}/reverse`).send({}).expect(400);
    await admin.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: '   ' }).expect(400);
    const rev = (await admin.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: 'Entered against the wrong Supplier' }).expect(201)).body;
    expect(rev).toMatchObject({ amount: '-200.00', method: 'BANK', reference: 'CHQ-9', reversalOfId: first.id, balanceAfter: '500.00', supplier: { id: s.id } });
    const l = await ledger(s.id);
    expect(l).toMatchObject({ totalPurchased: '500.00', totalPaid: '0.00', balanceToPay: '500.00' });
    const rows = l.lines.filter((x: { paymentId: string | null }) => x.paymentId);
    expect(rows).toMatchObject([{ kind: 'PAYMENT', amount: '200.00', balance: '300.00', reversed: true, paymentId: first.id }, { kind: 'REVERSAL', amount: '200.00', balance: '500.00', reversed: false, paymentId: rev.id }]);
    expect(rows[1].note).toContain('Entered against the wrong Supplier');
    expect((await admin.get(`/admin/supplier-payments/${first.id}`).expect(200)).body.reversedBy).toMatchObject({ id: rev.id, note: 'Entered against the wrong Supplier' });
    // Once only, and a reversal is not itself reversible; the original row was never touched.
    await admin.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: 'again' }).expect(409);
    await admin.post(`/admin/supplier-payments/${rev.id}/reverse`).send({ note: 'undo the undo' }).expect(409);
    await admin.post('/admin/supplier-payments/missing-id/reverse').send({ note: 'x' }).expect(404);
    expect((await t.db.supplierPayment.findUniqueOrThrow({ where: { id: first.id } })).amount.toFixed(2)).toBe('200.00');
    expect(await t.db.supplierPayment.count({ where: { supplierId: s.id } })).toBe(2);
    expect(await t.db.auditLog.count({ where: { action: 'supplier.payment.reverse', entityId: first.id } })).toBe(1);
    // The Supplier can be paid again afterwards.
    expect((await pay(s.id, { amount: '500' }).expect(201)).body.balanceAfter).toBe('0.00');
  });

  it('lets only one of two reversals entered together through', async () => {
    const { s } = await owing('500'); const first = (await pay(s.id, { amount: '200' }).expect(201)).body;
    const results = await Promise.all([1, 2].map(() => admin.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: 'oops' })));
    expect(results.map((x) => x.status).sort()).toEqual([201, 409]);
    expect((await ledger(s.id)).balanceToPay).toBe('500.00');
  });

  it("puts a Purchase's balance back when its paid-now payment is reversed", async () => {
    const { s, purchase } = await owing('400', { paidNow: '150', paymentMethod: 'CASH' });
    expect((await admin.get(`/admin/purchases/${purchase.id}`).expect(200)).body).toMatchObject({ paid: '150.00', balance: '250.00' });
    await admin.post(`/admin/supplier-payments/${purchase.payments[0].id}/reverse`).send({ note: 'Counted twice' }).expect(201);
    expect((await admin.get(`/admin/purchases/${purchase.id}`).expect(200)).body).toMatchObject({ paid: '0.00', balance: '400.00' });
    expect((await admin.get('/admin/purchases').query({ supplierId: s.id }).expect(200)).body.items[0]).toMatchObject({ total: '400.00', paid: '0.00' });
    expect(await ledger(s.id)).toMatchObject({ totalPaid: '0.00', balanceToPay: '400.00' });
  });
});

describe('Payable report', () => {
  it('lists each Supplier with a balance, adds up to the total, and leaves out settled and Opening stock Suppliers', async () => {
    const owed = await owing('300'); const settled = await owing('80'); await pay(settled.s.id, { amount: '80' }).expect(201);
    const advance = await owing('50'); await pay(advance.s.id, { amount: '70', confirmAdvance: true }).expect(201);
    const reversed = await owing('120'); const wrong = (await pay(reversed.s.id, { amount: '120' }).expect(201)).body;
    await admin.post(`/admin/supplier-payments/${wrong.id}/reverse`).send({ note: 'Wrong day' }).expect(201);
    const r = (await admin.get('/admin/reports/payable').expect(200)).body as { rows: { id: string; balance: string; isAdvance: boolean }[]; totals: Record<string, unknown> };
    const row = (id: string) => r.rows.find((x) => x.id === id);
    expect(row(owed.s.id)).toMatchObject({ name: owed.s.name, totalPurchased: '300.00', totalPaid: '0.00', balance: '300.00', isAdvance: false });
    expect(row(advance.s.id)).toMatchObject({ balance: '-20.00', isAdvance: true });
    expect(row(reversed.s.id)).toMatchObject({ totalPaid: '0.00', balance: '120.00' });
    expect(row(settled.s.id)).toBeUndefined();
    expect(r.rows.every((x) => x.id !== 'opening')).toBe(true);
    const cents = (v: string) => Math.round(Number(v) * 100);
    const sum = r.rows.reduce((n, x) => n + cents(x.balance), 0);
    const toPay = r.rows.filter((x) => !x.isAdvance).reduce((n, x) => n + cents(x.balance), 0);
    expect(r.totals).toMatchObject({ suppliers: r.rows.length, balance: (sum / 100).toFixed(2), toPay: (toPay / 100).toFixed(2), advance: ((toPay - sum) / 100).toFixed(2) });
    // Every row agrees with that Supplier's own ledger.
    for (const x of r.rows) expect((await ledger(x.id)).balanceToPay).toBe(x.balance);
  });

  it('exports the same rows as CSV with a total line, and audits the export', async () => {
    const { s } = await owing('75.50');
    const res = await admin.get('/admin/reports/payable/export.csv').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="supplier-payable.csv"');
    const lines = res.text.replace(/^\ufeff/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Supplier,Phone,Opening balance,Purchased,Paid,Returned,Balance,Status');
    expect(lines.find((x) => x.startsWith(s.name))).toBe(`${s.name},,0.00,75.50,0.00,0.00,75.50,To pay`);
    const report = (await admin.get('/admin/reports/payable').expect(200)).body;
    expect(lines.at(-1)).toBe(`Total,,,,,,${report.totals.balance},"To pay ${report.totals.toPay}, advance ${report.totals.advance}"`);
    expect(lines).toHaveLength(report.rows.length + 2);
    expect(await t.db.auditLog.count({ where: { action: 'supplier.payable.export' } })).toBeGreaterThanOrEqual(1);
  });
});

describe('Permissions', () => {
  it('splits viewing from paying, and keeps the report behind the ledger permission', async () => {
    const { s } = await owing('300'); const first = (await pay(s.id, { amount: '100' }).expect(201)).body;
    const viewer = await as([P.LEDGER_VIEW]);
    await viewer.get(`/admin/supplier-payments/${first.id}`).expect(200);
    await viewer.get('/admin/reports/payable').expect(200);
    await viewer.get('/admin/reports/payable/export.csv').expect(200);
    await viewer.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '10', method: 'CASH' }).expect(403);
    await viewer.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: 'x' }).expect(403);

    const payer = await as([P.LEDGER_PAY]);
    await payer.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '10', method: 'CASH' }).expect(201);
    await payer.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: 'x' }).expect(201);
    await payer.get(`/admin/supplier-payments/${first.id}`).expect(403);
    await payer.get('/admin/reports/payable').expect(403);
    await payer.get('/admin/reports/payable/export.csv').expect(403);

    const reporter = await as([P.REPORT_VIEW]);
    await reporter.get('/admin/reports/payable').expect(403);
    await reporter.get('/admin/reports/payable/export.csv').expect(403);
    await reporter.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '10', method: 'CASH' }).expect(403);

    const anon = t.client();
    await anon.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '10', method: 'CASH' }).expect(401);
    await anon.post(`/admin/supplier-payments/${first.id}/reverse`).send({ note: 'x' }).expect(401);
    await anon.get(`/admin/supplier-payments/${first.id}`).expect(401);
    await anon.get('/admin/reports/payable').expect(401);
    await anon.get('/admin/reports/payable/export.csv').expect(401);
  });
});

describe('Wallets, terms and history', () => {
  const at = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
  const wallet = async () => (await admin.post('/admin/accounts/wallets').send({ name: uniq('T22 Wallet '), type: 'BANK', openingBalance: '1000', openingDate: at(-90) }).expect(201)).body.id as string;
  const balance = async (id: string) => (await admin.get(`/admin/accounts/wallets/${id}`).expect(200)).body.balance as string;
  const rowOf = async (id: string) => (await admin.get('/admin/reports/payable').expect(200)).body.rows.find((r: { id: string }) => r.id === id);

  it('a payment and the paid-now of a Purchase leave the chosen wallet; a reversal returns the money', async () => {
    const w = await wallet(); const { s } = await owing('500', { paidNow: '150', paymentMethod: 'NAGAD', paymentReference: 'N1', accountId: w });
    expect(await balance(w)).toBe('850.00');
    const r = (await pay(s.id, { amount: '50.50', method: 'NAGAD', reference: 'N2', accountId: w }).expect(201)).body; expect(r.account.id).toBe(w); expect(await balance(w)).toBe('799.50');
    await pay(s.id, { amount: '1', accountId: 'nope' }).expect(400);
    await admin.post(`/admin/supplier-payments/${r.id}/reverse`).send({ note: 'Bounced' }).expect(201); expect(await balance(w)).toBe('850.00');
    const get = async (q: object) => (await admin.get('/admin/supplier-payments').query({ supplierId: s.id, ...q }).expect(200)).body;
    expect(await get({})).toMatchObject({ total: 3, totalAmount: '150.00' }); expect(await get({ q: 'N2', method: 'NAGAD', accountId: w })).toMatchObject({ total: 2, totalAmount: '0.00' });
    expect((await get({ to: at(-1) })).total).toBe(0);
    expect((await admin.get('/admin/supplier-payments/export.csv').query({ supplierId: s.id }).expect(200)).text).toContain('Payment (reversed)');
    await (await as([P.PRODUCT_VIEW])).get('/admin/supplier-payments').expect(403);
  });

  it('pays the oldest invoice first when it says how old the debt is and what is overdue', async () => {
    const s = await supplier({ creditDays: 15 }); const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 0 })).expect(201)).body;
    const buy = (purchasedAt: string, unitCost: string) => admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt, lines: [{ variantId: p.variants[0].id, quantity: 1, unitCost, batchCode: uniq('B') }] }).expect(201);
    await buy(at(-40), '300'); await buy(at(-20), '200'); await buy(at(-5), '100');
    expect(await rowOf(s.id)).toMatchObject({ balance: '600.00', oldestDays: 40, overdue: '500.00', creditDays: 15 });
    await pay(s.id, { amount: '350' }).expect(201);
    const r = await rowOf(s.id);
    expect(r).toMatchObject({ balance: '250.00', oldestDays: 20, overdue: '150.00' });
    expect(r.open.map((o: { remaining: string; dueInDays: number }) => [o.remaining, o.dueInDays])).toEqual([['150.00', -5], ['100.00', 10]]);
    await admin.put(`/admin/suppliers/${s.id}`).send({ name: s.name, creditDays: null }).expect(200); expect(await rowOf(s.id)).toMatchObject({ overdue: '0.00', creditDays: null });
    expect((await admin.get('/admin/reports/payable/invoices.csv').expect(200)).text).toContain(s.name);
    await admin.put(`/admin/suppliers/${s.id}`).send({ name: s.name, creditDays: 400 }).expect(400);
  });

  describe('with payments made on a Purchase', () => {
    type Row = { balance: string; oldestDays: number | null; overdue: string; open: { purchaseId: string | null; label: string; ageDays: number; total: string; remaining: string; dueInDays: number | null }[] };
    /** The payable row, after checking that its open debts add up to the balance. */
    const checked = async (id: string): Promise<Row> => {
      const r = await rowOf(id) as Row; const cents = (v: string) => Math.round(Number(v) * 100);
      expect(r.open.reduce((n, o) => n + cents(o.remaining), 0)).toBe(cents(r.balance)); return r;
    };
    const buyer = async (o: Record<string, unknown> = {}) => {
      const s = await supplier({ creditDays: 15, ...o }); const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 0 })).expect(201)).body;
      const buy = async (days: number, unitCost: string, paidNow?: string) => (await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: at(-days), lines: [{ variantId: p.variants[0].id, quantity: 1, unitCost, batchCode: uniq('B') }], ...(paidNow ? { paidNow, paymentMethod: 'CASH' } : {}) }).expect(201)).body as { id: string };
      return { s, buy };
    };
    const left = (r: Row) => r.open.map((o) => [o.purchaseId, o.remaining]);

    it('lists the earlier unpaid Purchase, not the later one paid in full', async () => {
      const { s, buy } = await buyer();
      await buy(30, '200', '200'); const unpaid = await buy(20, '2400'); await buy(5, '13500', '13500');
      const r = await checked(s.id);
      expect(r).toMatchObject({ balance: '2400.00', oldestDays: 20, overdue: '2400.00' });
      expect(r.open).toMatchObject([{ purchaseId: unpaid.id, ageDays: 20, dueInDays: -5, total: '2400.00', remaining: '2400.00' }]);
    });

    it('ages the debt from the unpaid Purchase when the older one is paid', async () => {
      const { s, buy } = await buyer();
      await buy(40, '500', '500'); const part = await buy(5, '300', '100');
      const r = await checked(s.id);
      expect(r).toMatchObject({ balance: '200.00', oldestDays: 5, overdue: '0.00' }); expect(left(r)).toEqual([[part.id, '200.00']]);
    });

    it('reopens the Purchase whose own payment is reversed', async () => {
      const { s, buy } = await buyer();
      const a = await buy(20, '300'); const b = await buy(5, '700', '700');
      expect(left(await checked(s.id))).toEqual([[a.id, '300.00']]);
      const paid = await t.db.supplierPayment.findFirstOrThrow({ where: { purchaseId: b.id } });
      await admin.post(`/admin/supplier-payments/${paid.id}/reverse`).send({ note: 'Bounced' }).expect(201);
      expect(left(await checked(s.id))).toEqual([[a.id, '300.00'], [b.id, '700.00']]);
    });

    it('spends unlinked payments on the oldest remaining debt, the opening balance included', async () => {
      const { s, buy } = await buyer({ openingBalance: '100' });
      const a = await buy(20, '300'); await buy(10, '400', '400'); const c = await buy(5, '500', '50.50');
      expect(left(await checked(s.id))).toEqual([[a.id, '300.00'], [c.id, '449.50'], [null, '100.00']]);
      await pay(s.id, { amount: '350.25' }).expect(201);
      expect(left(await checked(s.id))).toEqual([[c.id, '399.25'], [null, '100.00']]);
      const last = (await pay(s.id, { amount: '420' }).expect(201)).body;
      expect(left(await checked(s.id))).toEqual([[null, '79.25']]);
      await admin.post(`/admin/supplier-payments/${last.id}/reverse`).send({ note: 'Wrong' }).expect(201);
      expect(left(await checked(s.id))).toEqual([[c.id, '399.25'], [null, '100.00']]);
    });
  });
});
