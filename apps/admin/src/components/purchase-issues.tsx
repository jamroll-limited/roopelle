'use client';
import type { Paginated, PurchaseIssueInput } from '@roopelle/shared';
import { PERMISSIONS as P, type PurchaseStatus } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import { Download, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { Field, Form } from './form';
import { PurchaseBadge } from './purchase-status';
import { VariantPicker, writeIssueDraft } from './purchases';
import { useAdmin } from './shell';
import { download } from './supplier-payments';
import { A, date, day, Dialog, Head, Pager, Pick, State, SyncInput, Table, useData, useListState } from './ui';

interface Issue extends PurchaseIssueInput {
  id: string; createdAt: string; createdByName: string | null; supplierName: string;
  productName: string; variantName: string | null; sku: string | null; onHand: number; canBuy: boolean;
  purchaseId: string | null; purchaseNumber: string | null; purchaseStatus: PurchaseStatus | null; purchasedAt: string | null;
  boughtQuantity: number; boughtUnitPrice?: string | null; boughtTotal?: string;
}
interface Choice { id: string; name: string }
interface Options { suppliers: (Choice & { isActive: boolean })[]; products: Choice[]; employees: Choice[]; purchases: Choice[] }
const filters = ['from', 'to', 'supplierId', 'productId', 'employeeId', 'purchaseId'];

function RecordIssue({ suppliers, onSaved }: { suppliers: Options['suppliers']; onSaved: () => void }) {
  const [line, setLine] = useState({ variantId: '', label: '', sku: '', onHand: 0 });
  return <Form submit="Record issue" onSubmit={async (v) => {
    if (!line.variantId) throw new RequestError(400, 'Choose a product');
    await api('/admin/purchase-issues', 'POST', {
      supplierId: v.supplierId, variantId: line.variantId, requestedQuantity: Number(v.requestedQuantity), availableQuantity: Number(v.availableQuantity),
      maxUnitPrice: v.maxUnitPrice, quotedUnitPrice: v.quotedUnitPrice, note: v.note,
    } satisfies PurchaseIssueInput);
    onSaved();
  }}>
    <p>Record a shortage or a different price. This does not add stock or change what you owe.</p>
    <Field name="supplierId" label="Supplier" as="select" defaultValue=""><option value="" disabled>Choose a supplier</option>{suppliers.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Field>
    <VariantPicker line={line} onPick={(v) => setLine({ variantId: v.id, label: v.label, sku: v.sku ?? '', onHand: v.onHand })} />
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="requestedQuantity" label="Requested quantity" type="number" min={1} max={1_000_000} step={1} inputMode="numeric" />
      <Field name="availableQuantity" label="Available quantity" type="number" min={0} max={1_000_000} step={1} inputMode="numeric" hint="Enter 0 if the supplier has none." />
      <Field name="maxUnitPrice" label="Maximum unit price" inputMode="decimal" placeholder="0.00" />
      <Field name="quotedUnitPrice" label="Quoted unit price" inputMode="decimal" placeholder="0.00" />
    </div>
    <Field name="note" label="Note" optional as="textarea" maxLength={500} />
  </Form>;
}

export function PurchaseIssues() {
  const { can, notify } = useAdmin(); const router = useRouter(); const s = useListState();
  const allowed = can(P.PURCHASE_VIEW); const manage = can(P.PURCHASE_MANAGE);
  const options = useData<Options>(allowed ? '/admin/purchase-issues/options' : null);
  const r = useData<Paginated<Issue>>(allowed ? `/admin/purchase-issues?${s.query}` : null);
  const [recording, setRecording] = useState(false); const [exporting, setExporting] = useState(false);
  if (!allowed) return <><Head title="Purchase issues" /><p role="alert" className="panel">You do not have permission to see purchases.</p></>;
  const downloadIssues = async () => {
    setExporting(true);
    try { await download(`/api/v1/admin/purchase-issues/export.csv?${s.query}`, 'purchase-issues.csv'); }
    catch (e) { notify((e as Error).message); } finally { setExporting(false); }
  };
  const start = (issue: Issue, product: string) => {
    try { if (writeIssueDraft(issue, product)) router.push('/purchases/new'); }
    catch { notify('This browser could not save the purchase draft. Allow site storage and try again.'); }
  };
  const choices: [string, string, Choice[]][] = options.data ? [
    ['supplierId', 'Supplier', options.data.suppliers], ['productId', 'Product', options.data.products],
    ['employeeId', 'Employee', options.data.employees], ['purchaseId', 'Purchase', options.data.purchases],
  ] : [];
  return <>
    <Head title="Purchase issues">
      <Link className="btn btn-outline btn-sm" href="/purchases">All purchases</Link>
      {can(P.REPORT_VIEW) && <button type="button" className="btn btn-outline btn-sm" disabled={exporting} onClick={downloadIssues}><Download size={16} aria-hidden />Export CSV</button>}
      {manage && <button type="button" className="btn btn-sm" disabled={!options.data} onClick={() => setRecording(true)}><Plus size={16} aria-hidden />Record issue</button>}
    </Head>
    <p className="mb-4">Compare supplier offers with what you bought. Starting a purchase opens a draft. Saving it closes the offer, even if you buy fewer units; cancelling that purchase opens it again.</p>
    <State {...options}>{options.data && <form role="search" className="filterbar" onSubmit={(e) => {
      e.preventDefault(); const f = new FormData(e.currentTarget);
      s.set(Object.fromEntries(filters.map((k) => [k, String(f.get(k) ?? '')])));
    }}>
      <Pick id="pi-from" label="Recorded from" on={!!s.get('from')}><SyncInput id="pi-from" type="date" name="from" value={s.get('from')} /></Pick>
      <Pick id="pi-to" label="To" on={!!s.get('to')}><SyncInput id="pi-to" type="date" name="to" value={s.get('to')} /></Pick>
      {choices.map(([key, title, rows]) => <Pick id={`pi-${key}`} label={title} on={!!s.get(key)} key={key}>
        <select id={`pi-${key}`} key={s.get(key)} defaultValue={s.get(key)} name={key}><option value="">All</option>{rows.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      </Pick>)}
      <button className="btn">Apply</button>
      {filters.some((key) => s.get(key)) && <button type="button" className="btn btn-outline" onClick={() => s.set(Object.fromEntries(filters.map((k) => [k, ''])))}>Clear</button>}
    </form>}</State>
    <State {...r}>{r.data && <>
      <Table heads={['Recorded by', 'Supplier', 'Product', 'Requested', 'Offered', 'Bought', 'Purchase', 'Note']} empty="No purchase issues match.">{r.data.items.map((x) => {
        const product = x.variantName ? `${x.productName} – ${x.variantName}` : x.productName;
        return <tr key={x.id}>
          <td>{x.createdByName ?? '—'}<span className="block whitespace-nowrap text-sm">{date(x.createdAt)}</span></td>
          <td>{can(P.LEDGER_VIEW) ? <A href={`/suppliers/${x.supplierId}`}>{x.supplierName}</A> : x.supplierName}</td>
          <td>{can(P.PRODUCT_VIEW) ? <A href={`/stock/${x.variantId}`}>{product}</A> : product}{x.sku && <span className="block text-sm">SKU {x.sku}</span>}</td>
          <td className="whitespace-nowrap">{x.requestedQuantity} units<span className="block text-sm">Max {formatBDT(x.maxUnitPrice)} each</span></td>
          <td className="whitespace-nowrap">{x.availableQuantity} units<span className="block text-sm">{formatBDT(x.quotedUnitPrice)} each</span></td>
          <td className="whitespace-nowrap">{x.boughtQuantity ? <>{x.boughtQuantity} units{x.boughtUnitPrice && x.boughtTotal && <> · {formatBDT(x.boughtTotal)}<span className="block text-sm">Avg. {formatBDT(x.boughtUnitPrice)} each</span></>}</> : '—'}</td>
          <td>{x.purchaseId ? <><A href={`/purchases/${x.purchaseId}`}>{x.purchaseNumber}</A><span className="block whitespace-nowrap text-sm">{day(x.purchasedAt)}</span>{x.purchaseStatus && x.purchaseStatus !== 'APPROVED' && <PurchaseBadge status={x.purchaseStatus} />}</> : !x.availableQuantity ? 'No stock' : !x.canBuy ? 'Inactive supplier or product' : manage ? <button type="button" className="btn btn-outline btn-sm whitespace-nowrap" onClick={() => start(x, product)}>Start purchase</button> : 'Open'}</td>
          <td className="max-w-64 whitespace-pre-wrap break-words">{x.note || '—'}</td>
        </tr>;
      })}</Table>
      <Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} />
    </>}</State>
    {manage && <Dialog open={recording} onClose={() => setRecording(false)} title="Record purchase issue">
      {options.data && <RecordIssue suppliers={options.data.suppliers} onSaved={() => {
        setRecording(false); notify('Purchase issue recorded'); options.reload();
        if (s.page !== 1) s.set({ page: '1' }); else r.reload();
      }} />}
    </Dialog>}
  </>;
}
