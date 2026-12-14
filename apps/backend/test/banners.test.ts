import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisService } from '../src/infra/redis.service.js';
import { BANNER_CLICK_WINDOW_SECONDS } from '../src/modules/content/banners.service.js';
import { boot, productBody, uniq, type TestApp, type TestClient } from './helpers.js';

let t: TestApp; let admin: TestClient; let redis: RedisService; let visitor = 0;
beforeAll(async () => { t = await boot(); admin = await t.admin(); redis = t.app.get(RedisService); await t.db.banner.deleteMany({ where: { imageUrl: image } }); });
afterAll(async () => { await t.db.banner.deleteMany({ where: { imageUrl: image } }); await t.app.close(); });

const HOUR = 3_600_000;
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const image = '/media/content/x.webp';
const make = (data: Record<string, unknown>) => t.db.banner.create({ data: { imageUrl: image, placement: 'POPUP', ...data } as never });
const clicks = async (id: string) => (await t.db.banner.findUniqueOrThrow({ where: { id } })).clickCount;
/** A click from a browser; every call is a new visitor unless an address is given. */
const go = (id: string, o: { ip?: string; ua?: string } = {}) => t.raw().get(`/api/v1/banners/${id}/go`).set('User-Agent', o.ua ?? BROWSER).set('X-Forwarded-For', o.ip ?? `10.30.0.${++visitor}`);
const where = async (id: string, o?: { ip?: string; ua?: string }) => { const r = await go(id, o).expect(302); return r.headers.location as string; };
const key = (id: string, ip: string, ua: string) => `banner-click:${id}:${createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 32)}`;

describe('banner links', () => {
  it('sends each link type to the storefront page of its target', async () => {
    const p = (await admin.post('/admin/products').send(productBody()).expect(201)).body;
    const c = (await admin.post('/admin/categories').send({ name: uniq('Cat ') }).expect(201)).body;
    const b = (await admin.post('/admin/brands').send({ name: uniq('Brand ') }).expect(201)).body;
    const at = async (linkType: string, linkValue: string) => where((await make({ linkType, linkValue })).id);
    expect(await at('PRODUCT', p.id)).toBe(`/product/${p.slug}`);
    expect(await at('CATEGORY', c.id)).toBe(`/product-category/${c.path}`);
    expect(await at('BRAND', b.id)).toBe(`/brand/${b.slug}`);
    expect(await at('OFFER_PAGE', '/shop?onSale=true')).toBe('/shop?onSale=true');
    expect(await at('URL', 'https://example.com/sale')).toBe('https://example.com/sale');
    expect(await at('URL', '/brand/cerave')).toBe('/brand/cerave');
  });

  it('a deleted, archived or switched-off target sends the visitor to the home page', async () => {
    const gone = (await admin.post('/admin/products').send(productBody()).expect(201)).body; await admin.delete(`/admin/products/${gone.id}`);
    const archived = (await admin.post('/admin/products').send(productBody()).expect(201)).body; await t.db.product.update({ where: { id: archived.id }, data: { status: 'ARCHIVED' } });
    const c = (await admin.post('/admin/categories').send({ name: uniq('Cat ') }).expect(201)).body; await t.db.category.update({ where: { id: c.id }, data: { isActive: false } });
    const b = (await admin.post('/admin/brands').send({ name: uniq('Brand ') }).expect(201)).body; await t.db.brand.update({ where: { id: b.id }, data: { isActive: false } });
    for (const [linkType, linkValue] of [['PRODUCT', gone.id], ['PRODUCT', archived.id], ['PRODUCT', 'no-such-id'], ['CATEGORY', c.id], ['BRAND', b.id]]) expect(await where((await make({ linkType, linkValue })).id), `${linkType} ${linkValue}`).toBe('/');
    expect(await where((await make({})).id), 'no link').toBe('/');
    expect(await where('no-such-banner')).toBe('/');
    // Data that did not come through the admin form is never followed.
    expect(await where((await make({ linkType: 'URL', linkValue: 'javascript:alert(1)' })).id)).toBe('/');
    expect(await where((await make({ linkType: 'OFFER_PAGE', linkValue: '//evil.example' })).id)).toBe('/');
  });

  it('counts a visitor once per window, again after the window, and each visitor separately', async () => {
    const b = await make({ linkType: 'OFFER_PAGE', linkValue: '/shop' }); const ip = '10.30.9.1';
    await go(b.id, { ip }).expect(302); await go(b.id, { ip }).expect(302); await go(b.id, { ip }).expect(302);
    expect(await clicks(b.id)).toBe(1);
    const k = key(b.id, ip, BROWSER); const ttl = await redis.client.ttl(k); expect(ttl).toBeGreaterThan(0); expect(ttl).toBeLessThanOrEqual(BANNER_CLICK_WINDOW_SECONDS);
    await go(b.id, { ip: '10.30.9.2' }).expect(302); await go(b.id, { ip, ua: `${BROWSER} Edg/120` }).expect(302);
    expect(await clicks(b.id)).toBe(3);
    await redis.client.del(k); // the window has passed
    await go(b.id, { ip }).expect(302); expect(await clicks(b.id)).toBe(4);
    const other = await make({ linkType: 'OFFER_PAGE', linkValue: '/shop' }); await go(other.id, { ip }).expect(302); expect(await clicks(other.id)).toBe(1);
  });

  it('crawlers, scripts and clients without a user-agent are not counted but still reach the page', async () => {
    const b = await make({ linkType: 'OFFER_PAGE', linkValue: '/shop' });
    for (const ua of ['Googlebot/2.1 (+http://www.google.com/bot.html)', 'facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'curl/8.4.0', 'python-requests/2.31', 'Slackbot-LinkExpanding 1.0', 'Mozilla/5.0 HeadlessChrome/120', 'WhatsApp link preview']) {
      expect(await where(b.id, { ua }), ua).toBe('/shop');
    }
    const r = await t.raw().get(`/api/v1/banners/${b.id}/go`).set('User-Agent', '').set('X-Forwarded-For', '10.30.9.50').expect(302); expect(r.headers.location).toBe('/shop');
    await t.raw().head(`/api/v1/banners/${b.id}/go`).set('User-Agent', BROWSER).set('X-Forwarded-For', '10.30.9.51').expect(302);
    expect(await clicks(b.id)).toBe(0);
    await go(b.id).expect(302); expect(await clicks(b.id)).toBe(1);
  });

  it('the redirect is never cached and a click on an unknown banner changes nothing', async () => {
    const b = await make({ linkType: 'OFFER_PAGE', linkValue: '/shop' }); const r = await go(b.id).expect(302); expect(r.headers['cache-control']).toBe('no-store');
    const before = await t.db.banner.aggregate({ _sum: { clickCount: true } }); await go('no-such-banner').expect(302); expect((await t.db.banner.aggregate({ _sum: { clickCount: true } }))._sum.clickCount).toBe(before._sum.clickCount);
  });
});

describe('served banners', () => {
  // The public list is capped, so earlier tests' banners must not crowd these out.
  beforeAll(async () => { await t.db.banner.deleteMany({ where: { imageUrl: image } }); });
  it('serve only banners that are on and whose window contains now', async () => {
    const tag = uniq('Win '); const now = Date.now();
    const live = await make({ title: `${tag}live`, startsAt: new Date(now - HOUR), endsAt: new Date(now + HOUR) });
    const open = await make({ title: `${tag}open` });
    const expired = await make({ title: `${tag}expired`, endsAt: new Date(now - 60_000) });
    const soon = await make({ title: `${tag}soon`, startsAt: new Date(now + 60_000) });
    const off = await make({ title: `${tag}off`, isActive: false });
    const otherPlace = await make({ title: `${tag}hero`, placement: 'CATEGORY' });
    const popup = async () => ((await t.client().get('/banners?placement=POPUP').expect(200)).body as { id: string }[]).map((x) => x.id);
    const ids = await popup();
    expect(ids).toEqual(expect.arrayContaining([live.id, open.id])); for (const x of [expired, soon, off, otherPlace]) expect(ids).not.toContain(x.id);
    expect((await t.client().get('/banners?placement=CATEGORY').expect(200)).body.map((x: { id: string }) => x.id)).toContain(otherPlace.id);
    await t.db.banner.update({ where: { id: soon.id }, data: { startsAt: new Date(now - 1000) } }); expect(await popup()).toContain(soon.id);
    await t.db.banner.update({ where: { id: live.id }, data: { endsAt: new Date(now - 1000) } }); expect(await popup()).not.toContain(live.id);
    await t.client().get('/banners?placement=NOPE').expect(400);
    expect((await t.client().get('/banners').expect(200)).body.length).toBeGreaterThan(0);
  });

  it('shows the storefront no counts and no raw link, and the homepage honours the same window', async () => {
    const tag = uniq('Home '); const now = Date.now();
    const live = await make({ title: `${tag}live`, placement: 'OFFER', linkType: 'URL', linkValue: 'https://example.com/secret-campaign', clickCount: 7 });
    const expired = await make({ title: `${tag}expired`, placement: 'OFFER', endsAt: new Date(now - 60_000) });
    const soon = await make({ title: `${tag}soon`, placement: 'OFFER', startsAt: new Date(now + HOUR) });
    const list = (await t.client().get('/banners?placement=OFFER').expect(200)).body as Record<string, unknown>[];
    const mine = list.find((x) => x.id === live.id)!; expect(mine).toMatchObject({ title: `${tag}live`, linkType: 'URL', placement: 'OFFER' });
    expect(JSON.stringify(list)).not.toMatch(/clickCount|linkValue|secret-campaign|startsAt|endsAt/);
    const title = uniq('Sec '); await admin.post('/admin/homepage').send({ type: 'BANNER_GRID', title, position: 96, config: { bannerIds: [live.id, expired.id, soon.id] } }).expect(201);
    const sec = ((await t.client().get('/homepage').expect(200)).body as { title: string; banners: Record<string, unknown>[] }[]).find((x) => x.title === title)!;
    expect(sec.banners.map((x) => x.id)).toEqual([live.id]); expect(JSON.stringify(sec.banners)).not.toMatch(/clickCount|linkValue|secret-campaign/);
  });
});

describe('admin banners', () => {
  const body = (o: Record<string, unknown> = {}) => ({ imageUrl: image, title: uniq('Ban '), placement: 'POPUP', ...o });
  it('serves optional mobile artwork and clears it without changing the main image', async () => {
    const data = body({ mobileImageUrl: '/media/content/mobile.webp' });
    const { id } = (await admin.post('/admin/banners').send(data).expect(201)).body;
    const popup = async () => (await t.client().get('/banners?placement=POPUP').expect(200)).body.find((b: { id: string }) => b.id === id);
    expect(await popup()).toMatchObject({ imageUrl: image, mobileImageUrl: '/media/content/mobile.webp' });
    await admin.put(`/admin/banners/${id}`).send({ ...data, mobileImageUrl: null }).expect(200);
    expect(await popup()).toMatchObject({ imageUrl: image, mobileImageUrl: null });
  });

  it('saves a link type and value per type, accepts POPUP, and lists the click count', async () => {
    const p = (await admin.post('/admin/products').send(productBody()).expect(201)).body;
    const a = (await admin.post('/admin/banners').send(body({ linkType: 'PRODUCT', linkValue: p.id })).expect(201)).body; expect(a).toMatchObject({ placement: 'POPUP', linkType: 'PRODUCT', linkValue: p.id, clickCount: 0 });
    for (const [linkType, linkValue] of [['URL', 'https://example.com/x'], ['URL', '/shop'], ['OFFER_PAGE', '/shop?sort=popularity'], ['CATEGORY', 'x'], ['BRAND', 'y']]) await admin.post('/admin/banners').send(body({ linkType, linkValue })).expect(201);
    const plain = (await admin.post('/admin/banners').send(body({ linkType: null, linkValue: 'ignored' })).expect(201)).body; expect([plain.linkType, plain.linkValue]).toEqual([null, null]);
    expect((await admin.post('/admin/banners').send({ imageUrl: image, placement: 'STRIP' }).expect(201)).body).toMatchObject({ linkType: null, linkValue: null });
    await t.db.banner.update({ where: { id: a.id }, data: { clickCount: 12 } });
    expect((await admin.get('/admin/banners').expect(200)).body.find((x: { id: string }) => x.id === a.id)).toMatchObject({ clickCount: 12, linkType: 'PRODUCT' });
  });

  it('refuses links that are not safe or not complete, with the field named', async () => {
    for (const [linkType, linkValue] of [['URL', 'javascript:alert(1)'], ['URL', 'data:text/html,x'], ['URL', '//evil.example/x'], ['URL', 'example.com'], ['OFFER_PAGE', '//evil.example'], ['OFFER_PAGE', 'shop'], ['OFFER_PAGE', 'https://example.com'], ['PRODUCT', ''], ['PRODUCT', undefined], ['SPACE', '/x']]) {
      const r = await admin.post('/admin/banners').send(body({ linkType, linkValue })).expect(400); expect(JSON.stringify(r.body), `${linkType} ${linkValue}`).toMatch(/linkValue|linkType/);
    }
    await admin.post('/admin/banners').send(body({ placement: 'SIDEBAR' })).expect(400);
  });

  it('the click count can never be written from the admin form, and editing keeps it', async () => {
    const x = (await admin.post('/admin/banners').send(body({ clickCount: 500 })).expect(201)).body; expect(x.clickCount).toBe(0);
    await t.db.banner.update({ where: { id: x.id }, data: { clickCount: 5 } });
    const r = (await admin.put(`/admin/banners/${x.id}`).send(body({ title: 'Renamed', clickCount: 99, linkType: 'URL', linkValue: '/shop' })).expect(200)).body; expect(r).toMatchObject({ title: 'Renamed', clickCount: 5, linkType: 'URL', linkValue: '/shop' });
    expect(await clicks(x.id)).toBe(5);
  });

  it('needs a signed-in staff member with the banner permission', async () => {
    const x = (await admin.post('/admin/banners').send(body()).expect(201)).body;
    const call = (c: TestClient) => [c.get('/admin/banners'), c.post('/admin/banners').send(body()), c.put(`/admin/banners/${x.id}`).send(body()), c.delete(`/admin/banners/${x.id}`)];
    for (const r of call(t.client())) expect((await r).status).toBe(401);
    const email = `${uniq('s')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Order Person', email, password: 'Password1', roles: ['ORDER_TEAM'] }).expect(201);
    const s = t.client(); await s.post('/auth/login').send({ email, password: 'Password1' }).expect(200);
    for (const r of call(s)) expect((await r).status).toBe(403);
    expect(await t.db.banner.count({ where: { id: x.id } })).toBe(1);
  });
});
