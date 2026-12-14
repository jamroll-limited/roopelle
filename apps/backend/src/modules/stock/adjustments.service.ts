import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type AdjustmentStatus } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit.service.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { StockService } from './stock.service.js';

export const REASONS_KEY = 'adjustment.reasons';
export type AdjustmentInput = { variantId: string; batchId: string; quantity: number; reason: string; note: string; unfitItemId?: string };
type Actor = { id: string; canApprove: boolean };

const include = { variant: { select: { sku: true, name: true, product: { select: { id: true, name: true } } } }, batch: { select: { id: true, code: true, quantity: true } }, createdBy: { select: { name: true } }, decidedBy: { select: { name: true } } } satisfies Prisma.AdjustmentInclude;
type Row = Prisma.AdjustmentGetPayload<{ include: typeof include }>;
/** `photo` is the file name the admin image route serves; the storage key never leaves the server. */
const view = ({ photoKey, variant, createdBy, decidedBy, ...a }: Row) => ({ ...a, photo: photoKey ? photoKey.split('/').pop()! : null, productId: variant.product.id, productName: variant.product.name, variantName: variant.name, sku: variant.sku, createdByName: createdBy?.name ?? null, decidedByName: decidedBy?.name ?? null });

/**
 * Manual stock changes. A Manager's or Admin's Adjustment is applied at once; Store's waits as PENDING and changes
 * no stock until approved. Applying always goes through StockService.adjust, which checks the Batch under the lock.
 */
@Injectable()
export class AdjustmentsService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService, private readonly storage: StorageService, private readonly audit: AuditService, private readonly aggregates: AggregateService, private readonly redis: RedisService) {}

  /** The reasons in App settings. Edited there, so a missing or malformed value is simply an empty list. */
  async reasons(): Promise<string[]> {
    const s = await this.db.setting.findUnique({ where: { key: REASONS_KEY } });
    return Array.isArray(s?.value) ? s.value.filter((r): r is string => typeof r === 'string') : [];
  }

  async create(b: AdjustmentInput, photo: Buffer | undefined, actor: Actor, ip?: string) {
    if (!(await this.reasons()).includes(b.reason)) throw new BadRequestException('Choose a reason from the list in App settings');
    const batch = await this.db.stockBatch.findFirst({ where: { id: b.batchId, variantId: b.variantId }, include: { variant: { select: { productId: true } } } });
    if (!batch) throw new NotFoundException('Batch not found for this variant');
    if (b.unfitItemId) {
      if (b.quantity >= 0) throw new BadRequestException('A write-off of Unfit stock takes units away');
    } else if (b.quantity < 0 && -b.quantity > batch.quantity) throw new ConflictException(`Batch ${batch.code} has only ${batch.quantity} left`);
    const photoKey = photo ? (await this.storage.putImage(photo, 'adjustments')).storageKey : null;
    try {
      const row = await this.db.$transaction(async (tx) => {
        if (b.unfitItemId) await this.reserveUnfit(tx, b);
        const a = await tx.adjustment.create({ data: { ...b, photoKey, createdById: actor.id, ...(actor.canApprove ? { status: 'APPLIED', decidedById: actor.id, decidedAt: new Date() } : {}) } });
        if (actor.canApprove) await this.post(tx, a, actor.id);
        return a;
      });
      await this.audit.log(actor.id, 'adjustment.create', 'Adjustment', row.id, undefined, row, ip);
      if (actor.canApprove) await this.changed(batch.variant.productId);
      return this.one(row.id);
    } catch (e) {
      if (photoKey) await this.storage.remove(photoKey).catch(() => undefined);
      throw e;
    }
  }

  /** Locks the Unfit item and checks the write-off fits what is left after the write-offs already waiting for approval, so two requests cannot both claim the same units. */
  private async reserveUnfit(tx: Tx, b: AdjustmentInput) {
    const [u] = await tx.$queryRaw<{ remaining: number; variantId: string; batchId: string }[]>(Prisma.sql`SELECT remaining, "variantId", "batchId" FROM "UnfitItem" WHERE id = ${b.unfitItemId} FOR UPDATE`);
    if (!u || u.variantId !== b.variantId || u.batchId !== b.batchId) throw new NotFoundException('Unfit item not found');
    const pending = await tx.adjustment.aggregate({ where: { unfitItemId: b.unfitItemId, status: 'PENDING' }, _sum: { quantity: true } });
    const free = u.remaining + (pending._sum.quantity ?? 0);
    if (-b.quantity > free) throw new ConflictException(free > 0 ? `Only ${free} Unfit ${free === 1 ? 'unit is' : 'units are'} free to write off` : 'Nothing is free to write off on this Unfit item');
  }

  /** Posts the movement and marks the Adjustment applied in one transaction, so a refusal leaves it PENDING. */
  async approve(id: string, actorId: string, ip?: string) {
    const productId = await this.db.$transaction(async (tx) => {
      const won = await tx.adjustment.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'APPLIED', decidedById: actorId, decidedAt: new Date() } });
      if (!won.count) throw await this.notPending(id);
      const a = await tx.adjustment.findUniqueOrThrow({ where: { id }, include: { variant: { select: { productId: true } } } });
      await this.post(tx, a, actorId);
      return a.variant.productId;
    });
    await this.audit.log(actorId, 'adjustment.approve', 'Adjustment', id, { status: 'PENDING' }, { status: 'APPLIED' }, ip);
    await this.changed(productId);
    return this.one(id);
  }

  async decline(id: string, note: string, actorId: string, ip?: string) {
    const lost = !(await this.db.adjustment.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'DECLINED', decidedById: actorId, decidedAt: new Date(), decisionNote: note } })).count;
    if (lost) throw await this.notPending(id);
    await this.audit.log(actorId, 'adjustment.decline', 'Adjustment', id, { status: 'PENDING' }, { status: 'DECLINED', decisionNote: note }, ip);
    return this.one(id);
  }

  async list(q: { q?: string; status?: AdjustmentStatus; variantId?: string; page: number; perPage: number }) {
    const where: Prisma.AdjustmentWhereInput = { ...(q.status && { status: q.status }), ...(q.variantId && { variantId: q.variantId }), ...(q.q && { OR: [{ reason: { contains: q.q, mode: 'insensitive' } }, { note: { contains: q.q, mode: 'insensitive' } }, { variant: { sku: { contains: q.q, mode: 'insensitive' } } }, { variant: { product: { name: { contains: q.q, mode: 'insensitive' } } } }] }) };
    const [total, rows] = await Promise.all([this.db.adjustment.count({ where }), this.db.adjustment.findMany({ where, include, orderBy: [{ createdAt: q.status === 'PENDING' ? 'asc' : 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage })]);
    return { items: rows.map(view), total, page: q.page, perPage: q.perPage, totalPages: Math.max(1, Math.ceil(total / q.perPage)) };
  }

  /** Variants to adjust, found by product name, variant name or SKU. */
  async variants(q: string) {
    const rows = await this.db.productVariant.findMany({ where: { product: { deletedAt: null }, ...(q && { OR: [{ sku: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }, { product: { name: { contains: q, mode: 'insensitive' } } }] }) }, orderBy: [{ product: { name: 'asc' } }, { position: 'asc' }, { id: 'asc' }], take: 20, select: { id: true, sku: true, name: true, product: { select: { name: true } } } });
    return rows.map((v) => ({ id: v.id, label: this.label(v) }));
  }

  /** One variant with its Batches and what each holds now. Cost is not sent: Store may adjust without seeing it. */
  async variant(id: string) {
    const v = await this.db.productVariant.findFirst({ where: { id, product: { deletedAt: null } }, select: { id: true, sku: true, name: true, product: { select: { name: true } }, inventory: { select: { quantity: true } }, stockBatches: { orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }], select: { id: true, code: true, expiresAt: true, quantity: true } } } });
    if (!v) throw new NotFoundException('Variant not found');
    return { id: v.id, label: this.label(v), onHand: v.inventory?.quantity ?? 0, batches: v.stockBatches };
  }

  /**
   * Loss value of applied minus Adjustments (quantity x Batch cost) by month and reason, between two Bangladesh days inclusive. The one definition of
   * Adjustment loss: the monthly report below and Net profit (ticket 28) both read it, by `decidedAt` in Bangladesh time.
   */
  async loss(from: string, to: string) {
    const rows = await this.db.$queryRaw<{ month: string; reason: string; quantity: number; value: string }[]>(Prisma.sql`
      SELECT to_char(date_trunc('month', a."decidedAt" AT TIME ZONE 'Asia/Dhaka'), 'YYYY-MM') AS month, a.reason, sum(-a.quantity)::int AS quantity, round(sum(-a.quantity * b."unitCost"), 2)::text AS value
      FROM "Adjustment" a JOIN "StockBatch" b ON b.id = a."batchId"
      WHERE a.status = 'APPLIED' AND a.quantity < 0 AND (a."decidedAt" AT TIME ZONE 'Asia/Dhaka') >= ${from}::date AND (a."decidedAt" AT TIME ZONE 'Asia/Dhaka') < (${to}::date + 1)
      GROUP BY 1, 2 ORDER BY 1 DESC, 2`);
    return { from, to, rows, totalQuantity: rows.reduce((n, r) => n + r.quantity, 0), totalValue: rows.reduce((n, r) => n.plus(r.value), new Prisma.Decimal(0)).toFixed(2) };
  }

  /** The loss for whole months, `from` and `to` as YYYY-MM. */
  async report(from: string, to: string) {
    const [y, m] = to.split('-').map(Number);
    return { ...(await this.loss(`${from}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10))), from, to };
  }

  async photo(file: string) {
    return this.storage.read(`public/adjustments/${file}`).catch(() => { throw new NotFoundException(); });
  }

  private label(v: { sku: string | null; name: string | null; product: { name: string } }) {
    return `${v.product.name}${v.name ? `, ${v.name}` : ''}${v.sku ? ` (${v.sku})` : ''}`;
  }

  /** An Unfit write-off (`unfitItemId`) takes its units off the Unfit list and records the loss on the Batch with a quantity-0 movement: Unfit stock was never in on-hand. Anything else moves the Batch. */
  private async post(tx: Tx, a: { id: string; variantId: string; batchId: string; quantity: number; reason: string; note: string; unfitItemId?: string | null }, actorId: string) {
    const note = `${a.reason}: ${a.note}`;
    if (!a.unfitItemId) return this.stock.adjust(tx, { variantId: a.variantId, batchId: a.batchId, quantity: a.quantity, referenceId: a.id, note, actorId });
    const hit = await tx.unfitItem.updateMany({ where: { id: a.unfitItemId, remaining: { gte: -a.quantity } }, data: { remaining: { decrement: -a.quantity } } });
    if (!hit.count) throw new ConflictException('Not enough Unfit stock left to write off');
    await this.stock.settleUnfit(tx, { variantId: a.variantId, batchId: a.batchId, kind: 'ADJUSTMENT', referenceType: 'adjustment', referenceId: a.id, note: `${note}. Unfit ${-a.quantity}`, actorId });
  }

  private async one(id: string) {
    return view(await this.db.adjustment.findUniqueOrThrow({ where: { id }, include }));
  }

  private async notPending(id: string) {
    return (await this.db.adjustment.count({ where: { id } })) ? new ConflictException('This adjustment was already applied or declined') : new NotFoundException();
  }

  /** The variant's on-hand moved, so its product's availability and the storefront cache follow. */
  private async changed(productId: string) {
    await this.aggregates.refreshProduct(productId);
    await this.redis.invalidate('products');
  }
}
