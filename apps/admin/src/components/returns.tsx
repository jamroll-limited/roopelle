'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { Paginated, PendingReturnDTO, ReturnDTO, ReturnRoomDTO, UnfitItemDTO } from '@roopelle/shared';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Download } from 'lucide-react';
import Link from 'next/link';
import { A, Badge, date, day, Dialog, Empty, Find, Head, Pager, Pick, State, SyncInput, Table, useData, useListState } from './ui';
import { ProductPicker } from './picker';
import { download } from './supplier-payments';

const name = (x: { name: string; variant: string | null }) => (x.variant ? `${x.name}, ${x.variant}` : x.name);

type RoomLine = ReturnRoomDTO['lines'][number];
/** What happens to units that are neither fit nor Unfit. */
const SHORT = {
  charge: (n: string) => `${n} not here: recorded as Missing goods and charged to the Delivery man.`,
  late: (n: string) => `${n} not here: the customer still has them, so they stay with the customer.`,
  wait: (n: string) => `${n} not here: still expected back, so this order stays in Return pending.`,
  kept: (n: string) => `${n} not here: recorded as kept by the customer.`,
};

/** One line of the check: how many units are fit, how many are Unfit, and what is left over. Opened goods are always Unfit. `ask` leaves the fit units empty, because nobody knows yet how many came back. */
function CheckLine({ l, total, short, ask = false }: { l: { id: string; name: string; variant: string | null; sku: string | null; quantity: number }; total: string; short: keyof typeof SHORT; ask?: boolean }) {
  const start = ask ? '' : String(l.quantity);
  const [opened, setOpened] = useState(false); const [fit, setFit] = useState(start); const [unfit, setUnfit] = useState('0');
  const f = opened ? 0 : Number(fit) || 0; const u = Number(unfit) || 0; const missing = l.quantity - f - u;
  return <li className="rounded-2xl bg-tint p-4">
    <p className="font-semibold text-ink">{name(l)}</p>
    <p className="mb-3 text-sm">{l.sku ? `${l.sku} · ` : ''}{l.quantity} {total}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field name={`fit.${l.id}`} label="Fit to sell again" type="number" min={0} max={l.quantity} step={1} inputMode="numeric" value={opened ? '0' : fit} disabled={opened} onChange={(e) => setFit(e.target.value)} hint={ask ? 'Enter 0 for both if the customer kept all of it.' : undefined} />
      <Field name={`unfit.${l.id}`} label="Unfit" type="number" min={0} max={l.quantity} step={1} inputMode="numeric" value={unfit} onChange={(e) => setUnfit(e.target.value)} />
      <label className="flex min-h-10 items-center gap-2 sm:col-span-2"><input type="checkbox" className="check" name={`opened.${l.id}`} checked={opened} onChange={(e) => { setOpened(e.target.checked); setUnfit(e.target.checked ? String(l.quantity) : '0'); if (!e.target.checked) setFit(start); }} />Opened by the customer (always Unfit)</label>
      {u > 0 && <div className="sm:col-span-2"><Field name={`reason.${l.id}`} label="Why the Unfit units are Unfit" optional={opened} maxLength={120} hint="For example damaged, expired, leaking." /></div>}
    </div>
    {missing < 0 ? <p role="alert" className="mt-2 text-sm font-semibold text-brand">Fit and Unfit are more than {l.quantity}.</p>
      : missing > 0 && (fit !== '' || opened) ? <p className="mt-2 text-sm">{SHORT[short](`${missing} ${missing === 1 ? 'unit is' : 'units are'}`)}</p> : null}
  </li>;
}
const entered = (v: Record<string, string>, id: string) => ({ fit: Number(v[`fit.${id}`] ?? 0), unfit: Number(v[`unfit.${id}`] ?? 0), opened: v[`opened.${id}`] === 'on', ...(v[`reason.${id}`] && { reason: v[`reason.${id}`] }) });
const AFTER = 'Fit units are added to stock at once, in their own Batch. Unfit units go to the Unfit list. This cannot be changed after it is saved.';

/** Checks a Return somebody already took in. */
function CheckForm({ r, onDone }: { r: ReturnDTO; onDone: () => Promise<void> }) {
  const { notify } = useAdmin();
  return <Form submit="Approve and add to stock" onSubmit={async (v) => { await api(`/admin/returns/${r.id}/check`, 'POST', { lines: r.lines.map((l) => ({ lineId: l.id, ...entered(v, l.id) })) }); notify('Return received, stock updated'); await onDone(); }}>
    <p>Taken in {date(r.createdAt)}{r.createdBy && ` by ${r.createdBy}`}.{r.reason && ` Reason: ${r.reason}.`}{r.note && ` ${r.note}`}</p>
    <ul className="grid gap-3">{r.lines.map((l) => <CheckLine key={l.id} l={l} total="taken in" short={r.late ? 'late' : 'charge'} />)}</ul>
    <p className="text-sm">{AFTER}</p>
  </Form>;
}

/** Verifies and receives goods that have reached the store, in one step. */
function ReceiveForm({ orderId, status, lines, onDone }: { orderId: string; status: string; lines: RoomLine[]; onDone: () => Promise<void> }) {
  const { notify } = useAdmin(); const reasons = useData<{ reasons: string[] }>('/admin/returns/reasons'); const room = lines.filter((l) => l.room > 0);
  const unknown = (l: RoomLine) => status === 'PARTIAL_DELIVERY' && l.keptQuantity === null;
  return <Form submit="Approve and add to stock" onSubmit={async (v) => {
    const got = room.map((l) => ({ l, x: { orderItemId: l.itemId, ...entered(v, l.itemId) } })); if (!got.some(({ x }) => x.fit + x.unfit > 0)) throw new Error('At least one unit must have come back');
    await api(`/admin/orders/${orderId}/returns/receive`, 'POST', { lines: got.filter(({ l, x }) => x.fit + x.unfit > 0 || unknown(l)).map(({ x }) => x), reason: v.why, ...(v.note && { note: v.note }) }); notify('Return received, stock updated'); await onDone();
  }}>
    <p>Check the products that reached the store.</p>
    <ul className="grid gap-3">{room.map((l) => <CheckLine key={l.itemId} l={{ ...l, id: l.itemId, quantity: l.room }} total={status === 'DELIVERED' ? 'with the customer' : unknown(l) ? 'ordered' : 'expected back'} short={status === 'DELIVERED' ? 'late' : unknown(l) ? 'kept' : 'wait'} ask={unknown(l) || status === 'DELIVERED'} />)}</ul>
    <Field name="why" label="Why it was returned" as="select" defaultValue="" hint={reasons.data?.reasons.length === 0 ? 'No reasons are set. Add them in App settings.' : undefined}><option value="" disabled>Choose a reason</option>{reasons.data?.reasons.map((x) => <option key={x} value={x}>{x}</option>)}</Field>
    <Field name="note" label="Note" optional maxLength={500} />
    <p className="text-sm">{AFTER}</p>
  </Form>;
}

function Checked({ r }: { r: ReturnDTO }) {
  return <Table heads={['Product', 'Received', 'Fit', 'Unfit', 'Missing', 'Unfit reason']} empty="">{r.lines.map((l) => <tr key={l.id}><td>{name(l)}</td><td>{l.quantity}</td><td>{l.fit}</td><td>{l.unfit}</td><td>{l.missing}</td><td>{l.unfitReason ?? '—'}</td></tr>)}</Table>;
}

function ReturnCard({ r }: { r: ReturnDTO }) {
  return <section className="panel min-w-0">
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-lg"><A href={`/orders/${r.orderId}`}>Order {r.orderNumber}</A></h2><p className="text-sm">{r.customerName} · received {date(r.createdAt)}{r.createdBy && ` by ${r.createdBy}`}</p>{r.reason && <p className="text-sm">Reason: {r.reason}</p>}{r.note && <p className="text-sm">{r.note}</p>}</div>{r.late && <Badge value="LATE_RETURN" />}</div>
    <Checked r={r} /><p className="mt-2 text-sm">Verified by {r.checkedBy ?? '—'}, {date(r.checkedAt)}.</p>
  </section>;
}

/** Orders that came back but are not in stock yet: with the Delivery man, on the way with Pathao, or taken in and not verified. */
function Pending() {
  const s = useListState(); const { reloadStages } = useAdmin(); const [at, setAt] = useState<PendingReturnDTO | null>(null);
  const query = new URLSearchParams(); if (s.q) query.set('q', s.q); if (s.get('page')) query.set('page', s.get('page'));
  const r = useData<Paginated<PendingReturnDTO>>(`/admin/returns/pending?${query}`); const done = async () => { setAt(null); await r.reload(); reloadStages(); };
  return <><form role="search" className="filterbar" onSubmit={(e) => { e.preventDefault(); s.set({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() }); }}><Find id="pend-q" name="q" value={s.q} placeholder="Order number, phone or customer name" /><button className="btn">Search</button></form>
    <State {...r}>{r.data && <><Table heads={['Order', 'Customer', 'Delivery man', 'Returned on', 'Products to receive', '']} empty={s.q ? 'No pending return matches.' : 'No return is pending.'}>{r.data.items.map((x) => {
      const lines = [...x.open.flatMap((o) => o.lines.map((l) => ({ id: l.id, text: name(l), n: l.quantity }))), ...x.lines.filter((l) => l.room > 0).map((l) => ({ id: l.itemId, text: name(l), n: x.status === 'PARTIAL_DELIVERY' && l.keptQuantity === null ? null : l.room }))];
      return <tr key={x.orderId}><td><A href={`/orders/${x.orderId}`}>{x.orderNumber}</A><span className="mt-1 block"><Badge value={x.status} /></span></td><td>{x.customerName}<span className="block text-sm">{x.phone}</span></td><td>{x.carrier?.name ?? '—'}{x.carrier?.phone && <span className="block text-sm">{x.carrier.phone}</span>}</td><td className="whitespace-nowrap">{date(x.returnedAt)}</td>
        <td><ul className="grid gap-1">{lines.map((l) => <li key={l.id}>{l.text}: <b className="text-ink">{l.n ?? 'count on arrival'}</b></li>)}</ul>{x.open.length > 0 && <span className="text-sm">Taken in, not verified yet</span>}</td>
        <td><button type="button" className="btn btn-sm" aria-label={`Verify and receive ${x.orderNumber}`} onClick={() => setAt(x)}>Verify and receive</button></td></tr>; })}</Table><Pager {...r.data} /></>}</State>
    <Dialog open={!!at} onClose={() => setAt(null)} title={at ? `Verify return of ${at.orderNumber}` : ''} wide>{at && (at.open[0] ? <CheckForm key={at.open[0].id} r={at.open[0]} onDone={done} /> : <ReceiveForm key={at.orderId} orderId={at.orderId} status={at.status} lines={at.lines} onDone={done} />)}</Dialog></>;
}

/** Returned orders waiting to be received, and the Returns already received. */
export function Returns() {
  const s = useListState(); const { can } = useAdmin(); const received = !!s.status;
  if (!can(P.RETURN_CHECK)) return <><Head title="Returns" /><p className="panel">You do not have permission to check returns.</p></>;
  return <><Head title="Returns" /><nav aria-label="Returns" className="mb-4 flex flex-wrap gap-2">{([['Return pending', '/returns', !received], ['Return received', '/returns?status=CHECKED', received]] as const).map(([t, h, on]) => <Link key={h} href={h} aria-current={on ? 'page' : undefined} className={`btn btn-sm ${on ? '' : 'btn-outline'}`}>{t}</Link>)}</nav>{received ? <Received /> : <Pending />}</>;
}

/** Returns that were verified, with the filters and the CSV. */
function Received() {
  const s = useListState(); const { notify } = useAdmin(); const [exporting, setExporting] = useState(false);
  const query = new URLSearchParams(s.query); query.set('status', 'CHECKED');
  const r = useData<Paginated<ReturnDTO>>(`/admin/returns?${query}`); const partners = useData<{ id: string; name: string }[]>('/admin/returns/partners');
  const exportQuery = new URLSearchParams(query); exportQuery.delete('page'); exportQuery.delete('perPage'); const product = s.get('productId');
  return <><div className="mb-4 flex justify-end"><button type="button" className="btn btn-outline btn-sm" disabled={exporting} onClick={async () => { setExporting(true); try { await download(`/api/v1/admin/returns/export.csv?${exportQuery}`, 'returns.csv'); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Download CSV</button></div>
    <form role="search" className="filterbar" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(['q', 'partnerId', 'late', 'from', 'to', 'productId'].map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
      <Find id="ret-q" name="q" value={s.q} placeholder="Order number, phone or customer name" />
      <Pick id="ret-partner" label="Delivery partner" on={!!s.get('partnerId')}><select id="ret-partner" name="partnerId" key={s.get('partnerId')} defaultValue={s.get('partnerId')}><option value="">All</option>{(partners.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Pick>
      <Pick id="ret-late" label="Late return" on={!!s.get('late')}><select id="ret-late" name="late" key={s.get('late')} defaultValue={s.get('late')}><option value="">All</option><option value="true">Late only</option><option value="false">Not late</option></select></Pick>
      <Pick id="ret-from" label="Received from" on={!!s.get('from')}><SyncInput id="ret-from" name="from" type="date" value={s.get('from')} /></Pick>
      <Pick id="ret-to" label="Received to" on={!!s.get('to')}><SyncInput id="ret-to" name="to" type="date" value={s.get('to')} /></Pick>
      <div className="min-w-56 flex-1"><ProductPicker key={product} name="productId" label="Product" noun="product" plural="products" single initial={product ? [product] : []} /></div>
      <button className="btn">Filter</button></form>
    <State {...r}>{r.data && <><div className="grid gap-4">{r.data.items.length ? r.data.items.map((x) => <ReturnCard key={x.id} r={x} />) : <Empty>No Return matches.</Empty>}</div><Pager {...r.data} /></>}</State></>;
}

type Act = { u: UnfitItemDTO; to: 'write-off' | 'supplier-return' };

/** Unfit stock per Batch: write it off (an Adjustment) or send it back to the Supplier that sold the Batch. */
export function Unfit() {
  const { can, notify } = useAdmin(); const allowed = can(P.RETURN_CHECK); const writeOff = can(P.ADJUSTMENT_CREATE); const back = can(P.SUPPLIER_EDIT); const direct = can(P.ADJUSTMENT_APPROVE);
  const r = useData<UnfitItemDTO[]>(allowed ? '/admin/unfit' : null); const reasons = useData<string[]>(allowed && writeOff ? '/admin/adjustments/reasons' : null);
  const [act, setAct] = useState<Act | null>(null); const a = act?.u; const cost = !!r.data?.some((x) => x.unitCost);
  if (!allowed) return <><Head title="Unfit stock" /><p className="panel">You do not have permission to see the Unfit list.</p></>;
  return <><Head title="Unfit stock" /><p className="mb-4">Returned goods Store judged not fit to sell. They are not counted as stock. Write them off, or send them back to the Supplier.</p>
    <State {...r}>{r.data && <Table heads={['Product', 'Batch', 'Order', 'Why', 'Units', ...(cost ? ['Batch cost'] : []), 'Supplier', '']} empty="Nothing is on the Unfit list.">{r.data.map((u) => <tr key={u.id}>
      <td><A href={`/stock/${u.variantId}`}>{u.productName}</A><span className="block text-sm">{[u.variantName, u.sku].filter(Boolean).join(', ')}</span></td>
      <td>{u.batchCode}{u.expiresAt && <span className="block text-sm">Expires {day(u.expiresAt)}</span>}</td>
      <td><A href={`/orders/${u.orderId}`}>{u.orderNumber}</A><span className="block text-sm">{date(u.createdAt)}</span></td>
      <td className="max-w-[32ch]">{u.reason}</td>
      <td><b className="text-ink">{u.remaining}</b>{u.pending > 0 && <span className="block text-sm">{u.pending} waiting for approval</span>}</td>
      {cost && <td className="whitespace-nowrap tabular-nums">{u.unitCost ? formatBDT(u.unitCost) : '—'}</td>}
      <td>{u.supplier?.name ?? '—'}</td>
      <td><span className="flex flex-wrap gap-2">{writeOff && u.available > 0 && <button type="button" className="btn btn-outline btn-sm" aria-label={`Write off ${u.productName}`} onClick={() => setAct({ u, to: 'write-off' })}>Write off</button>}{back && u.supplier && u.available > 0 && <button type="button" className="btn btn-outline btn-sm" aria-label={`Send ${u.productName} back to ${u.supplier.name}`} onClick={() => setAct({ u, to: 'supplier-return' })}>Supplier return</button>}</span></td>
    </tr>)}</Table>}</State>
    <Dialog open={!!act} onClose={() => setAct(null)} title={act?.to === 'write-off' ? 'Write off Unfit stock' : 'Send back to the Supplier'}>{act && a && <Form key={`${a.id}-${act.to}`} submit={act.to === 'write-off' ? (direct ? 'Write off' : 'Send for approval') : 'Send back'} onSubmit={async (v) => {
      if (act.to === 'write-off') { const x = await api<{ status: string }>(`/admin/unfit/${a.id}/write-off`, 'POST', { quantity: Number(v.quantity), reason: v.reason, note: v.note }); notify(x.status === 'APPLIED' ? 'Written off' : 'Write-off sent for approval'); }
      else { await api(`/admin/unfit/${a.id}/supplier-return`, 'POST', { quantity: Number(v.quantity), ...(v.note && { note: v.note }) }); notify(`Sent back to ${a.supplier?.name}`); }
      setAct(null); await r.reload();
    }}>
      <p>{a.productName}{a.variantName ? `, ${a.variantName}` : ''}, Batch {a.batchCode}: {a.available} can be {act.to === 'write-off' ? 'written off' : 'sent back'}.{act.to === 'supplier-return' && ` ${a.supplier?.name}'s ledger is credited at the Batch cost${a.unitCost ? `, ${formatBDT(a.unitCost)} each` : ''}.`}</p>
      <Field name="quantity" label="Quantity" type="number" min={1} max={a.available} step={1} inputMode="numeric" defaultValue={a.available} />
      {act.to === 'write-off' ? <>
        <Field name="reason" label="Reason" as="select" defaultValue=""><option value="" disabled>Choose a reason</option>{(reasons.data ?? []).map((x) => <option key={x} value={x}>{x}</option>)}</Field>
        <Field name="note" label="Note" as="textarea" maxLength={500} hint="Say what happened. Your name and the time are saved with it." />
        <p className="text-sm">{direct ? 'As a Manager or Admin, this is written off at once, as a loss at the Batch cost.' : 'This waits for a Manager or Admin to approve it. The units stay on the Unfit list until then.'}</p></>
        : <Field name="note" label="Note" optional maxLength={500} />}
    </Form>}</Dialog></>;
}

/** The order page: Returns received for this order, and the form to receive one. */
export function OrderReturns({ id, status, onDone }: { id: string; status: string; onDone: () => void }) {
  const { can, notify, reloadStages } = useAdmin(); const store = can(P.RETURN_CHECK); const show = ['PARTIAL_DELIVERY', 'RETURNED', 'DELIVERED'].includes(status);
  const r = useData<{ returns: ReturnDTO[]; room: ReturnRoomDTO }>(show ? `/admin/orders/${id}/returns` : null); const reasons = useData<{ reasons: string[] }>(show && !store && can(P.RETURN_CREATE) ? '/admin/returns/reasons' : null);
  if (!show) return null;
  const d = r.data; const room = d?.room.lines.filter((l) => l.room > 0) ?? []; const waiting = !!d?.room.lines.some((l) => l.waiting);
  const needsSplit = (l: ReturnRoomDTO['lines'][number]) => d?.room.status === 'PARTIAL_DELIVERY' && l.keptQuantity === null;
  const open = d?.returns.find((x) => x.status === 'OPEN'); const done = async () => { await r.reload(); onDone(); reloadStages(); };
  return <section className="panel"><h2 className="mb-3 text-lg">Returns</h2><State {...r}>{d && <>
    {d.returns.length > 0 && <ul className="mb-4 grid gap-2">{d.returns.map((x) => <li key={x.id} className="rounded-2xl bg-tint p-3 text-sm"><b className="text-ink">{date(x.createdAt)}</b>{x.createdBy && ` by ${x.createdBy}`}{x.late && ' · late return'}{x.reason && ` · ${x.reason}`} · {x.status === 'OPEN' ? 'waiting to be verified' : `verified by ${x.checkedBy ?? '—'}`}
      <ul>{x.lines.map((l) => <li key={l.id}>{name(l)}: {l.quantity} received{l.fit !== null && `, ${l.fit} fit, ${l.unfit} Unfit, ${l.missing} missing`}</li>)}</ul></li>)}</ul>}
    {store ? open ? <CheckForm key={open.id} r={open} onDone={done} /> : room.length > 0 ? <ReceiveForm key={room.map((l) => `${l.itemId}:${l.room}`).join()} orderId={id} status={d.room.status} lines={room} onDone={done} /> : <p>{d.room.reason ?? 'Every refused unit is already accounted for.'}</p>
      : can(P.RETURN_CREATE) && (d.room.allowed
      ? room.length
        ? <Form key={room.map((l) => `${l.itemId}:${l.room}:${needsSplit(l)}`).join()} submit="Record return" onSubmit={async (v) => {
          const lines = room.flatMap((l) => {
            const value = v[`q.${l.itemId}`];
            if (value === undefined) throw new Error(`Enter how many units of ${name(l)} came back`);
            const quantity = Number(value);
            return quantity > 0 || needsSplit(l) ? [{ orderItemId: l.itemId, quantity }] : [];
          });
          if (!lines.some((l) => l.quantity > 0)) throw new Error('At least one unit must have come back');
          await api(`/admin/orders/${id}/returns`, 'POST', { lines, reason: v.reason, ...(v.note && { note: v.note }) }); notify('Return recorded. Store checks it next.'); await r.reload(); onDone();
        }}>
          <p>Record the goods that came back to the store. Store then checks which are fit to sell again.</p>
          {room.map((l) => <Field key={l.itemId} name={`q.${l.itemId}`} label={`${name(l)}: units that came back (up to ${l.room})`} type="number" min={0} max={l.room} step={1} inputMode="numeric" defaultValue={needsSplit(l) ? '' : l.room} hint={needsSplit(l) ? 'Enter 0 only if the Customer kept every unit of this item.' : undefined} />)}
          <Field name="reason" label="Reason" as="select" defaultValue="" hint={reasons.data?.reasons.length === 0 ? 'No reasons are set. Add them in App settings.' : undefined}><option value="" disabled>Choose a reason</option>{reasons.data?.reasons.map((x) => <option key={x} value={x}>{x}</option>)}</Field>
          <Field name="note" label="Note" optional maxLength={500} />
        </Form>
        : <p>{waiting ? 'A Return is waiting for the check at the store.' : 'Every refused unit is already accounted for.'}</p>
      : <p>{d.room.reason}</p>)}
  </>}</State></section>;
}
