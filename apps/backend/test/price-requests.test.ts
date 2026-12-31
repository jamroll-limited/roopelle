import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS as P } from '@roopelle/shared';
import { boot, productBody, uniq, type TestApp, type TestClient } from './helpers.js';

let t: TestApp; let admin: TestClient;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });

const customer = async (name = uniq('Buyer ')) => { const c = t.client(); await t.register(c, { name, email: `${uniq('pr')}@test.local`, password: 'Password1' }); return c; };
const product = async (stockQuantity = 0) => { const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity })).expect(201)).body; return { id: p.id as string, name: p.name as string, variantId: p.variants[0].id as string }; };
const staff = async (keys: string[]) => {
  const role = uniq('PR_'); await t.db.role.create({ data: { name: role, permissions: { create: (await t.db.permission.findMany({ where: { key: { in: keys } } })).map((p) => ({ permissionId: p.id })) } } });
  const email = `${uniq('prs')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Demand Person', email, password: 'Password1', roles: [role] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password1' }).expect(200); return c;
};

describe('price requests for out-of-stock products', () => {
  it('takes one open offer per signed-in Customer, only while the variant is out of stock', async () => {
    const p = await product(); const stocked = await product(5); const offer = { variantId: p.variantId, offeredPrice: '850', quantity: 2, note: 'For Eid' };
    await t.client().post('/price-requests').send(offer).expect(401);
    const c = await customer();
    await c.post('/price-requests').send({ ...offer, offeredPrice: '0' }).expect(400);
    await c.post('/price-requests').send({ ...offer, quantity: 0 }).expect(400);
    await c.post('/price-requests').send({ ...offer, variantId: 'nope' }).expect(404);
    await c.post('/price-requests').send({ ...offer, variantId: stocked.variantId }).expect(409);
    await c.post('/price-requests').send(offer).expect(200);
    await c.post('/price-requests').send({ ...offer, offeredPrice: '900', quantity: 3, note: null }).expect(200);
    expect(await t.db.priceRequest.count({ where: { variantId: p.variantId } })).toBe(1);
    expect((await c.get(`/price-requests/mine?productId=${p.id}`).expect(200)).body).toEqual([{ variantId: p.variantId, offeredPrice: '900.00', quantity: 3, note: null }]);
    expect((await (await customer()).get(`/price-requests/mine?productId=${p.id}`).expect(200)).body).toEqual([]);
  });

  it('lists the demand for staff, follows the status, and needs the permission', async () => {
    const p = await product(); const a = await customer(); const b = await customer();
    await a.post('/price-requests').send({ variantId: p.variantId, offeredPrice: '700', quantity: 1 }).expect(200);
    await b.post('/price-requests').send({ variantId: p.variantId, offeredPrice: '950', quantity: 4 }).expect(200);
    const list = async (q = '') => (await admin.get(`/admin/price-requests?q=${encodeURIComponent(p.name)}${q}`).expect(200)).body;
    const all = await list();
    expect(all).toMatchObject({ total: 2, top: [{ variantId: p.variantId, customers: 2, quantity: 5, bestOffer: '950.00', sellingPrice: '1000.00', onHand: 0 }] });
    expect(all.items[0]).toMatchObject({ offeredPrice: '950.00', quantity: 4, status: 'NEW' });
    expect((await list('&to=2020-01-01')).total).toBe(0);
    const id = all.items[0].id;
    await admin.patch(`/admin/price-requests/${id}`).send({ status: 'CLOSED' }).expect(200);
    expect((await list()).top[0]).toMatchObject({ customers: 1, quantity: 1, bestOffer: '700.00' });
    // A closed offer is history: the same Customer can ask again, and the old one cannot come back beside it.
    await b.post('/price-requests').send({ variantId: p.variantId, offeredPrice: '960', quantity: 1 }).expect(200);
    await admin.patch(`/admin/price-requests/${id}`).send({ status: 'NEW' }).expect(409);
    await admin.patch('/admin/price-requests/nope').send({ status: 'NEW' }).expect(404);
    await (await staff([P.PRODUCT_VIEW])).get('/admin/price-requests').expect(403);
  });

  it('exports Excel with the inventory, what each Customer ordered and the demand, by day and by permission', async () => {
    const p = await product(); const name = uniq('Excel Buyer '); const c = await customer(name); const user = await t.db.user.findFirstOrThrow({ where: { name } });
    await c.post('/price-requests').send({ variantId: p.variantId, offeredPrice: '800', quantity: 2 }).expect(200);
    const order = (placedAt: string, quantity: number, status: 'DELIVERED' | 'CANCELLED' = 'DELIVERED') => t.db.order.create({ data: { userId: user.id, phone: user.phone!, status, paymentMethod: 'cod', subtotal: 1000, grandTotal: 1000, placedAt: new Date(placedAt), items: { create: { productId: p.id, variantId: p.variantId, productName: p.name, unitPrice: 1000, regularPrice: 1000, quantity, lineTotal: 1000 * quantity } } } });
    // 19:00 UTC is already the next day in Bangladesh.
    await order('2026-11-04T19:00:00Z', 3); await order('2026-11-10T06:00:00Z', 2); await order('2026-11-10T07:00:00Z', 9, 'CANCELLED');
    const book = async (who: TestClient, range = '') => {
      const r = await who.get(`/admin/inventory/export.xlsx?q=${encodeURIComponent(p.name)}${range}`).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (x: Buffer) => parts.push(x)); res.on('end', () => done(null, Buffer.concat(parts))); }).expect(200);
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body);
      return Object.fromEntries(wb.worksheets.map((ws) => { const [head, ...rows] = ws.getSheetValues().slice(1).map((x) => (x as unknown[]).slice(1)); return [ws.name, rows.map((x) => Object.fromEntries((head as string[]).map((h, i) => [h, x[i]])))]; }));
    };
    const full = await book(admin);
    expect(Object.keys(full)).toEqual(['Inventory', 'Customer orders', 'Customer demand']);
    expect(full.Inventory).toMatchObject([{ 'Unique ID': p.variantId, 'On hand': 0, Status: 'Out of stock', 'Purchased qty': 0, 'Selling price': 1000, 'Ordered qty': 5, 'Customers asking': 1, 'Asked qty': 2 }]);
    expect(full['Customer orders']).toMatchObject([{ Customer: name, Phone: user.phone, Orders: 2, 'Ordered qty': 5, 'Last ordered': '2026-11-10' }]);
    expect(full['Customer demand']).toMatchObject([{ Customer: name, 'Wanted qty': 2, 'Offered price': 800, 'Selling price': 1000, Status: 'New' }]);
    // The product had no stock come in on that day, yet its orders of that day are there.
    const oneDay = await book(admin, '&from=2026-11-05&to=2026-11-05');
    expect(oneDay.Inventory).toEqual([]); expect(oneDay['Customer orders']).toMatchObject([{ 'Ordered qty': 3 }]); expect(oneDay['Customer demand']).toEqual([]);
    expect(Object.keys(await book(await staff([P.PRODUCT_VIEW])))).toEqual(['Inventory']);
  });
});
