'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { Paginated, PriceRequestDTO, WantedProductDTO } from '@roopelle/shared';
import { useState } from 'react';
import { api } from '@/lib/client';
import { DateRangePick } from './filter-popovers';
import { useAdmin } from './shell';
import { A, date, Find, Head, label, Pager, Pick, State, Table, useData, useListState } from './ui';

const STATUSES = ['NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

function Product({ p }: { p: { variantId: string; productName: string; variantName: string | null; sku: string | null } }) {
  return <><A href={`/stock/${p.variantId}`}>{p.productName}</A>{(p.variantName || p.sku) && <span className="block text-xs">{[p.variantName, p.sku && `SKU: ${p.sku}`].filter(Boolean).join(' · ')}</span>}</>;
}
const Units = ({ n }: { n: number }) => (n > 0 ? <b className="text-ok">{n}</b> : <span className="text-brand-dark">Out of stock</span>);

/** What Customers asked for while it was out of stock, and the price they would pay. */
export function Demand() {
  const s = useListState(); const { can, notify } = useAdmin(); const [saving, setSaving] = useState('');
  const r = useData<Paginated<PriceRequestDTO> & { top: WantedProductDTO[] }>(can(P.REQUEST_MANAGE) ? `/admin/price-requests?${s.query}` : null); const d = r.data;
  if (!can(P.REQUEST_MANAGE)) return <><Head title="Customer demand" /><p className="panel">You do not have permission to view customer demand.</p></>;
  const move = async (x: PriceRequestDTO, status: string) => { setSaving(x.id); try { await api(`/admin/price-requests/${x.id}`, 'PATCH', { status }); await r.reload(); } catch (e) { notify((e as Error).message); } finally { setSaving(''); } };
  return <><Head title="Customer demand" />
    <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); s.set({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() }); }}>
      <Find id="demand-q" name="q" value={s.q} placeholder="Product, SKU, customer or phone" />
      <DateRangePick label="Requested" from={s.get('from')} to={s.get('to')} onChange={(from, to) => s.set({ from, to })} />
      <Pick id="demand-status" label="Status" on={!!s.get('status')}><select id="demand-status" value={s.get('status')} onChange={(e) => s.set({ status: e.target.value })}><option value="">All</option>{STATUSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Pick>
      <button className="btn">Search</button>
    </form>
    <State {...r}>{d && <div className="grid grid-cols-1 gap-4">
      {d.top.length > 0 && <section><h2 className="sec-h">Most wanted products</h2>
        <Table heads={['Product', 'Customers', 'Wanted qty', 'Best offer', 'Selling price', 'On hand']} empty="">{d.top.map((p) => <tr key={p.variantId}><td className="min-w-56"><Product p={p} /></td><td className="tabular-nums">{p.customers}</td><td className="font-semibold text-ink tabular-nums">{p.quantity}</td><td className="whitespace-nowrap tabular-nums">{formatBDT(p.bestOffer)}</td><td className="whitespace-nowrap tabular-nums">{formatBDT(p.sellingPrice)}</td><td className="whitespace-nowrap tabular-nums"><Units n={p.onHand} /></td></tr>)}</Table></section>}
      <section><h2 className="sec-h">Requests</h2>
        <Table heads={['Product', 'Customer', 'Offered price', 'Selling price', 'Qty', 'Note', 'Requested', 'Status']} empty="No customer has asked for an out-of-stock product yet.">{d.items.map((x) => <tr key={x.id}>
          <td className="min-w-56"><Product p={x} /></td>
          <td className="whitespace-nowrap">{can(P.CUSTOMER_VIEW) ? <A href={`/customers/${x.customer.id}`}>{x.customer.name}</A> : <b className="text-ink">{x.customer.name}</b>}{x.customer.phone && <a className="block text-sm hover:text-brand" href={`tel:${x.customer.phone}`}>{x.customer.phone}</a>}</td>
          <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.offeredPrice)}</td><td className="whitespace-nowrap tabular-nums">{formatBDT(x.sellingPrice)}</td><td className="tabular-nums">{x.quantity}</td>
          <td className="max-w-[40ch] whitespace-pre-wrap">{x.note ?? '—'}</td><td className="whitespace-nowrap">{date(x.createdAt)}</td>
          <td><select className="field w-36" aria-label={`Status of ${x.customer.name}’s request for ${x.productName}`} disabled={saving === x.id} value={x.status} onChange={(e) => void move(x, e.target.value)}>{STATUSES.map((v) => <option key={v} value={v}>{label(v)}</option>)}</select></td>
        </tr>)}</Table><Pager {...d} sizes /></section>
    </div>}</State></>;
}
