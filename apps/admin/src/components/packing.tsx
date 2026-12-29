'use client';
import { InvoiceDoc, printReady } from '@roopelle/shared/document';
import { orderCycle } from '@roopelle/shared/cutoff';
import { formatBDT } from '@roopelle/shared/money';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/client';
import { code128 } from '@/lib/code128';
import { CUTOFF_FILTER, CutoffBanner, CycleTag, LockNote, useCutoffLock } from './cutoff';
import { useAdmin } from './shell';
import { docImage, docLogo, useDocStore } from './document';
import { Logo } from './logo';
import { A, day, Empty, Head, Pick, State, Table, useData, useListState } from './ui';

interface Partner { id: string; name: string; kind: string }
interface PrintDeliveryMan { name: string; phone: string | null; partnerId: string | null; custom: boolean }
interface ListOrder { id: string; orderNumber: string; invoiceNumber: number | null; placedAt: string; customerName: string; phone: string; itemCount: number; paymentMethod: string; cashToCollect: string; partner: Partner | null; deliveryMan: PrintDeliveryMan | null }
interface Station { policeStationId: string | null; name: string; partner: Partner | null; orders: ListOrder[] }
interface Group { date: string | null; kind: 'tomorrow' | 'later' | 'overdue' | 'none'; stations: Station[] }
interface Packing { groups: Group[]; total: number }
interface PrintOrder {
  id: string; orderNumber: string; invoiceNumber: number | null; placedAt: string; deliveryDate: string | null;
  customerName: string; phone: string; address: string; policeStation: string | null; partner: Partner | null; deliveryMan: PrintDeliveryMan | null; paymentMethod: string; paymentStatus: string;
  items: { id: string; productName: string; variantName: string | null; sku: string | null; imageUrl: string | null; unitPrice: string; quantity: number; lineTotal: string }[];
  subtotal: string; discountTotal: string; couponCode: string | null; autoDiscountName: string | null; autoDiscountTotal: string | null; shippingTotal: string; shippingMethodName: string | null; packagingName: string | null; packagingTotal: string; grandTotal: string; cashToCollect: string;
  confirmedAt: string | null; status: string; outcomeTotal: string | null; paidInAdvance: string; customerNote: string | null; addressLines: string[];
}
type Printed = { id: string; orderNumber: string; ok: true; action: 'packed' | 'reprinted'; order: PrintOrder };
type Refused = { id: string; orderNumber: string | null; ok: false; reason: string };

/** The most orders one print takes; the same limit the server enforces. */
const MAX = 100;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const paid = (cash: string) => cash === '0.00';

export function PackingList() {
  const s = useListState(); const when = s.get('date'); const r = useData<Packing>(`/admin/packing${when ? `?date=${encodeURIComponent(when)}` : ''}`);
  const { cutoff, reloadStages } = useAdmin(); const { locked } = useCutoffLock(); const cycleAt = cutoff?.status.cycleCutoffIso; const cycle = cycleAt ? s.get('cycle') : '';
  // The cycle moves with the clock, so it is chosen here from what is already loaded.
  const d = useMemo(() => {
    if (!r.data || !cycleAt || !cycle) return r.data;
    const groups = r.data.groups.map((g) => ({ ...g, stations: g.stations.map((st) => ({ ...st, orders: st.orders.filter((o) => orderCycle({ cycleCutoffIso: cycleAt }, o.placedAt) === cycle) })).filter((st) => st.orders.length) })).filter((g) => g.stations.length);
    return { groups, total: groups.reduce((n, g) => n + g.stations.reduce((m, st) => m + st.orders.length, 0), 0) };
  }, [r.data, cycleAt, cycle]);
  const [sel, setSel] = useState<string[]>([]);
  useEffect(() => { if (d) setSel((x) => x.filter((id) => d.groups.some((g) => g.stations.some((st) => st.orders.some((o) => o.id === id))))); }, [d]); // never act on rows that are no longer listed
  // Printing happens in another tab: coming back shows a list without what was just packed.
  const { reload } = r; useEffect(() => { const again = () => { void reload(); reloadStages(); }; window.addEventListener('focus', again); return () => window.removeEventListener('focus', again); }, [reload, reloadStages]);
  const choose = (ids: string[], on: boolean) => setSel((x) => (on ? [...new Set([...x, ...ids])] : x.filter((i) => !ids.includes(i))));
  const box = (ids: string[], name: string) => <input type="checkbox" className="check" aria-label={name} checked={ids.length > 0 && ids.every((i) => sel.includes(i))} onChange={(e) => choose(ids, e.target.checked)} />;
  return <>
    <Head title="Packing list"><button type="button" className="btn btn-sm" disabled={!sel.length || sel.length > MAX || locked('packing')} title={locked('packing') ? 'Packing is locked by the daily cutoff' : undefined} onClick={() => window.open(`/packing/print?ids=${sel.join(',')}`, '_blank')}><Printer size={16} aria-hidden />Print {sel.length} selected</button></Head>
    <CutoffBanner scope="packing" />
    <form className="filterbar" onSubmit={(e) => e.preventDefault()}>
      <Pick id="pack-date" label="Delivery date" on={!!s.get('date')}><input id="pack-date" type="date" value={when} onChange={(e) => s.set({ date: e.target.value })} /></Pick>
      {cycleAt && <Pick id="pack-cycle" label="Cycle" on={!!cycle}><select id="pack-cycle" value={cycle} onChange={(e) => s.set({ cycle: e.target.value })}><option value="">All</option>{CUTOFF_FILTER.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Pick>}
      {when && <button type="button" className="btn btn-outline btn-sm" onClick={() => s.set({ date: '' })}>Show all dates</button>}
      <p className="ml-auto" role="status">{d ? `${plural(d.total, 'Confirmed order')}` : ''}</p>
    </form>
    {sel.length > MAX && <p className="mb-4 rounded-2xl bg-[#fff2d6] p-4 text-warn" role="alert">Select at most {MAX} orders for one print; {plural(sel.length - MAX, 'order')} too many.</p>}
    <State {...r}>{d && (d.groups.length ? d.groups.map((g) => {
      const title = g.kind === 'none' ? 'No Delivery date' : `${g.kind === 'tomorrow' ? 'Tomorrow, ' : g.kind === 'overdue' ? 'Overdue, ' : ''}${day(g.date)}`;
      const ids = g.stations.flatMap((st) => st.orders.map((o) => o.id));
      return <section key={g.date ?? 'none'} className="mb-8" aria-label={title}>
        <div className="mb-3 flex flex-wrap items-center gap-3">{box(ids, `Select all orders for ${title}`)}<h2 className="text-lg">{title}</h2><span className="text-sm">{plural(ids.length, 'order')}</span></div>
        {g.stations.map((st) => {
          const own = st.orders.map((o) => o.id);
          return <div key={st.policeStationId ?? 'none'} className="mb-4">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">{box(own, `Select all orders for ${st.name}, ${title}`)}<h3 className="font-semibold text-ink">{st.name}</h3><span className="text-sm">Station default: {st.partner?.name ?? 'None'}</span></div>
            <Table heads={[<span key="s" className="sr-only">Select</span>, 'Invoice', 'Order', 'Customer', 'Phone', 'Delivery partner', 'Items', 'Cash to collect']} empty="">
              {st.orders.map((o) => <tr key={o.id}><td>{box([o.id], `Select ${o.orderNumber}`)}</td><td className="font-semibold text-ink">{o.invoiceNumber}</td><td><A href={`/orders/${o.id}`}>{o.orderNumber}</A><CycleTag placedAt={o.placedAt} status="CONFIRMED" /></td><td>{o.customerName}</td><td>{o.phone}</td><td>{o.deliveryMan ? <>{o.deliveryMan.name}{o.deliveryMan.phone && <span className="block text-xs">{o.deliveryMan.phone}</span>}</> : o.partner?.name ?? 'Not assigned'}</td><td>{o.itemCount}</td><td>{paid(o.cashToCollect) ? 'Paid' : formatBDT(o.cashToCollect)}</td></tr>)}
            </Table>
          </div>;
        })}
      </section>;
    }) : <Empty>{cycle ? 'No Confirmed orders to pack in this cycle.' : when ? 'No Confirmed orders to pack for this Delivery date.' : 'No Confirmed orders to pack.'}</Empty>)}</State>
  </>;
}

const QUIET = 10; // modules of white on each side, the least a scanner needs
/** Code 128 barcode as SVG, 2 px per module on screen and a fixed height; the white background is part of the symbol. */
function Barcode({ value }: { value: string }) {
  const { bars, width } = useMemo(() => {
    const bars: [x: number, w: number][] = []; let x = QUIET;
    code128(value).forEach((w, i) => { if (i % 2 === 0) bars.push([x, w]); x += w; });
    return { bars, width: x + QUIET };
  }, [value]);
  return <figure className="grid justify-items-center"><svg viewBox={`0 0 ${width} 40`} width={width * 2} height={64} className="max-w-full bg-white" role="img" aria-label={`Barcode of invoice number ${value}`} shapeRendering="crispEdges">{bars.map(([x, w]) => <rect key={x} x={x} y={0} width={w} height={40} fill="#000" />)}</svg><figcaption className="mt-1 font-mono tracking-widest text-ink">{value}</figcaption></figure>;
}

const SHEET = 'panel mx-auto mb-4 print:mx-0 print:mb-0 print:break-after-page print:last:break-after-auto';
function Label({ o }: { o: PrintOrder }) {
  return <article className={`${SHEET} w-[105mm] max-w-full border-2 border-ink p-4 print:p-3`} aria-label={`Label ${o.invoiceNumber}`}>
    <div className="flex items-start justify-between gap-3 border-b-2 border-ink pb-2"><Logo className="h-7 w-auto text-brand" /><p className="text-right text-sm">{o.orderNumber}<br />Delivery {o.deliveryDate ? day(o.deliveryDate) : 'date not set'}</p></div>
    <p className="mt-3 text-sm">Police station</p><p className="text-2xl font-extrabold text-ink">{o.policeStation ?? 'No Police station'}</p>
    <p className="mt-2 text-sm">{o.deliveryMan ? 'Delivery man' : 'Delivery partner'}</p><p className="text-lg font-bold text-ink">{o.deliveryMan ? o.deliveryMan.name : o.partner?.name ?? 'Not assigned'}</p>{o.deliveryMan?.phone && <p className="text-sm font-semibold text-ink">{o.deliveryMan.phone}</p>}
    <div className="mt-3 border-t border-line pt-3"><p className="font-bold text-ink">{o.customerName}</p><p>{o.phone}</p><p className="text-sm">{o.address}</p></div>
    <div className="mt-3 rounded-xl border-2 border-ink p-2 text-center"><p className="text-sm">Cash to collect</p><p className="text-3xl font-extrabold text-ink">{paid(o.cashToCollect) ? 'Paid, collect nothing' : formatBDT(o.cashToCollect)}</p></div>
    <div className="mt-3">{o.invoiceNumber !== null && <Barcode value={String(o.invoiceNumber)} />}</div>
  </article>;
}

/** Nothing is packed until the button is pressed, so reloading or sharing this link never packs an order by accident. */
export function PackingPrint() {
  const ids = [...new Set((useSearchParams().get('ids') ?? '').split(',').filter(Boolean))];
  const [results, setResults] = useState<(Printed | Refused)[] | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [prints, setPrints] = useState(0); const store = useDocStore(); const locked = useCutoffLock().locked('packing');
  const run = async () => {
    setBusy(true); setError('');
    try { const r = await api<{ results: (Printed | Refused)[] }>('/admin/orders/print', 'POST', { ids }); setResults(r.results); if (r.results.some((x) => x.ok)) setPrints((n) => n + 1); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => { if (!prints) return; const t = setTimeout(() => void printReady(), 100); return () => clearTimeout(t); }, [prints]); // after the pages are drawn
  const good = (results ?? []).filter((r): r is Printed => r.ok); const refused = (results ?? []).filter((r): r is Refused => !r.ok);
  const done = (a: Printed['action']) => good.filter((r) => r.action === a).length;
  return <>
    <div className="no-print"><Head title="Print invoices and labels"><Link href="/packing" className="btn btn-outline btn-sm">Back to packing list</Link></Head><CutoffBanner scope="packing" />
      <section className="panel mb-4">
        {ids.length ? <>
          <p role="status" className="text-ink">{results ? `Packed ${done('packed')}, reprinted ${done('reprinted')}${refused.length ? `, not printed ${refused.length}` : ''}.` : `${plural(ids.length, 'order')} selected.`}</p>
          {!results && <p className="mt-1 text-sm">Printing packs each Confirmed order. An order that is already Packed is logged as reprinted; any other order is skipped.</p>}
          {error && <p role="alert" className="mt-2 text-brand-dark">{error}</p>}
          <button type="button" className="btn mt-3" disabled={busy || !store} onClick={() => void run()}><Printer size={16} aria-hidden />{results ? 'Print again' : `${locked ? 'Reprint' : 'Print'} ${plural(ids.length, 'order')}`}</button>
          {locked && !results && <div className="mt-2"><LockNote scope="packing" /><p className="text-sm">Orders that are already Packed can still be printed again.</p></div>}
          {refused.length > 0 && <div role="alert" className="mt-4 rounded-2xl bg-[#fff2d6] p-4 text-warn"><p className="font-semibold">Not printed</p><ul>{refused.map((r) => <li key={r.id}>{r.orderNumber ?? r.id}: {r.reason}</li>)}</ul></div>}
        </> : <p>No orders selected. Choose orders on the <A href="/packing">packing list</A>.</p>}
      </section>
    </div>
    <div>{store && good.flatMap(({ order: o }) => [<InvoiceDoc key={`i-${o.id}`} o={{ ...o, shipTo: { name: o.customerName, phone: o.phone, lines: o.addressLines } }} store={store} logo={docLogo} image={docImage} extra={[o.deliveryMan && `Delivery man: ${o.deliveryMan.name}${o.deliveryMan.phone ? ` (${o.deliveryMan.phone})` : ''}`]} />, <Label key={`l-${o.id}`} o={o} />])}</div>
  </>;
}
