import { Injectable } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';

/** Only these old WooCommerce areas have per-page redirects; everything else is a fixed rule in the storefront. */
const SCOPES = ['/product/', '/product-category/', '/brand/'];

/**
 * One shape for every old or new address: no host, query or hash, percent-encoding decoded (WooCommerce writes lower-case hex,
 * browsers upper-case), Unicode composed, lower case, no trailing slash. Lookups and stored rows both go through it.
 */
export function normalizePath(input: string): string {
  let p = input.trim();
  try { p = new URL(p, 'https://x.invalid').pathname; } catch { /* a malformed address is compared as typed */ }
  try { p = decodeURIComponent(p); } catch { /* a stray "%" stays as it is */ }
  p = p.normalize('NFC').toLowerCase().replace(/\/{2,}/g, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

export interface RedirectRow { from: string; to: string }
export interface Unmatched { type: string; wcId: string; name: string; oldUrl: string; reason: string }
export interface RedirectImportResult { created: number; updated: number; unchanged: number; sameSlug: number; unmatched: Unmatched[] }
type Rec = Record<string, string>;
const CSV = { columns: true, bom: true, skip_empty_lines: true, relax_column_count: true, trim: true } as const;
const need = (rows: Rec[], file: string, cols: string[]) => { const head = Object.keys(rows[0] ?? {}); const miss = cols.filter((c) => !head.includes(c)); if (miss.length) throw new Error(`${file} has no ${miss.map((c) => `"${c}"`).join(', ')} column`); };

@Injectable()
export class RedirectsService {
  constructor(private readonly db: PrismaService, private readonly redis: RedisService) {}

  /** The new page for an old address, or null. Cached; the cache is dropped whenever rows are loaded. */
  async lookup(path: string): Promise<string | null> {
    const from = normalizePath(path);
    if (!SCOPES.some((s) => from.startsWith(s))) return null;
    return this.redis.cached(['redirects'], `redirect:${from}`, 600, async () => (await this.db.redirect.findUnique({ where: { fromPath: from }, select: { toPath: true } }))?.toPath ?? null);
  }

  /**
   * Builds the rows from the import report (`Source product ID` to `Page`, taken from the production database) and the
   * WooCommerce address list. Rows whose slug did not change need no redirect: the new route is the old one without the trailing slash.
   * Brands and categories are matched by slug, then by name, against the live catalogue.
   */
  async plan(reportCsv: string, wooCsv: string): Promise<{ rows: RedirectRow[]; sameSlug: number; unmatched: Unmatched[] }> {
    const report = parse(reportCsv, CSV) as Rec[]; const woo = parse(wooCsv, CSV) as Rec[];
    need(report, 'The import report', ['Source product ID', 'Source variation ID', 'Status', 'Page']); need(woo, 'The WooCommerce list', ['old_url', 'type', 'wc_id', 'name']);
    const pages = new Map<string, { page: string; status: string }>();
    for (const r of report) if (!r['Source variation ID']) pages.set(r['Source product ID'], { page: r['Page'], status: r['Status'] });
    const [brands, categories] = await Promise.all([this.db.brand.findMany({ select: { name: true, slug: true } }), this.db.category.findMany({ select: { name: true, path: true } })]);
    const key = (s: string) => s.normalize('NFC').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const brandBy = new Map(brands.map((b) => [key(b.name), `/brand/${b.slug}`])); const brandSlugs = new Set(brands.map((b) => `/brand/${b.slug}`));
    const catBy = new Map(categories.map((c) => [key(c.name), `/product-category/${c.path}`])); const catPaths = new Set(categories.map((c) => `/product-category/${c.path}`));

    const rows = new Map<string, string>(); const unmatched: Unmatched[] = []; let sameSlug = 0;
    for (const w of woo) {
      if (w['type'] !== 'product' && w['type'] !== 'brand' && w['type'] !== 'category') continue;
      const from = normalizePath(w['old_url']); const miss = (reason: string) => unmatched.push({ type: w['type'], wcId: w['wc_id'], name: w['name'], oldUrl: w['old_url'], reason });
      let to: string | undefined;
      if (w['type'] === 'product') {
        const hit = pages.get(w['wc_id']);
        if (!hit) { miss('Not in the import report'); continue; }
        if (hit.status !== 'ACTIVE') { miss(`Product is ${hit.status.toLowerCase()}, so it has no public page`); continue; }
        to = hit.page;
      } else {
        const live = w['type'] === 'brand' ? brandSlugs : catPaths;
        if (live.has(from)) { sameSlug++; continue; }
        to = (w['type'] === 'brand' ? brandBy : catBy).get(key(w['name']));
        if (!to) { miss(`No ${w['type']} named "${w['name']}" in the catalogue`); continue; }
      }
      if (normalizePath(to) === from) { sameSlug++; continue; }
      rows.set(from, to);
    }
    return { rows: [...rows].map(([from, to]) => ({ from, to })), sameSlug, unmatched };
  }

  /** Inserts or updates rows in one transaction. */
  async save(rows: RedirectRow[], source = 'woocommerce') {
    const clean = new Map<string, string>();
    for (const r of rows) {
      const from = normalizePath(r.from);
      if (!SCOPES.some((s) => from.startsWith(s))) throw new Error(`"${r.from}" is not a product, category or brand address`);
      // A destination must stay on this site: one leading slash, never "//host" or a backslash.
      if (!/^\/(?![/\\])/.test(r.to) || r.to.includes('\\')) throw new Error(`"${r.to}" is not a path on this site`);
      if (normalizePath(r.to) !== from) clean.set(from, r.to);
    }
    const existing = new Map((await this.db.redirect.findMany({ where: { fromPath: { in: [...clean.keys()] } }, select: { fromPath: true, toPath: true } })).map((e) => [e.fromPath, e.toPath]));
    const changed = [...clean].filter(([from, to]) => existing.get(from) !== to);
    await this.db.$transaction(changed.map(([fromPath, toPath]) => this.db.redirect.upsert({ where: { fromPath }, create: { fromPath, toPath, source }, update: { toPath, source } })));
    if (changed.length) await this.redis.invalidate('redirects');
    return { created: changed.filter(([from]) => !existing.has(from)).length, updated: changed.filter(([from]) => existing.has(from)).length, unchanged: clean.size - changed.length };
  }

  async importFiles(reportCsv: string, wooCsv: string): Promise<RedirectImportResult> {
    const p = await this.plan(reportCsv, wooCsv);
    return { ...(await this.save(p.rows)), sameSlug: p.sameSlug, unmatched: p.unmatched };
  }
}
