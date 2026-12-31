import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PriceRequestDTO, PriceRequestInput, WantedProductDTO } from '@roopelle/shared';
import { fromMinor } from '@roopelle/shared';
import { Prisma, type RequestStatus } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { VISIBLE } from '../catalog/catalog.service.js';
import { availableQuantity, currentPrice } from '../catalog/pricing.js';
import { dhakaRange } from './range.js';

const OPEN: RequestStatus[] = ['NEW', 'IN_PROGRESS'];
const variantSelect = { id: true, sku: true, name: true, regularPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true, inventory: { select: { quantity: true } }, product: { select: { id: true, name: true } } } satisfies Prisma.ProductVariantSelect;
const isTaken = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** What Customers would pay for products that are out of stock. */
@Injectable()
export class PriceRequestsService {
  constructor(private readonly db: PrismaService) {}

  /** Saves the offer. An open one of the same Customer for the same variant is replaced and counts as New again. */
  async submit(userId: string, b: PriceRequestInput) {
    const v = await this.db.productVariant.findFirst({ where: { id: b.variantId, isActive: true, product: VISIBLE }, select: { inventory: true } });
    if (!v) throw new NotFoundException('This product is not available');
    if (availableQuantity(v.inventory) > 0) throw new ConflictException('This product is in stock again. You can order it now.');
    const offer = { offeredPrice: b.offeredPrice, quantity: b.quantity, note: b.note ?? null };
    const replace = () => this.db.priceRequest.updateMany({ where: { userId, variantId: b.variantId, status: { in: OPEN } }, data: { ...offer, status: 'NEW' } });
    if (!(await replace()).count) {
      // Two presses at once: the second finds the first one's row through the unique index and replaces it.
      try { await this.db.priceRequest.create({ data: { userId, variantId: b.variantId, ...offer } }); } catch (e) { if (!isTaken(e)) throw e; await replace(); }
    }
    return { ok: true };
  }

  /** The Customer's own open offers for one product's variants. */
  async mine(userId: string, productId: string) {
    const rows = await this.db.priceRequest.findMany({ where: { userId, status: { in: OPEN }, variant: { productId } }, select: { variantId: true, offeredPrice: true, quantity: true, note: true } });
    return rows.map((r) => ({ ...r, offeredPrice: r.offeredPrice.toFixed(2) }));
  }

  async list(q: { q?: string; status?: RequestStatus; from?: string; to?: string; page: number; perPage: number }) {
    const like = { contains: q.q, mode: 'insensitive' as const };
    const where: Prisma.PriceRequestWhereInput = {
      status: q.status, createdAt: dhakaRange(q.from, q.to),
      ...(q.q ? { OR: [{ user: { OR: [{ name: like }, { phone: { contains: q.q } }] } }, { variant: { OR: [{ sku: like }, { name: like }, { product: { name: like } }] } }] } : {}),
    };
    const [total, rows, groups] = await Promise.all([
      this.db.priceRequest.count({ where }),
      this.db.priceRequest.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.perPage, take: q.perPage, include: { user: { select: { id: true, name: true, phone: true } }, variant: { select: variantSelect } } }),
      this.db.priceRequest.groupBy({ by: ['variantId'], where: { AND: [where, { status: { in: OPEN } }] }, _count: { _all: true }, _sum: { quantity: true }, _max: { offeredPrice: true }, orderBy: [{ _count: { variantId: 'desc' } }, { variantId: 'asc' }], take: 10 }),
    ]);
    const wanted = new Map((await this.db.productVariant.findMany({ where: { id: { in: groups.map((g) => g.variantId) } }, select: variantSelect })).map((v) => [v.id, v]));
    const product = (v: Prisma.ProductVariantGetPayload<{ select: typeof variantSelect }>) => ({ variantId: v.id, productId: v.product.id, productName: v.product.name, variantName: v.name, sku: v.sku, sellingPrice: fromMinor(currentPrice(v).price), onHand: v.inventory?.quantity ?? 0 });
    const items: PriceRequestDTO[] = rows.map((r) => ({ id: r.id, ...product(r.variant), customer: r.user, offeredPrice: r.offeredPrice.toFixed(2), quantity: r.quantity, note: r.note, status: r.status, createdAt: r.createdAt.toISOString() }));
    const top: WantedProductDTO[] = groups.flatMap((g) => { const v = wanted.get(g.variantId); return v ? [{ ...product(v), customers: g._count._all, quantity: g._sum.quantity ?? 0, bestOffer: g._max.offeredPrice!.toFixed(2) }] : []; });
    return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage), top };
  }

  async setStatus(id: string, status: RequestStatus) {
    const before = await this.db.priceRequest.findUnique({ where: { id }, select: { status: true } });
    if (!before) throw new NotFoundException();
    try { await this.db.priceRequest.update({ where: { id }, data: { status } }); } catch (e) { throw isTaken(e) ? new ConflictException('This Customer already has a newer open request for the product') : e; }
    return { from: before.status, status };
  }
}
