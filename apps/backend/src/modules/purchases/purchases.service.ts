import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type PurchaseInput, type PurchaseIssueInput } from '@roopelle/shared';
import { Prisma, type Supplier } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { postAccountTx } from '../accounts/post.js';
import { RedisService } from '../../infra/redis.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { dhakaStart } from '../dashboard/order-filters.js';
import { StockService } from '../stock/stock.service.js';
import { PurchasePlanService } from './purchase-plan.service.js';

export const purchaseNumber = (n: number) => `PU-${n}`;
const MAX_TOTAL = 999_999_999_999; // DECIMAL(12,2) in minor units
export const dhakaDay = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
export const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });

export interface PurchaseFilter { q?: string; supplierId?: string; from?: string; to?: string }
export type ReportBy = 'supplier' | 'product';
export interface ReportFilter { by: ReportBy; from?: string; to?: string; supplierId?: string; productId?: string }
interface IssueFilter { supplierId?: string; productId?: string; employeeId?: string; purchaseId?: string; from?: string; to?: string }

@Injectable()
export class PurchasesService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService, private readonly plan: PurchasePlanService, private readonly aggregates: AggregateService, private readonly redis: RedisService) {}

  /**
   * Saves a whole Supplier invoice in one transaction: header, one Batch and PURCHASE movement per line (through StockService),
   * and a linked Supplier payment for the amount paid now. A failing line rolls everything back.
   */
  async create(b: PurchaseInput, actorId: string, showCost: boolean) {
    const supplier = await this.db.supplier.findUnique({ where: { id: b.supplierId } });
    if (!supplier) throw fieldError('supplierId', 'Choose a supplier');
    if (b.purchasedAt > dhakaDay(new Date())) throw fieldError('purchasedAt', 'The invoice date cannot be in the future');
    const lines = b.lines.map((l, i) => {
      const cost = toMinor(l.unitCost);
      if (l.expiresAt && l.expiresAt < b.purchasedAt) throw fieldError(`lines.${i}.expiresAt`, 'Expiry is before the invoice date');
      return { ...l, cost, minor: cost * l.quantity };
    });
    const total = lines.reduce((n, l) => n + l.minor, 0);
    if (total > MAX_TOTAL) throw fieldError('lines', 'The total is too large');
    const paid = toMinor(b.paidNow);
    // The built-in Opening stock Supplier is never owed money, so nothing is paid to it either.
    if (supplier.isSystem && paid > 0) throw fieldError('paidNow', 'Nothing is owed to Opening stock, so nothing can be paid');
    if (paid > total) throw fieldError('paidNow', 'Paid now cannot be more than the purchase total');
    const known = await this.db.productVariant.findMany({ where: { id: { in: lines.map((l) => l.variantId) } }, select: { id: true, productId: true } });
    const have = new Set(known.map((v) => v.id));
    lines.forEach((l, i) => { if (!have.has(l.variantId)) throw fieldError(`lines.${i}.variantId`, 'This product no longer exists'); });

    const id = await this.db.$transaction(async (tx) => {
      // Locked in a stable order before any write, so two purchases of the same variants queue instead of deadlocking.
      await this.stock.lock(tx, lines.map((l) => l.variantId));
      const p = await tx.purchase.create({ data: { supplierId: supplier.id, invoiceNo: b.invoiceNo || null, purchasedAt: new Date(`${b.purchasedAt}T00:00:00Z`), note: b.note || null, total: fromMinor(total), createdById: actorId } });
      if (b.issueId) {
        const offer = await tx.purchaseIssue.findUnique({ where: { id: b.issueId }, select: {
          supplierId: true, variantId: true, availableQuantity: true,
          variant: { select: { isActive: true, product: { select: { deletedAt: true } } } },
        } });
        if (!offer) throw fieldError('issueId', 'Purchase issue not found');
        if (!offer.availableQuantity) throw fieldError('issueId', 'There was no stock on this offer');
        if (offer.supplierId !== supplier.id || !supplier.isActive || supplier.isSystem) throw fieldError('supplierId', 'Choose the active supplier from the offer');
        if (!offer.variant.isActive || offer.variant.product.deletedAt) throw fieldError('issueId', 'The offered product is no longer active');
        const units = lines.reduce((n, l) => l.variantId === offer.variantId ? n + l.quantity : n, 0);
        if (!units) throw fieldError('lines', 'Include the exact product variant from the offer');
        if (units > offer.availableQuantity) throw fieldError('lines', `Only ${offer.availableQuantity} units were offered, across all batches`);
        // Claim once, even on a partial buy. A later stock, payment or plan failure rolls this back too.
        const claim = await tx.purchaseIssue.updateMany({ where: { id: b.issueId, purchaseId: null }, data: { purchaseId: p.id } });
        if (!claim.count) throw new ConflictException('This offer has already been used for a purchase');
      }
      for (const [i, l] of lines.entries()) {
        const expiresAt = l.expiresAt ? new Date(`${l.expiresAt}T00:00:00Z`) : null;
        try {
          // Bought stock is always counted: an untracked row becomes tracked here, and receive() then sets its status from the new on-hand.
          await tx.inventory.updateMany({ where: { variantId: l.variantId, trackInventory: false }, data: { trackInventory: true } });
          // The latest bought price becomes the cost price. A free (0.00) Opening stock line never wipes a cost price that is already set.
          if (l.cost > 0 || !supplier.isSystem) await tx.productVariant.update({ where: { id: l.variantId }, data: { costPrice: fromMinor(l.cost) } });
          else await tx.productVariant.updateMany({ where: { id: l.variantId, costPrice: null }, data: { costPrice: fromMinor(l.cost) } });
          const batch = await this.stock.receive(tx, { variantId: l.variantId, quantity: l.quantity, kind: 'PURCHASE', code: l.batchCode, expiresAt, unitCost: fromMinor(l.cost), supplierId: supplier.id, referenceType: 'purchase', referenceId: p.id, note: purchaseNumber(p.number), actorId });
          await tx.purchaseLine.create({ data: { purchaseId: p.id, variantId: l.variantId, quantity: l.quantity, unitCost: fromMinor(l.cost), batchCode: l.batchCode, expiresAt, batchId: batch.id } });
        } catch (e) {
          if (e instanceof HttpException) throw fieldError(`lines.${i}.variantId`, `Line ${i + 1}: ${e.message}`);
          throw e;
        }
      }
      if (paid > 0) {
        const pay = await tx.supplierPayment.create({ data: { supplierId: supplier.id, purchaseId: p.id, amount: fromMinor(paid), method: b.paymentMethod, reference: b.paymentReference || null, note: `Paid with ${purchaseNumber(p.number)}`, createdById: actorId } });
        const posted = await postAccountTx(tx, { accountId: b.accountId, method: b.paymentMethod, direction: 'OUT', category: 'SUPPLIER_PAYMENT', amount: paid, referenceType: 'supplier-payment', referenceId: pay.id, referenceNumber: purchaseNumber(p.number), note: `To ${supplier.name}`, occurredAt: pay.paidAt, actorId });
        if (posted) await tx.supplierPayment.update({ where: { id: pay.id }, data: { accountId: posted.accountId } });
      }
      if (b.planLineIds?.length) await this.plan.settle(tx, b.planLineIds, { id: p.id, label: purchaseNumber(p.number), variantIds: [...have] }, actorId);
      return p.id;
    }, { timeout: 60_000 });
    for (const productId of new Set(known.map((v) => v.productId))) await this.aggregates.refreshProduct(productId);
    await this.redis.invalidate('products');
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
    const where = this.where(f);
    const [total, rows] = await Promise.all([
      this.db.purchase.count({ where }),
      this.db.purchase.findMany({ where, orderBy: [{ purchasedAt: 'desc' }, { number: 'desc' }], skip: (page - 1) * perPage, take: perPage, include: { supplier: { select: { id: true, name: true, isSystem: true } }, lines: { select: { quantity: true } }, payments: { select: { amount: true } } } }),
    ]);
    const items = rows.map(({ lines, payments, ...p }) => ({ ...p, total: p.total.toFixed(2), purchaseNumber: purchaseNumber(p.number), units: lines.reduce((n, l) => n + l.quantity, 0), lineCount: lines.length, paid: fromMinor(payments.reduce((n, x) => n + toMinor(x.amount), 0)) }));
    return { items, total, page, perPage, totalPages: Math.ceil(total / perPage) };
  }

  async detail(id: string, showCost: boolean) {
    const p = await this.db.purchase.findUnique({ where: { id }, include: { issue: { select: { id: true } }, supplier: { select: { id: true, name: true, isSystem: true } }, createdBy: { select: { name: true } }, payments: { orderBy: { createdAt: 'asc' } }, lines: { orderBy: { id: 'asc' }, include: { variant: { select: { sku: true, name: true, product: { select: { id: true, name: true } } } } } } } });
    if (!p) throw new NotFoundException();
    const paid = p.payments.reduce((n, x) => n + toMinor(x.amount), 0);
    const { lines, createdBy, payments, issue, ...rest } = p;
    return {
      ...rest,
      issueId: issue?.id ?? null,
      total: p.total.toFixed(2),
      payments: payments.map((x) => ({ ...x, amount: x.amount.toFixed(2) })),
      purchaseNumber: purchaseNumber(p.number),
      createdByName: createdBy?.name ?? null,
      paid: fromMinor(paid),
      // Opening stock is never owed, so nothing of its purchases is left to pay.
      balance: fromMinor(p.supplier.isSystem ? 0 : toMinor(p.total) - paid),
      lines: lines.map((l) => ({ id: l.id, variantId: l.variantId, sku: l.variant.sku, productId: l.variant.product.id, productName: l.variant.product.name, variantName: l.variant.name, quantity: l.quantity, ...(showCost && { unitCost: l.unitCost.toFixed(2), lineTotal: fromMinor(toMinor(l.unitCost) * l.quantity) }), batchId: l.batchId, batchCode: l.batchCode, expiresAt: l.expiresAt })),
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

  async recordIssue(b: PurchaseIssueInput, actorId: string) {
    const max = toMinor(b.maxUnitPrice); const quoted = toMinor(b.quotedUnitPrice);
    if (b.availableQuantity >= b.requestedQuantity && max === quoted) throw fieldError('quotedUnitPrice', 'Record an issue only for a shortage or a different unit price');
    const [supplier, variant] = await Promise.all([
      this.db.supplier.findFirst({ where: { id: b.supplierId, isActive: true, isSystem: false }, select: { id: true } }),
      this.db.productVariant.findFirst({ where: { id: b.variantId, isActive: true, product: { deletedAt: null } }, select: { id: true } }),
    ]);
    if (!supplier) throw fieldError('supplierId', 'Choose an active supplier');
    if (!variant) throw fieldError('variantId', 'Choose an active product variant');
    const issue = await this.db.purchaseIssue.create({ data: { ...b, note: b.note || null, createdById: actorId } });
    return { ...issue, maxUnitPrice: fromMinor(max), quotedUnitPrice: fromMinor(quoted) };
  }

  /** Purchase viewers need labels, not access to the staff or supplier directories. */
  async issueOptions() {
    const [suppliers, products, employees, purchases] = await Promise.all([
      this.db.supplier.findMany({ where: { isSystem: false }, select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } }),
      this.db.product.findMany({ where: { variants: { some: { purchaseIssues: { some: {} } } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.db.user.findMany({ where: { purchaseIssues: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.db.purchase.findMany({ where: { issue: { isNot: null } }, select: { id: true, number: true }, orderBy: { number: 'desc' } }),
    ]);
    return { suppliers, products, employees, purchases: purchases.map((p) => ({ id: p.id, name: purchaseNumber(p.number) })) };
  }

  async issues(f: IssueFilter, showCost: boolean, paging?: { page: number; perPage: number }) {
    const where: Prisma.PurchaseIssueWhereInput = {
      supplierId: f.supplierId, createdById: f.employeeId, purchaseId: f.purchaseId, variant: f.productId ? { productId: f.productId } : undefined,
      createdAt: f.from || f.to ? { gte: f.from ? dhakaStart(f.from) : undefined, lt: f.to ? dhakaStart(f.to, 86_400_000) : undefined } : undefined,
    };
    const [rows, count] = await Promise.all([
      this.db.purchaseIssue.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: paging ? (paging.page - 1) * paging.perPage : undefined, take: paging?.perPage,
        include: {
          supplier: { select: { name: true, isActive: true } }, createdBy: { select: { name: true } },
          variant: { select: { name: true, sku: true, isActive: true, product: { select: { id: true, name: true, deletedAt: true } }, inventory: { select: { quantity: true } } } },
          purchase: { select: { number: true, purchasedAt: true, lines: { select: { variantId: true, quantity: true, unitCost: showCost } } } },
        },
      }),
      paging ? this.db.purchaseIssue.count({ where }) : null,
    ]);
    const items = rows.map(({ supplier, createdBy, variant, purchase, ...issue }) => {
      // An invoice can include unrelated products or split the offered variant across differently priced batches.
      let boughtQuantity = 0; let cost = 0;
      for (const l of purchase?.lines ?? []) if (l.variantId === issue.variantId) {
        boughtQuantity += l.quantity;
        if (showCost) cost += l.quantity * toMinor(l.unitCost);
      }
      return {
        ...issue, supplierName: supplier.name, createdByName: createdBy?.name ?? null,
        productId: variant.product.id, productName: variant.product.name, variantName: variant.name, sku: variant.sku, onHand: variant.inventory?.quantity ?? 0,
        maxUnitPrice: issue.maxUnitPrice.toFixed(2), quotedUnitPrice: issue.quotedUnitPrice.toFixed(2),
        canBuy: !purchase && issue.availableQuantity > 0 && supplier.isActive && variant.isActive && !variant.product.deletedAt,
        purchaseNumber: purchase ? purchaseNumber(purchase.number) : null, purchasedAt: purchase?.purchasedAt ?? null,
        boughtQuantity, ...(showCost && { boughtUnitPrice: boughtQuantity ? fromMinor(cost / boughtQuantity) : null, boughtTotal: fromMinor(cost) }),
      };
    });
    const total = count ?? items.length;
    return { items, total, page: paging?.page ?? 1, perPage: paging?.perPage ?? total, totalPages: paging ? Math.ceil(total / paging.perPage) : 1 };
  }

  /** Purchases summed by Supplier or by product over a date range. Every row is a sum of saved purchase lines. */
  async report(f: ReportFilter) {
    const when = [f.from ? Prisma.sql`AND p."purchasedAt" >= ${f.from}::date` : Prisma.empty, f.to ? Prisma.sql`AND p."purchasedAt" <= ${f.to}::date` : Prisma.empty, f.supplierId ? Prisma.sql`AND p."supplierId" = ${f.supplierId}` : Prisma.empty, f.productId ? Prisma.sql`AND v."productId" = ${f.productId}` : Prisma.empty];
    const from = Prisma.sql`FROM "PurchaseLine" l JOIN "Purchase" p ON p.id = l."purchaseId" JOIN "ProductVariant" v ON v.id = l."variantId"`;
    const group = f.by === 'supplier'
      ? { join: Prisma.sql`JOIN "Supplier" g ON g.id = p."supplierId"` }
      : { join: Prisma.sql`JOIN "Product" g ON g.id = v."productId"` };
    type Row = { id: string; name: string; purchases: number; units: number; total: Prisma.Decimal };
    const rows = await this.db.$queryRaw<Row[]>(Prisma.sql`SELECT g.id, g.name, count(DISTINCT p.id)::int AS purchases, sum(l.quantity)::int AS units, sum(l.quantity * l."unitCost") AS total ${from} ${group.join} WHERE true ${Prisma.join(when, ' ')} GROUP BY g.id, g.name ORDER BY total DESC, g.name`);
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
   * A Supplier's ledger: the opening balance is line one, each Purchase adds its total, each payment takes its amount off, a reversal
   * puts a cancelled payment back, each Supplier return (Unfit goods sent back, at Batch cost) is a credit, and balance to pay is what
   * is owed after every line. Below zero it is an advance to the Supplier.
   * The built-in Opening stock Supplier is never owed, so its Purchases add nothing. `db` lets a caller read it inside its transaction.
   */
  async ledger(supplier: Supplier, db: Prisma.TransactionClient = this.db) {
    const opening = toMinor(supplier.openingBalance);
    const [purchases, payments, returns] = await Promise.all([
      supplier.isSystem ? [] : db.purchase.findMany({ where: { supplierId: supplier.id } }),
      db.supplierPayment.findMany({ where: { supplierId: supplier.id } }),
      db.supplierReturn.findMany({ where: { supplierId: supplier.id }, include: { unfitItem: { select: { variant: { select: { name: true, product: { select: { name: true } } } } } } } }),
    ]);
    const undone = new Set(payments.flatMap((x) => (x.reversalOfId ? [x.reversalOfId] : [])));
    type Entry = { day: string; rank: number; at: number; date: Date; kind: 'PURCHASE' | 'PAYMENT' | 'REVERSAL' | 'RETURN'; note: string; amount: number; purchaseId: string | null; paymentId: string | null; supplierReturnId: string | null; reversed: boolean };
    const entries: Entry[] = [
      ...purchases.map((p): Entry => ({ day: p.purchasedAt.toISOString().slice(0, 10), rank: 0, at: p.createdAt.getTime(), date: p.purchasedAt, kind: 'PURCHASE', note: `Purchase ${purchaseNumber(p.number)}${p.invoiceNo ? ` · invoice ${p.invoiceNo}` : ''}`, amount: toMinor(p.total), purchaseId: p.id, paymentId: null, supplierReturnId: null, reversed: false })),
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
