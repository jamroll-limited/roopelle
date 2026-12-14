import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type StockMovementKind } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';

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

  /**
   * Gives back what an order took, to the Batches it came from (backordered quantity was never taken, so it is not
   * given back). An order placed before the ledger existed has no sale movements and predates the variant's opening
   * Batch: its stock goes back to that Batch.
   */
  async restore(tx: Tx, o: { variantId: string; orderId: string; placedAt: Date; quantity: number; actorId?: string | null }) {
    const [inv] = await this.lock(tx, [o.variantId]);
    if (!inv?.trackInventory) return;
    const m = { referenceType: 'order', referenceId: o.orderId, actorId: o.actorId, kind: 'CANCEL' as const };
    const net = await tx.stockMovement.groupBy({ by: ['batchId'], where: { variantId: o.variantId, referenceType: 'order', referenceId: o.orderId, kind: { in: ['SALE', 'CANCEL'] } }, _sum: { quantity: true } });
    if (net.length) {
      for (const n of net) if ((n._sum.quantity ?? 0) < 0) await this.post(tx, o.variantId, n.batchId, -(n._sum.quantity ?? 0), m);
      return;
    }
    const opening = await tx.stockBatch.findFirst({ where: { variantId: o.variantId, code: 'OPENING', receivedAt: { gt: o.placedAt } }, orderBy: { receivedAt: 'asc' } });
    if (opening) await this.post(tx, o.variantId, opening.id, o.quantity, m);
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
  async card(variantId: string) {
    const variant = await this.db.productVariant.findUnique({ where: { id: variantId }, select: { id: true, sku: true, name: true, product: { select: { id: true, name: true } }, inventory: { select: { quantity: true } }, stockBatches: { orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }], select: { id: true, code: true, expiresAt: true, unitCost: true, quantity: true, receivedAt: true, supplier: { select: { name: true } } } } } });
    if (!variant) throw new NotFoundException('Variant not found');
    const rows = await this.db.stockMovement.findMany({ where: { variantId }, orderBy: { seq: 'asc' }, include: { batch: { select: { code: true, expiresAt: true } }, actor: { select: { name: true } } } });
    const orders = await this.db.order.findMany({ where: { id: { in: rows.filter((r) => r.referenceType === 'order' && r.referenceId).map((r) => r.referenceId!) } }, select: { id: true, number: true } });
    const numbers = new Map(orders.map((o) => [o.id, o.number]));
    let balance = 0;
    const movements = rows.map((r) => ({ id: r.id, at: r.createdAt, kind: r.kind, quantity: r.quantity, balance: (balance += r.quantity), batchId: r.batchId, batchCode: r.batch.code, expiresAt: r.batch.expiresAt, referenceType: r.referenceType, referenceId: r.referenceId, orderNumber: r.referenceType === 'order' && r.referenceId ? (numbers.get(r.referenceId) ?? null) : null, note: r.note, actorName: r.actor?.name ?? null }));
    return { variantId: variant.id, sku: variant.sku, variantName: variant.name, productId: variant.product.id, productName: variant.product.name, onHand: variant.inventory?.quantity ?? 0, batches: variant.stockBatches, movements };
  }

  /** What the stock on hand cost, by Brand: quantity times Batch unit cost. */
  async valueByBrand() {
    const rows = await this.db.$queryRaw<{ brandId: string; value: Prisma.Decimal }[]>(Prisma.sql`SELECT p."brandId", sum(b."quantity" * b."unitCost") AS value FROM "StockBatch" b JOIN "ProductVariant" v ON v.id = b."variantId" JOIN "Product" p ON p.id = v."productId" WHERE p."brandId" IS NOT NULL AND p."deletedAt" IS NULL GROUP BY p."brandId"`);
    return new Map(rows.map((r) => [r.brandId, new Prisma.Decimal(r.value).toFixed(2)]));
  }
}
