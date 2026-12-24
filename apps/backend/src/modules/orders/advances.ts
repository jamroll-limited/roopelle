import { fromMinor, toMinor } from '@roopelle/shared';
import type { Prisma } from '../../generated/prisma/client.js';

type Money = Prisma.Decimal;
const minor = (d: Money) => toMinor(d.toFixed(2));

/** Add this to the `include` of any query that goes on to call cashToCollect: only a VERIFIED Advance lowers the cash to collect. */
export const verifiedAdvances = { where: { status: 'VERIFIED' }, select: { amount: true } } as const;

/** What the verified Advances add up to, in minor units. */
export const verifiedTotal = (advances?: { amount: Money }[]) => (advances ?? []).reduce((s, a) => s + minor(a.amount), 0);

export interface MoneyOrder {
  status: string; paymentStatus: string; paymentMethod: string; grandTotal: Money; outcomeTotal: Money | null; cashCollected: Money | null;
  consignment: { collectedAmount: Money | null } | null;
  pathaoPayoutLines: { collected: Money }[];
  advances: { status: string; amount: Money }[];
  refunds: { status: string; amount: Money }[];
}

/**
 * What an order has taken in and given back, in minor units: `paid` is the verified Advances, the whole total of an online order the gateway
 * confirmed, and the cash a Delivery man or Pathao collected. Refund records, paid or still to pay (`reservedMinor`), cannot pass it. `netSale` is the sale
 * (the kept total after a Partial delivery; nothing for a Returned, Cancelled or Rejected order) less the Refund records already paid, never below zero.
 */
export function moneyFigures(o: MoneyOrder) {
  const advances = verifiedTotal(o.advances.filter((a) => a.status === 'VERIFIED'));
  const online = o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID' ? minor(o.grandTotal) : 0;
  // One collection, not two: prefer the posted figure over the event, as in the shipment report.
  const cash = o.paymentMethod === 'cod' ? (o.cashCollected ?? o.pathaoPayoutLines[0]?.collected ?? o.consignment?.collectedAmount) : null;
  const paid = advances + online + (cash ? minor(cash) : 0);
  const refunded = verifiedTotal(o.refunds.filter((r) => r.status === 'PAID'));
  const reserved = refunded + verifiedTotal(o.refunds.filter((r) => r.status === 'PENDING'));
  const sale = ['RETURNED', 'CANCELLED', 'REJECTED'].includes(o.status) ? 0 : minor(o.outcomeTotal ?? o.grandTotal);
  return {
    verifiedAdvances: fromMinor(advances), refunded: fromMinor(refunded), refundable: fromMinor(Math.max(0, paid - reserved)),
    netSale: fromMinor(Math.max(0, sale - refunded)), paid, reservedMinor: reserved,
  };
}
