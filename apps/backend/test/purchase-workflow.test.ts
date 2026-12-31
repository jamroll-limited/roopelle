import { DEFAULT_ROLES, PERMISSIONS as P, type PurchaseDetailDTO, type PurchaseListDTO } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { approvePurchase, boot, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const password = 'Password123';
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const today = day();
const signIn = async (roles: string[]) => {
  const email = `${uniq('pw')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Workflow Employee', email, password, roles }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
const as = async (permissions: string[]) => signIn([(await admin.post('/admin/roles').send({ name: uniq('PW_').toUpperCase(), permissions }).expect(201)).body.name]);
const supplier = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/suppliers').send({ name: uniq('Shop '), ...o }).expect(201)).body as { id: string; name: string };
const variant = async (stockQuantity = 0) => (await admin.post('/admin/products').send(productBody({}, { stockQuantity })).expect(201)).body.variants[0].id as string;
const openingId = async () => (await admin.get('/admin/suppliers').expect(200)).body.find((s: { isSystem: boolean }) => s.isSystem).id as string;
const line = (variantId: string, quantity = 10, unitCost = '25', o: Record<string, unknown> = {}) => ({ variantId, quantity, unitCost, batchCode: uniq('B'), ...o });
const invoice = async (supplierId: string, lines: unknown[], o: Record<string, unknown> = {}, c: TestClient = admin) => (await c.post('/admin/purchases').send({ supplierId, purchasedAt: today, lines, ...o }).expect(201)).body as PurchaseDetailDTO;
const step = (id: string, name: 'receive' | 'qa' | 'approve' | 'cancel', body: object = {}, c: TestClient = admin) => c.post(`/admin/purchases/${id}/${name}`).send(body);
/** A quality check of every line; `damaged` is the damaged units by line index. */
const check = (p: PurchaseDetailDTO, damaged: Record<number, number> = {}) => ({ lines: p.lines.map((l, i) => ({ lineId: l.id, damagedQuantity: damaged[i] ?? 0, ...(damaged[i] ? { note: 'Broken cap' } : {}) })) });
const detail = async (id: string) => (await admin.get(`/admin/purchases/${id}`).expect(200)).body as PurchaseDetailDTO;
const ledger = async (id: string) => (await admin.get(`/admin/suppliers/${id}/ledger`).expect(200)).body;
/** Everything an approval may change for a variant. */
const stockOf = async (variantId: string) => {
  const [inv, v, batches, movements] = await Promise.all([
    t.db.inventory.findUniqueOrThrow({ where: { variantId } }), t.db.productVariant.findUniqueOrThrow({ where: { id: variantId } }),
    t.db.stockBatch.count({ where: { variantId } }), t.db.stockMovement.count({ where: { variantId } }),
  ]);
  return { onHand: inv.quantity, cost: v.costPrice?.toFixed(2) ?? null, batches, movements };
};
const EMPTY = { onHand: 0, cost: null, batches: 0, movements: 0 };
/** Nothing of an unapproved Purchase shows as debt: not on the ledger, the payable report, or the Purchase report. */
const expectNoDebt = async (supplierId: string) => {
  expect(await ledger(supplierId)).toMatchObject({ totalPurchased: '0.00', totalPaid: '0.00', balanceToPay: '0.00', lines: [{ kind: 'OPENING' }] });
  expect((await admin.get('/admin/reports/payable').expect(200)).body.rows.some((r: { id: string }) => r.id === supplierId)).toBe(false);
  expect((await admin.get('/admin/reports/purchases').query({ supplierId }).expect(200)).body.totals).toEqual({ purchases: 0, units: 0, total: '0.00' });
  expect(await t.db.supplierPayment.count({ where: { supplierId } })).toBe(0);
};
const kinds = (p: PurchaseDetailDTO) => p.activities.map((a) => a.kind);

describe('Invoice, received, checked, approved', () => {
  it('changes stock, cost price and debt only on approval', async () => {
    const s = await supplier(); const [a, b] = [await variant(), await variant()];
    const p = await invoice(s.id, [line(a, 10, '25.50', { batchCode: 'A-1', expiresAt: '2031-06-30' }), line(b, 4, '100')]);
    expect(p).toMatchObject({ status: 'INVOICED', total: '655.00', paid: '0.00', balance: '0.00', approvedAt: null, receivedAt: null });
    expect(p.lines).toMatchObject([{ batchId: null, qaStatus: 'PENDING' }, { batchId: null, qaStatus: 'PENDING' }]);
    const untouched = async () => { expect(await stockOf(a)).toEqual(EMPTY); expect(await stockOf(b)).toEqual(EMPTY); await expectNoDebt(s.id); };
    await untouched();
    expect((await step(p.id, 'receive', { note: 'Two cartons' }).expect(200)).body).toMatchObject({ status: 'RECEIVED', receivedByName: expect.any(String), receivedAt: expect.any(String) });
    await untouched();
    expect((await step(p.id, 'qa', check(p)).expect(200)).body).toMatchObject({ status: 'QA_PASSED', qaVerifiedAt: expect.any(String), lines: [{ qaStatus: 'PASSED' }, { qaStatus: 'PASSED' }] });
    await untouched();

    const done = (await step(p.id, 'approve', { note: 'Good price' }).expect(200)).body as PurchaseDetailDTO;
    expect(done).toMatchObject({ status: 'APPROVED', approvedByName: expect.any(String), paid: '0.00', balance: '655.00' });
    expect(await stockOf(a)).toEqual({ onHand: 10, cost: '25.50', batches: 1, movements: 1 }); expect(await stockOf(b)).toEqual({ onHand: 4, cost: '100.00', batches: 1, movements: 1 });
    const batch = await t.db.stockBatch.findUniqueOrThrow({ where: { id: done.lines[0].batchId! } });
    expect(batch).toMatchObject({ variantId: a, code: 'A-1', quantity: 10, supplierId: s.id }); expect(batch.expiresAt?.toISOString().slice(0, 10)).toBe('2031-06-30');
    expect(await ledger(s.id)).toMatchObject({ totalPurchased: '655.00', balanceToPay: '655.00', lines: [{ kind: 'OPENING' }, { kind: 'PURCHASE', purchaseId: p.id }] });
    expect((await admin.get('/admin/reports/purchases').query({ supplierId: s.id }).expect(200)).body.totals).toEqual({ purchases: 1, units: 14, total: '655.00' });

    expect(kinds(done)).toEqual(['INVOICED', 'RECEIVED', 'QA_PASSED', 'APPROVED']);
    expect(done.activities.every((x) => x.actorName)).toBe(true); expect(done.activities[1].note).toBe('Two cartons');
    const audit = await t.db.auditLog.findMany({ where: { entityType: 'Purchase', entityId: p.id }, select: { action: true } });
    expect(audit.map((x) => x.action).sort()).toEqual(['purchase.approve', 'purchase.create', 'purchase.qa', 'purchase.receive']);
  });

  it('records the chosen employee as the receiver, and who entered it', async () => {
    const s = await supplier(); const v = await variant(); const make = async (name: string, status = 'ACTIVE') => (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name, email: `${uniq('rc')}@test.local`, password, status, roles: ['STORE'] }).expect(201)).body.id as string;
    const karim = await make('Karim Receiver'); const gone = await make('Gone Receiver', 'DISABLED'); const customer = await t.db.user.create({ data: { name: 'Shopper' } });
    const list = (await admin.get('/admin/purchases/receivers').expect(200)).body as { id: string }[];
    expect(list).toContainEqual({ id: karim, name: 'Karim Receiver', roles: ['STORE'] }); expect(list.some((x) => x.id === gone || x.id === customer.id)).toBe(false);
    const p = await invoice(s.id, [line(v)]);
    for (const receivedById of [gone, customer.id, 'nope']) expect((await step(p.id, 'receive', { receivedById }).expect(400)).body.errors[0].path).toBe('receivedById');
    expect((await detail(p.id)).status).toBe('INVOICED');
    const r = (await step(p.id, 'receive', { receivedById: karim }).expect(200)).body as PurchaseDetailDTO;
    expect(r).toMatchObject({ status: 'RECEIVED', receivedByName: 'Karim Receiver' });
    expect(r.activities.at(-1)).toMatchObject({ kind: 'RECEIVED', meta: { receivedBy: 'Karim Receiver' } }); expect(r.activities.at(-1)!.actorName).not.toBe('Karim Receiver');
    await (await as([P.PURCHASE_VIEW])).get('/admin/purchases/receivers').expect(403);
  });

  it('makes a sold-out product available on the store at approval, not before', async () => {
    const s = await supplier(); const v = await variant(); const { productId } = await t.db.productVariant.findUniqueOrThrow({ where: { id: v } });
    const inStock = async () => (await t.client().get('/products').query({ ids: productId, inStock: 'true' }).expect(200)).body.items.length;
    const p = await invoice(s.id, [line(v)]); expect(await inStock()).toBe(0);
    await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p)).expect(200); expect(await inStock()).toBe(0);
    await step(p.id, 'approve').expect(200); expect(await inStock()).toBe(1);
  });

  it('pays the Supplier with the approval, from the chosen wallet and never above the total', async () => {
    const w = (await admin.post('/admin/accounts/wallets').send({ name: uniq('PW Wallet '), type: 'BANK', openingBalance: '1000', openingDate: day(-30) }).expect(201)).body.id as string;
    const balance = async () => (await admin.get(`/admin/accounts/wallets/${w}`).expect(200)).body.balance;
    const s = await supplier(); const v = await variant(); const pay = { paidNow: '100', paymentMethod: 'BANK', paymentReference: 'CHQ-1', accountId: w };
    // Money cannot leave with the invoice.
    expect((await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [line(v)], ...pay }).expect(400)).body.errors[0].path).toBe('paidNow');
    const p = await invoice(s.id, [line(v)]); await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p)).expect(200);
    expect((await step(p.id, 'approve', { ...pay, paidNow: '250.01' }).expect(400)).body.errors[0].path).toBe('paidNow');
    await step(p.id, 'approve', { ...pay, accountId: 'nope' }).expect(400);
    // A refused payment undoes the whole approval.
    expect((await detail(p.id)).status).toBe('QA_PASSED'); expect(await stockOf(v)).toEqual(EMPTY); expect(await balance()).toBe('1000.00'); await expectNoDebt(s.id);
    const done = (await step(p.id, 'approve', pay).expect(200)).body as PurchaseDetailDTO;
    expect(done).toMatchObject({ paid: '100.00', balance: '150.00', payments: [{ amount: '100.00', method: 'BANK', reference: 'CHQ-1' }] });
    expect(done.activities.at(-1)).toMatchObject({ kind: 'APPROVED', meta: { paid: '100.00' } });
    expect(await balance()).toBe('900.00');
    expect((await ledger(s.id)).lines).toMatchObject([{ kind: 'OPENING' }, { kind: 'PURCHASE', balance: '250.00' }, { kind: 'PAYMENT', balance: '150.00' }]);
    // The linked payment is still reversed the usual way.
    await admin.post(`/admin/supplier-payments/${done.payments[0].id}/reverse`).send({ note: 'Bounced' }).expect(201);
    expect(await balance()).toBe('1000.00'); expect(await detail(p.id)).toMatchObject({ status: 'APPROVED', balance: '250.00' });
  });

  it('keeps an earlier receipt as printed when an invoice of the same day is approved after it', async () => {
    const s = await supplier({ openingBalance: '500' }); const p = await invoice(s.id, [line(await variant())]);
    const receipt = (await admin.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '200', method: 'CASH' }).expect(201)).body;
    expect(receipt.balanceAfter).toBe('300.00');
    await approvePurchase(admin, p.id);
    expect((await admin.get(`/admin/supplier-payments/${receipt.id}`).expect(200)).body.balanceAfter).toBe('300.00');
    expect((await ledger(s.id)).balanceToPay).toBe('550.00');
  });

  it('leaves the Purchase waiting and writes nothing when a line cannot enter stock', async () => {
    const s = await supplier(); const [good, bad] = [await variant(), await variant()];
    const p = await invoice(s.id, [line(good), line(bad)]); await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p)).expect(200);
    await t.db.inventory.delete({ where: { variantId: bad } });
    expect((await step(p.id, 'approve', { paidNow: '10' }).expect(400)).body.errors[0].path).toBe('lines.1.variantId');
    expect(await stockOf(good)).toEqual(EMPTY); expect((await detail(p.id)).status).toBe('QA_PASSED'); await expectNoDebt(s.id);
  });
});

describe('Damaged products', () => {
  it('leaves the damaged units out: only the good ones enter stock and are owed', async () => {
    const s = await supplier(); const [a, b] = [await variant(), await variant()];
    const p = await invoice(s.id, [line(a, 10, '20'), line(b, 5, '40')]); expect(p).toMatchObject({ total: '400.00', orderedTotal: '400.00', stage: 'INVOICED' });
    await step(p.id, 'receive').expect(200);
    const checked = (await step(p.id, 'qa', check(p, { 0: 2 })).expect(200)).body as PurchaseDetailDTO;
    expect(checked).toMatchObject({ status: 'QA_PASSED', stage: 'QA_PASSED', total: '360.00', orderedTotal: '400.00', qaVerifiedAt: expect.any(String), qaVerifiedByName: expect.any(String), lines: [{ quantity: 10, qaStatus: 'DAMAGED', damagedQuantity: 2, qaNote: 'Broken cap', lineTotal: '160.00' }, { quantity: 5, qaStatus: 'PASSED', damagedQuantity: 0, lineTotal: '200.00' }] });
    expect(checked.activities.at(-1)).toMatchObject({ kind: 'QA_PASSED', meta: { lines: [{ lineId: p.lines[0].id, quantity: 2, of: 10, note: 'Broken cap' }] } });
    expect(await stockOf(a)).toEqual(EMPTY); expect(await stockOf(b)).toEqual(EMPTY); await expectNoDebt(s.id);

    const done = (await step(p.id, 'approve').expect(200)).body as PurchaseDetailDTO;
    expect(done).toMatchObject({ status: 'APPROVED', stage: 'PAYMENT_PENDING', total: '360.00', paid: '0.00', balance: '360.00' });
    expect(await stockOf(a)).toEqual({ onHand: 8, cost: '20.00', batches: 1, movements: 1 }); expect(await stockOf(b)).toEqual({ onHand: 5, cost: '40.00', batches: 1, movements: 1 });
    expect((await ledger(s.id)).balanceToPay).toBe('360.00');
    expect((await admin.get('/admin/reports/purchases').query({ supplierId: s.id }).expect(200)).body.totals).toEqual({ purchases: 1, units: 13, total: '360.00' });
    expect((await admin.get('/admin/purchases').query({ supplierId: s.id }).expect(200)).body.items).toMatchObject([{ units: 13, total: '360.00', balance: '360.00', stage: 'PAYMENT_PENDING' }]);
    expect((await admin.get(`/admin/inventory/${a}/stock-card`).expect(200)).body.batches).toMatchObject([{ quantity: 8, purchasedQty: 8 }]);
    expect(kinds(done)).toEqual(['INVOICED', 'RECEIVED', 'QA_PASSED', 'APPROVED']);
  });

  it('makes no Batch for a line that is damaged altogether, and puts nothing in stock when every line is', async () => {
    const s = await supplier(); const [a, b] = [await variant(), await variant()];
    const p = await invoice(s.id, [line(a, 3), line(b, 4)]); await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p, { 0: 3 })).expect(200);
    const done = (await step(p.id, 'approve').expect(200)).body as PurchaseDetailDTO;
    expect(done).toMatchObject({ total: '100.00', lines: [{ batchId: null }, { batchId: expect.any(String) }] }); expect(await stockOf(a)).toEqual(EMPTY); expect((await stockOf(b)).onHand).toBe(4);
    const none = await invoice(s.id, [line(a, 3)]); await step(none.id, 'receive').expect(200); await step(none.id, 'qa', check(none, { 0: 3 })).expect(200);
    expect((await step(none.id, 'approve').expect(409)).body.message).toMatch(/Every unit was damaged/);
    await step(none.id, 'cancel', { reason: 'All broken' }).expect(200); expect(await stockOf(a)).toEqual(EMPTY);
  });

  it('records the chosen employee as the checker', async () => {
    const id = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Nibir Checker', email: `${uniq('qc')}@test.local`, password, roles: ['STORE'] }).expect(201)).body.id as string;
    const p = await invoice((await supplier()).id, [line(await variant())]); await step(p.id, 'receive').expect(200);
    expect((await step(p.id, 'qa', { ...check(p), verifiedById: 'nope' }).expect(400)).body.errors[0].path).toBe('verifiedById');
    const r = (await step(p.id, 'qa', { ...check(p), verifiedById: id }).expect(200)).body as PurchaseDetailDTO;
    expect(r.qaVerifiedByName).toBe('Nibir Checker'); expect(r.activities.at(-1)).toMatchObject({ meta: { verifiedBy: 'Nibir Checker' } });
  });

  it('refuses a check that misses a line, repeats one, names another or counts more damaged than bought', async () => {
    const p = await invoice((await supplier()).id, [line(await variant()), line(await variant())]); const [x, y] = p.lines.map((l) => ({ lineId: l.id, damagedQuantity: 0 }));
    await step(p.id, 'receive').expect(200);
    for (const [lines, path] of [
      [[x], 'lines'], [[], 'lines'], [[x, x], 'lines.1.lineId'], [[x, y, { lineId: 'other', damagedQuantity: 0 }], 'lines.2.lineId'],
      [[x, { ...y, damagedQuantity: 11 }], 'lines.1.damagedQuantity'], [[x, { ...y, damagedQuantity: -1 }], 'lines.1.damagedQuantity'], [[x, { ...y, damagedQuantity: 1.5 }], 'lines.1.damagedQuantity'],
    ] as const) expect((await step(p.id, 'qa', { lines }).expect(400)).body.errors[0].path).toBe(path);
    expect(await detail(p.id)).toMatchObject({ status: 'RECEIVED', lines: [{ qaStatus: 'PENDING' }, { qaStatus: 'PENDING' }] });
    // Every unit of a line may be damaged.
    await step(p.id, 'qa', check(p, { 1: 10 })).expect(200);
  });
});

describe('Paying a Purchase', () => {
  const bought = async (supplierId: string, purchasedAt = today) => { const p = await invoice(supplierId, [line(await variant())], { purchasedAt }); return (await approvePurchase(admin, p.id)) as PurchaseDetailDTO; };
  const pay = (supplierId: string, body: object) => admin.post(`/admin/suppliers/${supplierId}/payments`).send({ method: 'CASH', ...body });

  it('closes when it is paid in full, and opens again when a payment is reversed', async () => {
    const s = await supplier(); const old = await bought(s.id, day(-5)); const p = await bought(s.id);
    // Paid for this Purchase, not the older debt.
    await pay(s.id, { purchaseId: p.id, amount: '100' }).expect(201);
    expect(await detail(p.id)).toMatchObject({ stage: 'PAYMENT_PENDING', paid: '100.00', balance: '150.00' });
    expect((await pay(s.id, { purchaseId: p.id, amount: '150.01' }).expect(400)).body.errors[0].path).toBe('amount');
    const last = (await pay(s.id, { purchaseId: p.id, amount: '150' }).expect(201)).body; expect(last.purchase).toMatchObject({ id: p.id });
    expect(await detail(p.id)).toMatchObject({ status: 'APPROVED', stage: 'CLOSED', paid: '250.00', balance: '0.00' }); expect(await detail(old.id)).toMatchObject({ stage: 'PAYMENT_PENDING', balance: '250.00' });
    await pay(s.id, { purchaseId: p.id, amount: '1' }).expect(409);
    await admin.post(`/admin/supplier-payments/${last.id}/reverse`).send({ note: 'Bounced' }).expect(201);
    expect(await detail(p.id)).toMatchObject({ stage: 'PAYMENT_PENDING', balance: '150.00' });
  });

  it('counts a payment to the Supplier on the oldest Purchase first, like the payable report', async () => {
    const s = await supplier(); const old = await bought(s.id, day(-5)); const p = await bought(s.id);
    await pay(s.id, { amount: '300' }).expect(201);
    expect(await detail(old.id)).toMatchObject({ stage: 'CLOSED', balance: '0.00' }); expect(await detail(p.id)).toMatchObject({ stage: 'PAYMENT_PENDING', paid: '50.00', balance: '200.00' });
  });

  it('refuses another Supplier’s Purchase and one that is not in stock', async () => {
    const s = await supplier(); const p = await bought((await supplier()).id); await pay(s.id, { purchaseId: p.id, amount: '10' }).expect(404);
    const waiting = await invoice(s.id, [line(await variant())]); await pay(s.id, { purchaseId: waiting.id, amount: '10' }).expect(409);
  });
});

describe('Steps in order, once', () => {
  it('approves once: a second or simultaneous approval gets 409 and adds no stock, payment or debt', async () => {
    const s = await supplier(); const v = await variant(); const p = await invoice(s.id, [line(v)]);
    await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p)).expect(200);
    const results = await Promise.all([1, 2, 3].map(() => step(p.id, 'approve', { paidNow: '50' })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await step(p.id, 'approve').expect(409)).body.message).toMatch(/already in stock/);
    expect(await stockOf(v)).toEqual({ onHand: 10, cost: '25.00', batches: 1, movements: 1 });
    expect(await ledger(s.id)).toMatchObject({ totalPurchased: '250.00', totalPaid: '50.00', balanceToPay: '200.00' });
    expect(kinds(await detail(p.id)).filter((k) => k === 'APPROVED')).toHaveLength(1);
  });

  it('lets only one of an approval and a cancellation entered together through', async () => {
    const s = await supplier(); const v = await variant(); const p = await invoice(s.id, [line(v)]);
    await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p)).expect(200);
    const results = await Promise.all([step(p.id, 'approve'), step(p.id, 'cancel', { reason: 'Changed my mind' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const { status } = await detail(p.id); expect((await stockOf(v)).onHand).toBe(status === 'APPROVED' ? 10 : 0);
  });

  it('refuses a step that is not the next one, and an unknown Purchase', async () => {
    const p = await invoice((await supplier()).id, [line(await variant())]);
    for (const x of ['qa', 'approve'] as const) await step(p.id, x, x === 'qa' ? check(p) : {}).expect(409);
    await step(p.id, 'receive').expect(200);
    for (const x of ['receive', 'approve'] as const) await step(p.id, x).expect(409);
    await step('missing-id', 'approve').expect(404); await step('missing-id', 'receive').expect(404); await step('missing-id', 'cancel', { reason: 'x' }).expect(404);
    expect(kinds(await detail(p.id))).toEqual(['INVOICED', 'RECEIVED']);
  });
});

describe('Cancelling before approval', () => {
  it('is allowed at every step up to approval, needs a reason, and never touches stock or money', async () => {
    const s = await supplier(); const v = await variant();
    const reach = async (n: number) => {
      const p = await invoice(s.id, [line(v)]);
      if (n > 0) await step(p.id, 'receive').expect(200);
      if (n > 1) await step(p.id, 'qa', check(p, n === 2 ? { 0: 3 } : {})).expect(200);
      return p;
    };
    for (const n of [0, 1, 2, 3]) {
      const p = await reach(n); await step(p.id, 'cancel').expect(400);
      expect((await step(p.id, 'cancel', { reason: 'Supplier took it back' }).expect(200)).body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Supplier took it back', cancelledByName: expect.any(String), balance: '0.00' });
      for (const x of ['receive', 'approve'] as const) await step(p.id, x).expect(409);
      await step(p.id, 'cancel', { reason: 'again' }).expect(409);
    }
    expect(await stockOf(v)).toEqual(EMPTY); await expectNoDebt(s.id);
    const p = await reach(3); await step(p.id, 'approve').expect(200); await step(p.id, 'cancel', { reason: 'Too late' }).expect(409);
  });
});

describe('Who may do what', () => {
  it('lets Store run every step up to stock, but not cancel or pay', async () => {
    for (const [name, role] of Object.entries(DEFAULT_ROLES)) expect(role.permissions.includes(P.PURCHASE_APPROVE), name).toBe(name === 'ADMIN');
    const store = await signIn(['STORE']); const s = await supplier(); const v = await variant(); const p = await invoice(s.id, [line(v)], {}, store);
    await step(p.id, 'receive', {}, store).expect(200); await step(p.id, 'qa', check(p, { 0: 1 }), store).expect(200);
    await step(p.id, 'cancel', { reason: 'x' }, store).expect(403); await step(p.id, 'approve', { paidNow: '10' }, store).expect(403);
    expect((await detail(p.id)).status).toBe('QA_PASSED'); expect(await stockOf(v)).toEqual(EMPTY);
    await step(p.id, 'approve', {}, store).expect(200); expect((await stockOf(v)).onHand).toBe(9);
    await store.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '10', method: 'CASH', purchaseId: p.id }).expect(403);
  });

  it('needs purchase.manage for the steps, purchase.approve to cancel, and a sign-in for all', async () => {
    const p = await invoice((await supplier()).id, [line(await variant(), 2, '24.12')]); const viewer = await as([P.PURCHASE_VIEW]);
    for (const x of ['receive', 'qa', 'approve', 'cancel'] as const) { await step(p.id, x, {}, viewer).expect(403); await step(p.id, x, {}, t.client()).expect(401); }
    await step(p.id, 'receive').expect(200); await step(p.id, 'qa', check(p)).expect(200);
    await step(p.id, 'approve', {}, await as([P.PURCHASE_APPROVE])).expect(403);
    // Without product.cost line costs stay hidden.
    const done = (await step(p.id, 'approve', {}, await as([P.PURCHASE_MANAGE])).expect(200)).body; expect(done.status).toBe('APPROVED'); expect(done.lines[0]).not.toHaveProperty('unitCost');
  });
});

describe('Opening stock', () => {
  it('is approved in the same save, straight into stock and never owed', async () => {
    const store = await signIn(['STORE']); const v = await variant();
    const p = await invoice(await openingId(), [line(v, 12, '30', { batchCode: 'GO-LIVE' })], {}, store);
    expect(p).toMatchObject({ status: 'APPROVED', stage: 'CLOSED', balance: '0.00', receivedAt: expect.any(String), qaVerifiedAt: expect.any(String), approvedAt: expect.any(String), lines: [{ qaStatus: 'PASSED', batchId: expect.any(String) }] });
    expect(kinds(p)).toEqual(['INVOICED', 'APPROVED']);
    expect(await stockOf(v)).toEqual({ onHand: 12, cost: '30.00', batches: 1, movements: 1 });
    for (const x of ['receive', 'approve'] as const) await step(p.id, x).expect(409);
    await step(p.id, 'cancel', { reason: 'x' }).expect(409);
  });

  it('saves with Suppliers’ invoices in one bulk save, and only its own lines enter stock', async () => {
    const [a, b] = [await variant(), await variant()]; const s = await supplier();
    const r = (await admin.post('/admin/purchases/bulk').send({ purchases: [{ supplierId: s.id, purchasedAt: today, lines: [line(a)] }, { supplierId: await openingId(), purchasedAt: today, lines: [line(b)] }] }).expect(201)).body.purchases as PurchaseDetailDTO[];
    expect(r.map((x) => x.status)).toEqual(['INVOICED', 'APPROVED']);
    expect(await stockOf(a)).toEqual(EMPTY); expect((await stockOf(b)).onHand).toBe(10); await expectNoDebt(s.id);
  });
});

it('lists Purchases by stage, with a count for every stage under the other filters', async () => {
  const s = await supplier(); const v = await variant(); const make = () => invoice(s.id, [line(v)]);
  const [a, b, c] = [await make(), await make(), await make()];
  await step(b.id, 'receive').expect(200); await approvePurchase(admin, c.id);
  const list = async (q: object) => (await admin.get('/admin/purchases').query({ supplierId: s.id, ...q }).expect(200)).body as PurchaseListDTO;
  const counts = { ALL: 3, INVOICED: 1, RECEIVED: 1, QA_PASSED: 0, PAYMENT_PENDING: 1, CLOSED: 0, CANCELLED: 0 };
  expect(await list({})).toMatchObject({ total: 3, counts });
  for (const [stage, id] of [['INVOICED', a.id], ['RECEIVED', b.id], ['PAYMENT_PENDING', c.id]]) expect(await list({ status: stage })).toMatchObject({ total: 1, totalPages: 1, items: [{ id, stage }], counts });
  expect(await list({ status: 'APPROVED' })).toMatchObject({ total: 1, items: [{ id: c.id }] });
  expect(await list({ status: 'CLOSED' })).toMatchObject({ total: 0, items: [], counts });
  await admin.post(`/admin/suppliers/${s.id}/payments`).send({ amount: '250', method: 'CASH', purchaseId: c.id }).expect(201);
  expect(await list({ status: 'CLOSED' })).toMatchObject({ total: 1, items: [{ id: c.id, paid: '250.00', balance: '0.00' }], counts: { PAYMENT_PENDING: 0, CLOSED: 1 } });
  // An unknown status is ignored like any malformed filter.
  expect((await list({ status: 'nonsense' })).total).toBe(3);
});
