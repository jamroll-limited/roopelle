import { parse } from 'csv-parse';
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { csv } from '../../common/csv.js';

export type Row = Record<string, string>;
export const FIELDS = ['id', 'type', 'sku', 'parent', 'name', 'slug', 'description', 'extraDescription', 'shortDescription', 'regularPrice', 'salePrice', 'stock', 'stockStatus', 'categories', 'brand', 'tags', 'images', 'weightGrams', 'weightKg', 'length', 'width', 'height', 'seoTitle', 'seoDescription', 'published', 'featured', 'attr1Name', 'attr1Values', 'attr2Name', 'attr2Values', 'attr3Name', 'attr3Values'] as const;
export type Field = (typeof FIELDS)[number];
export type Mapping = Partial<Record<Field, string>>;
export const MAX_ROWS = 20_000;

const ALIASES: Record<Field, string[]> = {
  id: ['id'], type: ['type'], sku: ['sku'], parent: ['parent', 'parent sku'], name: ['name', 'product name', 'title'], slug: ['slug', 'handle'],
  description: ['description'], extraDescription: ['meta: _woodmart_product_custom_tab_content', 'product description'], shortDescription: ['short description', 'short_description'], regularPrice: ['regular price', 'regular_price', 'price'], salePrice: ['sale price', 'sale_price'],
  stock: ['stock', 'stock quantity', 'quantity'], stockStatus: ['in stock?', 'stock status', 'stock_status'], categories: ['categories', 'category'], brand: ['brands', 'brand'], tags: ['tags'], images: ['images', 'gallery images', 'image'],
  weightGrams: ['weight (g)'], weightKg: ['weight (kg)'], length: ['length (cm)'], width: ['width (cm)'], height: ['height (cm)'], seoTitle: ['seo title', 'meta: rank_math_title', 'meta: _yoast_wpseo_title'], seoDescription: ['seo description', 'meta: rank_math_description', 'meta: _yoast_wpseo_metadesc'], published: ['published', 'status'], featured: ['is featured?', 'featured'],
  attr1Name: ['attribute 1 name'], attr1Values: ['attribute 1 value(s)'], attr2Name: ['attribute 2 name'], attr2Values: ['attribute 2 value(s)'], attr3Name: ['attribute 3 name'], attr3Values: ['attribute 3 value(s)'],
};
export function autoMap(headers: string[]): Mapping {
  const m: Mapping = {};
  for (const f of FIELDS) { const h = headers.find((x) => ALIASES[f].includes(x.trim().toLowerCase())); if (h) m[f] = h; }
  return m;
}

function* chunks(data: Buffer) { for (let i = 0; i < data.length; i += 65_536) yield data.subarray(i, i + 65_536); }
export async function parseFile(name: string, data: Buffer): Promise<{ headers: string[]; rows: Row[] }> {
  let rows: Row[];
  if (/\.xlsx$/i.test(name)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(data as never);
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('The workbook has no sheets');
    const heads: string[] = [];
    ws.getRow(1).eachCell((c, i) => { heads[i] = c.text.trim(); });
    rows = [];
    ws.eachRow((r, n) => { if (n === 1) return; const o: Row = {}; heads.forEach((h, i) => { if (h) o[h] = r.getCell(i).text ?? ''; }); if (Object.values(o).some((v) => v.trim())) rows.push(o); });
  } else if (/\.csv$/i.test(name)) {
    // Rows are parsed as a stream and stored without their empty cells, so a wide export stays small in memory.
    rows = []; let headers: string[] = [];
    const parser = Readable.from(chunks(data)).pipe(parse({ columns: (h: string[]) => (headers = h.map((x) => x.trim())), bom: true, skip_empty_lines: true, relax_column_count: true, trim: true }));
    for await (const r of parser as AsyncIterable<Row>) { rows.push(Object.fromEntries(Object.entries(r).filter(([, v]) => v))); if (rows.length > MAX_ROWS) break; }
    if (!rows.length) throw new Error('The file has no data rows');
    if (rows.length > MAX_ROWS) throw new Error(`The file has more than ${MAX_ROWS} rows`);
    return { headers, rows };
  } else throw new Error('Upload a .csv or .xlsx file');
  if (!rows.length) throw new Error('The file has no data rows');
  if (rows.length > MAX_ROWS) throw new Error(`The file has more than ${MAX_ROWS} rows`);
  return { headers: Object.keys(rows[0]), rows };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ndash: '–', mdash: '—' };
/** WooCommerce exports names with HTML entities, for example "Clean &amp; Clear". */
export const decode = (s: string) => s.replace(/&(#\d{1,6}|#x[0-9a-f]{1,5}|[a-z]+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(Math.min(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)), 0x10ffff)) : (ENTITIES[e.toLowerCase()] ?? m))).trim();
const PLAIN = new Set<Field>(['name', 'categories', 'brand', 'tags', 'seoTitle', 'seoDescription']);

/** `key` identifies a record in messages. SKUs are never made up: a record may have only its source id. */
export interface Record_ { row: number; type: 'SIMPLE' | 'VARIABLE' | 'VARIATION'; sku: string; id: string; key: string; parent: string; get: (f: Field) => string; attrs: { name: string; values: string[] }[]; raw: Row }
export function toRecord(raw: Row, row: number, m: Mapping): Record_ {
  const get = (f: Field) => { const v = m[f] ? (raw[m[f]!] ?? '').trim() : ''; return PLAIN.has(f) ? decode(v) : v; };
  const t = get('type').toLowerCase();
  const type = t.startsWith('variation') ? 'VARIATION' : t.startsWith('variable') ? 'VARIABLE' : 'SIMPLE';
  const attrs = ([1, 2, 3] as const).map((n) => ({ name: decode(get(`attr${n}Name`)), values: get(`attr${n}Values`).split(/[,|]/).map(decode).filter(Boolean) })).filter((a) => a.name && a.values.length);
  return { row, type, sku: get('sku'), id: get('id'), key: get('sku') || (get('id') ? `ID ${get('id')}` : `row ${row}`), parent: get('parent'), get, attrs, raw };
}
/** One product per group: a simple row, or a variable row with its variations. Parent may be a SKU or WooCommerce "id:123". */
export function group(records: Record_[]) {
  const groups: { parent: Record_; variations: Record_[] }[] = [];
  const index = new Map<string, (typeof groups)[number]>();
  for (const r of records) if (r.type !== 'VARIATION') {
    const g = { parent: r, variations: [] as Record_[] };
    groups.push(g);
    if (r.sku) index.set(r.sku.toLowerCase(), g);
    if (r.id) index.set(`id:${r.id}`, g);
  }
  const orphans: Record_[] = [];
  for (const r of records) if (r.type === 'VARIATION') { const g = index.get(r.parent.toLowerCase()); if (g) g.variations.push(r); else orphans.push(r); }
  return { groups, orphans };
}
const price = /^\d{1,10}(\.\d{1,2})?$/;
export const cleanPrice = (s: string) => s.replace(/[,৳\s]/g, '');
export interface Issue { row: number; sku: string; field: string; message: string; level: 'ERROR' | 'WARNING' }

export function validateRecords(records: Record_[]): Issue[] {
  const out: Issue[] = [];
  const skus = new Map<string, number>(); const ids = new Map<string, number>();
  const { groups, orphans } = group(records);
  const add = (r: Record_, field: string, message: string, level: Issue['level'] = 'ERROR') => out.push({ row: r.row, sku: r.key, field, message, level });
  for (const r of orphans) add(r, 'parent', `Parent product "${r.parent}" is not in this file`);
  for (const r of records) {
    if (!r.sku && !r.id) add(r, 'sku', 'A SKU or a source ID is required');
    if (r.sku && !/^[A-Za-z0-9._\-/]+$/.test(r.sku)) add(r, 'sku', 'SKU contains invalid characters');
    else if (r.sku && skus.has(r.sku.toLowerCase())) add(r, 'sku', `Duplicate SKU (first used on row ${skus.get(r.sku.toLowerCase())})`);
    else if (r.sku) skus.set(r.sku.toLowerCase(), r.row);
    if (r.id && ids.has(r.id)) add(r, 'id', `Duplicate source ID (first used on row ${ids.get(r.id)})`); else if (r.id) ids.set(r.id, r.row);
    if (r.type !== 'VARIATION' && r.get('name').length < 2) add(r, 'name', 'Product name is required');
    if (r.type !== 'VARIABLE') {
      const reg = cleanPrice(r.get('regularPrice')); const sale = cleanPrice(r.get('salePrice'));
      if (!reg && !sale) add(r, 'regularPrice', r.type === 'VARIATION' ? 'No price in the file: this variation is imported but not for sale' : 'No price in the file: imported as a draft and not for sale', 'WARNING');
      else if (!price.test(reg)) add(r, 'regularPrice', 'Regular price is missing or invalid');
      if (sale && !price.test(sale)) add(r, 'salePrice', 'Sale price is invalid');
      else if (sale && price.test(reg) && Number(sale) >= Number(reg)) add(r, 'salePrice', 'Sale price must be lower than the regular price');
      if (r.get('stock') && !/^\d+$/.test(r.get('stock'))) add(r, 'stock', 'Stock must be a whole number');
    }
    if (r.type === 'VARIATION' && !r.attrs.length) add(r, 'attributes', 'Variation has no attributes');
    for (const u of rawImageUrls(r)) if (!validUrl(u)) add(r, 'images', `Invalid image URL, skipped: ${u.slice(0, 100)}`, 'WARNING');
    if (r.type !== 'VARIATION' && !rawImageUrls(r).length) add(r, 'images', 'No images in the file', 'WARNING');
  }
  for (const g of groups) if (g.parent.type === 'VARIABLE') {
    if (!g.variations.length) add(g.parent, 'variations', 'Variable product has no variations');
    const combos = g.variations.map((v) => JSON.stringify(v.attrs.map((x) => [x.name.toLowerCase(), x.values[0]?.toLowerCase()]).sort()));
    for (const a of g.parent.attrs) { const used = new Set(g.variations.flatMap((v) => v.attrs.filter((x) => x.name.toLowerCase() === a.name.toLowerCase()).map((x) => x.values[0]?.toLowerCase()))); const spare = used.size ? a.values.filter((v) => !used.has(v.toLowerCase())) : []; if (spare.length) add(g.parent, 'attributes', `${a.name} ${spare.join(', ')} is listed but the file has no such variation, so it cannot be bought`, 'WARNING'); }
    if (new Set(combos).size !== combos.length) add(g.parent, 'variations', 'Two variations have the same attributes');
  }
  return out;
}
const validUrl = (u: string) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const rawImageUrls = (r: Record_) => [...new Set(r.get('images').split(/,\s+|,(?=https?:)|[|\n]/).map((s) => s.trim()).filter(Boolean))].slice(0, 30);
export const imageUrls = (r: Record_) => rawImageUrls(r).filter(validUrl);
/** WooCommerce's "Uncategorized" placeholder is left out. "Hair > Shampoos, Body" → [["Hair","Shampoos"],["Body"]] */
export const categoryPaths = (s: string) => s.split(/(?<!\\),/).map((c) => c.replace(/\\,/g, ',').split('>').map((x) => x.trim()).filter(Boolean)).filter((c) => c.length && !(c.length === 1 && /^uncategori[sz]ed$/i.test(c[0])));

const TEMPLATE_HEADERS = [
  'Type', 'SKU', 'Parent', 'Name', 'Slug', 'Published', 'Is featured?', 'Short description', 'Description',
  'Regular price', 'Sale price', 'Stock', 'Categories', 'Brands', 'Tags', 'Images',
  'Weight (g)', 'Length (cm)', 'Width (cm)', 'Height (cm)', 'SEO Title', 'SEO Description',
  'Attribute 1 name', 'Attribute 1 value(s)', 'Attribute 2 name', 'Attribute 2 value(s)', 'Attribute 3 name', 'Attribute 3 value(s)',
];
const TEMPLATE_ROWS = [
  ['simple', 'CER-CLN-237', '', 'CeraVe Foaming Facial Cleanser 237ml', '', '1', '1', 'Gentle foaming cleanser with ceramides and niacinamide for normal to oily skin.', 'Deeply cleanses and removes excess oil without disrupting the protective skin barrier.', '2150', '1950', '25', 'Skincare > Cleansers, Skincare > Face Wash', 'CeraVe', 'cleanser, oily skin, ceramide', '', '260', '6', '6', '17', 'CeraVe Foaming Facial Cleanser 237ml Price in Bangladesh', 'Buy authentic CeraVe Foaming Facial Cleanser 237ml in Bangladesh from Roopelle.', 'Skin Type', 'Oily, Normal', 'Origin', 'USA', '', ''],
  ['variable', 'COS-SNAIL-VAR', '', 'COSRX Advanced Snail 96 Mucin Power Essence', '', '1', '0', 'Lightweight essence with 96.3% snail secretion filtrate for deep hydration.', 'Protects skin from moisture loss while keeping texture smooth and healthy.', '', '', '', 'Skincare > Essences & Serums', 'COSRX', 'snail mucin, hydrating, korean skincare', '', '', '', '', '', 'COSRX Snail 96 Mucin Power Essence in Bangladesh', 'Shop original COSRX Snail 96 Mucin Power Essence at Roopelle.', 'Size', '30ml, 100ml', '', '', '', ''],
  ['variation', 'COS-SNAIL-30', 'COS-SNAIL-VAR', 'COSRX Advanced Snail 96 Mucin Power Essence - 30ml', '', '1', '', '', '', '950', '850', '15', '', '', '', '', '50', '', '', '', '', '', 'Size', '30ml', '', '', '', ''],
  ['variation', 'COS-SNAIL-100', 'COS-SNAIL-VAR', 'COSRX Advanced Snail 96 Mucin Power Essence - 100ml', '', '1', '', '', '', '1850', '1690', '30', '', '', '', '', '140', '', '', '', '', '', 'Size', '100ml', '', '', '', ''],
];
/** Downloadable bulk-upload CSV with all auto-mapped columns and simple + variable examples. */
export const templateCsv = () => csv(TEMPLATE_HEADERS, TEMPLATE_ROWS);
