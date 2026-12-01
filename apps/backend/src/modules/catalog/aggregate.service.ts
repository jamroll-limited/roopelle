import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { discountPercent, fromMinor } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { availableQuantity, currentPrice } from './pricing.js';

/** Keeps denormalised listing columns (price range, stock, counts, ratings) correct. */
@Injectable()
export class AggregateService implements OnModuleInit {
  private readonly log = new Logger('Aggregate');
  constructor(private readonly db: PrismaService, private readonly queue: QueueService, private readonly redis: RedisService) {}

  onModuleInit() {
    // Scheduled sales start/end without any write happening, so re-evaluate them periodically.
    this.queue.process('sale-schedule', () => this.refreshScheduledSales());
    this.queue.every('sale-schedule', 60_000);
  }

  async refreshProduct(productId: string, tx: Tx = this.db) {
    const p = await tx.product.findUnique({ where: { id: productId }, include: { variants: { where: { isActive: true }, include: { inventory: true } } } });
    if (!p) return;
    const priced = p.variants.map((v) => ({ ...currentPrice(v), available: availableQuantity(v.inventory) })).sort((a, b) => a.price - b.price);
    const low = priced[0];
    const sale = priced.filter((v) => v.onSale);
    await tx.product.update({
      where: { id: productId },
      data: {
        priceMin: fromMinor(low?.price ?? 0),
        priceMax: fromMinor(priced.at(-1)?.price ?? 0),
        regularPriceMin: fromMinor(low?.regular ?? 0),
        onSale: sale.length > 0,
        discountPercent: sale.length ? Math.max(...sale.map((v) => discountPercent(fromMinor(v.regular), fromMinor(v.price)))) : 0,
        inStock: priced.some((v) => v.available > 0),
      },
    });
  }

  async refreshReviews(productId: string) {
    const r = await this.db.productReview.aggregate({ where: { productId, status: 'APPROVED' }, _avg: { rating: true }, _count: true });
    await this.db.product.update({ where: { id: productId }, data: { ratingAvg: (r._avg.rating ?? 0).toFixed(2), ratingCount: r._count } });
  }

  /** Category counts include descendants; only active products count. */
  async refreshCounts() {
    await this.db.$executeRaw(Prisma.sql`
      UPDATE "Category" c SET "productCount" = (
        SELECT count(DISTINCT pc."productId") FROM "Category" d
        JOIN "ProductCategory" pc ON pc."categoryId" = d.id
        JOIN "Product" p ON p.id = pc."productId" AND p.status = 'ACTIVE' AND p."deletedAt" IS NULL
        WHERE d.path = c.path OR d.path LIKE c.path || '/%')`);
    await this.db.$executeRaw(Prisma.sql`
      UPDATE "Brand" b SET "productCount" = (SELECT count(*) FROM "Product" p WHERE p."brandId" = b.id AND p.status = 'ACTIVE' AND p."deletedAt" IS NULL)`);
    await this.redis.invalidate('taxonomy');
  }

  async refreshScheduledSales() {
    const rows = await this.db.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT DISTINCT p.id FROM "Product" p JOIN "ProductVariant" v ON v."productId" = p.id
      WHERE v."salePrice" IS NOT NULL AND (
        (p."onSale" AND v."saleEndsAt" <= now()) OR
        (NOT p."onSale" AND v."isActive" AND v."saleStartsAt" <= now() AND (v."saleEndsAt" IS NULL OR v."saleEndsAt" > now())))`);
    for (const r of rows) await this.refreshProduct(r.id);
    if (rows.length) await this.redis.invalidate('products');
    return rows.length;
  }
}
