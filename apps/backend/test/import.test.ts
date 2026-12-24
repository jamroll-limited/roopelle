import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImportsService } from '../src/modules/imports/imports.service.js';
import { fetchImage, isPublicIp } from '../src/modules/imports/safe-fetch.js';
import { boot, uniq } from './helpers.js';

let t: Awaited<ReturnType<typeof boot>>; let admin: Awaited<ReturnType<typeof t.admin>>;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });
const HEAD = 'ID,Type,SKU,Name,Regular price,Sale price,Stock,Categories,Brands,Images,Parent,Attribute 1 name,Attribute 1 value(s)';
const upload = async (csv: string) => (await admin.post('/admin/imports').attach('file', Buffer.from(csv), 'products.csv').expect(201)).body.id as string;
const run = async (csv: string, options: object) => {
  const id = await upload(csv);
  const v = (await admin.post(`/admin/imports/${id}/validate`).send({ options: { defaultStatus: 'ACTIVE', ...options } }).expect(200)).body;
  await admin.post(`/admin/imports/${id}/start`).expect(202);
  let processed = 0;
  let lastProgress = Date.now();
  for (;;) {
    const j = (await admin.get(`/admin/imports/${id}`).expect(200)).body;
    if (/COMPLETED|FAILED/.test(j.status)) return { id, v, j };
    if (j.processedRows > processed) { processed = j.processedRows; lastProgress = Date.now(); }
    if (Date.now() - lastProgress > 30_000) throw new Error(`Import stalled at ${processed} rows (${j.status})`);
    // A real BullMQ worker commits progress asynchronously; poll its HTTP status without flooding the API.
    await delay(processed ? 1000 : 250);
  }
};

describe('import', () => {
  it('imports 1,600 products in batches through the queue', async () => {
    const k = uniq('B');
    const rows = Array.from({ length: 1600 }, (_, i) => `,simple,${k}-${i},Bulk item ${k} ${i},${100 + i},,${i % 20},"Bulk > Sub ${i % 8}",Brand ${i % 12},,,,`);
    const s = Date.now();
    const { j } = await run([HEAD, ...rows].join('\n'), {});
    console.log(`1,600 products imported in ${((Date.now() - s) / 1000).toFixed(1)}s`);
    expect([j.status, j.createdCount, j.failedCount, j.processedRows]).toEqual(['COMPLETED', 1600, 0, 1600]);
    expect((await t.client().get('/products').query({ category: 'bulk' })).body.total).toBe(1600);
    expect((await t.client().get('/products').query({ category: 'bulk/sub-3' })).body.total).toBe(200);
  }, 240_000);

  it('imports WooCommerce variable products', async () => {
    const k = uniq('W');
    const { j } = await run([HEAD, `900,variable,${k},Var ${k},,,,Skincare,,,,Size,"50ml, 100ml"`, `901,variation,${k}-50,,500,450,3,,,,id:900,Size,50ml`, `902,variation,${k}-100,,800,,4,,,,${k},Size,100ml`].join('\n'), {});
    expect([j.status, j.createdCount]).toEqual(['COMPLETED', 1]);
    const p = await t.db.product.findFirstOrThrow({ where: { sku: k }, include: { variants: { orderBy: { position: 'asc' } } } });
    expect(p.variants.map((v) => v.sku)).toEqual([`${k}-50`, `${k}-100`]);
    expect(p.priceMin.toFixed(2)).toBe('450.00');
  });

  it('saves every imported variant as tracked, with status from its stock', async () => {
    const k = uniq('T');
    const { j } = await run([HEAD, `,simple,${k}-1,Tracked ${k} 1,100,,4,,,,,,`, `,simple,${k}-2,Tracked ${k} 2,100,,,,,,,,`].join('\n'), {});
    expect(j.status).toBe('COMPLETED');
    const inv = await t.db.inventory.findMany({ where: { variant: { sku: { in: [`${k}-1`, `${k}-2`] } } }, include: { variant: { select: { sku: true } } } });
    const by = Object.fromEntries(inv.map((i) => [i.variant.sku, i]));
    expect(by[`${k}-1`]).toMatchObject({ trackInventory: true, quantity: 4, stockStatus: 'IN_STOCK' });
    expect(by[`${k}-2`]).toMatchObject({ trackInventory: true, quantity: 0, stockStatus: 'OUT_OF_STOCK' });
  });

  it('reports bad rows without blocking good ones', async () => {
    const k = uniq('E');
    const { v, j, id } = await run([HEAD, `,simple,${k}-1,Good ${k},100,,1,,,,,,`, `,simple,${k}-2,Bad price,abc,,1,,,,,,`, `,simple,${k}-1,Dup,100,,1,,,,,,`, `,simple,,No sku,100,,1,,,,,,`, `,variation,${k}-9,,5,,1,,,,nope,Size,S`, `,simple,${k}-3,Bad sale,100,150,1,,,,,,`].join('\n'), {});
    expect(v.preview.plan).toMatchObject({ create: 1, invalid: 4 });
    expect([j.status, j.createdCount, j.failedCount]).toEqual(['COMPLETED_WITH_ERRORS', 1, 5]);
    expect((await admin.get(`/admin/imports/${id}/errors`)).body.length).toBeGreaterThanOrEqual(5);
  });

  it('create_only never changes existing products; update needs confirmation and honours selected fields', async () => {
    const k = uniq('U'); const line = (name: string, price: string, stock: string) => [HEAD, `,simple,${k},${name},${price},,${stock},,,,,,`].join('\n');
    await run(line('Original', '100', '5'), {});
    const r2 = await run(line('Changed', '200', '9'), {});
    expect(r2.j.skippedCount).toBe(1);
    const get = () => t.db.product.findFirstOrThrow({ where: { sku: k }, include: { variants: { include: { inventory: true } } } });
    expect((await get()).name).toBe('Original');
    const id = await upload(line('Changed', '200', '9'));
    await admin.post(`/admin/imports/${id}/validate`).send({ options: { mode: 'upsert' } }).expect(200);
    await admin.post(`/admin/imports/${id}/start`).expect(400);
    const r3 = await run(line('Changed', '200', '9'), { mode: 'upsert', confirmOverwrite: true, updateFields: ['prices'] });
    expect(r3.j.updatedCount).toBe(1);
    let p = await get();
    expect([p.name, p.variants[0].regularPrice.toFixed(2), p.variants[0].inventory!.quantity]).toEqual(['Original', '200.00', 5]);
    await run(line('Changed', '200', '9'), { mode: 'upsert', confirmOverwrite: true, updateFields: ['stock'] });
    p = await get();
    expect(p.variants[0].inventory!.quantity).toBe(9);
    expect(await t.db.stockMovement.count({ where: { variantId: p.variants[0].id, kind: 'IMPORT' } })).toBe(1);
  });

  it('validation writes nothing to the catalogue', async () => {
    const k = uniq('N'); const before = await t.db.product.count();
    const id = await upload([HEAD, `,simple,${k},Dry,100,,1,New Cat ${k},New Brand ${k},,,,`].join('\n'));
    await admin.post(`/admin/imports/${id}/validate`).send({ options: {} }).expect(200);
    expect(await t.db.product.count()).toBe(before);
    expect(await t.db.brand.count({ where: { name: `New Brand ${k}` } })).toBe(0);
  });

  it('retries only failed rows after the cause is fixed', async () => {
    const k = uniq('R'); const csv = [HEAD, `,simple,${k}-1,Ok ${k},100,,1,,,,,,`, `,simple,${k}-2,Needs brand,100,,1,,Missing ${k},,,,`].join('\n');
    const { id, j } = await run(csv, { createBrands: false });
    expect([j.createdCount, j.failedCount]).toEqual([1, 1]);
    await admin.post('/admin/brands').send({ name: `Missing ${k}` }).expect(201);
    await t.db.importJob.update({ where: { id }, data: { status: 'QUEUED' } });
    await t.app.get(ImportsService).run(id, true);
    const after = (await admin.get(`/admin/imports/${id}`)).body;
    expect([after.status, after.createdCount, after.failedCount]).toEqual(['COMPLETED', 2, 0]);
  });

  it('resumes after a worker crash without duplicating or losing products', async () => {
    const k = uniq('C'); const rows = Array.from({ length: 120 }, (_, i) => `,simple,${k}-${i},Crash ${k} ${i},100,,1,,,,,,`);
    const id = await upload([HEAD, ...rows].join('\n'));
    await admin.post(`/admin/imports/${id}/validate`).send({ options: {} }).expect(200);
    const svc = t.app.get(ImportsService);
    // The state a crash leaves: one batch committed, job still PROCESSING, 10 products of the next batch already written.
    await t.db.importJob.update({ where: { id }, data: { status: 'PROCESSING', processedRows: 50, createdCount: 50 } });
    for (let i = 0; i < 60; i++) await admin.post('/admin/products').send({ name: `Crash ${k} ${i}`, sku: `${k}-${i}`, variants: [{ sku: `${k}-${i}`, regularPrice: '100' }] }).expect(201);
    await svc.run(id, false); // a first delivery must not touch a running job
    expect((await admin.get(`/admin/imports/${id}`)).body.status).toBe('PROCESSING');
    await Promise.allSettled([svc.run(id, false, true), svc.run(id, false, true)]);
    const j = (await admin.get(`/admin/imports/${id}`)).body;
    expect([j.status, j.createdCount, j.skippedCount, j.processedRows, j.failedCount]).toEqual(['COMPLETED', 110, 10, 120, 0]);
    expect(await t.db.productVariant.count({ where: { sku: { startsWith: `${k}-` } } })).toBe(120);
  });

  it('rejects files that are not spreadsheets, and images that are not images', async () => {
    await admin.post('/admin/imports').attach('file', Buffer.from('x'), 'evil.exe').expect(400);
    const p = await t.db.product.findFirstOrThrow();
    await admin.post(`/admin/products/${p.id}/images`).attach('image', Buffer.from('<svg onload=alert(1)>'), { filename: 'a.png', contentType: 'image/png' }).expect(400);
  });
});

describe('SSRF protection', () => {
  it('classifies addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0.0.0.0']) expect(isPublicIp(ip), ip).toBe(false);
    expect(isPublicIp('8.8.8.8')).toBe(true);
  });
  it('refuses internal targets', async () => {
    for (const u of ['http://127.0.0.1:5432/', 'http://localhost:6379/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd']) await expect(fetchImage(u), u).rejects.toThrow();
  });
});
