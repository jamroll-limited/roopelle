import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const password = 'Password123';
const as = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T07_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t07')}@test.local`;
  await admin.post('/admin/staff').send({ name: 'T07 Employee', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const supplier = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/suppliers').send({ name: uniq('Shop '), ...o }).expect(201)).body;
const make = async (stockQuantity = 0, o: Record<string, unknown> = {}) => (await admin.post('/admin/products').send(productBody(o, { stockQuantity })).expect(201)).body as { id: string; name: string; variants: { id: string; sku: string }[] };
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const line = (variantId: string, o: Record<string, unknown> = {}) => ({ variantId, quantity: 10, unitCost: '25', batchCode: uniq('B'), ...o });
const buy = (supplierId: string, lines: unknown[], o: Record<string, unknown> = {}) => admin.post('/admin/purchases').send({ supplierId, purchasedAt: today, lines, ...o });
const openingId = async () => (await admin.get('/admin/suppliers').expect(200)).body.find((s: { isSystem: boolean }) => s.isSystem).id as string;

describe('Purchase save', () => {
  it('saves several lines in one transaction: on-hand rises, each line has its own Batch with cost and expiry, and a PURCHASE movement', async () => {
    const s = await supplier(); const a = await make(5); const b = await make(0);
    const va = a.variants[0].id; const vb = b.variants[0].id;
    const r = (await buy(s.id, [line(va, { quantity: 10, unitCost: '25.50', batchCode: 'A-1', expiresAt: '2030-06-30' }), line(vb, { quantity: 4, unitCost: '100', batchCode: 'B-1' })], { invoiceNo: 'INV-77', note: 'Weekly stock' }).expect(201)).body;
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
    // A variant with no stock record cannot receive stock, so StockService fails on the second line.
    await t.db.inventory.delete({ where: { variantId: bad.variants[0].id } });
    const r = await buy(s.id, [line(good.variants[0].id, { quantity: 6 }), line(bad.variants[0].id)], { paidNow: '10' }).expect(400);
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
    await buy(s.id, [line(p.variants[0].id, { quantity: 3 })]).expect(201);
    expect(await onHand(p.variants[0].id)).toBe(3);
  });
});

describe('Supplier ledger', () => {
  it('shows a Purchase as a debit and paid-now as a payment, with a running balance; balance to pay is total minus paid', async () => {
    const s = await supplier({ openingBalance: '100' }); const p = await make(0); const v = p.variants[0].id;
    const first = (await buy(s.id, [line(v, { quantity: 10, unitCost: '45' })], { paidNow: '150', paymentMethod: 'BKASH', paymentReference: 'TX123' }).expect(201)).body;
    expect(first).toMatchObject({ total: '450.00', paid: '150.00', balance: '300.00' });
    expect(first.payments).toHaveLength(1);
    expect(first.payments[0]).toMatchObject({ purchaseId: first.id, supplierId: s.id, amount: '150.00', method: 'BKASH', reference: 'TX123' });
    let l = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect([l.totalPurchased, l.totalPaid, l.balanceToPay]).toEqual(['450.00', '150.00', '400.00']);
    expect(l.lines.map((x: { kind: string; amount: string; balance: string }) => [x.kind, x.amount, x.balance])).toEqual([['OPENING', '100.00', '100.00'], ['PURCHASE', '450.00', '550.00'], ['PAYMENT', '150.00', '400.00']]);
    expect(l.lines[1]).toMatchObject({ purchaseId: first.id, note: expect.stringContaining(first.purchaseNumber) });
    expect(l.lines[2]).toMatchObject({ purchaseId: first.id, note: expect.stringMatching(/bkash TX123/) });
    // a second Purchase, unpaid, and a Purchase paid in full
    await buy(s.id, [line(v, { quantity: 2, unitCost: '10.10' })]).expect(201);
    await buy(s.id, [line(v, { quantity: 1, unitCost: '80' })], { paidNow: '80' }).expect(201);
    l = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect([l.totalPurchased, l.totalPaid, l.balanceToPay]).toEqual(['550.20', '230.00', '420.20']);
    expect(l.lines.at(-1).balance).toBe(l.balanceToPay);
    // every running balance is the previous one plus or minus its amount
    let run = 0;
    for (const x of l.lines as { kind: string; amount: string; balance: string }[]) { run += (x.kind === 'PAYMENT' ? -1 : 1) * Math.round(Number(x.amount) * 100); expect(Math.round(Number(x.balance) * 100)).toBe(run); }
  });

  it('keeps paid-now within the Purchase total and records it only when something was paid', async () => {
    const s = await supplier(); const p = await make(0); const v = p.variants[0].id;
    const none = (await buy(s.id, [line(v, { quantity: 1, unitCost: '30' })]).expect(201)).body;
    expect(none.payments).toEqual([]);
    expect((await buy(s.id, [line(v, { quantity: 1, unitCost: '30' })], { paidNow: '30.01' }).expect(400)).body.errors[0].path).toBe('paidNow');
    const full = (await buy(s.id, [line(v, { quantity: 1, unitCost: '30' })], { paidNow: '30' }).expect(201)).body;
    expect(full).toMatchObject({ paid: '30.00', balance: '0.00' });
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
    await buy(s1.id, [line(va, { quantity: 10, unitCost: '25.50' }), line(vb, { quantity: 4, unitCost: '10' })], { purchasedAt: '2025-03-10' }).expect(201);
    await buy(s1.id, [line(va, { quantity: 2, unitCost: '30' })], { purchasedAt: '2025-03-20' }).expect(201);
    await buy(s2.id, [line(va, { quantity: 1, unitCost: '99.99' })], { purchasedAt: '2025-04-05' }).expect(201);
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
  });

  it('exports the same rows to CSV with a total line, and records the export', async () => {
    const s = await supplier({ name: uniq('=Shop, "Q" ') }); const p = await make(0);
    await buy(s.id, [line(p.variants[0].id, { quantity: 3, unitCost: '12.50' })], { purchasedAt: '2025-06-15' }).expect(201);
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
    const r = (await buy(s.id, [line(p.variants[0].id, { quantity: 5 })]).expect(201)).body;
    const before = await t.db.purchase.findUniqueOrThrow({ where: { id: r.id }, include: { lines: true } });
    for (const m of ['put', 'patch', 'delete'] as const) await admin[m](`/admin/purchases/${r.id}`).send({ note: 'changed', lines: [] }).expect(404);
    await admin.post(`/admin/purchases/${r.id}`).send({}).expect(404);
    await admin.delete(`/admin/purchases/${r.id}/lines/${r.lines[0].id}`).expect(404);
    expect(await t.db.purchase.findUniqueOrThrow({ where: { id: r.id }, include: { lines: true } })).toEqual(before);
    expect(await onHand(p.variants[0].id)).toBe(5);
  });
});

describe('Purchase permissions', () => {
  it('uses purchase.manage to save, purchase.view to read, ledger.view for the ledger and report.view for reports', async () => {
    const s = await supplier(); const p = await make(0); const v = p.variants[0].id;
    const r = (await buy(s.id, [line(v)]).expect(201)).body;
    const send = (c: TestClient) => c.post('/admin/purchases').send({ supplierId: s.id, purchasedAt: today, lines: [line(v, { quantity: 1 })] });

    const viewer = await as([P.PURCHASE_VIEW]);
    await viewer.get('/admin/purchases').expect(200);
    await viewer.get(`/admin/purchases/${r.id}`).expect(200);
    await viewer.get('/admin/purchases/variants').expect(200);
    await send(viewer).expect(403);
    await viewer.get('/admin/reports/purchases').expect(403);
    await viewer.get('/admin/reports/purchases/export.csv').expect(403);
    await viewer.get(`/admin/suppliers/${s.id}/ledger`).expect(403);

    const manager = await as([P.PURCHASE_MANAGE]);
    await send(manager).expect(201);
    await manager.get('/admin/purchases').expect(403);
    await manager.get(`/admin/purchases/${r.id}`).expect(403);
    await manager.get('/admin/purchases/variants').expect(403);

    const reporter = await as([P.REPORT_VIEW]);
    await reporter.get('/admin/reports/purchases').expect(200);
    await reporter.get('/admin/reports/purchases/export.csv').expect(200);
    await reporter.get('/admin/purchases').expect(403);
    await send(reporter).expect(403);

    await (await as([P.LEDGER_VIEW])).get(`/admin/suppliers/${s.id}/ledger`).expect(200);
    await as([P.ORDER_VIEW]).then(async (c) => { await c.get('/admin/purchases').expect(403); await c.get('/admin/reports/purchases').expect(403); });

    const anon = t.client();
    await anon.get('/admin/purchases').expect(401);
    await anon.post('/admin/purchases').send({}).expect(401);
    await anon.get('/admin/reports/purchases').expect(401);
    await anon.get('/admin/reports/purchases/export.csv').expect(401);
  });
});
