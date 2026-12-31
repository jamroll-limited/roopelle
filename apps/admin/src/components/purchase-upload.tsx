'use client';
import type { PurchaseDetailDTO } from '@roopelle/shared';
import { BULK_PURCHASE_MAX, BULK_PURCHASE_MAX_LINES, PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import { checkPurchaseSheet, groupPurchaseRows, isSheetDay, PURCHASE_SHEET_MAX_BYTES, purchaseSheetNote, type PurchaseSheetCheckedRow, type PurchaseSheetField, type PurchaseSheetPreviewDTO, type PurchaseSheetRow } from '@roopelle/shared/purchase-sheet';
import { Download, FileSpreadsheet } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { PurchaseBadge } from './purchase-status';
import { today, VariantPicker, type SupplierRow } from './purchases';
import { useAdmin } from './shell';
import { A, Act, Badge, day, Table, useUnsaved } from './ui';

type Row = PurchaseSheetRow & { id: string };
type Checked = PurchaseSheetCheckedRow<Row>;
interface Refusal { message: string; rows: Record<string, string[]> }

/** Problems of the invoice, fixed for all its rows at once; the others belong to one row. */
const INVOICE_FIELDS: PurchaseSheetField[] = ['supplier', 'invoiceNo', 'purchasedAt', 'note'];
const ofInvoice = (r: Checked) => r.issues.some((x) => INVOICE_FIELDS.includes(x.field));
const ofRow = (r: Checked) => r.issues.some((x) => !INVOICE_FIELDS.includes(x.field));
const count = (n: number, one: string) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`;
const dayOr = (s: string) => (isSheetDay(s) ? day(s) : s || '—');
const TEMPLATE = '/api/v1/admin/purchases/bulk/template';

/** A sheet of Supplier invoices: uploaded, checked and corrected on screen, then saved together. Nothing is saved before the last step. */
export function PurchaseUpload({ suppliers }: { suppliers: SupplierRow[] }) {
  const { notify } = useAdmin();
  const [file, setFile] = useState(''); const [rows, setRows] = useState<Row[] | null>(null); const [open, setOpen] = useState<ReadonlySet<string>>(new Set()); const [invoice, setInvoice] = useState<string | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [refused, setRefused] = useState<Refusal | null>(null); const [saved, setSaved] = useState<PurchaseDetailDTO[] | null>(null);
  const top = useRef<HTMLHeadingElement>(null); const moved = useRef<string | null>(null); const active = useRef(false);
  const sheet = useMemo(() => checkPurchaseSheet(rows ?? [], today()), [rows]);
  const groups = useMemo(() => groupPurchaseRows(sheet.rows), [sheet]);
  useUnsaved(!!rows);
  const stage = saved ? 'saved' : rows ? 'preview' : 'upload';
  // Each step replaces the one before it, so focus moves to its heading (but not when the page first opens).
  useEffect(() => { if (active.current) top.current?.focus(); active.current = true; }, [stage]);
  // A row whose Supplier changes moves to another invoice; the person fixing it goes along.
  useEffect(() => { if (moved.current) document.getElementById(`row-${moved.current}`)?.querySelector('select')?.focus(); moved.current = null; }, [rows]);

  const upload = async (f: File | undefined) => {
    if (!f || busy) return;
    setError('');
    if (f.size > PURCHASE_SHEET_MAX_BYTES) { setError('The file is larger than 10 MB.'); return; }
    setBusy(true);
    try {
      const body = new FormData(); body.append('file', f);
      const r = await api<PurchaseSheetPreviewDTO>('/admin/purchases/bulk/preview', 'POST', body);
      const next = r.rows.map((x): Row => ({ ...x, id: String(x.rowNumber) }));
      setFile(f.name); setRows(next); setOpen(new Set(checkPurchaseSheet(next, today()).rows.filter(ofRow).map((x) => x.id))); setInvoice(null); setOnlyErrors(false); setRefused(null); setSaved(null);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const reset = () => { setRows(null); setSaved(null); setRefused(null); setError(''); };
  const edit = (f: (x: Row[]) => Row[]) => { setRefused(null); setRows((x) => x && f(x)); };
  const patch = (ids: string[], p: Partial<Row>) => edit((x) => x.map((r) => (ids.includes(r.id) ? { ...r, ...p } : r)));
  const remove = (ids: string[]) => edit((x) => x.filter((r) => !ids.includes(r.id)));
  const toggle = (id: string, on: boolean) => setOpen((x) => { const next = new Set(x); if (on) next.add(id); else next.delete(id); return next; });

  const { summary } = sheet; const ready = summary.validRows > 0 && !summary.errorRows && !sheet.limitError;
  const confirmAll = async () => {
    if (!ready || busy) return;
    setBusy(true); setRefused(null);
    try {
      const r = await api<{ purchases: PurchaseDetailDTO[] }>('/admin/purchases/bulk', 'POST', { purchases: sheet.groups });
      setSaved(r.purchases); setRows(null); notify(`${count(r.purchases.length, 'purchase')} added to the list`); window.scrollTo({ top: 0 });
    } catch (e) {
      // With no errors left, the purchases sent are the groups on screen, in the same order: the server's field paths lead back to the rows.
      const marks: Refusal['rows'] = {};
      for (const [path, message] of Object.entries(e instanceof RequestError ? e.fields : {})) {
        const m = /^purchases\.(\d+)(?:\.lines\.(\d+))?/.exec(path); const g = m && groups[Number(m[1])]; if (!g) continue;
        for (const r of m[2] === undefined ? g.rows : g.rows.slice(Number(m[2]), Number(m[2]) + 1)) (marks[r.id] ??= []).push(message);
      }
      const { message } = e as Error; setRefused({ message: message === 'Validation failed' ? 'Some rows were refused. Check the marked rows and try again.' : message, rows: marks });
    } finally { setBusy(false); }
  };

  if (saved) return <section className="panel grid gap-4">
    <div role="status"><h2 ref={top} tabIndex={-1} className="outline-none text-lg">{count(saved.length, 'purchase')} added to the Purchases list</h2><p className="mt-1">Stock has not changed yet. Open each purchase when its products arrive: mark it received, verify it in QA, then update the stock.</p></div>
    <Table heads={['Purchase', 'Supplier', 'Products', 'Units', 'Total', 'Status', 'Quotation']} empty="Nothing was saved.">{saved.map((p) => <tr key={p.id}><td className="whitespace-nowrap"><A href={`/purchases/${p.id}`}>{p.purchaseNumber}</A></td><td>{p.supplier.name}</td><td>{p.lines.length}</td><td>{p.lines.reduce((n, l) => n + l.quantity, 0).toLocaleString('en')}</td><td className="whitespace-nowrap">{formatBDT(p.total)}</td><td><PurchaseBadge stage={p.stage} /></td><td><A href={`/purchases/${p.id}/print`}>Print<span className="sr-only"> {p.purchaseNumber}</span></A></td></tr>)}</Table>
    <div className="flex flex-wrap gap-3"><Link className="btn" href="/purchases">Go to Purchases list</Link><button type="button" className="btn btn-outline" onClick={reset}>Upload another sheet</button></div>
  </section>;

  if (!rows) return <section className="panel grid gap-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="max-w-[65ch]"><h2 ref={top} tabIndex={-1} className="outline-none text-lg">Upload a purchase sheet</h2><p className="mt-1">One row per product. Rows with the same supplier, invoice number and invoice date become one purchase. You check everything before it is saved.</p></div>
      <div className="flex flex-wrap gap-2">{([['xlsx', 'Excel'], ['csv', 'CSV']] as const).map(([x, l]) => <a key={x} className="btn btn-outline btn-sm" href={`${TEMPLATE}.${x}`} download={`roopelle-bulk-purchase-template.${x}`}><Download size={16} aria-hidden />Download {l} template</a>)}</div>
    </div>
    <DropZone busy={busy} onFile={upload} />
    {error && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">{error}</p>}
  </section>;

  const units = (g: Checked[]) => g.reduce((n, r) => n + (r.lineTotal === null ? 0 : Number(r.quantity.replace(/,/g, ''))), 0);
  const amount = (g: Checked[]) => fromMinor(g.reduce((n, r) => n + (r.lineTotal === null ? 0 : toMinor(r.lineTotal)), 0));
  const filtering = onlyErrors && summary.errorRows > 0;
  return <div className="grid gap-4">
    <section className="panel grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 ref={top} tabIndex={-1} className="outline-none min-w-0 text-lg break-words">Check {file}</h2>
        {summary.errorRows > 0 && <div role="group" aria-label="Rows to show" className="flex gap-2">{([[false, `All rows (${summary.totalRows})`], [true, `Errors only (${summary.errorRows})`]] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={onlyErrors === v} className={`btn btn-sm ${onlyErrors === v ? '' : 'btn-outline'}`} onClick={() => setOnlyErrors(v)}>{l}</button>)}</div>}
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">{([['Total purchases', summary.totalPurchases], ['Total products', summary.validRows], ['Total units', summary.totalUnits], ['Grand total', formatBDT(summary.totalAmount)], ['Valid / error rows', `${summary.validRows} / ${summary.errorRows}`]] as const).map(([k, v]) => <div key={k}><dt className="text-sm">{k}</dt><dd className={`text-xl font-semibold tabular-nums ${k === 'Valid / error rows' && summary.errorRows ? 'text-brand' : 'text-ink'}`}>{typeof v === 'number' ? v.toLocaleString('en') : v}</dd></div>)}</dl>
      <p role="status">{summary.errorRows ? `${count(summary.errorRows, 'row')} ${summary.errorRows === 1 ? 'needs' : 'need'} fixing before you can add these purchases. Correct or remove them here, or upload a revised sheet. The totals leave them out.` : summary.totalRows ? 'Every row is valid.' : 'No rows are left. Upload a different file.'}</p>
      {sheet.limitError && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">{sheet.limitError}</p>}
    </section>
    <p className="panel font-semibold text-ink">Uploading adds these purchases to the Purchases list as quotations. Stock will NOT update until products are received and verified in QA.</p>

    <div className="grid gap-4" inert={busy}>{groups.map((g) => {
      const list = filtering ? g.rows.filter((r) => r.errors.length || open.has(r.id)) : g.rows; if (!list.length) return null;
      const first = g.rows[0]; const ids = g.rows.map((r) => r.id); const editing = invoice === g.key || g.rows.some(ofInvoice);
      return <section key={g.key} className="panel grid min-w-0 gap-4" aria-label={`Purchase from ${first.supplierName || 'an unknown supplier'}, ${first.invoiceNo || 'no invoice number'}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><h3 className="text-lg break-words">{first.supplierName || 'No supplier'}</h3><p>{first.invoiceNo ? `Invoice ${first.invoiceNo}` : 'No invoice number'} · {dayOr(first.purchasedAt)}{purchaseSheetNote(g.rows) && ` · ${purchaseSheetNote(g.rows)}`}</p></div>
          <div className="flex flex-wrap items-center gap-3"><p>{count(g.rows.length, 'product')} · {count(units(g.rows), 'unit')} · <strong className="text-ink">{formatBDT(amount(g.rows))}</strong></p>
            {!editing && <Act onClick={() => setInvoice(g.key)}>Edit invoice</Act>}
            <Act danger onClick={() => { if (confirm(`Remove this purchase and its ${count(ids.length, 'row')}?`)) remove(ids); }}>Remove purchase</Act></div>
        </div>
        {editing && <InvoiceEditor rows={g.rows} suppliers={suppliers} onCancel={g.rows.some(ofInvoice) ? undefined : () => setInvoice(null)} onApply={(p) => { setInvoice(null); patch(ids, p); }} />}
        <div>
          <div aria-hidden className={`${COLUMNS} hidden px-3 pb-2 text-sm font-semibold text-ink xl:grid`}>{HEADS.map((h) => <span key={h}>{h}</span>)}</div>
          <ol className="grid gap-2">{list.map((r) => <RowItem key={r.id} row={r} refused={refused?.rows[r.id]} open={open.has(r.id)} suppliers={suppliers} onToggle={(on) => toggle(r.id, on)} onRemove={() => remove([r.id])}
            onChange={(p) => { if (p.supplierId) moved.current = r.id; patch([r.id], p); }} />)}</ol>
        </div>
      </section>;
    })}</div>

    <section className="panel grid gap-3" aria-label="Finish">
      {refused && <p role="alert" className="rounded-xl border border-brand bg-soft p-3 text-ink">Nothing was saved. {refused.message}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => { if (confirm('Leave this preview? Nothing from it has been saved.')) reset(); }}>Upload different file</button>
        <button type="button" className="btn" disabled={!ready || busy} onClick={() => void confirmAll()}>{busy ? 'Adding purchases…' : `Confirm & Add ${count(groups.length, 'Purchase')} to List`}</button>
      </div>
    </section>
  </div>;
}

function DropZone({ busy, onFile }: { busy: boolean; onFile: (f: File | undefined) => void }) {
  const [over, setOver] = useState(false); const id = useId();
  return <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}>
    <label htmlFor={id} className={`grid cursor-pointer justify-items-center gap-2 rounded-2xl border-2 border-dashed px-5 py-10 text-center transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand ${over ? 'border-brand bg-soft' : 'border-edge bg-tint hover:border-brand'}`}>
      <FileSpreadsheet size={32} className="text-brand" aria-hidden />
      <span className="font-semibold text-ink" role="status">{busy ? 'Reading the sheet…' : 'Drop an Excel or CSV file here, or choose one'}</span>
      <span className="text-sm">.xlsx or .csv, up to 10 MB, {BULK_PURCHASE_MAX} purchases and {BULK_PURCHASE_MAX_LINES} rows</span>
      <input id={id} type="file" accept=".xlsx,.csv" className="sr-only" disabled={busy} onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; /* the same file can be chosen again after a correction */ }} />
    </label>
  </div>;
}

/** Active Suppliers only: a sheet never buys from the built-in Opening stock. */
function SupplierOptions({ suppliers, id, name }: { suppliers: SupplierRow[]; id: string | null; name: string }) {
  const list = suppliers.filter((s) => s.isActive && !s.isSystem);
  return <><option value="" disabled>Choose a supplier</option>{id && !list.some((s) => s.id === id) && <option value={id}>{name}</option>}{list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</>;
}
const pickSupplier = (suppliers: SupplierRow[], id: string): Partial<Row> => { const s = suppliers.find((x) => x.id === id); return s ? { supplierId: s.id, supplierName: s.name, supplierProblem: null } : {}; };

/** What all rows of one invoice share. It is applied with a button, because a change can join the rows to another invoice. */
function InvoiceEditor({ rows, suppliers, onApply, onCancel }: { rows: Checked[]; suppliers: SupplierRow[]; onApply: (p: Partial<Row>) => void; onCancel?: () => void }) {
  const { can } = useAdmin(); const [first] = rows; const at = `inv-${first.id}-`;
  const problems = [...new Set(rows.flatMap((r) => r.issues.filter((x) => INVOICE_FIELDS.includes(x.field)).map((x) => x.message)))];
  return <Form className="grid gap-4 rounded-2xl border border-line bg-tint p-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={async (v) => onApply({ ...pickSupplier(suppliers, v[`${at}supplier`]), invoiceNo: (v[`${at}invoiceNo`] ?? '').trim(), purchasedAt: v[`${at}purchasedAt`], note: (v[`${at}note`] ?? '').trim() })}>
    {problems.length > 0 && <ul className="text-brand-dark sm:col-span-2 lg:col-span-4">{problems.map((m) => <li key={m}>{m}</li>)}</ul>}
    <Field prefix={at} name="supplier" label="Supplier" as="select" defaultValue={first.supplierId ?? ''}><SupplierOptions suppliers={suppliers} id={first.supplierId} name={first.supplierName} /></Field>
    <Field prefix={at} name="invoiceNo" label="Invoice number" optional maxLength={80} defaultValue={first.invoiceNo} />
    <Field prefix={at} name="purchasedAt" label="Invoice date" type="date" max={today()} defaultValue={isSheetDay(first.purchasedAt) ? first.purchasedAt : ''} />
    <Field prefix={at} name="note" label="Note" optional maxLength={500} defaultValue={purchaseSheetNote(rows)} />
    <div className="flex flex-wrap items-center gap-3 sm:col-span-2 lg:col-span-4"><button className="btn btn-sm">Apply to {count(rows.length, 'row')}</button>{onCancel && <button type="button" className="btn btn-outline btn-sm" onClick={onCancel}>Cancel</button>}{!suppliers.length && !can(P.PRODUCT_VIEW) && <p>Your role cannot see the supplier list. Correct the supplier in the sheet and upload it again.</p>}</div>
  </Form>;
}

const HEADS = ['Row', 'Product', 'In stock', 'Quantity', 'Unit cost', 'Line total', 'Batch', 'Expiry', 'Status', 'Actions'];
const COLUMNS = 'xl:grid-cols-[2rem_minmax(0,1fr)_3.75rem_4rem_5.5rem_6.5rem_5.5rem_5.75rem_4rem_8.75rem] xl:gap-x-2';
function Cell({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) { return <div className={`min-w-0 break-words tabular-nums ${wide ? 'col-span-2 sm:col-span-4 xl:col-span-1' : ''}`}><span className="block text-xs xl:sr-only">{label}</span>{children}</div>; }

function RowItem({ row: r, refused = [], open, suppliers, onToggle, onRemove, onChange }: { row: Checked; refused?: string[]; open: boolean; suppliers: SupplierRow[]; onToggle: (on: boolean) => void; onRemove: () => void; onChange: (p: Partial<Row>) => void }) {
  const errors = [...r.errors, ...refused]; const bad = errors.length > 0; const at = `row-${r.id}-`; const list = `${at}errors`;
  const mark = (field: PurchaseSheetField) => (r.issues.some((x) => x.field === field) ? { 'aria-invalid': true, 'aria-describedby': list } : {});
  const cost = r.unitCost.replace(/,/g, '');
  return <li id={`row-${r.id}`} className={`rounded-2xl border p-3 ${bad ? 'border-brand bg-tint' : 'border-line'}`}>
    <div className={`grid grid-cols-2 items-center gap-x-4 gap-y-2 sm:grid-cols-4 ${COLUMNS}`}>
      <Cell label="Row">{r.rowNumber}</Cell>
      <Cell label="Product" wide><span className="block font-semibold text-ink">{r.productLabel || 'No product'}</span>{r.sku && <span className="block text-sm">SKU {r.sku}</span>}</Cell>
      <Cell label="In stock">{r.onHand ?? '—'}</Cell>
      <Cell label="Quantity">{r.quantity || '—'}</Cell>
      <Cell label="Unit cost">{r.lineTotal !== null ? formatBDT(cost) : r.unitCost || '—'}</Cell>
      <Cell label="Line total"><span className="font-semibold text-ink">{r.lineTotal === null ? '—' : formatBDT(r.lineTotal)}</span></Cell>
      <Cell label="Batch">{r.batchCode || '—'}</Cell>
      <Cell label="Expiry">{dayOr(r.expiresAt)}</Cell>
      <Cell label="Status"><Badge value={bad ? 'Error' : 'Valid'} tone={bad ? 'bad' : 'ok'} /></Cell>
      <div className="acts"><Act aria-expanded={open} onClick={() => onToggle(!open)}>{open ? 'Done' : 'Edit'}<span className="sr-only"> row {r.rowNumber}</span></Act><Act danger onClick={onRemove}>Remove<span className="sr-only"> row {r.rowNumber}</span></Act></div>
    </div>
    <ul id={list} role="status" className={bad ? 'mt-2 font-semibold text-brand-dark' : ''}>{errors.map((m, i) => <li key={i}>{m}</li>)}</ul>
    {open && <div className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="sm:col-span-2"><VariantPicker line={{ variantId: r.variantId ?? '', label: r.productLabel, sku: r.sku, onHand: r.onHand ?? 0 }} onPick={(v) => onChange({ variantId: v.id, productLabel: v.label, sku: v.sku ?? '', onHand: v.onHand, variantProblem: null })} /></div>
      <div className="sm:col-span-2"><Field prefix={at} name="supplier" label="Supplier" as="select" value={r.supplierId ?? ''} onChange={(e) => onChange(pickSupplier(suppliers, e.target.value))} {...mark('supplier')}><SupplierOptions suppliers={suppliers} id={r.supplierId} name={r.supplierName} /></Field></div>
      <Field prefix={at} name="quantity" label="Quantity" inputMode="numeric" value={r.quantity} onChange={(e) => onChange({ quantity: e.target.value })} {...mark('quantity')} />
      <Field prefix={at} name="unitCost" label="Unit cost" inputMode="decimal" placeholder="0.00" value={r.unitCost} onChange={(e) => onChange({ unitCost: e.target.value })} {...mark('unitCost')} />
      <Field prefix={at} name="batchCode" label="Batch code" maxLength={60} value={r.batchCode} onChange={(e) => onChange({ batchCode: e.target.value })} {...mark('batchCode')} />
      <div><Field prefix={at} name="expiresAt" label="Expiry date" optional type="date" value={isSheetDay(r.expiresAt) ? r.expiresAt : ''} onChange={(e) => onChange({ expiresAt: e.target.value })} {...mark('expiresAt')} />
        {/* A date field cannot show text such as "soon", so there is nothing in it to clear. */}
        {r.expiresAt && !isSheetDay(r.expiresAt) && <button type="button" className="mt-1 text-sm font-semibold text-brand hover:underline" onClick={() => onChange({ expiresAt: '' })}>Leave without an expiry date</button>}</div>
    </div>}
  </li>;
}
