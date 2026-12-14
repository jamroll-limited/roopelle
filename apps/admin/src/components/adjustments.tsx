'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { Paginated } from '@roopelle/shared';
import { Download } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, Badge, date, day, Dialog, Filters, Head, Pager, State, SyncInput, Table, useData, useListState } from './ui';

interface Item { id: string; quantity: number; reason: string; note: string; photo: string | null; status: string; createdAt: string; decidedAt: string | null; decisionNote: string | null; createdByName: string | null; decidedByName: string | null; productId: string; productName: string; variantName: string | null; sku: string | null; batch: { id: string; code: string; quantity: number } }
interface Variant { id: string; label: string; onHand: number; batches: { id: string; code: string; expiresAt: string | null; quantity: number }[] }
interface Report { from: string; to: string; rows: { month: string; reason: string; quantity: number; value: string }[]; totalQuantity: number; totalValue: string }
const STATUSES = ['PENDING', 'APPLIED', 'DECLINED'] as const;
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function Rows({ items, actions }: { items: Item[]; actions?: (x: Item) => React.ReactNode }) {
  return <Table heads={['Requested', 'Product', 'Batch', 'Change', 'Reason', 'Photo', 'By', 'Status', ...(actions ? [''] : [])]} empty="No adjustments here.">{items.map((x) => <tr key={x.id}>
    <td className="whitespace-nowrap">{date(x.createdAt)}</td>
    <td><A href={`/products/${x.productId}`}>{x.productName}</A>{(x.variantName || x.sku) && <span className="block text-sm">{[x.variantName, x.sku].filter(Boolean).join(', ')}</span>}</td>
    <td>{x.batch.code}<span className="block text-sm">{x.batch.quantity} on hand</span></td>
    <td className={x.quantity < 0 ? 'font-semibold text-brand' : 'font-semibold text-ok'}>{x.quantity > 0 ? `+${x.quantity}` : x.quantity}</td>
    <td className="max-w-[40ch]"><b className="text-ink">{x.reason}</b><span className="block whitespace-pre-wrap">{x.note}</span>{x.decisionNote && <span className="block text-sm">Decision: {x.decisionNote}</span>}</td>
    <td>{x.photo ? <a href={`/api/v1/admin/adjustments/image/${x.photo}`} target="_blank" rel="noopener noreferrer"><Image unoptimized src={`/api/v1/admin/adjustments/image/${x.photo}`} alt={`Photo for ${x.productName}`} width={56} height={56} className="size-14 rounded-lg object-cover" /></a> : '—'}</td>
    <td>{x.createdByName ?? '—'}</td>
    <td className="whitespace-nowrap"><Badge value={x.status} />{x.decidedAt && <span className="block text-sm">{x.decidedByName ? `${x.decidedByName}, ` : ''}{date(x.decidedAt)}</span>}</td>
    {actions && <td className="whitespace-nowrap">{actions(x)}</td>}
  </tr>)}</Table>;
}

export function Adjustments() {
  const { can } = useAdmin(); const s = useListState(); const allowed = can(P.ADJUSTMENT_CREATE);
  const r = useData<Paginated<Item>>(allowed ? `/admin/adjustments?${s.query}` : null);
  if (!allowed) return <><Head title="Adjustments" /><p className="panel">You do not have permission to adjust stock.</p></>;
  return <><Head title="Adjustments"><Link className="btn" href="/adjustments/new">New adjustment</Link>{can(P.ADJUSTMENT_APPROVE) && <Link className="btn btn-outline" href="/adjustments/pending">Waiting for approval</Link>}</Head>
    <Filters statuses={STATUSES} placeholder="Product, SKU, reason or note" /><State {...r}>{r.data && <><Rows items={r.data.items} /><Pager {...r.data} /></>}</State></>;
}

export function PendingAdjustments() {
  const { can, notify } = useAdmin(); const s = useListState(); const allowed = can(P.ADJUSTMENT_APPROVE); const [deciding, setDeciding] = useState<Item | null>(null);
  const r = useData<Paginated<Item>>(allowed ? `/admin/adjustments/pending?${s.query}` : null);
  if (!allowed) return <><Head title="Adjustments waiting for approval" /><p className="panel">You do not have permission to approve adjustments.</p></>;
  const approve = async (x: Item) => { try { await api(`/admin/adjustments/${x.id}/approve`, 'POST'); notify('Adjustment approved and applied'); } catch (e) { notify((e as Error).message); } await r.reload(); };
  return <><Head title="Adjustments waiting for approval"><Link className="btn btn-outline" href="/adjustments">History</Link></Head>
    <Filters placeholder="Product, SKU, reason or note" /><State {...r}>{r.data && <><Rows items={r.data.items} actions={(x) => <><button type="button" className="mr-4 underline" aria-label={`Approve adjustment of ${x.productName}`} onClick={() => void approve(x)}>Approve</button><button type="button" className="underline" aria-label={`Decline adjustment of ${x.productName}`} onClick={() => setDeciding(x)}>Decline</button></>} /><Pager {...r.data} /></>}</State>
    <Dialog open={!!deciding} onClose={() => setDeciding(null)} title={deciding ? `Decline: ${deciding.productName}` : 'Decline'}>{deciding && <Form key={deciding.id} submit="Decline adjustment" onSubmit={async (v) => { await api(`/admin/adjustments/${deciding.id}/decline`, 'POST', { note: v.note }); setDeciding(null); notify('Adjustment declined'); await r.reload(); }}><Field name="note" label="Why is it declined?" as="textarea" maxLength={500} hint="The note stays with the adjustment. Stock does not change." /></Form>}</Dialog></>;
}

function VariantSearch({ onPick }: { onPick: (id: string) => void }) {
  const [q, setQ] = useState(''); const [found, setFound] = useState<{ id: string; label: string }[] | null>(null); const [error, setError] = useState('');
  useEffect(() => {
    setFound(null); setError(''); const text = q.trim(); if (!text) return; // never show results of an earlier search
    let on = true; const t = setTimeout(() => api<{ id: string; label: string }[]>(`/admin/adjustments/variants?q=${encodeURIComponent(text)}`).then((x) => on && setFound(x), (e: Error) => on && setError(e.message)), 250);
    return () => { on = false; clearTimeout(t); };
  }, [q]);
  return <div><label htmlFor="adj-find" className="label">Find a product, variant or SKU</label><input id="adj-find" className="field" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
    {error && <p role="alert" className="mt-1 text-sm text-brand">{error}</p>}
    {!!found?.length && <ul className="max-h-72 overflow-y-auto rounded-b-xl border border-t-0 border-line" aria-label="Search results">{found.map((o) => <li key={o.id}><button type="button" className="block min-h-10 w-full px-3 py-2 text-left hover:bg-tint" onClick={() => onPick(o.id)}>{o.label}</button></li>)}</ul>}
    <p role="status" className={found && !found.length ? 'mt-1 text-sm' : 'sr-only'}>{found ? (found.length ? `${found.length} found` : 'Nothing matches.') : ''}</p></div>;
}

export function NewAdjustment() {
  const { can, notify } = useAdmin(); const router = useRouter(); const sp = useSearchParams(); const [variantId, setVariantId] = useState(sp.get('variantId') ?? '');
  const v = useData<Variant>(variantId ? `/admin/adjustments/variants/${variantId}` : null); const reasons = useData<string[]>('/admin/adjustments/reasons'); const direct = can(P.ADJUSTMENT_APPROVE);
  if (!can(P.ADJUSTMENT_CREATE)) return <><Head title="New adjustment" /><p className="panel">You do not have permission to adjust stock.</p></>;
  return <><Head title="New adjustment"><Link className="btn btn-outline" href="/adjustments">History</Link></Head>
    <section className="panel max-w-2xl">{!variantId ? <VariantSearch onPick={setVariantId} /> : <State {...v}>{v.data && <>
      <p className="mb-4"><b className="text-ink">{v.data.label}</b>: {v.data.onHand} in stock. <button type="button" className="underline" onClick={() => setVariantId('')}>Choose another</button></p>
      <State {...reasons}>{reasons.data && <Form key={v.data.id} submit={direct ? 'Save and apply' : 'Send for approval'} onSubmit={async (_v, f) => {
        const fd = new FormData(f); const photo = fd.get('image'); if (photo instanceof File && !photo.size) fd.delete('image');
        const a = await api<{ status: string }>('/admin/adjustments', 'POST', fd); notify(a.status === 'APPLIED' ? 'Adjustment applied' : 'Adjustment sent for approval'); router.push('/adjustments');
      }}>
        <input type="hidden" name="variantId" value={v.data.id} />
        <Field name="batchId" label="Batch" as="select" defaultValue=""><option value="" disabled>Choose a batch</option>{v.data.batches.map((b) => <option key={b.id} value={b.id}>{b.code}: {b.quantity} on hand{b.expiresAt ? `, expires ${day(b.expiresAt)}` : ''}</option>)}</Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><Field name="direction" label="Change" as="select" defaultValue="MINUS"><option value="MINUS">Minus: take stock out</option><option value="PLUS">Plus: put stock in</option></Field><Field name="quantity" label="Quantity" type="number" min={1} step={1} inputMode="numeric" /></div>
        <Field name="reason" label="Reason" as="select" defaultValue="" hint={reasons.data.length ? undefined : 'No reasons are set. Add them in Store settings.'}><option value="" disabled>Choose a reason</option>{reasons.data.map((r) => <option key={r} value={r}>{r}</option>)}</Field>
        <Field name="note" label="Note" as="textarea" maxLength={500} hint="Say what happened. Your name and the time are saved with it." />
        <Field name="image" label="Photo" type="file" accept="image/jpeg,image/png,image/webp,image/avif" optional hint="JPEG, PNG, WebP or AVIF." />
        <p className="text-sm">{direct ? 'As a Manager or Admin, this applies at once.' : 'This waits for a Manager or Admin to approve it. Stock does not change until then.'}</p>
      </Form>}</State></>}</State>}</section></>;
}

export function AdjustmentReport() {
  const { can, notify } = useAdmin(); const s = useListState(); const allowed = can(P.REPORT_VIEW); const [busy, setBusy] = useState(false);
  const query = new URLSearchParams(Object.entries({ from: s.get('from'), to: s.get('to') }).filter(([, x]) => x)).toString();
  const r = useData<Report>(allowed ? `/admin/adjustments/report?${query}` : null);
  if (!allowed) return <><Head title="Adjustment report" /><p className="panel">You do not have permission to view reports.</p></>;
  const download = async () => {
    setBusy(true);
    try {
      const x = await fetch(`/api/v1/admin/adjustments/report.csv?${query}`); if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out'));
      if (!x.ok) { const body: { message?: string } = await x.json().catch(() => ({})); throw new RequestError(x.status, body.message ?? 'The export failed'); }
      const u = URL.createObjectURL(await x.blob()); const a = document.createElement('a'); a.href = u; a.download = `adjustment-loss-${r.data?.from ?? 'from'}-to-${r.data?.to ?? 'to'}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };
  return <><Head title="Adjustment report"><button type="button" className="btn btn-outline" disabled={busy || !r.data} onClick={() => void download()}><Download size={16} aria-hidden />Export CSV</button></Head>
    <form role="search" className="panel mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set({ from: String(f.get('from') ?? ''), to: String(f.get('to') ?? '') }); }}>
      <div><label className="label" htmlFor="rep-from">From month</label><SyncInput id="rep-from" name="from" type="month" required value={s.get('from') || r.data?.from || ''} className="field" /></div>
      <div><label className="label" htmlFor="rep-to">To month</label><SyncInput id="rep-to" name="to" type="month" required value={s.get('to') || r.data?.to || ''} className="field" /></div>
      <button className="btn">Show report</button></form>
    <State {...r}>{r.data && <><p className="mb-3">Loss value is the quantity taken out times the cost of its Batch, for applied minus adjustments, by the month they were applied (Bangladesh time).</p>
      <Table heads={['Month', 'Reason', 'Quantity lost', 'Loss value']} empty="No stock was taken out by an adjustment in these months.">{r.data.rows.map((x) => <tr key={`${x.month}${x.reason}`}><td>{monthName(x.month)}</td><td>{x.reason}</td><td>{x.quantity}</td><td>{formatBDT(x.value)}</td></tr>)}</Table>
      <p className="panel mt-4" data-testid="adjustment-total">Total: <b className="text-ink">{r.data.totalQuantity}</b> units, <b className="text-ink">{formatBDT(r.data.totalValue)}</b></p></>}</State></>;
}
