'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { CartDTO } from '@roopelle/shared';
import Link from 'next/link';
import { api } from '@/lib/client';
import { CartLine } from './cart-drawer';
import { Field, Form } from './form';
import { LocationPicker } from './location-picker';
import { useStore } from './store-provider';

export function Totals({ cart }: { cart: CartDTO }) {
  const row = (l: string, v: string, id: string) => <div className="flex justify-between py-2"><dt>{l}</dt><dd className="text-ink tabular-nums" data-testid={id}>{v}</dd></div>;
  return <dl>{row('Subtotal', formatBDT(cart.subtotal), 'subtotal')}{cart.discount && row(`Discount: ${cart.discount.name}`, `−${formatBDT(cart.discount.amount)}`, 'auto-discount')}{cart.coupon && row(`Coupon ${cart.coupon.code}`, cart.coupon.freeShipping ? 'Free delivery' : `−${formatBDT(cart.coupon.discount)}`, 'discount')}{row('Delivery', cart.shippingTotal === null ? 'Choose a district' : Number(cart.shippingTotal) === 0 ? 'Free' : formatBDT(cart.shippingTotal), 'shipping')}{Number(cart.packagingTotal) > 0 && row(`Packaging: ${cart.packagingOptions.find((p) => p.id === cart.selectedPackagingId)?.name ?? ''}`, formatBDT(cart.packagingTotal), 'packaging')}<div className="mt-2 flex justify-between border-t border-line pt-4 text-lg font-semibold text-ink"><dt>Total</dt><dd className="tabular-nums" data-testid="total">{formatBDT(cart.grandTotal)}</dd></div></dl>;
}
export function CouponBox({ cart }: { cart: CartDTO }) {
  const { setCart, notify } = useStore();
  if (cart.coupon) return <p className="flex items-center justify-between bg-soft px-4 py-2 text-ink"><span>Coupon <b>{cart.coupon.code}</b> applied</span><button type="button" className="min-h-11 underline" onClick={() => api<CartDTO>('/cart/coupon', 'DELETE').then(setCart, (e) => notify(e.message))}>Remove</button></p>;
  return <Form className="grid grid-cols-[1fr_auto] items-end gap-2 *:data-[x]:col-span-2 [&>p]:col-span-2 [&>p]:order-last" submit="Apply" onSubmit={async (v) => setCart(await api<CartDTO>('/cart/coupon', 'POST', { code: v.code }))}><Field name="code" label="Coupon code" autoComplete="off" /></Form>;
}
export function CartView() {
  const { cart, ready, setCart, notify } = useStore();
  if (!ready) return <div aria-busy className="h-64 animate-pulse bg-soft" />;
  if (!cart?.items.length) return <div className="py-12 text-center"><p className="mb-6 text-lg text-ink">Your cart is currently empty.</p><Link href="/shop" className="btn">Browse products</Link></div>;
  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_380px]"><div><ul className="border-t border-line">{cart.items.map((l) => <CartLine key={l.id} line={l} />)}</ul></div>
      <aside className="grid h-fit gap-6 border border-line p-6" aria-label="Order summary"><CouponBox cart={cart} />{cart.couponError && <p role="alert" className="text-brand">{cart.couponError}</p>}
        <div className="grid gap-4"><LocationPicker district={cart.district ?? ''} policeStationId={cart.policeStationId ?? ''} onChange={(v) => api<CartDTO>('/cart/shipping', 'PUT', v.policeStationId ? { policeStationId: v.policeStationId } : { district: v.district }).then(setCart, (x) => notify(x.message))} /></div>
        <Totals cart={cart} />{cart.issues.length > 0 ? <p role="alert" className="text-brand">Some items are unavailable. Update or remove them to continue.</p> : <Link href="/checkout" className="btn">Proceed to checkout</Link>}</aside></div>
  );
}
