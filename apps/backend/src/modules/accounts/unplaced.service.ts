import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type MoneyMethod, type MoneyPage, type PlaceInWalletInput, type UnplacedDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { voucherNumber } from '../delivery/partner-ledger.js';
import { orderNumber } from '../orders/orders.service.js';
import { purchaseNumber } from '../purchases/purchases.service.js';
import { paged, type Paging } from '../reports/range.js';
import { minorOf, postAccountTx, postPayment } from './post.js';

interface Row { type: UnplacedDTO['type']; id: string; label: string; ref: string; direction: 'IN' | 'OUT'; method: MoneyMethod | null; amount: string; at: Date }

/**
 * Money that is on record but in no wallet: nobody picked one and its method had no default. Only money from after a wallet was opened counts (the default wallet of
 * its method, else the first wallet), because an opening balance already holds what came before. Pathao payouts are placed from their own page.
 */
const UNPLACED = Prisma.sql`
  WITH w AS (SELECT min("openingDate") AS first FROM "FinancialAccount" WHERE "isActive"),
  g AS (SELECT "openingDate" FROM "FinancialAccount" WHERE type = 'GATEWAY' AND "isActive" ORDER BY "createdAt" ASC LIMIT 1),
  r AS (
    SELECT 'advance' AS type, a.id, 'Advance ' || a."transactionId" AS label, a."orderId" AS ref, 'IN' AS direction, a.method::text AS method, a.amount, a."verifiedAt" AS at FROM "Advance" a WHERE a.status = 'VERIFIED' AND a."accountId" IS NULL
    UNION ALL SELECT 'refund', f.id, 'Refund ' || f.reference, f."orderId", 'OUT', f.method::text, f.amount, f."paidAt" FROM "Refund" f WHERE f.status = 'PAID' AND f."accountId" IS NULL
    UNION ALL SELECT 'cash-receipt', p.id, 'Cash receipt from ' || d.name, p.id, 'IN', p.method::text, p.amount, p."receivedAt" FROM "PartnerPayment" p JOIN "DeliveryPartner" d ON d.id = p."partnerId"
      WHERE p."accountId" IS NULL AND p."reversalOfId" IS NULL AND NOT EXISTS (SELECT 1 FROM "PartnerPayment" x WHERE x."reversalOfId" = p.id)
    UNION ALL SELECT 'supplier-payment', p.id, 'Payment to ' || s.name, p.id, 'OUT', p.method::text, p.amount, p."paidAt" FROM "SupplierPayment" p JOIN "Supplier" s ON s.id = p."supplierId"
      WHERE p."accountId" IS NULL AND p."reversalOfId" IS NULL AND NOT EXISTS (SELECT 1 FROM "SupplierPayment" x WHERE x."reversalOfId" = p.id)
    UNION ALL SELECT 'expense', e.id, 'Expense, ' || e.category, e.id, 'OUT', e."paymentMethod"::text, e.amount, LEAST((e.date::timestamp + interval '12 hours') AT TIME ZONE 'Asia/Dhaka', now()) FROM "Expense" e WHERE e.status = 'APPROVED' AND e."deletedAt" IS NULL AND e."accountId" IS NULL
    UNION ALL SELECT 'payment', m.id, 'Online payment', m."orderId", 'IN', NULL, m.amount, COALESCE((SELECT min(t."createdAt") FROM "PaymentTransaction" t WHERE t."paymentId" = m.id AND t.type = 'VALIDATE' AND t.status = 'VALID'), m."updatedAt")
      FROM "Payment" m WHERE m.provider <> 'cod' AND m.status = 'PAID' AND NOT EXISTS (SELECT 1 FROM "AccountTransaction" x WHERE x."referenceType" = 'payment' AND x."referenceId" = m.id)
  ),
  u AS (SELECT r.* FROM r CROSS JOIN w LEFT JOIN g ON true LEFT JOIN "FinancialAccount" d ON d."isActive" AND d."defaultForMethod"::text = r.method WHERE (r.at AT TIME ZONE 'Asia/Dhaka')::date >= COALESCE(CASE WHEN r.type = 'payment' THEN g."openingDate" ELSE d."openingDate" END, w.first))`;

@Injectable()
export class UnplacedService {
  constructor(private readonly db: PrismaService) {}

  async count() { return (await this.db.$queryRaw<{ n: number }[]>(Prisma.sql`${UNPLACED} SELECT count(*)::int AS n FROM u`))[0]!.n; }

  /** Oldest first. `totalAmount` is money in less money out. */
  async list(p: Paging): Promise<MoneyPage<UnplacedDTO>> {
    const [[sum], rows] = await Promise.all([
      this.db.$queryRaw<{ n: number; total: string }[]>(Prisma.sql`${UNPLACED} SELECT count(*)::int AS n, COALESCE(sum(CASE WHEN direction = 'IN' THEN amount ELSE -amount END), 0)::text AS total FROM u`),
      this.db.$queryRaw<Row[]>(Prisma.sql`${UNPLACED} SELECT type, id, label, ref, direction, method, amount::text AS amount, at FROM u ORDER BY at, type, id LIMIT ${p.perPage} OFFSET ${(p.page - 1) * p.perPage}`),
    ]);
    const href = (r: Row) => (r.type === 'cash-receipt' ? `/cash-receipts/${r.ref}/voucher` : r.type === 'supplier-payment' ? `/supplier-payments/${r.ref}/receipt` : r.type === 'expense' ? '/expenses' : `/orders/${r.ref}`);
    return { ...paged(rows.map((r) => ({ type: r.type, id: r.id, label: r.label, href: href(r), direction: r.direction, method: r.method, amount: fromMinor(toMinor(r.amount)), at: r.at.toISOString() })), sum!.n, p), totalAmount: fromMinor(toMinor(sum!.total)) };
  }

  /** Puts one record in a wallet on the day its money moved. The record is locked, so two people cannot place it twice. */
  async place(b: PlaceInWalletInput, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const taken = () => new ConflictException('This is already in a wallet, or was cancelled meanwhile');
      const lock = (table: string) => tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(`"${table}"`)} WHERE id = ${b.id} FOR UPDATE`);
      // Rejecting an Advance, cancelling a Refund and confirming a payment all work behind the order's lock, so placing one waits its turn there too.
      const lockOrder = async (found: { orderId: string } | null) => { if (!found) throw new NotFoundException(); await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${found.orderId} FOR UPDATE`); };
      const base = { accountId: b.accountId, referenceType: b.type, referenceId: b.id, actorId };
      let amount: string;
      switch (b.type) {
        case 'advance': {
          await lockOrder(await tx.advance.findUnique({ where: { id: b.id }, select: { orderId: true } })); const x = await tx.advance.findUnique({ where: { id: b.id }, include: { order: { select: { number: true } } } });
          if (!x) throw new NotFoundException(); if (x.status !== 'VERIFIED' || x.accountId) throw taken();
          await postAccountTx(tx, { ...base, direction: 'IN', category: 'ADVANCE', amount: minorOf(x.amount), referenceNumber: orderNumber(x.order.number), note: `Advance ${x.transactionId}`, occurredAt: x.verifiedAt ?? x.createdAt });
          await tx.advance.update({ where: { id: b.id }, data: { accountId: b.accountId } }); amount = x.amount.toFixed(2); break;
        }
        case 'refund': {
          await lockOrder(await tx.refund.findUnique({ where: { id: b.id }, select: { orderId: true } })); const x = await tx.refund.findUnique({ where: { id: b.id }, include: { order: { select: { number: true } } } });
          if (!x) throw new NotFoundException(); if (x.status !== 'PAID' || x.accountId) throw taken();
          await postAccountTx(tx, { ...base, direction: 'OUT', category: 'REFUND', amount: minorOf(x.amount), referenceNumber: orderNumber(x.order.number), note: `Refund ${x.reference ?? ''}`.trim(), occurredAt: x.paidAt ?? x.createdAt });
          await tx.refund.update({ where: { id: b.id }, data: { accountId: b.accountId } }); amount = x.amount.toFixed(2); break;
        }
        case 'cash-receipt': {
          const at = await tx.partnerPayment.findUnique({ where: { id: b.id }, select: { partnerId: true } }); if (!at) throw new NotFoundException();
          // The same lock a reversal takes.
          await tx.$queryRaw(Prisma.sql`SELECT id FROM "DeliveryPartner" WHERE id = ${at.partnerId} FOR UPDATE`);
          const x = await tx.partnerPayment.findUniqueOrThrow({ where: { id: b.id }, include: { partner: { select: { name: true } }, reversedBy: { select: { id: true } } } });
          if (x.accountId || x.reversalOfId || x.reversedBy) throw taken();
          await postAccountTx(tx, { ...base, direction: 'IN', category: 'CASH_RECEIPT', amount: minorOf(x.amount), referenceNumber: voucherNumber(x.number!), note: `From ${x.partner.name}`, occurredAt: x.receivedAt });
          await tx.partnerPayment.update({ where: { id: b.id }, data: { accountId: b.accountId } }); amount = x.amount.toFixed(2); break;
        }
        case 'supplier-payment': {
          await lock('SupplierPayment'); const x = await tx.supplierPayment.findUnique({ where: { id: b.id }, include: { supplier: { select: { name: true } }, purchase: { select: { number: true } }, reversedBy: { select: { id: true } } } });
          if (!x) throw new NotFoundException(); if (x.accountId || x.reversalOfId || x.reversedBy) throw taken();
          await postAccountTx(tx, { ...base, direction: 'OUT', category: 'SUPPLIER_PAYMENT', amount: minorOf(x.amount), referenceNumber: x.purchase ? purchaseNumber(x.purchase.number) : x.reference, note: `To ${x.supplier.name}`, occurredAt: x.paidAt });
          await tx.supplierPayment.update({ where: { id: b.id }, data: { accountId: b.accountId } }); amount = x.amount.toFixed(2); break;
        }
        case 'expense': {
          await lock('Expense'); const x = await tx.expense.findUnique({ where: { id: b.id } });
          if (!x) throw new NotFoundException(); if (x.status !== 'APPROVED' || x.deletedAt || x.accountId) throw taken();
          await postAccountTx(tx, { ...base, direction: 'OUT', category: 'EXPENSE', amount: minorOf(x.amount), referenceNumber: x.category, note: `${x.category}, paid by ${x.paidBy}`, occurredAt: new Date(Math.min(Date.parse(`${x.date.toISOString().slice(0, 10)}T12:00:00+06:00`), Date.now())) });
          await tx.expense.update({ where: { id: b.id }, data: { accountId: b.accountId } }); amount = x.amount.toFixed(2); break;
        }
        case 'payment': {
          await lockOrder(await tx.payment.findUnique({ where: { id: b.id }, select: { orderId: true } })); const x = await tx.payment.findUnique({ where: { id: b.id }, include: { order: { select: { number: true } }, transactions: { where: { type: 'VALIDATE', status: 'VALID' }, orderBy: { createdAt: 'asc' }, take: 1 } } });
          if (!x) throw new NotFoundException(); if (x.status !== 'PAID' || (await tx.accountTransaction.count({ where: { referenceType: 'payment', referenceId: b.id } }))) throw taken();
          const t = x.transactions[0]; await postPayment(tx, b.accountId, { paymentId: b.id, orderNumber: orderNumber(x.order.number), amount: minorOf(x.amount), storeAmount: (t?.payload as { store_amount?: unknown } | null)?.store_amount }, t?.createdAt ?? x.updatedAt, actorId);
          amount = x.amount.toFixed(2); break;
        }
      }
      return { ...b, amount };
    });
  }
}
