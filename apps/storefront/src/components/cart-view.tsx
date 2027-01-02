'use client';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import type { CartDTO, CartLineDTO } from '@roopelle/shared';
import { X } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { api } from '@/lib/client';
import { trackViewCart } from '@/lib/tracking';
import { Quantity } from './cart-drawer';
import { Field, Form } from './form';
import { useStore } from './store-provider';

/** The cart's totals: delivery is left out here, because the delivery address is chosen at checkout. */
export function Totals({ cart }: { cart: CartDTO }) {
  const row = (l: string, v: string, id: string) => <div className="flex justify-between py-2"><dt>{l}</dt><dd className="text-ink tabular-nums" data-testid={id}>{v}</dd></div>;
  return <div><dl>{row('Subtotal', formatBDT(cart.subtotal), 'subtotal')}{cart.discount && row(`Discount: ${cart.discount.name}`, `−${formatBDT(cart.discount.amount)}`, 'auto-discount')}{cart.coupon && row(`Coupon ${cart.coupon.code}`, cart.coupon.freeShipping ? 'Free delivery' : `−${formatBDT(cart.coupon.discount)}`, 'discount')}{Number(cart.packagingTotal) > 0 && row(`Packaging: ${cart.packagingOptions.find((p) => p.id === cart.selectedPackagingId)?.name ?? ''}`, formatBDT(cart.packagingTotal), 'packaging')}<div className="mt-2 flex justify-between border-t border-line pt-4 text-lg font-semibold text-ink"><dt>Total</dt><dd className="tabular-nums" data-testid="total">{formatBDT(fromMinor(toMinor(cart.grandTotal) - toMinor(cart.shippingTotal ?? '0')))}</dd></div></dl><p className="pt-2 text-sm">Delivery charge is added at checkout.</p></div>;
}
export function CouponBox({ cart }: { cart: CartDTO }) {
  const { send, notify } = useStore();
  if (cart.coupon) return <p className="flex items-center justify-between bg-soft px-4 py-2 text-ink"><span>Coupon <b>{cart.coupon.code}</b> applied</span><button type="button" className="min-h-11 underline" onClick={() => { send(() => api<CartDTO>('/cart/coupon', 'DELETE')).catch((e: Error) => notify(e.message)); }}>Remove</button></p>;
  return <Form className="grid gap-2.5" onSubmit={(v) => send(() => api<CartDTO>('/cart/coupon', 'POST', { code: v.code }))}>{({ busy, error }) => <><div className="flex items-start gap-2.5 [&_.field]:min-h-[42px] [&_.field]:border-rule [&_.field]:py-2 [&_.field::placeholder]:text-[#6f6e7e] [&_.label]:sr-only [&>div]:min-w-0 [&>div]:flex-1 sm:[&>div]:max-w-[230px]"><Field name="code" label="Coupon code" placeholder="Coupon code" autoComplete="off" /><button className="btn min-h-[42px] px-5 font-medium" disabled={busy}>Apply coupon</button></div>{error}</>}</Form>;
}
/** The columns of the cart table, shared by its heading and its lines: remove, picture, product, price, quantity, subtotal. */
const COLUMNS = 'md:grid-cols-[40px_72px_minmax(0,1fr)_80px_86px_88px] md:gap-x-4';
const Cell = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="col-start-2 flex min-h-8 items-center justify-between gap-3 md:col-start-auto md:min-h-0 md:last:justify-end"><span className="font-semibold text-ink md:sr-only">{label}</span>{children}</div>;
/** One product: a table row, or on a phone its picture with the figures named underneath. */
function Row({ line }: { line: CartLineDTO }) {
  const { setQuantity } = useStore(); const change = (q: number) => setQuantity(line.id, q);
  const opts = Object.entries(line.attributes).map(([k, v]) => `${k}: ${v}`).join(', ');
  return (
    <li className={`relative grid grid-cols-[72px_minmax(0,1fr)] gap-x-4 gap-y-2 border-b border-rule py-6 md:items-center ${COLUMNS}`} data-testid="cart-line">
      <button type="button" onClick={() => change(0)} className="absolute top-3.5 -right-3 grid size-11 place-items-center text-ink hover:text-brand md:static md:size-10" aria-label={`Remove ${line.name}`}><X size={18} strokeWidth={1.25} aria-hidden /></button>
      <div className="relative row-span-4 size-18 md:row-span-1">{line.image && <Image src={line.image.url} alt="" fill sizes="72px" className="object-contain" />}</div>
      <div className="min-w-0 pr-8 md:pr-2"><Link href={`/product/${line.slug}`} className="leading-[23px] font-semibold text-ink hover:text-brand">{line.name}</Link>
        {opts && <p className="text-sm">{opts}</p>}{line.issue && <p className="text-sm font-semibold text-brand">{line.issue}</p>}</div>
      <Cell label="Price"><span className="tabular-nums">{formatBDT(line.unitPrice)}</span></Cell>
      <Cell label="Quantity"><Quantity split value={line.quantity} max={line.maxPurchasable} onChange={change} label={`Quantity of ${line.name}`} /></Cell>
      <Cell label="Subtotal"><span className="font-semibold text-brand tabular-nums">{formatBDT(line.lineTotal)}</span></Cell>
    </li>
  );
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
    <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_340px]"><div>
      <div aria-hidden className={`hidden border-b-2 border-rule pb-4 font-semibold text-ink md:grid ${COLUMNS}`}><span className="col-start-3">Product</span><span>Price</span><span>Quantity</span><span className="text-right">Subtotal</span></div>
      <ul className="border-t border-rule md:border-t-0">{cart.items.map((l) => <Row key={l.id} line={l} />)}</ul>
      <div className="mt-[30px] grid gap-2.5"><CouponBox cart={cart} />{cart.couponError && <p role="alert" className="text-brand">{cart.couponError}</p>}</div></div>
      <aside className="grid h-fit gap-6 border border-rule p-6 md:ml-auto md:w-[340px]" aria-label="Order summary">
        <Totals cart={cart} />{cart.issues.length > 0 ? <p role="alert" className="text-brand">Some items are unavailable. Update or remove them to continue.</p> : <Link href="/checkout" className="btn">Proceed to checkout</Link>}</aside></div>
  );
}
