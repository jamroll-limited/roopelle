'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { Paginated } from '@roopelle/shared';
import { ChevronDown, ChevronRight, Download, Layers, Package } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { Fragment, useMemo, useState } from 'react';
import { RequestError } from '@/lib/client';
import { useAdmin } from './shell';
import { A, Badge, day, Find, Head, Pager, Pick, State, TONE, useData, useListState } from './ui';

interface BatchPurchase {
  id: string;
  number: number;
  purchaseNumber: string;
  invoiceNo: string | null;
  purchasedAt: string;
}

interface InventoryBatch {
  id: string;
  code: string;
  quantity: number;
  purchasedQty: number | null;
  expiresAt: string | null;
  receivedAt: string;
  unitCost: string | null;
  value: string | null;
  source: 'PURCHASE' | 'OPENING' | 'OTHER';
  supplier: { id: string; name: string } | null;
  purchase: BatchPurchase | null;
}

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
  onHand: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  stockState: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'UNTRACKED';
  stockValue: string | null;
  nextExpiry: string | null;
  activeBatchCount: number;
  totalBatchCount: number;
  batches: InventoryBatch[];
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

const FILTER_KEYS = ['q', 'brandId', 'categoryId', 'stock', 'batch'] as const;

function expiryTone(expiresAt: string | null): 'bad' | 'warn' | 'muted' {
  if (!expiresAt) return 'muted';
  const days = Math.floor((Date.parse(`${expiresAt}T00:00:00Z`) - Date.now()) / 86_400_000);
  if (days <= 0) return 'bad';
  if (days <= 90) return 'warn';
  return 'muted';
}

function stockBadge(state: InventoryItem['stockState']) {
  if (state === 'IN_STOCK') return <Badge value="In stock" tone="ok" />;
  if (state === 'LOW_STOCK') return <Badge value="Low stock" tone="warn" />;
  if (state === 'OUT_OF_STOCK') return <Badge value="Out of stock" tone="bad" />;
  return <Badge value="Untracked" tone="muted" />;
}

function BatchPill({ b, canPurchase, showCost }: { b: InventoryBatch; canPurchase: boolean; showCost: boolean }) {
  const empty = b.quantity <= 0;
  const expTone = !empty ? expiryTone(b.expiresAt) : 'muted';
  return <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border px-2.5 py-1.5 text-xs ${empty ? 'border-line/70 bg-page/60 text-body' : 'border-line bg-tint/70 text-ink'}`}>
    <span className="font-semibold text-ink">{b.code}</span>
    {b.purchase ? (
      canPurchase ? <Link href={`/purchases/${b.purchase.id}`} className="rounded-md bg-soft px-1.5 py-0.5 font-semibold text-brand-dark hover:underline">{b.purchase.purchaseNumber}</Link>
        : <span className="rounded-md bg-soft px-1.5 py-0.5 font-semibold text-brand-dark">{b.purchase.purchaseNumber}</span>
    ) : (
      <span className="rounded-md bg-page px-1.5 py-0.5 text-body">{b.source === 'OPENING' ? 'Opening' : 'Stock'}</span>
    )}
    {b.supplier && b.source === 'PURCHASE' && <span className="text-body">{b.supplier.name}</span>}
    {b.purchase?.invoiceNo && <span className="text-body">Inv: {b.purchase.invoiceNo}</span>}
    <span className={`font-semibold tabular-nums ${empty ? 'text-body' : 'text-ink'}`}>
      {b.purchasedQty !== null ? `${b.quantity} / ${b.purchasedQty}` : `${b.quantity}`} left
    </span>
    {b.expiresAt && <span className={`rounded-full px-1.5 py-0.5 font-medium ${expTone === 'bad' ? TONE.bad : expTone === 'warn' ? TONE.warn : 'bg-white text-body'}`}>Exp {day(b.expiresAt)}</span>}
    {b.purchase && <span className="text-body">{day(b.purchase.purchasedAt)}</span>}
    {showCost && b.unitCost !== null && <span className="text-body tabular-nums">@{formatBDT(b.unitCost)}</span>}
  </div>;
}

export function Inventory() {
  const { can, notify } = useAdmin();
  const allowed = can(P.PRODUCT_VIEW);
  const canCost = can(P.PRODUCT_COST);
  const canPurchase = can(P.PURCHASE_VIEW);
  const canAdjust = can(P.ADJUSTMENT_CREATE);
  const s = useListState();

  const sort = s.get('sort') || 'brand_asc';
  const brandSort = sort === 'brand_asc' || sort === 'brand_desc';
  const groupParam = s.get('group');
  const grouped = groupParam ? groupParam === '1' : brandSort;
  const showSoldOut = s.get('soldOut') === '1';

  const apiQuery = useMemo(() => {
    const p = new URLSearchParams(s.query);
    p.delete('group');
    p.delete('soldOut');
    if (!p.has('sort')) p.set('sort', 'brand_asc');
    return p.toString();
  }, [s.query]);

  const r = useData<InventoryResponse>(allowed ? `/admin/inventory?${apiQuery}` : null);
  const allBrands = useData<{ id: string; name: string }[]>(allowed ? '/admin/brands' : null);
  const cats = useData<{ id: string; path: string }[]>(allowed ? '/admin/categories' : null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [exporting, setExporting] = useState(false);

  const d = r.data;
  const filtered = FILTER_KEYS.some((k) => s.get(k));

  const exportCsv = async () => {
    setExporting(true);
    try {
      const p = new URLSearchParams(apiQuery);
      p.delete('page');
      p.delete('perPage');
      const x = await fetch(`/api/v1/admin/inventory/export.csv?${p}`);
      if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out'));
      if (!x.ok) throw new RequestError(x.status, ((await x.json().catch(() => ({}))) as { message?: string }).message ?? 'The export failed');
      const u = URL.createObjectURL(await x.blob());
      const a = document.createElement('a');
      a.href = u;
      a.download = 'inventory.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 10_000);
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

  const toggleRow = (id: string) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  const colCount = 6 + (canCost ? 1 : 0);

  return <>
    <Head title="Inventory">
      <button type="button" className="btn btn-outline btn-sm" disabled={exporting || !d?.total} onClick={() => void exportCsv()}><Download size={16} aria-hidden />Export CSV</button>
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

    {/* Brand-wise quick strip: click any brand to filter immediately */}
    {d && d.brands.length > 0 && <div className="no-print mb-4 overflow-x-auto" tabIndex={0} role="region" aria-label="Filter by brand">
      <div className="flex w-max items-center gap-2 py-1">
        <button type="button" aria-pressed={!s.get('brandId')} onClick={() => s.set({ brandId: '' })}
          className={`inline-flex min-h-9 items-center gap-2 rounded-full px-3.5 text-sm font-semibold whitespace-nowrap transition-colors ${!s.get('brandId') ? 'bg-brand text-white' : 'bg-white text-ink hover:bg-tint'}`}>
          All brands
          <span className={`rounded-full px-2 text-xs tabular-nums ${!s.get('brandId') ? 'bg-brand-dark' : 'bg-tint'}`}>{d.summary.totalUnits.toLocaleString('en')}</span>
        </button>
        {d.brands.map((b) => {
          const on = s.get('brandId') === b.id;
          return <button key={b.id} type="button" aria-pressed={on} onClick={() => s.set({ brandId: on ? '' : b.id })}
            className={`inline-flex min-h-9 items-center gap-2 rounded-full px-3.5 text-sm font-semibold whitespace-nowrap transition-colors ${on ? 'bg-brand text-white' : 'bg-white text-ink hover:bg-tint'}`}>
            {b.name}
            <span className={`rounded-full px-2 text-xs tabular-nums ${on ? 'bg-brand-dark' : 'bg-tint'}`}>{b.totalUnits.toLocaleString('en')}</span>
          </button>;
        })}
      </div>
    </div>}

    <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); s.set({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() }); }}>
      <Find id="inv-q" name="q" value={s.q} placeholder="Product, SKU, brand, batch, PU-... or supplier" />
      <Pick id="inv-brand" label="Brand" on={!!s.get('brandId')}>
        <select id="inv-brand" value={s.get('brandId')} onChange={(e) => s.set({ brandId: e.target.value })}>
          <option value="">All brands</option>
          {(allBrands.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          <option value="__none__">No brand</option>
        </select>
      </Pick>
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
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-ink">
          <input type="checkbox" className="check" checked={showSoldOut} onChange={(e) => s.set({ soldOut: e.target.checked ? '1' : '' })} />
          Show sold-out batches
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
                <th scope="col">Purchase batches</th>
                <th scope="col">Next expiry</th>
                {canCost && <th scope="col">Stock value</th>}
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {sections.map((sec) => (
                <Fragment key={sec.key}>
                  {sec.name && <tr className="bg-soft/65">
                    <td colSpan={colCount} className="py-2.5">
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
                  {sec.items.map((item) => {
                    const visibleBatches = showSoldOut ? item.batches : item.batches.filter((b) => b.quantity > 0);
                    const preview = visibleBatches.length ? visibleBatches.slice(0, 2) : item.batches.slice(0, 1);
                    const isOpen = !!expanded[item.variantId];
                    const hasMore = item.batches.length > preview.length || (!showSoldOut && item.batches.length > visibleBatches.length);
                    const expTone = expiryTone(item.nextExpiry);
                    return (
                      <Fragment key={item.variantId}>
                        <tr>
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
                          <td className="min-w-72">
                            {item.batches.length === 0 ? (
                              <span className="text-sm text-body">No batches yet</span>
                            ) : (
                              <div className="grid gap-1.5">
                                {preview.map((b) => <BatchPill key={b.id} b={b} canPurchase={canPurchase} showCost={canCost} />)}
                                {hasMore && (
                                  <button type="button" aria-expanded={isOpen} onClick={() => toggleRow(item.variantId)}
                                    className="inline-flex w-fit items-center gap-1 text-xs font-semibold text-brand hover:underline">
                                    {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                                    {isOpen ? 'Hide full batch history' : `View all ${item.batches.length} batches (${item.activeBatchCount} active)`}
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap">
                            {item.nextExpiry ? (
                              <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${expTone === 'bad' ? TONE.bad : expTone === 'warn' ? TONE.warn : 'bg-tint text-ink'}`}>
                                {day(item.nextExpiry)}
                              </span>
                            ) : '—'}
                          </td>
                          {canCost && <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{item.stockValue !== null ? formatBDT(item.stockValue) : '—'}</td>}
                          <td className="whitespace-nowrap">
                            <span className="acts">
                              <Link href={`/stock/${item.variantId}`} className="act">Stock card</Link>
                              {canAdjust && <Link href={`/adjustments/new?variantId=${item.variantId}`} className="act">Adjust</Link>}
                            </span>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-tint/45">
                            <td colSpan={colCount} className="px-4 py-3">
                              <p className="mb-2 text-xs font-semibold tracking-wide text-body uppercase">
                                All batches for {item.productName}{item.variantName ? ` (${item.variantName})` : ''}
                              </p>
                              <div className="overflow-x-auto rounded-xl border border-line bg-white">
                                <table className="tbl text-sm">
                                  <thead>
                                    <tr>
                                      <th scope="col">Batch code</th>
                                      <th scope="col">Purchase</th>
                                      <th scope="col">Supplier</th>
                                      <th scope="col">Purchased qty</th>
                                      <th scope="col">Remaining</th>
                                      <th scope="col">Expiry</th>
                                      <th scope="col">Received</th>
                                      {canCost && <th scope="col">Unit cost</th>}
                                      {canCost && <th scope="col">Value</th>}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {item.batches.map((b) => (
                                      <tr key={b.id} className={b.quantity <= 0 ? 'opacity-65' : undefined}>
                                        <td className="font-semibold text-ink">{b.code}</td>
                                        <td className="whitespace-nowrap">
                                          {b.purchase ? (
                                            <>
                                              {canPurchase ? <A href={`/purchases/${b.purchase.id}`}>{b.purchase.purchaseNumber}</A> : <b className="text-ink">{b.purchase.purchaseNumber}</b>}
                                              <span className="block text-xs">{[b.purchase.invoiceNo ? `Inv ${b.purchase.invoiceNo}` : null, day(b.purchase.purchasedAt)].filter(Boolean).join(' · ')}</span>
                                            </>
                                          ) : <Badge value={b.source === 'OPENING' ? 'Opening stock' : 'Other'} tone="muted" />}
                                        </td>
                                        <td>{b.supplier ? (can(P.LEDGER_VIEW) && b.source === 'PURCHASE' ? <A href={`/suppliers/${b.supplier.id}`}>{b.supplier.name}</A> : b.supplier.name) : '—'}</td>
                                        <td className="tabular-nums">{b.purchasedQty ?? '—'}</td>
                                        <td className="font-semibold text-ink tabular-nums">{b.quantity}</td>
                                        <td className="whitespace-nowrap">{day(b.expiresAt)}</td>
                                        <td className="whitespace-nowrap">{day(b.receivedAt)}</td>
                                        {canCost && <td className="whitespace-nowrap tabular-nums">{b.unitCost !== null ? formatBDT(b.unitCost) : '—'}</td>}
                                        {canCost && <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{b.value !== null ? formatBDT(b.value) : '—'}</td>}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager {...d} sizes />
    </>}</State>
  </>;
}
