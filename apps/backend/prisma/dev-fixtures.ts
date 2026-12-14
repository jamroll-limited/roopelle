/** TEST FIXTURES ONLY. Invented products for e2e and performance runs. Refuses any database not ending in _e2e. */
import { PrismaPg } from '@prisma/adapter-pg';
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import { PrismaClient, type Prisma } from '../src/generated/prisma/client.js';

const url = process.env.DATABASE_URL ?? '';
if (!/_e2e(\?|$)/.test(url)) throw new Error('Fixtures may only be loaded into a *_e2e database');
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, options: '-c timezone=UTC' }) });
const COUNT = 1600;
const dir = `${process.env.UPLOAD_DIR}/public/products`;
await mkdir(dir, { recursive: true });
const tints = ['#F9E8EC', '#E8F0F9', '#EAF5EA', '#FBF3E1', '#F0E9F7', '#E6F4F2', '#F7EDE6', '#EDEDED'];
const imgs: string[] = [];
for (let i = 0; i < 16; i++) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="${tints[i % 8]}"/><rect x="${310 - (i % 3) * 20}" y="${240 + (i % 4) * 20}" width="${180 + (i % 3) * 40}" height="${400 - (i % 4) * 20}" rx="34" fill="#fff" stroke="#BF1740" stroke-opacity=".25" stroke-width="4"/><rect x="345" y="${170 + (i % 4) * 20}" width="110" height="80" rx="14" fill="#BF1740" fill-opacity="${0.35 + (i % 5) * 0.1}"/></svg>`;
  const name = `0000000${i.toString(16)}-fixture`.replace(/[^a-f0-9-]/g, '') + '.webp';
  await writeFile(`${dir}/${name}`, await sharp(Buffer.from(svg)).webp({ quality: 80 }).toBuffer());
  imgs.push(`/media/products/${name}`);
}
const top = await db.category.findMany({ where: { depth: 0 } });
const subs: Record<string, string[]> = { skincare: ['Serums', 'Cleansers', 'Moisturisers', 'Toners'], body: ['Lotions', 'Washes'], makeup: ['Lipstick', 'Foundation'], hair: ['Shampoos', 'Conditioners'], sunscreen: ['Sun creams', 'Sun sticks'] };
const cats: { id: string; parent: string }[] = [];
for (const c of top) for (const [i, name] of (subs[c.slug] ?? []).entries()) { const slug = name.toLowerCase().replace(' ', '-'); cats.push({ id: (await db.category.create({ data: { name, slug, path: `${c.path}/${slug}`, depth: 1, parentId: c.id, sortOrder: i } })).id, parent: c.slug }); }
const brands: string[] = [];
for (const n of ['Fixture Aurelle', 'Fixture Bloomlab', 'Fixture Cindra', 'Fixture Dewly', 'Fixture Evena', 'Fixture Florane', 'Fixture Glowix', 'Fixture Halde']) brands.push((await db.brand.create({ data: { name: n, slug: n.toLowerCase().replace(' ', '-'), isFeatured: true } })).id);
const size = await db.productAttribute.create({ data: { name: 'Size', slug: 'size', values: { create: [{ value: '50ml', slug: '50ml' }, { value: '100ml', slug: '100ml', sortOrder: 1 }] } }, include: { values: { orderBy: { sortOrder: 'asc' } } } });
const skin = await db.productAttribute.create({ data: { name: 'Skin type', slug: 'skin-type', values: { create: ['Oily', 'Dry', 'Sensitive'].map((v, i) => ({ value: v, slug: v.toLowerCase(), sortOrder: i })) } }, include: { values: true } });
const kinds = ['Hydrating Serum', 'Gentle Cleanser', 'Barrier Cream', 'Balancing Toner', 'Daily Lotion', 'Velvet Lip Tint', 'Repair Shampoo', 'Sun Gel SPF50'];
for (let i = 0; i < COUNT; i++) {
  const variable = i % 10 === 0; const base = 350 + ((i * 37) % 2400); const sale = i % 7 === 0; const out = i % 29 === 0;
  const price = (b: number) => ({ regularPrice: String(b), salePrice: sale ? String(Math.round(b * 0.85)) : null });
  const stock = (q: number): Prisma.InventoryCreateNestedOneWithoutVariantInput => ({ create: { quantity: q, stockStatus: q ? 'IN_STOCK' : 'OUT_OF_STOCK' } });
  const name = `${kinds[i % 8]} No. ${i + 1}`; const b = sale ? Math.round(base * 0.85) : base;
  await db.product.create({ data: {
    name, slug: `fixture-${i + 1}`, sku: `FX-${i + 1}`, type: variable ? 'VARIABLE' : 'SIMPLE', status: 'ACTIVE', brandId: brands[i % 8], isFeatured: i % 50 === 0, publishedAt: new Date(Date.now() - i * 60_000), salesCount: (i * 13) % 97,
    shortDescription: 'Fixture product used for automated tests.', description: '<p>Fixture product used for automated tests.</p><h3>Uses</h3><ul><li>Testing only</li></ul>',
    priceMin: String(b), priceMax: String(variable ? Math.round(b * 1.6) : b), regularPriceMin: String(base), onSale: sale, discountPercent: sale ? 15 : 0, inStock: !out,
    categories: { create: { categoryId: cats[i % cats.length].id, isPrimary: true } }, images: { create: [0, 1, 2].map((n) => ({ url: imgs[(i + n * 5) % 16], alt: name, width: 800, height: 800, position: n })) },
    attributes: { create: [{ attributeId: skin.id, valueId: skin.values[i % 3].id }, ...(variable ? size.values.map((v) => ({ attributeId: size.id, valueId: v.id, usedForVariation: true })) : [])] },
    variants: { create: variable ? size.values.map((v, n) => ({ sku: `FX-${i + 1}-${v.slug}`, name: v.value, ...price(n ? Math.round(base * 1.6) : base), isDefault: n === 0, position: n, inventory: stock(out ? 0 : n ? 5 : 8), attributes: { create: { attributeId: size.id, valueId: v.id } } })) : [{ sku: `FX-${i + 1}-S`, ...price(base), isDefault: true, inventory: stock(out ? 0 : 20) }] },
  } });
}
// Stock lives in Batches: give every fixture variant one opening Batch and its OPENING movement, as the migration does.
await db.$executeRawUnsafe(`INSERT INTO "StockBatch" ("id", "variantId", "code", "quantity", "supplierId") SELECT 'opening_' || i."variantId", i."variantId", 'OPENING', i."quantity", (SELECT id FROM "Supplier" WHERE id = 'supplier_opening_stock') FROM "Inventory" i JOIN "ProductVariant" v ON v.id = i."variantId" JOIN "Product" p ON p.id = v."productId" WHERE p.slug LIKE 'fixture-%'`);
await db.$executeRawUnsafe(`INSERT INTO "StockMovement" ("id", "variantId", "batchId", "kind", "quantity", "note") SELECT 'opening_' || b."variantId", b."variantId", b.id, 'OPENING', b."quantity", 'Fixture stock' FROM "StockBatch" b WHERE b.id LIKE 'opening_%' AND b."quantity" > 0 AND NOT EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."batchId" = b.id)`);
await db.$executeRawUnsafe(`UPDATE "Category" c SET "productCount" = (SELECT count(DISTINCT pc."productId") FROM "Category" d JOIN "ProductCategory" pc ON pc."categoryId" = d.id WHERE d.path = c.path OR d.path LIKE c.path || '/%')`);
await db.$executeRawUnsafe(`UPDATE "Brand" b SET "productCount" = (SELECT count(*) FROM "Product" p WHERE p."brandId" = b.id)`);
await db.$disconnect();
console.log(`Loaded ${COUNT} fixture products`);
