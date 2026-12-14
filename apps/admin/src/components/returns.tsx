'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { Paginated, ReturnDTO, ReturnLineDTO, ReturnRoomDTO, UnfitItemDTO } from '@roopelle/shared';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Download } from 'lucide-react';
import { A, Badge, date, day, Dialog, Head, Pager, State, SyncInput, Table, useData, useListState } from './ui';
import { ProductPicker } from './picker';
import { download } from './supplier-payments';

const name = (x: { name: string; variant: string | null }) => (x.variant ? `${x.name}, ${x.variant}` : x.name);

/** One line of the check: how many units are fit, how many are Unfit, and what is left over (missing). Opened goods are always Unfit. */
function CheckLine({ l, late }: { l: ReturnLineDTO; late: boolean }) {
  const [opened, setOpened] = useState(false); const [fit, setFit] = useState(String(l.quantity)); const [unfit, setUnfit] = useState('0');
  const f = opened ? 0 : Number(fit) || 0; const u = Number(unfit) || 0; const missing = l.quantity - f - u;
  return <li className="rounded-2xl bg-tint p-4">
    <p className="font-semibold text-ink">{name(l)}</p>
    <p className="mb-3 text-sm">{l.sku ? `${l.sku} · ` : ''}{l.quantity} received</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field name={`fit.${l.id}`} label="Fit to sell again" type="number" min={0} max={l.quantity} step={1} inputMode="numeric" value={opened ? '0' : fit} disabled={opened} onChange={(e) => setFit(e.target.value)} />
      <Field name={`unfit.${l.id}`} label="Unfit" type="number" min={0} max={l.quantity} step={1} inputMode="numeric" value={unfit} onChange={(e) => setUnfit(e.target.value)} />
      <label className="flex min-h-10 items-center gap-2 sm:col-span-2"><input type="checkbox" className="check" name={`opened.${l.id}`} checked={opened} onChange={(e) => { setOpened(e.target.checked); setUnfit(e.target.checked ? String(l.quantity) : '0'); if (!e.target.checked) setFit(String(l.quantity)); }} />Opened by the customer (always Unfit)</label>
      <div className="sm:col-span-2"><Field name={`reason.${l.id}`} label="Why the Unfit units are Unfit" optional={opened || u === 0} maxLength={120} hint="For example damaged, expired, leaking." /></div>
    </div>
    {missing < 0 ? <p role="alert" className="mt-2 text-sm font-semibold text-brand">Fit and Unfit are more than the {l.quantity} received.</p>
      : missing > 0 ? <p className="mt-2 text-sm">{missing} {missing === 1 ? 'unit is' : 'units are'} not here: {late ? 'the customer still has them, so they stay with the customer.' : 'they are recorded as Missing goods and charged to the Delivery man.'}</p> : null}
  </li>;
}

function Checked({ r }: { r: ReturnDTO }) {
  return <Table heads={['Product', 'Received', 'Fit', 'Unfit', 'Missing', 'Unfit reason']} empty="">{r.lines.map((l) => <tr key={l.id}><td>{name(l)}</td><td>{l.quantity}</td><td>{l.fit}</td><td>{l.unfit}</td><td>{l.missing}</td><td>{l.unfitReason ?? '—'}</td></tr>)}</Table>;
}

function ReturnCard({ r, onDone }: { r: ReturnDTO; onDone: () => Promise<void> }) {
  const { notify } = useAdmin();
  return <section className="panel min-w-0">
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-lg"><A href={`/orders/${r.orderId}`}>Order {r.orderNumber}</A></h2><p className="text-sm">{r.customerName} · received {date(r.createdAt)}{r.createdBy && ` by ${r.createdBy}`}</p>{r.reason && <p className="text-sm">Reason: {r.reason}</p>}{r.note && <p className="text-sm">{r.note}</p>}</div>{r.late && <Badge value="LATE_RETURN" />}</div>
    {r.status === 'CHECKED' ? <><Checked r={r} /><p className="mt-2 text-sm">Checked by {r.checkedBy ?? '—'}, {date(r.checkedAt)}.</p></>
      : <Form submit="Save the check" onSubmit={async (v) => {
        const lines = r.lines.map((l) => ({ lineId: l.id, fit: Number(v[`fit.${l.id}`] ?? 0), unfit: Number(v[`unfit.${l.id}`] ?? 0), opened: v[`opened.${l.id}`] === 'on', ...(v[`reason.${l.id}`] && { reason: v[`reason.${l.id}`] }) }));
        await api(`/admin/returns/${r.id}/check`, 'POST', { lines }); notify('Return checked'); await onDone();
      }}>
        <ul className="grid gap-3">{r.lines.map((l) => <CheckLine key={l.id} l={l} late={r.late} />)}</ul>
        <p className="text-sm">Fit units go back on the shelf in their own Batch. Unfit units go to the Unfit list. A check cannot be changed after it is saved.</p>
      </Form>}
  </section>;
}

/** Returns waiting for Store's fit / Unfit check, and the ones already checked. */
export function Returns() {
  const s = useListState(); const { can, notify } = useAdmin(); const allowed = can(P.RETURN_CHECK); const [exporting, setExporting] = useState(false);
  // No status in the URL means the Returns waiting for the check; `ALL` asks for every status.
  const query = new URLSearchParams(s.query); query.set('status', s.status || 'OPEN');
  const r = useData<Paginated<ReturnDTO>>(allowed ? `/admin/returns?${query}` : null); const partners = useData<{ id: string; name: string }[]>(allowed ? '/admin/returns/partners' : null);
  if (!allowed) return <><Head title="Returns" /><p className="panel">You do not have permission to check returns.</p></>;
  const exportQuery = new URLSearchParams(query); exportQuery.delete('page'); exportQuery.delete('perPage'); const product = s.get('productId');
  return <><Head title="Returns"><button type="button" className="btn btn-outline" disabled={exporting} onClick={async () => { setExporting(true); try { await download(`/api/v1/admin/returns/export.csv?${exportQuery}`, 'returns.csv'); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Download CSV</button></Head>
    <form role="search" className="panel mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(['q', 'status', 'partnerId', 'late', 'from', 'to', 'productId'].map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
      <div className="min-w-56 flex-1"><label className="label" htmlFor="ret-q">Search</label><SyncInput id="ret-q" name="q" value={s.q} placeholder="Order number, phone or customer name" className="field" /></div>
      <div><label className="label" htmlFor="ret-status">Status</label><select id="ret-status" name="status" className="field" key={s.status} defaultValue={s.status}><option value="">Waiting for check</option><option value="CHECKED">Checked</option><option value="ALL">All</option></select></div>
      <div><label className="label" htmlFor="ret-partner">Delivery partner</label><select id="ret-partner" name="partnerId" className="field" key={s.get('partnerId')} defaultValue={s.get('partnerId')}><option value="">All</option>{(partners.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      <div><label className="label" htmlFor="ret-late">Late return</label><select id="ret-late" name="late" className="field" key={s.get('late')} defaultValue={s.get('late')}><option value="">All</option><option value="true">Late only</option><option value="false">Not late</option></select></div>
      <div><label className="label" htmlFor="ret-from">Received from</label><SyncInput id="ret-from" name="from" type="date" value={s.get('from')} className="field" /></div>
      <div><label className="label" htmlFor="ret-to">Received to</label><SyncInput id="ret-to" name="to" type="date" value={s.get('to')} className="field" /></div>
      <div className="min-w-56 flex-1"><ProductPicker key={product} name="productId" label="Product" noun="product" plural="products" single initial={product ? [product] : []} hint="Leave empty for every product." /></div>
      <button className="btn">Filter</button></form>
    <State {...r}>{r.data && <><div className="grid gap-4">{r.data.items.length ? r.data.items.map((x) => <ReturnCard key={x.id} r={x} onDone={r.reload} />) : <p className="panel py-10 text-center">No Return matches.</p>}</div><Pager {...r.data} /></>}</State></>;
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
  const { can, notify } = useAdmin(); const show = ['PARTIAL_DELIVERY', 'RETURNED', 'DELIVERED'].includes(status);
  const r = useData<{ returns: ReturnDTO[]; room: ReturnRoomDTO }>(show ? `/admin/orders/${id}/returns` : null); const reasons = useData<{ reasons: string[] }>(show && can(P.RETURN_CREATE) ? '/admin/returns/reasons' : null);
  if (!show) return null;
  const d = r.data; const room = d?.room.lines.filter((l) => l.room > 0) ?? []; const waiting = !!d?.room.lines.some((l) => l.waiting);
  const needsSplit = (l: ReturnRoomDTO['lines'][number]) => d?.room.status === 'PARTIAL_DELIVERY' && l.keptQuantity === null;
  return <section className="panel"><h2 className="mb-3 text-lg">Returns</h2><State {...r}>{d && <>
    {d.returns.length > 0 && <ul className="mb-4 grid gap-2">{d.returns.map((x) => <li key={x.id} className="rounded-2xl bg-tint p-3 text-sm"><b className="text-ink">{date(x.createdAt)}</b>{x.createdBy && ` by ${x.createdBy}`}{x.late && ' · late return'}{x.reason && ` · ${x.reason}`} · {x.status === 'OPEN' ? 'waiting for the check' : `checked by ${x.checkedBy ?? '—'}`}
      <ul>{x.lines.map((l) => <li key={l.id}>{name(l)}: {l.quantity} received{l.fit !== null && `, ${l.fit} fit, ${l.unfit} Unfit, ${l.missing} missing`}</li>)}</ul></li>)}</ul>}
    {can(P.RETURN_CREATE) && (d.room.allowed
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
