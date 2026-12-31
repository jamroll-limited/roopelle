import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { StockService } from '../src/modules/stock/stock.service.js';
import { boot, checkoutAddress, productBody, uniq } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const stock = t.app.get(StockService);
afterAll(async () => { await t.app.close(); });

const make = async (o = {}, v = {}) => (await admin.post('/admin/products').send(productBody(o, v)).expect(201)).body;
const vid = (p: { variants: { id: string }[] }) => p.variants[0].id;
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const receive = (variantId: string, quantity: number, code: string, extra: { expiresAt?: Date; unitCost?: string; receivedAt?: Date } = {}) => t.db.$transaction(async (tx) => {
  const b = await stock.receive(tx, { variantId, quantity, kind: 'IMPORT', code, expiresAt: extra.expiresAt, unitCost: extra.unitCost });
  if (extra.receivedAt) await tx.stockBatch.update({ where: { id: b.id }, data: { receivedAt: extra.receivedAt } });
  return b;
});
const take = (variantId: string, quantity: number) => t.db.$transaction((tx) => stock.take(tx, { variantId, quantity, kind: 'SALE', referenceType: 'test', referenceId: 'x' }));
/** On-hand, sum of movements and sum of Batches: all three must agree, and each Batch must equal its own movements. */
const same = async (variantId: string, n: number) => {
  const [inv, mv, bt] = await Promise.all([t.db.inventory.findUniqueOrThrow({ where: { variantId } }), t.db.stockMovement.aggregate({ where: { variantId }, _sum: { quantity: true } }), t.db.stockBatch.aggregate({ where: { variantId }, _sum: { quantity: true } })]);
  expect([inv.quantity, mv._sum.quantity ?? 0, bt._sum.quantity ?? 0]).toEqual([n, n, n]);
  const per = await t.db.stockMovement.groupBy({ by: ['batchId'], where: { variantId }, _sum: { quantity: true } });
  for (const b of await t.db.stockBatch.findMany({ where: { variantId } })) expect(per.find((x) => x.batchId === b.id)?._sum.quantity ?? 0).toBe(b.quantity);
};
const buy = async (variantId: string, quantity: number) => {
  const c = t.client(); await c.post('/cart/items').send({ variantId, quantity }).expect(201);
  await c.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
  return c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true });
};
const orderOf = (o: { orderNumber: string }) => t.db.order.findUniqueOrThrow({ where: { number: Number(o.orderNumber.slice(3)) } });
/** Checkout takes no stock; Confirm does. */
const confirm = (orderId: string) => admin.post(`/admin/orders/${orderId}/confirm`).send({});
const password = 'Password123';
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('CUSTOM_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('stock')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Stock Tester', email, password, roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c;
};

describe('stock ledger', () => {
  it('keeps on-hand equal to the sum of movements after every kind of movement', async () => {
    const p = await make({}, { stockQuantity: 10 }); const v = vid(p);
    await same(v, 10);
    expect((await t.db.stockMovement.findMany({ where: { variantId: v } })).map((m) => [m.kind, m.quantity])).toEqual([['OPENING', 10]]);
    const o = (await buy(v, 3).then((r) => { expect(r.status).toBe(201); return r; })).body; const order = await orderOf(o);
    await same(v, 10);
    await confirm(order.id).expect(200);
    await same(v, 7);
    await admin.post(`/admin/orders/${order.id}/cancel`).send({ reason: 'Out of stock' }).expect(200);
    await same(v, 10);
    await t.db.$transaction((tx) => stock.importTo(tx, v, 15, 'job123456')); await same(v, 15);
    await t.db.$transaction((tx) => stock.importTo(tx, v, 4, 'job123456')); await same(v, 4);
    const kinds = (await t.db.stockMovement.findMany({ where: { variantId: v }, orderBy: { seq: 'asc' } })).map((m) => m.kind);
    expect(new Set(kinds)).toEqual(new Set(['OPENING', 'SALE', 'CANCEL', 'IMPORT']));
  });

  it('allocates first-expiry-first-out: dated soonest first, then undated oldest received first', async () => {
    const v = vid(await make({}, { stockQuantity: 0 }));
    const a = await receive(v, 5, 'A-undated-old', { receivedAt: day('2026-01-01') });
    const b = await receive(v, 5, 'B-dated-late', { expiresAt: day('2027-06-01') });
    const c = await receive(v, 5, 'C-dated-soon', { expiresAt: day('2027-03-01') });
    const d = await receive(v, 5, 'D-undated-new', { receivedAt: day('2026-02-01') });
    const some = await t.db.$transaction((tx) => stock.allocate(tx, v, 12));
    expect(some.allocations.map((x) => [x.batchId, x.quantity])).toEqual([[c.id, 5], [b.id, 5], [a.id, 2]]);
    expect(some.shortage).toBe(0);
    const all = await t.db.$transaction((tx) => stock.allocate(tx, v, 100));
    expect(all.allocations.map((x) => x.batchId)).toEqual([c.id, b.id, a.id, d.id]);
    expect(all.shortage).toBe(80);
  });

  it('takes across several Batches in that order and refuses a shortage without changing anything', async () => {
    const v = vid(await make({}, { stockQuantity: 0 }));
    const a = await receive(v, 5, 'A', { receivedAt: day('2026-01-01') });
    const c = await receive(v, 5, 'C', { expiresAt: day('2027-03-01') });
    const b = await receive(v, 5, 'B', { expiresAt: day('2027-06-01') });
    const d = await receive(v, 5, 'D', { receivedAt: day('2026-02-01') });
    const got = await take(v, 12);
    expect(got.map((x) => [x.batchId, x.quantity])).toEqual([[c.id, 5], [b.id, 5], [a.id, 2]]);
    const left = await t.db.stockBatch.findMany({ where: { variantId: v } });
    expect(Object.fromEntries(left.map((x) => [x.id, x.quantity]))).toEqual({ [a.id]: 3, [b.id]: 0, [c.id]: 0, [d.id]: 5 });
    await same(v, 8);
    await expect(take(v, 9)).rejects.toThrow('Not enough stock');
    await same(v, 8);
    expect((await t.db.stockMovement.findMany({ where: { variantId: v, kind: 'SALE' } })).map((m) => m.quantity).sort()).toEqual([-2, -5, -5]);
  });

  it('with backorders allowed it takes only what exists and never goes below zero', async () => {
    const v = vid(await make({}, { stockQuantity: 2, allowBackorder: true }));
    const got = await take(v, 5);
    expect(got.reduce((n, x) => n + x.quantity, 0)).toBe(2);
    await same(v, 0);
    expect((await t.db.inventory.findUniqueOrThrow({ where: { variantId: v } })).stockStatus).toBe('ON_BACKORDER');
  });

  it('gives a cancelled order back to the Batches it came from', async () => {
    const v = vid(await make({}, { stockQuantity: 0 }));
    const dated = await receive(v, 2, 'DATED', { expiresAt: day('2027-03-01') }); const undated = await receive(v, 5, 'UNDATED');
    const o = (await buy(v, 4).then((r) => { expect(r.status).toBe(201); return r; })).body; const order = await orderOf(o);
    expect((await t.db.stockBatch.findMany({ where: { variantId: v }, orderBy: { code: 'asc' } })).map((b) => b.quantity)).toEqual([2, 5]);
    await confirm(order.id).expect(200);
    expect((await t.db.stockBatch.findMany({ where: { variantId: v }, orderBy: { code: 'asc' } })).map((b) => b.quantity)).toEqual([0, 3]);
    await admin.post(`/admin/orders/${order.id}/cancel`).send({ reason: 'Out of stock' }).expect(200);
    expect((await t.db.stockBatch.findUniqueOrThrow({ where: { id: dated.id } })).quantity).toBe(2);
    expect((await t.db.stockBatch.findUniqueOrThrow({ where: { id: undated.id } })).quantity).toBe(5);
    expect(await t.db.stockMovement.count({ where: { variantId: v, kind: 'CANCEL', referenceId: order.id } })).toBe(2);
    await same(v, 7);
  });

  it('never goes negative under concurrent requests on one variant, and the database refuses a negative too', async () => {
    const v = vid(await make({}, { stockQuantity: 0 }));
    const first = await receive(v, 2, 'ONE', { expiresAt: day('2027-03-01') }); await receive(v, 3, 'TWO');
    const rs = await Promise.allSettled(Array.from({ length: 12 }, () => take(v, 1)));
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(rs.filter((r) => r.status === 'rejected')).toHaveLength(7);
    await same(v, 0);
    expect((await t.db.stockBatch.findMany({ where: { variantId: v } })).every((b) => b.quantity === 0)).toBe(true);
    await expect(t.db.$executeRaw`UPDATE "StockBatch" SET "quantity" = -1 WHERE "id" = ${first.id}`).rejects.toThrow();
    await expect(t.db.$executeRaw`UPDATE "Inventory" SET "quantity" = -1 WHERE "variantId" = ${v}`).rejects.toThrow();
  });

  it('never oversells under parallel confirms spread over several Batches', async () => {
    const v = vid(await make({}, { stockQuantity: 0 }));
    await receive(v, 1, 'ONE', { expiresAt: day('2027-03-01') }); await receive(v, 2, 'TWO');
    const placed = await Promise.all(Array.from({ length: 8 }, () => buy(v, 1)));
    expect(placed.every((r) => r.status === 201)).toBe(true);
    await same(v, 3);
    const rs = await Promise.all(placed.map(async (r) => confirm((await orderOf(r.body)).id)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(3);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(5);
    await same(v, 0);
  });

  it('no endpoint sets stock by hand: adjust and movements are gone and a product save leaves stock alone', async () => {
    const p = await make({}, { stockQuantity: 6 }); const v = vid(p);
    await admin.post('/admin/inventory/adjust').send({ variantId: v, quantity: 99, reason: 'CORRECTION' }).expect(404);
    await admin.get(`/admin/inventory/${v}/movements`).expect(404);
    await admin.put(`/admin/products/${p.id}`).send({ ...productBody({ name: 'Saved again' }), variants: [{ id: v, sku: p.variants[0].sku, regularPrice: '1000', stockQuantity: 999 }] }).expect(200);
    await same(v, 6);
  });

  it('shows every movement on the stock card with Batch, expiry, reason, reference and a running balance that ends at on-hand', async () => {
    const p = await make({}, { stockQuantity: 0 }); const v = vid(p);
    await receive(v, 6, 'LOT-9', { expiresAt: day('2027-03-01'), unitCost: '20.00' });
    const o = (await buy(v, 2).then((r) => { expect(r.status).toBe(201); return r; })).body;
    await confirm((await orderOf(o)).id).expect(200);
    const card = (await admin.get(`/admin/inventory/${v}/stock-card`).expect(200)).body;
    expect(card.movements.map((m: { kind: string; quantity: number; balance: number }) => [m.kind, m.quantity, m.balance])).toEqual([['IMPORT', 6, 6], ['SALE', -2, 4]]);
    expect(card.movements[0]).toMatchObject({ batchCode: 'LOT-9', expiresAt: '2027-03-01T00:00:00.000Z' });
    expect(card.movements[1]).toMatchObject({ batchCode: 'LOT-9', referenceType: 'order', orderNumber: Number(o.orderNumber.slice(3)) });
    expect(card.onHand).toBe(4);
    expect(card.movements.at(-1).balance).toBe(card.onHand);
    await admin.get('/admin/inventory/nope/stock-card').expect(404);
  });

  it('needs Product view for the stock card and Product cost for stock value', async () => {
    const brand = (await admin.post('/admin/brands').send({ name: uniq('Stock Brand ') }).expect(201)).body;
    const empty = (await admin.post('/admin/brands').send({ name: uniq('Empty Brand ') }).expect(201)).body;
    const v = vid(await make({ brandId: brand.id }, { stockQuantity: 0 }));
    await receive(v, 4, 'COSTED', { unitCost: '12.50' }); await receive(v, 2, 'CHEAP', { unitCost: '10.00' });
    const value = (c: { get: typeof admin.get }, id: string) => c.get('/admin/brands').expect(200).then((r) => r.body.find((b: { id: string }) => b.id === id).stockValue);
    expect(await value(admin, brand.id)).toBe('70.00'); expect(await value(admin, empty.id)).toBe('0.00');
    const viewer = await staff([P.PRODUCT_VIEW]); const costing = await staff([P.PRODUCT_VIEW, P.PRODUCT_COST]); const orders = await staff([P.ORDER_VIEW]);
    const path = `/admin/inventory/${v}/stock-card`;
    const card = (await viewer.get(path).expect(200)).body;
    expect(card.batches).toHaveLength(2);
    for (const batch of card.batches) expect(batch).not.toHaveProperty('unitCost');
    expect((await costing.get(path).expect(200)).body.batches[0]).toHaveProperty('unitCost');
    await orders.get(path).expect(403);
    await t.client().get(`/admin/inventory/${v}/stock-card`).expect(401);
    expect(await value(viewer, brand.id)).toBeNull(); expect(await value(costing, brand.id)).toBe('70.00');
  });

  it('lists inventory sorted brand-wise with linked purchase batches, respects cost permission, and exports CSV', async () => {
    const alpha = (await admin.post('/admin/brands').send({ name: uniq('AA Brand ') }).expect(201)).body;
    const zeta = (await admin.post('/admin/brands').send({ name: uniq('ZZ Brand ') }).expect(201)).body;
    const sup = (await admin.post('/admin/suppliers').send({ name: uniq('Batch Supplier ') }).expect(201)).body;
    const pAlpha = await make({ name: uniq('Alpha Cleanser '), brandId: alpha.id }, { stockQuantity: 0 });
    const pZeta = await make({ name: uniq('Zeta Serum '), brandId: zeta.id }, { stockQuantity: 0 });
    const vAlpha = vid(pAlpha); const vZeta = vid(pZeta);

    const pu = (await admin.post('/admin/purchases').send({
      supplierId: sup.id, invoiceNo: 'INV-BATCH-7', purchasedAt: '2026-12-20',
      lines: [{ variantId: vAlpha, quantity: 10, unitCost: '150.00', batchCode: 'LOT-ALPHA-1', expiresAt: '2027-08-01' }],
    }).expect(201)).body;
    await admin.post(`/admin/purchases/${pu.id}/receive`).send({}).expect(200);
    await admin.post(`/admin/purchases/${pu.id}/qa`).send({ lines: [{ lineId: pu.lines[0].id, status: 'PASSED', damagedQuantity: 0 }] }).expect(200);
    await admin.post(`/admin/purchases/${pu.id}/approve`).send({}).expect(200);
    await receive(vZeta, 4, 'LOT-ZETA-1', { unitCost: '50.00' });

    const asc = (await admin.get(`/admin/inventory?brandId=${alpha.id}&sort=brand_asc`).expect(200)).body;
    expect(asc.items).toHaveLength(1);
    expect(asc.items[0]).toMatchObject({
      variantId: vAlpha, onHand: 10, stockValue: '1500.00',
      brand: { id: alpha.id, name: alpha.name },
      batches: [expect.objectContaining({
        code: 'LOT-ALPHA-1', quantity: 10, purchasedQty: 10, source: 'PURCHASE', unitCost: '150.00',
        supplier: { id: sup.id, name: sup.name },
        purchase: expect.objectContaining({ id: pu.id, purchaseNumber: `PU-${pu.number}`, invoiceNo: 'INV-BATCH-7' }),
      })],
    });

    const byPurchase = (await admin.get(`/admin/inventory?q=PU-${pu.number}`).expect(200)).body;
    expect(byPurchase.items.map((x: { variantId: string }) => x.variantId)).toEqual([vAlpha]);

    // By the day stock came in: the purchase date for Alpha, today for Zeta's other batch; a date that cannot be read is ignored.
    const on = async (brandId: string, range: string) => (await admin.get(`/admin/inventory?brandId=${brandId}&${range}`).expect(200)).body.items.length as number;
    expect([await on(alpha.id, 'from=2026-12-20&to=2026-12-20'), await on(alpha.id, 'from=2026-12-21'), await on(alpha.id, 'to=2026-12-19'), await on(alpha.id, 'from=2026-12-01'), await on(alpha.id, 'from=nonsense')]).toEqual([1, 0, 0, 1, 1]);
    const now = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' }); expect([await on(zeta.id, `from=${now}&to=${now}`), await on(zeta.id, 'to=2020-01-01')]).toEqual([1, 0]);
    expect((await admin.get(`/admin/inventory/export.csv?brandId=${alpha.id}&from=2026-12-21`).expect(200)).text).not.toContain(vAlpha);

    // Average price: one Purchase gives its own price; then every Purchase counts once, whatever its quantity. Never purchased: none.
    const avg = async (brandId: string) => (await admin.get(`/admin/inventory?brandId=${brandId}`).expect(200)).body.items[0].averagePrice as string | null;
    expect([await avg(alpha.id), await avg(zeta.id)]).toEqual(['150.00', null]);
    for (const [i, costs] of [['153.00', '153.00'], ['155.00']].entries()) {
      const more = (await admin.post('/admin/purchases').send({ supplierId: sup.id, invoiceNo: `INV-AVG-${i}`, purchasedAt: '2026-12-01', lines: costs.map((unitCost, n) => ({ variantId: vAlpha, quantity: 1 + i, unitCost, batchCode: `AVG-${i}-${n}`, expiresAt: '2027-08-01' })) }).expect(201)).body;
      await admin.post(`/admin/purchases/${more.id}/receive`).send({}).expect(200);
      if (i === 0) expect(await avg(alpha.id)).toBe('150.00'); // not in stock yet
      await admin.post(`/admin/purchases/${more.id}/qa`).send({ lines: more.lines.map((l: { id: string }) => ({ lineId: l.id, status: 'PASSED', damagedQuantity: 0 })) }).expect(200);
      await admin.post(`/admin/purchases/${more.id}/approve`).send({}).expect(200);
    }
    expect(await avg(alpha.id)).toBe('152.67');

    // The price form: the selling price, its margin over the average price, and the storefront's price range follow at once.
    const price = `/admin/inventory/${vAlpha}/price`; const shown = async () => (await admin.get(`/admin/inventory?brandId=${alpha.id}`).expect(200)).body.items[0];
    expect((await admin.put(price).send({ regularPrice: '300', salePrice: '300' }).expect(400)).body.errors[0].path).toBe('salePrice');
    await admin.put('/admin/inventory/nope/price').send({ regularPrice: '300' }).expect(404);
    await admin.put(price).send({ regularPrice: '300', salePrice: '200' }).expect(200);
    expect(await shown()).toMatchObject({ regularPrice: '300.00', salePrice: '200.00', sellingPrice: '200.00', marginRatio: '23.7' });
    expect((await t.db.product.findUniqueOrThrow({ where: { id: pAlpha.id } })).priceMin.toFixed(2)).toBe('200.00');
    // A finished sale period does not hold back a new sale price; one still to come does.
    await t.db.productVariant.update({ where: { id: vAlpha }, data: { saleEndsAt: new Date(Date.now() - 1000) } });
    expect((await shown()).sellingPrice).toBe('300.00');
    await admin.put(price).send({ regularPrice: '300', salePrice: '100' }).expect(200);
    expect(await shown()).toMatchObject({ sellingPrice: '100.00', marginRatio: '-52.7', saleEndsAt: null });
    await t.db.productVariant.update({ where: { id: vAlpha }, data: { saleStartsAt: new Date(Date.now() + 3_600_000) } });
    await admin.put(price).send({ regularPrice: '300', salePrice: '150' }).expect(200);
    expect((await shown()).sellingPrice).toBe('300.00');
    await admin.put(price).send({ regularPrice: '250' }).expect(200);
    expect(await shown()).toMatchObject({ salePrice: null, sellingPrice: '250.00' });

    const viewer = await staff([P.PRODUCT_VIEW]);
    const hidden = (await viewer.get(`/admin/inventory?brandId=${alpha.id}`).expect(200)).body;
    expect(hidden.summary.totalValue).toBeNull();
    expect(hidden.items[0].stockValue).toBeNull();
    expect(hidden.items[0]).toMatchObject({ averagePrice: null, marginRatio: null, sellingPrice: '250.00' });
    await viewer.put(price).send({ regularPrice: '1' }).expect(403);
    expect(hidden.items[0].batches[0].unitCost).toBeNull();

    // One row per variant; with days, only what came in then counts as purchased, while the average price stays over every Purchase.
    const csvOut = async (range = '') => (await admin.get(`/admin/inventory/export.csv?brandId=${alpha.id}${range}`).expect(200)).text.replace('\ufeff', '').trim().split('\r\n');
    expect(await csvOut()).toEqual(['Unique ID,Brand,Product name,Variant,SKU,On hand,Status,Purchased qty,Average price,Selling price,Margin ratio %,Ordered qty,Customers asking,Asked qty', [vAlpha, alpha.name, pAlpha.name, '', pAlpha.variants[0].sku, 14, 'In stock', 14, 152.67, 250, 38.9, 0, 0, 0].join(',')]);
    expect((await csvOut('&from=2026-12-20&to=2026-12-20'))[1]).toContain(',In stock,10,152.67,');
    expect((await viewer.get(`/admin/inventory/export.csv?brandId=${alpha.id}`).expect(200)).text).not.toMatch(/Average|Margin/);
  });
});

it('keeps opening balances, physical checkout reservations and invoice continuity through upgrade', async () => {
  const url = new URL(process.env.DATABASE_URL!); const name = 'roopelle_t06_scratch';
  const root = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString() }); await root.connect();
  await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await root.query(`CREATE DATABASE ${name}`);
  const connectionString = Object.assign(new URL(url), { pathname: `/${name}` }).toString();
  const c = new pg.Client({ connectionString }); await c.connect();
  try {
    const dir = new URL('../prisma/migrations/', import.meta.url);
    const capture = '20261214055900_capture_checkout_reservations';
    const backfill = '20261216000100_checkout_reservations_and_invoices';
    const migrations = readdirSync(dir).filter((n) => /^\d{14}_/.test(n)).sort();
    const migrate = (name: string) => c.query(readFileSync(new URL(`${name}/migration.sql`, dir), 'utf8'));
    for (const m of migrations.filter((n) => n < capture)) await migrate(m);
    await c.query(`INSERT INTO "Product" (id, name, slug, "salesCount", "updatedAt") VALUES ('p1', 'Old product', 'old-product', 9, now())`);
    const rows: [string, number, boolean][] = [
      ['v1', 7, false], ['v2', 0, false], ['v3', -3, true], ['v4', 120, false], ['v5', 0, true], ['v6', 0, false],
    ];
    for (const [id, qty, backorder] of rows) {
      await c.query(`INSERT INTO "ProductVariant" (id, "productId", sku, "regularPrice", "updatedAt") VALUES ($1, 'p1', $1, 100, now())`, [id]);
      await c.query(`INSERT INTO "Inventory" ("variantId", quantity, "allowBackorder", "updatedAt") VALUES ($1, $2, $3, now())`, [id, qty, backorder]);
    }
    for (const status of ['PENDING', 'AWAITING_PAYMENT', 'PROCESSING', 'CONFIRMED', 'PACKED', 'CANCELLED', 'DELIVERED']) {
      await c.query(`INSERT INTO "Order" (id, status, phone, "paymentMethod", subtotal, "grandTotal", "stockReleased", "updatedAt") VALUES ($1, $1::text::"OrderStatus", '01911000001', 'cod', 100, 100, $2, now())`, [status, status === 'CANCELLED']);
    }
    await c.query(`UPDATE "Inventory" SET "trackInventory" = false WHERE "variantId" = 'v6'`);
    await c.query(`INSERT INTO "Order" (id, phone, "paymentMethod", subtotal, "grandTotal", "updatedAt") VALUES ('B', '01911000002', 'cod', 100, 100, now())`);
    // v3: a receipt covers one more unit of the older order, leaving three units owed.
    // v5: cancelling A transfers its only physical unit to B, without changing free stock.
    await c.query(`INSERT INTO "InventoryMovement" (id, "variantId", delta, "quantityAfter", reason, "referenceType", "referenceId", "createdAt") VALUES
      ('last', 'v2', -1, 0, 'ORDER_PLACED', 'order', 'PENDING', now()),
      ('partial', 'v3', -4, -2, 'ORDER_PLACED', 'order', 'AWAITING_PAYMENT', now() - interval '2 minutes'),
      ('backorder', 'v3', -2, -4, 'ORDER_PLACED', 'order', 'PENDING', now() - interval '1 minute'),
      ('receipt', 'v3', 1, -3, 'ADJUSTMENT', NULL, NULL, now()),
      ('released', 'v4', -1, 119, 'ORDER_PLACED', 'order', 'CANCELLED', now() - interval '2 minutes'),
      ('restore', 'v4', 1, 120, 'ORDER_CANCELLED', 'order', 'CANCELLED', now()),
      ('placed-a', 'v5', -1, 0, 'ORDER_PLACED', 'order', 'CANCELLED', now() - interval '2 minutes'),
      ('placed-b', 'v5', -1, -1, 'ORDER_PLACED', 'order', 'B', now() - interval '1 minute'),
      ('cancel-a', 'v5', 1, 0, 'ORDER_CANCELLED', 'order', 'CANCELLED', now())`);
    await c.query(`INSERT INTO "OrderItem" (id, "orderId", "productId", "variantId", sku, "productName", "unitPrice", "regularPrice", quantity, "lineTotal")
      SELECT id, "referenceId", 'p1', "variantId", "variantId", 'Old product', 100, 100, -delta, -delta * 100
      FROM "InventoryMovement" WHERE reason = 'ORDER_PLACED'
      UNION ALL SELECT 'untracked', 'PENDING', 'p1', 'v6', 'v6', 'Old product', 100, 100, 1, 100`);
    await c.query(`UPDATE "Order" o SET subtotal = items.total, "grandTotal" = items.total
      FROM (SELECT "orderId", sum("lineTotal") AS total FROM "OrderItem" GROUP BY "orderId") items WHERE o.id = items."orderId"`);
    await migrate(capture);
    const total = async (table: string) => Number((await c.query(`SELECT coalesce(sum(quantity), 0) AS n FROM "${table}"`)).rows[0].n);
    const owed = rows.filter(([, q]) => q > 0).reduce((n, [, q]) => n + q, 0);
    const batchesMigration = '20261214060000_stock_batches';
    await migrate(batchesMigration);
    const batches = (await c.query(`SELECT id, "variantId", code, "expiresAt", "unitCost", quantity, "supplierId" FROM "StockBatch" ORDER BY "variantId"`)).rows;
    expect(batches.map((b) => [b.id, b.variantId, b.code, b.quantity, b.supplierId])).toEqual(rows.map(([id, q]) => [`opening_${id}`, id, 'OPENING', Math.max(q, 0), 'supplier_opening_stock']));
    expect(batches.every((b) => b.expiresAt === null && Number(b.unitCost) === 0)).toBe(true);
    expect(await total('Inventory')).toBe(owed); expect(await total('StockBatch')).toBe(owed); expect(await total('StockMovement')).toBe(owed);
    expect((await c.query(`SELECT "variantId", kind, quantity FROM "StockMovement" ORDER BY "variantId"`)).rows).toEqual([{ variantId: 'v1', kind: 'OPENING', quantity: 7 }, { variantId: 'v4', kind: 'OPENING', quantity: 120 }]);
    expect((await c.query(`SELECT to_regclass('"InventoryMovement"') AS t`)).rows[0].t).toBeNull();
    await expect(c.query(`UPDATE "StockBatch" SET quantity = -1 WHERE id = 'opening_v1'`)).rejects.toThrow();

    for (const m of migrations.filter((n) => n > batchesMigration && n < backfill)) await migrate(m);
    await c.query(`UPDATE "Order" SET "invoiceNumber" = 9 WHERE id = 'DELIVERED'; INSERT INTO "Counter" (key, value) VALUES ('invoice', 7)`);
    await migrate(backfill);
    expect((await c.query(`SELECT "referenceId", "batchId", quantity FROM "StockMovement" WHERE kind = 'SALE' AND "referenceType" = 'order' ORDER BY "batchId"`)).rows).toEqual([
      { referenceId: 'PENDING', batchId: 'opening_v2', quantity: -1 },
      { referenceId: 'AWAITING_PAYMENT', batchId: 'opening_v3', quantity: -3 },
      { referenceId: 'B', batchId: 'opening_v5', quantity: -1 },
    ]);
    expect(await total('Inventory')).toBe(owed); expect(await total('StockBatch')).toBe(owed); expect(await total('StockMovement')).toBe(owed);
    const invoices = `SELECT id, "invoiceNumber" FROM "Order" WHERE "invoiceNumber" IS NOT NULL ORDER BY "invoiceNumber"`;
    const assigned = (await c.query(invoices)).rows;
    expect(assigned.map((o) => [o.id, o.invoiceNumber])).toEqual([['DELIVERED', 9], ['PROCESSING', 10], ['CONFIRMED', 11], ['PACKED', 12]]);
    expect((await c.query(`SELECT value FROM "Counter" WHERE key = 'invoice'`)).rows[0].value).toBe(12);
    // Already past the drop: no evidence to restore and no numbers to reassign.
    await migrate(capture); await migrate(backfill);
    expect((await c.query(`SELECT id FROM "StockMovement" WHERE kind = 'SALE'`)).rows).toHaveLength(3);
    expect((await c.query(invoices)).rows).toEqual(assigned);

    for (const m of migrations.filter((n) => n > backfill)) await migrate(m);
    const original = config.DATABASE_URL;
    config.DATABASE_URL = connectionString;
    try {
      const upgraded = await boot();
      try {
        const orders = upgraded.app.get(OrdersService);
        const balance = `SELECT i.quantity, b.quantity AS batch FROM "Inventory" i JOIN "StockBatch" b USING ("variantId") WHERE i."variantId" = 'v5'`;
        await orders.transition('B', 'CONFIRMED', null, undefined, false);
        expect((await c.query(balance)).rows).toEqual([{ quantity: 0, batch: 0 }]);
        await orders.transition('B', 'CANCELLED', null, undefined, false);
        expect((await c.query(balance)).rows).toEqual([{ quantity: 1, batch: 1 }]);
        expect((await c.query(`SELECT kind, quantity FROM "StockMovement" WHERE "referenceId" = 'B' ORDER BY seq`)).rows).toEqual([
          { kind: 'SALE', quantity: -1 }, { kind: 'CANCEL', quantity: 1 },
        ]);
        await orders.transition('PENDING', 'REJECTED', null, undefined, false);
        expect((await c.query(`SELECT "variantId", quantity FROM "StockMovement" WHERE "referenceId" = 'PENDING' AND kind = 'CANCEL'`)).rows).toEqual([
          { variantId: 'v2', quantity: 1 },
        ]);
      } finally { await upgraded.app.close(); }
    } finally { config.DATABASE_URL = original; }
  } finally { await c.end(); await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await root.end(); }
}, 120_000);
