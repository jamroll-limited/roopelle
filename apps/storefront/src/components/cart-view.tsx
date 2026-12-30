'use client';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import type { CartDTO } from '@roopelle/shared';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { api } from '@/lib/client';
import { trackViewCart } from '@/lib/tracking';
import { CartLine } from './cart-drawer';
import { Field, Form } from './form';
import { useStore } from './store-provider';

/** The cart's totals: delivery is left out here, because the delivery address is chosen at checkout. */
export function Totals({ cart }: { cart: CartDTO }) {
  const row = (l: string, v: string, id: string) => <div className="flex justify-between py-2"><dt>{l}</dt><dd className="text-ink tabular-nums" data-testid={id}>{v}</dd></div>;
  return <dl>{row('Subtotal', formatBDT(cart.subtotal), 'subtotal')}{cart.discount && row(`Discount: ${cart.discount.name}`, `−${formatBDT(cart.discount.amount)}`, 'auto-discount')}{cart.coupon && row(`Coupon ${cart.coupon.code}`, cart.coupon.freeShipping ? 'Free delivery' : `−${formatBDT(cart.coupon.discount)}`, 'discount')}{Number(cart.packagingTotal) > 0 && row(`Packaging: ${cart.packagingOptions.find((p) => p.id === cart.selectedPackagingId)?.name ?? ''}`, formatBDT(cart.packagingTotal), 'packaging')}<div className="mt-2 flex justify-between border-t border-line pt-4 text-lg font-semibold text-ink"><dt>Total</dt><dd className="tabular-nums" data-testid="total">{formatBDT(fromMinor(toMinor(cart.grandTotal) - toMinor(cart.shippingTotal ?? '0')))}</dd></div><p className="pt-2 text-sm">Delivery charge is added at checkout.</p></dl>;
}
export function CouponBox({ cart }: { cart: CartDTO }) {
  const { send, notify } = useStore();
  if (cart.coupon) return <p className="flex items-center justify-between bg-soft px-4 py-2 text-ink"><span>Coupon <b>{cart.coupon.code}</b> applied</span><button type="button" className="min-h-11 underline" onClick={() => { send(() => api<CartDTO>('/cart/coupon', 'DELETE')).catch((e: Error) => notify(e.message)); }}>Remove</button></p>;
  return <Form className="grid grid-cols-[1fr_auto] items-end gap-2 *:data-[x]:col-span-2 [&>p]:col-span-2 [&>p]:order-last" submit="Apply" onSubmit={(v) => send(() => api<CartDTO>('/cart/coupon', 'POST', { code: v.code }))}><Field name="code" label="Coupon code" autoComplete="off" /></Form>;
}
export function CartView() {
  const { cart, ready, adding } = useStore();
  const viewed = useRef(false);
  useEffect(() => {
    if (!ready || !cart?.items.length || viewed.current) return;
    viewed.current = true;
    trackViewCart(
      cart.items.map((i, index) => ({ id: i.sku || i.variantId || i.productId, name: i.name, variant: i.variantName, price: Number(i.unitPrice), quantity: i.quantity, index })),
      Number(cart.subtotal),
    );
  }, [ready, cart]);
  if (!ready || (adding > 0 && !cart?.items.length)) return <div aria-busy className="h-64 animate-pulse bg-soft" />;
  if (!cart?.items.length) return <div className="py-12 text-center"><p className="mb-6 text-lg text-ink">Your cart is currently empty.</p><Link href="/shop" className="btn">Browse products</Link></div>;
  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_380px]"><div><ul className="border-t border-line">{cart.items.map((l) => <CartLine key={l.id} line={l} />)}</ul></div>
      <aside className="grid h-fit gap-6 border border-line p-6" aria-label="Order summary"><CouponBox cart={cart} />{cart.couponError && <p role="alert" className="text-brand">{cart.couponError}</p>}
        <Totals cart={cart} />{cart.issues.length > 0 ? <p role="alert" className="text-brand">Some items are unavailable. Update or remove them to continue.</p> : <Link href="/checkout" className="btn">Proceed to checkout</Link>}</aside></div>
  );
}
