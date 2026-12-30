import { NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import type { Tx } from '../../infra/prisma.service.js';

/**
 * Posting to the Partner ledger (prisma/partner-ledger.prisma) and the per-order balances a Cash receipt pays off. These are plain functions that take the
 * caller's transaction, so an outcome, a Missing goods record or a Cash receipt commits together with its ledger entries (and OrdersService can use them
 * without a service cycle). Entries are only ever added: a correction is an opposite entry. Every entry except a Cash receipt's carries an `orderId` (the
 * DELIVERY_CHARGE of ticket 21 must too), which is what makes `balance = sum of order balances - unallocated credit` hold.
 */
export const voucherNumber = (n: number) => `CR-${n}`;
const OUTCOME_LABEL: Record<string, string> = { DELIVERED: 'Delivered', PARTIAL_DELIVERY: 'Partial delivery', RETURNED: 'Returned' };
const sum = (d: Prisma.Decimal | null | undefined) => (d ? toMinor(d.toFixed(2)) : 0);

/** The Delivery partner an order is with: the accepted Handover's partner, else a directly assigned Delivery partner (`customDeliveryPartnerId`); null for Pathao or unassigned. */
export async function partnerOfOrder(tx: Tx, orderId: string): Promise<string | null> {
  const h = await tx.handoverItem.findFirst({ where: { orderId, flagged: false, handover: { status: 'ACCEPTED' } }, select: { handover: { select: { partnerId: true } } } });
  if (h) return h.handover.partnerId;
  const o = await tx.order.findUnique({ where: { id: orderId }, select: { customDeliveryPartnerId: true } });
  return o?.customDeliveryPartnerId ?? null;
}

/**
 * The Delivery partner each order is with, for orders asked about together: the one whose accepted Handover carried it, else a directly assigned Delivery partner,
 * else Pathao for an order booked with a Pathao Consignment (which has no Handover and no ledger). Orders nobody carried are missing from the map.
 */
export async function deliveryPartnersOf(tx: Tx, orderIds: string[]): Promise<Map<string, { id: string; name: string }>> {
  const out = new Map<string, { id: string; name: string }>();
  if (!orderIds.length) return out;
  const carried = await tx.handoverItem.findMany({ where: { orderId: { in: orderIds }, flagged: false, handover: { status: 'ACCEPTED' } }, orderBy: { id: 'asc' }, select: { orderId: true, handover: { select: { partner: { select: { id: true, name: true } } } } } });
  for (const c of carried) if (!out.has(c.orderId)) out.set(c.orderId, c.handover.partner);
  const directRest = orderIds.filter((id) => !out.has(id));
  if (directRest.length) {
    const direct = await tx.order.findMany({ where: { id: { in: directRest }, customDeliveryPartnerId: { not: null } }, select: { id: true, customDeliveryPartner: { select: { id: true, name: true } } } });
    for (const o of direct) if (o.customDeliveryPartner && !out.has(o.id)) out.set(o.id, o.customDeliveryPartner);
  }
  const rest = orderIds.filter((id) => !out.has(id));
  const pathao = rest.length ? await tx.deliveryPartner.findFirst({ where: { courierCode: 'PATHAO' }, select: { id: true, name: true } }) : null;
  if (pathao) for (const c of await tx.consignment.findMany({ where: { orderId: { in: rest } }, select: { orderId: true } })) out.set(c.orderId, pathao);
  return out;
}

/** Locks the partner row, so two Cash receipts or reversals for him run one after the other and each sees the other's allocations. */
export async function lockPartner(tx: Tx, partnerId: string) {
  const found = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "DeliveryPartner" WHERE id = ${partnerId} FOR UPDATE`);
  if (!found.length) throw new NotFoundException('Delivery partner not found');
}

/**
 * Posts what a Delivery man holds after an outcome: the cash he collected on a Delivered or Partial delivery order. Nothing for an order nobody carried or
 * with no cash taken. On a Manager's change (`changed`) the earlier outcome entries are cancelled by one opposite entry and the new cash is posted, unless
 * the cash is the same, when the ledger already says the right thing.
 */
export async function postOutcome(tx: Tx, o: { orderId: string; orderNumber: string; status: string; cashCollected: string; actorId: string; changed: boolean; note?: string }) {
  const partnerId = await partnerOfOrder(tx, o.orderId);
  if (!partnerId) return;
  const cash = toMinor(o.cashCollected);
  const prior = o.changed ? sum((await tx.partnerLedgerEntry.aggregate({ where: { orderId: o.orderId, partnerId, kind: { in: ['CASH_COLLECTED', 'REVERSAL'] } }, _sum: { amount: true } }))._sum.amount) : 0;
  if (prior === cash) return;
  const base = { partnerId, orderId: o.orderId, createdById: o.actorId };
  if (prior !== 0) await tx.partnerLedgerEntry.create({ data: { ...base, kind: 'REVERSAL', amount: fromMinor(-prior), note: `Outcome of ${o.orderNumber} changed${o.note ? `: ${o.note}` : ''}` } });
  if (cash !== 0) await tx.partnerLedgerEntry.create({ data: { ...base, kind: 'CASH_COLLECTED', amount: fromMinor(cash), note: `Cash collected on ${o.orderNumber} (${OUTCOME_LABEL[o.status] ?? o.status})` } });
}

/** Charges the sale value of goods a Delivery man did not bring back, one entry per Missing goods row. */
export async function postMissingGoods(tx: Tx, m: { partnerId: string; orderId: string; orderNumber: string; missingGoodsId: string; amount: string; quantity: number; productName: string; actorId: string }) {
  await tx.partnerLedgerEntry.create({ data: { partnerId: m.partnerId, orderId: m.orderId, missingGoodsId: m.missingGoodsId, kind: 'MISSING_GOODS', amount: m.amount, note: `Missing goods on ${m.orderNumber}: ${m.quantity} x ${m.productName}`, createdById: m.actorId } });
}

/**
 * Posts one Pathao payout line on its Order: the cash Pathao collected (it holds it), the delivery charge and COD fee it kept, and what it paid out. The four
 * entries sum to zero when the payout is collected minus fees, so the order shows as settled; a payout that differs leaves the difference on the order.
 * Amounts are minor units; a zero part gets no entry (entries are never zero). Pathao has no Handover, so `postOutcome` never posts for its orders.
 */
export async function postPathaoPayout(tx: Tx, p: { partnerId: string; orderId: string; orderNumber: string; invoiceId: string; collected: number; deliveryCharge: number; codFee: number; payout: number; actorId: string | null }) {
  const base = { partnerId: p.partnerId, orderId: p.orderId, createdById: p.actorId };
  const on = `${p.orderNumber} (Pathao invoice ${p.invoiceId})`;
  const parts: [Prisma.PartnerLedgerEntryCreateManyInput['kind'], number, string][] = [
    ['CASH_COLLECTED', p.collected, `Pathao collected cash on ${on}`],
    ['DELIVERY_CHARGE', -p.deliveryCharge, `Pathao delivery charge on ${on}`],
    ['COD_FEE', -p.codFee, `Pathao COD fee on ${on}`],
    ['PATHAO_PAYOUT', -p.payout, `Pathao payout on ${on}`],
  ];
  for (const [kind, amount, note] of parts) if (amount !== 0) await tx.partnerLedgerEntry.create({ data: { ...base, kind, amount: fromMinor(amount), note } });
}

export interface OrderBalance { partnerId: string; orderId: string; /** Entries on the order (what he owes for it), minor units. */ owed: number; /** What Cash receipts have allocated to it. */ paid: number; remaining: number }

/**
 * What each order still owes: the ledger entries that name the order (cash collected, Missing goods, their corrections) minus what Cash receipts allocated
 * to it. Orders at zero are left out; a negative one (a Manager lowered the cash after it was paid) is a credit. One partner, or every partner when none is given.
 */
export async function orderBalances(tx: Tx, partnerId?: string): Promise<OrderBalance[]> {
  const ofEntry = partnerId ? Prisma.sql`AND "partnerId" = ${partnerId}` : Prisma.empty;
  const ofPayment = partnerId ? Prisma.sql`AND p."partnerId" = ${partnerId}` : Prisma.empty;
  const rows = await tx.$queryRaw<{ partnerId: string; orderId: string; owed: string; paid: string }[]>(Prisma.sql`
    SELECT x."partnerId", x."orderId", SUM(x.owed)::text AS owed, SUM(x.paid)::text AS paid FROM (
      SELECT "partnerId", "orderId", amount AS owed, 0::numeric AS paid FROM "PartnerLedgerEntry" WHERE "orderId" IS NOT NULL ${ofEntry}
      UNION ALL
      SELECT p."partnerId", a."orderId", 0::numeric, a.amount FROM "PartnerPaymentAllocation" a JOIN "PartnerPayment" p ON p.id = a."paymentId" WHERE TRUE ${ofPayment}
    ) x GROUP BY x."partnerId", x."orderId" HAVING SUM(x.owed) <> SUM(x.paid)`);
  return rows.map((r) => ({ partnerId: r.partnerId, orderId: r.orderId, owed: toMinor(r.owed), paid: toMinor(r.paid), remaining: toMinor(r.owed) - toMinor(r.paid) }));
}

/** Orders with something still owed (above zero), oldest outcome first, then by order number: the order a Cash receipt pays them off. */
export async function unpaidOrders(tx: Tx, partnerId?: string) {
  const open = (await orderBalances(tx, partnerId)).filter((b) => b.remaining > 0);
  const orders = await tx.order.findMany({ where: { id: { in: open.map((b) => b.orderId) } }, select: { id: true, number: true, outcomeAt: true, placedAt: true } });
  const byId = new Map(orders.map((o) => [o.id, o]));
  return open
    .map((b) => ({ ...b, number: byId.get(b.orderId)!.number, at: byId.get(b.orderId)!.outcomeAt ?? byId.get(b.orderId)!.placedAt }))
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.number - b.number);
}
