import { toMinor } from '@roopelle/shared';

interface Priced { regularPrice: { toString(): string }; salePrice: { toString(): string } | null; saleStartsAt: Date | null; saleEndsAt: Date | null }
interface Stocked { quantity: number; trackInventory: boolean; allowBackorder: boolean }

/** The single definition of "current price". Used by listings, cart and checkout. */
export function currentPrice(v: Priced, now = new Date()) {
  const regular = toMinor(v.regularPrice);
  const sale = v.salePrice === null ? null : toMinor(v.salePrice);
  const onSale = sale !== null && sale < regular && (!v.saleStartsAt || v.saleStartsAt <= now) && (!v.saleEndsAt || v.saleEndsAt > now);
  return { price: onSale ? sale : regular, regular, onSale };
}
export function availableQuantity(inv: Stocked | null): number {
  if (!inv) return 0;
  if (!inv.trackInventory || inv.allowBackorder) return 99;
  return Math.max(0, Math.min(99, inv.quantity));
}
