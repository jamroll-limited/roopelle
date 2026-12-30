import { formatBDT } from '@roopelle/shared/money';
import type { ProductCardDTO } from '@roopelle/shared';
import { Star } from 'lucide-react';
import Image from 'next/image';
import { CardAdd, QuickView, WishButton } from './card-actions';
import { TrackProductLink } from './track-events';

export function Price({ price, regular, onSale, max, large }: { price: string; regular: string; onSale: boolean; max?: string; large?: boolean }) {
  return (
    <p className={`flex flex-wrap items-baseline gap-x-3 tabular-nums ${large ? 'text-2xl' : 'text-lg'}`}>
      <span className="font-medium text-brand">{onSale && <span className="sr-only">Current price </span>}{formatBDT(price)}{max && Number(max) > Number(price) && ` – ${formatBDT(max)}`}</span>
      {onSale && <del className={`text-body ${large ? 'text-base' : 'text-xs'}`}><span className="sr-only">Original price </span>{formatBDT(regular)}</del>}
    </p>
  );
}
export function ProductCard({ p, priority, listName = 'Product List', index }: { p: ProductCardDTO; priority?: boolean; listName?: string; index?: number }) {
  const sizes = '(min-width:1280px) 285px, (min-width:768px) 33vw, 50vw'; const badge = !p.inStock ? 'Out of stock' : p.onSale && p.discountPercent > 0 ? `${p.discountPercent}% OFF` : '';
  const item = { id: p.defaultVariantId || p.id, name: p.name, price: Number(p.price), brand: p.brand?.name, index };
  return (
    <article className="group flex flex-col" data-testid="product-card">
      <div className="relative aspect-[285/348] overflow-hidden bg-mist">
        <TrackProductLink href={`/product/${p.slug}`} listName={listName} item={item} index={index} tabIndex={-1} aria-hidden>
          {p.image ? <Image src={p.image.url} alt={p.image.alt ?? p.name} fill sizes={sizes} priority={priority} className="object-contain mix-blend-multiply" /> : <span className="grid h-full place-items-center text-sm">No image</span>}
          {p.hoverImage && <Image src={p.hoverImage.url} alt="" fill sizes={sizes} loading="lazy" className="hidden object-cover opacity-0 transition-opacity duration-200 group-hover:opacity-100 lg:block" />}
        </TrackProductLink>
        {badge && <span className="absolute top-3 left-3 bg-ink px-2 py-1 text-xs text-white lg:top-5 lg:left-5">{badge}</span>}
        <div className="absolute inset-x-0 bottom-3 flex justify-center gap-1.5 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100 lg:bottom-6 lg:gap-3 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"><QuickView slug={p.slug} name={p.name} /><WishButton id={p.id} name={p.name} item={item} /><CardAdd slug={p.slug} name={p.name} variantId={p.defaultVariantId} inStock={p.inStock} /></div>
      </div>
      <div className="pt-3"><Price price={p.price} regular={p.regularPrice} onSale={p.onSale} max={p.type === 'VARIABLE' ? p.maxPrice : undefined} /><h3 className="mt-1 line-clamp-2 min-h-12 leading-6 font-medium text-ink"><TrackProductLink href={`/product/${p.slug}`} listName={listName} item={item} index={index} className="hover:text-brand">{p.name}</TrackProductLink></h3>{p.ratingCount > 0 && <p className="mt-1 flex items-center gap-1 text-xs"><Star size={14} className="fill-star text-star" aria-hidden />{p.ratingAvg.toFixed(1)} Stars, {p.ratingCount.toLocaleString('en')} {p.ratingCount === 1 ? 'review' : 'reviews'}</p>}</div>
    </article>
  );
}
/** The card of the "You might also like" row: image, price and name inside one grey box. */
export function BoxedCard({ p, index }: { p: ProductCardDTO; index?: number }) {
  const item = { id: p.defaultVariantId || p.id, name: p.name, price: Number(p.price), brand: p.brand?.name, index };
  return <article className="group h-full bg-mist p-3" data-testid="related-card"><div className="relative aspect-square overflow-hidden bg-white"><TrackProductLink href={`/product/${p.slug}`} listName="Related Products" item={item} index={index} tabIndex={-1} aria-hidden>{p.image ? <Image src={p.image.url} alt="" fill sizes="(min-width:1024px) 210px, 45vw" className="object-contain" /> : <span className="grid h-full place-items-center text-sm">No image</span>}</TrackProductLink><div className="absolute inset-x-0 bottom-2 flex justify-center gap-1.5 transition-opacity duration-200 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"><WishButton solid id={p.id} name={p.name} item={item} /><CardAdd solid slug={p.slug} name={p.name} variantId={p.defaultVariantId} inStock={p.inStock} /></div></div><div className="mt-3"><Price price={p.price} regular={p.regularPrice} onSale={p.onSale} max={p.type === 'VARIABLE' ? p.maxPrice : undefined} /><h3 className="mt-1 line-clamp-2 min-h-12 leading-6 font-medium text-ink"><TrackProductLink href={`/product/${p.slug}`} listName="Related Products" item={item} index={index} className="hover:text-brand">{p.name}</TrackProductLink></h3></div></article>;
}
const COLS: Record<number, string> = { 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4', 5: 'lg:grid-cols-5', 6: 'lg:grid-cols-6' };
export function ProductGrid({ products, columns = 5, eager = 0, listName = 'Product List' }: { products: ProductCardDTO[]; columns?: number; eager?: number; listName?: string }) {
  return <div className={`grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-3 lg:gap-x-5 ${COLS[columns] ?? COLS[5]}`}>{products.map((p, i) => <ProductCard key={p.id} p={p} priority={i < eager} listName={listName} index={i} />)}</div>;
}
