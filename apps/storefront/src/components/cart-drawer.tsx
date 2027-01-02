'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { CartLineDTO } from '@roopelle/shared';
import { Minus, Plus, Trash2 } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect } from 'react';
import { trackViewCart } from '@/lib/tracking';
import { Dialog } from './dialog';
import { useStore } from './store-provider';

export function Quantity({ value, max, onChange, label, disabled, small, split }: { value: number; max: number; onChange: (n: number) => void; label: string; disabled?: boolean; small?: boolean; /** A line between each button and the number, as in the cart table. */ split?: boolean }) {
  const size = split ? 'h-full w-11 md:w-[26px]' : small ? 'size-7' : 'size-11'; const icon = split ? { size: 11, strokeWidth: 1.75 } : { size: 15 };
  return (
    <div className={`inline-flex items-center border ${split ? 'h-11 divide-x divide-rule border-rule md:h-[42px]' : small ? 'h-7 border-line' : 'h-11 border-line'}`} role="group" aria-label={label}>
      <button type="button" className={`grid place-items-center ${split ? 'disabled:text-body/30' : 'disabled:opacity-30'} ${size}`} disabled={disabled || value <= 1} onClick={() => onChange(value - 1)} aria-label="Decrease quantity"><Minus {...icon} aria-hidden /></button>
      <span className={`text-center tabular-nums ${split ? 'grid h-full min-w-11 place-items-center px-1 md:min-w-[31px]' : 'min-w-8'}`} aria-live="polite">{value}</span>
      <button type="button" className={`grid place-items-center ${split ? 'disabled:text-body/30' : 'disabled:opacity-30'} ${size}`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)} aria-label="Increase quantity"><Plus {...icon} aria-hidden /></button>
    </div>
  );
}
export function CartLine({ line, onNavigate }: { line: CartLineDTO; onNavigate?: () => void }) {
  const { setQuantity } = useStore(); const change = (q: number) => setQuantity(line.id, q);
  const opts = Object.entries(line.attributes).map(([k, v]) => `${k}: ${v}`).join(', ');
  return (
    <li className="flex gap-4 border-b border-line py-4" data-testid="cart-line">
      <div className="relative size-20 shrink-0 bg-soft">{line.image && <Image src={line.image.url} alt="" fill sizes="80px" className="object-cover" />}</div>
      <div className="min-w-0 flex-1">
        <Link href={`/product/${line.slug}`} onClick={onNavigate} className="font-semibold text-ink hover:text-brand">{line.name}</Link>
        {opts && <p className="text-sm">{opts}</p>}
        {line.issue && <p className="text-sm font-semibold text-brand">{line.issue}</p>}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <Quantity value={line.quantity} max={line.maxPurchasable} onChange={change} label={`Quantity of ${line.name}`} />
          <span className="font-semibold text-ink tabular-nums">{formatBDT(line.lineTotal)}</span>
          <button type="button" onClick={() => change(0)} className="grid size-11 place-items-center hover:text-brand" aria-label={`Remove ${line.name}`}><Trash2 size={17} aria-hidden /></button>
        </div>
      </div>
    </li>
  );
}
/** Holds the place of a product that is being added. */
const AddingLine = () => <li aria-busy className="flex gap-4 border-b border-line py-4"><span className="size-20 shrink-0 animate-pulse bg-mist" /><span className="grid flex-1 content-center gap-2"><span className="text-ink" role="status">Adding to your cart…</span><span className="h-3 w-2/3 animate-pulse bg-mist" /></span></li>;
export function CartDrawer() {
  const { cart, drawer, adding, message, setDrawer } = useStore();
  const close = () => setDrawer(false);
  useEffect(() => {
    if (!drawer || !cart?.items.length) return;
    trackViewCart(
      cart.items.map((i, index) => ({ id: i.sku || i.variantId || i.productId, name: i.name, variant: i.variantName, price: Number(i.unitPrice), quantity: i.quantity, index })),
      Number(cart.subtotal),
    );
  }, [drawer]); // eslint-disable-line react-hooks/exhaustive-deps -- fire once per drawer open
  return (
    <Dialog open={drawer} onClose={close} title="Shopping cart" side="right">
      {message && <p role="alert" className="bg-soft px-5 py-3 text-sm text-ink">{message}</p>}
      {cart?.items.length ? (<>
        <ul className="flex-1 overflow-y-auto px-5">{cart.items.map((l) => <CartLine key={l.id} line={l} onNavigate={close} />)}{adding > 0 && <AddingLine />}</ul>
        <div className="border-t border-line p-5"><p className="mb-4 flex justify-between font-semibold text-ink"><span>Subtotal</span><span data-testid="drawer-subtotal" className="tabular-nums">{formatBDT(cart.subtotal)}</span></p><div className="grid gap-2"><Link href="/checkout" onClick={close} className="btn">Checkout</Link><Link href="/cart" onClick={close} className="btn btn-outline">View cart</Link></div></div>
      </>) : adding > 0 ? <ul className="flex-1 px-5"><AddingLine /></ul> : (<div className="grid flex-1 place-content-center gap-4 p-8 text-center"><p>Your cart is empty.</p><Link href="/shop" onClick={close} className="btn">Browse products</Link></div>)}
    </Dialog>
  );
}
