'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { VariantPicker, writePlanDraft } from './purchases';
import type { VariantHit } from './purchases';
import { useAdmin } from './shell';
import { Badge, Head, State, Table, useData } from './ui';

interface PlanLine {
  id: string; source: 'AUTO' | 'MANUAL'; quantity: number; note: string | null; label: string | null; title: string;
  variant: { id: string; sku: string | null; name: string | null; onHand: number; incoming: number; alertLevel: number; suggested: number } | null;
  request: { id: string; productName: string; brandName: string | null; status: string } | null;
}
const NONE = { variantId: '', label: '', sku: '', onHand: 0 };

/** Why the line is on the plan, in a sentence a shop-keeper can act on. */
function why(l: PlanLine) {
  if (l.request) return <>Product request{l.request.brandName ? ` · ${l.request.brandName}` : ''} <Badge value={l.request.status} /></>;
  if (!l.variant) return 'Not in the catalog';
  if (l.source === 'MANUAL') return 'Added by hand';
  return `Low stock: alert level ${l.variant.alertLevel}`;
}

export function PurchasePlan() {
  const { can, notify } = useAdmin(); const router = useRouter(); const allowed = can(P.PURCHASE_VIEW); const manage = can(P.PURCHASE_MANAGE);
  const r = useData<{ lines: PlanLine[] }>(allowed ? '/admin/purchase-plan' : null);
  const [picked, setPicked] = useState<string[]>([]); const [busy, setBusy] = useState(false); const [qty, setQty] = useState('1'); const [name, setName] = useState('');
  if (!allowed) return <><Head title="Purchase plan" /><p role="alert" className="panel">You do not have permission to see the purchase plan.</p></>;
  const lines = r.data?.lines ?? []; const chosen = lines.filter((l) => picked.includes(l.id));
  const run = async (job: () => Promise<unknown>) => { setBusy(true); try { await job(); r.reload(); } catch (e) { notify((e as Error).message); r.reload(); } finally { setBusy(false); } };
  const patch = (id: string, body: object) => run(() => api(`/admin/purchase-plan/lines/${id}`, 'PATCH', body));
  const amount = Number(qty); const amountOk = Number.isInteger(amount) && amount >= 1;
  const add = (body: object) => run(async () => { if (!amountOk) throw new Error('Quantity must be a whole number, 1 or more'); await api('/admin/purchase-plan/lines', 'POST', { quantity: amount, ...body }); setName(''); });
  const move = () => { if (writePlanDraft(chosen.flatMap((l) => (l.variant ? [{ planLineId: l.id, variantId: l.variant.id, label: l.variant.name ?? l.title, sku: l.variant.sku ?? '', onHand: l.variant.onHand, quantity: l.quantity }] : [])))) router.push('/purchases/new'); };
  return <>
    <Head title="Purchase plan"><Link className="btn btn-outline" href="/purchases">All purchases</Link></Head>
    <p className="mb-4">What to buy next: every product at or below its alert level, counting units on purchases not approved yet, and every product request still open. Choose lines and move them into a new purchase; nothing is saved until you save that purchase.</p>
    {manage && <section className="panel no-print mb-4 grid gap-3" aria-label="Add to the plan">
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr] sm:items-start">
        <div><label className="label" htmlFor="plan-qty">Quantity</label><input id="plan-qty" className="field" type="number" min={1} step={1} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
        <VariantPicker line={NONE} onPick={(v: VariantHit) => void add({ variantId: v.id })} />
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add({ label: name.trim() }); }}>
        <div className="min-w-56 flex-1"><label className="label" htmlFor="plan-name">Not in the catalog? Type a name</label><input id="plan-name" className="field" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <button className="btn btn-outline" disabled={busy || !name.trim()}>Add to plan</button>
      </form>
    </section>}
    <State {...r}>{r.data && <>
      {manage && <div className="no-print mb-3 flex flex-wrap items-center gap-3"><button type="button" className="btn" disabled={busy || !chosen.length} onClick={move}>Move into a purchase{chosen.length ? ` (${chosen.length})` : ''}</button><span role="status">{chosen.length ? `${chosen.length} of ${lines.length} lines chosen` : 'Choose the lines to buy now.'}</span></div>}
      <Table heads={[manage && 'Choose', 'Product', 'In stock', 'Quantity', 'Note', manage && ''].filter((h) => h !== false)} empty="Nothing to buy: no product is at its alert level and no request is waiting.">{lines.map((l) => <tr key={l.id}>
        {manage && <td><input type="checkbox" className="size-5" aria-label={`Choose ${l.title}`} checked={picked.includes(l.id)} disabled={busy || !l.variant} title={l.variant ? undefined : 'Choose a product for this line first'} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, l.id] : p.filter((x) => x !== l.id)))} /></td>}
        <td className="min-w-56">
          <span className="block break-words font-semibold text-ink">{l.title}</span>
          <span className="block text-sm">{why(l)}{l.variant?.sku && ` · SKU ${l.variant.sku}`}</span>
          {manage && !l.variant && <div className="mt-2"><VariantPicker line={NONE} onPick={(v: VariantHit) => void patch(l.id, { variantId: v.id })} /></div>}
        </td>
        <td>{l.variant ? l.variant.onHand : '—'}{!!l.variant?.incoming && <span className="block whitespace-nowrap text-sm">+{l.variant.incoming} on the way</span>}</td>
        <td className="w-28">{manage
          ? <input key={`${l.id}-${l.quantity}`} className="field" type="number" min={1} step={1} inputMode="numeric" aria-label={`Quantity for ${l.title}`} defaultValue={l.quantity} onBlur={(e) => { const n = Number(e.target.value); if (!Number.isInteger(n) || n < 1) { e.target.value = String(l.quantity); notify('Quantity must be a whole number, 1 or more'); } else if (n !== l.quantity) void patch(l.id, { quantity: n }); }} />
          : l.quantity}{l.variant && l.quantity !== l.variant.suggested && <span className="mt-1 block text-sm">Suggested {l.variant.suggested}</span>}</td>
        <td className="min-w-44">{manage
          ? <input key={`${l.id}-${l.note ?? ''}`} className="field" maxLength={500} aria-label={`Note for ${l.title}`} defaultValue={l.note ?? ''} onBlur={(e) => { if (e.target.value.trim() !== (l.note ?? '')) void patch(l.id, { note: e.target.value.trim() || null }); }} />
          : l.note ?? '—'}</td>
        {manage && <td><button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void run(async () => { await api(`/admin/purchase-plan/lines/${l.id}`, 'DELETE'); setPicked((p) => p.filter((x) => x !== l.id)); })}>Remove<span className="sr-only"> {l.title}</span></button></td>}
      </tr>)}</Table>
    </>}</State>
  </>;
}
