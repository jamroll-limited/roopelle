import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { address, boot, checkoutAddress, productBody, uniq, type TestClient } from './helpers.js';

let t: Awaited<ReturnType<typeof boot>>;
let admin: Awaited<ReturnType<typeof t.admin>>;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => { await t.app.close(); });

const make = async (o = {}, v = {}) => (await admin.post('/admin/products').send(productBody(o, v)).expect(201)).body;
const ship = async (c: TestClient, district: string) => (await c.put('/cart/shipping').send({ district }).expect(200)).body;
const checkout = async (c: TestClient, extra = {}) => { await ship(c, 'Dhaka'); return c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true, ...extra }); };
/** The first listed Police station of a district: checkout needs one. */
const stationIn = async (district: string) => (await t.db.policeStation.findFirstOrThrow({ where: { district: { name: district }, isActive: true }, orderBy: { name: 'asc' }, select: { id: true } })).id;
const add = (c: TestClient, p: { variants: { id: string }[] }, quantity = 1) => c.post('/cart/items').send({ variantId: p.variants[0].id, quantity });

describe('auth', () => {
  it('registers, logs in, logs out, and never returns a hash', async () => {
    const c = t.client(); const email = `${uniq('u')}@test.local`;
    const r = await t.register(c, { name: 'Some One', email, password: 'Password1' });
    expect(JSON.stringify(r.body)).not.toMatch(/argon|hash/i);
    expect(String(r.headers['set-cookie'])).toMatch(/HttpOnly/);
    expect((await c.get('/auth/me')).body.user.email).toBe(email);
    await c.post('/auth/logout').expect(204);
    expect((await c.get('/auth/me')).body.user).toBeNull();
    await c.post('/auth/login').send({ email, password: 'wrong' }).expect(401);
  });
  it('password reset works once, and ends other sessions', async () => {
    const c = t.client(); const email = `${uniq('r')}@test.local`;
    await t.register(c, { name: 'Some One', email, password: 'Password1' });
    await t.client().post('/auth/forgot-password').send({ email }).expect(202);
    const token = /reset-password\?token=([\w-]+)/.exec(t.mail.sent.findLast((m) => m.to === email)!.html)![1];
    await t.client().post('/auth/reset-password').send({ token, password: 'NewPassword2' }).expect(204);
    await t.client().post('/auth/reset-password').send({ token, password: 'NewPassword3' }).expect(400);
    expect((await c.get('/auth/me')).body.user).toBeNull();
    await t.client().post('/auth/login').send({ email, password: 'NewPassword2' }).expect(200);
  });
  it('forgot-password does not reveal whether an account exists', async () => {
    await t.client().post('/auth/forgot-password').send({ email: 'nobody@test.local' }).expect(202);
  });
  it('rejects state-changing requests from other or missing origins', async () => {
    await t.raw().post('/api/v1/auth/login').send({ email: 'a@b.co', password: 'x' }).expect(403);
    await t.raw().post('/api/v1/auth/login').set('Origin', 'https://evil.example').send({ email: 'a@b.co', password: 'x' }).expect(403);
  });
});

describe('permissions', () => {
  it('blocks anonymous users, customers, and staff without the permission', async () => {
    await t.client().get('/admin/orders').expect(401);
    const c = t.client();
    await t.register(c, { name: 'Cust Omer', email: `${uniq('c')}@test.local`, password: 'Password1' });
    await c.get('/admin/orders').expect(403);
    const email = `${uniq('s')}@test.local`;
    await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Order Person', email, password: 'Password1', roles: ['ORDER_TEAM'] }).expect(201);
    const s = t.client(); await s.post('/auth/login').send({ email, password: 'Password1' }).expect(200);
    await s.get('/admin/orders').expect(200);
    await s.post('/admin/products').send(productBody()).expect(403);
    await s.get('/admin/staff').expect(403);
  });
  it('hides cost price from roles without product.cost', async () => {
    const p = await make({}, { costPrice: '400' });
    const email = `${uniq('s')}@test.local`;
    await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Support', email, password: 'Password1', roles: ['ORDER_TEAM'] }).expect(201);
    const s = t.client(); await s.post('/auth/login').send({ email, password: 'Password1' });
    expect((await s.get(`/admin/products/${p.id}`).expect(200)).body.variants[0].costPrice).toBeNull();
    expect(JSON.stringify((await t.client().get(`/products/${p.slug}`)).body)).not.toContain('costPrice');
  });
});

describe('catalogue', () => {
  it('does not expose drafts', async () => {
    const p = await make({ status: 'DRAFT' });
    await t.client().get(`/products/${p.slug}`).expect(404);
  });
  it('searches by name prefix, SKU, brand and typo', async () => {
    const brand = (await admin.post('/admin/brands').send({ name: uniq('Zephyria') }).expect(201)).body;
    const sku = uniq('QX/7-');
    const p = await make({ name: 'Moonpetal Barrier Cream 50ml', brandId: brand.id }, { sku });
    const ids = async (q: string) => (await t.client().get('/search').query({ q }).expect(200)).body.items.map((i: { id: string }) => i.id);
    expect(await ids('moonpet')).toContain(p.id);
    expect(await ids(sku)).toContain(p.id);
    expect(await ids(brand.name)).toContain(p.id);
    expect(await ids('moonpetel barier')).toContain(p.id);
    expect(await ids('xyzzyqwv')).toEqual([]);
    expect((await t.client().get('/search/suggest').query({ q: 'moonp' })).body.products[0].id).toBe(p.id);
  });
  it('survives hostile search input', async () => {
    for (const q of ["'; DROP TABLE \"Product\"; --", '& | ! ( ) :*', '%%%', '\\']) await t.client().get('/search').query({ q }).expect(200);
  });
  it('filters by descendant category, brand, price and sale; caches are invalidated by edits', async () => {
    const parent = (await admin.post('/admin/categories').send({ name: uniq('Par') }).expect(201)).body;
    const child = (await admin.post('/admin/categories').send({ name: uniq('Chi'), parentId: parent.id }).expect(201)).body;
    const p = await make({ categoryIds: [child.id] }, { regularPrice: '500', salePrice: '400' });
    await make({ categoryIds: [parent.id] }, { regularPrice: '900' });
    const list = async (q: object) => (await t.client().get('/products').query({ category: parent.path, ...q }).expect(200)).body;
    expect((await list({})).total).toBe(2);
    expect((await list({ maxPrice: 450 })).items[0].id).toBe(p.id);
    expect((await list({ onSale: 'true' })).total).toBe(1);
    expect((await list({ onSale: 'false' })).total).toBe(2);
    expect((await list({ sort: 'price-desc' })).items[0].price).toBe('900.00');
    await admin.put(`/admin/products/${p.id}`).send({ ...productBody({ name: p.name, categoryIds: [child.id] }), variants: [{ id: p.variants[0].id, sku: p.variants[0].sku, regularPrice: '300' }] }).expect(200);
    expect((await list({ sort: 'price-asc' })).items[0].price).toBe('300.00');
  });
  it('returns variations with independent price and stock', async () => {
    const slug = uniq('size').toLowerCase();
    await admin.post('/admin/attributes').send({ name: slug, slug, values: [{ value: '50ml' }, { value: '100ml' }] }).expect(201);
    const p = (await admin.post('/admin/products').send(productBody({ type: 'VARIABLE', variants: [{ sku: uniq('V'), regularPrice: '100', stockQuantity: 0, attributes: { [slug]: '50ml' } }, { sku: uniq('V'), regularPrice: '180', stockQuantity: 5, attributes: { [slug]: '100ml' } }] })).expect(201)).body;
    const d = (await t.client().get(`/products/${p.slug}`).expect(200)).body;
    expect(d.variants.map((v: { price: string; inStock: boolean }) => [v.price, v.inStock])).toEqual([['100.00', false], ['180.00', true]]);
    expect(d.variationAttributes[0].values).toHaveLength(2);
  });
  it('rejects a duplicate SKU with 409', async () => {
    const sku = uniq('DUP'); await make({}, { sku });
    await admin.post('/admin/products').send(productBody({}, { sku })).expect(409);
  });
  it('strips scripts from descriptions', async () => {
    const p = await make({ description: '<p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>' });
    const d = (await t.client().get(`/products/${p.slug}`)).body.description;
    expect(d).not.toMatch(/script|onclick/);
  });
});

describe('cart, wishlist and coupons', () => {
  it('ignores client prices and enforces stock', async () => {
    const p = await make({}, { stockQuantity: 2 }); const c = t.client();
    const r = await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: 1, price: '1', unitPrice: '1' }).expect(201);
    expect(r.body.subtotal).toBe('1000.00');
    await add(c, p, 2).expect(400);
  });
  it('one guest cannot edit another guest’s item', async () => {
    const p = await make(); const a = t.client(); const b = t.client();
    const item = (await add(a, p)).body.items[0].id; await add(b, p);
    await b.patch(`/cart/items/${item}`).send({ quantity: 5 }).expect(404);
  });
  it('merges a guest cart and wishlist on login without duplicating', async () => {
    const p = await make({}, { stockQuantity: 5 }); const email = `${uniq('m')}@test.local`;
    const c = t.client(); await t.register(c, { name: 'Mer Ger', email, password: 'Password1' });
    await add(c, p, 3); await c.post('/wishlist/items').send({ productId: p.id }); await c.post('/auth/logout');
    const g = t.client(); await add(g, p, 4); await g.post('/wishlist/items').send({ productId: p.id });
    await g.post('/auth/login').send({ email, password: 'Password1' }).expect(200);
    const cart = (await g.get('/cart')).body;
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0].quantity).toBe(5); // 3 + 4 capped at stock
    expect((await g.get('/wishlist')).body.items).toHaveLength(1);
    await g.post('/auth/login').send({ email, password: 'Password1' });
    expect((await g.get('/cart')).body.items[0].quantity).toBe(5);
  });
  it('charges delivery by district and applies the free threshold after discount', async () => {
    const p = await make({}, { regularPrice: '1000' }); const c = t.client(); await add(c, p);
    expect((await c.put('/cart/shipping').send({ district: 'Dhaka' })).body.shippingTotal).toBe('70.00');
    expect((await c.put('/cart/shipping').send({ district: 'Sylhet' })).body.shippingTotal).toBe('130.00');
    await add(c, p);
    expect((await c.get('/cart')).body.shippingTotal).toBe('0.00');
    const code = uniq('TEN').toUpperCase();
    await admin.post('/admin/coupons').send({ code, type: 'PERCENT', value: '10' }).expect(201);
    const r = (await c.post('/cart/coupon').send({ code }).expect(200)).body;
    expect([r.discountTotal, r.shippingTotal, r.grandTotal]).toEqual(['200.00', '130.00', '1930.00']);
  });
  it('rejects expired, unknown and below-minimum coupons', async () => {
    const p = await make(); const c = t.client(); await add(c, p);
    const exp = uniq('EXP').toUpperCase(); const min = uniq('MIN').toUpperCase();
    await admin.post('/admin/coupons').send({ code: exp, type: 'FIXED', value: '50', endsAt: '2020-01-01' });
    await admin.post('/admin/coupons').send({ code: min, type: 'FIXED', value: '50', minSubtotal: '5000' });
    for (const code of [exp, min, 'NOPE123']) await c.post('/cart/coupon').send({ code }).expect(400);
  });
});

describe('checkout and orders', () => {
  describe('checkout page rules', () => {
    const start = async (price = '1500', district = 'Sylhet') => { const p = await make({}, { regularPrice: price, stockQuantity: 20 }); const c = t.client(); await add(c, p); const cart = (await c.put('/cart/shipping').send({ district }).expect(200)).body; return { c, cart, body: { phone: '01712345678', shippingAddress: { ...address, district, policeStationId: await stationIn(district) }, paymentMethod: 'cod', acceptTerms: true } }; };
    const phone = () => `017${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 10)}`;
    it('packaging: first option by default, charged, free over its limit, kept on the order, checked by the server', async () => {
      const { c, cart, body } = await start(); const [bag, box] = cart.packagingOptions; expect([cart.selectedPackagingId, cart.packagingTotal, bag.name, box.cost]).toEqual([bag.id, '0.00', 'Regular Shopping Bag', '100.00']);
      expect(cart.deliveryZones.map((z: { name: string; cost: string; isSelected: boolean }) => [z.name, z.cost, z.isSelected])).toEqual([['Inside Dhaka', '70.00', false], ['Outside Dhaka', '130.00', true]]);
      const gift = (await c.put('/cart/shipping').send({ packagingOptionId: box.id }).expect(200)).body; expect([gift.packagingTotal, gift.grandTotal]).toEqual(['100.00', '1730.00']); await c.put('/cart/shipping').send({ packagingOptionId: 'nope' }).expect(400);
      await c.post('/checkout').send({ ...body, packagingOptionId: 'gone', expectedTotal: '1730.00' }).expect(409); await c.post('/checkout').send({ ...body, packagingOptionId: box.id, expectedTotal: '1630.00' }).expect(409);
      const o = (await c.post('/checkout').send({ ...body, packagingOptionId: box.id, expectedTotal: '1730.00' }).expect(201)).body; const row = await t.db.order.findFirstOrThrow({ where: { number: Number(o.orderNumber.slice(3)) } }); expect([row.packagingName, row.packagingTotal.toFixed(2), row.grandTotal.toFixed(2), row.termsAcceptedAt !== null]).toEqual(['Gift-Ready Box', '100.00', '1730.00', true]);
      const big = await start('5000'); expect(big.cart.packagingOptions[1].cost).toBe('0.00');
    });
    it('a phone number is enough; the order can be tracked by it and no email is attempted', async () => {
      const { c, body } = await start(); const n = t.mail.sent.length; const ph = phone(); const o = (await c.post('/checkout').send({ ...body, phone: ph }).expect(201)).body; expect(t.mail.sent.length).toBe(n);
      await t.client().post('/orders/track').send({ orderNumber: o.orderNumber, phone: ph }).expect(200); await t.client().post('/orders/track').send({ orderNumber: o.orderNumber, email: 'null@test.local' }).expect(404);
      const row = await t.db.order.findFirstOrThrow({ where: { number: Number(o.orderNumber.slice(3)) } }); await admin.patch(`/admin/orders/${row.id}/status`).send({ status: 'CONFIRMED' }).expect(200); await admin.post(`/admin/orders/${row.id}/shipments`).send({ carrier: 'Pathao' }).expect(201); expect(t.mail.sent.length).toBe(n);
    });
    it('terms and area are required; marketing consent needs an email and is stored', async () => {
      const { c, body } = await start(); const fails = async (b: object, path: string) => expect((await c.post('/checkout').send({ ...body, ...b }).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain(path);
      await fails({ acceptTerms: false }, 'acceptTerms'); await fails({ shippingAddress: { ...body.shippingAddress, area: undefined } }, 'shippingAddress.area'); await fails({ marketingConsent: true }, 'email');
      const email = `${uniq('n')}@test.local`; await c.post('/checkout').send({ ...body, email, marketingConsent: true }).expect(201); expect(await t.db.newsletterSubscription.findUnique({ where: { email } })).toMatchObject({ name: address.fullName, source: 'checkout', isActive: true });
      const quiet = `${uniq('q')}@test.local`; const s = await start(); await s.c.post('/checkout').send({ ...s.body, email: quiet }).expect(201); expect(await t.db.newsletterSubscription.findUnique({ where: { email: quiet } })).toBeNull();
    });
    it('a guest cannot reuse a one-per-customer coupon by leaving the email empty', async () => {
      const code = uniq('ONE').toUpperCase(); await admin.post('/admin/coupons').send({ code, type: 'FIXED', value: '50', usageLimitPerCustomer: 1 }).expect(201); const ph = phone();
      const go = async () => { const { c, body } = await start(); await c.post('/cart/coupon').send({ code }).expect(200); return c.post('/checkout').send({ ...body, phone: ph }); };
      expect((await go()).status).toBe(201); const again = await go(); expect([again.status, again.body.message]).toEqual([409, 'You have already used this coupon']);
    });
    it('only working payment methods can be used; others are shown as unavailable outside production', async () => {
      const m = (await t.client().get('/checkout/payment-methods').expect(200)).body; expect(m.map((x: { id: string; available: boolean }) => [x.id, x.available])).toEqual([['paystation', false], ['sslcommerz', false], ['cod', true]]);
      const { c, body } = await start(); await c.post('/checkout').send({ ...body, paymentMethod: 'sslcommerz' }).expect(400); await c.post('/checkout').send({ ...body, paymentMethod: 'paystation' }).expect(400);
    });
  });
  it('emails tracking details unless staff opt out, and refuses unsafe tracking links', async () => {
    const p = await make({}, { stockQuantity: 5 }); const c = t.client(); await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity: 1 });
    const o = (await checkout(c)).body; const row = await t.db.order.findFirstOrThrow({ where: { number: Number(o.orderNumber.replace('RP-', '')) } });
    const mails = () => t.mail.sent.filter((m) => m.subject === `Order ${o.orderNumber}: tracking details`); const send = (b: object) => admin.post(`/admin/orders/${row.id}/shipments`).send(b);
    await send({ carrier: 'Pathao', trackingUrl: 'javascript:alert(1)' }).expect(400);
    await send({ carrier: 'Quiet', notifyCustomer: false }).expect(201); expect(mails()).toHaveLength(0);
    await send({ carrier: '<b>Pathao</b>', trackingNumber: 'T-1', trackingUrl: 'https://track.example/?a=1&b=2' }).expect(201);
    expect(mails()).toHaveLength(1); expect(mails()[0].to).toBe('buyer@test.local');
    expect(mails()[0].html).toContain('T-1'); expect(mails()[0].html).toContain('href="https://track.example/?a=1&amp;b=2"'); expect(mails()[0].html).toContain('&lt;b&gt;Pathao');
  });
  it('homepage keeps the staff order for hand-picked and promotion products, and applies the limit after it', async () => {
    const ps = [await make(), await make(), await make()]; const gone = await make(); const ids = [ps[0].id, gone.id, ps[2].id, ps[1].id]; // oldest first: the opposite of the default order
    const promo = (await admin.post('/admin/promotions').send({ name: uniq('P'), slug: uniq('p'), productIds: ids }).expect(201)).body; await admin.delete(`/admin/products/${gone.id}`);
    for (const config of [{ source: 'manual', productIds: ids, limit: 2 }, { source: 'promotion', promotionId: promo.id, limit: 2 }]) {
      const title = uniq('Sec'); await admin.post('/admin/homepage').send({ type: 'PRODUCT_COLLECTION', title, position: 99, isActive: true, config }).expect(201);
      const body = (await t.client().get('/homepage').expect(200)).body; const sec = (Array.isArray(body) ? body : body.sections).find((x: { title: string }) => x.title === title);
      const at = (id: string) => JSON.stringify(sec.data ?? sec).indexOf(`"id":"${id}"`);
      expect(at(ps[0].id), String(config.source)).toBeGreaterThan(-1); expect(at(ps[2].id)).toBeGreaterThan(at(ps[0].id)); expect(at(ps[1].id)).toBe(-1);
    }
  });
  it('homepage returns the countdown time, banner placement, and showcase text as plain text', async () => {
    const p = await make({ shortDescription: '<p>Deep <b>hydration</b> &amp; repair</p>', tags: ['Daily moisturizer'] }); const b = (await admin.post('/admin/banners').send({ imageUrl: '/media/content/x.webp', title: 'Strip', placement: 'STRIP' }).expect(201)).body; const endsAt = new Date(Date.now() + 3_600_000).toISOString(); const title = uniq('Show');
    await admin.post('/admin/homepage').send({ type: 'PRODUCT_COLLECTION', title, endsAt, position: 98, config: { source: 'manual', productIds: [p.id], layout: 'showcase' } }).expect(201); await admin.post('/admin/homepage').send({ type: 'BANNER_GRID', title: `${title}b`, position: 97, config: { bannerIds: [b.id] } }).expect(201);
    const all = (await t.client().get('/homepage').expect(200)).body as { title: string; endsAt: string; products: { kind: string; tagline: string }[]; banners: { placement: string }[] }[]; const s = all.find((x) => x.title === title)!;
    expect([s.endsAt, s.products[0].kind, s.products[0].tagline]).toEqual([endsAt, 'Daily moisturizer', 'Deep hydration & repair']); expect(all.find((x) => x.title === `${title}b`)!.banners[0].placement).toBe('STRIP');
  });
  it('product pages know their neighbours and the real delivery charges', async () => {
    const day = (d: number) => new Date(Date.UTC(2031, 0, d)); const ps = [await make(), await make(), await make()]; const hidden = await make({ status: 'DRAFT' });
    for (const [i, p] of ps.entries()) await t.db.product.update({ where: { id: p.id }, data: { publishedAt: day(10 - i) } }); await t.db.product.update({ where: { id: hidden.id }, data: { publishedAt: new Date(day(9).getTime() + 1000) } });
    const d = (await t.client().get(`/products/${ps[1].slug}`).expect(200)).body; expect([d.previous.slug, d.next.slug]).toEqual([ps[0].slug, ps[2].slug]);
    await t.db.product.updateMany({ where: { id: { in: ps.map((p) => p.id) } }, data: { publishedAt: day(20) } }); const ids = [...ps].sort((a, b) => (a.id < b.id ? -1 : 1)); await t.app.get((await import('../src/infra/redis.service.js')).RedisService).invalidate('products'); const m = (await t.client().get(`/products/${ids[1].slug}`).expect(200)).body; expect([m.previous.slug, m.next.slug]).toEqual([ids[0].slug, ids[2].slug]);
    await t.db.product.updateMany({ where: { id: { in: ps.map((p) => p.id) } }, data: { status: 'ARCHIVED' } });
    const info = (await t.client().get('/delivery').expect(200)).body; expect(info.map((x: { name: string; cost: string }) => [x.name, x.cost])).toEqual([['Inside Dhaka', '70.00'], ['Outside Dhaka', '130.00']]);
  });
  it('stored times match the database clock, whatever time zone the server uses', async () => {
    const p = await make(); const [r] = await t.db.$queryRaw<{ off: number; tz: string }[]>`SELECT abs(extract(epoch FROM now() - "createdAt"))::int AS off, current_setting('timezone') AS tz FROM "Product" WHERE id = ${p.id}`; expect(r.tz).toBe('UTC'); expect(r.off).toBeLessThan(60);
  });
  it('product lookup searches by name and SKU, resolves ids, hides deleted products and needs permission', async () => {
    const tag = uniq('Look'); const a = await make({ name: `${tag} One` }, { sku: `${tag}-S1` }); const b = await make({ name: `${tag} Two` });
    const find = async (q: string) => (await admin.get(`/admin/products/lookup?${q}`).expect(200)).body as { id: string; name: string; sku: string }[];
    expect((await find(`q=${tag}`)).map((x) => x.name)).toEqual([`${tag} One`, `${tag} Two`]);
    expect(await find(`q=${tag}-S1`)).toMatchObject([{ id: a.id, sku: `${tag}-S1` }]);
    expect((await find(`ids=${b.id},missing`)).map((x) => x.id)).toEqual([b.id]); expect(await find('ids=')).toEqual([]);
    await admin.delete(`/admin/products/${b.id}`); expect(await find(`ids=${b.id}`)).toEqual([]);
    await t.client().get('/admin/products/lookup').expect(401);
  });
  it('places a COD order, takes no stock until Confirm, snapshots the product, and emails once', async () => {
    const p = await make({}, { regularPrice: '1500', stockQuantity: 3 }); const c = t.client(); await add(c, p, 2);
    const o = (await checkout(c).then((r) => { expect(r.status).toBe(201); return r; })).body;
    expect(o.grandTotal).toBe('3000.00');
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(3);
    expect(t.mail.sent.filter((m) => m.subject.includes(o.orderNumber))).toHaveLength(1);
    const placed = await t.db.order.findUniqueOrThrow({ where: { number: Number(o.orderNumber.slice(3)) } });
    await admin.post(`/admin/orders/${placed.id}/confirm`).send({}).expect(200);
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(1);
    expect((await c.get('/cart')).body.items).toEqual([]);
    await admin.put(`/admin/products/${p.id}`).send({ ...productBody({ name: 'Renamed later' }), variants: [{ id: p.variants[0].id, sku: p.variants[0].sku, regularPrice: '9999' }] }).expect(200);
    const v = (await t.client().get(`/orders/${o.orderNumber}`).query({ token: o.accessToken }).expect(200)).body;
    expect(v.items[0].productName).toBe(p.name);
    expect(v.items[0].unitPrice).toBe('1500');
    expect(v).not.toHaveProperty('accessTokenHash');
    expect(t.mail.sent.filter((m) => m.subject.includes(o.orderNumber))).toHaveLength(2);
  });
  it('hides an order from strangers; tracking needs a matching contact and leaks no address', async () => {
    const p = await make(); const c = t.client(); await add(c, p); const o = (await checkout(c)).body;
    await t.client().get(`/orders/${o.orderNumber}`).expect(404);
    await t.client().get(`/orders/${o.orderNumber}`).query({ token: 'wrong' }).expect(404);
    await t.client().post('/orders/track').send({ orderNumber: o.orderNumber, email: 'other@test.local' }).expect(404);
    const r = (await t.client().post('/orders/track').send({ orderNumber: o.orderNumber, email: 'buyer@test.local' }).expect(200)).body;
    expect(r.status).toBe('PENDING');
    expect(JSON.stringify(r)).not.toContain('House 1');
  });
  it('checkout never refuses for stock; Confirm never oversells: 8 simultaneous buyers, 3 in stock', async () => {
    const p = await make({}, { stockQuantity: 3 });
    const buyers = await Promise.all(Array.from({ length: 8 }, async () => { const c = t.client(); await add(c, p); await ship(c, 'Dhaka'); return c; }));
    const addr = await checkoutAddress(t.db); const rs = await Promise.all(buyers.map((c) => c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: addr, paymentMethod: 'cod', acceptTerms: true })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(8);
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(3);
    const ids = await Promise.all(rs.map(async (r) => (await t.db.order.findUniqueOrThrow({ where: { number: Number(r.body.orderNumber.slice(3)) } })).id));
    const confirms = await Promise.all(ids.map((id) => admin.post(`/admin/orders/${id}/confirm`).send({})));
    expect(confirms.filter((r) => r.status === 200)).toHaveLength(3);
    expect(confirms.filter((r) => r.status === 409)).toHaveLength(5);
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(0);
  });
  it('double submit creates one order', async () => {
    const p = await make({}, { stockQuantity: 10 }); const c = t.client(); await add(c, p); await ship(c, 'Dhaka');
    const body = { email: 'buyer@test.local', phone: '01712345678', shippingAddress: await checkoutAddress(t.db), paymentMethod: 'cod', acceptTerms: true };
    const rs = await Promise.all([c.post('/checkout').send(body), c.post('/checkout').send(body)]);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(10);
  });
  it('a single-use coupon cannot be used by two simultaneous orders', async () => {
    const code = uniq('ONE').toUpperCase(); await admin.post('/admin/coupons').send({ code, type: 'FIXED', value: '100', usageLimit: 1 });
    const p = await make();
    const cs = await Promise.all([1, 2].map(async () => { const c = t.client(); await add(c, p); await c.post('/cart/coupon').send({ code }).expect(200); await ship(c, 'Dhaka'); return c; }));
    const addr = await checkoutAddress(t.db); const rs = await Promise.all(cs.map((c) => c.post('/checkout').send({ email: 'buyer@test.local', phone: '01712345678', shippingAddress: addr, paymentMethod: 'cod', acceptTerms: true })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
  });
  it('rejects a stale total, a Police station outside the district and an unconfigured payment provider', async () => {
    const p = await make(); const c = t.client(); await add(c, p);
    const sylhet = await t.db.policeStation.findFirstOrThrow({ where: { district: { name: 'Sylhet' } } });
    expect((await checkout(c, { expectedTotal: '1.00' })).status).toBe(409);
    expect((await checkout(c, { shippingAddress: { ...address, policeStationId: sylhet.id } })).status).toBe(400);
    expect((await checkout(c, { shippingAddress: { ...address, policeStationId: 'missing' } })).status).toBe(400);
    expect((await checkout(c, { paymentMethod: 'sslcommerz' })).status).toBe(400);
  });
  it('an unconfigured payment callback can never mark an order paid', async () => {
    const p = await make(); const c = t.client(); await add(c, p); const o = (await checkout(c)).body;
    const pay = await t.db.payment.findFirstOrThrow({ where: { order: { number: Number(o.orderNumber.slice(3)) } } });
    await t.raw().post('/api/v1/payments/sslcommerz/ipn').type('form').send({ tran_id: pay.id, val_id: 'x', status: 'VALID' }).expect(404);
    expect((await t.db.payment.findUniqueOrThrow({ where: { id: pay.id } })).status).toBe('UNPAID');
  });
  it('enforces transitions, restores stock exactly once on cancel, and marks COD paid on delivery', async () => {
    const p = await make({}, { stockQuantity: 5 }); const c = t.client(); await add(c, p, 2); const o = (await checkout(c)).body;
    const row = await t.db.order.findUniqueOrThrow({ where: { number: Number(o.orderNumber.slice(3)) } });
    const set = (id: string, status: string) => admin.patch(`/admin/orders/${id}/status`).send({ status });
    await set(row.id, 'DELIVERED').expect(400);
    await set(row.id, 'CONFIRMED').expect(200);
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(3);
    const cancel = (id: string) => admin.post(`/admin/orders/${id}/cancel`).send({ reason: 'Out of stock' });
    await set(row.id, 'CANCELLED').expect(400); // staff cancel with a reason, through its own route
    const rs = await Promise.all([cancel(row.id), cancel(row.id)]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await t.db.inventory.findUnique({ where: { variantId: p.variants[0].id } }))!.quantity).toBe(5);
    await set(row.id, 'CONFIRMED').expect(400); // a cancelled order stays cancelled
    await add(c, p); const o2 = (await checkout(c)).body;
    const { id: id2, grandTotal } = await t.db.order.findUniqueOrThrow({ where: { number: Number(o2.orderNumber.slice(3)) } });
    for (const s of ['CONFIRMED', 'PACKED']) await set(id2, s).expect(200);
    const handoverId = await t.handOver(admin, id2);
    await admin.post(`/admin/orders/${id2}/outcome`).send({ outcome: 'DELIVERED', cashCollected: String(grandTotal) }).expect(200);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: id2 } })).paymentStatus).toBe('PAID');
    expect(await t.db.auditLog.count({ where: { entityId: id2, action: 'order.status' } })).toBe(2);
    expect(await t.db.auditLog.count({ where: { entityId: handoverId, action: 'handover.accept' } })).toBe(1);
    expect(await t.db.auditLog.count({ where: { entityId: id2, action: 'order.outcome' } })).toBe(1);
  });
  it('customers see only their own orders and addresses', async () => {
    const mk = async () => { const c = t.client(); await t.register(c, { name: 'Own Er', email: `${uniq('o')}@test.local`, password: 'Password1' }); return c; };
    const a = await mk(); const b = await mk(); const p = await make();
    await add(a, p); const o = (await checkout(a)).body;
    expect((await a.get('/account/orders')).body).toHaveLength(1);
    expect((await b.get('/account/orders')).body).toHaveLength(0);
    await b.get(`/orders/${o.orderNumber}`).expect(404);
    const ad = (await a.post('/account/addresses').send(address).expect(201)).body;
    await b.delete(`/account/addresses/${ad.id}`).expect(404);
    await b.put(`/account/addresses/${ad.id}`).send(address).expect(404);
  });
});
