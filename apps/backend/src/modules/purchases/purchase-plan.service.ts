import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PURCHASE_OPEN_STATUSES, type PurchasePlanLineInput, type PurchasePlanLinePatch } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { StockService } from '../stock/stock.service.js';

const OPEN_REQUEST = ['NEW', 'IN_PROGRESS'] as const;
/** Bought, but not in stock until it is approved. */
const ON_THE_WAY = { status: { in: [...PURCHASE_OPEN_STATUSES] } } satisfies Prisma.PurchaseWhereInput;
const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });

/** Enough to reach twice the alert level, and at least one. A Product request line is suggested as 1. */
export const suggestedQuantity = (onHand: number, alertLevel: number) => Math.max(1, 2 * alertLevel - onHand);

const include = {
  variant: { select: { id: true, sku: true, name: true, product: { select: { id: true, name: true } }, inventory: { select: { quantity: true, lowStockThreshold: true } } } },
  productRequest: { select: { id: true, productName: true, brandName: true, referenceUrl: true, imageUrl: true, status: true } },
} satisfies Prisma.PurchasePlanLineInclude;
type Line = Prisma.PurchasePlanLineGetPayload<{ include: typeof include }>;

/**
 * The Purchase plan: what Store should buy next. Lines are listed automatically for every variant at or below its alert level
 * and every open Product request, and added by hand; Store edits the quantity and note, or removes a line. A Purchase that carries
 * plan lines marks them done when its invoice is saved (`claim`), moves the Product requests behind them on when it is approved (`settle`), and puts
 * the lines back when it is cancelled (`release`). In between, its units count as on the way, so the plan does not ask to buy them twice.
 */
@Injectable()
export class PurchasePlanService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService) {}

  /** The open lines, after bringing the automatic ones up to date. */
  async list() {
    const incoming = await this.refresh();
    const rows = await this.db.purchasePlanLine.findMany({ where: { status: 'OPEN' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include });
    return { lines: rows.map((l) => this.view(l, l.variantId ? incoming.get(l.variantId) : 0)) };
  }

  /**
   * Lists what is low or requested and not yet on the plan, and drops automatic lines whose reason is gone (restocked or bought, or the request closed).
   * A line Store removed stays removed while its reason lasts, so it does not come back at the next refresh; once the reason is gone it is forgotten.
   * Open lines are never listed twice: a partial unique index backs the check, and a concurrent refresh just skips the duplicate.
   */
  private async refresh() {
    const [short, sums, requests, lines] = await Promise.all([
      this.stock.lowStock(),
      this.db.purchaseLine.groupBy({ by: ['variantId'], where: { purchase: ON_THE_WAY }, _sum: { quantity: true } }),
      this.db.productRequest.findMany({ where: { status: { in: [...OPEN_REQUEST] }, planLines: { none: { status: 'DONE', purchase: ON_THE_WAY } } }, select: { id: true } }),
      this.db.purchasePlanLine.findMany({ where: { OR: [{ status: 'OPEN' }, { status: 'REMOVED', source: 'AUTO' }] }, select: { id: true, variantId: true, productRequestId: true, source: true } }),
    ]);
    const incoming = new Map(sums.map((x) => [x.variantId, x._sum.quantity ?? 0]));
    const low = short.map((x) => ({ ...x, quantity: x.quantity + (incoming.get(x.variantId) ?? 0) })).filter((x) => x.quantity <= x.threshold);
    const lowIds = new Set(low.map((x) => x.variantId));
    const openIds = new Set(requests.map((r) => r.id));
    const stale = lines.filter((l) => l.source === 'AUTO' && (l.productRequestId ? !openIds.has(l.productRequestId) : l.variantId ? !lowIds.has(l.variantId) : false)).map((l) => l.id);
    // A line behind a Product request is counted by its request, whatever variant Store chose for it.
    const haveVariant = new Set(lines.filter((l) => l.variantId && !l.productRequestId).map((l) => l.variantId));
    const haveRequest = new Set(lines.filter((l) => l.productRequestId).map((l) => l.productRequestId));
    const add = [
      ...low.filter((x) => !haveVariant.has(x.variantId)).map((x) => ({ variantId: x.variantId, quantity: suggestedQuantity(x.quantity, x.threshold), source: 'AUTO' as const })),
      ...requests.filter((r) => !haveRequest.has(r.id)).map((r) => ({ productRequestId: r.id, quantity: 1, source: 'AUTO' as const })),
    ];
    if (stale.length) await this.db.purchasePlanLine.deleteMany({ where: { id: { in: stale }, status: { in: ['OPEN', 'REMOVED'] } } });
    if (add.length) await this.db.purchasePlanLine.createMany({ data: add, skipDuplicates: true });
    return incoming;
  }

  /** `incoming`: units of the variant on Purchases that are not approved yet. */
  private view(l: Line, incoming = 0) {
    const v = l.variant;
    const name = v ? (v.name ? `${v.product.name} – ${v.name}` : v.product.name) : null;
    const onHand = v?.inventory?.quantity ?? 0;
    const alertLevel = v?.inventory?.lowStockThreshold ?? 5;
    return {
      id: l.id, source: l.source, quantity: l.quantity, note: l.note, label: l.label, createdAt: l.createdAt,
      title: name ?? l.productRequest?.productName ?? l.label ?? '',
      variant: v && { id: v.id, sku: v.sku, productId: v.product.id, name, onHand, incoming, alertLevel, suggested: suggestedQuantity(onHand + incoming, alertLevel) },
      request: l.productRequest,
    };
  }

  async add(b: PurchasePlanLineInput, actorId: string) {
    if (b.variantId && !(await this.db.productVariant.findFirst({ where: { id: b.variantId, product: { deletedAt: null } }, select: { id: true } }))) throw fieldError('variantId', 'This product no longer exists');
    try {
      const l = await this.db.purchasePlanLine.create({ data: { variantId: b.variantId || null, label: b.variantId ? null : b.label || null, quantity: b.quantity, note: b.note || null, source: 'MANUAL', createdById: actorId }, include });
      return this.view(l);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('That product is already on the plan');
      throw e;
    }
  }

  async update(id: string, b: PurchasePlanLinePatch) {
    const l = await this.db.purchasePlanLine.findUnique({ where: { id } });
    if (!l) throw new NotFoundException();
    if (l.status !== 'OPEN') throw new ConflictException('This line is no longer on the plan');
    const variantId = b.variantId ?? l.variantId;
    // A line that is already a product keeps it; only a request or free-text line is given the variant it will be bought as.
    if (b.variantId && l.variantId && !l.productRequestId && b.variantId !== l.variantId) throw fieldError('variantId', 'This line already names its product');
    if (b.variantId && b.variantId !== l.variantId && !(await this.db.productVariant.findFirst({ where: { id: b.variantId, product: { deletedAt: null } }, select: { id: true } }))) throw fieldError('variantId', 'This product no longer exists');
    const label = variantId ? null : b.label === undefined ? l.label : b.label || null;
    if (!variantId && !l.productRequestId && !label) throw fieldError('label', 'Type a name');
    try {
      const hit = await this.db.purchasePlanLine.updateMany({ where: { id, status: 'OPEN' }, data: { quantity: b.quantity, note: b.note === undefined ? undefined : b.note || null, label: l.productRequestId ? undefined : label, variantId } });
      if (!hit.count) throw new ConflictException('This line is no longer on the plan');
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('That product is already on the plan');
      throw e;
    }
    return this.view(await this.db.purchasePlanLine.findUniqueOrThrow({ where: { id }, include }));
  }

  async remove(id: string) {
    const hit = await this.db.purchasePlanLine.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'REMOVED' } });
    if (hit.count) return;
    throw (await this.db.purchasePlanLine.count({ where: { id } })) ? new ConflictException('This line is no longer on the plan') : new NotFoundException();
  }

  /** Called while a Purchase's invoice is saved: the plan lines it buys become done. A line bought or removed in the meantime fails the whole save. */
  async claim(tx: Tx, ids: string[], purchase: { id: string; variantIds: string[] }) {
    const lineIds = [...new Set(ids)];
    const done = await tx.purchasePlanLine.updateMany({ where: { id: { in: lineIds }, status: 'OPEN', variantId: { in: purchase.variantIds } }, data: { status: 'DONE', purchaseId: purchase.id } });
    if (done.count !== lineIds.length) throw fieldError('planLineIds', 'A plan line was bought, removed or does not match the invoice. Reload the plan and try again.');
  }

  /** Called while a Purchase is cancelled: its lines are to buy again. One that was listed anew in the meantime is dropped instead, so nothing is on the plan twice. */
  async release(tx: Tx, purchaseId: string) {
    const lines = await tx.purchasePlanLine.findMany({ where: { purchaseId, status: 'DONE' }, select: { id: true, variantId: true, productRequestId: true } });
    for (const l of lines) {
      const same = l.productRequestId ? { productRequestId: l.productRequestId } : { variantId: l.variantId, productRequestId: null };
      if (await tx.purchasePlanLine.count({ where: { status: 'OPEN', ...same } })) await tx.purchasePlanLine.delete({ where: { id: l.id } });
      else await tx.purchasePlanLine.update({ where: { id: l.id }, data: { status: 'OPEN', purchaseId: null } });
    }
  }

  /** Called while a Purchase is approved: each Product request it was bought for that is still New or In progress moves to Resolved with a note naming the Purchase. */
  async settle(tx: Tx, purchase: { id: string; label: string }, actorId: string) {
    const linked = await tx.purchasePlanLine.findMany({ where: { purchaseId: purchase.id, productRequestId: { not: null } }, select: { productRequestId: true } });
    const open = await tx.productRequest.findMany({ where: { id: { in: linked.map((l) => l.productRequestId!) }, status: { in: [...OPEN_REQUEST] } }, select: { id: true, status: true } });
    for (const r of open) {
      // The status guard skips a request someone else moved a moment ago.
      if (!(await tx.productRequest.updateMany({ where: { id: r.id, status: r.status }, data: { status: 'RESOLVED' } })).count) continue;
      const note = `Bought in ${purchase.label}`;
      await tx.productRequestStatusChange.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: 'RESOLVED', note, actorId } });
      await tx.auditLog.create({ data: { actorId, action: 'request.status', entityType: 'ProductRequest', entityId: r.id, after: { from: r.status, to: 'RESOLVED', note } } });
    }
  }
}
