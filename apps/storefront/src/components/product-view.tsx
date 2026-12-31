'use client';
import type { ProductDetailDTO } from '@roopelle/shared';
import { Heart, Zap } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trackViewItem } from '@/lib/tracking';
import { Quantity } from './cart-drawer';
import { Gallery } from './gallery';
import { EditSlot, EditSlots } from './product-edit';
import { PriceRequest } from './price-request';
import { PaymentMarks, ShareRow } from './product-extras';
import { Price } from './product-card';
import { useStore } from './store-provider';

/** True once the element has scrolled off the top; false while it is in view or still below. */
function usePassed<T extends HTMLElement>() {
  const ref = useRef<T>(null); const [passed, setPassed] = useState(false);
  useEffect(() => { const e = ref.current; if (!e) return; const o = new IntersectionObserver(([x]) => setPassed(!x.isIntersecting && x.boundingClientRect.bottom < 0)); o.observe(e); return () => o.disconnect(); }, []);
  return [ref, passed] as const;
}
export function ProductView({ p, top, url, returns, social }: { p: ProductDetailDTO; top: React.ReactNode; url: string; returns: string; social: Record<string, string> }) {
  const { add, wishlist, toggleWish } = useStore(); const wished = wishlist.has(p.id);
  const first = p.variants.find((v) => v.inStock) ?? p.variants[0];
  const [sel, setSel] = useState<Record<string, string>>(p.type === 'VARIABLE' ? (first?.attributes ?? {}) : {});
  const [image, setImage] = useState(Math.max(0, p.images.findIndex((i) => i.id === first?.imageId)));
  const [qty, setQty] = useState(1); const [busy, setBusy] = useState(false); const [buy, passed] = usePassed<HTMLDivElement>();
  const variant = useMemo(() => (p.type === 'SIMPLE' ? p.variants[0] : p.variants.find((v) => Object.entries(v.attributes).every(([k, x]) => sel[k] === x))), [p, sel]);
  const viewedId = useRef('');
  useEffect(() => {
    if (viewedId.current === p.id) return;
    viewedId.current = p.id;
    const active = first ?? p.variants[0];
    trackViewItem({
      id: active?.sku || active?.id || p.sku || p.id,
      name: p.name,
      price: Number(active?.price ?? p.price),
      brand: p.brand?.name,
      category: p.categories[0]?.name,
      variant: active?.name,
    });
  }, [p, first]);
  const trackItem = { id: variant?.sku || variant?.id || p.sku || p.id, name: p.name, price: Number(variant?.price ?? p.price), brand: p.brand?.name, category: p.categories[0]?.name, variant: variant?.name };
  const choose = (attr: string, value: string) => { const next = { ...sel, [attr]: value }; setSel(next); setQty(1); const v = p.variants.find((x) => Object.entries(x.attributes).every(([k, y]) => next[k] === y)); const i = v?.imageId ? p.images.findIndex((m) => m.id === v.imageId) : -1; if (i >= 0) setImage(i); };
  const low = variant?.inStock && variant.stockQuantity !== null && variant.stockQuantity <= 5; const addNow = async () => { if (!variant) return; setBusy(true); await add(variant.id, qty); setBusy(false); };
  const wishIcon = <Heart size={20} strokeWidth={1.75} aria-hidden fill={wished ? 'var(--color-brand)' : 'none'} color={wished ? 'var(--color-brand)' : 'currentColor'} />;
  const options = variant && p.type === 'VARIABLE' ? variant.name : null;
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,53fr)_minmax(0,47fr)] lg:gap-14">
      <Gallery images={p.images} name={p.name} index={image} setIndex={setImage} edit={<EditSlot target="images" label="Edit images" className="absolute top-3 right-3 z-20" />} />
      <section aria-label="Product information">
        {top}
        <div className="mt-4 flex items-start justify-between gap-5"><h1 className="text-2xl leading-tight font-semibold text-balance lg:text-[28px] lg:leading-[34px]">{p.name}</h1>{p.brand && <Link href={`/brand/${p.brand.slug}`} className="shrink-0 rounded-md border border-line/60 px-2.5 py-2 text-brand hover:border-brand">{p.brand.name}</Link>}</div>
        <EditSlots className="mt-3"><EditSlot target="details" label="Edit title" /><EditSlot target="brand" label={p.brand ? 'Edit brand' : 'Add brand'} /></EditSlots>
        {p.soldLast30Days > 0 && <p className="mt-3 flex items-center gap-2 text-[15px]"><Zap size={15} className="fill-current text-ink" aria-hidden /><span><b className="text-ink">{p.soldLast30Days}</b> {p.soldLast30Days === 1 ? 'item' : 'items'} sold in last 30 days</span></p>}
        <div data-testid="price" className="mt-4 [&_p]:text-[28px]">{variant ? <Price large price={variant.price} regular={variant.regularPrice} onSale={variant.onSale} /> : <Price large price={p.price} regular={p.regularPrice} onSale={false} max={p.maxPrice} />}</div>
        <EditSlots className="mt-3"><EditSlot target="price" label="Edit price" variantId={variant?.id} /><EditSlot target="variants" label="Edit variations" /></EditSlots>
        {p.shortDescription && <div className="prose-rp mt-4" dangerouslySetInnerHTML={{ __html: p.shortDescription }} />}
        {p.variationAttributes.map((a) => <fieldset key={a.slug} className="mt-5"><legend className="label">{a.name}</legend><div className="flex flex-wrap gap-2">{a.values.map((v) => { const possible = p.variants.some((x) => x.attributes[a.slug] === v.slug && x.inStock && Object.entries(sel).every(([k, y]) => k === a.slug || x.attributes[k] === undefined || x.attributes[k] === y)); return <label key={v.slug} className={`flex min-h-11 cursor-pointer items-center gap-2 border px-4 has-focus-visible:outline-2 has-focus-visible:outline-brand ${sel[a.slug] === v.slug ? 'border-brand bg-soft text-ink' : 'border-line'} ${possible ? '' : 'line-through opacity-60'}`}><input type="radio" className="sr-only" name={a.slug} checked={sel[a.slug] === v.slug} onChange={() => choose(a.slug, v.slug)} />{v.colorHex && <span className="size-4 rounded-full border border-line" style={{ background: v.colorHex }} />}{v.value}</label>; })}</div></fieldset>)}
        <p className={!variant || !variant.inStock || low ? 'mt-4 font-semibold text-brand' : 'sr-only'} data-testid="stock" role="status">{!variant ? 'This combination is not available' : !variant.inStock ? 'Out of stock' : low ? `Only ${variant.stockQuantity} left` : 'In stock'}</p>
        <div ref={buy} className="mt-4 flex flex-wrap gap-3"><Quantity value={qty} max={variant?.maxPurchasable ?? 1} onChange={setQty} label="Quantity" disabled={!variant?.inStock} /><button type="button" className="btn" disabled={!variant?.inStock || busy} onClick={addNow}>Add to cart</button></div>
        {variant && !variant.inStock && <PriceRequest key={variant.id} productId={p.id} slug={p.slug} variantId={variant.id} price={variant.price} />}
        <button type="button" aria-pressed={wished} onClick={() => toggleWish(p.id, trackItem)} className="mt-3 flex min-h-11 items-center gap-2 px-2 hover:text-brand">{wishIcon}{wished ? 'Remove from wishlist' : 'Add to wishlist'}</button>
        {returns && <p className="mt-3 text-ink"><b>Product Returns:</b> {returns}</p>}
        <EditSlots className="mt-3"><EditSlot target="returns" label="Edit returns" /></EditSlots>
        <PaymentMarks /><ShareRow url={url} title={p.name} image={p.image ? new URL(p.image.url, url).href : undefined} social={social} />
        {variant?.sku && <p className="mt-4 text-sm">SKU: <span className="text-ink" data-testid="sku">{variant.sku}</span></p>}
      </section>
      {passed && <div data-sticky-buy role="region" aria-label="Buy this product" className="fixed inset-x-0 bottom-14 z-30 border-t border-line bg-white shadow-[0_-2px_10px_rgb(13_12_29/.06)] md:bottom-0"><div className="wrap flex min-h-16 items-center gap-3 sm:gap-4"><span className="relative hidden size-12 shrink-0 bg-mist sm:block">{p.images[image] && <Image src={p.images[image].url} alt="" fill sizes="48px" className="object-contain" />}</span><p className="min-w-0 flex-1 truncate font-medium text-ink">{p.name}{options && `, ${options}`}</p>{variant && <span className="shrink-0 font-semibold text-brand tabular-nums">{/* the same live price as above */}<Price price={variant.price} regular={variant.regularPrice} onSale={false} /></span>}<span className="hidden md:block"><Quantity small value={qty} max={variant?.maxPurchasable ?? 1} onChange={setQty} label="Quantity, buy bar" disabled={!variant?.inStock} /></span><button type="button" className="btn px-4" disabled={!variant?.inStock || busy} aria-label={`Add to cart: ${p.name}`} onClick={addNow}>Add to cart</button><button type="button" aria-pressed={wished} aria-label={`${wished ? 'Remove from' : 'Add to'} wishlist, buy bar`} onClick={() => toggleWish(p.id, trackItem)} className="hidden size-11 place-items-center hover:text-brand sm:grid">{wishIcon}</button></div></div>}
    </div>
  );
}
