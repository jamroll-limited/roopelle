import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor } from '@roopelle/shared';
import { Prisma, type StockMovementKind } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { marginOf } from '../accounts/post.js';
import { currentPrice } from '../catalog/pricing.js';

/** The built-in Supplier that carries go-live stock (created by migration and seed). */
export const OPENING_SUPPLIER_ID = 'supplier_opening_stock';

export type Allocation = { batchId: string; code: string; expiresAt: Date | null; unitCost: Prisma.Decimal; quantity: number };
type Ref = { referenceType?: string | null; referenceId?: string | null; note?: string | null; actorId?: string | null };
export type ReceiveInput = Ref & { variantId: string; quantity: number; kind: StockMovementKind; code: string; expiresAt?: Date | null; unitCost?: string | number | Prisma.Decimal; supplierId?: string | null };
export type TakeInput = Ref & { variantId: string; quantity: number; kind: StockMovementKind };

/**
 * Splits `quantity` units over a line's Sale Batches ([batchId, units] in Sale order), after the first `skip` units, which are already accounted for.
 * The last Batch takes whatever is left, so the units always add up (a line sold from fewer units than it now claims still lands somewhere).
 */
export function spread(batches: [string, number][], skip: number, quantity: number) {
  const parts: { batchId: string; quantity: number }[] = [];
  let left = quantity;
  batches.forEach(([batchId, n], i) => {
    const free = Math.max(0, n - skip); skip = Math.max(0, skip - n);
    const take = i === batches.length - 1 ? left : Math.min(left, free);
    if (take > 0) { parts.push({ batchId, quantity: take }); left -= take; }
  });
  return parts;
}

const dhakaDay = (at: string) => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });

/**
 * The one place stock changes. Stock lives in Batches; every change is a Stock movement on a Batch, and the Batch
 * and variant on-hand totals are caches kept in step with the movements inside the same transaction.
 * Callers pass their own transaction so a failed order or save leaves no half-posted stock.
 */
@Injectable()
export class StockService {
  constructor(private readonly db: PrismaService) {}

  /** Locks the variants' stock rows in a stable order, so concurrent requests queue instead of overselling or deadlocking. */
  async lock(tx: Tx, variantIds: string[]) {
    const ids = [...new Set(variantIds)].sort();
    if (!ids.length) return [];
    return tx.$queryRaw<{ variantId: string; trackInventory: boolean; allowBackorder: boolean }[]>(Prisma.sql`SELECT "variantId", "trackInventory", "allowBackorder" FROM "Inventory" WHERE "variantId" IN (${Prisma.join(ids)}) ORDER BY "variantId" FOR UPDATE`);
  }

  /** First-expiry-first-out: dated Batches soonest expiry first, then undated Batches oldest received first. Shortage is what the Batches cannot cover. */
  async allocate(tx: Tx, variantId: string, quantity: number): Promise<{ allocations: Allocation[]; shortage: number }> {
    const batches = await tx.stockBatch.findMany({ where: { variantId, quantity: { gt: 0 } }, orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }, { id: 'asc' }] });
    const allocations: Allocation[] = [];
    let left = quantity;
    for (const b of batches) {
      if (left <= 0) break;
      const n = Math.min(left, b.quantity);
      allocations.push({ batchId: b.id, code: b.code, expiresAt: b.expiresAt, unitCost: b.unitCost, quantity: n });
      left -= n;
    }
    return { allocations, shortage: left };
  }

  /** Brings stock in as a new Batch. */
  async receive(tx: Tx, m: ReceiveInput) {
    if (!Number.isInteger(m.quantity) || m.quantity <= 0) throw new ConflictException('Quantity must be a whole number above zero');
    await this.lock(tx, [m.variantId]);
    const batch = await tx.stockBatch.create({ data: { variantId: m.variantId, code: m.code, expiresAt: m.expiresAt ?? null, unitCost: m.unitCost ?? 0, supplierId: m.supplierId ?? null } });
    await this.post(tx, m.variantId, batch.id, m.quantity, m);
    return batch;
  }

  /**
   * Takes stock out first-expiry-first-out, possibly across several Batches. Throws when there is not enough,
   * unless the variant allows backorders: then it takes what exists and the rest is simply not stock yet.
   * Orders for variants that are not tracked take nothing.
   */
  async take(tx: Tx, m: TakeInput): Promise<Allocation[]> {
    const [inv] = await this.lock(tx, [m.variantId]);
    if (!inv || (m.kind === 'SALE' && !inv.trackInventory)) return [];
    const { allocations, shortage } = await this.allocate(tx, m.variantId, m.quantity);
    if (shortage > 0 && !inv.allowBackorder) throw new ConflictException('Not enough stock');
    for (const a of allocations) await this.post(tx, m.variantId, a.batchId, -a.quantity, m);
    return allocations;
  }

  /**
   * Moves a variant's on-hand to the count in an import file, as ledger movements: a rise is a new Batch, a fall is taken
   * first-expiry-first-out. The difference is worked out under the lock, so a sale in between is not overwritten.
   */
  async importTo(tx: Tx, variantId: string, target: number, jobId: string) {
    const [inv] = await this.lock(tx, [variantId]);
    if (!inv) return;
    const have = (await tx.inventory.findUniqueOrThrow({ where: { variantId }, select: { quantity: true } })).quantity;
    const note = `Import ${jobId}`;
    if (target > have) await this.receive(tx, { variantId, quantity: target - have, kind: 'IMPORT', code: `IMPORT-${jobId.slice(-6).toUpperCase()}`, note });
    else if (target < have) await this.take(tx, { variantId, quantity: have - target, kind: 'IMPORT', note });
  }

  /**
   * Posts an Adjustment's signed quantity to one chosen Batch. The Batch is checked under the variant lock, so a sale
   * between approval and posting cannot push it below zero: a minus bigger than what the Batch holds is refused.
   */
  async adjust(tx: Tx, m: Ref & { variantId: string; batchId: string; quantity: number }) {
    if (!Number.isInteger(m.quantity) || m.quantity === 0) throw new ConflictException('Quantity must be a whole number, not zero');
    await this.lock(tx, [m.variantId]);
    const batch = await tx.stockBatch.findFirst({ where: { id: m.batchId, variantId: m.variantId }, select: { quantity: true, code: true } });
    if (!batch) throw new NotFoundException('Batch not found for this variant');
    if (m.quantity < 0 && -m.quantity > batch.quantity) throw new ConflictException(`Batch ${batch.code} has only ${batch.quantity} left`);
    await this.post(tx, m.variantId, m.batchId, m.quantity, { ...m, kind: 'ADJUSTMENT', referenceType: 'adjustment' });
  }

  /** Return only units actually taken, including migrated checkout reservations, never backorders. */
  async restore(tx: Tx, o: { variantId: string; orderId: string; actorId?: string | null }) {
    await this.lock(tx, [o.variantId]);
    const m = { referenceType: 'order', referenceId: o.orderId, actorId: o.actorId, kind: 'CANCEL' as const };
    const net = await tx.stockMovement.groupBy({ by: ['batchId'], where: { variantId: o.variantId, referenceType: 'order', referenceId: o.orderId, kind: { in: ['SALE', 'CANCEL'] } }, _sum: { quantity: true } });
    for (const n of net) if ((n._sum.quantity ?? 0) < 0) await this.post(tx, o.variantId, n.batchId, -(n._sum.quantity ?? 0), m);
  }

  /**
   * Writes refused goods off as Lost (Missing goods): LOST movements of quantity 0 on the Batch(es) the order line was sold from. The goods left on-hand
   * when the order took them (Sale) and a Return or Partial delivery never gives them back, so on-hand does not move again: the LOST rows record the
   * loss and which Batch it belongs to (the movement `note` carries the units). Units are spread over the line's Sale Batches in Sale order, after the units
   * `skip` says are already accounted for (default: units written off on earlier Missing goods of the same line); a line with no Sale movement uses its
   * own Batch. Returns what was written off per Batch.
   */
  async lose(tx: Tx, o: { variantId: string; orderId: string; orderItemId: string; fallbackBatchId?: string | null; quantity: number; referenceId: string; note?: string | null; actorId?: string | null; skip?: number }) {
    const [inv] = await this.lock(tx, [o.variantId]);
    if (!inv?.trackInventory) return [];
    const batches = await this.soldFrom(tx, o.variantId, o.orderId, o.fallbackBatchId, o.quantity);
    if (!batches.length) return [];
    const skip = o.skip ?? (await tx.missingGoods.aggregate({ where: { orderItemId: o.orderItemId }, _sum: { quantity: true } }))._sum.quantity ?? 0;
    const lost = spread(batches, skip, o.quantity);
    for (const l of lost) await this.post(tx, o.variantId, l.batchId, 0, { kind: 'LOST', referenceType: 'missing-goods', referenceId: o.referenceId, note: `${o.note ? `${o.note}. ` : ''}Lost ${l.quantity}`, actorId: o.actorId });
    return lost;
  }

  /** The Batches an order's units of a variant were sold from, in Sale order, with the units the order still holds of each: [batchId, units]. A line with no Sale movement falls back to its own Batch (all `quantity` units). Call under the variant lock. */
  async soldFrom(tx: Tx, variantId: string, orderId: string, fallbackBatchId?: string | null, quantity = 0): Promise<[string, number][]> {
    const sales = await tx.stockMovement.findMany({ where: { variantId, referenceType: 'order', referenceId: orderId, kind: { in: ['SALE', 'CANCEL'] } }, orderBy: { seq: 'asc' }, select: { batchId: true, quantity: true } });
    const held = new Map<string, number>();
    for (const s of sales) held.set(s.batchId, (held.get(s.batchId) ?? 0) - s.quantity);
    const batches = [...held].filter(([, n]) => n > 0);
    if (!batches.length && fallbackBatchId) batches.push([fallbackBatchId, quantity]);
    return batches;
  }

  /**
   * Gives returned goods Store checked fit back to the Batch(es) they were sold from: RETURN movements that raise on-hand (refused goods left on-hand at
   * the Sale and were never given back). `parts` come from `spread`. A variant that is not tracked takes nothing.
   */
  async restock(tx: Tx, o: { variantId: string; parts: { batchId: string; quantity: number }[]; referenceId: string; note?: string | null; actorId?: string | null }) {
    const [inv] = await this.lock(tx, [o.variantId]);
    if (!inv?.trackInventory) return;
    for (const p of o.parts) await this.post(tx, o.variantId, p.batchId, p.quantity, { kind: 'RETURN', referenceType: 'return', referenceId: o.referenceId, note: o.note, actorId: o.actorId });
  }

  /**
   * Records Unfit stock leaving the Unfit list (written off through an Adjustment, or sent back to its Supplier) on the Batch it belongs to. Quantity 0:
   * Unfit stock was never in on-hand, so the ledger shows the event and the Batch without moving the count (the movement `note` carries the units).
   */
  async settleUnfit(tx: Tx, o: { variantId: string; batchId: string; kind: 'ADJUSTMENT' | 'SUPPLIER_RETURN'; referenceType: string; referenceId: string; note?: string | null; actorId?: string | null }) {
    await this.lock(tx, [o.variantId]);
    await this.post(tx, o.variantId, o.batchId, 0, o);
  }

  /** The only writer of Batch, on-hand and movement rows. The Batch update is conditional, so it can never go below zero even on a stale read. */
  private async post(tx: Tx, variantId: string, batchId: string, quantity: number, m: Ref & { kind: StockMovementKind }) {
    const hit = await tx.stockBatch.updateMany({ where: { id: batchId, quantity: { gte: -quantity } }, data: { quantity: { increment: quantity } } });
    if (!hit.count) throw new ConflictException('Not enough stock');
    const set = await tx.$executeRaw(Prisma.sql`UPDATE "Inventory" SET "quantity" = "quantity" + ${quantity}, "stockStatus" = (CASE WHEN "quantity" + ${quantity} > 0 OR NOT "trackInventory" THEN 'IN_STOCK' WHEN "allowBackorder" THEN 'ON_BACKORDER' ELSE 'OUT_OF_STOCK' END)::"StockStatus", "updatedAt" = now() WHERE "variantId" = ${variantId}`);
    if (!set) throw new NotFoundException('This variant has no stock record');
    await tx.stockMovement.create({ data: { variantId, batchId, kind: m.kind, quantity, referenceType: m.referenceType ?? null, referenceId: m.referenceId ?? null, note: m.note ?? null, actorId: m.actorId ?? null } });
  }

  /** Variants at or below their alert level (the Inventory alert level, or 5 when none is set): tracked, active, on a live Product. Without a limit it is every one of them. */
  lowStock(limit?: number) {
    return this.db.$queryRaw<{ variantId: string; sku: string | null; productId: string; name: string; quantity: number; threshold: number }[]>(Prisma.sql`SELECT v.id AS "variantId", v.sku, p.id AS "productId", p.name, i.quantity, coalesce(i."lowStockThreshold", 5) AS threshold FROM "Inventory" i JOIN "ProductVariant" v ON v.id = i."variantId" AND v."isActive" JOIN "Product" p ON p.id = v."productId" AND p."deletedAt" IS NULL AND p.status = 'ACTIVE' WHERE i."trackInventory" AND i.quantity <= coalesce(i."lowStockThreshold", 5) ORDER BY i.quantity, p.name, v.id ${limit ? Prisma.sql`LIMIT ${limit}` : Prisma.empty}`);
  }

  /** Every movement of a variant, oldest first, each with the balance after it; the last balance is the on-hand total. */
  async card(variantId: string, showCost: boolean) {
    const variant = await this.db.productVariant.findUnique({ where: { id: variantId }, select: { id: true, sku: true, name: true, product: { select: { id: true, name: true, brand: { select: { id: true, name: true } } } }, inventory: { select: { quantity: true } }, stockBatches: { orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }], select: { id: true, code: true, expiresAt: true, unitCost: showCost, quantity: true, receivedAt: true, supplier: { select: { id: true, name: true } }, purchaseLine: { select: { quantity: true, damagedQuantity: true, purchase: { select: { id: true, number: true, invoiceNo: true, purchasedAt: true } } } } } } } });
    if (!variant) throw new NotFoundException('Variant not found');
    const rows = await this.db.stockMovement.findMany({ where: { variantId }, orderBy: { seq: 'asc' }, include: { batch: { select: { code: true, expiresAt: true } }, actor: { select: { name: true } } } });
    const orders = await this.db.order.findMany({ where: { id: { in: rows.filter((r) => r.referenceType === 'order' && r.referenceId).map((r) => r.referenceId!) } }, select: { id: true, number: true } });
    const numbers = new Map(orders.map((o) => [o.id, o.number]));
    let balance = 0;
    const movements = rows.map((r) => ({ id: r.id, at: r.createdAt, kind: r.kind, quantity: r.quantity, balance: (balance += r.quantity), batchId: r.batchId, batchCode: r.batch.code, expiresAt: r.batch.expiresAt, referenceType: r.referenceType, referenceId: r.referenceId, orderNumber: r.referenceType === 'order' && r.referenceId ? (numbers.get(r.referenceId) ?? null) : null, note: r.note, actorName: r.actor?.name ?? null }));
    const batches = variant.stockBatches.map(({ purchaseLine, ...b }) => ({
      ...b,
      purchasedQty: purchaseLine ? purchaseLine.quantity - purchaseLine.damagedQuantity : null,
      purchase: purchaseLine ? { id: purchaseLine.purchase.id, number: purchaseLine.purchase.number, purchaseNumber: `PU-${purchaseLine.purchase.number}`, invoiceNo: purchaseLine.purchase.invoiceNo, purchasedAt: purchaseLine.purchase.purchasedAt } : null,
    }));
    return { variantId: variant.id, sku: variant.sku, variantName: variant.name, productId: variant.product.id, productName: variant.product.name, brand: variant.product.brand, onHand: variant.inventory?.quantity ?? 0, batches, movements };
  }

  /**
   * Brand-wise inventory directory with every variant's StockBatches and linked Purchase records (`PU-{number}`, invoice no., supplier, purchased vs remaining qty, expiry).
   * Cost and stock value fields are included only when `showCost` is true (`PRODUCT_COST`).
   */
  async inventory(q: {
    q?: string;
    brandId?: string;
    categoryId?: string;
    stock?: 'all' | 'in' | 'low' | 'out';
    batch?: 'all' | 'active' | 'purchased' | 'expiring';
    /** Bangladesh days, both included: variants with a Batch that came in then (the purchase date, or for other stock the day it was entered). */
    from?: string;
    to?: string;
    sort?: 'brand_asc' | 'brand_desc' | 'name_asc' | 'name_desc' | 'stock_desc' | 'stock_asc' | 'expiry_asc' | 'recent_purchase';
    page: number;
    perPage: number;
  }, showCost: boolean, paginate = true) {
    const cat = q.categoryId ? await this.db.category.findUnique({ where: { id: q.categoryId }, select: { path: true } }) : null;
    const term = q.q?.trim() || '';
    const puMatch = /^#?PU-?(\d+)$/i.exec(term);
    const puNum = puMatch ? Number(puMatch[1]) : (/^\d+$/.test(term) && term.length <= 9 ? Number(term) : null);

    const baseProductWhere: Prisma.ProductWhereInput = {
      deletedAt: null,
      ...(q.categoryId ? { categories: { some: { category: cat ? { OR: [{ path: cat.path }, { path: { startsWith: `${cat.path}/` } }] } : { id: q.categoryId } } } } : {}),
    };

    const where: Prisma.ProductVariantWhereInput = {
      isActive: true,
      product: {
        ...baseProductWhere,
        ...(q.brandId === '__none__' ? { brandId: null } : q.brandId ? { brandId: q.brandId } : {}),
      },
      ...(term ? {
        OR: [
          { sku: { contains: term, mode: 'insensitive' } },
          { name: { contains: term, mode: 'insensitive' } },
          { product: { name: { contains: term, mode: 'insensitive' } } },
          { product: { brand: { name: { contains: term, mode: 'insensitive' } } } },
          { stockBatches: { some: { code: { contains: term, mode: 'insensitive' } } } },
          { stockBatches: { some: { supplier: { name: { contains: term, mode: 'insensitive' } } } } },
          { stockBatches: { some: { purchaseLine: { purchase: { invoiceNo: { contains: term, mode: 'insensitive' } } } } } },
          ...(puNum && puNum > 0 && puNum < 2_147_483_647 ? [{ stockBatches: { some: { purchaseLine: { purchase: { number: puNum } } } } }] : []),
        ],
      } : {}),
    };

    const rows = await this.db.productVariant.findMany({
      where,
      select: {
        id: true,
        sku: true,
        name: true,
        regularPrice: true,
        salePrice: true,
        saleStartsAt: true,
        saleEndsAt: true,
        image: { select: { url: true } },
        product: {
          select: {
            id: true,
            name: true,
            status: true,
            brand: { select: { id: true, name: true } },
            images: { take: 1, orderBy: { position: 'asc' }, select: { url: true } },
            categories: { orderBy: [{ isPrimary: 'desc' }], take: 1, select: { category: { select: { name: true } } } },
          },
        },
        inventory: { select: { quantity: true, trackInventory: true, lowStockThreshold: true } },
        stockBatches: {
          orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            code: true,
            quantity: true,
            expiresAt: true,
            receivedAt: true,
            unitCost: true,
            supplierId: true,
            supplier: { select: { id: true, name: true } },
            purchaseLine: {
              select: {
                quantity: true, damagedQuantity: true,
                purchase: { select: { id: true, number: true, invoiceNo: true, purchasedAt: true } },
              },
            },
          },
        },
      },
    });

    const expiringCutoff = new Date(Date.now() + 90 * 86_400_000);
    const mapped = rows.map((v) => {
      const onHand = v.inventory?.quantity ?? 0;
      const trackInventory = v.inventory?.trackInventory ?? true;
      const threshold = v.inventory?.lowStockThreshold ?? 5;
      const stockState: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'UNTRACKED' = !trackInventory ? 'UNTRACKED' : onHand <= 0 ? 'OUT_OF_STOCK' : onHand <= threshold ? 'LOW_STOCK' : 'IN_STOCK';

      // Put active batches (quantity > 0) first in FEFO order, then depleted batches most-recent first.
      const active = v.stockBatches.filter((b) => b.quantity > 0);
      const empty = v.stockBatches.filter((b) => b.quantity <= 0).sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
      const ordered = [...active, ...empty];

      let valueMinor = 0;
      const batches = ordered.map((b) => {
        const costMinor = toMinor(b.unitCost.toFixed(2));
        if (b.quantity > 0) valueMinor += b.quantity * costMinor;
        const p = b.purchaseLine?.purchase;
        const source: 'PURCHASE' | 'OPENING' | 'OTHER' = p ? 'PURCHASE' : b.supplierId === OPENING_SUPPLIER_ID || b.code === 'OPENING' ? 'OPENING' : 'OTHER';
        return {
          id: b.id,
          code: b.code,
          quantity: b.quantity,
          purchasedQty: b.purchaseLine ? b.purchaseLine.quantity - b.purchaseLine.damagedQuantity : null,
          expiresAt: b.expiresAt ? b.expiresAt.toISOString().slice(0, 10) : null,
          receivedAt: b.receivedAt.toISOString(),
          unitCost: showCost ? b.unitCost.toFixed(2) : null,
          value: showCost ? fromMinor(b.quantity * costMinor) : null,
          source,
          supplier: b.supplier ? { id: b.supplier.id, name: b.supplier.name } : null,
          purchase: p ? { id: p.id, number: p.number, purchaseNumber: `PU-${p.number}`, invoiceNo: p.invoiceNo, purchasedAt: p.purchasedAt.toISOString().slice(0, 10) } : null,
        };
      });

      const nextExpiry = active.find((b) => b.expiresAt)?.expiresAt ?? null;
      const latestPurchaseAt = v.stockBatches.reduce<number>((max, b) => {
        const t = b.purchaseLine?.purchase.purchasedAt.getTime() ?? 0;
        return t > max ? t : max;
      }, 0);

      // The plain average of what each Purchase that reached stock paid per unit, whatever its quantity; sold-out Batches count too.
      // A Purchase split over Batches at one price counts once. Opening stock entered without a cost says nothing about the price.
      const paid = new Map<string, number>();
      for (const b of v.stockBatches) {
        const cost = toMinor(b.unitCost.toFixed(2));
        if (b.purchaseLine && (cost > 0 || b.supplierId !== OPENING_SUPPLIER_ID)) paid.set(`${b.purchaseLine.purchase.id}:${cost}`, cost);
      }
      const averagePrice = showCost && paid.size ? fromMinor(Math.round([...paid.values()].reduce((n, c) => n + c, 0) / paid.size)) : null;

      const { price } = currentPrice(v);

      return {
        variantId: v.id,
        productId: v.product.id,
        productName: v.product.name,
        variantName: v.name,
        sku: v.sku,
        imageUrl: (v.image ?? v.product.images[0])?.url ?? null,
        productStatus: v.product.status,
        brand: v.product.brand,
        categoryName: v.product.categories[0]?.category.name ?? null,
        regularPrice: v.regularPrice.toFixed(2),
        salePrice: v.salePrice?.toFixed(2) ?? null,
        saleStartsAt: v.saleStartsAt,
        saleEndsAt: v.saleEndsAt,
        /** What a Customer pays now: the sale price while the sale runs, else the regular price. */
        sellingPrice: fromMinor(price),
        onHand,
        lowStockThreshold: threshold,
        trackInventory,
        stockState,
        stockValueMinor: valueMinor,
        stockValue: showCost ? fromMinor(valueMinor) : null,
        averagePrice,
        /** Percent of the selling price left after the average price; below zero is a loss. */
        marginRatio: averagePrice === null ? null : marginOf(price - toMinor(averagePrice), price),
        nextExpiry: nextExpiry ? nextExpiry.toISOString().slice(0, 10) : null,
        nextExpiryMs: nextExpiry ? nextExpiry.getTime() : Number.POSITIVE_INFINITY,
        latestPurchaseMs: latestPurchaseAt,
        activeBatchCount: active.length,
        totalBatchCount: batches.length,
        hasPurchasedBatch: batches.some((b) => b.source === 'PURCHASE'),
        hasExpiringActive: active.some((b) => b.expiresAt && b.expiresAt <= expiringCutoff),
        batches,
      };
    });

    const stockFilter = q.stock ?? 'all';
    const batchFilter = q.batch ?? 'all';
    const filtered = mapped.filter((item) => {
      if (stockFilter === 'in' && item.stockState !== 'IN_STOCK') return false;
      if (stockFilter === 'low' && item.stockState !== 'LOW_STOCK') return false;
      if (stockFilter === 'out' && item.stockState !== 'OUT_OF_STOCK') return false;
      if (batchFilter === 'active' && item.activeBatchCount === 0) return false;
      if (batchFilter === 'purchased' && !item.hasPurchasedBatch) return false;
      if (batchFilter === 'expiring' && !item.hasExpiringActive) return false;
      if ((q.from || q.to) && !item.batches.some((b) => { const on = b.purchase?.purchasedAt ?? dhakaDay(b.receivedAt); return (!q.from || on >= q.from) && (!q.to || on <= q.to); })) return false;
      return true;
    });

    const brandCmp = (a: (typeof filtered)[number], b: (typeof filtered)[number], dir: 1 | -1) => {
      const an = a.brand?.name; const bn = b.brand?.name;
      if (!an && !bn) return 0;
      if (!an) return 1; // "No brand" always goes last
      if (!bn) return -1;
      return an.localeCompare(bn, undefined, { sensitivity: 'base' }) * dir;
    };
    const nameCmp = (a: (typeof filtered)[number], b: (typeof filtered)[number]) =>
      a.productName.localeCompare(b.productName, undefined, { sensitivity: 'base' }) ||
      (a.variantName ?? '').localeCompare(b.variantName ?? '', undefined, { sensitivity: 'base' }) ||
      a.variantId.localeCompare(b.variantId);

    const sort = q.sort ?? 'brand_asc';
    filtered.sort((a, b) => {
      switch (sort) {
        case 'brand_desc': return brandCmp(a, b, -1) || nameCmp(a, b);
        case 'name_asc': return nameCmp(a, b);
        case 'name_desc': return -nameCmp(a, b);
        case 'stock_desc': return (b.onHand - a.onHand) || brandCmp(a, b, 1) || nameCmp(a, b);
        case 'stock_asc': return (a.onHand - b.onHand) || brandCmp(a, b, 1) || nameCmp(a, b);
        case 'expiry_asc': return (a.nextExpiryMs - b.nextExpiryMs) || brandCmp(a, b, 1) || nameCmp(a, b);
        case 'recent_purchase': return (b.latestPurchaseMs - a.latestPurchaseMs) || brandCmp(a, b, 1) || nameCmp(a, b);
        case 'brand_asc':
        default: return brandCmp(a, b, 1) || nameCmp(a, b);
      }
    });

    // Summary & Brand breakdown over the filtered result set.
    let inStockCount = 0; let lowStockCount = 0; let outOfStockCount = 0; let totalUnits = 0; let activeBatches = 0; let totalValueMinor = 0;
    const brandMap = new Map<string, { id: string; name: string; variantCount: number; totalUnits: number; valueMinor: number }>();
    for (const x of filtered) {
      if (x.stockState === 'IN_STOCK') inStockCount++;
      else if (x.stockState === 'LOW_STOCK') lowStockCount++;
      else if (x.stockState === 'OUT_OF_STOCK') outOfStockCount++;
      totalUnits += x.onHand;
      activeBatches += x.activeBatchCount;
      totalValueMinor += x.stockValueMinor;
      const key = x.brand?.id ?? '__none__';
      const entry = brandMap.get(key) ?? { id: key, name: x.brand?.name ?? 'No brand', variantCount: 0, totalUnits: 0, valueMinor: 0 };
      entry.variantCount++;
      entry.totalUnits += x.onHand;
      entry.valueMinor += x.stockValueMinor;
      brandMap.set(key, entry);
    }
    const brands = [...brandMap.values()]
      .sort((a, b) => (a.id === '__none__' ? 1 : b.id === '__none__' ? -1 : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })))
      .map(({ valueMinor, ...b }) => ({ ...b, stockValue: showCost ? fromMinor(valueMinor) : null }));

    const total = filtered.length;
    const slice = paginate ? filtered.slice((q.page - 1) * q.perPage, q.page * q.perPage) : filtered;
    const items = slice.map(({ stockValueMinor: _m, nextExpiryMs: _e, latestPurchaseMs: _l, hasPurchasedBatch: _p, hasExpiringActive: _x, ...rest }) => rest);

    return {
      items,
      total,
      page: paginate ? q.page : 1,
      perPage: paginate ? q.perPage : Math.max(total, 1),
      totalPages: paginate ? Math.ceil(total / q.perPage) : 1,
      summary: {
        variants: total,
        inStockCount,
        lowStockCount,
        outOfStockCount,
        totalUnits,
        activeBatches,
        totalValue: showCost ? fromMinor(totalValueMinor) : null,
      },
      brands,
    };
  }

  /** What the stock on hand cost, by Brand: quantity times Batch unit cost. */
  async valueByBrand() {
    const rows = await this.db.$queryRaw<{ brandId: string; value: Prisma.Decimal }[]>(Prisma.sql`SELECT p."brandId", sum(b."quantity" * b."unitCost") AS value FROM "StockBatch" b JOIN "ProductVariant" v ON v.id = b."variantId" JOIN "Product" p ON p.id = v."productId" WHERE p."brandId" IS NOT NULL AND p."deletedAt" IS NULL GROUP BY p."brandId"`);
    return new Map(rows.map((r) => [r.brandId, new Prisma.Decimal(r.value).toFixed(2)]));
  }
}
