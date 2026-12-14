import { toMinor } from '@roopelle/shared';
import type { Tx } from '../../infra/prisma.service.js';
import { percentDiscount } from './discount.js';

export interface CouponLine { productId: string; categoryPaths: { id: string; ancestorIds: string[] }[]; lineMinor: number; onSale: boolean }
export type CouponResult = { ok: true; couponId: string; code: string; description: string | null; discountMinor: number; freeShipping: boolean } | { ok: false; error: string };

export async function evaluateCoupon(db: Tx, code: string, lines: CouponLine[], who: { userId?: string; email?: string | null; phone?: string }, now = new Date()): Promise<CouponResult> {
  const c = await db.coupon.findUnique({ where: { code } });
  if (!c || !c.isActive) return { ok: false, error: 'This coupon code is not valid' };
  if (c.startsAt && c.startsAt > now) return { ok: false, error: 'This coupon is not active yet' };
  if (c.endsAt && c.endsAt <= now) return { ok: false, error: 'This coupon has expired' };
  if (c.usageLimit !== null && c.usedCount >= c.usageLimit) return { ok: false, error: 'This coupon has reached its usage limit' };
  const subtotal = lines.reduce((s, l) => s + l.lineMinor, 0);
  if (c.minSubtotal && subtotal < toMinor(c.minSubtotal)) return { ok: false, error: `Spend at least ৳${c.minSubtotal.toFixed(2)} to use this coupon` };
  const owners = [...(who.userId ? [{ userId: who.userId }] : []), ...(who.email ? [{ email: who.email }] : []), ...(who.phone ? [{ phone: who.phone }] : [])];
  if (c.usageLimitPerCustomer !== null && owners.length) {
    const used = await db.couponUsage.count({ where: { couponId: c.id, OR: owners } });
    if (used >= c.usageLimitPerCustomer) return { ok: false, error: 'You have already used this coupon' };
  }
  const restricted = c.productIds.length > 0 || c.categoryIds.length > 0;
  const eligible = lines.filter((l) => (!c.excludeSaleItems || !l.onSale) && (!restricted || c.productIds.includes(l.productId) || l.categoryPaths.some((p) => c.categoryIds.includes(p.id) || p.ancestorIds.some((a) => c.categoryIds.includes(a)))));
  const base = eligible.reduce((s, l) => s + l.lineMinor, 0);
  if (!eligible.length) return { ok: false, error: 'This coupon does not apply to the items in your cart' };
  let discount = c.type === 'PERCENT' ? percentDiscount(base, c.value) : c.type === 'FIXED' ? toMinor(c.value) : 0;
  if (c.maxDiscount) discount = Math.min(discount, toMinor(c.maxDiscount));
  return { ok: true, couponId: c.id, code: c.code, description: c.description, discountMinor: Math.min(discount, base), freeShipping: c.type === 'FREE_SHIPPING' };
}
