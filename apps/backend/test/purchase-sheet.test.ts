import { PERMISSIONS as P, PURCHASE_SHEET_COLUMNS, type PurchaseDetailDTO, type PurchaseSheetPreviewDTO } from '@roopelle/shared';
import ExcelJS from 'exceljs';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, productBody, uniq } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const today = day(); const yesterday = day(-1);
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const supplier = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/suppliers').send({ name: uniq('Sheet Shop '), ...o }).expect(201)).body as { id: string; name: string };
const product = async (stockQuantity = 0) => (await admin.post('/admin/products').send(productBody({}, { stockQuantity })).expect(201)).body as { id: string; name: string; variants: { id: string; sku: string }[] };
type Cell = string | number | Date | null | ExcelJS.CellFormulaValue;
const HEAD: readonly string[] = PURCHASE_SHEET_COLUMNS;
const row = (o: Partial<Record<(typeof PURCHASE_SHEET_COLUMNS)[number], Cell>>) => PURCHASE_SHEET_COLUMNS.map((c) => o[c] ?? null);
const xlsx = async (rows: Cell[][], head: readonly string[] = HEAD) => { const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Any name'); ws.addRow([...head]); rows.forEach((r) => ws.addRow(r)); return Buffer.from(await wb.xlsx.writeBuffer()); };
const csvOf = (rows: Cell[][], head: readonly string[] = HEAD) => Buffer.from([head, ...rows].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n'));
const send = (data: Buffer, name: string, c = admin) => c.post('/admin/purchases/bulk/preview').attach('file', data, name);
const preview = async (data: Buffer, name: string) => (await send(data, name).expect(200)).body as PurchaseSheetPreviewDTO;
const binary = (r: NodeJS.ReadableStream, done: (e: Error | null, b: Buffer) => void) => { const parts: Buffer[] = []; r.on('data', (x: Buffer) => parts.push(x)); r.on('end', () => done(null, Buffer.concat(parts))); };
/** Every table a preview could wrongly write to. */
const counts = () => Promise.all([t.db.purchase.count(), t.db.purchaseLine.count(), t.db.purchaseActivity.count(), t.db.supplier.count(), t.db.productVariant.count(), t.db.stockBatch.count(), t.db.stockMovement.count(), t.db.supplierPayment.count(), t.db.auditLog.count()]);
const onHand = async (variantId: string) => (await t.db.inventory.findUniqueOrThrow({ where: { variantId } })).quantity;
const owed = async (id: string) => (await admin.get(`/admin/suppliers/${id}/ledger`).expect(200)).body.balanceToPay as string;

describe('Bulk purchase templates', () => {
  it('gives an Excel template with headings, two sample rows and instructions, and it can be uploaded as it is', async () => {
    const r = await admin.get('/admin/purchases/bulk/template.xlsx').buffer(true).parse(binary as never).expect(200);
    expect(r.headers['content-type']).toContain(XLSX); expect(r.headers['content-disposition']).toContain('.xlsx');
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Purchases', 'Instructions']);
    expect((wb.worksheets[0].getRow(1).values as string[]).slice(1)).toEqual([...HEAD]); expect(wb.worksheets[0].actualRowCount).toBe(3);
    for (const c of HEAD) expect(wb.worksheets[1].getColumn(1).values).toContain(c);
    const p = await preview(r.body, 'template.xlsx');
    expect(p.rows).toHaveLength(2); expect(p.rows[0]).toMatchObject({ purchasedAt: '2026-12-01', expiresAt: '2028-11-30', quantity: '24', unitCost: '1450' });
  });
  it('gives the same rows as CSV', async () => {
    const r = await admin.get('/admin/purchases/bulk/template.csv').expect(200);
    expect(r.headers['content-type']).toContain('text/csv');
    const lines = r.text.replace('\ufeff', '').trim().split('\r\n');
    expect(lines).toHaveLength(3); expect(lines[0]).toBe(HEAD.join(','));
  });
  it('needs purchase.manage', async () => {
    const role = (await admin.post('/admin/roles').send({ name: uniq('PS_').toUpperCase(), permissions: [P.PURCHASE_VIEW] }).expect(201)).body.name; const email = `${uniq('ps')}@test.local`;
    await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Viewer', email, password: 'Password123', roles: [role] }).expect(201);
    const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200);
    for (const x of ['xlsx', 'csv']) await c.get(`/admin/purchases/bulk/template.${x}`).expect(403);
    await send(csvOf([]), 'a.csv', c).expect(403);
  });
});

describe('Bulk purchase preview', () => {
  it.each(['xlsx', 'csv'])('matches suppliers and SKUs, groups the rows into invoices, adds them up and writes nothing (%s)', async (kind) => {
    const [a, b] = [await supplier(), await supplier()]; const [p, q] = [await product(7), await product()];
    const date = (d: string): Cell => (kind === 'xlsx' ? new Date(`${d}T00:00:00Z`) : d);
    const rows = [
      row({ Supplier: ` ${a.name.toUpperCase()} `, 'Invoice No': 'INV 1', 'Invoice Date': date(yesterday), SKU: p.variants[0].sku.toLowerCase(), Quantity: 10, 'Unit Cost': 25.5, 'Batch Code': 'B-1', 'Expiry Date': date('2031-06-30'), Note: 'Urgent' }),
      row({ Supplier: b.name, SKU: q.variants[0].sku, Quantity: kind === 'csv' ? '1,000' : 1000, 'Unit Cost': 1, 'Batch Code': 'B-2' }),
      row({}),
      row({ Supplier: a.name, 'Invoice No': ' inv  1', 'Invoice Date': yesterday, 'Product Name': q.name.toUpperCase(), Quantity: 2, 'Unit Cost': '0', 'Batch Code': 'B-3' }),
      row({ Supplier: a.name, 'Invoice Date': yesterday, SKU: p.variants[0].sku, Quantity: 1, 'Unit Cost': 100, 'Batch Code': 'B-4' }),
      row({ Supplier: b.name, 'Invoice Date': today, SKU: p.variants[0].sku, Quantity: 1, 'Unit Cost': kind === 'xlsx' ? { formula: '0.1+0.2', result: 0.1 + 0.2, date1904: false } : 0.3, 'Batch Code': 'B-5' }),
    ];
    const before = await counts();
    const r = await preview(kind === 'xlsx' ? await xlsx(rows, HEAD.map((h) => ` ${h.toUpperCase()} `)) : csvOf(rows), `sheet.${kind.toUpperCase()}`);
    expect(await counts()).toEqual(before);

    expect(r.rows.flatMap((x) => x.errors)).toEqual([]);
    expect(r.summary).toEqual({ totalRows: 5, validRows: 5, errorRows: 0, totalPurchases: 3, totalUnits: 1014, totalAmount: '1355.30' });
    expect(r.rows.map((x) => x.rowNumber)).toEqual([2, 3, 5, 6, 7]);
    expect(r.rows[0]).toMatchObject({ supplierId: a.id, supplierName: a.name, variantId: p.variants[0].id, sku: p.variants[0].sku, productLabel: p.name, onHand: 7, lineTotal: '255.00', purchasedAt: yesterday, expiresAt: '2031-06-30' });
    expect(r.rows[1].purchasedAt).toBe(today); expect(r.rows[2].variantId).toBe(q.variants[0].id);
    expect(r.groups).toEqual([
      { supplierId: a.id, invoiceNo: 'INV 1', purchasedAt: yesterday, note: 'Urgent', lines: [{ variantId: p.variants[0].id, quantity: 10, unitCost: '25.50', batchCode: 'B-1', expiresAt: '2031-06-30' }, { variantId: q.variants[0].id, quantity: 2, unitCost: '0.00', batchCode: 'B-3' }] },
      { supplierId: b.id, purchasedAt: today, lines: [{ variantId: q.variants[0].id, quantity: 1000, unitCost: '1.00', batchCode: 'B-2' }, { variantId: p.variants[0].id, quantity: 1, unitCost: '0.30', batchCode: 'B-5' }] },
      { supplierId: a.id, purchasedAt: yesterday, lines: [{ variantId: p.variants[0].id, quantity: 1, unitCost: '100.00', batchCode: 'B-4' }] },
    ]);
  });

  it('says on each row what is wrong with it, and leaves it out of the groups', async () => {
    const [s, off] = [await supplier(), await supplier()]; const [p, gone] = [await product(), await product()];
    await t.db.supplier.update({ where: { id: off.id }, data: { isActive: false } }); await t.db.productVariant.update({ where: { id: gone.variants[0].id }, data: { isActive: false } });
    const good = { Supplier: s.name, 'Invoice Date': yesterday, SKU: p.variants[0].sku, Quantity: 5, 'Unit Cost': 10, 'Batch Code': 'B' };
    const opening = (await t.db.supplier.findFirstOrThrow({ where: { isSystem: true } })).name;
    const cases: [Parameters<typeof row>[0], RegExp][] = [
      [{ SKU: 'NO-SUCH-SKU' }, /SKU “NO-SUCH-SKU” was not found/], [{ SKU: gone.variants[0].sku }, /not active/], [{ SKU: null }, /Enter the SKU/], [{ SKU: null, 'Product Name': 'Nothing like it' }, /was not found/],
      [{ SKU: null, 'Product Name': p.name, Variant: '50ml' }, /no variant “50ml”/],
      [{ Supplier: 'Nobody Ltd' }, /Supplier “Nobody Ltd” was not found/], [{ Supplier: off.name }, /not active/], [{ Supplier: opening }, /cannot be uploaded/], [{ Supplier: null }, /Enter the supplier/],
      [{ Quantity: 0 }, /Quantity “0”/], [{ Quantity: 1.5 }, /Quantity “1.5”/], [{ Quantity: 'ten' }, /Quantity “ten”/], [{ Quantity: null }, /Enter the quantity/],
      [{ 'Unit Cost': -1 }, /Unit cost “-1”/], [{ 'Unit Cost': 1.234 }, /at most 2 decimals/], [{ 'Unit Cost': '10,5' }, /Unit cost “10,5”/],
      [{ 'Invoice Date': day(1) }, /in the future/], [{ 'Invoice Date': '31/12/2025' }, /Invoice date “31\/12\/2025”/], [{ 'Invoice Date': '2025-02-30' }, /not a date/],
      [{ 'Expiry Date': day(-2) }, /Expiry is before the invoice date/], [{ 'Expiry Date': 'soon' }, /Expiry date “soon”/], [{ 'Batch Code': null }, /Enter the batch code/], [{ 'Batch Code': 'x'.repeat(61) }, /longer than 60/],
    ];
    for (const [data, name] of [[await xlsx([row(good), ...cases.map(([o]) => row({ ...good, ...o }))]), 'bad.xlsx'], [csvOf([row(good), ...cases.map(([o]) => row({ ...good, ...o }))]), 'bad.csv']] as const) {
      const r = await preview(data, name);
      expect(r.rows[0].errors).toEqual([]);
      cases.forEach(([o, message], i) => { expect(r.rows[i + 1].errors, JSON.stringify(o)).toEqual([expect.stringMatching(message)]); });
      expect(r.summary).toEqual({ totalRows: cases.length + 1, validRows: 1, errorRows: cases.length, totalPurchases: 1, totalUnits: 5, totalAmount: '50.00' });
      expect(r.groups).toHaveLength(1); expect(r.groups[0].lines).toHaveLength(1);
    }
  });

  it('asks for a SKU when a product name fits several variants, and takes the variant when it is given', async () => {
    const s = await supplier(); const p = await product();
    await t.db.productVariant.update({ where: { id: p.variants[0].id }, data: { name: '50ml' } });
    const second = await t.db.productVariant.create({ data: { productId: p.id, name: '100ml', regularPrice: '10', inventory: { create: { quantity: 3 } } } });
    const base = { Supplier: s.name, 'Product Name': p.name, Quantity: 1, 'Unit Cost': 1, 'Batch Code': 'B' };
    const r = await preview(csvOf([row(base), row({ ...base, Variant: '100ML' })]), 'a.csv');
    expect(r.rows[0].errors).toEqual([expect.stringMatching(/matches 2 variants/)]);
    expect(r.rows[1]).toMatchObject({ variantId: second.id, productLabel: `${p.name} – 100ml`, onHand: 3, errors: [] });
  });

  it('refuses a file it cannot use, and says why', async () => {
    const no = async (data: Buffer, name: string, message: RegExp) => expect((await send(data, name).expect(400)).body.message).toMatch(message);
    await no(csvOf([]), 'a.pdf', /Upload an Excel/); await no(Buffer.from('not a zip'), 'a.xlsx', /not a readable Excel/); await no(await xlsx([]), 'renamed.csv', /not a readable CSV/); await no(Buffer.from('a,"b\n'), 'a.csv', /could not be read/);
    await no(csvOf([]), 'a.csv', /no product rows/); await no(await xlsx([]), 'a.xlsx', /no product rows/); await no(Buffer.from('\r\n'), 'a.csv', /first row/);
    await no(csvOf([['x', 'y']], ['Supplier', 'Quantity']), 'a.csv', /missing the columns Unit Cost, Batch Code, SKU/);
    await no(csvOf([['x', 'y']], ['Supplier', 'supplier']), 'a.csv', /twice/);
    await no(csvOf(Array.from({ length: 201 }, () => row({ Supplier: 'x' }))), 'a.csv', /at most 200/); await no(await xlsx(Array.from({ length: 201 }, () => row({ Supplier: 'x' }))), 'a.xlsx', /at most 200/);
    expect((await admin.post('/admin/purchases/bulk/preview').expect(400)).body.message).toMatch(/Choose an Excel/);
    await send(Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), 'big.csv').expect(413);
  });

  it('warns when the sheet holds more than 20 purchases', async () => {
    const s = await supplier(); const p = await product();
    const r = await preview(csvOf(Array.from({ length: 21 }, (_, i) => row({ Supplier: s.name, 'Invoice No': `N-${i}`, SKU: p.variants[0].sku, Quantity: 1, 'Unit Cost': 1, 'Batch Code': 'B' }))), 'a.csv');
    expect(r.limitError).toMatch(/at most 20 purchases and this one has 21/); expect(r.summary.errorRows).toBe(0);
  });
});

describe('Confirming a checked sheet', () => {
  it('saves every purchase as INVOICED with no stock, cost price or debt, until each is received, checked and approved', async () => {
    const [a, b] = [await supplier(), await supplier()]; const [p, q] = [await product(3), await product()]; const [v, w] = [p.variants[0], q.variants[0]];
    const { groups, summary } = await preview(await xlsx([
      row({ Supplier: a.name, 'Invoice No': 'A-1', SKU: v.sku, Quantity: 10, 'Unit Cost': 20, 'Batch Code': 'L1' }),
      row({ Supplier: a.name, 'Invoice No': 'A-1', SKU: w.sku, Quantity: 4, 'Unit Cost': 50, 'Batch Code': 'L2' }),
      row({ Supplier: b.name, SKU: v.sku, Quantity: 5, 'Unit Cost': 30, 'Batch Code': 'L3' }),
    ]), 'ok.xlsx');
    expect(summary).toMatchObject({ totalPurchases: 2, errorRows: 0 });
    const saved = (await admin.post('/admin/purchases/bulk').send({ purchases: groups }).expect(201)).body.purchases as PurchaseDetailDTO[];
    expect(saved).toMatchObject([{ supplierId: a.id, status: 'INVOICED', invoiceNo: 'A-1', total: '400.00', balance: '0.00' }, { supplierId: b.id, status: 'INVOICED', total: '150.00', balance: '0.00' }]);
    expect(saved.flatMap((x) => x.lines.map((l) => l.batchId))).toEqual([null, null, null]);
    expect(await t.db.auditLog.count({ where: { action: 'purchase.create', entityId: { in: saved.map((x) => x.id) } } })).toBe(2);
    const listed = (await admin.get('/admin/purchases').query({ supplierId: a.id }).expect(200)).body.items; expect(listed).toMatchObject([{ id: saved[0].id, status: 'INVOICED' }]);

    const cost = async () => (await t.db.productVariant.findUniqueOrThrow({ where: { id: w.id } })).costPrice?.toFixed(2) ?? null;
    const untouched = async () => { expect([await onHand(v.id), await onHand(w.id), await owed(a.id), await owed(b.id), await cost()]).toEqual([3, 0, '0.00', '0.00', null]); expect(await t.db.stockBatch.count({ where: { supplierId: { in: [a.id, b.id] } } })).toBe(0); };
    await untouched();
    await admin.post(`/admin/purchases/${saved[0].id}/approve`).send({}).expect(409);
    await admin.post(`/admin/purchases/${saved[0].id}/receive`).send({}).expect(200); await untouched();
    await admin.post(`/admin/purchases/${saved[0].id}/qa`).send({ lines: saved[0].lines.map((l) => ({ lineId: l.id, damagedQuantity: 0 })) }).expect(200); await untouched();
    await admin.post(`/admin/purchases/${saved[0].id}/approve`).send({}).expect(200);
    expect([await onHand(v.id), await onHand(w.id), await owed(a.id), await owed(b.id), await cost()]).toEqual([13, 4, '400.00', '0.00', '50.00']);
  });
});
