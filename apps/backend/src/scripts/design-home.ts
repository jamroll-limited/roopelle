/**
 * Loads the "Home v2" design into a development store: banners, icons, brands, menu categories, homepage sections and
 * sample products (SKU DEMO-*). Never runs in production. `--remove` puts everything back as it was.
 * `--keep-menu` leaves the menu categories alone (automated tests).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../config.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';
import { StorageService } from '../infra/storage.service.js';
import { AggregateService } from '../modules/catalog/aggregate.service.js';

if (config.NODE_ENV === 'production') throw new Error('Sample content must not be loaded into a production store');
const db = new PrismaService(); const redis = new RedisService(); const storage = new StorageService();
const aggregates = new AggregateService(db, undefined as never, redis);
const DIR = path.resolve(import.meta.dirname, '../../../../design/home-v2');
const KEY = 'internal.designHome';
interface State { products: string[]; brands: string[]; categories: string[]; banners: string[]; sections: string[]; hiddenSections: string[]; hiddenCategories: string[]; changedCategories: { id: string; imageUrl: string | null; sortOrder: number; showInMenu: boolean }[] }

async function remove() {
  const s = (await db.setting.findUnique({ where: { key: KEY } }))?.value as unknown as State | undefined;
  if (!s) return;
  await db.homepageSection.deleteMany({ where: { id: { in: s.sections } } });
  await db.banner.deleteMany({ where: { id: { in: s.banners } } });
  for (const id of s.products) await db.product.delete({ where: { id } }).catch(() => db.product.updateMany({ where: { id }, data: { deletedAt: new Date(), status: 'ARCHIVED' } }));
  // Brands and categories that staff have used since are kept.
  await db.brand.deleteMany({ where: { id: { in: s.brands }, products: { none: {} } } });
  for (const id of [...s.categories].reverse()) await db.category.deleteMany({ where: { id, products: { none: {} }, children: { none: {} } } });
  for (const { id, ...data } of s.changedCategories) await db.category.updateMany({ where: { id }, data });
  await db.category.updateMany({ where: { id: { in: s.hiddenCategories } }, data: { showInMenu: true } });
  await db.homepageSection.updateMany({ where: { id: { in: s.hiddenSections } }, data: { isActive: true, position: { decrement: 100 } } });
  await db.setting.delete({ where: { key: KEY } });
}

async function load(keepMenu: boolean) {
  const s: State = { products: [], brands: [], categories: [], banners: [], sections: [], hiddenSections: [], hiddenCategories: [], changedCategories: [] };
  const image = async (f: string, folder = 'content') => storage.putImage(await readFile(path.join(DIR, f)), folder, 2560);
  const vector = async (f: string, width: number) => storage.putImage(await sharp(path.join(DIR, 'svg', f), { density: 600 }).resize({ width }).png().toBuffer(), 'content');
  try {
    /* categories */
    const menu: [string, string, string | null, string[]][] = [['Clothing', 'clothing', 'icon-clothing.svg', ['Dresses', 'Tops', 'Outerwear']], ['Beauty', 'beauty', 'icon-beauty.svg', ['Cleansers', 'Moisturizers', 'Serums', 'Sun care']], ['Hair Care', 'hair-care', 'icon-hair-care.svg', ['Shampoo', 'Conditioner', 'Treatments']], ['Makeup', 'makeup', 'icon-makeup.svg', ['Face', 'Eyes', 'Lips']], ['Accessories', 'accessories', null, ['Bags', 'Jewellery']]];
    const cat = new Map<string, string>(); const top: string[] = [];
    if (!keepMenu) {
      const old = await db.category.findMany({ where: { showInMenu: true, depth: 0, path: { notIn: menu.map((m) => m[1]) } } });
      s.hiddenCategories = old.map((c) => c.id); await db.category.updateMany({ where: { id: { in: s.hiddenCategories } }, data: { showInMenu: false } });
    }
    for (const [i, [name, slug, icon, kids]] of menu.entries()) {
      const imageUrl = (await vector(icon ?? 'icon-hair-care.svg', 240)).url; const found = await db.category.findUnique({ where: { path: slug } });
      const data = { imageUrl, sortOrder: i, showInMenu: keepMenu ? (found?.showInMenu ?? false) : true };
      if (found) { s.changedCategories.push({ id: found.id, imageUrl: found.imageUrl, sortOrder: found.sortOrder, showInMenu: found.showInMenu }); await db.category.update({ where: { id: found.id }, data: keepMenu ? { imageUrl } : data }); }
      const id = found?.id ?? (await db.category.create({ data: { name, slug, path: slug, ...data } })).id; if (!found) s.categories.push(id);
      cat.set(slug, id); top.push(id);
      for (const [n, k] of kids.entries()) { const ks = k.toLowerCase().replace(/ /g, '-'); const p = `${slug}/${ks}`; const f = await db.category.findUnique({ where: { path: p } }); if (f) { cat.set(p, f.id); continue; } const c = await db.category.create({ data: { name: k, slug: ks, path: p, depth: 1, parentId: id, sortOrder: n } }); s.categories.push(c.id); cat.set(p, c.id); }
    }
    /* brands */
    const brandIds: string[] = []; const brand = new Map<string, string>();
    for (const [i, [name, slug, f]] of ([['CeraVe', 'cerave', 'brand-cerave.svg'], ['Beauty of Joseon', 'beauty-of-joseon', ''], ['Anua', 'anua', ''], ['The Ordinary', 'the-ordinary', ''], ['Madagascar Centella', 'madagascar-centella', 'brand-centella.svg'], ['COSRX', 'cosrx', ''], ['Cetaphil', 'cetaphil', ''], ['AXIS-Y', 'axis-y', ''], ['L’Oréal', 'loreal', ''], ['Dr. Althea', 'dr-althea', ''], ['Neutrogena', 'neutrogena', ''], ['celimax', 'celimax', ''], ['La Roche-Posay', 'la-roche-posay', '-']] as const).entries()) {
      const found = await db.brand.findUnique({ where: { slug } });
      const logoUrl = f === '-' ? null : f ? (await vector(f, 480)).url : (await image(`brands/${slug}.webp`)).url;
      const id = found?.id ?? (await db.brand.create({ data: { name, slug, logoUrl, sortOrder: i } })).id; if (!found) s.brands.push(id);
      brand.set(slug, id); if (f !== '-') brandIds.push(id);
    }
    /* sample products: newest first is the order of this list */
    const photo = async (f: string, pad = 0) => { const raw = await readFile(path.join(DIR, 'products', `${f}.webp`)); if (!pad) return storage.putImage(raw, 'products'); const m = await sharp(raw).metadata(); const e = Math.round((m.width * pad) / 2); return storage.putImage(await sharp(raw).extend({ top: e, bottom: e, left: e, right: e, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(), 'products'); };
    const P: [string, string, string, string[], string, string, string | null, number][] = [
      // name, brand, category, images, kind, tagline, sale price, sales (order of "best selling")
      ['CeraVe Diabetics’ Dry Skin Relief Cream', 'cerave', 'beauty/moisturizers', ['cerave-diabetics-cream'], 'Daily moisturizer', 'Deep hydration & skin repair', null, 1],
      ['COSRX The Vitamin C 23 Serum', 'cosrx', 'beauty/serums', ['cosrx-vitamin-c-serum'], 'Daily serum', 'Deep hydration & skin repair', null, 1],
      ['Cetaphil Moisturizing Cream Tube', 'cetaphil', 'beauty/moisturizers', ['cetaphil-cream-tube'], 'Daily moisturizer', 'Deep hydration & skin repair', null, 1],
      ['AXIS-Y Dark Spot Correcting Glow Serum', 'axis-y', 'beauty/serums', ['axis-y-glow-serum'], 'Daily serum', 'Deep hydration & skin repair', null, 1],
      ['COSRX Salicylic Acid Daily Gentle Cleanser', 'cosrx', 'beauty/cleansers', ['cosrx-salicylic-cleanser'], 'Daily cleanser', 'Gentle everyday cleansing', '1350', 5],
      ['COSRX Advanced Snail 96 Mucin Power Essence (100 ml)', 'cosrx', 'beauty/serums', ['cosrx-snail-96-essence', 'cosrx-snail-96-hand'], 'Daily essence', 'Deep hydration & skin repair', '1350', 6],
      ['COSRX Advanced Snail 92 All in One Cream', 'cosrx', 'beauty/moisturizers', ['cosrx-snail-92-cream'], 'Daily moisturizer', 'Deep hydration & skin repair', '1350', 7],
      ['CeraVe Hydrating Facial Cleanser', 'cerave', 'beauty/cleansers', ['cerave-hydrating-cleanser'], 'Daily cleanser', 'Gentle everyday cleansing', '1350', 8],
      ['Cetaphil Moisturizing Cream', 'cetaphil', 'beauty/moisturizers', ['cetaphil-moisturizing-cream'], 'Daily moisturizer', 'Deep hydration & skin repair', '1350', 40],
      ['Beauty of Joseon Revive Serum', 'beauty-of-joseon', 'beauty/serums', ['beauty-of-joseon-revive-serum'], 'Daily serum', 'Deep hydration & skin repair', '1350', 39],
      ['La Roche-Posay Anthelios Light Fluid Sunscreen', 'la-roche-posay', 'beauty/sun-care', ['la-roche-posay-anthelios'], 'Daily sunscreen', 'Light daily protection', '1350', 38],
      ['Neutrogena Clear Face Sunscreen SPF 50', 'neutrogena', 'beauty/sun-care', ['neutrogena-clear-face'], 'Daily sunscreen', 'Light daily protection', '1350', 37],
    ];
    for (const [i, [name, b, c, imgs, kind, tagline, sale, sales]] of P.entries()) {
      const pics = []; for (const f of imgs) pics.push(await photo(f, f === 'cosrx-snail-92-cream' ? 0.25 : 0));
      const tagSlug = kind.toLowerCase().replace(/ /g, '-'); const tag = await db.tag.upsert({ where: { slug: tagSlug }, create: { name: kind, slug: tagSlug }, update: {} }); const sku = `DEMO-${i + 1}`;
      await db.productVariant.updateMany({ where: { sku, product: { deletedAt: { not: null } } }, data: { sku: `${sku}-old-${Date.now()}` } });
      const base = `demo-${name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`; const slug = (await db.product.findUnique({ where: { slug: base } })) ? `${base}-${Date.now()}` : base;
      const p = await db.product.create({ data: { name, slug, status: 'ACTIVE', brandId: brand.get(b)!, shortDescription: tagline, description: '<p>Sample product from the homepage design.</p>', salesCount: sales, publishedAt: new Date(Date.now() - i * 60_000),
        categories: { create: [{ categoryId: cat.get(c)!, isPrimary: true }] }, tags: { create: [{ tagId: tag.id }] },
        images: { create: pics.map((x, n) => ({ url: x.url, alt: name, width: x.width, height: x.height, position: n })) },
        variants: { create: [{ sku, isDefault: true, regularPrice: '1650', salePrice: sale, inventory: { create: { quantity: 25, stockStatus: 'IN_STOCK' } } }] } }, include: { variants: { select: { id: true } } } });
      // Stock lives in Batches: the sample stock is an opening Batch with its OPENING movement.
      const batch = await db.stockBatch.create({ data: { variantId: p.variants[0].id, code: 'OPENING', quantity: 25, supplierId: 'supplier_opening_stock' } });
      await db.stockMovement.create({ data: { variantId: batch.variantId, batchId: batch.id, kind: 'OPENING', quantity: 25, note: 'Sample stock' } });
      s.products.push(p.id); await aggregates.refreshProduct(p.id);
    }
    /* banners */
    const banner = async (f: string, title: string, placement: 'HERO' | 'OFFER' | 'STRIP' | 'PROMO', position: number, link: string | null = '/shop') => { const b = await db.banner.create({ data: { title, imageUrl: (await image(f)).url, linkType: link ? 'URL' : null, linkValue: link, placement, position } }); s.banners.push(b.id); return b.id; };
    const hero = [await banner('hero/hero-1-sale.webp', 'Up to 60% off', 'HERO', 0), await banner('hero/hero-2-serums.webp', 'Serums', 'HERO', 1), await banner('hero/hero-3-model.webp', 'Skincare', 'HERO', 2)];
    const offers = [await banner('offers/offer-cerave.webp', 'Discount on selected CeraVe products', 'OFFER', 0, '/brand/cerave'), await banner('offers/offer-jewellery.webp', 'Save up to 30% or more on all jewellery', 'OFFER', 1, keepMenu ? '/shop' : '/product-category/accessories'), await banner('offers/offer-lux.webp', 'Lux body wash offer', 'OFFER', 2), await banner('offers/offer-free-delivery.webp', 'Free delivery', 'OFFER', 3), await banner('offers/strip-caudalie.webp', 'Up to 50% discount on Caudalie', 'STRIP', 4)];
    const promos = [await banner('banners/promo-combo-offer.webp', 'Combo offer', 'PROMO', 0), await banner('banners/promo-hottest-products.webp', 'Hottest products', 'PROMO', 1, '/shop?sort=popularity')];
    const centella = await banner('banners/banner-centella.webp', 'Madagascar Centella skincare', 'PROMO', 2);
    /* sections, in the order of the design */
    const [, , , , a1, a2, a3, a4] = s.products;
    const sections: Omit<Prisma.HomepageSectionCreateInput, 'position'>[] = [
      { type: 'HERO', eyebrow: 'Clean Beauty Collection', title: 'Beauty That\nBegins With Care', subtitle: 'Discover trusted skincare essentials to nourish your skin, enhance your natural beauty, and elevate your everyday routine.', config: { bannerIds: hero, ctaLabel: 'Shop now', ctaUrl: '/shop' } },
      { type: 'CATEGORY_GRID', eyebrow: 'Category', title: 'Shop By Category', config: { categoryIds: top } },
      { type: 'BANNER_GRID', eyebrow: 'Featured Offers', title: 'Shop Exclusive Savings', config: { bannerIds: offers } },
      { type: 'PRODUCT_COLLECTION', eyebrow: 'Flash Sales', title: 'Limited Time Deals', endsAt: new Date(Date.now() + 30 * 86_400_000), config: keepMenu ? { source: 'manual', productIds: s.products.slice(4), limit: 8, columns: 4, viewMoreUrl: '/shop?onSale=true' } : { source: 'on_sale', limit: 8, columns: 4, viewMoreUrl: '/shop?onSale=true' } },
      { type: 'BANNER_GRID', config: { bannerIds: promos } },
      { type: 'PRODUCT_COLLECTION', eyebrow: 'New Arrivals', title: 'New In Store', config: { source: 'latest', limit: 8, layout: 'showcase' } },
      { type: 'PROMO_BANNER', title: 'Skincare That\nDelivers Real Results', config: { bannerIds: [centella], ctaLabel: 'Shop now', ctaUrl: '/shop' } },
      { type: 'PRODUCT_COLLECTION', eyebrow: 'Most Popular', title: 'Best Selling Products', config: { source: 'bestsellers', limit: 8, columns: 4, layout: 'carousel', viewMoreUrl: '/shop?sort=popularity' } },
      { type: 'PRODUCT_COLLECTION', eyebrow: 'Trending', title: 'Trending Skincare Picks', config: { source: 'manual', productIds: [a1, a2, a3, a4, ...s.products.slice(8)], limit: 8, columns: 4, layout: 'carousel', viewMoreUrl: '/shop?sort=popularity' } },
      { type: 'BRAND_CAROUSEL', eyebrow: 'Brand', title: 'Top Skincare Brands', config: { brandIds } },
      { type: 'CTA', title: 'Discover Your Perfect Skincare', subtitle: 'Refresh your routine with clean, effective skincare products designed to nourish, protect, and reveal healthier, glowing skin every single day.', config: { ctaLabel: 'Shop now', ctaUrl: '/shop' } },
    ];
    const old = await db.homepageSection.findMany({ where: { isActive: true }, select: { id: true } }); s.hiddenSections = old.map((x) => x.id);
    await db.homepageSection.updateMany({ where: { id: { in: s.hiddenSections } }, data: { isActive: false, position: { increment: 100 } } });
    for (const [i, x] of sections.entries()) s.sections.push((await db.homepageSection.create({ data: { ...x, position: i } })).id);
  } finally {
    // Saved even after a failure, so --remove can always undo.
    const value = s as unknown as Prisma.InputJsonValue; await db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  }
}

const undo = process.argv.includes('--remove');
await remove();
if (!undo) await load(process.argv.includes('--keep-menu'));
await aggregates.refreshCounts();
await redis.invalidate('content', 'products', 'taxonomy');
await new Promise((r) => setTimeout(r, 1500)); // lets the storefront refresh call finish
console.log(undo ? 'Design content removed' : 'Design content loaded');
await redis.onModuleDestroy(); await db.$disconnect();
