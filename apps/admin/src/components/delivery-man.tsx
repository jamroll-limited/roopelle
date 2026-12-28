'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { DeliveryManLedgerDTO, DeliveryManPageDTO, DeliveryOrderDTO, HandoverDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { CutoffBanner, LockNote, useCutoffLock } from './cutoff';
import { useAdmin } from './shell';
import { cash, waited } from './handovers';
import { holds, LedgerTable } from './partner-ledger';
import { Badge, day, Empty, Head, Pager, Pick, State, useData, useListState } from './ui';

const NO_PARTNER = 'Your Employee account is not set up as a Delivery partner yet. Ask an Admin to add you under Delivery partners.';

type Mode = 'DELIVERED' | 'PARTIAL_DELIVERY' | 'RETURNED';
const MODES: [Mode, string][] = [['DELIVERED', 'Delivered'], ['PARTIAL_DELIVERY', 'Partial delivery'], ['RETURNED', 'Returned']];
const SHOW: [string, string][] = [['', 'To report'], ['all', 'All'], ...MODES];
const why = (e: unknown) => (e instanceof RequestError ? (e.fields.cashCollected ?? e.fields.lines ?? e.message) : e instanceof Error ? e.message : 'Something went wrong. Please try again.');

/**
 * One of his orders. Handed over: three big buttons, then a short form for what happened (kept quantity per line for a Partial delivery, the cash taken,
 * an optional note). Reported: what he reported and what is expected back at the store. Reporting is final; only a Manager can change it.
 */
function OutcomeCard({ o, done }: { o: DeliveryOrderDTO; done: () => void }) {
  const [mode, setMode] = useState<Mode | null>(null); const [kept, setKept] = useState<Record<string, number>>(() => Object.fromEntries(o.lines.map((l) => [l.itemId, l.quantity])));
  const [cashIn, setCashIn] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const reported = o.status !== 'HANDED_OVER';
  const keptUnits = o.lines.reduce((s, l) => s + (kept[l.itemId] ?? 0), 0); const ordered = o.lines.reduce((s, l) => s + l.quantity, 0); const partialOk = keptUnits > 0 && keptUnits < ordered;
  const start = (m: Mode) => { setMode(m); setError(''); setCashIn(m === 'DELIVERED' ? o.cashToCollect : m === 'RETURNED' || o.paymentStatus === 'PAID' ? '0' : ''); };
  const step = (id: string, by: number, max: number) => setKept((k) => ({ ...k, [id]: Math.min(max, Math.max(0, (k[id] ?? 0) + by)) }));
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); if (!mode) return; setBusy(true); setError('');
    try {
      await api(`/admin/me/orders/${o.id}/outcome`, 'POST', { outcome: mode, cashCollected: mode === 'RETURNED' ? '0' : cashIn.trim(), ...(mode === 'PARTIAL_DELIVERY' && { lines: o.lines.map((l) => ({ itemId: l.itemId, keptQuantity: kept[l.itemId] ?? 0 })) }), ...(note.trim() && { note: note.trim() }) });
      done();
    } catch (x) { setError(why(x)); setBusy(false); }
  };
  return <section className="panel mb-4" aria-label={`Order ${o.orderNumber}`}>
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-lg">{o.invoiceNumber ?? o.orderNumber} · {o.customerName}</h2>{reported && <Badge value={o.status} />}</div>
    <p className="text-sm">{o.address}{o.policeStation ? ` (${o.policeStation})` : ''}</p>
    <p className="mb-3 text-sm"><a href={`tel:${o.phone}`} className="font-semibold text-brand underline">{o.phone}</a> · {reported ? `Collected ${formatBDT(o.cashCollected ?? '0')}` : <>Cash to collect <strong className="text-ink">{cash(o.cashToCollect)}</strong></>}</p>
    <ul className="mb-3 grid gap-2 text-sm">{o.lines.map((l) => <li key={l.itemId}>
      <span className="flex justify-between gap-3"><span className="min-w-0">{l.name}{l.variant ? `, ${l.variant}` : ''}</span><span className="shrink-0 font-semibold text-ink">{reported ? `Kept ${l.keptQuantity ?? 0} of ${l.quantity}` : `× ${l.quantity}`}</span></span>
      {reported && l.refused > 0 && <span className="block">{l.refused} to bring back to the store{l.missing > 0 ? `, ${l.missing} recorded missing` : ''}</span>}
    </li>)}</ul>
    {!reported && !mode && <div className="grid gap-2 sm:grid-cols-3">{MODES.map(([m, t]) => <button key={m} type="button" className={`btn min-h-11 ${m === 'DELIVERED' ? '' : 'btn-outline'}`} onClick={() => start(m)}>{t}</button>)}</div>}
    {!reported && mode && <form className="grid gap-3 border-t border-line pt-3" onSubmit={send}>
      <p className="font-semibold text-ink">{MODES.find(([m]) => m === mode)?.[1]}</p>
      {mode === 'PARTIAL_DELIVERY' && <><p className="text-sm">Set how many of each the Customer kept. The refused items come back to the store.</p>
        <ul className="grid gap-2">{o.lines.map((l) => <li key={l.itemId} className="flex items-center justify-between gap-3"><span className="min-w-0 text-sm">{l.name}{l.variant ? `, ${l.variant}` : ''}</span>
          <span className="flex shrink-0 items-center gap-1"><button type="button" className="btn btn-outline min-h-11 min-w-11 px-0" aria-label={`Keep one fewer ${l.name}`} disabled={(kept[l.itemId] ?? 0) <= 0} onClick={() => step(l.itemId, -1, l.quantity)}>−</button>
            <output className="w-16 text-center font-semibold text-ink" aria-label={`${l.name} kept`}>{kept[l.itemId] ?? 0} of {l.quantity}</output>
            <button type="button" className="btn btn-outline min-h-11 min-w-11 px-0" aria-label={`Keep one more ${l.name}`} disabled={(kept[l.itemId] ?? 0) >= l.quantity} onClick={() => step(l.itemId, 1, l.quantity)}>+</button></span></li>)}</ul>
        {!partialOk && <p role="status" className="text-sm text-brand-dark">Keep at least one item and refuse at least one. Otherwise mark the order Delivered or Returned.</p>}</>}
      {mode === 'RETURNED' && <p className="text-sm">Every item comes back to the store. Nothing is collected.</p>}
      {mode !== 'RETURNED' && <div><label className="label" htmlFor={`cash-${o.id}`}>Cash collected</label><input id={`cash-${o.id}`} className="field" inputMode="decimal" autoComplete="off" required value={cashIn} onChange={(e) => setCashIn(e.target.value)} />
        <p className="mt-1 text-sm">{mode === 'DELIVERED' ? (o.paymentStatus === 'PAID' ? 'Already paid: collect nothing.' : `To collect ${formatBDT(o.cashToCollect)}.`) : o.paymentStatus === 'PAID' ? 'Already paid: collect nothing.' : 'Take what the Customer owes for what they kept, with the delivery and packaging charges. The total is worked out when you confirm.'}</p></div>}
      <div><label className="label" htmlFor={`note-${o.id}`}>Note (optional)</label><input id={`note-${o.id}`} className="field" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      {error && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">{error}</p>}
      <p className="text-sm">You cannot change this afterwards. Only a Manager can.</p>
      <div className="grid grid-cols-2 gap-2"><button type="button" className="btn btn-outline min-h-11" disabled={busy} onClick={() => setMode(null)}>Back</button><button type="submit" className="btn min-h-11" disabled={busy || (mode === 'PARTIAL_DELIVERY' && !partialOk)}>Confirm</button></div>
    </form>}
  </section>;
}

/** My orders: the signed-in Delivery man's own Handed-over orders first, to report on his phone; the finished ones through the filter. */
export function MyOrders() {
  const { can } = useAdmin(); const allowed = can(P.DELIVERY_OWN); const s = useListState();
  const r = useData<DeliveryManPageDTO<DeliveryOrderDTO>>(allowed ? `/admin/me/orders?page=${s.page}&perPage=25${s.status ? `&status=${s.status}` : ''}` : null);
  if (!allowed) return <><Head title="My orders" /><p role="alert" className="panel">You do not have permission to see your orders.</p></>;
  return <><Head title="My orders" /><p className="mb-4">Orders you accepted. Report each one when you reach the Customer.</p>
    <div className="filterbar"><Pick id="mo-status" label="Show" on={!!s.status}><select id="mo-status" value={s.status} onChange={(e) => s.set({ status: e.target.value })}>{SHOW.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Pick></div>
    <State {...r}>{r.data && (!r.data.partner ? <Empty>{NO_PARTNER}</Empty> : r.data.items.length ? <>{r.data.items.map((o) => <OutcomeCard key={o.id} o={o} done={r.reload} />)}<Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} /></> : <Empty>{s.status ? 'No orders match.' : 'No orders waiting for you to report.'}</Empty>)}</State></>;
}

/** One waiting Handover. He ticks the parcels he did not receive (with an optional reason) and accepts the rest; accepting is final. */
function HandoverCard({ h, done }: { h: HandoverDTO; done: () => void }) {
  const locked = useCutoffLock().locked('dispatch');
  const [missing, setMissing] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const lost = h.items.filter((i) => i.orderId in missing);
  const accept = async () => {
    setBusy(true); setError('');
    try { await api(`/admin/me/handovers/${h.id}/accept`, 'POST', { flagged: lost.map((i) => ({ orderId: i.orderId, ...(missing[i.orderId].trim() && { reason: missing[i.orderId].trim() }) })) }); done(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.'); setBusy(false); }
  };
  return <section className="panel mb-4" aria-label={`Handover for ${day(h.deliveryDate)}`}>
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-lg">Delivery {day(h.deliveryDate)}</h2><span className="text-sm">Waiting {waited(h.ageMinutes)}</span></div>
    <p className="mb-3">{h.parcels} {h.parcels === 1 ? 'parcel' : 'parcels'} · Cash to collect <strong className="text-ink">{formatBDT(h.cashToCollect)}</strong></p>
    <ul className="mb-4 grid gap-3">{h.items.map((i) => <li key={i.id} className="rounded-xl border border-line p-3">
      <p className="font-semibold text-ink">{i.invoiceNumber} · {i.customerName}</p>
      <p className="text-sm">{i.address}{i.policeStation ? ` (${i.policeStation})` : ''}</p>
      <p className="text-sm">{i.phone} · {cash(i.cashToCollect)}</p>
      <label className="mt-2 flex min-h-11 items-center gap-3"><input type="checkbox" className="check" checked={i.orderId in missing} onChange={(e) => { const on = e.target.checked; setMissing((m) => (on ? { ...m, [i.orderId]: '' } : Object.fromEntries(Object.entries(m).filter(([k]) => k !== i.orderId)))); }} />I did not receive this parcel</label>
      {i.orderId in missing && <input className="field mt-1" aria-label={`Why ${i.invoiceNumber} was not received`} placeholder="Reason (optional)" maxLength={200} value={missing[i.orderId]} onChange={(e) => setMissing((m) => ({ ...m, [i.orderId]: e.target.value }))} />}
    </li>)}</ul>
    {error && <p role="alert" className="mb-3 rounded-xl border border-brand bg-soft p-3 text-ink">{error}</p>}
    <button type="button" className="btn w-full sm:w-auto" disabled={busy || locked} onClick={accept}>{lost.length ? `Accept ${h.parcels - lost.length} of ${h.parcels}, report ${lost.length} missing` : `Accept ${h.parcels === 1 ? 'parcel' : `all ${h.parcels} parcels`}`}</button>
    {locked && <div className="mt-2"><LockNote scope="dispatch" /></div>}
  </section>;
}

export function MyHandovers() {
  const { can } = useAdmin(); const allowed = can(P.HANDOVER_ACCEPT); const r = useData<DeliveryManPageDTO<HandoverDTO>>(allowed ? '/admin/me/handovers?perPage=50' : null);
  if (!allowed) return <><Head title="My handovers" /><p role="alert" className="panel">You do not have permission to see handovers.</p></>;
  return <><Head title="My handovers" /><CutoffBanner scope="dispatch" /><p className="mb-4">Parcels the office hands to you. Accept each one when you receive it.</p>
    <State {...r}>{r.data && (!r.data.partner ? <Empty>{NO_PARTNER}</Empty> : r.data.items.length ? r.data.items.map((h) => <HandoverCard key={h.id} h={h} done={r.reload} />) : <Empty>No handovers waiting for you.</Empty>)}</State></>;
}

export function MyLedger() {
  const { can } = useAdmin(); const allowed = can(P.LEDGER_OWN); const r = useData<DeliveryManLedgerDTO>(allowed ? '/admin/me/ledger' : null);
  if (!allowed) return <><Head title="My ledger" /><p role="alert" className="panel">You do not have permission to see your ledger.</p></>;
  const l = r.data;
  return <><Head title="My ledger" /><p className="mb-4">Cash you owe Roopelle for delivered orders and missing goods, line by line. A plus adds to what you owe; a minus is cash you handed over.</p>
    <State {...r}>{l && (l.partner ? <>
      <dl className="panel mb-4"><dt className="text-sm">Balance to hand over</dt><dd className="mt-1 text-2xl font-semibold text-ink">{holds(l.balance)}</dd></dl>
      <LedgerTable lines={l.lines} />
    </> : <Empty>{NO_PARTNER}</Empty>)}</State></>;
}
