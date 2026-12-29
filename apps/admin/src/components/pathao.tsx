'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { RefreshCw, Send } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { CutoffBanner, useCutoffLock } from './cutoff';
import { Form, Field } from './form';
import { useAdmin } from './shell';
import { A, Act, Badge, Dialog, Head, State, Table, TONE, date, label, useData } from './ui';

interface View { state: 'STARTED' | 'BOOKED' | 'FAILED' | 'TIMED_OUT'; consignmentId: string | null; trackingUrl: string | null; pathaoStatus: string | null; failureReason: string | null; needsStaffCheck: boolean; staffCheckNote: string | null; deliveryFee: string | null; collectedAmount: string | null; amountToCollect: string; bookedAt: string | null; canClear: boolean }
interface Ready { id: string; orderNumber: string; invoiceNumber: number | null; customerName: string; phone: string; address: string; policeStation: string | null; mapped: boolean; cashToCollect: string; consignment: View | null }
interface Open extends View { orderId: string; orderNumber: string; orderStatus: string }
interface Queue { driver: 'fake' | 'http'; missingConfig: string[]; ready: Ready[]; open: Open[] }
interface Booked { orderId: string; orderNumber: string | null; ok: boolean; consignmentId?: string; reason?: string }
interface Synced { checked: number; changed: { orderNumber: string; consignmentId: string; from: string; to: string }[]; unchanged: number; errors: { orderNumber: string; reason: string }[] }

/** The most orders one booking run takes; the same limit the server enforces. */
const MAX = 100;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** A new booking is allowed for a first try and after a refusal; every other state waits (booked, in progress, or staff to check). */
const bookable = (r: Ready) => !r.consignment || r.consignment.state === 'FAILED';
const Notice = ({ tone, children }: { tone: 'warn' | 'ok'; children: React.ReactNode }) => <div role={tone === 'warn' ? 'alert' : 'status'} className={`mb-4 rounded-2xl p-4 ${TONE[tone]}`}>{children}</div>;

function Track({ c }: { c: View }) {
  if (!c.consignmentId) return <>—</>;
  return c.trackingUrl ? <a href={c.trackingUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline underline-offset-2">{c.consignmentId}<span className="sr-only"> (opens Pathao tracking in a new tab)</span></a> : <>{c.consignmentId}</>;
}

export function PathaoQueue() {
  const r = useData<Queue>('/admin/pathao'); const d = r.data; const { can, notify, reloadOverview, reloadStages } = useAdmin(); const { reload } = r; const locked = useCutoffLock().locked('dispatch');
  const [sel, setSel] = useState<string[]>([]); const [busy, setBusy] = useState<'book' | 'resync' | null>(null);
  const [booked, setBooked] = useState<Booked[]>([]); const [synced, setSynced] = useState<Synced | null>(null); const [clear, setClear] = useState<Open | null>(null);
  useEffect(() => { if (d) setSel((x) => x.filter((id) => d.ready.some((o) => o.id === id && bookable(o)))); }, [d]); // never act on rows that are no longer listed
  const unavailable = !d || d.missingConfig.length > 0;
  const pickable = d?.ready.filter(bookable) ?? [];
  const send = async () => {
    setBusy('book'); setSynced(null);
    try {
      const x = await api<{ results: Booked[] }>('/admin/pathao/book', 'POST', { orderIds: sel });
      setBooked(x.results); setSel([]);
      const ok = x.results.filter((y) => y.ok).length; notify(`${plural(ok, 'order')} sent to Pathao${ok < x.results.length ? `, ${x.results.length - ok} not sent` : ''}`);
      await reload(); reloadOverview(); reloadStages();
    } catch (e) { notify((e as Error).message); } finally { setBusy(null); }
  };
  const resync = async () => {
    setBusy('resync'); setBooked([]);
    try { setSynced(await api<Synced>('/admin/pathao/resync', 'POST')); await reload(); reloadOverview(); reloadStages(); } catch (e) { notify((e as Error).message); } finally { setBusy(null); }
  };
  return <>
    <Head title="Pathao">
      {can(P.SETTINGS_EDIT) && <Link href="/settings#pathao" className="btn btn-outline btn-sm">Pathao setup</Link>}
      <button type="button" className="btn btn-outline btn-sm" disabled={unavailable || busy !== null} onClick={resync}><RefreshCw size={16} aria-hidden />{busy === 'resync' ? 'Checking Pathao…' : 'Resync with Pathao'}</button>
      <button type="button" className="btn btn-sm" disabled={unavailable || !sel.length || sel.length > MAX || busy !== null || locked} title={locked ? 'Dispatch is locked by the daily cutoff' : undefined} onClick={send}><Send size={16} aria-hidden />{busy === 'book' ? 'Sending…' : `Send ${sel.length} to Pathao`}</button>
    </Head>
    <CutoffBanner scope="dispatch" />
    <State {...r}>{d && <>
      {d.driver === 'fake' && <Notice tone="warn"><b>Test mode.</b> Pathao is not connected: bookings are made on a built-in fake courier and nothing reaches Pathao.</Notice>}
      {d.missingConfig.length > 0 && <Notice tone="warn"><b>Pathao is not set up.</b> Sending and resync are off until the server has: <span className="[overflow-wrap:anywhere]">{d.missingConfig.join(', ')}.</span></Notice>}
      {sel.length > MAX && <Notice tone="warn">Select at most {MAX} orders for one run; {plural(sel.length - MAX, 'order')} too many.</Notice>}
      {booked.length > 0 && <div className="panel mb-4" role="status"><div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-lg">Result of the last send</h2><Act onClick={() => setBooked([])}>Dismiss</Act></div>
        <ul className="grid gap-1">{booked.map((b) => <li key={b.orderId}><b className="text-ink">{b.orderNumber ?? 'Order'}</b>: {b.ok ? <span className="text-ok">sent to Pathao, consignment {b.consignmentId}</span> : <span className="text-brand-dark">not sent. {b.reason}</span>}</li>)}</ul></div>}
      {synced && <div className="panel mb-4" role="status"><div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-lg">Result of the resync</h2><Act onClick={() => setSynced(null)}>Dismiss</Act></div>
        <p>Checked {plural(synced.checked, 'consignment')}: {synced.changed.length} changed, {synced.unchanged} unchanged{synced.errors.length ? `, ${synced.errors.length} could not be read` : ''}.</p>
        {(synced.changed.length > 0 || synced.errors.length > 0) && <ul className="mt-2 grid gap-1">{synced.changed.map((c) => <li key={c.consignmentId}><b className="text-ink">{c.orderNumber}</b>: {label(c.from)} → {label(c.to)}</li>)}{synced.errors.map((e) => <li key={e.orderNumber} className="text-brand-dark"><b>{e.orderNumber}</b>: {e.reason}</li>)}</ul>}</div>}

      <section className="mb-8" aria-labelledby="pathao-ready"><div className="mb-3 flex flex-wrap items-center gap-3"><h2 id="pathao-ready" className="text-lg">Packed orders for Pathao</h2><span className="text-sm">{plural(d.ready.length, 'order')}</span></div>
        <Table heads={[<input key="all" type="checkbox" className="check" aria-label="Select all orders that can be sent" disabled={!pickable.length} checked={pickable.length > 0 && pickable.every((o) => sel.includes(o.id))} onChange={(e) => setSel(e.target.checked ? pickable.map((o) => o.id) : [])} />, 'Invoice', 'Order', 'Customer', 'Address', 'Cash to collect', 'Pathao']} empty="No Packed order is going to Pathao. An order shows here when it is Packed and its Police station uses a Delivery partner whose courier code is PATHAO.">
          {d.ready.map((o) => <tr key={o.id}>
            <td>{bookable(o) ? <input type="checkbox" className="check" aria-label={`Select ${o.orderNumber}`} checked={sel.includes(o.id)} onChange={(e) => setSel((x) => (e.target.checked ? [...x, o.id] : x.filter((i) => i !== o.id)))} /> : null}</td>
            <td className="font-semibold text-ink">{o.invoiceNumber}</td><td><A href={`/orders/${o.id}`}>{o.orderNumber}</A></td>
            <td>{o.customerName}<span className="block text-sm">{o.phone}</span></td>
            <td className="min-w-56">{o.address}{o.policeStation && <span className="block text-sm">{o.mapped ? `${o.policeStation}: Pathao area set` : `${o.policeStation}: no Pathao area, Pathao reads the address`}</span>}</td>
            <td>{o.cashToCollect === '0.00' ? 'Paid' : formatBDT(o.cashToCollect)}</td>
            <td className="min-w-48">{o.consignment ? <><Badge value={o.consignment.state} />{o.consignment.failureReason && <span className="mt-1 block text-sm text-brand-dark">{o.consignment.failureReason}</span>}</> : <span className="text-sm">Not sent</span>}</td>
          </tr>)}
        </Table></section>

      <section aria-labelledby="pathao-open"><div className="mb-3 flex flex-wrap items-center gap-3"><h2 id="pathao-open" className="text-lg">With Pathao</h2><span className="text-sm">{plural(d.open.length, 'consignment')}</span></div>
        <Table heads={['Order', 'Consignment', 'Pathao status', 'Order status', 'Delivery fee', 'Cash', 'Booked', '']} empty="Nothing is out with Pathao and nothing needs a check.">
          {d.open.map((c) => <tr key={c.orderId}>
            <td><A href={`/orders/${c.orderId}`}>{c.orderNumber}</A></td><td><Track c={c} /></td>
            <td className="min-w-44">{c.pathaoStatus ?? <Badge value={c.state} />}{c.needsStaffCheck && <span className={`mt-1 flex w-fit rounded-full px-2 text-sm font-semibold ${TONE.warn}`}>Needs a check</span>}{c.staffCheckNote && <span className="mt-1 block text-sm">{c.staffCheckNote}</span>}{c.failureReason && <span className="mt-1 block text-sm text-brand-dark">{c.failureReason}</span>}</td>
            <td><Badge value={c.orderStatus} /></td>
            <td>{c.deliveryFee ? formatBDT(c.deliveryFee) : '—'}</td>
            <td>{c.collectedAmount ? `${formatBDT(c.collectedAmount)} collected` : `${formatBDT(c.amountToCollect)} to collect`}</td>
            <td>{date(c.bookedAt)}</td>
            <td>{c.canClear && <button type="button" className="btn btn-outline btn-sm" onClick={() => setClear(c)}>Clear check</button>}</td>
          </tr>)}
        </Table></section>
    </>}</State>
    <Dialog open={!!clear} onClose={() => setClear(null)} title={clear ? `Clear the check on ${clear.orderNumber}` : ''}>{clear && <Form submit="Clear the check" onSubmit={async (v) => { await api(`/admin/pathao/orders/${clear.orderId}/clear-check`, 'POST', { note: v.note }); setClear(null); notify(`${clear.orderNumber} checked`); await reload(); }}>
      <p>Look for this order in the Pathao panel first. Clear the check once you have looked: if Pathao has no booking for it, the order can be sent again. If Pathao has one, leave it and fix it in Pathao.</p>
      <Field name="note" label="What you found" as="textarea" optional />
    </Form>}</Dialog>
  </>;
}
