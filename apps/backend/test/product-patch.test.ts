import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, productBody, uniq } from './helpers.js';
let t: Awaited<ReturnType<typeof boot>>; let admin: Awaited<ReturnType<typeof t.admin>>;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const upload = async (id: string) => (await admin.post(`/admin/products/${id}/images`).attach('image', PNG, 'a.png').expect(201)).body as { id: string };
const attribute = async () => { const slug = uniq('size').toLowerCase(); await admin.post('/admin/attributes').send({ name: slug, slug, values: [{ value: '50ml' }, { value: '100ml' }, { value: '200ml' }] }).expect(201); return slug; };
const detail = async (slug: string) => (await t.client().get(`/products/${slug}`).expect(200)).body;

describe('product patch (storefront on-page editor)', () => {
  it('changes only the fields sent; categories, tags, specs, SEO, images and cost stay', async () => {
    const cat = (await admin.post('/admin/categories').send({ name: uniq('Cat ') }).expect(201)).body; const spec = await attribute();
    const p = (await admin.post('/admin/products').send(productBody({ categoryIds: [cat.id], tags: ['glow'], seoTitle: 'Keep me', specs: { [spec]: ['50ml'] }, shortDescription: '<p>Short</p>', lengthMm: 12 }, { costPrice: '400' })).expect(201)).body;
    const [a, b] = [await upload(p.id), await upload(p.id)];
    const r = (await admin.patch(`/admin/products/${p.id}`).send({ name: 'Renamed product', description: '<p>New <b>text</b></p><script>x</script>', imageIds: [b.id, a.id] }).expect(200)).body;
    expect(r).toMatchObject({ name: 'Renamed product', slug: p.slug, seoTitle: 'Keep me', shortDescription: '<p>Short</p>', lengthMm: 12, description: '<p>New <b>text</b></p>' });
    expect(r.categories.map((c: { categoryId: string }) => c.categoryId)).toEqual([cat.id]); expect(r.tags.map((x: { tag: { name: string } }) => x.tag.name)).toEqual(['glow']);
    expect(r.images.map((i: { id: string }) => i.id)).toEqual([b.id, a.id]); expect(r.variants[0].costPrice).toBe('400');
    const d = await detail(p.slug); expect(d.name).toBe('Renamed product'); expect(d.specs).toHaveLength(1); expect(d.images[0].id).toBe(b.id);
  });
  it('prices, SKU and brand; sale above regular is refused with the field named; null clears', async () => {
    const brand = (await admin.post('/admin/brands').send({ name: uniq('Brand ') }).expect(201)).body;
    const p = (await admin.post('/admin/products').send(productBody()).expect(201)).body; const v = p.variants[0].id;
    const e = (await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v, salePrice: '1200' }] }).expect(400)).body; expect(e.errors[0].path).toBe('variants.0.salePrice');
    await admin.patch(`/admin/products/${p.id}`).send({ brandId: brand.id, variants: [{ id: v, regularPrice: '900', salePrice: '700', sku: uniq('NEW-') }] }).expect(200);
    let d = await detail(p.slug); expect([d.price, d.regularPrice, d.onSale, d.brand.name, d.variants[0].stockQuantity]).toEqual(['700.00', '900.00', true, brand.name, 10]);
    await admin.patch(`/admin/products/${p.id}`).send({ brandId: null, variants: [{ id: v, salePrice: null }] }).expect(200);
    d = await detail(p.slug); expect([d.price, d.onSale, d.brand]).toEqual(['900.00', false, null]);
    await admin.patch(`/admin/products/${p.id}`).send({}).expect(400); await admin.patch(`/admin/products/${p.id}`).send({ brandId: 'missing' }).expect(400);
  });
  it('variations: edit one, add one with its own uploaded image, remove one; others untouched', async () => {
    const size = await attribute();
    const p = (await admin.post('/admin/products').send(productBody({ type: 'VARIABLE', variants: [{ sku: uniq('V'), regularPrice: '100', stockQuantity: 3, attributes: { [size]: '50ml' } }, { sku: uniq('V'), regularPrice: '180', stockQuantity: 5, attributes: { [size]: '100ml' } }] })).expect(201)).body;
    const [v1, v2] = p.variants as { id: string; sku: string }[]; const img = await upload(p.id);
    const r = (await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v1.id, regularPrice: '120' }, { sku: uniq('V'), regularPrice: '300', stockQuantity: 2, imageId: img.id, attributes: { [size]: '200ml' } }] }).expect(200)).body;
    const active = r.variants.filter((v: { isActive: boolean }) => v.isActive); expect(active.map((v: { name: string; sku: string }) => v.name)).toEqual(['50ml', '200ml']); expect(active[0].sku).toBe(v1.sku);
    const d = await detail(p.slug); expect(d.variants.map((v: { price: string; attributes: object; imageId: string | null; stockQuantity: number }) => [v.price, v.attributes, v.imageId, v.stockQuantity])).toEqual([['120.00', { [size]: '50ml' }, null, 3], ['300.00', { [size]: '200ml' }, img.id, 2]]);
    expect(r.variants.find((v: { id: string }) => v.id === v2.id).isActive).toBe(false);
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v1.id }, { id: v1.id.slice(0, -1) + 'x' }] }).expect(400);
    const other = (await admin.post('/admin/products').send(productBody()).expect(201)).body; const foreign = await upload(other.id);
    await admin.patch(`/admin/products/${p.id}`).send({ variants: [{ id: v1.id, imageId: foreign.id }] }).expect(400);
  });
  it('turns a simple product into one with variations and back', async () => {
    const size = await attribute(); const p = (await admin.post('/admin/products').send(productBody()).expect(201)).body; const v = p.variants[0];
    await admin.patch(`/admin/products/${p.id}`).send({ type: 'VARIABLE' }).expect(400);
    await admin.patch(`/admin/products/${p.id}`).send({ type: 'VARIABLE', variants: [{ id: v.id, attributes: { [size]: '50ml' } }, { regularPrice: '1500', attributes: { [size]: '100ml' } }] }).expect(200);
    let d = await detail(p.slug); expect([d.type, d.variants.length, d.variationAttributes[0].slug]).toEqual(['VARIABLE', 2, size]);
    await admin.patch(`/admin/products/${p.id}`).send({ type: 'SIMPLE', variants: [{ id: v.id }] }).expect(200);
    d = await detail(p.slug); expect([d.type, d.variants.length, d.variants[0].attributes, d.variationAttributes]).toEqual(['SIMPLE', 1, {}, []]);
  });
  it('a product’s own returns text overrides the store’s, survives a full admin save, and clears back to it', async () => {
    const p = (await admin.post('/admin/products').send(productBody()).expect(201)).body;
    expect((await detail(p.slug)).returnWindow).toBeNull();
    await admin.patch(`/admin/products/${p.id}`).send({ returnWindow: 'Within 7 days', returnRules: 'Unopened only\nKeep the receipt' }).expect(200);
    await admin.put(`/admin/products/${p.id}`).send({ ...productBody({ name: p.name }), variants: [{ id: p.variants[0].id, sku: p.variants[0].sku, regularPrice: '1000' }] }).expect(200);
    expect(await detail(p.slug)).toMatchObject({ returnWindow: 'Within 7 days', returnRules: 'Unopened only\nKeep the receipt' });
    await admin.patch(`/admin/products/${p.id}`).send({ returnWindow: '', returnRules: null }).expect(200);
    expect(await detail(p.slug)).toMatchObject({ returnWindow: null, returnRules: null });
  });
  it('needs product.edit: guests, customers and order staff are refused', async () => {
    const p = (await admin.post('/admin/products').send(productBody()).expect(201)).body; const body = { name: 'Hacked' };
    await t.client().patch(`/admin/products/${p.id}`).send(body).expect(401);
    const c = t.client(); await t.register(c, { name: 'Cust Omer', email: `${uniq('c')}@test.local`, password: 'Password1' }); await c.patch(`/admin/products/${p.id}`).send(body).expect(403);
    const email = `${uniq('s')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Orders', email, password: 'Password1', roles: ['ORDER_TEAM'] }).expect(201);
    const s = t.client(); await s.post('/auth/login').send({ email, password: 'Password1' }).expect(200); await s.patch(`/admin/products/${p.id}`).send(body).expect(403);
    await t.raw().patch(`/api/v1/admin/products/${p.id}`).set('Origin', 'https://evil.example').send(body).expect(403);
    expect((await detail(p.slug)).name).toBe(p.name);
  });
});

describe('stock is always tracked', () => {
  it('create and update save the variant as tracked, even when the request says otherwise, and status follows on-hand', async () => {
    const p = (await admin.post('/admin/products').send(productBody({}, { stockQuantity: 0, trackInventory: false })).expect(201)).body; const v = p.variants[0].id;
    expect(await t.db.inventory.findUniqueOrThrow({ where: { variantId: v } })).toMatchObject({ trackInventory: true, quantity: 0, stockStatus: 'OUT_OF_STOCK' });
    await t.db.inventory.update({ where: { variantId: v }, data: { trackInventory: false, stockStatus: 'IN_STOCK' } });
    const body = productBody({ name: p.name, slug: p.slug }, { id: v, sku: p.variants[0].sku, trackInventory: false, allowBackorder: true });
    await admin.put(`/admin/products/${p.id}`).send(body).expect(200);
    expect(await t.db.inventory.findUniqueOrThrow({ where: { variantId: v } })).toMatchObject({ trackInventory: true, stockStatus: 'ON_BACKORDER' });
    await t.db.inventory.update({ where: { variantId: v }, data: { trackInventory: false } });
    await admin.patch(`/admin/products/${p.id}`).send({ name: 'Still tracked' }).expect(200);
    expect((await t.db.inventory.findUniqueOrThrow({ where: { variantId: v } })).trackInventory).toBe(true);
  });
});
