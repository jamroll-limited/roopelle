'use client';
import { CUSTOMER_TAGS, PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { LocationDivisionDTO, Paginated } from '@roopelle/shared';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Badge, date, day, Dialog, Empty, Filters, Head, label, Pager, Pick, State, Table, useData, useListState } from './ui';

interface Totals { contacts: number; contacted: number; contactedPct: number; calls: number; newOrders: number; amountRecovered: string }
interface CallerRow { callerId: string; callerName: string; assigned: number; contacted: number; contactedPct: number; calls: number; newOrders: number; amountRecovered: string }
interface Batch { id: string; days: number; status: 'OPEN' | 'CLOSED'; filter: { tag?: string; area?: string }; createdAt: string; closedAt: string | null; createdByName: string | null; closedByName: string | null; totals: Totals }
interface BatchDetail extends Batch { perCaller: CallerRow[]; skipped?: number }
export interface Call { id: string; callerId: string; callerName: string; outcome: string; note: string; screenshot: string | null; calledAt: string }
interface Recovered { orderId: string; orderNumber: number; amount: string; placedAt: string; callerId: string; callerName: string }
interface Contact { id: string; batchId: string; customerId: string; callerId: string; callerName: string; open: boolean; customerName: string; phone: string | null; tag: string; ordersCount: number; totalSpent: string; lastOrderAt: string | null; calls: Call[]; recovered: Recovered | null }
interface Mine extends Paginated<Contact> { outcomes: string[]; summary: Totals }
export interface Caller { id: string; name: string }

const filterText = (f: Batch['filter']) => [f.area, f.tag && `${label(f.tag)} tag`].filter(Boolean).join(', ') || 'All areas and tags';
const pct = (n: number) => `${n}%`;
const imageUrl = (file: string) => `/api/v1/admin/drop/image/${file}`;
export const Denied = ({ title, what }: { title: string; what: string }) => <><Head title={title} /><p className="panel">You do not have permission to {what}.</p></>;

function Stats({ t }: { t: Totals }) {
  const tiles: [string, string, string?][] = [['Customers', String(t.contacts)], ['Contacted', pct(t.contactedPct), `${t.contacted} of ${t.contacts}`], ['Calls made', String(t.calls)], ['New orders', String(t.newOrders), 'Within 15 days of a call'], ['Amount recovered', formatBDT(t.amountRecovered)]];
  return <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">{tiles.map(([l, v, note]) => <div key={l} className="panel"><dt className="text-sm">{l}</dt><dd className="text-2xl font-semibold text-ink">{v}</dd>{note && <p className="text-sm">{note}</p>}</div>)}</dl>;
}

export function Calls({ calls, who }: { calls: Call[]; who: string }) {
  if (!calls.length) return <span>Not called yet</span>;
  return <ul className="grid gap-2">{calls.map((k) => <li key={k.id} className="flex gap-3">
    <div className="min-w-0"><b className="text-ink">{k.outcome}</b><span className="block text-sm">{k.callerId === who ? 'You' : k.callerName}, {date(k.calledAt)}</span><span className="block whitespace-pre-wrap break-words">{k.note}</span></div>
    {k.screenshot && <a href={imageUrl(k.screenshot)} target="_blank" rel="noopener noreferrer" className="shrink-0"><Image unoptimized src={imageUrl(k.screenshot)} alt={`Screenshot from the call with ${k.callerName}`} width={56} height={56} className="size-14 rounded-lg object-cover" /></a>}
  </li>)}</ul>;
}

/** The fields of a call record, shared by Drop contacts and incomplete orders. Send them with `callForm`. */
export function CallFields({ outcomes }: { outcomes: string[] }) {
  return <>
    <Field name="outcome" label="Outcome" as="select" defaultValue="" hint={outcomes.length ? undefined : 'No outcomes are set. Ask a Manager to add them in Store settings.'}><option value="" disabled>Choose an outcome</option>{outcomes.map((o) => <option key={o} value={o}>{o}</option>)}</Field>
    <Field name="note" label="Note" as="textarea" maxLength={1000} hint="What was said. Your name and the time are saved with it." />
    <Field name="image" label="Screenshot" type="file" accept="image/jpeg,image/png,image/webp,image/avif" optional hint="JPEG, PNG, WebP or AVIF." />
  </>;
}
export const callForm = (f: HTMLFormElement) => { const fd = new FormData(f); const shot = fd.get('image'); if (shot instanceof File && !shot.size) fd.delete('image'); return fd; };

function RecoveredCell({ r }: { r: Recovered | null }) {
  return r ? <span><b className="text-ok">{formatBDT(r.amount)}</b><span className="block text-sm"><A href={`/orders/${r.orderId}`}>Order #{r.orderNumber}</A>, {day(r.placedAt)}</span><span className="block text-sm">For {r.callerName}</span></span> : <span>—</span>;
}

function NewBatch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { notify } = useAdmin(); const router = useRouter();
  const tree = useData<LocationDivisionDTO[]>(open ? '/locations' : null); const callers = useData<Caller[]>(open ? '/admin/drop/callers' : null);
  const [divisionId, setDivisionId] = useState(''); const [districtId, setDistrictId] = useState('');
  const division = tree.data?.find((d) => d.id === divisionId);
  const districts = (division ? division.districts : tree.data?.flatMap((d) => d.districts)) ?? [];
  const stations = (districts.find((d) => d.id === districtId)?.stations ?? []);
  return <Dialog open={open} onClose={onClose} title="New Drop batch" wide>{open && <State {...tree}>{tree.data && <State {...callers}>{callers.data && <Form submit="Build batch" onSubmit={async (v, f) => {
    const callerIds = new FormData(f).getAll('callerIds').map(String);
    if (!callerIds.length) throw new Error('Choose at least one caller');
    const b = await api<BatchDetail>('/admin/drop/batches', 'POST', { days: Number(v.days), tag: v.tag, divisionId: v.divisionId, districtId: v.districtId, policeStationId: v.policeStationId, callerIds });
    notify(`Batch built with ${b.totals.contacts} Customers${b.skipped ? `. ${b.skipped} already in another open batch were left out` : ''}`); router.push(`/drop-batches/${b.id}`);
  }}>
    <Field name="days" label="No order in the last" as="select" defaultValue="30" hint="Counted from the moment you build. Customers with at least one order, and none in this time."><option value="30">30 days</option><option value="60">60 days</option><option value="90">90 days</option></Field>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <Field name="divisionId" label="Division" as="select" optional value={divisionId} onChange={(e) => { setDivisionId(e.target.value); setDistrictId(''); }}><option value="">All</option>{tree.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
      <Field name="districtId" label="District" as="select" optional value={districtId} onChange={(e) => setDistrictId(e.target.value)}><option value="">All</option>{districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Field>
      <Field name="policeStationId" label="Police station" as="select" optional defaultValue="" key={districtId}><option value="">All</option>{stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>
    </div>
    <Field name="tag" label="Customer tag" as="select" optional defaultValue=""><option value="">Any tag</option>{CUSTOMER_TAGS.map((t) => <option key={t} value={t}>{label(t)}</option>)}</Field>
    <fieldset><legend className="label">Callers</legend>
      {callers.data.length ? <ul className="grid gap-1 sm:grid-cols-2">{callers.data.map((c) => <li key={c.id}><label className="flex min-h-10 items-center gap-3"><input type="checkbox" name="callerIds" value={c.id} className="check" />{c.name}</label></li>)}</ul> : <p>No staff can make Drop calls yet. Give a Role the Drop calls permission first.</p>}
      <p className="mt-1 text-sm">Customers are shared out evenly, the ones who ordered longest ago first.</p></fieldset>
  </Form>}</State>}</State>}</Dialog>;
}

export function DropBatches() {
  const { can } = useAdmin(); const s = useListState(); const allowed = can(P.DROP_ASSIGN); const [building, setBuilding] = useState(false);
  const r = useData<Paginated<Batch>>(allowed ? `/admin/drop/batches?${s.query}` : null);
  if (!allowed) return <Denied title="Drop batches" what="build Drop batches" />;
  return <><Head title="Drop batches"><button type="button" className="btn" onClick={() => setBuilding(true)}>New batch</button></Head>
    <div className="filterbar"><Pick id="batch-status" label="Status" on={!!s.status}><select id="batch-status" value={s.status} onChange={(e) => s.set({ status: e.target.value })}><option value="">All</option><option value="OPEN">Open</option><option value="CLOSED">Closed</option></select></Pick></div><NewBatch open={building} onClose={() => setBuilding(false)} />
    <State {...r}>{r.data && <><Table heads={['Built', 'No order in', 'Customers from', 'Customers', 'Contacted', 'New orders', 'Amount recovered', 'Status']} empty="No batches yet. Build one to start calling.">{r.data.items.map((b) => <tr key={b.id}>
      <td className="whitespace-nowrap"><A href={`/drop-batches/${b.id}`}>{date(b.createdAt)}</A><span className="block text-sm">{b.createdByName ?? '—'}</span></td>
      <td>{b.days} days</td><td className="max-w-[28ch]">{filterText(b.filter)}</td><td>{b.totals.contacts}</td><td>{pct(b.totals.contactedPct)}<span className="block text-sm">{b.totals.contacted} of {b.totals.contacts}</span></td>
      <td>{b.totals.newOrders}</td><td className="whitespace-nowrap">{formatBDT(b.totals.amountRecovered)}</td><td><Badge value={b.status} /></td></tr>)}</Table><Pager {...r.data} /></>}</State></>;
}

export function DropBatch({ id }: { id: string }) {
  const { can, notify } = useAdmin(); const s = useListState(); const allowed = can(P.DROP_ASSIGN);
  const b = useData<BatchDetail>(allowed ? `/admin/drop/batches/${id}` : null);
  const open = b.data?.status === 'OPEN';
  const r = useData<Paginated<Contact>>(allowed ? `/admin/drop/batches/${id}/contacts?${s.query}` : null);
  const callers = useData<Caller[]>(open ? '/admin/drop/callers' : null);
  const [picked, setPicked] = useState<string[]>([]); const [target, setTarget] = useState('');
  if (!allowed) return <Denied title="Drop batch" what="see Drop batches" />;
  const reload = async () => { await Promise.all([b.reload(), r.reload()]); };
  const fail = (e: unknown) => notify((e as Error).message);
  const move = async () => { try { const m = await api<{ moved: number }>('/admin/drop/contacts/move', 'POST', { contactIds: picked, callerId: target }); notify(`${m.moved} moved`); setPicked([]); } catch (e) { fail(e); } await reload(); };
  const close = async () => { if (!confirm('Close this batch? Its Customers can then go into a new batch, and calls can no longer be recorded on it.')) return; try { await api(`/admin/drop/batches/${id}/close`, 'POST'); notify('Batch closed'); } catch (e) { fail(e); } await reload(); };
  const rows = r.data?.items ?? []; const ids = rows.map((c) => c.id); const all = !!ids.length && ids.every((x) => picked.includes(x));
  return <><Head title={b.data ? `Drop batch, ${date(b.data.createdAt)}` : 'Drop batch'}><Link className="btn btn-outline" href="/drop-batches">All batches</Link>{open && <button type="button" className="btn btn-outline" onClick={() => void close()}>Close batch</button>}</Head>
    <State {...b}>{b.data && <>
      <p className="mb-4">No order in {b.data.days} days. {filterText(b.data.filter)}. Built by {b.data.createdByName ?? '—'}. <Badge value={b.data.status} />{b.data.closedAt && <> Closed {date(b.data.closedAt)}{b.data.closedByName ? ` by ${b.data.closedByName}` : ''}.</>}</p>
      <Stats t={b.data.totals} />
      <h2 className="sec-h">Callers</h2>
      <Table heads={['Caller', 'Customers now', 'Contacted', 'Calls', 'New orders', 'Amount recovered']} empty="No callers.">{b.data.perCaller.map((c) => <tr key={c.callerId}><td>{c.callerName}</td><td>{c.assigned}</td><td>{pct(c.contactedPct)}<span className="block text-sm">{c.contacted} of {c.assigned}</span></td><td>{c.calls}</td><td>{c.newOrders}</td><td className="whitespace-nowrap">{formatBDT(c.amountRecovered)}</td></tr>)}</Table>
      <h2 className="sec-h mt-6">Customers</h2>
      <Filters placeholder="Name or phone" more={[['callerId', 'Caller', b.data.perCaller.map((c): [string, string] => [c.callerId, c.callerName])], ['called', 'Called', [['yes', 'Called'], ['no', 'Not called yet']]]]} />
      {open && picked.length > 0 && <div className="filterbar animate-pop" role="group" aria-label="Move selected Customers">
        <p className="px-2 font-semibold text-ink">{picked.length} selected</p>
        <Pick id="move-to" label="Move to caller"><select id="move-to" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Choose a caller</option>{callers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Pick>
        <button type="button" className="btn" disabled={!target} onClick={() => void move()}>Move</button><button type="button" className="btn btn-outline" onClick={() => setPicked([])}>Clear</button></div>}
      <State {...r}>{r.data && <><Table heads={[...(open ? [<input key="all" type="checkbox" className="check" aria-label="Select all on this page" checked={all} onChange={() => setPicked(all ? picked.filter((x) => !ids.includes(x)) : [...new Set([...picked, ...ids])])} />] : []), 'Customer', 'Last order', 'Orders', 'Caller', 'Calls', 'Recovered']} empty="No Customers match.">{rows.map((c) => <tr key={c.id}>
        {open && <td><input type="checkbox" className="check" aria-label={`Select ${c.customerName}`} checked={picked.includes(c.id)} onChange={() => setPicked(picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked, c.id])} /></td>}
        <td><A href={`/customers/${c.customerId}`}>{c.customerName}</A> <Badge value={c.tag} /><span className="block text-sm">{c.phone ?? '—'}</span></td>
        <td className="whitespace-nowrap">{day(c.lastOrderAt)}</td><td>{c.ordersCount}<span className="block text-sm">{formatBDT(c.totalSpent)}</span></td><td>{c.callerName}</td>
        <td className="max-w-[44ch]"><Calls calls={c.calls} who="" /></td><td><RecoveredCell r={c.recovered} /></td></tr>)}</Table><Pager {...r.data} /></>}</State></>}</State></>;
}

export function MyCalls() {
  const { can, notify, user } = useAdmin(); const s = useListState(); const allowed = can(P.DROP_CALL); const [calling, setCalling] = useState<Contact | null>(null);
  const r = useData<Mine>(allowed ? `/admin/drop/my?${s.query}` : null);
  if (!allowed) return <Denied title="My calls" what="make Drop calls" />;
  return <><Head title="My calls" />
    {r.data && <Stats t={r.data.summary} />}
    <Filters placeholder="Name or phone" more={[['status', 'Show', [['todo', 'Not called yet'], ['done', 'Called']]]]} />
    <State {...r}>{r.data && <>
      {!r.data.items.length ? <Empty>No Customers to call here. When a Manager gives you a batch, they show up on this page.</Empty> : <ul className="grid gap-3">{r.data.items.map((c) => <li key={c.id} className="panel">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><h2 className="break-words text-lg text-ink">{c.customerName} <Badge value={c.tag} /></h2>
            {c.phone ? <a href={`tel:${c.phone}`} className="inline-flex min-h-10 items-center font-semibold text-brand underline underline-offset-2">{c.phone}</a> : <p>No phone number</p>}
            <p className="text-sm">{c.ordersCount} {c.ordersCount === 1 ? 'order' : 'orders'}, {formatBDT(c.totalSpent)} spent. Last order {day(c.lastOrderAt)}.</p></div>
          <button type="button" className="btn" aria-label={`Record a call with ${c.customerName}`} onClick={() => setCalling(c)}>Record call</button></div>
        <div className="mt-3 border-t border-line pt-3"><Calls calls={c.calls} who={user.id} />{c.recovered && <p className="mt-3 rounded-xl bg-soft p-3 text-ink">Ordered again: <b>{formatBDT(c.recovered.amount)}</b>, <A href={`/orders/${c.recovered.orderId}`}>order #{c.recovered.orderNumber}</A>, {day(c.recovered.placedAt)}. Counted for {c.recovered.callerName}.</p>}</div>
      </li>)}</ul>}
      <Pager {...r.data} /></>}</State>
    <Dialog open={!!calling} onClose={() => setCalling(null)} title={calling ? `Call with ${calling.customerName}` : 'Call'}>{calling && r.data && <Form key={calling.id} submit="Save call" onSubmit={async (_v, f) => {
      await api(`/admin/drop/contacts/${calling.id}/call`, 'POST', callForm(f)); setCalling(null); notify('Call saved'); await r.reload();
    }}>
      <CallFields outcomes={r.data.outcomes} />
    </Form>}</Dialog></>;
}
