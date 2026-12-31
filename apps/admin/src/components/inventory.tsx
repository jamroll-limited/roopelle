'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import type { Paginated } from '@roopelle/shared';
import { Download, Layers, Package, Pencil } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { Fragment, useMemo, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { DateRangePick, RangePanel, SearchPick } from './filter-popovers';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Badge, date, Dialog, Find, Head, Pager, Pick, State, useData, useListState } from './ui';

interface InventoryItem {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string | null;
  sku: string | null;
  imageUrl: string | null;
  productStatus: string;
  brand: { id: string; name: string } | null;
  categoryName: string | null;
  regularPrice: string;
  salePrice: string | null;
  saleStartsAt: string | null;
  saleEndsAt: string | null;
  /** What a Customer pays now. */
  sellingPrice: string;
  onHand: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  /** The average unit price over its Purchases; null when never purchased, or without the cost permission. */
  averagePrice: string | null;
  /** Percent of the selling price left after the average price; below zero is a loss. */
  marginRatio: string | null;
  stockState: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'UNTRACKED';
}

interface BrandSummary {
  id: string;
  name: string;
  variantCount: number;
  totalUnits: number;
  stockValue: string | null;
}

interface InventoryResponse extends Paginated<InventoryItem> {
  summary: {
    variants: number;
    inStockCount: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalUnits: number;
    activeBatches: number;
    totalValue: string | null;
  };
  brands: BrandSummary[];
}

const SORTS: [string, string][] = [
  ['brand_asc', 'Brand (A–Z)'],
  ['brand_desc', 'Brand (Z–A)'],
  ['name_asc', 'Product (A–Z)'],
  ['name_desc', 'Product (Z–A)'],
  ['stock_desc', 'Stock: high to low'],
  ['stock_asc', 'Stock: low to high'],
  ['expiry_asc', 'Expiry: soonest'],
  ['recent_purchase', 'Latest purchase'],
];

const STOCK_OPTS: [string, string][] = [
  ['in', 'In stock'],
  ['low', 'Low stock'],
  ['out', 'Out of stock'],
];

const BATCH_OPTS: [string, string][] = [
  ['active', 'Active batches'],
  ['purchased', 'Purchased batches'],
  ['expiring', 'Expiring within 90 days'],
];

const FILTER_KEYS = ['q', 'brandId', 'categoryId', 'stock', 'batch', 'from', 'to'] as const;

function stockBadge(state: InventoryItem['stockState']) {
  if (state === 'IN_STOCK') return <Badge value="In stock" tone="ok" />;
  if (state === 'LOW_STOCK') return <Badge value="Low stock" tone="warn" />;
  if (state === 'OUT_OF_STOCK') return <Badge value="Out of stock" tone="bad" />;
  return <Badge value="Untracked" tone="muted" />;
}

function PriceForm({ item, onDone }: { item: InventoryItem; onDone: () => void }) {
  const [now] = useState(() => new Date().toISOString());
  const over = !!item.saleEndsAt && item.saleEndsAt <= now;
  const period = !over && (item.saleStartsAt || item.saleEndsAt) ? [item.saleStartsAt && `from ${date(item.saleStartsAt)}`, item.saleEndsAt && `until ${date(item.saleEndsAt)}`].filter(Boolean).join(' ') : '';
  return <Form submit="Save price" onSubmit={async (v) => { await api(`/admin/inventory/${item.variantId}/price`, 'PUT', { regularPrice: v.regularPrice, salePrice: v.salePrice ?? null }); onDone(); }}>
    <p className="text-sm">{[item.productName, item.variantName].filter(Boolean).join(', ')}{item.averagePrice ? <> · Average price <b className="text-ink">{formatBDT(item.averagePrice)}</b></> : null}</p>
    <Field name="regularPrice" label="Regular price" inputMode="decimal" defaultValue={item.regularPrice} />
    <Field name="salePrice" label="Sale price" optional inputMode="decimal" defaultValue={over ? '' : (item.salePrice ?? '')} hint={`${period ? `The sale runs ${period}; change the dates on the product page. ` : ''}Lower than the regular price. Leave it empty to sell at the regular price.`} />
  </Form>;
}

export function Inventory() {
  const { can, notify } = useAdmin();
  const allowed = can(P.PRODUCT_VIEW);
  const canCost = can(P.PRODUCT_COST);
  const canPurchase = can(P.PURCHASE_VIEW);
  const canAdjust = can(P.ADJUSTMENT_CREATE);
  const canPrice = can(P.PRODUCT_EDIT);
  const [pricing, setPricing] = useState<InventoryItem | null>(null);
  const s = useListState();

  const sort = s.get('sort') || 'brand_asc';
  const brandSort = sort === 'brand_asc' || sort === 'brand_desc';
  const groupParam = s.get('group');
  const grouped = groupParam ? groupParam === '1' : brandSort;

  const apiQuery = useMemo(() => {
    const p = new URLSearchParams(s.query);
    p.delete('group');
    if (!p.has('sort')) p.set('sort', 'brand_asc');
    return p.toString();
  }, [s.query]);

  const r = useData<InventoryResponse>(allowed ? `/admin/inventory?${apiQuery}` : null);
  const allBrands = useData<{ id: string; name: string }[]>(allowed ? '/admin/brands' : null);
  const cats = useData<{ id: string; path: string }[]>(allowed ? '/admin/categories' : null);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const d = r.data;
  const filtered = FILTER_KEYS.some((k) => s.get(k));

  /** The filters on the page apply, except the days: those are chosen in the dialog. */
  const download = async (type: 'xlsx' | 'csv', from: string, to: string) => {
    setExporting(true);
    try {
      const p = new URLSearchParams(apiQuery);
      for (const k of ['page', 'perPage', 'from', 'to']) p.delete(k);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      const x = await fetch(`/api/v1/admin/inventory/export.${type}?${p}`);
      if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out'));
      if (!x.ok) throw new RequestError(x.status, ((await x.json().catch(() => ({}))) as { message?: string }).message ?? 'The export failed');
      const u = URL.createObjectURL(await x.blob());
      const a = document.createElement('a');
      a.href = u;
      a.download = `${['inventory', from && `from-${from}`, to && `to-${to}`].filter(Boolean).join('-')}.${type}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 10_000);
      setExportOpen(false);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  // Group the visible page rows by brand when "Group by brand" is on.
  const sections = useMemo(() => {
    const items = d?.items ?? [];
    if (!grouped) return [{ key: 'all', name: null as string | null, brandId: null as string | null, items }];
    const map = new Map<string, { key: string; name: string; brandId: string; items: InventoryItem[] }>();
    for (const item of items) {
      const key = item.brand?.id ?? '__none__';
      const sec = map.get(key) ?? { key, name: item.brand?.name ?? 'No brand', brandId: key, items: [] };
      sec.items.push(item);
      map.set(key, sec);
    }
    return [...map.values()];
  }, [d?.items, grouped]);

  if (!allowed) return <><Head title="Inventory" /><p className="panel">You do not have permission to view inventory.</p></>;

  return <>
    <Head title="Inventory">
      <button type="button" className="btn btn-outline btn-sm" disabled={!d} onClick={() => setExportOpen(true)}><Download size={16} aria-hidden />Export</button>
      {canPurchase && <Link href="/purchases" className="btn btn-outline btn-sm">Purchases</Link>}
      {canAdjust && <Link href="/adjustments/new" className="btn btn-sm">Adjust stock</Link>}
    </Head>

    {d && <dl className={`mb-4 grid gap-3 sm:grid-cols-2 ${canCost ? 'xl:grid-cols-5' : 'xl:grid-cols-4'}`}>
      <div className="panel"><dt className="text-sm">Products / variants</dt><dd className="mt-1 text-2xl font-semibold text-ink tabular-nums">{d.summary.variants.toLocaleString('en')}</dd><dd className="mt-0.5 text-xs">{d.brands.length} {d.brands.length === 1 ? 'brand' : 'brands'}</dd></div>
      <div className="panel"><dt className="text-sm">Units on hand</dt><dd className="mt-1 text-2xl font-semibold text-ink tabular-nums">{d.summary.totalUnits.toLocaleString('en')}</dd><dd className="mt-0.5 text-xs">{d.summary.inStockCount} in stock</dd></div>
      <div className="panel"><dt className="text-sm">Active batches</dt><dd className="mt-1 text-2xl font-semibold text-ink tabular-nums">{d.summary.activeBatches.toLocaleString('en')}</dd><dd className="mt-0.5 text-xs">With units left</dd></div>
      <div className="panel"><dt className="text-sm">Low / out of stock</dt><dd className={`mt-1 text-2xl font-semibold tabular-nums ${d.summary.lowStockCount + d.summary.outOfStockCount > 0 ? 'text-brand-dark' : 'text-ink'}`}>{d.summary.lowStockCount + d.summary.outOfStockCount}</dd><dd className="mt-0.5 text-xs">{d.summary.lowStockCount} low · {d.summary.outOfStockCount} out</dd></div>
      {canCost && d.summary.totalValue !== null && <div className="panel"><dt className="text-sm">Stock value (cost)</dt><dd className="mt-1 text-2xl font-semibold text-ink tabular-nums">{formatBDT(d.summary.totalValue)}</dd><dd className="mt-0.5 text-xs">Across active batches</dd></div>}
    </dl>}

    <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); s.set({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() }); }}>
      <Find id="inv-q" name="q" value={s.q} placeholder="Product, SKU, brand, batch, PU-... or supplier" />
      <SearchPick label="Brand" all="All brands" value={s.get('brandId')} onChange={(brandId) => s.set({ brandId })} options={[...(allBrands.data ?? []).map((b) => ({ value: b.id, label: b.name })).sort((a, b) => a.label.localeCompare(b.label)), { value: '__none__', label: 'No brand' }]} />
      <DateRangePick label="Stock date" from={s.get('from')} to={s.get('to')} onChange={(from, to) => s.set({ from, to })} />
      <Pick id="inv-cat" label="Category" on={!!s.get('categoryId')}>
        <select id="inv-cat" value={s.get('categoryId')} onChange={(e) => s.set({ categoryId: e.target.value })}>
          <option value="">All categories</option>
          {(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.path}</option>)}
        </select>
      </Pick>
      <Pick id="inv-stock" label="Stock" on={!!s.get('stock')}>
        <select id="inv-stock" value={s.get('stock')} onChange={(e) => s.set({ stock: e.target.value })}>
          <option value="">All</option>
          {STOCK_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Pick>
      <Pick id="inv-batch" label="Batches" on={!!s.get('batch')}>
        <select id="inv-batch" value={s.get('batch')} onChange={(e) => s.set({ batch: e.target.value })}>
          <option value="">All</option>
          {BATCH_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Pick>
      <Pick id="inv-sort" label="Sort" on={sort !== 'brand_asc'}>
        <select id="inv-sort" value={sort} onChange={(e) => s.set({ sort: e.target.value })}>
          {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Pick>
      <button className="btn">Search</button>
      {filtered && <button type="button" className="btn btn-soft" onClick={() => s.set(Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])))}>Clear</button>}
      <div className="ml-auto flex flex-wrap items-center gap-4 text-sm">
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-ink">
          <input type="checkbox" className="check" checked={grouped} onChange={(e) => s.set({ group: e.target.checked ? '1' : '0' })} />
          Group by brand
        </label>
      </div>
    </form>

    <State {...r}>{d && <>
      {d.items.length === 0 ? (
        <div className="panel py-10 text-center">
          <Package size={28} aria-hidden className="mx-auto mb-2 text-body" />
          <p>{filtered ? 'No inventory items match these filters.' : 'No products in inventory yet.'}</p>
        </div>
      ) : (
        <div className="relative max-w-full overflow-x-auto rounded-(--radius-card) bg-white shadow-[0_1px_2px_rgb(42_7_18/.04),0_0_0_1px_rgb(42_7_18/.03)]" tabIndex={0} role="region" aria-label="Inventory table, scrollable">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Brand</th>
                <th scope="col">On hand</th>
                {canCost && <th scope="col">Average price</th>}
                <th scope="col">Sale price</th>
                {canCost && <th scope="col">Margin ratio</th>}
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {sections.map((sec) => (
                <Fragment key={sec.key}>
                  {sec.name && <tr className="bg-soft/65">
                    <td colSpan={canCost ? 7 : 5} className="py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 font-semibold text-ink">
                          <Layers size={15} aria-hidden className="text-brand" />
                          {sec.name}
                          <span className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-body">{sec.items.length} on page</span>
                        </span>
                        <span className="text-sm text-ink tabular-nums">
                          {sec.items.reduce((sum, i) => sum + i.onHand, 0).toLocaleString('en')} units
                        </span>
                      </div>
                    </td>
                  </tr>}
                  {sec.items.map((item) => (
                    <tr key={item.variantId}>
                      <td className="min-w-56">
                        <div className="flex items-center gap-3">
                          <span className="relative size-11 shrink-0 overflow-hidden rounded-xl bg-page">
                            {item.imageUrl && <Image src={item.imageUrl} alt="" fill sizes="44px" className="object-contain" />}
                          </span>
                          <div className="min-w-0">
                            <A href={`/products/${item.productId}`}>{item.productName}</A>
                            {(item.variantName || item.sku) && <span className="block text-xs">{[item.variantName, item.sku ? `SKU: ${item.sku}` : null].filter(Boolean).join(' · ')}</span>}
                            {item.categoryName && <span className="block text-xs text-body">{item.categoryName}</span>}
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap">
                        {item.brand ? (
                          <button type="button" className="font-medium text-ink hover:text-brand hover:underline" onClick={() => s.set({ brandId: item.brand!.id })}>
                            {item.brand.name}
                          </button>
                        ) : <span className="text-body">No brand</span>}
                      </td>
                      <td className="whitespace-nowrap">
                        <b className="text-lg text-ink tabular-nums">{item.onHand}</b>
                        <span className="mt-1 block">{stockBadge(item.stockState)}</span>
                      </td>
                      {canCost && <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{item.averagePrice ? formatBDT(item.averagePrice) : '—'}</td>}
                      <td className="whitespace-nowrap">
                        <span className="flex items-center gap-2">
                          <span className="tabular-nums"><b className="text-ink">{formatBDT(item.sellingPrice)}</b>{item.sellingPrice !== item.regularPrice && <s className="block text-xs">{formatBDT(item.regularPrice)}</s>}</span>
                          {canPrice && <button type="button" className="act" aria-label={`Change the price of ${[item.productName, item.variantName].filter(Boolean).join(', ')}`} onClick={() => setPricing(item)}><Pencil size={14} aria-hidden /></button>}
                        </span>
                      </td>
                      {canCost && <td className="whitespace-nowrap tabular-nums">{item.marginRatio !== null && item.averagePrice !== null ? <><b className={item.marginRatio.startsWith('-') ? 'text-brand-dark' : 'text-ok'}>{item.marginRatio}%</b><span className="block text-xs">{formatBDT(fromMinor(toMinor(item.sellingPrice) - toMinor(item.averagePrice)))} each</span></> : '—'}</td>}
                      <td className="whitespace-nowrap">
                        <span className="acts justify-end">
                          <Link href={`/stock/${item.variantId}`} className="act">Stock Details</Link>
                        </span>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager {...d} sizes />
    </>}</State>
    <Dialog open={exportOpen} onClose={() => setExportOpen(false)} title="Export inventory" wide>{exportOpen && <div className="grid grid-cols-1 gap-4">
      <p className="text-sm">Choose the days, or leave them empty for everything. The other filters on the page apply too. Excel also has a sheet of what each customer ordered and one of customer demand, as far as you may see them.</p>
      <RangePanel from={s.get('from')} to={s.get('to')} onApply={(from, to) => void download('xlsx', from, to)} actions={(from, to, bad) => <><button type="button" className="btn btn-sm" disabled={bad || exporting} onClick={() => void download('xlsx', from, to)}>Download Excel</button><button type="button" className="btn btn-outline btn-sm" disabled={bad || exporting} onClick={() => void download('csv', from, to)}>Download CSV</button></>} />
    </div>}</Dialog>
    <Dialog open={!!pricing} onClose={() => setPricing(null)} title="Change price">{pricing && <PriceForm key={pricing.variantId} item={pricing} onDone={() => { setPricing(null); notify('Price updated'); void r.reload(); }} />}</Dialog>
  </>;
}
