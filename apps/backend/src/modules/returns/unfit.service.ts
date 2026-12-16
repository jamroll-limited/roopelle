import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type SupplierReturnDTO, type SupplierReturnInput, type UnfitItemDTO, type UnfitWriteOffInput } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { AdjustmentsService } from '../stock/adjustments.service.js';
import { StockService } from '../stock/stock.service.js';
import { orderNumber } from '../orders/orders.service.js';

const include = {
  variant: { select: { sku: true, name: true, product: { select: { id: true, name: true } } } },
  batch: { select: { code: true, expiresAt: true, unitCost: true, supplier: { select: { id: true, name: true, isSystem: true } } } },
  order: { select: { number: true } },
} satisfies Prisma.UnfitItemInclude;

/** The Unfit list: returned stock Store judged unfit to sell, per Batch, until it is written off (an Adjustment, ticket 19) or sent back to its Supplier. */
@Injectable()
export class UnfitService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService, private readonly adjustments: AdjustmentsService, private readonly audit: AuditService) {}

  /** Items with units left. `pending` is held by write-offs waiting for approval; cost is sent only to people who may see it. */
  async list(showCost: boolean): Promise<UnfitItemDTO[]> {
    const rows = await this.db.unfitItem.findMany({ where: { remaining: { gt: 0 } }, include, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const pending = await this.db.adjustment.groupBy({ by: ['unfitItemId'], where: { status: 'PENDING', unfitItemId: { in: rows.map((r) => r.id) } }, _sum: { quantity: true } });
    return rows.map((u) => {
      const held = -(pending.find((p) => p.unfitItemId === u.id)?._sum.quantity ?? 0);
      const s = u.batch.supplier;
      return {
        id: u.id, productId: u.variant.product.id, productName: u.variant.product.name, variantId: u.variantId, variantName: u.variant.name, sku: u.variant.sku, batchId: u.batchId, batchCode: u.batch.code,
        expiresAt: u.batch.expiresAt?.toISOString().slice(0, 10) ?? null, orderId: u.orderId, orderNumber: orderNumber(u.order.number), quantity: u.quantity, remaining: u.remaining, pending: held,
        available: u.remaining - held, reason: u.reason, createdAt: u.createdAt.toISOString(), supplier: s && !s.isSystem ? { id: s.id, name: s.name } : null, unitCost: showCost ? u.batch.unitCost.toFixed(2) : null,
      };
    });
  }

  /** A write-off is an Adjustment (minus, with a loss reason, at Batch cost): Store's waits for a Manager, a Manager's applies at once. */
  async writeOff(id: string, b: UnfitWriteOffInput, actor: { id: string; canApprove: boolean }, ip?: string) {
    const u = await this.db.unfitItem.findUnique({ where: { id }, select: { variantId: true, batchId: true } });
    if (!u) throw new NotFoundException('Unfit item not found');
    return this.adjustments.create({ variantId: u.variantId, batchId: u.batchId, quantity: -b.quantity, reason: b.reason, note: b.note, unfitItemId: id }, undefined, actor, ip);
  }

  /** Sends units back to the Supplier that sold the Batch: they leave the Unfit list and the Supplier ledger is credited quantity x Batch unit cost. */
  async supplierReturn(id: string, b: SupplierReturnInput, actorId: string, showCost: boolean, ip?: string): Promise<SupplierReturnDTO> {
    const row = await this.db.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ remaining: number }[]>(Prisma.sql`SELECT remaining FROM "UnfitItem" WHERE id = ${id} FOR UPDATE`);
      if (!locked) throw new NotFoundException('Unfit item not found');
      const u = await tx.unfitItem.findUniqueOrThrow({ where: { id }, include: { variant: { select: { product: { select: { name: true } } } }, batch: { select: { code: true, unitCost: true, supplier: true } } } });
      const s = u.batch.supplier;
      if (!s || s.isSystem) throw new BadRequestException('This Batch has no Supplier to send the goods back to. Write them off instead.');
      const held = -((await tx.adjustment.aggregate({ where: { unfitItemId: id, status: 'PENDING' }, _sum: { quantity: true } }))._sum.quantity ?? 0);
      const free = u.remaining - held;
      if (b.quantity > free) throw new ConflictException(free > 0 ? `Only ${free} ${free === 1 ? 'unit is' : 'units are'} free to send back` : 'Nothing is free to send back on this Unfit item');
      const hit = await tx.unfitItem.updateMany({ where: { id, remaining: { gte: b.quantity } }, data: { remaining: { decrement: b.quantity } } });
      if (!hit.count) throw new ConflictException('Not enough Unfit stock left');
      const amount = fromMinor(toMinor(u.batch.unitCost.toFixed(2)) * b.quantity);
      const r = await tx.supplierReturn.create({ data: { supplierId: s.id, unfitItemId: id, variantId: u.variantId, batchId: u.batchId, quantity: b.quantity, unitCost: u.batch.unitCost, amount, note: b.note ?? null, createdById: actorId } });
      await this.stock.settleUnfit(tx, { variantId: u.variantId, batchId: u.batchId, kind: 'SUPPLIER_RETURN', referenceType: 'supplier-return', referenceId: r.id, note: `Returned to ${s.name}: ${b.quantity}${b.note ? `. ${b.note}` : ''}`, actorId });
      return { r, supplier: s.name, product: u.variant.product.name, batch: u.batch.code };
    }, { timeout: 30_000 });
    await this.audit.log(actorId, 'unfit.supplier-return', 'SupplierReturn', row.r.id, undefined, { unfitItemId: id, supplierId: row.r.supplierId, quantity: row.r.quantity, amount: row.r.amount.toFixed(2) }, ip);
    return { id: row.r.id, supplierId: row.r.supplierId, supplierName: row.supplier, variantId: row.r.variantId, productName: row.product, batchCode: row.batch, quantity: row.r.quantity, ...(showCost && { unitCost: row.r.unitCost.toFixed(2), amount: row.r.amount.toFixed(2) }), note: row.r.note, createdAt: row.r.createdAt.toISOString() };
  }
}
