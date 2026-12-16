import { BadRequestException } from '@nestjs/common';
import { fromMinor, toMinor, type DeliveryOutcomeInput } from '@roopelle/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { verifiedTotal } from './advances.js';

export type OutcomeStatus = 'DELIVERED' | 'PARTIAL_DELIVERY' | 'RETURNED';
/** The statuses that carry a delivery outcome. Final: only a Manager changes one (OrdersService.changeOutcomeIn). */
export const OUTCOME_STATUSES: readonly string[] = ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'];

type Money = Prisma.Decimal;
export interface OutcomeOrder {
  paymentStatus: string; subtotal: Money; discountTotal: Money; shippingTotal: Money; packagingTotal: Money; taxTotal: Money; grandTotal: Money;
  items: { id: string; quantity: number; lineTotal: Money }[];
  /** The VERIFIED Advances (advances.ts `verifiedAdvances`): what the Customer already paid, so the Delivery man takes only the rest. */
  advances?: { amount: Money }[];
}
export interface Settled {
  status: OutcomeStatus;
  kept: { itemId: string; keptQuantity: number }[];
  /** What the Customer is charged for what they kept, in 2-place money. */
  total: string;
  /** What the Delivery man should take at the door: nothing for an order already paid, else `total`. */
  expectedCash: string;
  cashCollected: string;
}

const fail = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });
const minor = (d: Money) => toMinor(d.toFixed(2));

// A product of two Decimal(12,2) amounts in poisha can exceed Number's integer precision.
function prorate(amount: number, part: number, whole: number) {
  const denominator = BigInt(whole);
  return Number((BigInt(amount) * BigInt(part) + denominator / 2n) / denominator);
}

/**
 * The total to collect after a Partial delivery. Kept lines are charged at their line total pro rata to the kept quantity; the order discount
 * is shared by the kept share of the items total; the delivery charge, packaging and tax are charged in full, since the parcel was still
 * delivered and packed. All in minor units, each proration rounded to the nearest poisha.
 */
export function partialTotal(o: OutcomeOrder, kept: Map<string, number>): number {
  let keptSubtotal = 0; let keptUnits = 0; let ordered = 0;
  for (const item of o.items) {
    const n = kept.get(item.id);
    if (n === undefined) throw fail('lines', 'Give the kept quantity of every line');
    if (n < 0 || item.quantity <= 0) throw fail('lines', 'Invalid quantity for a Partial delivery');
    if (n > item.quantity) throw fail('lines', `Kept quantity cannot be more than the ${item.quantity} ordered`);
    keptUnits += n;
    ordered += item.quantity;
    keptSubtotal += prorate(minor(item.lineTotal), n, item.quantity);
  }
  if (keptUnits === 0) throw fail('lines', 'Nothing was kept: mark the order Returned');
  if (keptUnits === ordered) throw fail('lines', 'Everything was kept: mark the order Delivered');
  const subtotal = minor(o.subtotal);
  const discount = subtotal > 0 ? prorate(minor(o.discountTotal), keptSubtotal, subtotal) : 0;
  return keptSubtotal - discount + minor(o.shippingTotal) + minor(o.packagingTotal) + minor(o.taxTotal);
}

/** Checks what the Delivery man reported against the order and works out the figures to store. Throws a field error (400) when it does not hold together. */
export function settleOutcome(o: OutcomeOrder, input: DeliveryOutcomeInput): Settled {
  let kept: Map<string, number>;
  let total: number;
  if (input.outcome === 'DELIVERED') { kept = new Map(o.items.map((i) => [i.id, i.quantity])); total = minor(o.grandTotal); }
  else if (input.outcome === 'RETURNED') { kept = new Map(o.items.map((i) => [i.id, 0])); total = 0; }
  else {
    kept = new Map();
    for (const l of input.lines) {
      const item = o.items.find((i) => i.id === l.itemId);
      if (!item) throw fail('lines', 'A line does not belong to this order');
      if (kept.has(l.itemId)) throw fail('lines', 'A line is listed twice');
      kept.set(l.itemId, l.keptQuantity);
    }
    total = partialTotal(o, kept);
  }
  const expected = o.paymentStatus === 'PAID' ? 0 : Math.max(0, total - verifiedTotal(o.advances));
  const cash = toMinor(input.cashCollected);
  if (cash > expected) throw fail('cashCollected', expected ? `Cash collected cannot be more than ${fromMinor(expected)} to collect` : 'Nothing is to be collected on this order');
  return { status: input.outcome, kept: o.items.map((i) => ({ itemId: i.id, keptQuantity: kept.get(i.id) ?? 0 })), total: fromMinor(total), expectedCash: fromMinor(expected), cashCollected: fromMinor(cash) };
}
