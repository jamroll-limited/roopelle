'use client';
import { PERMISSIONS as P, SUPPLIER_PAYMENT_METHODS } from '@roopelle/shared/enums';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import type { Paginated } from '@roopelle/shared';
import { Download, Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { api, RequestError } from '@/lib/client';
import { WalletField } from './accounts';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { A, day, Dialog, Find, Head, label, Pager, Pick, State, SyncInput, Table, useData, useListState } from './ui';

interface SupplierRow { id: string; name: string; isSystem: boolean; isActive: boolean }
interface Taxon { id: string; name: string; depth?: number }
export interface VariantHit { id: string; sku: string | null; label: string; onHand: number }
export interface DraftLine { key: string; variantId: string; label: string; sku: string; onHand: number; quantity: string; unitCost: string; batchCode: string; expiresAt: string; /** The Purchase plan line this row buys; saving the Purchase marks it done. */ planLineId?: string }
interface DraftOffer { id: string; supplierName: string; availableQuantity: number; maxUnitPrice: string; quotedUnitPrice: string }
export interface Draft { supplierId: string; invoiceNo: string; purchasedAt: string; note: string; paidNow: string; paymentMethod: string; paymentReference: string; lines: DraftLine[]; offer?: DraftOffer }
interface CreatedProduct { name: string; variants: { id: string; sku: string | null }[] }
interface PurchaseRow { id: string; purchaseNumber: string; supplier: { id: string; name: string; isSystem: boolean }; invoiceNo: string | null; purchasedAt: string; total: string; paid: string; units: number; lineCount: number }
interface PurchaseData extends Omit<PurchaseRow, 'units' | 'lineCount'> {
  issueId: string | null;
  note: string | null; createdByName: string | null; createdAt: string; balance: string;
  payments: { id: string; amount: string; method: string; reference: string | null; paidAt: string }[];
  lines: { id: string; variantId: string; sku: string | null; productName: string; variantName: string | null; quantity: number; unitCost?: string; lineTotal?: string; batchCode: string; expiresAt: string | null }[];
}
interface ReportData { by: 'supplier' | 'product'; rows: { id: string; name: string; purchases: number; units: number; total: string }[]; totals: { purchases: number; units: number; total: string } }

const Denied = ({ title, what }: { title: string; what: string }) => <><Head title={title} /><p role="alert" className="panel">You do not have permission to {what}.</p></>;
const money = (s: string) => { try { return toMinor(s.trim() || '0'); } catch { return 0; } };


async function download(url: string, name: string) {
  const x = await fetch(url);
  if (x.status === 401) window.dispatchEvent(new Event('admin:signed-out'));
  if (!x.ok) { const body: { message?: string } = await x.json().catch(() => ({})); throw new RequestError(x.status, body.message ?? 'The export failed'); }
  const u = URL.createObjectURL(await x.blob()); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000);
}

/** Search, Supplier and date range kept in the URL; shared by the Purchase list and the reports. */
function Range({ search, by }: { search?: boolean; by?: boolean }) {
  const s = useListState(); const sup = useData<SupplierRow[]>('/admin/suppliers');
  const filtered = ['q', 'supplierId', 'from', 'to'].some((k) => s.get(k));
  return <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(['q', 'from', 'to'].filter((k) => f.has(k)).map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
    {search && <Find id="p-q" name="q" value={s.q} placeholder="Purchase number, invoice or supplier" />}
    {by && <Pick id="p-by" label="Report by"><select id="p-by" value={s.get('by') || 'supplier'} onChange={(e) => s.set({ by: e.target.value })}><option value="supplier">Supplier</option><option value="product">Product</option></select></Pick>}
    <Pick id="p-supplier" label="Supplier" on={!!s.get('supplierId')}><select id="p-supplier" value={s.get('supplierId')} onChange={(e) => s.set({ supplierId: e.target.value })}><option value="">All suppliers</option>{(sup.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Pick>
    <Pick id="p-from" label="From" on={!!s.get('from')}><SyncInput id="p-from" type="date" name="from" value={s.get('from')} /></Pick>
    <Pick id="p-to" label="To" on={!!s.get('to')}><SyncInput id="p-to" type="date" name="to" value={s.get('to')} /></Pick>
    <button className="btn">Apply</button>
    {filtered && <button type="button" className="btn btn-outline" onClick={() => s.set({ q: '', supplierId: '', from: '', to: '' })}>Clear</button>}
  </form>;
}

export function PurchaseList() {
  const { can } = useAdmin(); const allowed = can(P.PURCHASE_VIEW); const s = useListState();
  const r = useData<Paginated<PurchaseRow>>(allowed ? `/admin/purchases?${s.query}` : null);
  if (!allowed) return <Denied title="Purchases" what="see purchases" />;
  return <><Head title="Purchases"><Link className="btn btn-outline" href="/purchase-issues">Purchase issues</Link>{can(P.PURCHASE_MANAGE) && <Link className="btn" href="/purchases/new">New purchase</Link>}</Head>
    <Range search />
    <State {...r}>{r.data && <>
      <Table heads={['Purchase', 'Date', 'Supplier', 'Invoice', 'Units', 'Total', 'Paid', 'To pay']} empty="No purchases match.">{r.data.items.map((x) => <tr key={x.id}><td className="whitespace-nowrap"><A href={`/purchases/${x.id}`}>{x.purchaseNumber}</A></td><td className="whitespace-nowrap">{day(x.purchasedAt)}</td><td>{x.supplier.name}</td><td>{x.invoiceNo ?? '—'}</td><td>{x.units}</td><td className="whitespace-nowrap">{formatBDT(x.total)}</td><td className="whitespace-nowrap">{formatBDT(x.paid)}</td><td className="whitespace-nowrap">{x.supplier.isSystem ? '—' : formatBDT(fromMinor(toMinor(x.total) - toMinor(x.paid)))}</td></tr>)}</Table>
      <Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} />
    </>}</State></>;
}

export function PurchaseDetail({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.PURCHASE_VIEW); const r = useData<PurchaseData>(allowed ? `/admin/purchases/${id}` : null);
  if (!allowed) return <Denied title="Purchase" what="see purchases" />;
  const p = r.data;
  const cards: [string, string][] = p ? [['Total', formatBDT(p.total)], ['Paid', formatBDT(p.paid)], ['Still to pay', p.supplier.isSystem ? '—' : formatBDT(p.balance)]] : [];
  return <State {...r}>{p && <>
    <Head title={p.purchaseNumber}>{p.issueId && <Link className="btn btn-outline" href={`/purchase-issues?purchaseId=${p.id}`}>View purchase issue</Link>}<Link className="btn btn-outline" href="/purchases">All purchases</Link></Head>
    <p className="mb-4">{can(P.LEDGER_VIEW) ? <A href={`/suppliers/${p.supplier.id}`}>{p.supplier.name}</A> : p.supplier.name} · {day(p.purchasedAt)}{p.invoiceNo && ` · invoice ${p.invoiceNo}`}{p.createdByName && ` · entered by ${p.createdByName}`}</p>
    <dl className="mb-6 grid gap-3 sm:grid-cols-3">{cards.map(([k, v]) => <div key={k} className="panel"><dt className="text-sm">{k}</dt><dd className="mt-1 text-2xl font-semibold text-ink">{v}</dd></div>)}</dl>
    {p.note && <p className="panel mb-6 whitespace-pre-wrap">{p.note}</p>}
    <h2 className="sec-h">Products</h2>
    <Table heads={['Product', 'SKU', 'Batch number', 'Expiry', 'Quantity', ...(can(P.PRODUCT_COST) ? ['Unit cost', 'Line total'] : [])]} empty="">{p.lines.map((l) => <tr key={l.id}><td>{l.variantName ? `${l.productName} – ${l.variantName}` : l.productName}</td><td>{l.sku ?? '—'}</td><td>{can(P.PRODUCT_VIEW) ? <A href={`/stock/${l.variantId}`}>{l.batchCode}</A> : l.batchCode}</td><td>{l.expiresAt ? day(l.expiresAt) : '—'}</td><td>{l.quantity}</td>{can(P.PRODUCT_COST) && <><td className="whitespace-nowrap">{l.unitCost && formatBDT(l.unitCost)}</td><td className="whitespace-nowrap">{l.lineTotal && formatBDT(l.lineTotal)}</td></>}</tr>)}</Table>
    {p.payments.length > 0 && <><h2 className="sec-h mt-6">Payments</h2><Table heads={['Paid on', 'Method', 'Reference', 'Amount']} empty="">{p.payments.map((x) => <tr key={x.id}><td>{day(x.paidAt)}</td><td>{label(x.method)}</td><td>{x.reference ?? '—'}</td><td>{formatBDT(x.amount)}</td></tr>)}</Table></>}
    <p className="mt-6 text-sm">A saved purchase cannot be edited. To correct it, make an Adjustment or a Supplier return.</p>
  </>}</State>;
}

export function PurchaseReports() {
  const { can, notify } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState(); const [exporting, setExporting] = useState(false);
  const by = s.get('by') === 'product' ? 'product' : 'supplier';
  const query = new URLSearchParams([['by', by], ...(['supplierId', 'from', 'to'] as const).flatMap((k): [string, string][] => (s.get(k) ? [[k, s.get(k)]] : []))]).toString();
  const r = useData<ReportData>(allowed ? `/admin/reports/purchases?${query}` : null);
  if (!allowed) return <Denied title="Purchase reports" what="see reports" />;
  const rows = r.data?.rows ?? []; const link = (id: string) => `/purchases?${new URLSearchParams([['supplierId', id], ...(['from', 'to'] as const).flatMap((k): [string, string][] => (s.get(k) ? [[k, s.get(k)]] : []))])}`;
  return <><Head title="Purchase reports"><button type="button" className="btn btn-outline btn-sm" disabled={exporting} onClick={async () => { setExporting(true); try { await download(`/api/v1/admin/reports/purchases/export.csv?${query}`, `purchases-by-${by}.csv`); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Export CSV</button></Head>
    <Range by />
    <State {...r}>{r.data && <Table heads={[by === 'supplier' ? 'Supplier' : 'Product', 'Purchases', 'Units', 'Total']} empty="No purchases in this range.">{[
      ...rows.map((x) => <tr key={x.id}><td>{by === 'supplier' ? <A href={link(x.id)}>{x.name}</A> : x.name}</td><td>{x.purchases}</td><td>{x.units}</td><td className="whitespace-nowrap">{formatBDT(x.total)}</td></tr>),
      ...(rows.length ? [<tr key="total" className="font-semibold text-ink"><td>Total</td><td>{r.data.totals.purchases}</td><td>{r.data.totals.units}</td><td className="whitespace-nowrap">{formatBDT(r.data.totals.total)}</td></tr>] : []),
    ]}</Table>}</State></>;
}

/* ---------- the one-page form ---------- */

const KEY = 'admin:purchase-draft';
const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
const newLine = (): DraftLine => ({ key: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, variantId: '', label: '', sku: '', onHand: 0, quantity: '', unitCost: '', batchCode: '', expiresAt: '' });
const blank = (): Draft => ({ supplierId: '', invoiceNo: '', purchasedAt: today(), note: '', paidNow: '', paymentMethod: 'CASH', paymentReference: '', lines: [newLine()] });
const touched = (d: Draft) => !!(d.supplierId || d.invoiceNo || d.note || d.paidNow || d.lines.some((l) => l.variantId || l.quantity || l.unitCost || l.batchCode || l.expiresAt));
/** A stored draft is outside data: every field is checked, and anything unusable falls back to blank. */
const fields = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v)) : {});
const str = (v: unknown, or = '') => (typeof v === 'string' ? v : or);
function readDraft(): Draft | null {
  try {
    const x = fields(JSON.parse(localStorage.getItem(KEY) ?? 'null')); const lines = Array.isArray(x.lines) ? x.lines.map(fields) : [];
    const offer = fields(x.offer);
    if (x.offer && (!str(offer.id) || !str(offer.supplierName) || !Number.isInteger(offer.availableQuantity) || Number(offer.availableQuantity) <= 0 || !lines.length || !str(lines[0].variantId))) return null;
    const d: Draft = {
      offer: x.offer ? { id: str(offer.id), supplierName: str(offer.supplierName), availableQuantity: Number(offer.availableQuantity), maxUnitPrice: str(offer.maxUnitPrice), quotedUnitPrice: str(offer.quotedUnitPrice) } : undefined,
      supplierId: str(x.supplierId), invoiceNo: str(x.invoiceNo), purchasedAt: str(x.purchasedAt, today()), note: str(x.note), paidNow: str(x.paidNow), paymentMethod: str(x.paymentMethod, 'CASH'), paymentReference: str(x.paymentReference),
      lines: lines.length ? lines.map((l) => ({ ...newLine(), variantId: str(l.variantId), label: str(l.label), sku: str(l.sku), onHand: Number(l.onHand) || 0, quantity: str(l.quantity), unitCost: str(l.unitCost), batchCode: str(l.batchCode), expiresAt: str(l.expiresAt), ...(str(l.planLineId) && { planLineId: str(l.planLineId) }) })) : [newLine()],
    };
    return touched(d) ? d : null;
  } catch { return null; }
}

/** Moving into the form only prepares a draft. Replacing an unsaved invoice always needs confirmation. */
function replaceDraft(d: Draft) {
  if (localStorage.getItem(KEY) && !confirm('You have an unsaved purchase draft. Replace it with these lines?')) return false;
  localStorage.setItem(KEY, JSON.stringify(d));
  return true;
}

export function writePlanDraft(lines: { planLineId: string; variantId: string; label: string; sku: string; onHand: number; quantity: number }[]) {
  return replaceDraft({ ...blank(), lines: lines.map((l) => ({ ...newLine(), ...l, quantity: String(l.quantity) })) });
}

export function writeIssueDraft(x: DraftOffer & { supplierId: string; requestedQuantity: number; variantId: string; sku: string | null; onHand: number }, label: string) {
  const { id, supplierName, availableQuantity, maxUnitPrice, quotedUnitPrice } = x;
  return replaceDraft({
    ...blank(), supplierId: x.supplierId, offer: { id, supplierName, availableQuantity, maxUnitPrice, quotedUnitPrice },
    lines: [{ ...newLine(), variantId: x.variantId, label, sku: x.sku ?? '', onHand: x.onHand, quantity: String(Math.min(x.requestedQuantity, availableQuantity)), unitCost: quotedUnitPrice }],
  });
}

/** Search-as-you-type over variants; "not listed" hands the typed name to the quick-add product pop-up. */
export function VariantPicker({ line, onPick, onAdd }: { line: Pick<DraftLine, 'variantId' | 'label' | 'sku' | 'onHand'>; onPick: (v: VariantHit) => void; onAdd?: (name: string) => void }) {
  const [term, setTerm] = useState(''); const [ask, setAsk] = useState(''); const [open, setOpen] = useState(false); const [changing, setChanging] = useState(false); const id = useId();
  useEffect(() => { const t = setTimeout(() => setAsk(term.trim()), 250); return () => clearTimeout(t); }, [term]);
  const r = useData<VariantHit[]>(open ? `/admin/purchases/variants?q=${encodeURIComponent(ask)}` : null);
  if (line.variantId && !changing) return <div><p className="label">Product</p><div className="flex min-h-10.5 items-center justify-between gap-3 rounded-xl bg-tint px-3 py-1.5"><span className="min-w-0"><span className="block break-words font-semibold text-ink">{line.label}</span><span className="block text-sm">{[line.sku && `SKU ${line.sku}`, `${line.onHand} in stock`].filter(Boolean).join(' · ')}</span></span><button type="button" className="shrink-0 font-semibold text-brand hover:underline" onClick={() => setChanging(true)}>Change</button></div></div>;
  const pick = (v: VariantHit) => { onPick(v); setChanging(false); setOpen(false); setTerm(''); };
  return <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
    <label className="label" htmlFor={id}>Product</label>
    <input id={id} className="field" autoComplete="off" placeholder="Search by product name or SKU" value={term} onChange={(e) => { setTerm(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } else if (e.key === 'Enter') e.preventDefault(); /* Enter must not save the invoice */ }} />
    {line.variantId && <button type="button" className="mt-1 text-sm font-semibold text-brand hover:underline" onClick={() => { setChanging(false); setOpen(false); setTerm(''); }}>Keep {line.label}</button>}
    {open && <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-line bg-white shadow-lg" onMouseDown={(e) => e.preventDefault()}>
      <p role="status" className="sr-only">{r.data ? `${r.data.length} products found` : 'Searching'}</p>
      {r.error && <p role="alert" className="px-3 py-2">{r.error}</p>}
      <ul className="max-h-72 overflow-auto">{(r.data ?? []).map((v) => <li key={v.id}><button type="button" className="block w-full px-3 py-2 text-left hover:bg-tint focus:bg-tint" onClick={() => pick(v)}><span className="block font-semibold text-ink">{v.label}</span><span className="block text-sm">{[v.sku && `SKU ${v.sku}`, `${v.onHand} in stock`].filter(Boolean).join(' · ')}</span></button></li>)}</ul>
      {r.data?.length === 0 && <p className="px-3 py-2">No product matches.</p>}
      {onAdd && <button type="button" className="block w-full border-t border-line px-3 py-2 text-left font-semibold text-brand hover:bg-tint" onClick={() => { setOpen(false); onAdd(term.trim()); }}>{term.trim() ? `Add “${term.trim()}” as a new product` : 'Add a new product'}</button>}
    </div>}
  </div>;
}

export function PurchaseForm() {
  const { can, notify } = useAdmin(); const allowed = can(P.PURCHASE_MANAGE);
  const [d, setD] = useState<Draft>(blank); const dr = useRef(d); const [restored, setRestored] = useState(false); const [saved, setSaved] = useState<{ id: string; purchaseNumber: string } | null>(null);
  const [dlg, setDlg] = useState<'supplier' | 'brand' | 'category' | null>(null); const [product, setProduct] = useState<{ key: string; name: string } | null>(null);
  const [brandId, setBrandId] = useState(''); const [categoryId, setCategoryId] = useState('');
  const suppliers = useData<SupplierRow[]>(allowed && can(P.PRODUCT_VIEW) && !d.offer ? '/admin/suppliers' : null);
  const brands = useData<Taxon[]>(product ? '/admin/brands' : null); const cats = useData<Taxon[]>(product || dlg === 'category' ? '/admin/categories' : null);
  // A refresh keeps the draft: it is written on every edit and read back once the page is up.
  useEffect(() => { const saved = readDraft(); if (saved) { dr.current = saved; setD(saved); setRestored(true); } }, []);
  if (!allowed) return <Denied title="New purchase" what="enter purchases" />;
  const edit = (f: (x: Draft) => Draft) => { const next = f(dr.current); dr.current = next; setD(next); try { if (touched(next)) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY); } catch { /* private window: the draft is just not kept */ } };
  const set = (p: Partial<Draft>) => edit((x) => ({ ...x, ...p }));
  const setLine = (key: string, p: Partial<DraftLine>) => edit((x) => ({ ...x, lines: x.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) }));
  const addProduct = (key: string, name: string) => { setBrandId(''); setCategoryId(''); setProduct({ key, name }); };
  const startOver = () => { if (!confirm('Throw away this draft and start a new purchase?')) return; try { localStorage.removeItem(KEY); } catch { /* nothing kept */ } const b = blank(); dr.current = b; setD(b); setRestored(false); };

  const sup = (suppliers.data ?? []).find((x) => x.id === d.supplierId); const system = !!sup?.isSystem;
  const total = d.lines.reduce((n, l) => n + money(l.unitCost) * (Number(l.quantity) || 0), 0); const paid = system ? 0 : money(d.paidNow);
  const units = d.lines.reduce((n, l) => n + (Number(l.quantity) || 0), 0);
  const save = async (v: Record<string, string>) => {
    const x = dr.current; const at = x.lines.findIndex((l) => !l.variantId); const planLineIds = x.lines.flatMap((l) => (l.planLineId ? [l.planLineId] : []));
    if (at >= 0) throw new RequestError(400, `Line ${at + 1}: choose a product`);
    const p = await api<{ id: string; purchaseNumber: string }>('/admin/purchases', 'POST', {
      supplierId: x.supplierId, invoiceNo: x.invoiceNo || undefined, purchasedAt: x.purchasedAt, note: x.note || undefined,
      issueId: x.offer?.id,
      ...(!system && x.paidNow.trim() ? { paidNow: x.paidNow, paymentMethod: x.paymentMethod, paymentReference: x.paymentReference || undefined, accountId: v.accountId } : {}),
      lines: x.lines.map((l) => ({ variantId: l.variantId, quantity: Number(l.quantity), unitCost: l.unitCost, batchCode: l.batchCode, expiresAt: l.expiresAt || undefined })),
      ...(planLineIds.length ? { planLineIds } : {}),
    });
    try { localStorage.removeItem(KEY); } catch { /* nothing kept */ }
    const b = blank(); dr.current = b; setD(b); setRestored(false); setProduct(null); setDlg(null); setBrandId(''); setCategoryId(''); setSaved({ id: p.id, purchaseNumber: p.purchaseNumber }); notify('Purchase saved');
  };

  return <>
    <Head title="New purchase"><Link className="btn btn-outline" href="/purchases">All purchases</Link>{restored && <button type="button" className="btn btn-outline btn-sm" onClick={startOver}>Start over</button>}</Head>
    {saved && <p role="status" className="panel mb-4">Saved purchase <A href={`/purchases/${saved.id}`}>{saved.purchaseNumber}</A>. The form is empty for the next one.</p>}
    {d.offer ? <p role="status" className="panel mb-4">From <A href="/purchase-issues">Purchase issues</A>. The supplier offered up to {d.offer.availableQuantity} units at {formatBDT(money(d.offer.quotedUnitPrice), { isMinor: true })} each. Your maximum was {formatBDT(money(d.offer.maxUnitPrice), { isMinor: true })}. Check the actual quantity and cost before saving. Saving closes this offer, even if you buy fewer units.</p> : restored && <p role="status" className="panel mb-4">Your unsaved draft was restored. It is kept in this browser until you save it.</p>}
    {d.lines.some((l) => l.planLineId) && <p role="status" className="panel mb-4">Some lines come from the Purchase plan. Saving this purchase marks them done and moves their product requests on. Nothing is saved until you press Save purchase.</p>}
    <Form onSubmit={save} className="grid gap-4">{({ busy, error }) => <fieldset className="grid min-w-0 gap-4">
      <legend className="sr-only">Purchase</legend>
      <section className="panel grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {d.offer ? <div><span className="label">Supplier</span><p className="py-2 font-semibold text-ink">{d.offer.supplierName}</p></div> : <div><Field name="supplierId" label="Supplier" as="select" value={d.supplierId} onChange={(e) => set({ supplierId: e.target.value })}><option value="" disabled>Choose a supplier</option>{(suppliers.data ?? []).filter((x) => x.isActive || x.id === d.supplierId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>{can(P.SUPPLIER_EDIT) && <button type="button" className="mt-1 text-sm font-semibold text-brand hover:underline" onClick={() => setDlg('supplier')}>New supplier</button>}</div>}
        <Field name="invoiceNo" label="Invoice number" optional value={d.invoiceNo} onChange={(e) => set({ invoiceNo: e.target.value })} />
        <Field name="purchasedAt" label="Invoice date" type="date" max={today()} value={d.purchasedAt} onChange={(e) => set({ purchasedAt: e.target.value })} />
        <Field name="note" label="Note" optional value={d.note} onChange={(e) => set({ note: e.target.value })} />
      </section>
      <section className="panel grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg">Products on the invoice</h2><button type="button" className="btn btn-soft btn-sm" onClick={() => edit((x) => ({ ...x, lines: [...x.lines, newLine()] }))}><Plus size={16} aria-hidden />Add line</button></div>
        <ol className="grid gap-3">{d.lines.map((l, i) => { const at = `lines.${i}.`; return <li key={l.key} className="grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_6rem_8rem_9rem_10rem_auto]">
          <div className="sm:col-span-2 lg:col-span-1">{l.planLineId || (d.offer && !i) ? <><span className="label">{l.planLineId ? 'Planned product' : 'Offered product'}</span><p className="font-semibold text-ink">{l.label}</p><p className="text-sm">{l.sku && `SKU ${l.sku} · `}{l.onHand} in stock</p></> : <VariantPicker line={l} onPick={(v) => setLine(l.key, { variantId: v.id, label: v.label, sku: v.sku ?? '', onHand: v.onHand })} onAdd={can(P.PRODUCT_EDIT) ? (name) => addProduct(l.key, name) : undefined} />}<input type="hidden" name={`${at}variantId`} value={l.variantId} readOnly /></div>
          <Field prefix={at} name="quantity" label="Quantity" type="number" min={1} max={l.variantId === d.lines[0].variantId ? d.offer?.availableQuantity : undefined} step={1} inputMode="numeric" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
          <Field prefix={at} name="unitCost" label="Unit cost" inputMode="decimal" placeholder="0.00" value={l.unitCost} onChange={(e) => setLine(l.key, { unitCost: e.target.value })} />
          <Field prefix={at} name="batchCode" label="Batch number" maxLength={60} value={l.batchCode} onChange={(e) => setLine(l.key, { batchCode: e.target.value })} />
          <Field prefix={at} name="expiresAt" label="Expiry date" optional type="date" value={l.expiresAt} onChange={(e) => setLine(l.key, { expiresAt: e.target.value })} />
          <div className="flex items-end justify-between gap-3 sm:col-span-2 lg:col-span-1 lg:flex-col lg:items-end lg:justify-start"><p><span className="label">Line total</span><span className="block min-h-10.5 py-2 font-semibold text-ink">{formatBDT(money(l.unitCost) * (Number(l.quantity) || 0), { isMinor: true })}</span></p>{d.lines.length > 1 && (!d.offer || i > 0) && <button type="button" className="btn btn-outline btn-sm" aria-label={`Remove line ${i + 1}`} onClick={() => edit((x) => ({ ...x, lines: x.lines.filter((y) => y.key !== l.key) }))}>Remove</button>}</div>
        </li>; })}</ol>
      </section>
      <section className="panel grid gap-4 sm:grid-cols-3">
        {system ? <p className="sm:col-span-3">Nothing is owed to Opening stock, so there is nothing to pay. The stock is added to your Batches only.</p> : <>
          <Field name="paidNow" label="Paid now" optional inputMode="decimal" placeholder="0.00" hint="Leave empty if nothing was paid. The rest stays owed to the supplier." value={d.paidNow} onChange={(e) => set({ paidNow: e.target.value })} />
          {paid > 0 && <><Field name="paymentMethod" label="Paid by" as="select" value={d.paymentMethod} onChange={(e) => set({ paymentMethod: e.target.value })}>{SUPPLIER_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}</Field><Field name="paymentReference" label="Payment reference" optional value={d.paymentReference} onChange={(e) => set({ paymentReference: e.target.value })} /><WalletField method={d.paymentMethod} label="Paid from" /></>}
        </>}
      </section>
      <section className="panel flex flex-wrap items-end justify-between gap-4">
        <dl className="flex flex-wrap gap-x-8 gap-y-2">{([['Lines', String(d.lines.length)], ['Units', String(units)], ['Total', formatBDT(total, { isMinor: true })], ['Paid now', formatBDT(paid, { isMinor: true })], ['Still to pay', system ? '—' : formatBDT(Math.max(total - paid, 0), { isMinor: true })]] as const).map(([k, v]) => <div key={k}><dt className="text-sm">{k}</dt><dd className="text-xl font-semibold text-ink">{v}</dd></div>)}</dl>
        <div className="grid gap-3">{error}<button className="btn" disabled={busy}>Save purchase</button></div>
      </section>
    </fieldset>}</Form>

    <Dialog open={dlg === 'supplier'} onClose={() => setDlg(null)} title="New supplier">
      <Form submit="Save supplier" onSubmit={async (v) => { const s = await api<SupplierRow>('/admin/suppliers', 'POST', { name: v.name, ownerName: v.ownerName, phone: v.phone, address: v.address }); await suppliers.reload(); set({ supplierId: s.id }); setDlg(null); notify('Supplier added'); }}>
        <Field name="name" label="Shop or company name" maxLength={120} /><Field name="ownerName" label="Owner" optional /><Field name="phone" label="Phone" optional inputMode="tel" /><Field name="address" label="Address" optional />
      </Form>
    </Dialog>
    <Dialog open={!!product} onClose={() => setProduct(null)} title="New product">
      {product && <Form submit="Save product" onSubmit={async (v) => {
        const p = await api<CreatedProduct>('/admin/products', 'POST', { name: v.name, type: 'SIMPLE', status: 'DRAFT', brandId: brandId || null, categoryIds: categoryId ? [categoryId] : [], variants: [{ sku: v.sku || null, regularPrice: v.regularPrice, stockQuantity: 0 }] });
        const first = p.variants[0]; if (!first) throw new Error('The product was saved without a variant');
        setLine(product.key, { variantId: first.id, label: p.name, sku: first.sku ?? '', onHand: 0 }); setProduct(null); notify('Product added as a draft');
      }}>
        <Field name="name" label="Product name" defaultValue={product.name} minLength={2} />
        <div><Field name="brandId" label="Brand" as="select" optional value={brandId} onChange={(e) => setBrandId(e.target.value)}><option value="">No brand</option>{(brands.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Field>{can(P.CATALOG_EDIT) && <button type="button" className="mt-1 text-sm font-semibold text-brand hover:underline" onClick={() => setDlg('brand')}>New brand</button>}</div>
        <div><Field name="categoryId" label="Category" as="select" optional value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">No category</option>{(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{'– '.repeat(c.depth ?? 0)}{c.name}</option>)}</Field>{can(P.CATALOG_EDIT) && <button type="button" className="mt-1 text-sm font-semibold text-brand hover:underline" onClick={() => setDlg('category')}>New category</button>}</div>
        <Field name="sku" label="SKU" optional hint="Leave empty to add it later." /><Field name="regularPrice" label="Selling price" inputMode="decimal" hint="Saved as a draft, so it stays off the store until you publish it from Products." />
      </Form>}
    </Dialog>
    <Dialog open={dlg === 'brand'} onClose={() => setDlg(null)} title="New brand">
      <Form submit="Save brand" onSubmit={async (v) => { const b = await api<Taxon>('/admin/brands', 'POST', { name: v.name }); await brands.reload(); setBrandId(b.id); setDlg(null); notify('Brand added'); }}><Field name="name" label="Brand name" maxLength={120} /></Form>
    </Dialog>
    <Dialog open={dlg === 'category'} onClose={() => setDlg(null)} title="New category">
      <Form submit="Save category" onSubmit={async (v) => { const c = await api<Taxon>('/admin/categories', 'POST', { name: v.name, parentId: v.parentId }); await cats.reload(); setCategoryId(c.id); setDlg(null); notify('Category added'); }}>
        <Field name="name" label="Category name" maxLength={120} /><Field name="parentId" label="Inside" as="select" optional defaultValue=""><option value="">Top level</option>{(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{'– '.repeat(c.depth ?? 0)}{c.name}</option>)}</Field>
      </Form>
    </Dialog>
  </>;
}
