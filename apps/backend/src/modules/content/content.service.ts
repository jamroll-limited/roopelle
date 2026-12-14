import { Injectable, NotFoundException } from '@nestjs/common';
import { homepageSectionInputSchema, type HomepageSectionInput, type DeliveryInfoDTO, type ProductCardDTO } from '@roopelle/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { cardInclude, toCard, VISIBLE } from '../catalog/catalog.service.js';

export const scheduled = (now: Date) => ({ isActive: true, AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] });
/** What the storefront may see of a banner: never the click count, and the link is followed through /banners/:id/go. */
export const PUBLIC_BANNER = { id: true, title: true, subtitle: true, eyebrow: true, imageUrl: true, mobileImageUrl: true, ctaLabel: true, placement: true, position: true, linkType: true } as const;

@Injectable()
export class ContentService {
  constructor(private readonly db: PrismaService, private readonly redis: RedisService) {}

  homepage() {
    return this.redis.cached(['content', 'products', 'taxonomy'], 'homepage', 60, async () => {
      const sections = await this.db.homepageSection.findMany({ where: scheduled(new Date()), orderBy: { position: 'asc' } });
      return Promise.all(sections.map(async (s) => {
        const config = homepageSectionInputSchema.shape.config.parse(s.config ?? {});
        return { id: s.id, key: s.key, type: s.type, title: s.title, subtitle: s.subtitle, eyebrow: s.eyebrow, endsAt: s.endsAt, config, ...(await this.resolve(s.type, config)) };
      }));
    });
  }

  private async resolve(type: string, c: HomepageSectionInput['config']) {
    if (type === 'PRODUCT_COLLECTION') { const products = await this.collection(c); return { products: c.layout === 'showcase' ? await this.showcase(products) : products }; }
    if (type === 'CATEGORY_GRID') {
      const rows = await this.db.category.findMany({ where: { isActive: true, ...(c.categoryIds?.length ? { id: { in: c.categoryIds } } : { depth: 0, showInMenu: true }) }, orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, path: true, imageUrl: true, productCount: true } });
      return { categories: c.categoryIds?.length ? c.categoryIds.map((id) => rows.find((r) => r.id === id)).filter(Boolean) : rows };
    }
    if (type === 'BRAND_CAROUSEL') return { brands: await this.db.brand.findMany({ where: { isActive: true, ...(c.brandIds?.length ? { id: { in: c.brandIds } } : { isFeatured: true }) }, orderBy: { sortOrder: 'asc' }, take: 24, select: { id: true, name: true, slug: true, logoUrl: true } }) };
    if (['HERO', 'BANNER_GRID', 'PROMO_BANNER'].includes(type)) {
      return { banners: c.bannerIds?.length ? await this.db.banner.findMany({ where: { ...scheduled(new Date()), id: { in: c.bannerIds } }, orderBy: { position: 'asc' }, select: PUBLIC_BANNER }) : [] };
    }
    return {};
  }

  private async showcase(cards: ProductCardDTO[]): Promise<ProductCardDTO[]> {
    const rows = await this.db.product.findMany({ where: { id: { in: cards.map((c) => c.id) } }, select: { id: true, shortDescription: true, tags: { take: 1, select: { tag: { select: { name: true } } } } } });
    return cards.map((c) => {
      const r = rows.find((x) => x.id === c.id);
      return { ...c, kind: r?.tags[0]?.tag.name ?? c.brand?.name ?? null, tagline: r?.shortDescription?.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || null };
    });
  }

  private async collection(c: HomepageSectionInput['config']) {
    const limit = c.limit ?? 10;
    const where: Prisma.ProductWhereInput[] = [VISIBLE];
    let orderBy: Prisma.ProductOrderByWithRelationInput[] = [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }];
    if (c.source === 'featured') where.push({ isFeatured: true });
    if (c.source === 'on_sale') where.push({ onSale: true });
    if (c.source === 'bestsellers') orderBy = [{ salesCount: 'desc' }, { id: 'asc' }];
    if (c.source === 'category' && c.categoryPath) where.push({ categories: { some: { category: { OR: [{ path: c.categoryPath }, { path: { startsWith: `${c.categoryPath}/` } }] } } } });
    if (c.source === 'manual' || c.source === 'promotion') {
      // Staff chose the order, so it is applied before the limit.
      const ids = c.source === 'manual' ? (c.productIds ?? []) : (await this.db.promotionProduct.findMany({ where: { promotionId: c.promotionId ?? '', promotion: scheduled(new Date()) }, orderBy: { position: 'asc' }, select: { productId: true } })).map((p) => p.productId);
      const rows = new Map((await this.db.product.findMany({ where: { AND: [VISIBLE, { id: { in: ids } }] }, include: cardInclude })).map((r) => [r.id, r]));
      return [...new Set(ids)].map((id) => rows.get(id)).filter((r) => !!r).slice(0, limit).map((r) => toCard(r!));
    }
    if (c.source === 'trending') {
      const top = await this.db.orderItem.groupBy({ by: ['productId'], where: { productId: { not: null }, order: { placedAt: { gte: new Date(Date.now() - 14 * 86_400_000) }, status: { notIn: ['CANCELLED', 'REJECTED'] } } }, _sum: { quantity: true }, orderBy: { _sum: { quantity: 'desc' } }, take: limit });
      if (!top.length) return [];
      const ids = top.map((t) => t.productId!);
      const rows = await this.db.product.findMany({ where: { AND: [VISIBLE, { id: { in: ids } }] }, include: cardInclude });
      return ids.map((i) => rows.find((r) => r.id === i)).filter((r) => !!r).map((r) => toCard(r!));
    }
    const rows = await this.db.product.findMany({ where: { AND: where }, orderBy, take: limit, include: cardInclude });
    return rows.map(toCard);
  }

  /** What customers are told about delivery: the same zones and charges the checkout uses. */
  async delivery(): Promise<DeliveryInfoDTO[]> {
    const zones = await this.db.zone.findMany({ orderBy: [{ isFallback: 'asc' }, { createdAt: 'asc' }, { name: 'asc' }] });
    return zones.map((z) => ({ name: z.name, cost: z.charge.toFixed(2), freeOver: z.freeOverAmount?.toFixed(2) ?? null, estimatedDays: z.estimatedDays, codAllowed: z.codAllowed }));
  }
  async page(slug: string) {
    const p = await this.redis.cached(['content'], `page:${slug}`, 600, () => this.db.page.findFirst({ where: { slug, isPublished: true } }));
    if (!p) throw new NotFoundException('Page not found');
    return p;
  }
  /** Only settings explicitly marked public are exposed: keys beginning "store.". */
  settings() {
    return this.redis.cached(['content'], 'settings', 600, async () => Object.fromEntries((await this.db.setting.findMany({ where: { key: { startsWith: 'store.' } } })).map((s) => [s.key, s.value])));
  }
}
