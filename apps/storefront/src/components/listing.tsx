import Link from 'next/link';
import { getCategories, getListing, type Category } from '@/lib/api';
import { FilterPanel, ListingToolbar } from './filters';
import { ProductGrid } from './product-card';
import { TrackItemList } from './track-events';

export type SP = Record<string, string | string[] | undefined>;
const KEYS = ['q', 'brand', 'minPrice', 'maxPrice', 'inStock', 'onSale', 'sort', 'page', 'perPage'];
const num = (v: string) => /^\d{1,7}(\.\d{1,2})?$/.test(v);
/** Only recognised, well-formed filters reach the API, so a mangled URL never errors. */
export function apiQuery(sp: SP, fixed: Record<string, string>) {
  const q = new URLSearchParams();
  for (const k of KEYS) {
    const v = Array.isArray(sp[k]) ? sp[k][0] : sp[k];
    if (!v) continue;
    if (['minPrice', 'maxPrice'].includes(k) && !num(v)) continue;
    if (['inStock', 'onSale'].includes(k) && v !== 'true') continue;
    if (k === 'page' && !/^[1-9]\d{0,3}$/.test(v)) continue;
    if (k === 'perPage' && !['9', '12', '18', '24'].includes(v)) continue;
    if (k === 'sort' && !['popularity', 'rating', 'latest', 'price-asc', 'price-desc'].includes(v)) continue;
    q.set(k, v.slice(0, 120));
  }
  for (const [k, v] of Object.entries(sp)) { const m = /^attr_([a-z0-9-]+)$/.exec(k); if (m && typeof v === 'string' && v) q.set(`attr[${m[1]}]`, v.slice(0, 200)); }
  for (const [k, v] of Object.entries(fixed)) q.set(k, v);
  return q.toString();
}
/** Filtered and sorted variants are noindex,follow; plain and paginated pages are indexable. */
export const listingRobots = (sp: SP) => (Object.keys(sp).some((k) => k !== 'page') ? { robots: { index: false, follow: true } } : {});

export async function Listing({ base, sp, fixed = {}, category, search }: { base: string; sp: SP; fixed?: Record<string, string>; category?: Category; search?: boolean }) {
  const [data, categories] = await Promise.all([getListing(apiQuery(sp, fixed), search), getCategories()]);
  const href = (page: number) => { const q = new URLSearchParams(); for (const [k, v] of Object.entries(sp)) if (typeof v === 'string' && k !== 'page') q.set(k, v); if (page > 1) q.set('page', String(page)); const s = q.toString(); return s ? `${base}?${s}` : base; };
  const tree = category ? categories.filter((c) => c.parentId === category.id) : categories.filter((c) => c.depth === 0);
  const pages = [...new Set([1, data.page - 1, data.page, data.page + 1, data.totalPages])].filter((n) => n >= 1 && n <= data.totalPages);
  const plain = Object.fromEntries(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === 'string'));
  const listName = search ? `Search: ${fixed.q ?? ''}` : category ? `Category: ${category.name}` : fixed.brand ? `Brand: ${fixed.brand}` : 'Shop';
  const trackItems = data.items.map((p, index) => ({ id: p.defaultVariantId || p.id, name: p.name, price: Number(p.price), brand: p.brand?.name, category: category?.name, index }));
  return (
    <div className="grid gap-10 lg:grid-cols-[250px_1fr]">
      <TrackItemList listName={listName} items={trackItems} searchQuery={search ? fixed.q : undefined} />
      <FilterPanel base={base} sp={plain} facets={data.facets} total={data.total} hideBrands={!!fixed.brand}>
        {tree.length > 0 && <section className="border-b border-line pb-6"><h2 className="mb-3 font-display text-lg">Product categories</h2><ul>{tree.map((c) => <li key={c.id}><Link href={`/product-category/${c.path}`} className="flex min-h-8 justify-between hover:text-brand"><span>{c.name}</span><span className="tabular-nums">{c.productCount}</span></Link></li>)}</ul></section>}
      </FilterPanel>
      <div>
        <ListingToolbar base={base} sp={plain} total={data.total} from={data.total ? (data.page - 1) * data.perPage + 1 : 0} to={Math.min(data.page * data.perPage, data.total)} search={search} />
        {data.items.length ? <ProductGrid products={data.items} columns={4} eager={2} listName={listName} /> : <div className="border border-line p-10 text-center"><p className="mb-4 text-ink">No products match these filters.</p><Link href={search ? '/shop' : base} className="btn">{search ? 'Browse all products' : 'Clear filters'}</Link></div>}
        {data.totalPages > 1 && (
          <nav aria-label="Pagination" className="mt-12 flex flex-wrap justify-center gap-2">
            {data.page > 1 && <Link rel="prev" href={href(data.page - 1)} className="grid h-11 place-items-center border border-line px-4 hover:border-brand">Previous</Link>}
            {pages.map((n, i) => <span key={n} className="flex items-center gap-2">{i > 0 && n - pages[i - 1] > 1 && <span aria-hidden>…</span>}{n === data.page ? <span aria-current="page" className="grid size-11 place-items-center bg-brand text-white">{n}</span> : <Link href={href(n)} aria-label={`Page ${n}`} className="grid size-11 place-items-center border border-line hover:border-brand">{n}</Link>}</span>)}
            {data.page < data.totalPages && <Link rel="next" href={href(data.page + 1)} className="grid h-11 place-items-center border border-line px-4 hover:border-brand">Next</Link>}
          </nav>
        )}
      </div>
    </div>
  );
}
