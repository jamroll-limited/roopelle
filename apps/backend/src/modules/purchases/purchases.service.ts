import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, PURCHASE_MAX_TOTAL, PURCHASE_OPEN_STATUSES, toMinor, type PurchaseActivityLineDTO, type PurchaseApproveInput, type PurchaseInput, type PurchaseQaInput, type PurchaseReceiveInput, type PurchaseReceiverDTO, type PurchaseStage, type PurchaseStatus } from '@roopelle/shared';
import { Prisma, type PurchaseActivityKind, type PurchaseLine, type Supplier } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { postAccountTx } from '../accounts/post.js';
import { RedisService } from '../../infra/redis.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { StockService } from '../stock/stock.service.js';
import { unpaidPurchases } from './payables.js';

export const purchaseNumber = (n: number) => `PU-${n}`;
const calendar = (day: string) => new Date(`${day}T00:00:00Z`);
export const dhakaDay = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
export const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });

/** Names the invoice of a bulk save that failed, so the form can mark the right field. */
async function inPurchase<T>(i: number, job: () => Promise<T>): Promise<T> {
  try { return await job(); } catch (e) {
    if (!(e instanceof HttpException)) throw e;
    const body = e.getResponse(); const { errors = [] } = (typeof body === 'object' ? body : {}) as { errors?: { path: string; message: string }[] };
    throw new HttpException({ message: `Purchase ${i + 1}: ${e.message}`, errors: errors.map((x) => ({ ...x, path: `purchases.${i}.${x.path}` })) }, e.getStatus());
  }
}

/** What a Purchase is waiting for or why it is closed, for a step that came too late or too early. */
const STANDS: Record<PurchaseStatus, string> = {
  INVOICED: 'is waiting for its products to arrive', RECEIVED: 'is waiting for its quality check',
  QA_PASSED: 'has passed its quality check and waits to go into stock', APPROVED: 'is already in stock', CANCELLED: 'is cancelled',
};
const lineName = (v: { name: string | null; product: { name: string } }) => (v.name ? `${v.product.name} – ${v.name}` : v.product.name);
const withNames = { orderBy: { id: 'asc' }, include: { variant: { select: { name: true, product: { select: { name: true } } } } } } satisfies Prisma.Purchase$linesArgs;

/** The units of a line that passed the check: these go into stock and are paid for. */
const good = (l: { quantity: number; damagedQuantity: number }) => l.quantity - l.damagedQuantity;
const worth = (lines: { quantity: number; damagedQuantity: number; unitCost: Prisma.Decimal }[]) => lines.reduce((n, l) => n + good(l) * toMinor(l.unitCost), 0);

export interface PurchaseFilter { /** APPROVED is both paid and unpaid. */ status?: PurchaseStage | 'APPROVED'; q?: string; supplierId?: string; from?: string; to?: string }
export type ReportBy = 'supplier' | 'product';
export interface ReportFilter { by: ReportBy; from?: string; to?: string; supplierId?: string; productId?: string }

type Ready = Awaited<ReturnType<PurchasesService['prepare']>>;

/**
 * A Supplier's Purchase is an invoice first, then received, checked line by line and put in stock; only `approve` changes stock, cost prices and what is owed. Paying it closes it.
 */
@Injectable()
export class PurchasesService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService, private readonly aggregates: AggregateService, private readonly redis: RedisService) {}

  /**
   * Saves a whole Supplier invoice in one transaction. It is only an invoice: no stock, cost price or debt until `approve`. An invoice of the built-in
   * Opening stock Supplier has nothing to receive or check, so it is approved in the same save. A failing line rolls everything back.
   */
  async create(b: PurchaseInput, actorId: string, showCost: boolean) {
    const [saved] = await this.save([await this.prepare(b)], actorId, (_i, job) => job());
    return this.detail(saved, showCost);
  }

  /** Saves several invoices in one transaction, in the order given: a failure in any of them saves none. */
  async createMany(list: PurchaseInput[], actorId: string, showCost: boolean) {
    const ready: Ready[] = [];
    for (const [i, b] of list.entries()) ready.push(await inPurchase(i, () => this.prepare(b)));
    const saved: Awaited<ReturnType<PurchasesService['detail']>>[] = [];
    for (const id of await this.save(ready, actorId, inPurchase)) saved.push(await this.detail(id, showCost));
    return saved;
  }

  private async save(ready: Ready[], actorId: string, wrap: typeof inPurchase) {
    const opening = ready.filter((r) => r.supplier.isSystem);
    const ids = await this.db.$transaction(async (tx) => {
      // The variants whose stock changes are locked together and in a stable order before any write: locking them invoice by invoice could deadlock with another save.
      await this.stock.lock(tx, opening.flatMap((r) => r.lines.map((l) => l.variantId)));
      const out: string[] = [];
      for (const [i, r] of ready.entries()) out.push(await wrap(i, () => this.write(tx, r, actorId)));
      return out;
    }, { timeout: 60_000 });
    if (opening.length) await this.refresh(opening.flatMap((r) => r.productIds));
    return ids;
  }

  private async refresh(productIds: string[]) {
    for (const productId of new Set(productIds)) await this.aggregates.refreshProduct(productId);
    await this.redis.invalidate('products');
  }

  /** Every check that needs no lock, with the money worked out in minor units. */
  private async prepare(b: PurchaseInput) {
    const supplier = await this.db.supplier.findUnique({ where: { id: b.supplierId } });
    if (!supplier) throw fieldError('supplierId', 'Choose a supplier');
    if (b.purchasedAt > dhakaDay(new Date())) throw fieldError('purchasedAt', 'The invoice date cannot be in the future');
    const lines = b.lines.map((l, i) => {
      const cost = toMinor(l.unitCost);
      if (l.expiresAt && l.expiresAt < b.purchasedAt) throw fieldError(`lines.${i}.expiresAt`, 'Expiry is before the invoice date');
      return { ...l, cost, minor: cost * l.quantity };
    });
    const total = lines.reduce((n, l) => n + l.minor, 0);
    if (total > PURCHASE_MAX_TOTAL) throw fieldError('lines', 'The total is too large');
    if (toMinor(b.paidNow) > 0) throw fieldError('paidNow', supplier.isSystem ? 'Nothing is owed to Opening stock, so nothing can be paid' : 'Nothing is paid before approval. Pay the supplier when the purchase is approved');
    const known = await this.db.productVariant.findMany({ where: { id: { in: lines.map((l) => l.variantId) } }, select: { id: true, productId: true, inventory: { select: { variantId: true } } } });
    const have = new Map(known.map((v) => [v.id, v]));
    lines.forEach((l, i) => {
      if (!have.has(l.variantId)) throw fieldError(`lines.${i}.variantId`, 'This product no longer exists');
      // Found now rather than at approval, when the goods are already here.
      if (!have.get(l.variantId)!.inventory) throw fieldError(`lines.${i}.variantId`, `Line ${i + 1}: This variant has no stock record`);
    });
    return { b, supplier, lines, total, productIds: known.map((v) => v.productId) };
  }

  /** Writes one prepared invoice. For Opening stock the caller has already locked its variants in this transaction. */
  private async write(tx: Tx, { b, supplier, lines, total }: Ready, actorId: string) {
    const p = await tx.purchase.create({ data: { supplierId: supplier.id, invoiceNo: b.invoiceNo || null, purchasedAt: calendar(b.purchasedAt), note: b.note || null, total: fromMinor(total), createdById: actorId } });
    for (const [i, l] of lines.entries()) await tx.purchaseLine.create({ data: { purchaseId: p.id, variantId: l.variantId, quantity: l.quantity, unitCost: fromMinor(l.cost), batchCode: l.batchCode ?? `${purchaseNumber(p.number)}-${i + 1}`, expiresAt: l.expiresAt ? calendar(l.expiresAt) : null } });
    await this.record(tx, p.id, 'INVOICED', actorId, b.note);
    if (supplier.isSystem) {
      const at = new Date();
      await tx.purchase.update({ where: { id: p.id }, data: { status: 'APPROVED', receivedAt: at, receivedById: actorId, qaVerifiedAt: at, qaVerifiedById: actorId, approvedAt: at, approvedById: actorId } });
      await tx.purchaseLine.updateMany({ where: { purchaseId: p.id }, data: { qaStatus: 'PASSED' } });
      await this.stockUp(tx, { ...p, supplier, lines: await tx.purchaseLine.findMany({ where: { purchaseId: p.id }, orderBy: { id: 'asc' } }) }, actorId);
      await this.record(tx, p.id, 'APPROVED', actorId, 'Opening stock needs no quality check');
    }
    return p.id;
  }

  /** Puts an approved Purchase in stock: one Batch and PURCHASE movement per line for its good units, and the cost prices. Its variants are already locked. */
  private async stockUp(tx: Tx, p: { id: string; number: number; supplier: Supplier; lines: PurchaseLine[] }, actorId: string) {
    for (const [i, l] of p.lines.entries()) {
      if (!good(l)) continue;
      try {
        // Bought stock is always counted: an untracked row becomes tracked here, and receive() then sets its status from the new on-hand.
        await tx.inventory.updateMany({ where: { variantId: l.variantId, trackInventory: false }, data: { trackInventory: true } });
        // The latest bought price becomes the cost price. A free (0.00) Opening stock line never wipes a cost price that is already set.
        if (l.unitCost.gt(0) || !p.supplier.isSystem) await tx.productVariant.update({ where: { id: l.variantId }, data: { costPrice: l.unitCost } });
        else await tx.productVariant.updateMany({ where: { id: l.variantId, costPrice: null }, data: { costPrice: l.unitCost } });
        const batch = await this.stock.receive(tx, { variantId: l.variantId, quantity: good(l), kind: 'PURCHASE', code: l.batchCode, expiresAt: l.expiresAt, unitCost: l.unitCost, supplierId: p.supplier.id, referenceType: 'purchase', referenceId: p.id, note: purchaseNumber(p.number), actorId });
        await tx.purchaseLine.update({ where: { id: l.id }, data: { batchId: batch.id } });
      } catch (e) {
        if (e instanceof HttpException) throw fieldError(`lines.${i}.variantId`, `Line ${i + 1}: ${e.message}`);
        throw e;
      }
    }
  }

  private record(tx: Tx, purchaseId: string, kind: PurchaseActivityKind, actorId: string, note?: string | null, meta?: { lines?: PurchaseActivityLineDTO[]; recheck?: boolean; paid?: string; receivedBy?: string; verifiedBy?: string }) {
    return tx.purchaseActivity.create({ data: { purchaseId, kind, actorId, note: note || null, meta: meta as Prisma.InputJsonObject | undefined } });
  }

  /**
   * Moves a Purchase to its next status, only from one of `from`. The status is checked by the update itself, which also locks the row until commit, so two people
   * taking the same step (or approving and cancelling) at once cannot both succeed: the second gets a 409 and its transaction writes nothing.
   */
  private async step(tx: Tx, id: string, from: readonly PurchaseStatus[], data: Prisma.PurchaseUncheckedUpdateManyInput) {
    if ((await tx.purchase.updateMany({ where: { id, status: { in: [...from] } }, data })).count) return;
    const p = await tx.purchase.findUnique({ where: { id }, select: { number: true, status: true } });
    if (!p) throw new NotFoundException();
    throw new ConflictException(`${purchaseNumber(p.number)} ${STANDS[p.status]}. Reload the page to see where it stands`);
  }

  /** Every active employee: whoever takes the goods in need not be able to work with Purchases in the Admin. */
  async receivers(): Promise<PurchaseReceiverDTO[]> {
    const rows = await this.db.user.findMany({ where: { isStaff: true, status: 'ACTIVE' }, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true, roles: { select: { role: { select: { name: true } } } } } });
    return rows.map((u) => ({ id: u.id, name: u.name, roles: u.roles.map((x) => x.role.name) }));
  }

  /** The employee chosen in `field`, when it is not the one doing the step. */
  private async colleague(field: string, id: string | undefined, actorId: string) {
    if (!id || id === actorId) return undefined;
    const u = await this.db.user.findFirst({ where: { id, isStaff: true, status: 'ACTIVE' }, select: { id: true, name: true } });
    if (!u) throw fieldError(field, 'Choose an active employee');
    return u;
  }

  async receive(id: string, b: PurchaseReceiveInput, actorId: string, showCost: boolean) {
    const other = await this.colleague('receivedById', b.receivedById, actorId);
    await this.db.$transaction(async (tx) => {
      await this.step(tx, id, ['INVOICED'], { status: 'RECEIVED', receivedAt: new Date(), receivedById: other?.id ?? actorId });
      await this.record(tx, id, 'RECEIVED', actorId, b.note, other && { receivedBy: other.name });
    });
    return this.detail(id, showCost);
  }

  /** The quality check of every line. Damaged units are left out: the total becomes that of the good ones, which wait to go into stock. No stock moves yet. */
  async qa(id: string, b: PurchaseQaInput, actorId: string, showCost: boolean) {
    const other = await this.colleague('verifiedById', b.verifiedById, actorId);
    await this.db.$transaction(async (tx) => {
      await this.step(tx, id, ['RECEIVED'], { status: 'QA_PASSED', qaVerifiedAt: new Date(), qaVerifiedById: other?.id ?? actorId });
      const lines = new Map((await tx.purchaseLine.findMany({ where: { purchaseId: id }, ...withNames })).map((l) => [l.id, l]));
      const damaged: PurchaseActivityLineDTO[] = [];
      for (const [i, x] of b.lines.entries()) {
        const l = lines.get(x.lineId);
        // Taken out of the map once seen, so a line sent twice is refused as well.
        if (!l) throw fieldError(`lines.${i}.lineId`, 'This line is not on the purchase, or is listed twice');
        lines.delete(x.lineId);
        if (x.damagedQuantity > l.quantity) throw fieldError(`lines.${i}.damagedQuantity`, `Only ${l.quantity} units are on this line`);
        await tx.purchaseLine.update({ where: { id: l.id }, data: { qaStatus: x.damagedQuantity ? 'DAMAGED' : 'PASSED', damagedQuantity: x.damagedQuantity, qaNote: x.note || null } });
        if (x.damagedQuantity) damaged.push({ lineId: l.id, name: lineName(l.variant), quantity: x.damagedQuantity, of: l.quantity, note: x.note || null });
      }
      if (lines.size) throw fieldError('lines', `Check every line: ${[...lines.values()].map((l) => lineName(l.variant)).join(', ')} is missing`);
      await tx.purchase.update({ where: { id }, data: { total: fromMinor(worth(await tx.purchaseLine.findMany({ where: { purchaseId: id } }))) } });
      await this.record(tx, id, 'QA_PASSED', actorId, b.note, { ...(other && { verifiedBy: other.name }), ...(damaged.length && { lines: damaged }) });
    }, { timeout: 60_000 });
    return this.detail(id, showCost);
  }

  /**
   * The only way a Supplier's goods enter stock. In one transaction: the Purchase becomes APPROVED, the good units of each line its Batch, the cost prices are set, and what is paid
   * now is posted. From here the total is on the Supplier's ledger.
   */
  async approve(id: string, b: PurchaseApproveInput, actorId: string, showCost: boolean) {
    const paid = toMinor(b.paidNow);
    // The variants and quantities of a saved Purchase never change, so they can be read before the lock.
    const bought = await this.db.purchaseLine.findMany({ where: { purchaseId: id }, select: { variantId: true, variant: { select: { productId: true } } } });
    await this.db.$transaction(async (tx) => {
      await this.stock.lock(tx, bought.map((l) => l.variantId));
      // One moment for the approval and its payment: the ledger lists the Purchase first when both are equal.
      const at = new Date();
      await this.step(tx, id, ['QA_PASSED'], { status: 'APPROVED', approvedAt: at, approvedById: actorId });
      const p = await tx.purchase.findUniqueOrThrow({ where: { id }, include: { supplier: true, lines: { orderBy: { id: 'asc' } } } });
      if (!p.lines.some(good)) throw new ConflictException('Every unit was damaged, so nothing can go into stock. Cancel this purchase instead');
      if (paid > toMinor(p.total)) throw fieldError('paidNow', 'Paid now cannot be more than the purchase total');
      await this.stockUp(tx, p, actorId);
      if (paid > 0) {
        const pay = await tx.supplierPayment.create({ data: { supplierId: p.supplierId, purchaseId: p.id, amount: fromMinor(paid), method: b.paymentMethod, reference: b.paymentReference || null, note: `Paid with ${purchaseNumber(p.number)}`, createdById: actorId, paidAt: at, createdAt: at } });
        const posted = await postAccountTx(tx, { accountId: b.accountId, method: b.paymentMethod, direction: 'OUT', category: 'SUPPLIER_PAYMENT', amount: paid, referenceType: 'supplier-payment', referenceId: pay.id, referenceNumber: purchaseNumber(p.number), note: `To ${p.supplier.name}`, occurredAt: at, actorId });
        if (posted) await tx.supplierPayment.update({ where: { id: pay.id }, data: { accountId: posted.accountId } });
      }
      await this.record(tx, id, 'APPROVED', actorId, b.note, paid > 0 ? { paid: fromMinor(paid) } : undefined);
    }, { timeout: 60_000 });
    await this.refresh(bought.map((l) => l.variant.productId));
    return this.detail(id, showCost);
  }

  /** Calls off a Purchase that is not in stock yet. It never touched stock or money, so nothing else changes. */
  async cancel(id: string, reason: string, actorId: string, showCost: boolean) {
    await this.db.$transaction(async (tx) => {
      await this.step(tx, id, PURCHASE_OPEN_STATUSES, { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: actorId, cancelReason: reason });
      await this.record(tx, id, 'CANCELLED', actorId, reason);
    });
    return this.detail(id, showCost);
  }

  private where(f: PurchaseFilter): Prisma.PurchaseWhereInput {
    const n = f.q && /^(PU-)?\d{1,9}$/i.test(f.q) ? Number(f.q.replace(/^PU-/i, '')) : null;
    return {
      supplierId: f.supplierId,
      purchasedAt: f.from || f.to ? { gte: f.from ? new Date(`${f.from}T00:00:00Z`) : undefined, lte: f.to ? new Date(`${f.to}T00:00:00Z`) : undefined } : undefined,
      OR: f.q ? [{ invoiceNo: { contains: f.q, mode: 'insensitive' } }, { supplier: { name: { contains: f.q, mode: 'insensitive' } } }, ...(n === null ? [] : [{ number: n }])] : undefined,
    };
  }

  async list(f: PurchaseFilter, page: number, perPage: number) {
    const any = this.where(f); const unpaid = await unpaidPurchases(this.db, f.supplierId); const ids = [...unpaid.keys()];
    const pending: Prisma.PurchaseWhereInput = { status: 'APPROVED', id: { in: ids } };
    const where = { AND: [any, f.status === 'PAYMENT_PENDING' ? pending : f.status === 'CLOSED' ? { status: 'APPROVED' as const, id: { notIn: ids } } : { status: f.status }] };
    const [groups, open, rows] = await Promise.all([
      this.db.purchase.groupBy({ by: ['status'], where: any, _count: true }),
      this.db.purchase.count({ where: { AND: [any, pending] } }),
      this.db.purchase.findMany({ where, orderBy: [{ purchasedAt: 'desc' }, { number: 'desc' }], skip: (page - 1) * perPage, take: perPage, include: { supplier: { select: { id: true, name: true, isSystem: true } }, lines: { select: { quantity: true, damagedQuantity: true } } } }),
    ]);
    const items = rows.map(({ lines, ...p }) => ({ ...p, ...this.standing(p, unpaid), total: p.total.toFixed(2), purchaseNumber: purchaseNumber(p.number), units: lines.reduce((n, l) => n + good(l), 0), lineCount: lines.length }));
    const by = (x: PurchaseStatus) => groups.find((g) => g.status === x)?._count ?? 0;
    const counts: Record<PurchaseStage | 'ALL', number> = { ALL: groups.reduce((n, g) => n + g._count, 0), INVOICED: by('INVOICED'), RECEIVED: by('RECEIVED'), QA_PASSED: by('QA_PASSED'), PAYMENT_PENDING: open, CLOSED: by('APPROVED') - open, CANCELLED: by('CANCELLED') };
    const total = f.status === 'APPROVED' ? by('APPROVED') : counts[f.status ?? 'ALL'];
    return { items, total, page, perPage, totalPages: Math.ceil(total / perPage), counts };
  }

  /** Whether a Purchase in stock is paid, and how much. Opening stock is never owed, and nothing else is before it is in stock. */
  private standing(p: { id: string; status: PurchaseStatus; total: Prisma.Decimal; supplier: { isSystem: boolean } }, unpaid: Map<string, number>): { stage: PurchaseStage; paid: string; balance: string } {
    if (p.status !== 'APPROVED') return { stage: p.status, paid: '0.00', balance: '0.00' };
    const left = unpaid.get(p.id) ?? 0;
    return { stage: left > 0 ? 'PAYMENT_PENDING' : 'CLOSED', paid: p.supplier.isSystem ? '0.00' : fromMinor(toMinor(p.total) - left), balance: fromMinor(left) };
  }

  async detail(id: string, showCost: boolean) {
    const named = { select: { name: true } } as const;
    const p = await this.db.purchase.findUnique({ where: { id }, include: { supplier: { select: { id: true, name: true, isSystem: true, ownerName: true, phone: true, address: true } }, createdBy: named, receivedBy: named, qaVerifiedBy: named, approvedBy: named, cancelledBy: named, payments: { orderBy: { createdAt: 'asc' } }, activities: { orderBy: { seq: 'asc' }, include: { actor: named } }, lines: { orderBy: { id: 'asc' }, include: { variant: { select: { sku: true, name: true, product: { select: { id: true, name: true } } } } } } } });
    if (!p) throw new NotFoundException();
    const { lines, createdBy, receivedBy, qaVerifiedBy, approvedBy, cancelledBy, payments, activities, holdReason: _reason, heldAt: _at, heldById: _by, ...rest } = p;
    return {
      ...rest,
      ...this.standing(p, p.status === 'APPROVED' ? await unpaidPurchases(this.db, p.supplierId) : new Map()),
      total: p.total.toFixed(2), orderedTotal: fromMinor(lines.reduce((n, l) => n + l.quantity * toMinor(l.unitCost), 0)),
      payments: payments.map((x) => ({ ...x, amount: x.amount.toFixed(2) })),
      purchaseNumber: purchaseNumber(p.number),
      createdByName: createdBy?.name ?? null, receivedByName: receivedBy?.name ?? null, qaVerifiedByName: qaVerifiedBy?.name ?? null, approvedByName: approvedBy?.name ?? null, cancelledByName: cancelledBy?.name ?? null,
      activities: activities.map((a) => ({ id: a.id, kind: a.kind, note: a.note, meta: a.meta, actorName: a.actor?.name ?? null, createdAt: a.createdAt })),
      lines: lines.map((l) => ({ id: l.id, variantId: l.variantId, sku: l.variant.sku, productId: l.variant.product.id, productName: l.variant.product.name, variantName: l.variant.name, quantity: l.quantity, ...(showCost && { unitCost: l.unitCost.toFixed(2), lineTotal: fromMinor(toMinor(l.unitCost) * good(l)) }), batchId: l.batchId, batchCode: l.batchCode, expiresAt: l.expiresAt, qaStatus: l.qaStatus, damagedQuantity: l.damagedQuantity, qaNote: l.qaNote })),
    };
  }

  /** Variants a purchase row can pick: what is typed is matched against SKU, variant name and product name. */
  async variants(q: string | undefined) {
    const rows = await this.db.productVariant.findMany({
      where: { isActive: true, product: { deletedAt: null }, OR: q ? [{ sku: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }, { product: { name: { contains: q, mode: 'insensitive' } } }] : undefined },
      orderBy: [{ product: { name: 'asc' } }, { sku: 'asc' }], take: 20,
      select: { id: true, sku: true, name: true, product: { select: { id: true, name: true } }, inventory: { select: { quantity: true } } },
    });
    return rows.map((v) => ({ id: v.id, sku: v.sku, productId: v.product.id, productName: v.product.name, variantName: v.name, label: v.name ? `${v.product.name} – ${v.name}` : v.product.name, onHand: v.inventory?.quantity ?? 0 }));
  }

  /** Approved Purchases summed by Supplier or by product over a range of invoice dates. Every row is a sum of their lines. */
  async report(f: ReportFilter) {
    const when = [f.from ? Prisma.sql`AND p."purchasedAt" >= ${f.from}::date` : Prisma.empty, f.to ? Prisma.sql`AND p."purchasedAt" <= ${f.to}::date` : Prisma.empty, f.supplierId ? Prisma.sql`AND p."supplierId" = ${f.supplierId}` : Prisma.empty, f.productId ? Prisma.sql`AND v."productId" = ${f.productId}` : Prisma.empty];
    const from = Prisma.sql`FROM "PurchaseLine" l JOIN "Purchase" p ON p.id = l."purchaseId" AND p.status = 'APPROVED' JOIN "ProductVariant" v ON v.id = l."variantId"`;
    const group = f.by === 'supplier'
      ? { join: Prisma.sql`JOIN "Supplier" g ON g.id = p."supplierId"` }
      : { join: Prisma.sql`JOIN "Product" g ON g.id = v."productId"` };
    type Row = { id: string; name: string; purchases: number; units: number; total: Prisma.Decimal };
    const rows = await this.db.$queryRaw<Row[]>(Prisma.sql`SELECT g.id, g.name, count(DISTINCT p.id)::int AS purchases, sum(l.quantity - l."damagedQuantity")::int AS units, sum((l.quantity - l."damagedQuantity") * l."unitCost") AS total ${from} ${group.join} WHERE true ${Prisma.join(when, ' ')} GROUP BY g.id, g.name ORDER BY total DESC, g.name`);
    const out = rows.map((r) => ({ id: r.id, name: r.name, purchases: r.purchases, units: r.units, total: new Prisma.Decimal(r.total).toFixed(2) }));
    const sum = out.reduce((n, r) => n + toMinor(r.total), 0);
    // A Purchase is counted once however many of its lines match, so the headline count is not the sum of the rows.
    const [{ purchases }] = await this.db.$queryRaw<{ purchases: number }[]>(Prisma.sql`SELECT count(DISTINCT p.id)::int AS purchases ${from} WHERE true ${Prisma.join(when, ' ')}`);
    return { by: f.by, from: f.from ?? null, to: f.to ?? null, rows: out, totals: { purchases, units: out.reduce((n, r) => n + r.units, 0), total: fromMinor(sum) } };
  }

  /** Read the original credit, including when its source is no longer on the Unfit list. */
  async supplierReturn(id: string, showCost: boolean) {
    const r = await this.db.supplierReturn.findUnique({ where: { id }, include: {
      supplier: { select: { name: true } }, createdBy: { select: { name: true } },
      unfitItem: { select: {
        reason: true, orderId: true, variant: { select: { sku: true, name: true, product: { select: { name: true } } } },
        batch: { select: { code: true, expiresAt: true, purchaseLine: { select: { purchase: { select: { id: true, number: true } } } } } },
      } },
    } });
    if (!r) throw new NotFoundException('Supplier return not found');
    const { variant, batch, reason, orderId } = r.unfitItem;
    const purchase = batch.purchaseLine?.purchase;
    return {
      id: r.id, supplierId: r.supplierId, supplierName: r.supplier.name, createdByName: r.createdBy?.name ?? null, createdAt: r.createdAt,
      variantId: r.variantId, productName: variant.product.name, variantName: variant.name, sku: variant.sku,
      batchId: r.batchId, batchCode: batch.code, expiresAt: batch.expiresAt, quantity: r.quantity, ...(showCost && { unitCost: r.unitCost.toFixed(2), amount: r.amount.toFixed(2) }),
      note: r.note, reason, orderId, purchaseId: purchase?.id ?? null, purchaseNumber: purchase ? purchaseNumber(purchase.number) : null,
    };
  }

  /**
   * A Supplier's ledger: the opening balance is line one, each approved Purchase adds its total, each payment takes its amount off, a reversal
   * puts a cancelled payment back, each Supplier return (Unfit goods sent back, at Batch cost) is a credit, and balance to pay is what
   * is owed after every line. Below zero it is an advance to the Supplier.
   * The built-in Opening stock Supplier is never owed, so its Purchases add nothing. `db` lets a caller read it inside its transaction.
   */
  async ledger(supplier: Supplier, db: Prisma.TransactionClient = this.db) {
    const opening = toMinor(supplier.openingBalance);
    const [purchases, payments, returns] = await Promise.all([
      supplier.isSystem ? [] : db.purchase.findMany({ where: { supplierId: supplier.id, status: 'APPROVED' } }),
      db.supplierPayment.findMany({ where: { supplierId: supplier.id } }),
      db.supplierReturn.findMany({ where: { supplierId: supplier.id }, include: { unfitItem: { select: { variant: { select: { name: true, product: { select: { name: true } } } } } } } }),
    ]);
    const undone = new Set(payments.flatMap((x) => (x.reversalOfId ? [x.reversalOfId] : [])));
    // On its invoice day a Purchase stands where it was approved, so approving it later that day leaves the balance on an earlier receipt as printed.
    type Entry = { day: string; rank: number; at: number; date: Date; kind: 'PURCHASE' | 'PAYMENT' | 'REVERSAL' | 'RETURN'; note: string; amount: number; purchaseId: string | null; paymentId: string | null; supplierReturnId: string | null; reversed: boolean };
    const entries: Entry[] = [
      ...purchases.map((p): Entry => ({ day: p.purchasedAt.toISOString().slice(0, 10), rank: 0, at: (p.approvedAt ?? p.createdAt).getTime(), date: p.purchasedAt, kind: 'PURCHASE', note: `Purchase ${purchaseNumber(p.number)}${p.invoiceNo ? ` · invoice ${p.invoiceNo}` : ''}`, amount: toMinor(p.total), purchaseId: p.id, paymentId: null, supplierReturnId: null, reversed: false })),
      ...payments.map((x): Entry => ({ day: dhakaDay(x.paidAt), rank: 1, at: x.createdAt.getTime(), date: x.paidAt, kind: x.reversalOfId ? 'REVERSAL' : 'PAYMENT', note: `${x.reversalOfId ? 'Payment reversed' : 'Payment'} · ${x.method.toLowerCase()}${x.reference ? ` ${x.reference}` : ''}${x.reversalOfId && x.note ? ` · ${x.note}` : ''}`, amount: Math.abs(toMinor(x.amount)), purchaseId: x.purchaseId, paymentId: x.id, supplierReturnId: null, reversed: undone.has(x.id) })),
      ...returns.map((r): Entry => {
        const v = r.unfitItem.variant;
        return { day: dhakaDay(r.createdAt), rank: 2, at: r.createdAt.getTime(), date: r.createdAt, kind: 'RETURN', note: `Returned to supplier: ${v.name ? `${v.product.name} – ${v.name}` : v.product.name} × ${r.quantity}`, amount: toMinor(r.amount), purchaseId: null, paymentId: null, supplierReturnId: r.id, reversed: false };
      }),
    ].sort((a, b) => a.day.localeCompare(b.day) || a.at - b.at || a.rank - b.rank);
    let balance = opening;
    const lines = [{ date: supplier.createdAt, kind: 'OPENING', note: 'Opening balance', amount: fromMinor(opening), balance: fromMinor(opening), purchaseId: null as string | null, paymentId: null as string | null, supplierReturnId: null as string | null, reversed: false }];
    for (const e of entries) {
      balance += e.kind === 'PAYMENT' || e.kind === 'RETURN' ? -e.amount : e.amount;
      lines.push({ date: e.date, kind: e.kind, note: e.note, amount: fromMinor(e.amount), balance: fromMinor(balance), purchaseId: e.purchaseId, paymentId: e.paymentId, supplierReturnId: e.supplierReturnId, reversed: e.reversed });
    }
    const sum = (k: Entry['kind']) => entries.filter((e) => e.kind === k).reduce((n, e) => n + e.amount, 0);
    const purchased = sum('PURCHASE');
    const paid = sum('PAYMENT') - sum('REVERSAL');
    return { supplier, totalPurchased: fromMinor(purchased), totalPaid: fromMinor(paid), totalReturned: fromMinor(sum('RETURN')), balanceToPay: fromMinor(balance), isAdvance: balance < 0, lines };
  }
}
