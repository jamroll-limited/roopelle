'use client';
import { SlidersHorizontal, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useOptimistic, useState, useTransition } from 'react';
import type { Facets } from '@/lib/api';
import { Dialog } from './dialog';

type SPx = Record<string, string>;
/** Filter state lives in the URL. The optimistic copy makes controls respond at once while the server renders. */
function useFilters(base: string, server: SPx) {
  const router = useRouter(); const [pending, start] = useTransition(); const [sp, setSp] = useOptimistic(server);
  const href = (patch: Record<string, string | null>) => { const q = new URLSearchParams(sp); q.delete('page'); for (const [k, v] of Object.entries(patch)) { if (v) q.set(k, v); else q.delete(k); } const s = q.toString(); return s ? `${base}?${s}` : base; };
  const set = (patch: Record<string, string | null>) => start(() => { const next = { ...sp }; delete next.page; for (const [k, v] of Object.entries(patch)) { if (v) next[k] = v; else delete next[k]; } setSp(next); router.push(href(patch), { scroll: false }); });
  const toggle = (key: string, v: string) => { const cur = (sp[key] ?? '').split(',').filter(Boolean); set({ [key]: (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]).join(',') || null }); };
  return { sp, href, set, toggle, pending };
}
function Body({ base, sp: server, facets, hideBrands, children }: { base: string; sp: SPx; facets: Facets; hideBrands?: boolean; children?: React.ReactNode }) {
  const { sp, set, toggle, pending } = useFilters(base, server);
  const [min, setMin] = useState(sp.minPrice ?? ''); const [max, setMax] = useState(sp.maxPrice ?? '');
  const has = (k: string, v: string) => (sp[k] ?? '').split(',').includes(v);
  const box = (k: string, v: string, label: string, count: number) => <li key={v}><label className="flex min-h-9 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={has(k, v)} onChange={() => toggle(k, v)} /><span className="flex-1">{label}</span><span className="tabular-nums">{count}</span></label></li>;
  return (
    <div className="grid gap-6" aria-busy={pending}>
      {children}
      <form className="border-b border-line pb-6" onSubmit={(e) => { e.preventDefault(); set({ minPrice: min || null, maxPrice: max || null }); }}><h2 className="mb-3 font-display text-lg">Filter by price</h2><div className="flex items-center gap-2"><label className="flex-1"><span className="sr-only">Minimum price</span><input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))} placeholder={String(Math.floor(Number(facets.price.min)))} className="field" /></label><span aria-hidden>–</span><label className="flex-1"><span className="sr-only">Maximum price</span><input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.replace(/\D/g, ''))} placeholder={String(Math.ceil(Number(facets.price.max)))} className="field" /></label></div><button type="submit" className="btn btn-outline mt-3 w-full">Apply price</button></form>
      {!hideBrands && facets.brands.length > 0 && <fieldset className="border-b border-line pb-6"><legend className="mb-3 font-display text-lg text-ink">Brand</legend><ul className="max-h-64 overflow-y-auto">{facets.brands.map((b) => box('brand', b.slug, b.name, b.count))}</ul></fieldset>}
      {facets.attributes.map((a) => <fieldset key={a.slug} className="border-b border-line pb-6"><legend className="mb-3 font-display text-lg text-ink">{a.name}</legend><ul>{a.values.map((v) => box(`attr_${a.slug}`, v.slug, v.value, v.count))}</ul></fieldset>)}
      <fieldset><legend className="mb-3 font-display text-lg text-ink">Availability</legend>{([['inStock', 'In stock'], ['onSale', 'On sale']] as const).map(([k, l]) => <label key={k} className="flex min-h-9 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={sp[k] === 'true'} onChange={() => set({ [k]: sp[k] === 'true' ? null : 'true' })} />{l}</label>)}</fieldset>
    </div>
  );
}
export function FilterPanel(props: { base: string; sp: SPx; facets: Facets; total: number; hideBrands?: boolean; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false); const { href, set } = useFilters(props.base, props.sp);
  const chips = Object.entries(props.sp).filter(([k]) => !['sort', 'page', 'perPage', 'q'].includes(k)).flatMap(([k, v]) => (['minPrice', 'maxPrice', 'inStock', 'onSale'].includes(k) ? [{ k, v, label: k === 'minPrice' ? `From ৳${v}` : k === 'maxPrice' ? `Up to ৳${v}` : k === 'inStock' ? 'In stock' : 'On sale', next: null as string | null }] : v.split(',').map((x) => ({ k, v: x, label: x, next: v.split(',').filter((y) => y !== x).join(',') || null }))));
  return (<aside aria-label="Filters">
    <button type="button" onClick={() => setOpen(true)} className="btn btn-outline w-full lg:hidden"><SlidersHorizontal size={17} aria-hidden />Filters{chips.length > 0 && ` (${chips.length})`}</button>
    {chips.length > 0 && <div className="my-4 flex flex-wrap gap-2 lg:mt-0" data-testid="active-filters">{chips.map((c) => <button key={c.k + c.v} type="button" onClick={() => set({ [c.k]: c.next })} aria-label={`Remove filter ${c.label}`} className="inline-flex min-h-9 items-center gap-1 bg-soft px-3 text-sm text-ink">{c.label}<X size={14} aria-hidden /></button>)}<Link href={href(Object.fromEntries(chips.map((c) => [c.k, null])))} className="inline-flex min-h-9 items-center text-sm underline">Clear filters</Link></div>}
    <div className="hidden lg:block"><Body {...props} key={JSON.stringify(props.sp)} /></div>
    <Dialog open={open} onClose={() => setOpen(false)} title="Filters" side="left"><div className="flex-1 overflow-y-auto p-5"><Body {...props} /></div><div className="border-t border-line p-4"><button type="button" className="btn w-full" onClick={() => setOpen(false)}>Show {props.total} products</button></div></Dialog>
  </aside>);
}
export function ListingToolbar({ base, sp: server, total, from, to, search }: { base: string; sp: SPx; total: number; from: number; to: number; search?: boolean }) {
  const { sp, set } = useFilters(base, server);
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4"><p role="status" data-testid="result-count">{total ? `Showing ${from}–${to} of ${total.toLocaleString('en')} results` : 'No results'}</p>
      <div className="flex gap-3"><label><span className="sr-only">Products per page</span><select className="field" value={sp.perPage ?? '12'} onChange={(e) => set({ perPage: e.target.value === '12' ? null : e.target.value })}>{[9, 12, 18, 24].map((n) => <option key={n} value={n}>Show {n}</option>)}</select></label>
        <label><span className="sr-only">Sort products</span><select className="field" value={sp.sort ?? ''} onChange={(e) => set({ sort: e.target.value || null })}><option value="">{search ? 'Best match' : 'Default sorting'}</option><option value="popularity">Popularity</option><option value="rating">Average rating</option><option value="latest">Latest</option><option value="price-asc">Price: low to high</option><option value="price-desc">Price: high to low</option></select></label></div></div>
  );
}
