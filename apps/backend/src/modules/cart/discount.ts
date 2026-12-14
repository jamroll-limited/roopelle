import { toMinor } from '@roopelle/shared';
import type { Tx } from '../../infra/prisma.service.js';

export interface DiscountRule { name: string; minSubtotal: { toString(): string }; type: 'PERCENT' | 'FIXED'; value: { toString(): string }; maxDiscount: { toString(): string } | null }
export interface DiscountResult { name: string; amountMinor: number }

/** Decimal(12,2) in poisha times basis points can exceed Number's safe integer range. */
export function percentDiscount(baseMinor: number, percent: DiscountRule['value']): number {
  const basisPoints = toMinor(percent);
  return Number((BigInt(baseMinor) * BigInt(basisPoints) + 5_000n) / 10_000n);
}

/**
 * The one automatic Discount for an items total: of the active rules whose minimum the total reaches (equal counts), the one giving the
 * largest amount; a tie goes to the higher minimum, then the name. The amount never exceeds the items total. None when no rule gives anything.
 */
export function pickDiscount(rules: DiscountRule[], subtotalMinor: number): DiscountResult | null {
  const best = rules
    .filter((r) => subtotalMinor >= toMinor(r.minSubtotal))
    .map((r) => {
      const raw = r.type === 'PERCENT' ? percentDiscount(subtotalMinor, r.value) : toMinor(r.value);
      const capped = r.type === 'PERCENT' && r.maxDiscount ? Math.min(raw, toMinor(r.maxDiscount)) : raw;
      return { name: r.name, min: toMinor(r.minSubtotal), amountMinor: Math.min(capped, subtotalMinor) };
    })
    .filter((r) => r.amountMinor > 0)
    .sort((a, b) => b.amountMinor - a.amountMinor || b.min - a.min || a.name.localeCompare(b.name))[0];
  return best ? { name: best.name, amountMinor: best.amountMinor } : null;
}

export async function activeDiscount(db: Tx, subtotalMinor: number): Promise<DiscountResult | null> {
  return pickDiscount(await db.orderDiscount.findMany({ where: { isActive: true } }), subtotalMinor);
}
