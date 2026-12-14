import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { boot, productBody, uniq } from './helpers.js';
const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const password = 'Password123';
const as = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T05_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t05')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'T05 Employee', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};
const brandsList = async () => (await admin.get('/admin/brands').expect(200)).body as { id: string; name: string; country: string | null; logoUrl: string | null; isActive: boolean; productCount: number }[];
const storeBrands = async () => ((await t.client().get('/products').expect(200)).body.facets.brands as { slug: string }[]).map((b) => b.slug);
const supplier = async (o: Record<string, unknown> = {}) => (await admin.post('/admin/suppliers').send({ name: uniq('Shop '), ...o }).expect(201)).body;

describe('Brands', () => {
  it('saves country, logo and the active flag, and counts live products in the admin list', async () => {
    const b = (await admin.post('/admin/brands').send({ name: uniq('Brand '), country: 'South Korea', logoUrl: '/uploads/logo.png' }).expect(201)).body;
    expect(b).toMatchObject({ country: 'South Korea', logoUrl: '/uploads/logo.png', isActive: true });
    expect((await brandsList()).find((x) => x.id === b.id)).toMatchObject({ country: 'South Korea', logoUrl: '/uploads/logo.png', productCount: 0 });
    await admin.post('/admin/products').send(productBody({ brandId: b.id })).expect(201);
    await admin.post('/admin/products').send(productBody({ brandId: b.id })).expect(201);
    expect((await brandsList()).find((x) => x.id === b.id)!.productCount).toBe(2);
  });

  it('refuses to delete a Brand that has products, naming deactivation, and allows it once the products are gone', async () => {
    const b = (await admin.post('/admin/brands').send({ name: uniq('Brand ') }).expect(201)).body;
    const p = (await admin.post('/admin/products').send(productBody({ brandId: b.id })).expect(201)).body;
    const refused = await admin.delete(`/admin/brands/${b.id}`).expect(409);
    expect(refused.body.message).toMatch(/1 product, so it cannot be deleted\. Deactivate it instead/);
    await admin.put(`/admin/brands/${b.id}`).send({ name: b.name, isActive: false }).expect(200);
    await admin.delete(`/admin/brands/${b.id}`).expect(409);
    await admin.delete(`/admin/products/${p.id}`).expect(204);
    await admin.delete(`/admin/brands/${b.id}`).expect(204);
    expect((await brandsList()).some((x) => x.id === b.id)).toBe(false);
  });

  it('hides an inactive Brand from the storefront filters and shows it again when reactivated', async () => {
    const b = (await admin.post('/admin/brands').send({ name: uniq('Filter ') }).expect(201)).body;
    await admin.post('/admin/products').send(productBody({ brandId: b.id })).expect(201);
    expect(await storeBrands()).toContain(b.slug);
    await admin.put(`/admin/brands/${b.id}`).send({ name: b.name, isActive: false }).expect(200);
    expect(await storeBrands()).not.toContain(b.slug);
    await admin.put(`/admin/brands/${b.id}`).send({ name: b.name, isActive: true }).expect(200);
    expect(await storeBrands()).toContain(b.slug);
  });

  it('needs catalog.edit to change Brands and product.view to read them', async () => {
    const viewer = await as([P.PRODUCT_VIEW]);
    await viewer.get('/admin/brands').expect(200);
    await viewer.post('/admin/brands').send({ name: uniq('Nope ') }).expect(403);
    const b = (await admin.post('/admin/brands').send({ name: uniq('Brand ') }).expect(201)).body;
    await viewer.put(`/admin/brands/${b.id}`).send({ name: b.name }).expect(403);
    await viewer.delete(`/admin/brands/${b.id}`).expect(403);
    await (await as([P.CATALOG_EDIT])).post('/admin/brands').send({ name: uniq('Yes ') }).expect(201);
  });
});

describe('Variant MRP', () => {
  it('saves and returns MRP, accepts a sale price above it, and clears it with null', async () => {
    const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1500', salePrice: '1400', mrp: '1200' })).expect(201)).body;
    const read = async () => (await admin.get(`/admin/products/${p.id}`).expect(200)).body.variants[0];
    expect(Number((await read()).mrp)).toBe(1200);
    expect(Number((await read()).salePrice)).toBe(1400);
    const v = (await read()).id;
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, mrp: '1600' }] }).expect(200);
    expect(Number((await read()).mrp)).toBe(1600);
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, mrp: null }] }).expect(200);
    expect((await read()).mrp).toBeNull();
    await admin.post('/admin/products').send(productBody({}, { mrp: 'abc' })).expect(400);
  });

  it('saves, trims, edits and clears a variant barcode; a PATCH that leaves it out keeps it, and two variants may share one', async () => {
    const p = (await admin.post('/admin/products').send(productBody({}, { barcode: '  8901234567890 ' })).expect(201)).body;
    const read = async () => (await admin.get(`/admin/products/${p.id}`).expect(200)).body.variants[0];
    expect((await read()).barcode).toBe('8901234567890');
    const v = (await read()).id;
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, mrp: '900' }] }).expect(200);
    expect((await read()).barcode).toBe('8901234567890');
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, barcode: 'ABC-123' }] }).expect(200);
    expect((await read()).barcode).toBe('ABC-123');
    const twin = (await admin.post('/admin/products').send(productBody({}, { barcode: 'ABC-123' })).expect(201)).body;
    expect(twin.variants[0].barcode).toBe('ABC-123');
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, barcode: '' }] }).expect(200);
    expect((await read()).barcode).toBeNull();
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, barcode: 'x'.repeat(65) }] }).expect(400);
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, barcode: '8901234567890' }] }).expect(200);
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, barcode: null }] }).expect(200);
    expect((await read()).barcode).toBeNull();
  });
});

describe('Suppliers', () => {
  it('seeds the built-in Opening stock Supplier, which cannot be edited or deleted', async () => {
    const os = (await admin.get('/admin/suppliers').expect(200)).body.find((s: { name: string }) => s.name === 'Opening stock');
    expect(os).toMatchObject({ isSystem: true, isActive: true });
    expect(Number(os.openingBalance)).toBe(0);
    await admin.put(`/admin/suppliers/${os.id}`).send({ name: 'Renamed' }).expect(409);
    await admin.delete(`/admin/suppliers/${os.id}`).expect(409);
    await admin.post('/admin/suppliers').send({ name: 'Opening stock' }).expect(409);
    expect(await t.db.supplier.count({ where: { name: 'Opening stock' } })).toBe(1);
  });

  it('creates, edits and lists Suppliers with the phone number normalised', async () => {
    const a = await supplier({ phone: '+8801712345678', ownerName: 'Karim', address: 'Chawkbazar, Dhaka' });
    expect(a).toMatchObject({ phone: '01712345678', ownerName: 'Karim', isSystem: false, isActive: true });
    expect(Number(a.openingBalance)).toBe(0);
    const b = await supplier({ phone: '017-1234 5679' });
    expect(b.phone).toBe('01712345679');
    const edited = (await admin.put(`/admin/suppliers/${a.id}`).send({ name: a.name, phone: '88 01812345678', openingBalance: '300' }).expect(200)).body;
    expect(edited.phone).toBe('01812345678');
    expect(Number(edited.openingBalance)).toBe(300);
    expect((await admin.get('/admin/suppliers').expect(200)).body.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const none = await supplier();
    expect(none.phone).toBeNull();
  });

  it('rejects an invalid phone number, a blank name and a duplicate shop name', async () => {
    const e = (await admin.post('/admin/suppliers').send({ name: uniq('Shop '), phone: '12345' }).expect(400)).body;
    expect(e.errors.map((x: { path: string }) => x.path)).toContain('phone');
    await admin.post('/admin/suppliers').send({ name: '  ' }).expect(400);
    await admin.post('/admin/suppliers').send({ name: uniq('Shop '), openingBalance: '-5' }).expect(400);
    const s = await supplier();
    await admin.post('/admin/suppliers').send({ name: s.name }).expect(409);
  });

  it('deletes a Supplier with no balance, and deactivates one that carries an opening balance', async () => {
    const free = await supplier(); await admin.delete(`/admin/suppliers/${free.id}`).expect(204);
    expect(await t.db.supplier.findUnique({ where: { id: free.id } })).toBeNull();
    const owed = await supplier({ openingBalance: '750' });
    expect((await admin.delete(`/admin/suppliers/${owed.id}`).expect(409)).body.message).toMatch(/Deactivate it instead/);
    const off = (await admin.put(`/admin/suppliers/${owed.id}`).send({ name: owed.name, openingBalance: '750', isActive: false }).expect(200)).body;
    expect(off.isActive).toBe(false);
    expect((await admin.get('/admin/suppliers').expect(200)).body.find((s: { id: string }) => s.id === owed.id).isActive).toBe(false);
    await admin.delete('/admin/suppliers/missing-id').expect(404);
  });

  it('starts the ledger with the opening balance and shows total purchased, total paid and balance to pay', async () => {
    const s = await supplier({ openingBalance: '2500.50' });
    const l = (await admin.get(`/admin/suppliers/${s.id}/ledger`).expect(200)).body;
    expect(l.supplier.id).toBe(s.id);
    expect(l.lines[0]).toMatchObject({ kind: 'OPENING', note: 'Opening balance', amount: '2500.50', balance: '2500.50' });
    expect([l.totalPurchased, l.totalPaid, l.balanceToPay]).toEqual(['0.00', '0.00', '2500.50']);
    const os = (await admin.get('/admin/suppliers').expect(200)).body.find((x: { name: string }) => x.name === 'Opening stock');
    expect((await admin.get(`/admin/suppliers/${os.id}/ledger`).expect(200)).body).toMatchObject({ balanceToPay: '0.00', lines: [{ kind: 'OPENING' }] });
    await admin.get('/admin/suppliers/missing-id/ledger').expect(404);
  });

  it('writes an audit entry for each change', async () => {
    const s = await supplier(); await admin.put(`/admin/suppliers/${s.id}`).send({ name: s.name, isActive: false }).expect(200); await admin.delete(`/admin/suppliers/${s.id}`).expect(204);
    const actions = (await t.db.auditLog.findMany({ where: { entityId: s.id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['supplier.create', 'supplier.update', 'supplier.delete']);
  });

  it('checks each existing permission: product.view reads, supplier.edit writes, ledger.view opens the ledger', async () => {
    const s = await supplier({ openingBalance: '10' });
    const viewer = await as([P.PRODUCT_VIEW]);
    await viewer.get('/admin/suppliers').expect(200);
    await viewer.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(403);
    await viewer.put(`/admin/suppliers/${s.id}`).send({ name: s.name }).expect(403);
    await viewer.delete(`/admin/suppliers/${s.id}`).expect(403);
    await viewer.get(`/admin/suppliers/${s.id}/ledger`).expect(403);
    await (await as([P.PRODUCT_VIEW, P.LEDGER_VIEW])).get(`/admin/suppliers/${s.id}/ledger`).expect(200);
    const editor = await as([P.PRODUCT_VIEW, P.SUPPLIER_EDIT]);
    await editor.post('/admin/suppliers').send({ name: uniq('Shop ') }).expect(201);
    await editor.get(`/admin/suppliers/${s.id}/ledger`).expect(403);
    await as([P.ORDER_VIEW]).then((c) => c.get('/admin/suppliers').expect(403));
    await t.client().get('/admin/suppliers').expect(401);
  });
});
