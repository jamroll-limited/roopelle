import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type PurchaseInput } from '@roopelle/shared';
import { Prisma, type Supplier } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { StockService } from '../stock/stock.service.js';
import { PurchasePlanService } from './purchase-plan.service.js';

export const purchaseNumber = (n: number) => `PU-${n}`;
const MAX_TOTAL = 999_999_999_999; // DECIMAL(12,2) in minor units
export const dhakaDay = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
export const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });

export interface PurchaseFilter { q?: string; supplierId?: string; from?: string; to?: string }
export type ReportBy = 'supplier' | 'product';
export interface ReportFilter { by: ReportBy; from?: string; to?: string; supplierId?: string; productId?: string }

@Injectable()
export class PurchasesService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService, private readonly plan: PurchasePlanService) {}

  /**
   * Saves a whole Supplier invoice in one transaction: header, one Batch and PURCHASE movement per line (through StockService),
   * and a linked Supplier payment for the amount paid now. A failing line rolls everything back.
   */
  async create(b: PurchaseInput, actorId: string) {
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
    const known = await this.db.productVariant.findMany({ where: { id: { in: lines.map((l) => l.variantId) } }, select: { id: true } });
    const have = new Set(known.map((v) => v.id));
    lines.forEach((l, i) => { if (!have.has(l.variantId)) throw fieldError(`lines.${i}.variantId`, 'This product no longer exists'); });

    const id = await this.db.$transaction(async (tx) => {
      // Locked in a stable order before any write, so two purchases of the same variants queue instead of deadlocking.
      await this.stock.lock(tx, lines.map((l) => l.variantId));
      const p = await tx.purchase.create({ data: { supplierId: supplier.id, invoiceNo: b.invoiceNo || null, purchasedAt: new Date(`${b.purchasedAt}T00:00:00Z`), note: b.note || null, total: fromMinor(total), createdById: actorId } });
      for (const [i, l] of lines.entries()) {
        const expiresAt = l.expiresAt ? new Date(`${l.expiresAt}T00:00:00Z`) : null;
        try {
          const batch = await this.stock.receive(tx, { variantId: l.variantId, quantity: l.quantity, kind: 'PURCHASE', code: l.batchCode, expiresAt, unitCost: fromMinor(l.cost), supplierId: supplier.id, referenceType: 'purchase', referenceId: p.id, note: purchaseNumber(p.number), actorId });
          await tx.purchaseLine.create({ data: { purchaseId: p.id, variantId: l.variantId, quantity: l.quantity, unitCost: fromMinor(l.cost), batchCode: l.batchCode, expiresAt, batchId: batch.id } });
        } catch (e) {
          if (e instanceof HttpException) throw fieldError(`lines.${i}.variantId`, `Line ${i + 1}: ${e.message}`);
          throw e;
        }
      }
      if (paid > 0) await tx.supplierPayment.create({ data: { supplierId: supplier.id, purchaseId: p.id, amount: fromMinor(paid), method: b.paymentMethod, reference: b.paymentReference || null, note: `Paid with ${purchaseNumber(p.number)}`, createdById: actorId } });
      if (b.planLineIds?.length) await this.plan.settle(tx, b.planLineIds, { id: p.id, label: purchaseNumber(p.number) }, actorId);
      return p.id;
    }, { timeout: 60_000 });
    return this.detail(id);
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

  async detail(id: string) {
    const p = await this.db.purchase.findUnique({ where: { id }, include: { supplier: { select: { id: true, name: true, isSystem: true } }, createdBy: { select: { name: true } }, payments: { orderBy: { createdAt: 'asc' } }, lines: { orderBy: { id: 'asc' }, include: { variant: { select: { sku: true, name: true, product: { select: { id: true, name: true } } } } } } } });
    if (!p) throw new NotFoundException();
    const paid = p.payments.reduce((n, x) => n + toMinor(x.amount), 0);
    const { lines, createdBy, payments, ...rest } = p;
    return {
      ...rest,
      total: p.total.toFixed(2),
      payments: payments.map((x) => ({ ...x, amount: x.amount.toFixed(2) })),
      purchaseNumber: purchaseNumber(p.number),
      createdByName: createdBy?.name ?? null,
      paid: fromMinor(paid),
      // Opening stock is never owed, so nothing of its purchases is left to pay.
      balance: fromMinor(p.supplier.isSystem ? 0 : toMinor(p.total) - paid),
      lines: lines.map((l) => ({ id: l.id, variantId: l.variantId, sku: l.variant.sku, productId: l.variant.product.id, productName: l.variant.product.name, variantName: l.variant.name, quantity: l.quantity, unitCost: l.unitCost.toFixed(2), lineTotal: fromMinor(toMinor(l.unitCost) * l.quantity), batchId: l.batchId, batchCode: l.batchCode, expiresAt: l.expiresAt })),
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
    ].sort((a, b) => a.day.localeCompare(b.day) || a.rank - b.rank || a.at - b.at);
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
