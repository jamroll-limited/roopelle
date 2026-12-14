import { readFileSync } from 'node:fs';
import { PERMISSIONS as P } from '@roopelle/shared';
import { parse } from 'csv-parse/sync';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csv } from '../src/common/csv.js';
import { RedisService } from '../src/infra/redis.service.js';
import { normalizePath, RedirectsService } from '../src/modules/redirects/redirects.service.js';
import { boot, uniq } from './helpers.js';

const t = await boot(); const admin = await t.admin(); const service = t.app.get(RedirectsService);
const tag = uniq('rd').toLowerCase();
const WOO_HEAD = ['old_url', 'type', 'slug', 'wc_id', 'name', 'new_path', 'match'];
const REPORT_HEAD = ['Source product ID', 'Source variation ID', 'SKU', 'Product name', 'Status', 'Destination product ID', 'Destination variation ID', 'Page'];

// The 24 live product addresses with percent-encoded Bangla text, straight from the research list.
const live = parse(readFileSync(new URL('../../../docs/admin-upgrade/research/data/woocommerce-redirects.csv', import.meta.url), 'utf8'), { columns: true, bom: true }) as Record<string, string>[];
const bangla = live.filter((r) => r['type'] === 'product' && r['old_url'].includes('%'));
const wooRow = (url: string, type: string, id: string, name: string) => [url, type, '', id, name, '', ''];
const reportRow = (id: string, status: string, page: string) => [id, '', '', `Product ${id}`, status, 'dest', '', page];

const brand = { name: `Glow & Test ${tag}`, slug: `glow-and-test-${tag}`, old: `glow-test-${tag}` };
const category = { name: `Baby Wash & Gel ${tag}`, slug: `baby-wash-and-gel-${tag}`, old: `baby-wash-gel-${tag}` };
const keptBrand = { name: `Same Slug ${tag}`, slug: `same-slug-${tag}` };
const banglaPage = (i: number) => `/product/bangla-${tag}-${i}`;
const sent = [
  ...bangla.map((r) => wooRow(r['old_url'], 'product', `9${r['wc_id']}`, r['name'])),
  wooRow(`https://roopelle.com/product/draft-${tag}/`, 'product', `d-${tag}`, 'Draft'),
  wooRow(`https://roopelle.com/product/missing-${tag}/`, 'product', `m-${tag}`, 'Missing'),
  wooRow(`https://roopelle.com/brand/${brand.old}/`, 'brand', `b-${tag}`, brand.name),
  wooRow(`https://roopelle.com/brand/${keptBrand.slug}/`, 'brand', `k-${tag}`, keptBrand.name),
  wooRow(`https://roopelle.com/brand/gone-${tag}/`, 'brand', `g-${tag}`, `No such brand ${tag}`),
  wooRow(`https://roopelle.com/product-category/${category.old}/`, 'category', `c-${tag}`, category.name),
  wooRow(`https://roopelle.com/product-tag/flash-sales-${tag}/`, 'tag', `t-${tag}`, 'Flash Sales'),
];
const wooCsv = csv(WOO_HEAD, sent);
const reportCsv = csv(REPORT_HEAD, [...bangla.map((r, i) => reportRow(`9${r['wc_id']}`, 'ACTIVE', banglaPage(i))), reportRow(`d-${tag}`, 'DRAFT', `/product/draft-new-${tag}`)]);
const lookup = (path: string) => t.client().get('/redirects').query({ path });
const upload = (c: typeof admin, report: string, woo: string) => c.post('/admin/redirects/import').attach('report', Buffer.from(report), 'report.csv').attach('woocommerce', Buffer.from(woo), 'woo.csv');
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('RDR_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('rdr')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Redirect Tester', email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200);
  return c;
};

const cleanup = async () => {
  await t.db.redirect.deleteMany({ where: { OR: [{ fromPath: { contains: tag } }, { toPath: { contains: tag } }, { fromPath: { in: bangla.map((r) => normalizePath(r['old_url'])) } }] } });
  await t.db.brand.deleteMany({ where: { slug: { in: [brand.slug, keptBrand.slug] } } });
  await t.db.category.deleteMany({ where: { path: category.slug } });
  await t.app.get(RedisService).invalidate('redirects'); // lookups are cached for 10 minutes, and Redis outlives the run
};
beforeAll(cleanup);
afterAll(async () => { await cleanup(); await t.app.close(); });

describe('Address normalisation', () => {
  it('gives every spelling of one address the same key', () => {
    const key = '/product/tulsi-powder-%e0%a6%a4';
    const same = [`https://roopelle.com${key}/`, key.toUpperCase().replace('/PRODUCT/', '/product/'), `${key}?utm_source=x#top`, decodeURIComponent(key), encodeURIComponent(decodeURIComponent(key)).replace(/%2F/gi, '/')];
    for (const s of same) expect(normalizePath(s), s).toBe(normalizePath(key));
    expect(normalizePath(key)).toBe('/product/tulsi-powder-ত');
  });
  it('drops the host, query, hash, repeated and trailing slashes and keeps the root', () => {
    expect(normalizePath('https://roopelle.com/Brand//Dot-Key/?x=1#y')).toBe('/brand/dot-key');
    expect(normalizePath('/')).toBe('/');
    expect(normalizePath('brand/x')).toBe('/brand/x');
    expect(normalizePath('/product/100%-pure')).toBe('/product/100%-pure');
  });
});

describe('Redirect lookup and import', () => {
  it('finds nothing before the import, and answers 404 for an unknown or out-of-scope address', async () => {
    expect(bangla).toHaveLength(24);
    await lookup(bangla[0]['old_url']).expect(404);
    await lookup(`/product/never-existed-${tag}`).expect(404);
    await lookup('/shop').expect(404);
    await t.client().get('/redirects').expect(400);
  });

  it('refuses to import without the import permission, signed in or not', async () => {
    await upload(t.client(), reportCsv, wooCsv).expect(401);
    const viewer = await staff([P.PRODUCT_VIEW]);
    await upload(viewer, reportCsv, wooCsv).expect(403);
    await viewer.get('/admin/redirects').expect(403);
    expect(await t.db.redirect.count({ where: { fromPath: { contains: tag } } })).toBe(0);
  });

  it('needs both files and the right columns', async () => {
    await admin.post('/admin/redirects/import').attach('report', Buffer.from(reportCsv), 'report.csv').expect(400);
    const bad = await upload(admin, 'Name\r\nx\r\n', wooCsv).expect(400);
    expect(bad.body.message).toMatch(/Source product ID/);
  });

  it('loads product, brand and category rows, skips unchanged slugs and reports what it could not match', async () => {
    await t.db.brand.create({ data: { name: brand.name, slug: brand.slug } });
    await t.db.brand.create({ data: { name: keptBrand.name, slug: keptBrand.slug } });
    await t.db.category.create({ data: { name: category.name, slug: category.slug, path: category.slug } });
    const r = (await upload(admin, reportCsv, wooCsv).expect(200)).body;
    expect(r).toMatchObject({ created: 24 + 2, updated: 0, unchanged: 0, sameSlug: 1 });
    expect(r.unmatched.map((u: { reason: string; oldUrl: string }) => [u.oldUrl.split('/').slice(-2)[0], u.reason])).toEqual(expect.arrayContaining([
      [`draft-${tag}`, 'Product is draft, so it has no public page'],
      [`missing-${tag}`, 'Not in the import report'],
      [`gone-${tag}`, `No brand named "No such brand ${tag}" in the catalogue`],
    ]));
    expect(r.unmatched).toHaveLength(3);
    const audit = await t.db.auditLog.findFirst({ where: { action: 'redirects.import' }, orderBy: { createdAt: 'desc' } });
    expect(audit?.after).toMatchObject({ created: 26, unmatched: 3 });
  });

  it('redirects all 24 Bangla product addresses however the browser spells them', async () => {
    for (const [i, r] of bangla.entries()) {
      const path = new URL(r['old_url']).pathname; // WooCommerce writes lower-case hex and a trailing slash
      expect((await lookup(path).expect(200)).body, path).toEqual({ to: banglaPage(i) });
      const upper = path.replace(/%[0-9a-f]{2}/g, (h) => h.toUpperCase()).replace(/\/$/, ''); // browsers send upper-case hex
      expect((await lookup(upper).expect(200)).body, upper).toEqual({ to: banglaPage(i) });
      expect((await lookup(decodeURIComponent(path)).expect(200)).body, decodeURIComponent(path)).toEqual({ to: banglaPage(i) });
    }
  });

  it('redirects the changed brand and category and leaves unchanged and non-product addresses alone', async () => {
    expect((await lookup(`/brand/${brand.old}/`).expect(200)).body).toEqual({ to: `/brand/${brand.slug}` });
    expect((await lookup(`/product-category/${category.old}`).expect(200)).body).toEqual({ to: `/product-category/${category.slug}` });
    await lookup(`/brand/${keptBrand.slug}`).expect(404);
    await lookup(`/product-tag/flash-sales-${tag}`).expect(404);
    await lookup(`/product/draft-${tag}`).expect(404);
  });

  it('is safe to repeat and updates a row whose page moved', async () => {
    expect((await upload(admin, reportCsv, wooCsv).expect(200)).body).toMatchObject({ created: 0, updated: 0, unchanged: 26 });
    const moved = reportCsv.replace(banglaPage(0), `${banglaPage(0)}-v2`);
    expect((await upload(admin, moved, wooCsv).expect(200)).body).toMatchObject({ created: 0, updated: 1, unchanged: 25 });
    expect((await lookup(new URL(bangla[0]['old_url']).pathname).expect(200)).body).toEqual({ to: `${banglaPage(0)}-v2` });
  });

  it('lists rows for staff and filters them', async () => {
    const all = (await admin.get('/admin/redirects').query({ q: tag }).expect(200)).body;
    expect(all.total).toBe(26 + 0);
    const one = (await admin.get('/admin/redirects').query({ q: brand.old }).expect(200)).body;
    expect(one.items).toMatchObject([{ fromPath: `/brand/${brand.old}`, toPath: `/brand/${brand.slug}`, source: 'woocommerce' }]);
  });

  it('never stores a destination outside this site or an address outside the product, category and brand pages', async () => {
    await expect(service.save([{ from: '/product/a', to: '//evil.test/x' }])).rejects.toThrow(/not a path on this site/);
    await expect(service.save([{ from: '/product/a', to: '/\\evil.test' }])).rejects.toThrow(/not a path on this site/);
    await expect(service.save([{ from: '/checkout', to: '/shop' }])).rejects.toThrow(/not a product, category or brand address/);
  });
});
