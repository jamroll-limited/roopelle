'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { CartDTO, CartLineDTO } from '@roopelle/shared';
import { Minus, Plus, Trash2 } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Dialog } from './dialog';
import { useStore } from './store-provider';

export function Quantity({ value, max, onChange, label, disabled, small }: { value: number; max: number; onChange: (n: number) => void; label: string; disabled?: boolean; small?: boolean }) {
  const size = small ? 'size-7' : 'size-11';
  return (
    <div className={`inline-flex items-center border border-line ${small ? 'h-7' : 'h-11'}`} role="group" aria-label={label}>
      <button type="button" className={`grid place-items-center disabled:opacity-30 ${size}`} disabled={disabled || value <= 1} onClick={() => onChange(value - 1)} aria-label="Decrease quantity"><Minus size={15} aria-hidden /></button>
      <span className="min-w-8 text-center tabular-nums" aria-live="polite">{value}</span>
      <button type="button" className={`grid place-items-center disabled:opacity-30 ${size}`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)} aria-label="Increase quantity"><Plus size={15} aria-hidden /></button>
    </div>
  );
}
export function CartLine({ line, onNavigate }: { line: CartLineDTO; onNavigate?: () => void }) {
  const { setCart, notify } = useStore();
  const [busy, setBusy] = useState(false);
  const change = async (q: number) => { setBusy(true); try { setCart(await api<CartDTO>(`/cart/items/${line.id}`, q ? 'PATCH' : 'DELETE', q ? { quantity: q } : undefined)); } catch (e) { notify((e as Error).message); } finally { setBusy(false); } };
  const opts = Object.entries(line.attributes).map(([k, v]) => `${k}: ${v}`).join(', ');
  return (
    <li className="flex gap-4 border-b border-line py-4" data-testid="cart-line">
      <div className="relative size-20 shrink-0 bg-soft">{line.image && <Image src={line.image.url} alt="" fill sizes="80px" className="object-cover" />}</div>
      <div className="min-w-0 flex-1">
        <Link href={`/product/${line.slug}`} onClick={onNavigate} className="font-semibold text-ink hover:text-brand">{line.name}</Link>
        {opts && <p className="text-sm">{opts}</p>}
        {line.issue && <p className="text-sm font-semibold text-brand">{line.issue}</p>}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <Quantity value={line.quantity} max={line.maxPurchasable} disabled={busy} onChange={change} label={`Quantity of ${line.name}`} />
          <span className="font-semibold text-ink tabular-nums">{formatBDT(line.lineTotal)}</span>
          <button type="button" disabled={busy} onClick={() => change(0)} className="grid size-11 place-items-center hover:text-brand" aria-label={`Remove ${line.name}`}><Trash2 size={17} aria-hidden /></button>
        </div>
      </div>
    </li>
  );
}
export function CartDrawer() {
  const { cart, drawer, setDrawer } = useStore();
  const close = () => setDrawer(false);
  return (
    <Dialog open={drawer} onClose={close} title="Shopping cart" side="right">
      {cart?.items.length ? (<>
        <ul className="flex-1 overflow-y-auto px-5">{cart.items.map((l) => <CartLine key={l.id} line={l} onNavigate={close} />)}</ul>
        <div className="border-t border-line p-5"><p className="mb-4 flex justify-between font-semibold text-ink"><span>Subtotal</span><span data-testid="drawer-subtotal" className="tabular-nums">{formatBDT(cart.subtotal)}</span></p><div className="grid gap-2"><Link href="/checkout" onClick={close} className="btn">Checkout</Link><Link href="/cart" onClick={close} className="btn btn-outline">View cart</Link></div></div>
      </>) : (<div className="grid flex-1 place-content-center gap-4 p-8 text-center"><p>Your cart is empty.</p><Link href="/shop" onClick={close} className="btn">Browse products</Link></div>)}
    </Dialog>
  );
}
