import { Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, type Paginated, type ProductCardDTO, type ProductDetailDTO, type ProductListQuery } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { availableQuantity, currentPrice } from './pricing.js';

export const cardInclude = {
  brand: { select: { name: true, slug: true } },
  images: { orderBy: { position: 'asc' }, take: 2 },
  variants: { where: { isActive: true }, select: { id: true }, orderBy: [{ isDefault: 'desc' }, { position: 'asc' }], take: 1 },
} satisfies Prisma.ProductInclude;
type CardRow = Prisma.ProductGetPayload<{ include: typeof cardInclude }>;
const img = (i: { id: string; url: string; alt: string | null; width: number | null; height: number | null } | undefined) => (i ? { id: i.id, url: i.url, alt: i.alt, width: i.width, height: i.height } : null);

export function toCard(p: CardRow): ProductCardDTO {
  return {
    id: p.id, slug: p.slug, name: p.name, type: p.type, brand: p.brand,
    price: p.priceMin.toFixed(2), regularPrice: p.regularPriceMin.toFixed(2), maxPrice: p.priceMax.toFixed(2),
    onSale: p.onSale, discountPercent: p.discountPercent, inStock: p.inStock,
    image: img(p.images[0]), hoverImage: img(p.images[1]),
    defaultVariantId: p.type === 'SIMPLE' ? (p.variants[0]?.id ?? null) : null,
    ratingAvg: Number(p.ratingAvg), ratingCount: p.ratingCount,
  };
}
export const VISIBLE: Prisma.ProductWhereInput = { status: 'ACTIVE', deletedAt: null };
export interface Facets { brands: { slug: string; name: string; count: number }[]; price: { min: string; max: string }; attributes: { slug: string; name: string; values: { slug: string; value: string; count: number }[] }[] }

@Injectable()
export class CatalogService {
  constructor(private readonly db: PrismaService, private readonly redis: RedisService) {}

  /** Ranked product ids: full-text prefix match + SKU prefix, falling back to trigram similarity for typos. */
  async searchIds(q: string, limit = 500): Promise<string[]> {
    const tokens = q.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 8) ?? [];
    if (!tokens.length) return [];
    const tsq = tokens.map((t) => `${t}:*`).join(' & ');
    const sku = `${q.trim().toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await this.db.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id FROM "Product" p
      WHERE p.status = 'ACTIVE' AND p."deletedAt" IS NULL AND (
        p."searchVector" @@ to_tsquery('simple', ${tsq})
        OR p.id IN (SELECT v."productId" FROM "ProductVariant" v WHERE lower(v.sku) LIKE ${sku}))
      ORDER BY (p.id IN (SELECT v."productId" FROM "ProductVariant" v WHERE lower(v.sku) LIKE ${sku})) DESC,
        ts_rank(p."searchVector", to_tsquery('simple', ${tsq})) DESC, p."salesCount" DESC, p.id LIMIT ${limit}`);
    if (rows.length) return rows.map((r) => r.id);
    // Lower threshold for this transaction only, so the <% operator can still use the trigram index.
    const [, fuzzy] = await this.db.$transaction([
      this.db.$executeRaw`SET LOCAL pg_trgm.word_similarity_threshold = 0.4`,
      this.db.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT p.id FROM "Product" p WHERE p.status = 'ACTIVE' AND p."deletedAt" IS NULL AND ${q} <% p.name
        ORDER BY word_similarity(${q}, p.name) DESC, p.id LIMIT 60`),
    ]);
    return fuzzy.map((r) => r.id);
  }

  private async buildWhere(q: ProductListQuery, ids: string[] | null): Promise<Prisma.ProductWhereInput> {
    const and: Prisma.ProductWhereInput[] = [VISIBLE];
    if (ids) and.push({ id: { in: ids } });
    if (q.ids?.length) and.push({ id: { in: q.ids.slice(0, 60) } });
    if (q.category) and.push({ categories: { some: { category: { OR: [{ path: q.category }, { path: { startsWith: `${q.category}/` } }] } } } });
    if (q.brand?.length) and.push({ brand: { slug: { in: q.brand } } });
    if (q.minPrice !== undefined) and.push({ priceMin: { gte: q.minPrice } });
    if (q.maxPrice !== undefined) and.push({ priceMin: { lte: q.maxPrice } });
    if (q.inStock) and.push({ inStock: true });
    if (q.onSale) and.push({ onSale: true });
    if (q.featured) and.push({ isFeatured: true });
    for (const [slug, values] of Object.entries(q.attr ?? {}).slice(0, 10)) {
      and.push({ attributes: { some: { attribute: { slug }, value: { slug: { in: values.split(',') } } } } });
    }
    return { AND: and };
  }

  async list(q: ProductListQuery): Promise<Paginated<ProductCardDTO> & { facets: Facets }> {
    return this.redis.cached(['products', 'taxonomy'], `list:${JSON.stringify(q)}`, 120, async () => {
      const ids = q.q ? await this.searchIds(q.q) : null;
      const where = await this.buildWhere(q, ids);
      const orders: Record<string, Prisma.ProductOrderByWithRelationInput[]> = {
        default: [{ inStock: 'desc' }, { publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
        popularity: [{ salesCount: 'desc' }, { id: 'asc' }],
        rating: [{ ratingAvg: 'desc' }, { ratingCount: 'desc' }, { id: 'asc' }],
        latest: [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
        'price-asc': [{ priceMin: 'asc' }, { id: 'asc' }],
        'price-desc': [{ priceMin: 'desc' }, { id: 'asc' }],
      };
      const skip = (q.page - 1) * q.perPage;
      const byRelevance = ids !== null && (q.sort === 'default' || q.sort === 'relevance');
      const total = await this.db.product.count({ where });
      let rows: CardRow[];
      if (byRelevance) {
        const matching = new Set((await this.db.product.findMany({ where, select: { id: true } })).map((r) => r.id));
        const pageIds = ids.filter((i) => matching.has(i)).slice(skip, skip + q.perPage);
        const found = await this.db.product.findMany({ where: { id: { in: pageIds } }, include: cardInclude });
        rows = pageIds.map((i) => found.find((f) => f.id === i)!).filter(Boolean);
      } else {
        rows = await this.db.product.findMany({ where, orderBy: orders[q.sort] ?? orders.default, skip, take: q.perPage, include: cardInclude });
      }
      return { items: rows.map(toCard), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage), facets: await this.facets(q, ids) };
    });
  }

  /** Each facet ignores its own filter, so customers can widen a selection. */
  private async facets(q: ProductListQuery, ids: string[] | null): Promise<Facets> {
    const base = await this.buildWhere({ ...q, brand: undefined }, ids);
    const noPrice = await this.buildWhere({ ...q, minPrice: undefined, maxPrice: undefined }, ids);
    const noAttr = await this.buildWhere({ ...q, attr: undefined }, ids);
    const [brandGroups, price, values] = await Promise.all([
      this.db.product.groupBy({ by: ['brandId'], where: { AND: [base, { brandId: { not: null } }] }, _count: true }),
      this.db.product.aggregate({ where: noPrice, _min: { priceMin: true }, _max: { priceMin: true } }),
      this.db.productAttributeAssignment.groupBy({ by: ['valueId'], where: { product: noAttr, attribute: { isFilterable: true } }, _count: true }),
    ]);
    const brands = await this.db.brand.findMany({ where: { id: { in: brandGroups.map((b) => b.brandId!) }, isActive: true }, select: { id: true, name: true, slug: true }, orderBy: { name: 'asc' } });
    const vals = await this.db.productAttributeValue.findMany({ where: { id: { in: values.map((v) => v.valueId) } }, include: { attribute: true }, orderBy: [{ attribute: { sortOrder: 'asc' } }, { sortOrder: 'asc' }] });
    const attributes = new Map<string, Facets['attributes'][number]>();
    for (const v of vals) {
      const a = attributes.get(v.attribute.slug) ?? { slug: v.attribute.slug, name: v.attribute.name, values: [] };
      a.values.push({ slug: v.slug, value: v.value, count: values.find((x) => x.valueId === v.id)!._count });
      attributes.set(a.slug, a);
    }
    return {
      brands: brands.map((b) => ({ slug: b.slug, name: b.name, count: brandGroups.find((g) => g.brandId === b.id)!._count })),
      price: { min: price._min.priceMin?.toFixed(2) ?? '0.00', max: price._max.priceMin?.toFixed(2) ?? '0.00' },
      attributes: [...attributes.values()],
    };
  }

  async suggest(q: string, limit: number) {
    return this.redis.cached(['products', 'taxonomy'], `suggest:${limit}:${q.toLowerCase()}`, 120, async () => {
      const ids = await this.searchIds(q, limit);
      const [rows, categories, brands] = await Promise.all([
        this.db.product.findMany({ where: { id: { in: ids } }, include: cardInclude }),
        this.db.category.findMany({ where: { isActive: true, name: { contains: q, mode: 'insensitive' } }, take: 3, orderBy: { productCount: 'desc' }, select: { name: true, path: true } }),
        this.db.brand.findMany({ where: { isActive: true, name: { contains: q, mode: 'insensitive' } }, take: 3, orderBy: { productCount: 'desc' }, select: { name: true, slug: true } }),
      ]);
      return { products: ids.map((i) => rows.find((r) => r.id === i)).filter((r): r is CardRow => !!r).map(toCard), categories, brands };
    });
  }

  async detail(slug: string): Promise<ProductDetailDTO> {
    const d = await this.redis.cached(['products', 'taxonomy'], `product:${slug}`, 300, () => this.loadDetail(slug));
    if (!d) throw new NotFoundException('Product not found');
    return d;
  }

  private async loadDetail(slug: string): Promise<ProductDetailDTO | null> {
    const p = await this.db.product.findFirst({
      where: { slug, ...VISIBLE },
      include: {
        brand: { select: { name: true, slug: true } }, images: { orderBy: { position: 'asc' } }, tags: { include: { tag: true } },
        categories: { include: { category: true }, orderBy: { isPrimary: 'desc' } },
        attributes: { include: { attribute: true, value: true }, orderBy: [{ attribute: { sortOrder: 'asc' } }, { value: { sortOrder: 'asc' } }] },
        variants: { where: { isActive: true }, orderBy: { position: 'asc' }, include: { inventory: true, attributes: { include: { attribute: true, value: true } } } },
      },
    });
    if (!p) return null;
    const sold = await this.db.orderItem.aggregate({ where: { productId: p.id, order: { placedAt: { gte: new Date(Date.now() - 30 * 86_400_000) }, status: { notIn: ['CANCELLED', 'REJECTED'] }, NOT: { status: 'PENDING', paymentMethod: { not: 'cod' }, paymentStatus: { not: 'PAID' } } } }, _sum: { quantity: true } });
    const variation = new Map<string, ProductDetailDTO['variationAttributes'][number]>();
    for (const v of p.variants) for (const a of v.attributes) {
      const entry = variation.get(a.attribute.slug) ?? { slug: a.attribute.slug, name: a.attribute.name, type: a.attribute.type, values: [] };
      if (!entry.values.some((x) => x.slug === a.value.slug)) entry.values.push({ slug: a.value.slug, value: a.value.value, colorHex: a.value.colorHex });
      variation.set(entry.slug, entry);
    }
    const specs = new Map<string, string[]>();
    for (const a of p.attributes) if (!a.usedForVariation) specs.set(a.attribute.name, [...(specs.get(a.attribute.name) ?? []), a.value.value]);
    // Newest first, like the shop: "previous" is newer, "next" is older.
    const at = p.publishedAt ?? p.createdAt; const pick = { slug: true, name: true };
    const [previous, next] = await Promise.all([
      this.db.product.findFirst({ where: { AND: [VISIBLE, { OR: [{ publishedAt: { gt: at } }, { publishedAt: at, id: { lt: p.id } }] }] }, orderBy: [{ publishedAt: 'asc' }, { id: 'desc' }], select: pick }),
      this.db.product.findFirst({ where: { AND: [VISIBLE, { OR: [{ publishedAt: { lt: at } }, { publishedAt: at, id: { gt: p.id } }] }] }, orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }], select: pick }),
    ]);
    const primary = p.categories[0]?.category;
    const crumbs: { name: string; href: string }[] = [];
    if (primary) {
      const parts = primary.path.split('/');
      const chain = await this.db.category.findMany({ where: { path: { in: parts.map((_, i) => parts.slice(0, i + 1).join('/')) } }, orderBy: { depth: 'asc' } });
      crumbs.push(...chain.map((c) => ({ name: c.name, href: `/product-category/${c.path}` })));
    }
    return {
      ...toCard({ ...p, variants: p.variants } as unknown as CardRow),
      sku: p.sku, shortDescription: p.shortDescription, description: p.description,
      images: p.images.map((i) => img(i)!), categories: p.categories.map((c) => ({ id: c.category.id, name: c.category.name, path: c.category.path })),
      breadcrumbs: crumbs, variationAttributes: [...variation.values()], specs: [...specs].map(([name, values]) => ({ name, values })),
      variants: p.variants.map((v) => {
        const pr = currentPrice(v); const max = availableQuantity(v.inventory);
        return { id: v.id, sku: v.sku, name: v.name, price: fromMinor(pr.price), regularPrice: fromMinor(pr.regular), onSale: pr.onSale, inStock: max > 0, stockQuantity: v.inventory?.trackInventory ? v.inventory.quantity : null, maxPurchasable: max, imageId: v.imageId, attributes: Object.fromEntries(v.attributes.map((a) => [a.attribute.slug, a.value.slug])) };
      }),
      tags: p.tags.map((t) => t.tag.name), soldLast30Days: sold._sum.quantity ?? 0, previous, next, seoTitle: p.seoTitle, seoDescription: p.seoDescription, returnWindow: p.returnWindow, returnRules: p.returnRules, updatedAt: p.updatedAt.toISOString(),
    };
  }

  async related(slug: string, limit = 10) {
    const p = await this.db.product.findFirst({ where: { slug, ...VISIBLE }, select: { id: true, brandId: true, categories: { select: { categoryId: true } } } });
    if (!p) throw new NotFoundException();
    const rows = await this.db.product.findMany({ where: { AND: [VISIBLE, { id: { not: p.id }, inStock: true, OR: [{ categories: { some: { categoryId: { in: p.categories.map((c) => c.categoryId) } } } }, ...(p.brandId ? [{ brandId: p.brandId }] : [])] }] }, orderBy: [{ salesCount: 'desc' }, { id: 'asc' }], take: limit, include: cardInclude });
    return rows.map(toCard);
  }

  categories() {
    return this.redis.cached(['taxonomy'], 'categories', 600, () => this.db.category.findMany({ where: { isActive: true }, orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, parentId: true, name: true, slug: true, path: true, depth: true, description: true, imageUrl: true, showInMenu: true, productCount: true, seoTitle: true, seoDescription: true } }));
  }
  brands() {
    return this.redis.cached(['taxonomy'], 'brands', 600, () => this.db.brand.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, slug: true, logoUrl: true, description: true, isFeatured: true, productCount: true, seoTitle: true, seoDescription: true } }));
  }
  sitemap() {
    return this.redis.cached(['products'], 'sitemap', 900, () => this.db.product.findMany({ where: VISIBLE, select: { slug: true, updatedAt: true }, orderBy: { id: 'asc' } }));
  }
}
