'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { Paginated } from '@roopelle/shared';
import { Download, Plus } from 'lucide-react';
import Image from 'next/image';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied, download } from './supplier-payments';
import { A, date, day, Dialog, Head, Pager, State, SyncInput, Table, useData, useListState } from './ui';

interface Item { id: string; category: string; amount: string; date: string; paidBy: string; note: string | null; receipt: string | null; createdByName: string | null; updatedByName: string | null; editable: boolean }
type List = Paginated<Item> & { totalAmount: string };
interface CategoryRow { category: string; count: number; total: string }
interface Spend { from: string; to: string; rows: CategoryRow[]; totals: { count: number; total: string } }
interface OrderRow { id: string; number: string; status: string; deliveredAt: string; sales: string; returned: string; refunded: string; cost: string }
interface Profit { from: string; to: string; sales: string; returns: string; refunds: string; netSale: string; cogs: string; expenses: string; adjustmentLoss: string; netProfit: string; orders: Paginated<OrderRow>; expenseRows: CategoryRow[]; lossRows: { month: string; reason: string; quantity: number; value: string }[] }

const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
const receiptUrl = (file: string) => `/api/v1/admin/expenses/image/${file}`;
export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** One category per line; the same list is edited in Store settings. */
function CategoriesDialog({ open, onClose, categories, onSaved }: { open: boolean; onClose: () => void; categories: string[]; onSaved: () => Promise<void> }) {
  const { notify } = useAdmin();
  return <Dialog open={open} onClose={onClose} title="Expense categories"><Form submit="Save categories" onSubmit={async (v) => { await api('/admin/expenses/categories', 'PUT', { categories: (v.categories ?? '').split('\n').map((x) => x.trim()).filter(Boolean) }); onClose(); notify('Categories saved'); await onSaved(); }}>
    <Field name="categories" label="Categories, one per line" as="textarea" defaultValue={categories.join('\n')} hint="Staff pick one of these for a new expense. Expenses already saved keep their category." />
  </Form></Dialog>;
}

function ExpenseDialog({ cur, categories, onClose, onSaved }: { cur: Item | 'new' | null; categories: string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const { user, notify } = useAdmin(); const x = cur && cur !== 'new' ? cur : null;
  return <Dialog open={!!cur} onClose={onClose} title={x ? 'Edit expense' : 'Add expense'}><Form submit={x ? 'Save expense' : 'Add expense'} onSubmit={async (_v, f) => {
    const fd = new FormData(f); const photo = fd.get('image'); if (photo instanceof File && !photo.size) fd.delete('image');
    await api(x ? `/admin/expenses/${x.id}` : '/admin/expenses', x ? 'PATCH' : 'POST', fd); onClose(); notify(x ? 'Expense saved' : 'Expense added'); await onSaved();
  }}>
    <Field name="category" label="Category" as="select" defaultValue={x?.category ?? ''} hint={categories.length ? undefined : 'No categories are set. Add them first.'}><option value="" disabled>Choose a category</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</Field>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field name="amount" label="Amount, BDT" inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" placeholder="0.00" defaultValue={x?.amount ?? ''} />
      <Field name="date" label="Date" type="date" defaultValue={x?.date ?? today()} hint="Only the current month is open." />
    </div>
    <Field name="paidBy" label="Paid by" maxLength={120} defaultValue={x?.paidBy ?? user.name} />
    <Field name="note" label="Note" as="textarea" maxLength={500} optional defaultValue={x?.note ?? ''} />
    <Field name="image" label="Receipt photo" type="file" accept="image/jpeg,image/png,image/webp,image/avif" optional hint={x?.receipt ? 'Choosing a photo replaces the current receipt.' : 'JPEG, PNG, WebP or AVIF.'} />
  </Form></Dialog>;
}

export function Expenses() {
  const { can, notify } = useAdmin(); const s = useListState(); const manage = can(P.EXPENSE_MANAGE); const allowed = manage || can(P.EXPENSE_CREATE);
  const [cur, setCur] = useState<Item | 'new' | null>(null); const [removing, setRemoving] = useState<Item | null>(null); const [cats, setCats] = useState(false);
  const r = useData<List>(allowed ? `/admin/expenses?${s.query}` : null); const c = useData<string[]>(allowed ? '/admin/expenses/categories' : null); const categories = c.data ?? [];
  if (!allowed) return <Denied title="Expenses" what="see expenses" />;
  return <><Head title="Expenses">{manage && <button type="button" className="btn btn-outline" onClick={() => setCats(true)}>Categories</button>}<button type="button" className="btn" onClick={() => setCur('new')}><Plus size={16} aria-hidden />Add expense</button></Head>
    <form role="search" className="panel mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(['q', 'category', 'from', 'to'].map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
      <div className="min-w-56 flex-1"><label className="label" htmlFor="exp-q">Search paid by or note</label><SyncInput id="exp-q" name="q" value={s.q} className="field" /></div>
      <div><label className="label" htmlFor="exp-cat">Category</label><select id="exp-cat" name="category" className="field" key={s.get('category')} defaultValue={s.get('category')}><option value="">All</option>{categories.map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
      <div><label className="label" htmlFor="exp-from">From</label><SyncInput id="exp-from" name="from" type="date" value={s.get('from')} className="field" /></div>
      <div><label className="label" htmlFor="exp-to">To</label><SyncInput id="exp-to" name="to" type="date" value={s.get('to')} className="field" /></div>
      <button className="btn">Filter</button></form>
    <State {...r}>{r.data && <>
      <Table heads={['Date', 'Category', 'Amount', 'Paid by', 'Note', 'Receipt', 'Entered by', ...(manage ? [''] : [])]} empty="No expenses here.">{r.data.items.map((x) => <tr key={x.id}>
        <td className="whitespace-nowrap">{day(x.date)}</td><td>{x.category}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(x.amount)}</td><td>{x.paidBy}</td><td className="max-w-[40ch] whitespace-pre-wrap">{x.note}</td>
        <td>{x.receipt ? <a href={receiptUrl(x.receipt)} target="_blank" rel="noopener noreferrer"><Image unoptimized src={receiptUrl(x.receipt)} alt={`Receipt for ${x.category} on ${day(x.date)}`} width={56} height={56} className="size-14 rounded-lg object-cover" /></a> : '—'}</td>
        <td>{x.createdByName ?? '—'}{x.updatedByName && x.updatedByName !== x.createdByName && <span className="block text-sm">Edited by {x.updatedByName}</span>}</td>
        {manage && <td className="whitespace-nowrap">{x.editable ? <><button type="button" className="underline" onClick={() => setCur(x)}>Edit</button> <button type="button" className="ml-3 underline" onClick={() => setRemoving(x)}>Delete</button></> : <span className="text-sm">Month closed</span>}</td>}
      </tr>)}</Table>
      <p className="panel mt-4" data-testid="expense-total">Total of {r.data.total} {r.data.total === 1 ? 'expense' : 'expenses'}: <b className="text-ink">{formatBDT(r.data.totalAmount)}</b></p>
      <Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} /></>}</State>
    <ExpenseDialog cur={cur} categories={categories} onClose={() => setCur(null)} onSaved={async () => { await r.reload(); }} />
    <Dialog open={!!removing} onClose={() => setRemoving(null)} title="Delete expense">{removing && <Form submit="Delete expense" onSubmit={async () => { await api(`/admin/expenses/${removing.id}`, 'DELETE'); setRemoving(null); notify('Expense deleted'); await r.reload(); }}>
      <p>Delete the {formatBDT(removing.amount)} {removing.category} expense of {day(removing.date)}? It leaves the reports and net profit. The deletion is kept in the audit log.</p></Form>}</Dialog>
    {manage && <CategoriesDialog open={cats} onClose={() => setCats(false)} categories={categories} onSaved={c.reload} />}</>;
}

/** From and to days in the URL, defaulting to the month so far (the report answers with the days it used). */
function Range({ from, to }: { from?: string; to?: string }) {
  const s = useListState();
  return <form role="search" className="panel no-print mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set({ from: String(f.get('from') ?? ''), to: String(f.get('to') ?? '') }); }}>
    <div><label className="label" htmlFor="rep-from">From</label><SyncInput id="rep-from" name="from" type="date" required value={s.get('from') || from || ''} className="field" /></div>
    <div><label className="label" htmlFor="rep-to">To</label><SyncInput id="rep-to" name="to" type="date" required value={s.get('to') || to || ''} className="field" /></div>
    <button className="btn">Show report</button></form>;
}

const spendRows = (rows: CategoryRow[], total?: Spend['totals']) => [
  ...rows.map((x) => <tr key={x.category}><td>{x.category}</td><td>{x.count}</td><td className="whitespace-nowrap">{formatBDT(x.total)}</td></tr>),
  ...(total && rows.length ? [<tr key="total" className="font-semibold text-ink"><td>Total</td><td>{total.count}</td><td className="whitespace-nowrap">{formatBDT(total.total)}</td></tr>] : []),
];

export function ExpenseReport() {
  const { can, notify } = useAdmin(); const allowed = can(P.REPORT_VIEW) || can(P.EXPENSE_MANAGE); const s = useListState(); const [busy, setBusy] = useState(false);
  const query = new URLSearchParams(Object.entries({ from: s.get('from'), to: s.get('to') }).filter(([, x]) => x)).toString();
  const r = useData<Spend>(allowed ? `/admin/reports/expenses?${query}` : null);
  if (!allowed) return <Denied title="Expense report" what="see reports" />;
  return <><Head title="Expense report"><button type="button" className="btn btn-outline" disabled={busy || !r.data} onClick={async () => { setBusy(true); try { await download(`/api/v1/admin/reports/expenses/export.csv?${query}`, `expenses-${r.data?.from}-to-${r.data?.to}.csv`); } catch (e) { notify((e as Error).message); } finally { setBusy(false); } }}><Download size={16} aria-hidden />Export CSV</button></Head>
    <Range from={r.data?.from} to={r.data?.to} />
    <State {...r}>{r.data && <Table heads={['Category', 'Expenses', 'Total']} empty="No expenses in these days.">{spendRows(r.data.rows, r.data.totals)}</Table>}</State></>;
}

export function NetProfit() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState();
  const query = new URLSearchParams([...Object.entries({ from: s.get('from'), to: s.get('to') }).filter(([, x]) => x), ['page', String(s.page)]]).toString();
  const r = useData<Profit>(allowed ? `/admin/reports/net-profit?${query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Net profit" what="see reports" />;
  const lines: [label: string, value: string, strong?: boolean][] = d ? [['Sales of delivered orders', d.sales], ['Less returns taken back after delivery', d.returns], ['Less refunds beyond returned goods', d.refunds], ['Net sale', d.netSale, true], ['Less cost of goods', d.cogs], ['Less expenses', d.expenses], ['Less stock adjustment loss', d.adjustmentLoss], ['Net profit', d.netProfit, true]] : [];
  return <><Head title="Net profit" /><Range from={d?.from} to={d?.to} />
    <State {...r}>{d && <>
      <p className="mb-3">Orders count on the day they were delivered. Cost of goods is the Batch cost of the quantities delivered. Days are Bangladesh time.</p>
      <dl className="panel mb-6 max-w-2xl" data-testid="net-profit">{lines.map(([k, v, strong]) => <div key={k} className={`flex flex-wrap justify-between gap-x-4 py-1.5 ${strong ? 'border-t border-line font-semibold text-ink' : ''}`}><dt>{k}</dt><dd className="whitespace-nowrap">{formatBDT(v)}</dd></div>)}</dl>
      <h2 className="mb-3 text-lg">Expenses by category</h2>
      <Table heads={['Category', 'Expenses', 'Total']} empty="No expenses in these days.">{spendRows(d.expenseRows)}</Table>
      <h2 className="mt-6 mb-3 text-lg">Stock adjustment loss</h2>
      <Table heads={['Month', 'Reason', 'Quantity lost', 'Loss value']} empty="No stock was taken out by an adjustment in these days.">{d.lossRows.map((x) => <tr key={`${x.month}${x.reason}`}><td>{monthName(x.month)}</td><td>{x.reason}</td><td>{x.quantity}</td><td className="whitespace-nowrap">{formatBDT(x.value)}</td></tr>)}</Table>
      <h2 className="mt-6 mb-3 text-lg">Delivered orders</h2>
      <Table heads={['Order', 'Delivered', 'Sales', 'Returned', 'Refunded', 'Cost of goods']} empty="No orders were delivered in these days.">{d.orders.items.map((o) => <tr key={o.id}><td><A href={`/orders/${o.id}`}>{o.number}</A></td><td className="whitespace-nowrap">{date(o.deliveredAt)}</td><td className="whitespace-nowrap">{formatBDT(o.sales)}</td><td className="whitespace-nowrap">{formatBDT(o.returned)}</td><td className="whitespace-nowrap">{formatBDT(o.refunded)}</td><td className="whitespace-nowrap">{formatBDT(o.cost)}</td></tr>)}</Table>
      <Pager page={d.orders.page} totalPages={d.orders.totalPages} total={d.orders.total} /></>}</State></>;
}
