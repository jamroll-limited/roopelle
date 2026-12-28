'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { HandoverDTO, HandoverRowDTO, HandoverScanDTO, Paginated } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { api } from '@/lib/client';
import { CutoffBanner, LockNote, useCutoffLock } from './cutoff';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Badge, date, day, Dialog, Head, Pager, Pick, State, Table, useData, useListState } from './ui';

interface PartnerOption { id: string; name: string; phone: string | null }

/** How long a Handover has waited: "45 min" or "3 h 5 min". */
export const waited = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`);
export const cash = (v: string) => (v === '0.00' ? 'Paid' : formatBDT(v));
const why = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });

/** Handovers not accepted yet, oldest first, so the longest wait leads; Store opens a new one here. */
export function HandoverList() {
  const { can, notify } = useAdmin(); const allowed = can(P.HANDOVER_MANAGE); const router = useRouter(); const s = useListState(); const locked = useCutoffLock().locked('dispatch');
  const [open, setOpen] = useState(false);
  const r = useData<Paginated<HandoverRowDTO>>(allowed ? `/admin/handovers?page=${s.page}&perPage=25${s.status ? `&status=${s.status}` : ''}` : null);
  const partners = useData<PartnerOption[]>(allowed && open ? '/admin/handovers/partners' : null);
  if (!allowed) return <><Head title="Handovers" /><p role="alert" className="panel">You do not have permission to manage Handovers.</p></>;
  return <>
    <Head title="Handovers"><button type="button" className="btn" disabled={locked} title={locked ? 'Dispatch is locked by the daily cutoff' : undefined} onClick={() => setOpen(true)}>Open a Handover</button></Head>
    <CutoffBanner scope="dispatch" />
    <p className="mb-4">Scan Packed parcels into a Handover for one Delivery man. He accepts it on his phone; until then it waits here.</p>
    <div className="filterbar">
      <Pick id="ho-status" label="Show" on={!!s.status}><select id="ho-status" value={s.status} onChange={(e) => s.set({ status: e.target.value })}><option value="">Not accepted yet</option><option value="ACCEPTED">Accepted</option><option value="all">All</option></select></Pick>
    </div>
    <State {...r}>{r.data && <>
      <Table heads={['Delivery man', 'Delivery date', 'Parcels', 'Cash to collect', 'Waiting', 'Status']} empty={s.status ? 'No Handovers match.' : 'Every Handover has been accepted.'}>
        {r.data.items.map((h) => <tr key={h.id}><td><A href={`/handovers/${h.id}`}>{h.partner.name}</A></td><td>{day(h.deliveryDate)}</td><td>{h.parcels}{h.flagged ? ` (${h.flagged} not received)` : ''}</td><td>{formatBDT(h.cashToCollect)}</td><td>{waited(h.ageMinutes)}</td><td><Badge value={h.status === 'OPEN' ? 'Waiting' : 'Accepted'} /></td></tr>)}
      </Table>
      <Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} />
    </>}</State>
    <Dialog open={open} onClose={() => setOpen(false)} title="Open a Handover">
      <Form submit="Open Handover" onSubmit={async (v) => { const h = await api<HandoverDTO>('/admin/handovers', 'POST', { partnerId: v.partnerId, deliveryDate: v.deliveryDate }); notify('Handover opened'); router.push(`/handovers/${h.id}`); }}>
        <Field name="partnerId" label="Delivery man" as="select" defaultValue="" hint={partners.data?.length === 0 ? 'No active in-house Delivery man. Add one under Delivery partners.' : undefined}><option value="" disabled>Choose a Delivery man</option>{partners.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Field>
        <Field name="deliveryDate" label="Delivery date" type="date" defaultValue={tomorrow()} />
      </Form>
    </Dialog>
  </>;
}

/** One Handover: the scan box (a scanner types the invoice number then Enter), what is in it, and what the Delivery man will collect. */
export function HandoverDetail({ id }: { id: string }) {
  const { can, notify } = useAdmin(); const router = useRouter(); const allowed = can(P.HANDOVER_MANAGE); const locked = useCutoffLock().locked('dispatch');
  const r = useData<HandoverDTO>(allowed ? `/admin/handovers/${id}` : null); const h = r.data;
  const input = useRef<HTMLInputElement>(null); const [error, setError] = useState(''); const [added, setAdded] = useState(''); const [warning, setWarning] = useState(''); const [warned, setWarned] = useState<Record<string, string>>({}); // warned: orderId -> the partner it is assigned to; the server does not keep it, so a reload drops it
  if (!allowed) return <><Head title="Handover" /><p role="alert" className="panel">You do not have permission to manage Handovers.</p></>;

  /** Runs one change, shows why it was refused, and hands the focus back to the scan box for the next parcel. */
  const run = async (work: () => Promise<void>) => { setError(''); setWarning(''); try { await work(); r.reload(); } catch (e) { setError(why(e)); setAdded(''); } input.current?.focus(); };
  const scan = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const code = input.current?.value.trim(); if (!code) return;
    input.current!.value = ''; // cleared first, so the next scan never lands after a refused one
    void run(async () => { const res = await api<HandoverScanDTO>(`/admin/handovers/${id}/scan`, 'POST', { code }); const o = res.items.find((item) => item.invoiceNumber === Number(code));
      if (!o) throw new Error('This parcel is no longer in the Handover.');
      setAdded(`${o.orderNumber} added`); setWarning(res.warning?.message ?? ''); setWarned((w) => ({ ...w, [o.orderId]: res.warning?.assignedPartner.name ?? '' })); });
  };
  const cancel = async () => {
    if (!confirm('Cancel this Handover? The scanned parcels stay Packed and can go into another Handover.')) return;
    try { await api(`/admin/handovers/${id}`, 'DELETE'); notify('Handover cancelled'); router.push('/handovers'); } catch (e) { setError(why(e)); }
  };
  const waiting = h?.status === 'OPEN';
  return <State {...r}>{h && <>
    <Head title={`Handover for ${h.partner.name}`}>{waiting && <button type="button" className="btn btn-outline btn-sm" onClick={cancel}>Cancel Handover</button>}</Head>
    {waiting && <CutoffBanner scope="dispatch" />}
    <p className="mb-4"><A href="/handovers">All Handovers</A> · Delivery date {day(h.deliveryDate)} · {waiting ? `Waiting ${waited(h.ageMinutes)} for ${h.partner.name} to accept` : `Accepted ${date(h.acceptedAt)} by ${h.acceptedBy}`}</p>
    {waiting && <form className="panel mb-4 flex flex-wrap items-end gap-3" onSubmit={scan}>
      <div className="min-w-56 flex-1"><label className="label" htmlFor="scan-code">Scan invoice number</label><input id="scan-code" ref={input} autoFocus autoComplete="off" className="field" placeholder="Scan the barcode on the label" disabled={locked} /></div>
      <button type="submit" className="btn" disabled={locked}>Add parcel</button>
      <LockNote scope="dispatch" />
    </form>}
    {error && <p role="alert" className="mb-4 rounded-2xl border border-brand bg-soft p-4 text-ink">{error}</p>}
    {added && !error && <p role="status" className={`mb-4 rounded-2xl p-4 ${warning ? 'bg-[#fff2d6] text-warn' : 'bg-[#e3f5ec] text-ok'}`}>{warning || added}</p>}
    <dl className="panel mb-4 grid gap-4 sm:grid-cols-2">
      <div><dt className="text-sm">Parcels</dt><dd className="mt-1 text-2xl font-semibold text-ink">{h.parcels}</dd></div>
      <div><dt className="text-sm">Cash to collect</dt><dd className="mt-1 text-2xl font-semibold text-ink">{formatBDT(h.cashToCollect)}</dd></div>
    </dl>
    <Table heads={['Invoice', 'Order', 'Customer', 'Police station', 'Cash to collect', waiting ? '' : 'Result']} empty="No parcels scanned yet.">
      {h.items.map((i) => <tr key={i.id}><td className="font-semibold text-ink">{i.invoiceNumber}</td><td><A href={`/orders/${i.orderId}`}>{i.orderNumber}</A></td><td>{i.customerName}</td><td>{i.policeStation ?? '—'}{warned[i.orderId] && <span className="block text-sm font-semibold text-warn">Assigned to {warned[i.orderId]}</span>}</td><td>{cash(i.cashToCollect)}</td>
        <td>{waiting ? <button type="button" className="btn btn-outline btn-sm" aria-label={`Remove ${i.orderNumber}`} onClick={() => void run(async () => { await api(`/admin/handovers/${id}/items/${i.orderId}`, 'DELETE'); setAdded(`${i.orderNumber} removed`); })}>Remove</button> : i.flagged ? `Not received${i.flagReason ? `: ${i.flagReason}` : ''}` : 'Handed over'}</td></tr>)}
    </Table>
  </>}</State>;
}
