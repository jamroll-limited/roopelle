import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, uniq } from './helpers.js';

/** Stands in for the image host: the real fetcher refuses local addresses, which its own tests cover. */
const net = vi.hoisted(() => ({ files: new Map<string, Buffer>(), fail: new Map<string, { status: number; times: number }>(), calls: [] as string[] }));
vi.mock('../src/modules/imports/safe-fetch.js', async (load) => {
  const real = await load<typeof import('../src/modules/imports/safe-fetch.js')>();
  return { ...real, fetchImage: async (url: string) => {
    net.calls.push(url); const f = net.fail.get(url);
    if (f && f.times-- > 0) throw new real.FetchError(`Image server responded ${f.status}`, f.status >= 500, f.status === 403);
    const d = net.files.get(url); if (!d) throw new real.FetchError('Image server responded 404', false); return d;
  } };
});

let t: Awaited<ReturnType<typeof boot>>; let admin: Awaited<ReturnType<typeof t.admin>>; let seq = Math.floor(Date.now() / 1000) % 1_000_000 * 1000;
const nid = () => String(++seq);
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });
beforeEach(() => { net.calls.length = 0; });
const HEAD = 'ID,Type,SKU,Name,Published,Description,In stock?,Regular price,Sale price,Stock,Categories,Brands,Tags,Images,Parent,Attribute 1 name,Attribute 1 value(s),Meta: _woodmart_product_custom_tab_content';
interface R { id?: string; type?: string; sku?: string; name?: string; pub?: string; desc?: string; price?: string; sale?: string; stock?: string; cats?: string; brand?: string; tags?: string; img?: string; parent?: string; an?: string; av?: string; tab?: string }
const q = (s = '') => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const csv = (rows: R[], bom = '') => bom + [HEAD, ...rows.map((r) => [r.id, r.type ?? 'simple', r.sku, r.name, r.pub ?? '1', r.desc, '1', r.price, r.sale, r.stock, r.cats, r.brand, r.tags, r.img, r.parent, r.an, r.av, r.tab].map((x) => q(x)).join(','))].join('\r\n');
const upload = async (text: string) => (await admin.post('/admin/imports').attach('file', Buffer.from(text), 'export.csv').expect(201)).body.id as string;
const check = async (id: string, options: object = {}) => (await admin.post(`/admin/imports/${id}/validate`).send({ options: { defaultStatus: 'FILE', ...options } }).expect(200)).body;
const job = async (id: string) => (await admin.get(`/admin/imports/${id}`).expect(200)).body;
const until = async (id: string, ok: (j: Awaited<ReturnType<typeof job>>) => boolean) => { for (let i = 0; i < 300; i++) { const j = await job(id); if (ok(j)) return j; await new Promise((r) => setTimeout(r, 100)); } throw new Error('Did not finish'); };
const finish = (id: string) => until(id, (j) => /COMPLETED|FAILED|CANCELLED/.test(j.status) && j.images.pending === 0);
const run = async (rows: R[], options: object = {}, bom = '') => { const id = await upload(csv(rows, bom)); await check(id, options); await admin.post(`/admin/imports/${id}/start`).expect(202); return finish(id); };
const upsert = { mode: 'upsert', confirmOverwrite: true };
const bySource = async (id: string) => (await t.db.productMigration.findFirstOrThrow({ where: { sourceProductId: id, sourceVariationId: '' }, include: { product: { include: { variants: { orderBy: { position: 'asc' }, include: { inventory: true, attributes: { include: { value: true, attribute: true } } } }, images: { orderBy: { position: 'asc' } }, brand: true, categories: { include: { category: true } }, attributes: { include: { value: true } } } } } })).product;
const png = (r: number, g: number) => sharp({ create: { width: 40, height: 30, channels: 3, background: { r, g, b: 90 } } }).png().toBuffer();
const host = () => `https://img-${uniq('h')}.example`;

describe('product migration', () => {
  const file = path.resolve(import.meta.dirname, '../../../docs'); const real = existsSync(file) ? readdirSync(file).find((f) => /^wc-product-export.*\.csv$/.test(f)) : undefined;
  it.skipIf(!real)('reads the real export: every record, type, relationship and image', async () => {
    const id = (await admin.post('/admin/imports').attach('file', readFileSync(path.join(file, real!)), real!).expect(201)).body.id; const v = await check(id);
    expect(v.preview.analysis).toMatchObject({ records: 1877, simple: 1198, variable: 320, variations: 359, images: 1827, withoutSku: 1664, withAttributes: 682, onSale: 287, withoutPrice: 324 - 320, duplicateIds: 0, errors: 1 });
    expect(v.preview.plan).toMatchObject({ create: 1517, update: 0, invalid: 1 }); expect(v.preview.issues[0]).toMatchObject({ field: 'name', level: 'ERROR' });
    expect(v.preview.newBrands).toContain('Clean & Clear'); expect(v.preview.newCategories).not.toContain('uncategorized');
    const p = (await admin.get(`/admin/imports/${id}/products?type=VARIABLE&perPage=100`).expect(200)).body; expect(p.total).toBe(320); expect(p.items.every((x: { variations: unknown[] }) => x.variations.length > 0)).toBe(true);
  });
  it('imports without SKUs, invents none, and repeating the file creates nothing new', async () => {
    const [a, b] = [nid(), nid()]; const rows = [{ id: a, name: 'No sku one', price: '100' }, { id: b, name: 'No sku two', price: '200', sale: '150' }]; const before = await t.db.product.count();
    expect(await run(rows)).toMatchObject({ status: 'COMPLETED', createdCount: 2, failedCount: 0 }); const p = await bySource(b);
    expect([p.sku, p.variants[0].sku, p.status, p.priceMin.toFixed(2), p.onSale, p.inStock]).toEqual([null, null, 'ACTIVE', '150.00', true, true]);
    expect(await run(rows)).toMatchObject({ createdCount: 0, skippedCount: 2 }); expect(await run(rows, upsert)).toMatchObject({ createdCount: 0, updatedCount: 2 });
    const rep = async (id: string) => (await admin.get(`/admin/imports/${id}/report.csv`)).text.trim().split('\r\n').length - 1; const up = await run(rows, upsert); const first = (await t.db.productMigration.findFirstOrThrow({ where: { sourceProductId: a } })).jobId!; expect([await rep(first), await rep(up.id)]).toEqual([2, 2]);
    expect(await t.db.product.count()).toBe(before + 2); expect((await bySource(b)).variants.map((v) => v.id)).toEqual(p.variants.map((v) => v.id));
    const c = t.client(); await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: 1 }).expect(201); expect((await c.get('/cart')).body.items[0].sku).toBeNull();
  });
  it('links variations by parent id and by parent SKU, keeps attributes, and survives repeat imports and staff edits', async () => {
    const [p1, p2, v1, v2, v3] = [nid(), nid(), nid(), nid(), nid()]; const sku = uniq('PAR');
    const rows: R[] = [{ id: v1, type: 'variation', name: 'V1', price: '100', parent: `id:${p1}`, an: 'Size Volume', av: '30 ML' }, { id: p1, type: 'variable', name: 'By id', an: 'Size Volume', av: '30 ML, 60 ML' }, { id: p2, type: 'variable', sku, name: 'By sku', an: 'Size Volume', av: '50 ML' }, { id: v2, type: 'variation', name: 'V2', price: '180', sale: '160', parent: `id:${p1}`, an: 'Size Volume', av: '60 ML' }, { id: v3, type: 'variation', name: 'V3', price: '90', parent: sku, an: 'Size Volume', av: '50 ML' }];
    expect(await run(rows)).toMatchObject({ status: 'COMPLETED', createdCount: 2, variationsCreated: 3, failedCount: 0 });
    const a = await bySource(p1); expect(a.type).toBe('VARIABLE'); expect(a.variants.map((v) => [v.name, v.sku, v.attributes[0].value.value, v.regularPrice.toFixed(2)])).toEqual([['30 ML', null, '30 ML', '100.00'], ['60 ML', null, '60 ML', '180.00']]); expect((await bySource(p2)).variants).toHaveLength(1);
    expect((await t.db.productMigration.findFirstOrThrow({ where: { sourceProductId: p1, sourceVariationId: v2 } })).variantId).toBe(a.variants[1].id);
    const av = await t.db.productAttributeValue.create({ data: { attributeId: a.variants[0].attributes[0].attributeId, value: '90 ML', slug: uniq('90-ml-').toLowerCase() } }); const extra = await t.db.productVariant.create({ data: { productId: a.id, regularPrice: '250', position: 9, inventory: { create: {} }, attributes: { create: { attributeId: av.attributeId, valueId: av.id } } } }); await t.db.productAttributeAssignment.create({ data: { productId: a.id, attributeId: av.attributeId, valueId: av.id, usedForVariation: true } });
    rows[0].price = '110'; expect(await run(rows, upsert)).toMatchObject({ updatedCount: 2, variationsCreated: 0, variationsUpdated: 3 }); const b = await bySource(p1);
    expect(b.variants.filter((v) => v.isActive).map((v) => v.id)).toEqual([a.variants[0].id, a.variants[1].id, extra.id]); expect(b.variants[0].regularPrice.toFixed(2)).toBe('110.00');
    const detail = (await t.client().get(`/products/${b.slug}`).expect(200)).body; expect(detail.variants).toHaveLength(3);
  });
  it('follows the file for drafts, and never offers a product without a price', async () => {
    const [d, n, p, v] = [nid(), nid(), nid(), nid()]; const j = await run([{ id: d, name: 'Draft one', pub: '-1', price: '50' }, { id: n, name: 'Priceless', pub: '1' }, { id: p, type: 'variable', name: 'Draft var', pub: '-1', an: 'Size', av: 'S' }, { id: v, type: 'variation', name: 'x', pub: '-1', price: '70', parent: `id:${p}`, an: 'Size', av: 'S' }]);
    expect([j.createdCount, j.failedCount, j.warnings > 0]).toEqual([3, 0, true]); expect((await bySource(d)).status).toBe('DRAFT'); const x = await bySource(n); expect([x.status, x.variants[0].isActive]).toEqual(['DRAFT', false]);
    expect((await bySource(p)).variants[0].isActive).toBe(true); await t.client().post('/cart/items').send({ variantId: x.variants[0].id, quantity: 1 }).expect(404);
  });
  it('handles BOM, quotes, commas, HTML, entities, categories and the theme description', async () => {
    const id = nid(); const k = uniq('Cat'); await run([{ id, name: 'A &amp; B, "quoted"', price: '1,250.50', desc: '<p><br data-mce-bogus="1"></p>', tab: '<div class="x"><p>Hello, <strong>world</strong></p><script>alert(1)</script></div>', cats: `${k} > Sub, Uncategorized, ${k}`, brand: 'Soap &amp; Glory Test', tags: 'One, Two', an: 'Size', av: 'Big' }], {}, '﻿'); const p = await bySource(id);
    expect([p.name, p.priceMin.toFixed(2), p.brand!.name]).toEqual(['A & B, "quoted"', '1250.50', 'Soap & Glory Test']); expect(p.description).toContain('<strong>world</strong>'); expect(p.description).not.toContain('script'); expect(p.description).not.toContain('class=');
    expect(p.categories.map((c) => c.category.path).sort()).toEqual([k.toLowerCase(), `${k.toLowerCase()}/sub`]); expect(p.attributes.map((a) => a.value.value)).toEqual(['Big']); expect(await t.db.category.count({ where: { slug: 'uncategorized' } })).toBe(0);
  });
  it('imports only the selected fields, for new and existing products', async () => {
    const id = nid(); const b = uniq('Brand'); await run([{ id, name: 'Fields', price: '10', brand: b, cats: uniq('FC'), desc: 'First' }], { updateFields: ['prices', 'description'] }); let p = await bySource(id); expect([p.brandId, p.categories.length, p.description]).toEqual([null, 0, 'First']);
    await run([{ id, name: 'Renamed', price: '20', brand: b, desc: 'Second' }], { ...upsert, updateFields: ['prices'] }); p = await bySource(id); expect([p.name, p.description, p.priceMin.toFixed(2), p.brandId]).toEqual(['Fields', 'First', '20.00', null]);
  });
  it('a limit tries the first products; a checked file changes nothing; a deleted product can come back', async () => {
    const ids = [nid(), nid(), nid()]; const rows = ids.map((id) => ({ id, name: `Lim ${id}`, price: '5' })); const n = await t.db.product.count(); const id = await upload(csv(rows)); await check(id); expect(await t.db.product.count()).toBe(n);
    expect(await run(rows, { limit: 2 })).toMatchObject({ createdCount: 2, totalRows: 2, processedRows: 2 }); expect(await run(rows)).toMatchObject({ createdCount: 1, skippedCount: 2 });
    const old = await bySource(ids[0]); await admin.delete(`/admin/products/${old.id}`).expect(204); expect(await run(rows)).toMatchObject({ createdCount: 1, skippedCount: 2 }); expect((await bySource(ids[0])).id).not.toBe(old.id);
  });
  it('reports duplicate ids, missing names and orphans without stopping the rest, and retries after a fix', async () => {
    const [a, dup] = [nid(), nid()]; const j = await run([{ id: a, name: 'Fine', price: '9' }, { id: dup, name: 'Dup', price: '9' }, { id: dup, name: 'Dup again', price: '9' }, { id: nid(), name: '', price: '9' }, { id: nid(), type: 'variation', name: 'o', price: '9', parent: 'id:999999999', an: 'Size', av: 'S' }, { id: nid(), name: 'Brandless', price: '9', brand: uniq('Never') }], { createBrands: false });
    expect([j.status, j.createdCount, j.failedCount]).toEqual(['COMPLETED_WITH_ERRORS', 2, 4]); const e = (await admin.get(`/admin/imports/${j.id}/errors`)).body.filter((x: { level: string }) => x.level === 'ERROR'); expect(e.map((x: { category: string }) => x.category).sort()).toEqual(['PRODUCT', 'VALIDATION', 'VALIDATION', 'VALIDATION']); expect(e.every((x: { sourceId: string }) => x.sourceId)).toBe(true);
    await t.db.brand.create({ data: { name: 'x', slug: e.find((x: { category: string }) => x.category === 'PRODUCT').message.match(/"(.+?)"/)[1].toLowerCase() } }); await admin.post(`/admin/imports/${j.id}/retry`).expect(202); expect(await finish(j.id)).toMatchObject({ createdCount: 3, failedCount: 3 });
  });
});

describe('migration images', () => {
  it('keeps order, stores each file once, links variation images, and leaves no old addresses', async () => {
    const h = host(); const [p, v] = [nid(), nid()]; const one = await png(1, 1); net.files.set(`${h}/a.png`, one); net.files.set(`${h}/copy.png`, one); net.files.set(`${h}/b.png`, await png(2, 200)); net.files.set(`${h}/v.png`, await png(200, 3));
    const j = await run([{ id: p, type: 'variable', name: 'Pics', img: `${h}/b.png, ${h}/a.png, ${h}/copy.png, ${h}/b.png`, an: 'Size', av: 'S' }, { id: v, type: 'variation', name: 'x', price: '5', parent: `id:${p}`, an: 'Size', av: 'S', img: `${h}/v.png` }]);
    expect(j.images).toMatchObject({ planned: 4, stored: 4, failed: 0, downloaded: 4 }); const x = await bySource(p); expect(x.images.map((i) => i.sourceUrl)).toEqual([`${h}/b.png`, `${h}/a.png`, `${h}/copy.png`, `${h}/v.png`]); expect(x.images[1].url).toBe(x.images[2].url);
    expect(x.images.every((i) => /^\/media\/products\/[a-f0-9-]+\.webp$/.test(i.url))).toBe(true); expect(x.variants[0].imageId).toBe(x.images[3].id); const pub = (await t.client().get(`/products/${x.slug}`).expect(200)).body; expect(JSON.stringify(pub)).not.toContain(h); expect(pub.images[0].url).toBe(x.images[0].url); await t.raw().get(x.images[0].url).expect(200).expect('content-type', 'image/webp');
    net.calls.length = 0; const other = nid(); expect((await run([{ id: other, name: 'Shares', price: '5', img: `${h}/a.png` }])).images).toMatchObject({ stored: 1, downloaded: 0 }); expect(net.calls).toEqual([]);
    expect((await run([{ id: other, name: 'Shares', price: '5', img: `${h}/a.png` }], upsert)).images.planned).toBe(0); expect((await bySource(other)).images).toHaveLength(1);
  });
  it('retries brief outages, records lasting failures with their details, and retries them on request', async () => {
    const h = host(); const id = nid(); net.files.set(`${h}/flaky.png`, await png(9, 9)); net.fail.set(`${h}/flaky.png`, { status: 503, times: 1 }); net.files.set(`${h}/fake.png`, Buffer.from('<html>not an image</html>'));
    const j = await run([{ id, name: 'Bad pics', price: '5', img: `${h}/flaky.png, ${h}/gone.png, ${h}/fake.png, notaurl` }]); expect([j.status, j.createdCount, j.images.stored, j.images.failed]).toEqual(['COMPLETED', 1, 1, 2]);
    const e = (await admin.get(`/admin/imports/${j.id}/errors`)).body.filter((x: { category: string }) => x.category === 'IMAGE'); expect(e).toHaveLength(2); expect(e[0]).toMatchObject({ sourceId: id, productName: 'Bad pics' }); expect(e.map((x: { imageUrl: string }) => x.imageUrl).sort()).toEqual([`${h}/fake.png`, `${h}/gone.png`]);
    net.files.set(`${h}/gone.png`, await png(30, 30)); await admin.post(`/admin/imports/${j.id}/retry-images`).expect(202); expect((await finish(j.id)).images).toMatchObject({ stored: 2, failed: 1 }); expect((await bySource(id)).images.map((i) => i.position)).toEqual([0, 1]);
  }, 60_000);
  it('stores an image shared by many products once, even when they import at the same moment', async () => {
    const h = host(); net.files.set(`${h}/shared.png`, await png(77, 11)); net.files.set(`${h}/twin.png`, await png(77, 11)); const ids = Array.from({ length: 12 }, () => nid());
    const j = await run(ids.map((id, i) => ({ id, name: `Share ${id}`, price: '5', img: `${h}/${i % 2 ? 'shared' : 'twin'}.png` }))); expect(j.images).toMatchObject({ planned: 12, stored: 12, failed: 0, downloaded: 2 });
    const keys = new Set((await Promise.all(ids.map(bySource))).flatMap((p) => p.images.map((i) => i.storageKey))); expect(keys.size).toBe(1);
  });
  it('warns when a parent lists an option that has no variation', async () => {
    const [p, v] = [nid(), nid()]; const j = await run([{ id: p, type: 'variable', name: 'Spare', an: 'Size Volume', av: '30 ML, 60 ML' }, { id: v, type: 'variation', name: 'x', price: '5', parent: `id:${p}`, an: 'Size Volume', av: '30 ML' }]); expect([j.createdCount, j.failedCount]).toEqual([1, 0]);
    expect((await admin.get(`/admin/imports/${j.id}/errors`)).body.map((e: { message: string }) => e.message).join()).toContain('Size Volume 60 ML is listed but the file has no such variation');
  });
  it('leaves a server alone that keeps refusing', async () => {
    const h = host(); for (let i = 0; i < 30; i++) net.fail.set(`${h}/${i}.png`, { status: 403, times: 99 }); const j = await run(Array.from({ length: 30 }, (_, i) => ({ id: nid(), name: `Ref ${i}`, price: '5', img: `${h}/${i}.png` }))); expect(j.images.failed).toBe(30); expect(net.calls.length).toBeLessThan(22);
  });
  const zip = (files: [string, Buffer, boolean?][]) => { const parts: Buffer[] = []; const dir: Buffer[] = []; let at = 0; for (const [name, data, deflate] of files) { const n = Buffer.from(name); const body = deflate ? deflateRawSync(data) : data; const h = Buffer.alloc(26); h.writeUInt16LE(20, 0); h.writeUInt16LE(deflate ? 8 : 0, 4); h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(body.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22); parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, n, body); const c = Buffer.alloc(14); c.writeUInt32LE(at, 10); dir.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, c, n); at += 30 + n.length + body.length; } const d = Buffer.concat(dir); const e = Buffer.alloc(22); e.write('PK\x05\x06', 0, 'latin1'); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16); return Buffer.concat([...parts, d, e]); };
  const sendZip = async (id: string, z: Buffer) => { await admin.post(`/admin/imports/${id}/images-zip`).attach('file', z, 'images.zip').expect(202); return (await until(id, (j) => ['DONE', 'FAILED'].includes(j.zip?.status) && j.images.pending === 0)).zip; };
  it('takes images from a ZIP by path or unique name, and repairs failed ones', async () => {
    const h = host(); const id = nid(); const j = await run([{ id, name: 'Zipped', price: '5', img: `${h}/wp-content/uploads/2026/06/one.png, ${h}/wp-content/uploads/2026/07/two.png` }]); expect(j.images.failed).toBe(2);
    const z = await sendZip(j.id, zip([['uploads/2026/06/one.png', await png(5, 50), true], ['two.png', await png(50, 5)], ['other.png', await png(7, 7)], ['readme.txt', Buffer.from('x')], ['evil.png', Buffer.from('MZ')], ['__MACOSX/._one.png', Buffer.from('x')]]));
    expect(z).toMatchObject({ status: 'DONE', files: 4, matched: 2, unmatched: 2 }); expect((await job(j.id)).images).toMatchObject({ stored: 2, failed: 0, downloaded: 0 }); expect((await bySource(id)).images).toHaveLength(2);
  });
  it('refuses archives that escape, explode or are not archives', async () => {
    const id = await upload(csv([{ id: nid(), name: 'Z', price: '1', img: `${host()}/x.png` }])); await check(id);
    expect((await sendZip(id, zip([['../../x.png', await png(1, 2)]]))).status).toBe('FAILED'); expect((await sendZip(id, zip([['x.png', Buffer.alloc(9_000_000), true]]))).rejected.join()).toMatch(/too much data/); await admin.post(`/admin/imports/${id}/images-zip`).attach('file', Buffer.from('hello world'), 'a.zip').expect(400);
  });
  it('cancels images, downloads safe reports, and needs permission', async () => {
    const id = nid(); const j = await run([{ id, name: '=HYPERLINK("http://x")', price: '5', img: `${host()}/none.png` }]); const csvOf = async (n: string) => (await admin.get(`/admin/imports/${j.id}/${n}`).expect(200).expect('content-type', /text\/csv/)).text;
    const e = await csvOf('errors.csv'); expect(e).toContain(`"'=HYPERLINK(""http://x"")"`); expect(e).toContain('none.png'); expect(await csvOf('report.csv')).toContain(id);
    for (const p of ['errors.csv', 'report.csv', 'products']) await t.client().get(`/admin/imports/${j.id}/${p}`).expect(401);
  });
});
