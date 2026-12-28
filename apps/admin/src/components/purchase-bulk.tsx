'use client';
import { BULK_PURCHASE_MAX, BULK_PURCHASE_MAX_LINES, PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { blank, Denied, InvoiceNotice, money, newLine, parseDraft, today, touched, VariantPicker } from './purchases';
import type { Draft, DraftLine, SupplierRow } from './purchases';
import { PurchaseUpload } from './purchase-upload';
import { useAdmin } from './shell';
import { A, Dialog, Head, useData } from './ui';

type Invoice = Draft & { key: string };
interface Saved { id: string; purchaseNumber: string; total: string; supplier: { name: string } }

const KEY = 'admin:bulk-purchase-draft';
const newInvoice = (d: Draft = blank()): Invoice => ({ ...d, key: newLine().key });
const lineTotal = (l: DraftLine) => money(l.unitCost) * (Number(l.quantity) || 0);
const totalOf = (d: Draft) => d.lines.reduce((n, l) => n + lineTotal(l), 0);
function readInvoices(): Invoice[] {
  try {
    const x: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return Array.isArray(x) ? x.slice(0, BULK_PURCHASE_MAX).map(parseDraft).filter((d) => d !== null).map((d) => newInvoice(d)) : [];
  } catch { return []; }
}

const TABS = [['upload', 'Upload sheet (Excel / CSV)'], ['manual', 'Manual entry']] as const;

/** Several Supplier invoices at once, from a sheet or typed in. Both tabs stay mounted, so switching between them loses nothing. */
export function BulkPurchaseForm() {
  const { can } = useAdmin(); const allowed = can(P.PURCHASE_MANAGE); const [tab, setTab] = useState<(typeof TABS)[number][0]>('upload');
  const suppliers = useData<SupplierRow[]>(allowed && can(P.PRODUCT_VIEW) ? '/admin/suppliers' : null);
  if (!allowed) return <Denied title="Bulk purchase" what="enter purchases" />;
  return <>
    <Head title="Bulk purchase"><Link className="btn btn-outline" href="/purchases">All purchases</Link></Head>
    <div role="group" aria-label="How to enter the purchases" className="mb-4 flex flex-wrap gap-2">{TABS.map(([v, l]) => <button key={v} type="button" aria-pressed={tab === v} className={`btn btn-sm ${tab === v ? '' : 'btn-outline'}`} onClick={() => setTab(v)}>{l}</button>)}</div>
    <div hidden={tab !== 'upload'}><PurchaseUpload suppliers={suppliers.data ?? []} /></div>
    <div hidden={tab !== 'manual'}><ManualEntry suppliers={suppliers} /></div>
  </>;
}

/** The invoices typed in on one page, saved together: all of them or none. */
function ManualEntry({ suppliers }: { suppliers: { data: SupplierRow[] | null; reload: () => Promise<void> } }) {
  const { can, notify } = useAdmin();
  const [list, setList] = useState<Invoice[]>(() => [newInvoice()]); const now = useRef(list); const [restored, setRestored] = useState(false); const [saved, setSaved] = useState<Saved[]>([]);
  const [supplierFor, setSupplierFor] = useState<string | null>(null);
  // A refresh keeps the draft, as on the single form; the two drafts are kept apart.
  useEffect(() => { const x = readInvoices(); if (x.length) { now.current = x; setList(x); setRestored(true); } }, []);

  const edit = (f: (x: Invoice[]) => Invoice[]) => { const next = f(now.current); now.current = next; setList(next); try { if (next.some(touched)) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY); } catch { /* private window: the draft is just not kept */ } };
  const set = (key: string, p: Partial<Draft>) => edit((x) => x.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const setLines = (key: string, f: (l: DraftLine[]) => DraftLine[]) => edit((x) => x.map((d) => (d.key === key ? { ...d, lines: f(d.lines) } : d)));
  const setLine = (key: string, line: string, p: Partial<DraftLine>) => setLines(key, (ls) => ls.map((l) => (l.key === line ? { ...l, ...p } : l)));
  const clear = () => { edit(() => [newInvoice()]); setRestored(false); };
  const isSystem = (d: Draft) => !!(suppliers.data ?? []).find((s) => s.id === d.supplierId)?.isSystem;

  const lineCount = list.reduce((n, d) => n + d.lines.length, 0); const fullLines = lineCount >= BULK_PURCHASE_MAX_LINES; const full = list.length >= BULK_PURCHASE_MAX || fullLines;
  const units = list.reduce((n, d) => n + d.lines.reduce((m, l) => m + (Number(l.quantity) || 0), 0), 0);
  const total = list.reduce((n, d) => n + totalOf(d), 0);

  const save = async () => {
    const x = now.current;
    x.forEach((d, i) => { const at = d.lines.findIndex((l) => !l.variantId); if (at >= 0) throw new RequestError(400, `Purchase ${i + 1}, line ${at + 1}: choose a product`); });
    const r = await api<{ purchases: Saved[] }>('/admin/purchases/bulk', 'POST', { purchases: x.map((d) => ({
      supplierId: d.supplierId, invoiceNo: d.invoiceNo || undefined, purchasedAt: d.purchasedAt, note: d.note || undefined,
      lines: d.lines.map((l) => ({ variantId: l.variantId, quantity: Number(l.quantity), unitCost: l.unitCost, batchCode: l.batchCode, expiresAt: l.expiresAt || undefined })),
    })) });
    clear(); setSaved(r.purchases); notify(r.purchases.length === 1 ? 'Supplier invoice saved' : `${r.purchases.length} supplier invoices saved`); window.scrollTo({ top: 0 });
  };

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p>Enter several supplier invoices and save them together. If one has a mistake, none is saved until you fix it.</p>{restored && <button type="button" className="btn btn-outline btn-sm" onClick={() => { if (confirm('Throw away this draft and start again?')) clear(); }}>Start over</button>}</div>
    <InvoiceNotice />
    {saved.length > 0 && <div role="status" className="panel mb-4"><p>Saved. The form is empty for the next ones.</p><ul className="mt-2 grid gap-1">{saved.map((p) => <li key={p.id}><A href={`/purchases/${p.id}`}>{p.purchaseNumber}</A> · {p.supplier.name} · {formatBDT(p.total)}</li>)}</ul></div>}
    {restored && <p role="status" className="panel mb-4">Your unsaved draft was restored. It is kept in this browser until you save it.</p>}
    <Form onSubmit={save} className="grid gap-4">{({ busy, error }) => <>
      {list.map((d, i) => { const at = `purchases.${i}.`; const system = isSystem(d); return <fieldset key={d.key} className="panel grid min-w-0 gap-4">
        <legend className="sr-only">Purchase {i + 1}</legend>
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg">Purchase {i + 1}</h2>{list.length > 1 && <button type="button" className="btn btn-outline btn-sm" onClick={() => { if (!touched(d) || confirm(`Remove purchase ${i + 1} and its lines?`)) edit((x) => x.filter((y) => y.key !== d.key)); }}>Remove<span className="sr-only"> purchase {i + 1}</span></button>}</div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><Field prefix={at} name="supplierId" label="Supplier" as="select" value={d.supplierId} onChange={(e) => set(d.key, { supplierId: e.target.value })}><option value="" disabled>Choose a supplier</option>{(suppliers.data ?? []).filter((x) => x.isActive || x.id === d.supplierId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>{can(P.SUPPLIER_EDIT) && <button type="button" className="mt-1 text-sm font-semibold text-brand hover:underline" onClick={() => setSupplierFor(d.key)}>New supplier</button>}</div>
          <Field prefix={at} name="invoiceNo" label="Invoice number" optional value={d.invoiceNo} onChange={(e) => set(d.key, { invoiceNo: e.target.value })} />
          <Field prefix={at} name="purchasedAt" label="Invoice date" type="date" max={today()} value={d.purchasedAt} onChange={(e) => set(d.key, { purchasedAt: e.target.value })} />
          <Field prefix={at} name="note" label="Note" optional value={d.note} onChange={(e) => set(d.key, { note: e.target.value })} />
        </div>
        <ol className="grid gap-3" aria-label={`Products of purchase ${i + 1}`}>{d.lines.map((l, j) => { const row = `${at}lines.${j}.`; return <li key={l.key} className="grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_6rem_8rem_9rem_10rem_auto]">
          <div className="sm:col-span-2 lg:col-span-1"><VariantPicker line={l} onPick={(v) => setLine(d.key, l.key, { variantId: v.id, label: v.label, sku: v.sku ?? '', onHand: v.onHand })} /><input type="hidden" name={`${row}variantId`} value={l.variantId} readOnly /></div>
          <Field prefix={row} name="quantity" label="Quantity" type="number" min={1} step={1} inputMode="numeric" value={l.quantity} onChange={(e) => setLine(d.key, l.key, { quantity: e.target.value })} />
          <Field prefix={row} name="unitCost" label="Unit cost" inputMode="decimal" placeholder="0.00" value={l.unitCost} onChange={(e) => setLine(d.key, l.key, { unitCost: e.target.value })} />
          <Field prefix={row} name="batchCode" label="Batch number" maxLength={60} value={l.batchCode} onChange={(e) => setLine(d.key, l.key, { batchCode: e.target.value })} />
          <Field prefix={row} name="expiresAt" label="Expiry date" optional type="date" value={l.expiresAt} onChange={(e) => setLine(d.key, l.key, { expiresAt: e.target.value })} />
          <div className="flex items-end justify-between gap-3 sm:col-span-2 lg:col-span-1 lg:flex-col lg:items-end lg:justify-start"><p><span className="label">Line total</span><span className="block min-h-10.5 py-2 font-semibold text-ink">{formatBDT(lineTotal(l), { isMinor: true })}</span></p>{d.lines.length > 1 && <button type="button" className="btn btn-outline btn-sm" aria-label={`Remove line ${j + 1} of purchase ${i + 1}`} onClick={() => setLines(d.key, (ls) => ls.filter((y) => y.key !== l.key))}>Remove</button>}</div>
        </li>; })}</ol>
        <div className="flex flex-wrap items-center justify-between gap-3"><button type="button" className="btn btn-soft btn-sm" disabled={fullLines} onClick={() => setLines(d.key, (ls) => [...ls, newLine()])}><Plus size={16} aria-hidden />Add line<span className="sr-only"> to purchase {i + 1}</span></button><p>Purchase total <strong className="text-ink">{formatBDT(totalOf(d), { isMinor: true })}</strong></p></div>
        {system && <p>Opening stock goes straight into stock when you save, and nothing is owed.</p>}
      </fieldset>; })}
      <div className="flex flex-wrap items-center gap-3"><button type="button" className="btn btn-soft" disabled={full} onClick={() => edit((x) => [...x, newInvoice()])}><Plus size={16} aria-hidden />Add another purchase</button>{full && <span role="status">One save holds at most {BULK_PURCHASE_MAX} purchases and {BULK_PURCHASE_MAX_LINES} lines.</span>}</div>
      <section className="panel flex flex-wrap items-end justify-between gap-4" aria-label="Totals">
        <dl className="flex flex-wrap gap-x-8 gap-y-2">{([['Purchases', String(list.length)], ['Lines', String(lineCount)], ['Units', String(units)], ['Total', formatBDT(total, { isMinor: true })]] as const).map(([k, v]) => <div key={k}><dt className="text-sm">{k}</dt><dd className="text-xl font-semibold text-ink">{v}</dd></div>)}</dl>
        <div className="grid gap-3">{error}<button className="btn" disabled={busy}>{list.length === 1 ? 'Save supplier invoice' : `Save ${list.length} supplier invoices`}</button></div>
      </section>
    </>}</Form>

    <Dialog open={!!supplierFor} onClose={() => setSupplierFor(null)} title="New supplier">
      <Form submit="Save supplier" onSubmit={async (v) => { const s = await api<SupplierRow>('/admin/suppliers', 'POST', { name: v.name, ownerName: v.ownerName, phone: v.phone, address: v.address }); await suppliers.reload(); if (supplierFor) set(supplierFor, { supplierId: s.id }); setSupplierFor(null); notify('Supplier added'); }}>
        <Field name="name" label="Shop or company name" maxLength={120} /><Field name="ownerName" label="Owner" optional /><Field name="phone" label="Phone" optional inputMode="tel" /><Field name="address" label="Address" optional />
      </Form>
    </Dialog>
  </>;
}
