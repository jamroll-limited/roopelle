import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { approvePurchase, boot, buyStock, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const password = 'Password123';
const as = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T07_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t07')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'T07 Employee', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const supplier = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/suppliers').send({ name: uniq('Shop '), ...o }).expect(201)).body;
const make = async (stockQuantity = 0, o: Record<string, unknown> = {}) => (await admin.post('/admin/products').send(productBody(o, { stockQuantity })).expect(201)).body as { id: string; name: string; variants: { id: string; sku: string }[] };
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const line = (variantId: string, o: Record<string, unknown> = {}) => ({ variantId, quantity: 10, unitCost: '25', batchCode: uniq('B'), ...o });
const buy = (supplierId: string, lines: unknown[], o: Record<string, unknown> = {}) => admin.post('/admin/purchases').send({ supplierId, purchasedAt: today, lines, ...o });
/** The same invoice, received, checked and approved: its stock is in. */
const bought = (supplierId: string, lines: unknown[], o: Record<string, unknown> = {}) => buyStock(admin, { supplierId, purchasedAt: today, lines, ...o });
const offer = (supplierId: string, variantId: string, o: Record<string, unknown> = {}) => ({ supplierId, variantId, requestedQuantity: 8, availableQuantity: 5, maxUnitPrice: '25', quotedUnitPrice: '25.00', ...o });
const openingId = async () => (await admin.get('/admin/suppliers').expect(200)).body.find((s: { isSystem: boolean }) => s.isSystem).id as string;

describe('Purchase save', () => {
  it('makes a sold-out product available immediately, even on a cached in-stock search', async () => {
    const p = await make(); const s = await supplier();
    const query = { ids: p.id, inStock: 'true' };
    expect((await t.client().get('/products').query(query).expect(200)).body.items).toEqual([]);
    await bought(s.id, [line(p.variants[0].id)]);
    expect((await t.client().get('/products').query(query).expect(200)).body.items).toMatchObject([{ id: p.id, inStock: true }]);
  });

  it('approves several lines in one transaction: on-hand rises, each line has its own Batch with cost and expiry, and a PURCHASE movement', async () => {
    const s = await supplier(); const a = await make(5); const b = await make(0);
    const va = a.variants[0].id; const vb = b.variants[0].id;
    const r = await bought(s.id, [line(va, { quantity: 10, unitCost: '25.50', batchCode: 'A-1', expiresAt: '2030-06-30' }), line(vb, { quantity: 4, unitCost: '100', batchCode: 'B-1' })], { invoiceNo: 'INV-77', note: 'Weekly stock' });
    expect(r).toMatchObject({ supplierId: s.id, invoiceNo: 'INV-77', note: 'Weekly stock', total: '655.00', paid: '0.00', balance: '655.00' });
    expect(r.purchaseNumber).toBe(`PU-${r.number}`);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatchObject({ variantId: va, quantity: 10, unitCost: '25.50', lineTotal: '255.00', batchCode: 'A-1' });
    expect(await onHand(va)).toBe(15); expect(await onHand(vb)).toBe(4);
    const batch = await t.db.stockBatch.findUniqueOrThrow({ where: { id: r.lines[0].batchId } });
    expect(batch).toMatchObject({ variantId: va, code: 'A-1', quantity: 10, supplierId: s.id });
    expect(batch.unitCost.toFixed(2)).toBe('25.50'); expect(batch.expiresAt?.toISOString().slice(0, 10)).toBe('2030-06-30');
    const undated = await t.db.stockBatch.findUniqueOrThrow({ where: { id: r.lines[1].batchId } });
    expect(undated.expiresAt).toBeNull();
    const mv = await t.db.stockMovement.findMany({ where: { referenceType: 'purchase', referenceId: r.id } });
    expect(mv.map((m) => [m.kind, m.quantity]).sort()).toEqual([['PURCHASE', 10], ['PURCHASE', 4]]);
    // on-hand still equals the sum of its movements
    for (const v of [va, vb]) expect((await t.db.stockMovement.aggregate({ where: { variantId: v }, _sum: { quantity: true } }))._sum.quantity).toBe(await onHand(v));
  });

  it('saves nothing when any line fails: no Purchase, Batch, movement, payment or on-hand change', async () => {
    const s = await supplier(); const good = await make(3); const bad = await make(0);
    // A variant with no stock record could never be approved, so its invoice is refused.
    await t.db.inventory.delete({ where: { variantId: bad.variants[0].id } });
    const r = await buy(s.id, [line(good.variants[0].id, { quantity: 6 }), line(bad.variants[0].id)]).expect(400);
    expect(r.body.errors[0].path).toBe('lines.1.variantId');
    expect(await onHand(good.variants[0].id)).toBe(3);
    expect(await t.db.purchase.count({ where: { supplierId: s.id } })).toBe(0);
    expect(await t.db.supplierPayment.count({ where: { supplierId: s.id } })).toBe(0);
    expect(await t.db.stockBatch.count({ where: { variantId: good.variants[0].id, supplierId: s.id } })).toBe(0);
    expect(await t.db.stockMovement.count({ where: { variantId: good.variants[0].id, kind: 'PURCHASE' } })).toBe(0);
    expect((await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body.lines).toHaveLength(1);
  });

  it('rejects bad input with field errors and saves nothing', async () => {
    const s = await supplier(); const p = await make(2); const v = p.variants[0].id;
    const err = async (body: Record<string, unknown>, path: string) => expect((await admin.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [line(v)], ...body }).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain(path);
    await err({ lines: [] }, 'lines');
    await err({ lines: [line(v, { quantity: 0 })] }, 'lines.0.quantity');
    await err({ lines: [line(v, { quantity: 1.5 })] }, 'lines.0.quantity');
    await err({ lines: [line(v, { unitCost: '-3' })] }, 'lines.0.unitCost');
    await err({ lines: [line(v, { batchCode: '  ' })] }, 'lines.0.batchCode');
    await err({ lines: [line(v, { variantId: 'nope' })] }, 'lines.0.variantId');
    await err({ lines: [line(v, { expiresAt: '2001-01-01' })] }, 'lines.0.expiresAt');
    await err({ supplierId: 'nope' }, 'supplierId');
    await err({ purchasedAt: '2999-01-01' }, 'purchasedAt');
    await err({ purchasedAt: 'yesterday' }, 'purchasedAt');
    await err({ purchasedAt: '2025-02-31' }, 'purchasedAt');
    await err({ paidNow: '-1' }, 'paidNow');
    await err({ paidNow: '20x' }, 'paidNow');
    await err({ paidNow: '999999' }, 'paidNow');
    expect(await t.db.purchase.count({ where: { supplierId: s.id } })).toBe(0);
    expect(await onHand(v)).toBe(2);
  });

  it('lists and opens saved Purchases, finds them by number, invoice and Supplier, and writes an audit entry', async () => {
    const s = await supplier(); const p = await make(0);
    const r = (await buy(s.id, [line(p.variants[0].id)], { invoiceNo: uniq('INV') }).expect(201)).body;
    const list = (await admin.get('/admin/purchases').query({ supplierId: s.id }).expect(200)).body;
    expect(list).toMatchObject({ total: 1, page: 1 });
    expect(list.items[0]).toMatchObject({ id: r.id, purchaseNumber: r.purchaseNumber, units: 10, lineCount: 1, total: '250.00', paid: '0.00', supplier: { id: s.id, name: s.name } });
    for (const q of [r.invoiceNo, r.purchaseNumber, String(r.number), s.name.toLowerCase()]) expect((await admin.get('/admin/purchases').query({ q }).expect(200)).body.items.map((x: { id: string }) => x.id)).toContain(r.id);
    expect((await admin.get('/admin/purchases').query({ supplierId: s.id, from: '2999-01-01' }).expect(200)).body.total).toBe(0);
    expect((await admin.get(`/admin/purchases/${r.id}`).expect(200)).body).toMatchObject({ id: r.id, supplier: { name: s.name }, lines: [{ sku: p.variants[0].sku, productName: p.name }] });
    await admin.get('/admin/purchases/missing-id').expect(404);
    expect(await t.db.auditLog.count({ where: { action: 'purchase.create', entityId: r.id } })).toBe(1);
  });

  it('searches variants by SKU, product name and variant name for a purchase row', async () => {
    const p = await make(0, { name: uniq('Serum ') });
    const bySku = (await admin.get('/admin/purchases/variants').query({ q: p.variants[0].sku.toLowerCase() }).expect(200)).body;
    expect(bySku[0]).toMatchObject({ id: p.variants[0].id, sku: p.variants[0].sku, productId: p.id, productName: p.name, onHand: 0 });
    expect((await admin.get('/admin/purchases/variants').query({ q: p.name }).expect(200)).body.map((x: { id: string }) => x.id)).toContain(p.variants[0].id);
    expect((await admin.get('/admin/purchases/variants').query({ q: uniq('zzz-none-') }).expect(200)).body).toEqual([]);
  });

  it('uses a Supplier, Brand, category and product created by the quick-add endpoints straight away', async () => {
    const s = (await admin.post('/admin/suppliers').send({ name: uniq('Quick ') }).expect(201)).body;
    const brand = (await admin.post('/admin/brands').send({ name: uniq('QBrand ') }).expect(201)).body;
    const cat = (await admin.post('/admin/categories').send({ name: uniq('QCat ') }).expect(201)).body;
    expect([s.id, brand.id, cat.id].every(Boolean)).toBe(true);
    const p = (await admin.post('/admin/products').send(productBody({ brandId: brand.id, categoryIds: [cat.id] }, { stockQuantity: 0 })).expect(201)).body;
    expect((await admin.get('/admin/purchases/variants').query({ q: p.name }).expect(200)).body.map((x: { id: string }) => x.id)).toContain(p.variants[0].id);
    await bought(s.id, [line(p.variants[0].id, { quantity: 3 })]);
    expect(await onHand(p.variants[0].id)).toBe(3);
  });
});

describe('Bulk purchase save', () => {
  const bulk = (purchases: unknown[]) => admin.post('/admin/purchases/bulk').send({ purchases });
  const one = (supplierId: string, lines: unknown[], o: Record<string, unknown> = {}) => ({ supplierId, purchasedAt: today, lines, ...o });

  it('saves one Purchase per invoice, in order, each approved on its own into stock and debt, with its own audit entry', async () => {
    const [a, b] = [await supplier(), await supplier()]; const [p, q] = [await make(1), await make(0)]; const v = p.variants[0].id;
    const r = await bulk([one(a.id, [line(v, { quantity: 4 }), line(q.variants[0].id, { quantity: 2 })], { invoiceNo: 'A-1' }), one(b.id, [line(v, { quantity: 6, unitCost: '30' })])]).expect(201);
    expect(r.body.purchases.map((x: { supplierId: string; total: string; paid: string }) => [x.supplierId, x.total, x.paid])).toEqual([[a.id, '150.00', '0.00'], [b.id, '180.00', '0.00']]);
    expect(r.body.purchases.map((x: { status: string }) => x.status)).toEqual(['INVOICED', 'INVOICED']);
    expect(await onHand(v)).toBe(1); expect((await admin.get(`/admin/suppliers/${a.id}/ledger`).expect(200)).body.balanceToPay).toBe('0.00');
    await approvePurchase(admin, r.body.purchases[0].id, { paidNow: '50' }); await approvePurchase(admin, r.body.purchases[1].id);
    expect(await onHand(v)).toBe(11); expect(await onHand(q.variants[0].id)).toBe(2);
    expect((await t.db.productVariant.findUniqueOrThrow({ where: { id: v } })).costPrice?.toFixed(2)).toBe('30.00');
    expect((await admin.get(`/admin/suppliers/${a.id}/ledger`).expect(200)).body.balanceToPay).toBe('100.00');
    expect(await t.db.auditLog.count({ where: { action: 'purchase.create', entityId: { in: r.body.purchases.map((x: { id: string }) => x.id) } } })).toBe(2);
  });

  it('saves none when a later invoice fails, before or inside the transaction, and names the invoice', async () => {
    const s = await supplier(); const good = await make(3); const bad = await make(0); const v = good.variants[0].id;
    await t.db.inventory.delete({ where: { variantId: bad.variants[0].id } });
    const first = one(s.id, [line(v)]);
    const late = await bulk([first, one(s.id, [line(v), line(bad.variants[0].id)])]).expect(400);
    expect(late.body.errors[0].path).toBe('purchases.1.lines.1.variantId'); expect(late.body.message).toMatch(/^Purchase 2: Line 2: /);
    expect((await bulk([first, one(s.id, [line(v)], { paidNow: '999999' })]).expect(400)).body.errors[0].path).toBe('purchases.1.paidNow');
    expect((await bulk([first, one(s.id, [line(v, { quantity: 0 })])]).expect(400)).body.errors[0].path).toBe('purchases.1.lines.0.quantity');
    expect(await onHand(v)).toBe(3);
    expect(await t.db.purchase.count({ where: { supplierId: s.id } })).toBe(0);
    expect(await t.db.supplierPayment.count({ where: { supplierId: s.id } })).toBe(0);
  });

  it('limits one save to 20 invoices and 200 lines, and needs purchase.manage', async () => {
    const s = await supplier(); const v = (await make(0)).variants[0].id;
    await bulk([]).expect(400);
    await bulk(Array.from({ length: 21 }, () => one(s.id, [line(v)]))).expect(400);
    await bulk([one(s.id, Array.from({ length: 200 }, () => line(v))), one(s.id, [line(v)])]).expect(400);
    await (await as([P.PURCHASE_VIEW])).post('/admin/purchases/bulk').send({ purchases: [one(s.id, [line(v)])] }).expect(403);
    expect(await t.db.purchase.count({ where: { supplierId: s.id } })).toBe(0);
  });
});

describe('Supplier ledger', () => {
  it('shows a Purchase as a debit and paid-now as a payment, with a running balance; balance to pay is total minus paid', async () => {
    const s = await supplier({ openingBalance: '100' }); const p = await make(0); const v = p.variants[0].id;
    const first = await bought(s.id, [line(v, { quantity: 10, unitCost: '45' })], { paidNow: '150', paymentMethod: 'BKASH', paymentReference: 'TX123' });
    expect(first).toMatchObject({ total: '450.00', paid: '150.00', balance: '300.00' });
    expect(first.payments).toHaveLength(1);
    expect(first.payments[0]).toMatchObject({ purchaseId: first.id, supplierId: s.id, amount: '150.00', method: 'BKASH', reference: 'TX123' });
    let l = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect([l.totalPurchased, l.totalPaid, l.balanceToPay]).toEqual(['450.00', '150.00', '400.00']);
    expect(l.lines.map((x: { kind: string; amount: string; balance: string }) => [x.kind, x.amount, x.balance])).toEqual([['OPENING', '100.00', '100.00'], ['PURCHASE', '450.00', '550.00'], ['PAYMENT', '150.00', '400.00']]);
    expect(l.lines[1]).toMatchObject({ purchaseId: first.id, note: expect.stringContaining(first.purchaseNumber) });
    expect(l.lines[2]).toMatchObject({ purchaseId: first.id, note: expect.stringMatching(/bkash TX123/) });
    // a second Purchase, unpaid, and a Purchase paid in full
    await bought(s.id, [line(v, { quantity: 2, unitCost: '10.10' })]);
    await bought(s.id, [line(v, { quantity: 1, unitCost: '80' })], { paidNow: '80' });
    l = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect([l.totalPurchased, l.totalPaid, l.balanceToPay]).toEqual(['550.20', '230.00', '420.20']);
    expect(l.lines.at(-1).balance).toBe(l.balanceToPay);
    // every running balance is the previous one plus or minus its amount
    let run = 0;
    for (const x of l.lines as { kind: string; amount: string; balance: string }[]) { run += (x.kind === 'PAYMENT' ? -1 : 1) * Math.round(Number(x.amount) * 100); expect(Math.round(Number(x.balance) * 100)).toBe(run); }
  });

  it('keeps paid-now within the Purchase total and records it only when something was paid', async () => {
    const s = await supplier(); const p = await make(0); const v = p.variants[0].id;
    const none = await bought(s.id, [line(v, { quantity: 1, unitCost: '30' })]);
    expect(none.payments).toEqual([]);
    // Nothing can be paid while the invoice is entered, only with its approval and up to its total.
    expect((await buy(s.id, [line(v, { quantity: 1, unitCost: '30' })], { paidNow: '30' }).expect(400)).body.errors[0].path).toBe('paidNow');
    const full = (await buy(s.id, [line(v, { quantity: 1, unitCost: '30' })]).expect(201)).body;
    await admin.post(`/admin/purchases/${full.id}/receive`).send({}).expect(200);
    await admin.post(`/admin/purchases/${full.id}/qa`).send({ lines: [{ lineId: full.lines[0].id, damagedQuantity: 0 }] }).expect(200);
    const approve = (paidNow: string) => admin.post(`/admin/purchases/${full.id}/approve`).send({ paidNow });
    expect((await approve('30.01').expect(400)).body.errors[0].path).toBe('paidNow');
    expect((await approve('30').expect(200)).body).toMatchObject({ paid: '30.00', balance: '0.00' });
    expect(await t.db.supplierPayment.count({ where: { supplierId: s.id } })).toBe(1);
  });

  it('a Supplier with Purchases or payments cannot be deleted, only deactivated', async () => {
    const s = await supplier(); const p = await make(0);
    await buy(s.id, [line(p.variants[0].id)]).expect(201);
    expect((await admin.delete(`/admin/suppliers/${s.id}`).expect(409)).body.message).toMatch(/purchases or payments/);
    await admin.put(`/admin/suppliers/${s.id}`).send({ name: s.name, isActive: false }).expect(200);
  });
});

describe('Opening stock Supplier', () => {
  it('creates Batches against "Opening stock" without adding to any amount owed, and refuses a payment to it', async () => {
    const id = await openingId(); const p = await make(0); const v = p.variants[0].id;
    const before = (await admin.get(`/admin/suppliers/${id}/ledger`).expect(200)).body;
    const r = (await buy(id, [line(v, { quantity: 12, unitCost: '30', batchCode: 'GO-LIVE' })]).expect(201)).body;
    expect(r).toMatchObject({ total: '360.00', paid: '0.00', balance: '0.00' });
    expect(await onHand(v)).toBe(12);
    expect(await t.db.stockBatch.findUniqueOrThrow({ where: { id: r.lines[0].batchId } })).toMatchObject({ supplierId: id, code: 'GO-LIVE', quantity: 12 });
    const after = (await admin.get(`/admin/suppliers/${id}/ledger`).expect(200)).body;
    expect([after.totalPurchased, after.totalPaid, after.balanceToPay]).toEqual(['0.00', '0.00', '0.00']);
    expect(after.lines).toEqual(before.lines);
    expect((await buy(id, [line(v)], { paidNow: '5' }).expect(400)).body.errors[0].path).toBe('paidNow');
    expect(await onHand(v)).toBe(12);
  });
});

describe('Purchase reports', () => {
  it('totals by Supplier and by product equal the sum of saved Purchases in the date range', async () => {
    const s1 = await supplier(); const s2 = await supplier(); const a = await make(0); const b = await make(0);
    const va = a.variants[0].id; const vb = b.variants[0].id;
    await bought(s1.id, [line(va, { quantity: 10, unitCost: '25.50' }), line(vb, { quantity: 4, unitCost: '10' })], { purchasedAt: '2025-03-10' });
    await bought(s1.id, [line(va, { quantity: 2, unitCost: '30' })], { purchasedAt: '2025-03-20' });
    await bought(s2.id, [line(va, { quantity: 1, unitCost: '99.99' })], { purchasedAt: '2025-04-05' });
    const sum = async (where: object) => (await t.db.purchaseLine.findMany({ where })).reduce((n, l) => n + Math.round(Number(l.unitCost) * 100) * l.quantity, 0) / 100;

    const bySup = (await admin.get('/admin/reports/purchases').query({ by: 'supplier', supplierId: s1.id, from: '2025-03-01', to: '2025-03-31' }).expect(200)).body;
    expect(bySup.rows).toEqual([{ id: s1.id, name: s1.name, purchases: 2, units: 16, total: '355.00' }]);
    expect(bySup.totals).toEqual({ purchases: 2, units: 16, total: '355.00' });
    expect(Number(bySup.totals.total)).toBe(await sum({ purchase: { supplierId: s1.id } }));

    const byProd = (await admin.get('/admin/reports/purchases').query({ by: 'product', productId: a.id, from: '2025-03-01', to: '2025-04-30' }).expect(200)).body;
    const mine = byProd.rows.find((r: { id: string }) => r.id === a.id);
    expect(mine).toMatchObject({ name: a.name, purchases: 3, units: 13, total: '414.99' });
    expect(byProd.totals.total).toBe('414.99');

    // the date range cuts: only April holds the second Supplier's Purchase
    const apr = (await admin.get('/admin/reports/purchases').query({ by: 'supplier', supplierId: s2.id, from: '2025-04-01', to: '2025-04-30' }).expect(200)).body;
    expect(apr.totals).toEqual({ purchases: 1, units: 1, total: '99.99' });
    expect((await admin.get('/admin/reports/purchases').query({ by: 'supplier', supplierId: s2.id, from: '2025-05-01' }).expect(200)).body).toMatchObject({ rows: [], totals: { purchases: 0, units: 0, total: '0.00' } });

    // with no filter on Supplier the report still equals the sum of every saved line in that range
    const all = (await admin.get('/admin/reports/purchases').query({ by: 'supplier', from: '2025-03-01', to: '2025-04-30' }).expect(200)).body;
    expect(Number(all.totals.total)).toBe(await sum({ purchase: { purchasedAt: { gte: new Date('2025-03-01T00:00:00Z'), lte: new Date('2025-04-30T00:00:00Z') } } }));
    expect(all.rows.reduce((n: number, r: { total: string }) => n + Math.round(Number(r.total) * 100), 0) / 100).toBe(Number(all.totals.total));
    // malformed filters are ignored rather than failing
    await admin.get('/admin/reports/purchases').query({ by: 'nonsense', from: 'x', to: 'y' }).expect(200);
    const invalid = await admin.get('/admin/reports/purchases').query({ supplierId: s1.id, from: '2025-02-31', to: '2025-02-31' }).expect(200);
    expect(invalid.body.totals.total).toBe('355.00');
  });

  it('exports the same rows to CSV with a total line, and records the export', async () => {
    const s = await supplier({ name: uniq('=Shop, "Q" ') }); const p = await make(0);
    await bought(s.id, [line(p.variants[0].id, { quantity: 3, unitCost: '12.50' })], { purchasedAt: '2025-06-15' });
    const res = await admin.get('/admin/reports/purchases/export.csv').query({ by: 'supplier', supplierId: s.id, from: '2025-06-01', to: '2025-06-30' }).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="purchases-by-supplier.csv"');
    const lines = res.text.replace(/^\ufeff/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Supplier,Purchases,Units,Total');
    // the formula-looking name is defused and quoted
    expect(lines[1]).toBe(`"'${s.name.replace(/"/g, '""')}",1,3,37.50`);
    expect(lines[2]).toBe('Total,1,3,37.50');
    const prod = await admin.get('/admin/reports/purchases/export.csv').query({ by: 'product', productId: p.id }).expect(200);
    expect(prod.text).toContain('Product,Purchases,Units,Total');
    expect(prod.text).toContain(`${p.name},1,3,37.50`);
    expect(await t.db.auditLog.count({ where: { action: 'purchase.export' } })).toBeGreaterThanOrEqual(2);
  });
});

describe('Saved Purchases are read-only', () => {
  it('has no edit or delete route, and a saved Purchase is unchanged after trying', async () => {
    const s = await supplier(); const p = await make(0);
    const r = await bought(s.id, [line(p.variants[0].id, { quantity: 5 })]);
    const before = await t.db.purchase.findUniqueOrThrow({ where: { id: r.id }, include: { lines: true } });
    for (const m of ['put', 'patch', 'delete'] as const) await admin[m](`/admin/purchases/${r.id}`).send({ note: 'changed', lines: [] }).expect(404);
    await admin.post(`/admin/purchases/${r.id}`).send({}).expect(404);
    await admin.delete(`/admin/purchases/${r.id}/lines/${r.lines[0].id}`).expect(404);
    expect(await t.db.purchase.findUniqueOrThrow({ where: { id: r.id }, include: { lines: true } })).toEqual(before);
    expect(await onHand(p.variants[0].id)).toBe(5);
  });
});

describe('Purchase issues', () => {
  const issues = '/admin/purchase-issues';
  const stockCard = async (variantId: string) => {
    const card = (await admin.get(`/admin/inventory/${variantId}/stock-card`).expect(200)).body;
    expect(card.movements.reduce((sum: number, m: { quantity: number }) => sum + m.quantity, 0)).toBe(card.onHand);
    return card;
  };
  const received = (referenceId: string, quantity: number) => ({ kind: 'PURCHASE', referenceType: 'purchase', referenceId, quantity });
  const employeeAudit = async (actorId: string) => (await admin.get(`/admin/staff/${actorId}/audit`).expect(200)).body.items;
  const expectNoPurchase = async (supplierId: string, variantId: string) => {
    expect(await stockCard(variantId)).toMatchObject({ onHand: 0, movements: [], batches: [] });
    expect((await admin.get('/admin/purchases').query({ supplierId }).expect(200)).body.total).toBe(0);
    expect((await admin.get(`/admin/suppliers/${supplierId}/ledger`).expect(200)).body).toMatchObject({ totalPurchased: '0.00', totalPaid: '0.00', balanceToPay: '0.00', lines: [{ kind: 'OPENING' }] });
  };
  const expectOnePurchase = async (supplierId: string, purchase: { id: string; total: string; paid: string; balance: string }) => {
    const { id, total, paid, balance } = purchase;
    expect((await admin.get('/admin/purchases').query({ supplierId }).expect(200)).body).toMatchObject({ total: 1, items: [{ id, total, paid }] });
    expect((await admin.get(`/admin/suppliers/${supplierId}/ledger`).expect(200)).body).toMatchObject({
      totalPurchased: total, totalPaid: paid, balanceToPay: balance,
      lines: [{ kind: 'OPENING', amount: '0.00' }, { kind: 'PURCHASE', purchaseId: id, amount: total, balance: total }, { kind: 'PAYMENT', purchaseId: id, amount: paid, balance }],
    });
  };

  it('records only genuine shortages or different prices, with a server actor and no stock, purchases, debt or payments', async () => {
    const s = await supplier(); const p = await make(); const v = p.variants[0].id;
    const record = (changes: Record<string, unknown>) => admin.post(issues).send(offer(s.id, v, changes));
    for (const bad of [
      { availableQuantity: 8 }, { availableQuantity: 10 }, { availableQuantity: -1 }, { availableQuantity: 1.5 }, { requestedQuantity: 0 },
      { quotedUnitPrice: '-1' }, { maxUnitPrice: '2.123' }, { supplierId: await openingId() }, { supplierId: 'missing' },
      { supplierId: (await supplier({ isActive: false })).id }, { variantId: 'missing' }, { note: 'x'.repeat(501) },
    ]) await record(bad).expect(400);
    const zero = (await record({ availableQuantity: 0, createdById: 'fake', createdAt: '2000-01-01', purchaseId: 'fake' }).expect(201)).body;
    expect(zero).toMatchObject({ supplierId: s.id, variantId: v, availableQuantity: 0, purchaseId: null, createdById: expect.any(String) });
    expect(zero.createdById).not.toBe('fake'); expect(zero.createdAt).not.toContain('2000-01-01');
    await buy(s.id, [line(v, { quantity: 1 })], { issueId: zero.id }).expect(400);
    for (const quotedUnitPrice of ['25.01', '24.99']) await record({ availableQuantity: 8, quotedUnitPrice }).expect(201);
    expect((await admin.get(issues).query({ supplierId: s.id }).expect(200)).body.total).toBe(3);
    await expectNoPurchase(s.id, v);
    expect((await employeeAudit(zero.createdById)).filter((e: { entityId: string }) => e.entityId === zero.id)).toMatchObject([{ action: 'purchase-issue.create' }]);
    await admin.delete(`/admin/suppliers/${s.id}`).expect(409);
  });

  it('uses inclusive Dhaka recording days and exports every matching offer, not just the current page', async () => {
    const s = await supplier(); const v = (await make()).variants[0].id;
    for (const [note, time] of [['before', '2026-01-31T17:59:59.999Z'], ['start', '2026-01-31T18:00:00Z'], ['end', '2026-02-01T17:59:59.999Z'], ['after', '2026-02-01T18:00:00Z']]) {
      const { id } = (await admin.post(issues).send(offer(s.id, v, { note })).expect(201)).body;
      await t.db.purchaseIssue.update({ where: { id }, data: { createdAt: new Date(time) } });
    }
    const query = { supplierId: s.id, from: '2026-02-01', to: '2026-02-01', page: 2, perPage: 1 };
    expect((await admin.get(issues).query(query).expect(200)).body).toMatchObject({ total: 2, totalPages: 2, items: [{ note: 'start' }] });
    const rows = (await admin.get(`${issues}/export.csv`).query(query).expect(200)).text.trim().split('\r\n');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatch(/^2026-02-01,.*?,end$/); expect(rows[2]).toMatch(/^2026-02-01,.*?,start$/);
  });

  it('checks the supplier, exact variant and combined batch quantity; a late failure keeps the offer open for one partial buy', async () => {
    const s = await supplier(); const p = await make(); const v = p.variants[0].id; const other = (await make()).variants[0].id;
    const x = (await admin.post(issues).send(offer(s.id, v, { quotedUnitPrice: '27.25', note: '=limited' })).expect(201)).body;
    const link = { issueId: x.id };
    await buy(s.id, [line(v, { quantity: 1 })], { issueId: 'missing' }).expect(400);
    await buy((await supplier()).id, [line(v, { quantity: 1 })], link).expect(400);
    await buy(s.id, [line(other)], link).expect(400);
    await buy(s.id, [line(v, { quantity: 3 }), line(v, { quantity: 3 })], link).expect(400);
    const broken = (await make()).variants[0].id;
    await t.db.inventory.delete({ where: { variantId: broken } });
    await buy(s.id, [line(v, { quantity: 2 }), line(broken)], link).expect(400);
    expect((await admin.get(issues).query({ supplierId: s.id }).expect(200)).body.items).toMatchObject([{ id: x.id, purchaseId: null, boughtQuantity: 0, canBuy: true }]);
    await expectNoPurchase(s.id, v);
    const purchase = await bought(s.id, [line(v, { quantity: 2, unitCost: '24.01', expiresAt: '2035-04-01' }), line(v, { quantity: 1, unitCost: '25.00' }), line(other)], { ...link, paidNow: '10.50', paymentMethod: 'BANK', paymentReference: 'B-123' });
    expect(purchase).toMatchObject({ issueId: x.id, total: '323.02', paid: '10.50', balance: '312.52', payments: [{ method: 'BANK', reference: 'B-123' }] });
    expect(purchase.lines[0].expiresAt).toContain('2035-04-01');
    await buy(s.id, [line(v, { quantity: 2 })], link).expect(409);
    expect(await stockCard(v)).toMatchObject({ onHand: 3, movements: [received(purchase.id, 2), received(purchase.id, 1)] });
    expect(await stockCard(other)).toMatchObject({ onHand: 10, movements: [received(purchase.id, 10)] });
    await expectOnePurchase(s.id, purchase);
    const query = { supplierId: s.id, productId: p.id, employeeId: x.createdById, purchaseId: purchase.id, from: today, to: today };
    const list = (await admin.get(issues).query(query).expect(200)).body;
    expect(list.items).toMatchObject([{ id: x.id, requestedQuantity: 8, availableQuantity: 5, maxUnitPrice: '25.00', quotedUnitPrice: '27.25', boughtQuantity: 3, boughtUnitPrice: '24.34', boughtTotal: '73.02', purchaseId: purchase.id, purchaseNumber: purchase.purchaseNumber, canBuy: false }]);
    for (const change of [{ supplierId: 'missing' }, { productId: 'missing' }, { employeeId: 'missing' }, { purchaseId: 'missing' }, { from: '2999-01-01' }, { to: '2000-01-01' }]) {
      expect((await admin.get(issues).query({ ...query, ...change }).expect(200)).body.total).toBe(0);
    }
    const options = (await admin.get(`${issues}/options`).expect(200)).body;
    expect(options.products).toContainEqual({ id: p.id, name: p.name });
    expect(options.employees).toContainEqual(expect.objectContaining({ id: x.createdById }));
    expect(options.purchases).toContainEqual({ id: purchase.id, name: purchase.purchaseNumber });
    const res = await admin.get(`${issues}/export.csv`).query({ ...query, page: 2, perPage: 1 }).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text.trim().split('\r\n')).toHaveLength(2);
    expect(res.text).toContain('8,5,25.00,27.25,3,24.34,73.02'); expect(res.text).toContain(purchase.purchaseNumber); expect(res.text).toContain("'=limited");
    expect((await admin.get(`${issues}/export.csv`).query({ ...query, purchaseId: 'missing' }).expect(200)).text.trim().split('\r\n')).toHaveLength(1);
    expect(await employeeAudit(x.createdById)).toEqual(expect.arrayContaining([0, 1].map((rows) => expect.objectContaining({ action: 'purchase-issue.export', after: expect.objectContaining({ rows }) }))));
  });

  it('lets only one concurrent purchase take the offer, including at the exact quantity cap', async () => {
    const s = await supplier(); const v = (await make()).variants[0].id;
    const { id } = (await admin.post(issues).send(offer(s.id, v)).expect(201)).body;
    const results = await Promise.all([1, 2].map(() => buy(s.id, [line(v, { quantity: 5 })], { issueId: id })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const purchase = await approvePurchase(admin, results.find((r) => r.status === 201)!.body.id, { paidNow: '100' });
    expect(purchase).toMatchObject({ issueId: id, total: '125.00', paid: '100.00', balance: '25.00' });
    expect(await stockCard(v)).toMatchObject({ onHand: 5, movements: [received(purchase.id, 5)] });
    await expectOnePurchase(s.id, purchase);
    expect((await admin.get(issues).query({ supplierId: s.id }).expect(200)).body.items).toMatchObject([{ id, purchaseId: purchase.id, boughtQuantity: 5, canBuy: false }]);
  });
});

describe('Purchase permissions', () => {
  it('keeps invoice totals but not line costs or the bought price on linked issues without product.cost', async () => {
    const buyer = await as([P.PURCHASE_VIEW, P.PURCHASE_MANAGE, P.REPORT_VIEW]);
    const s = await supplier(); const v = (await make()).variants[0].id;
    const issue = (await buyer.post('/admin/purchase-issues').send(offer(s.id, v)).expect(201)).body;
    const created = (await buyer.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, issueId: issue.id, lines: [line(v, { quantity: 2, unitCost: '24.12' })] }).expect(201)).body;
    const path = `/admin/purchases/${created.id}`;
    for (const purchase of [created, (await buyer.get(path).expect(200)).body]) {
      expect(purchase).toMatchObject({ total: '48.24', lines: [{ variantId: v, quantity: 2 }] });
      expect(purchase.lines[0]).not.toHaveProperty('unitCost');
      expect(purchase.lines[0]).not.toHaveProperty('lineTotal');
    }
    expect((await admin.get(path).expect(200)).body.lines[0]).toMatchObject({ unitCost: '24.12', lineTotal: '48.24' });
    const query = { purchaseId: created.id };
    const [row] = (await buyer.get('/admin/purchase-issues').query(query).expect(200)).body.items;
    expect(row.boughtQuantity).toBe(2);
    expect(row).not.toHaveProperty('boughtUnitPrice');
    expect(row).not.toHaveProperty('boughtTotal');
    const csv = (await buyer.get('/admin/purchase-issues/export.csv').query(query).expect(200)).text;
    expect(csv).toContain(created.purchaseNumber);
    expect(csv).not.toMatch(/24\.12|48\.24/);
  });

  it('uses purchase.manage to save, purchase.view to read, ledger.view for the ledger and report.view for reports', async () => {
    const s = await supplier(); const p = await make(0); const v = p.variants[0].id;
    const r = (await buy(s.id, [line(v)]).expect(201)).body;
    const send = (c: TestClient) => c.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [line(v, { quantity: 1 })] });

    const viewer = await as([P.PURCHASE_VIEW]);
    await viewer.get('/admin/purchases').expect(200);
    await viewer.get(`/admin/purchases/${r.id}`).expect(200);
    await viewer.get('/admin/purchases/variants').expect(200);
    await viewer.get('/admin/purchase-issues').expect(200);
    await viewer.get('/admin/purchase-issues/options').expect(200);
    await viewer.post('/admin/purchase-issues').send(offer(s.id, v)).expect(403);
    await viewer.get('/admin/purchase-issues/export.csv').expect(403);
    await send(viewer).expect(403);
    await viewer.get('/admin/reports/purchases').expect(403);
    await viewer.get('/admin/reports/purchases/export.csv').expect(403);
    await viewer.get(`/admin/suppliers/${s.id}/ledger`).expect(403);

    const manager = await as([P.PURCHASE_MANAGE]);
    await send(manager).expect(201);
    await manager.post('/admin/purchase-issues').send(offer(s.id, v)).expect(201);
    await manager.get('/admin/purchase-issues').expect(403);
    await manager.get('/admin/purchases').expect(403);
    await manager.get(`/admin/purchases/${r.id}`).expect(403);
    await manager.get('/admin/purchases/variants').expect(403);

    const reporter = await as([P.REPORT_VIEW]);
    await reporter.get('/admin/reports/purchases').expect(200);
    await reporter.get('/admin/purchase-issues/export.csv').expect(403);
    await reporter.get('/admin/purchase-issues/options').expect(403);
    await reporter.get('/admin/reports/purchases/export.csv').expect(200);
    await reporter.get('/admin/purchases').expect(403);
    await send(reporter).expect(403);

    await (await as([P.LEDGER_VIEW])).get(`/admin/suppliers/${s.id}/ledger`).expect(200);
    await as([P.ORDER_VIEW]).then(async (c) => { await c.get('/admin/purchases').expect(403); await c.get('/admin/reports/purchases').expect(403); });

    const anon = t.client();
    await anon.get('/admin/purchase-issues').expect(401);
    await anon.post('/admin/purchase-issues').send({}).expect(401);
    await anon.get('/admin/purchase-issues/export.csv').expect(401);
    await anon.get('/admin/purchases').expect(401);
    await anon.post('/admin/purchases').send({}).expect(401);
    await anon.get('/admin/reports/purchases').expect(401);
    await anon.get('/admin/reports/purchases/export.csv').expect(401);
  });
});

describe('Purchase turns on tracking and sets cost price', () => {
  const untrack = async (variantId: string) => {
    await t.db.inventory.update({ where: { variantId }, data: { trackInventory: false, stockStatus: 'IN_STOCK' } });
    await t.db.productVariant.update({ where: { id: variantId }, data: { costPrice: null } });
  };
  it('an untracked variant with no cost price becomes tracked, gains on-hand, takes the unit cost and shows in stock', async () => {
    const s = await supplier(); const p = await make(0); const v = p.variants[0].id;
    await untrack(v);
    await bought(s.id, [line(v, { quantity: 7, unitCost: '42.50' })]);
    expect(await t.db.inventory.findUniqueOrThrow({ where: { variantId: v } })).toMatchObject({ trackInventory: true, quantity: 7, stockStatus: 'IN_STOCK' });
    expect((await t.db.productVariant.findUniqueOrThrow({ where: { id: v } })).costPrice?.toFixed(2)).toBe('42.50');
    expect((await t.db.product.findUniqueOrThrow({ where: { id: p.id } })).inStock).toBe(true);
  });
  it('the latest purchase price replaces the cost price', async () => {
    const s = await supplier(); const p = await make(0, {}); const v = p.variants[0].id;
    await bought(s.id, [line(v, { unitCost: '20' })]);
    await bought(s.id, [line(v, { unitCost: '35' })]);
    expect((await t.db.productVariant.findUniqueOrThrow({ where: { id: v } })).costPrice?.toFixed(2)).toBe('35.00');
  });
  it('a 0.00 Opening stock line keeps a cost price already set, but fills an empty one', async () => {
    const id = await openingId(); const a = await make(0); const b = await make(0);
    const va = a.variants[0].id; const vb = b.variants[0].id;
    await t.db.productVariant.update({ where: { id: va }, data: { costPrice: '55.00' } });
    await untrack(vb);
    await buy(id, [line(va, { unitCost: '0' }), line(vb, { unitCost: '0' })]).expect(201);
    expect((await t.db.productVariant.findUniqueOrThrow({ where: { id: va } })).costPrice?.toFixed(2)).toBe('55.00');
    expect((await t.db.productVariant.findUniqueOrThrow({ where: { id: vb } })).costPrice?.toFixed(2)).toBe('0.00');
    expect(await t.db.inventory.findUniqueOrThrow({ where: { variantId: vb } })).toMatchObject({ trackInventory: true, quantity: 10 });
  });
});
