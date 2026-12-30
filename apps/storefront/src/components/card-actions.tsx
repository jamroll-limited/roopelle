'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { ProductDetailDTO } from '@roopelle/shared';
import { Eye, Heart, ShoppingCart } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/client';
import { trackViewItem, type TrackItem } from '@/lib/tracking';
import { Dialog } from './dialog';
import { useStore } from './store-provider';
export function WishButton({ id, name, item, className = '', solid }: { id: string; name: string; item?: TrackItem; className?: string; /** Brand colour at rest. */ solid?: boolean }) {
  const { wishlist, toggleWish } = useStore(); const on = wishlist.has(id);
  return <button type="button" aria-pressed={on} aria-label={`${on ? 'Remove' : 'Add'} ${name} ${on ? 'from' : 'to'} wishlist`} onClick={() => toggleWish(id, item)} className={`grid size-11 place-items-center ${on || solid ? 'bg-brand text-white hover:bg-brand-dark' : 'bg-mist text-ink hover:bg-brand hover:text-white'} ${className}`}><Heart size={20} strokeWidth={1.75} aria-hidden fill={on ? 'currentColor' : 'none'} /></button>;
}
const square = 'grid size-11 place-items-center bg-mist text-ink hover:bg-brand hover:text-white disabled:opacity-50'; const squareSolid = 'grid size-11 place-items-center bg-brand text-white hover:bg-brand-dark disabled:opacity-50';
export function CardAdd({ slug, name, variantId, inStock, solid }: { slug: string; name: string; variantId: string | null; inStock: boolean; solid?: boolean }) {
  const cls = solid ? squareSolid : square;
  const { add } = useStore(); const [busy, setBusy] = useState(false); const icon = <ShoppingCart size={20} strokeWidth={1.75} aria-hidden />;
  if (!inStock) return null;
  if (!variantId) return <Link href={`/product/${slug}`} className={cls} aria-label={`Select options: ${name}`}>{icon}</Link>;
  return <button type="button" disabled={busy} className={cls} aria-label={`Add to cart: ${name}`} onClick={async () => { setBusy(true); await add(variantId); setBusy(false); }}>{icon}</button>;
}
export function QuickView({ slug, name }: { slug: string; name: string }) {
  const { add } = useStore(); const [open, setOpen] = useState(false); const [p, setP] = useState<ProductDetailDTO | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const load = () => {
    setOpen(true); setError('');
    const report = (prod: ProductDetailDTO) => {
      const v = prod.variants.find((x) => x.inStock) ?? prod.variants[0];
      trackViewItem({ id: v?.sku || v?.id || prod.sku || prod.id, name: prod.name, price: Number(v?.price ?? prod.price), brand: prod.brand?.name, category: prod.categories[0]?.name, variant: v?.name });
    };
    if (p) { report(p); return; }
    api<ProductDetailDTO>(`/products/${encodeURIComponent(slug)}`).then((prod) => { setP(prod); report(prod); }, (e: Error) => setError(e.message));
  };
  return <><button type="button" className={square} aria-label={`Quick view: ${name}`} onClick={load}><Eye size={20} strokeWidth={1.75} aria-hidden /></button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Quick view" side="full"><div className="overflow-y-auto p-5 md:w-[820px]">{error ? <p role="alert">{error} <button type="button" className="underline" onClick={load}>Try again</button></p> : !p ? <div aria-busy className="h-72 animate-pulse bg-mist" /> : <div className="grid gap-6 md:grid-cols-2"><span className="relative block aspect-[285/348] bg-mist">{p.images[0] && <Image src={p.images[0].url} alt={p.images[0].alt ?? p.name} fill sizes="(min-width:768px) 390px, 90vw" className="object-contain mix-blend-multiply" />}</span><div><p className="text-xl font-semibold text-ink">{p.name}</p><p className="mt-2 flex items-baseline gap-3 text-xl font-medium text-brand tabular-nums">{formatBDT(p.price)}{p.onSale && <del className="text-sm text-body"><span className="sr-only">Original price </span>{formatBDT(p.regularPrice)}</del>}</p>{p.shortDescription && <div className="prose-rp mt-3" dangerouslySetInnerHTML={{ __html: p.shortDescription }} />}{!p.inStock && <p className="mt-3 font-semibold text-ink">Out of stock</p>}<div className="mt-6 flex flex-wrap gap-3">{p.inStock && p.defaultVariantId && <button type="button" className="btn" disabled={busy} onClick={async () => { setBusy(true); setOpen(false); await add(p.defaultVariantId!); setBusy(false); }}>Add to cart</button>}<Link href={`/product/${slug}`} className="btn btn-outline">{p.type === 'VARIABLE' ? 'Choose options' : 'View details'}</Link></div></div></div>}</div></Dialog></>;
}
