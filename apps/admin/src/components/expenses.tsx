'use client';
import { PERMISSIONS as P, type ExpenseStatus } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { BudgetMonthDTO, Paginated, RecurringExpenseDTO } from '@roopelle/shared';
import { Download, Plus } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/client';
import { ExportButton, FilterBar, METHOD_LABEL, methodPick, ReasonDialog, StatusTabs, todayIso, useWallets, WalletField, walletPick } from './accounts';
import { ChoiceChips } from './choice-chips';
import { BudgetBars, GenerateDue, monthName, PaidWithField } from './expense-setup';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied, download } from './supplier-payments';
import { Act, Badge, day, Dialog, Head, Pager, Pick, State, SyncInput, Table, useData, useListState, type Tone } from './ui';

interface Item { id: string; category: string; amount: string; date: string; paidBy: string; note: string | null; receipt: string | null; createdByName: string | null; updatedByName: string | null; status: ExpenseStatus; paymentMethod: string | null; account: { id: string; name: string } | null; rejectReason: string | null; decidedByName: string | null; recurring: boolean; editable: boolean }
type List = Paginated<Item> & { totalAmount: string; waiting: { count: number; amount: string } };
export interface CategoryRow { category: string; count: number; total: string }
interface Spend { from: string; to: string; rows: CategoryRow[]; totals: { count: number; total: string } }

const receiptUrl = (file: string) => `/api/v1/admin/expenses/image/${file}`;

function CategoriesDialog({ open, onClose, categories, onSaved }: { open: boolean; onClose: () => void; categories: string[]; onSaved: () => Promise<void> }) {
  const { notify } = useAdmin();
  return <Dialog open={open} onClose={onClose} title="Expense categories"><Form submit="Save categories" onSubmit={async (v) => { await api('/admin/expenses/categories', 'PUT', { categories: (v.categories ?? '').split('\n').map((x) => x.trim()).filter(Boolean) }); await onSaved(); onClose(); notify('Categories saved'); }}>
    <ChoiceChips name="categories" label="Categories" initial={categories} maxLength={60} limit={30} required hint="Type a category and select Create or press Enter. Saved expenses keep their category." />
  </Form></Dialog>;
}

const STATUS: Record<ExpenseStatus, [string, Tone]> = { APPROVED: ['Approved', 'ok'], PENDING_APPROVAL: ['Waiting for approval', 'warn'], REJECTED: ['Rejected', 'bad'] };

function ExpenseDialog({ cur, ...rest }: { cur: Item | 'new' | null; categories: string[]; couriers: string[]; threshold: string | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const x = cur && cur !== 'new' ? cur : null;
  return <Dialog open={!!cur} onClose={rest.onClose} title={x ? 'Edit expense' : 'Add expense'}><ExpenseForm key={x?.id ?? 'new'} x={x} {...rest} /></Dialog>;
}
function ExpenseForm({ x, categories, couriers, threshold, onClose, onSaved }: { x: Item | null; categories: string[]; couriers: string[]; threshold: string | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { user, notify } = useAdmin(); const [method, setMethod] = useState(x?.paymentMethod ?? ''); const same = !!x && method === (x.paymentMethod ?? '');
  const taken = (c: string) => couriers.some((k) => k.toLowerCase() === c.toLowerCase()); const list = [...categories.filter((c) => !taken(c) || c === x?.category), ...(x && !categories.includes(x.category) ? [x.category] : [])];
  return <Form submit={x ? 'Save expense' : 'Add expense'} onSubmit={async (_v, f) => {
    const fd = new FormData(f); const photo = fd.get('image'); if (photo instanceof File && !photo.size) fd.delete('image');
    const e = await api<Item>(x ? `/admin/expenses/${x.id}` : '/admin/expenses', x ? 'PATCH' : 'POST', fd); onClose(); notify(e.status === 'PENDING_APPROVAL' ? 'Saved. It waits for approval' : x ? 'Expense saved' : 'Expense added'); await onSaved();
  }}>
    <Field name="category" label="Category" as="select" defaultValue={x?.category ?? ''} hint={categories.length ? undefined : 'No categories are set. Add them first.'}><option value="" disabled>Choose a category</option>{list.map((c) => <option key={c} value={c}>{c}</option>)}</Field>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field name="amount" label="Amount, BDT" inputMode="decimal" pattern="\d{1,10}(\.\d{1,2})?" placeholder="0.00" defaultValue={x?.amount ?? ''} hint={threshold ? `Above ${formatBDT(threshold)} it waits for approval.` : undefined} />
      <Field name="date" label="Date" type="date" max={todayIso()} defaultValue={x?.date ?? todayIso()} hint="In a month that is still open." />
      <PaidWithField value={method} onChange={setMethod} required={!x} />
      {/* An older expense in no wallet stays that way until somebody picks one. */}
      <WalletField method={same ? undefined : method} initial={same ? x.account?.id : null} current={x?.account} optional />
    </div>
    <Field name="paidBy" label="Paid by" maxLength={120} defaultValue={x?.paidBy ?? user.name} />
    <Field name="note" label="Note" as="textarea" maxLength={500} optional defaultValue={x?.note ?? ''} />
    <Field name="image" label="Receipt photo" type="file" accept="image/jpeg,image/png,image/webp,image/avif" optional hint={x?.receipt ? 'Choosing a photo replaces the current receipt.' : 'JPEG, PNG, WebP or AVIF.'} />
  </Form>;
}

export function Expenses() {
  const { can, notify } = useAdmin(); const s = useListState(); const manage = can(P.EXPENSE_MANAGE); const allowed = manage || can(P.EXPENSE_CREATE);
  const [cur, setCur] = useState<Item | 'new' | null>(null); const [removing, setRemoving] = useState<Item | null>(null); const [approving, setApproving] = useState<Item | null>(null); const [rejecting, setRejecting] = useState<Item | null>(null); const [cats, setCats] = useState(false);
  const r = useData<List>(allowed ? `/admin/expenses?${s.query}` : null); const c = useData<string[]>(allowed ? '/admin/expenses/categories' : null); const categories = c.data ?? []; const wallets = useWallets(allowed);
  const rules = useData<{ approvalThreshold: string | null; courierCategories: string[] }>(allowed ? '/admin/expenses/policy' : null); const due = useData<RecurringExpenseDTO[]>(manage ? '/admin/expenses/recurring' : null);
  if (!allowed) return <Denied title="Expenses" what="see expenses" />;
  const query = new URLSearchParams(s.query); query.delete('page'); const waiting = r.data?.waiting;
  return <><Head title="Expenses"><ExportButton url={`/admin/expenses/export.csv?${query}`} name="expenses.csv" disabled={!r.data} />{manage && <><button type="button" className="btn btn-outline" disabled={!c.data || !!c.error} onClick={() => setCats(true)}>Categories</button><Link href="/expense-setup" className="btn btn-outline">Setup</Link></>}<button type="button" className="btn" onClick={() => setCur('new')}><Plus size={16} aria-hidden />Add expense</button></Head>
    {c.error && <State {...c}>{null}</State>}
    <GenerateDue due={due.data?.filter((x) => x.due) ?? []} onDone={async () => { await Promise.all([r.reload(), due.reload()]); }} />
    <StatusTabs first="" tabs={[['', 'All'], ['PENDING_APPROVAL', `Waiting for approval${waiting ? ` (${waiting.count})` : ''}`], ['APPROVED', 'Approved'], ['REJECTED', 'Rejected']]} />
    <FilterBar find="Paid by or note" picks={[['category', 'Category', categories.map((x) => [x, x])], methodPick, ...(wallets?.length ? [walletPick(wallets)] : [])]} />
    <State {...r}>{r.data && <>
      <Table heads={['Date', 'Category', 'Amount', 'Status', 'Paid with', 'Paid by', 'Note', 'Receipt', 'Entered by', ...(manage ? [''] : [])]} empty="No expenses here.">{r.data.items.map((x) => <tr key={x.id}>
        <td className="whitespace-nowrap">{day(x.date)}</td><td>{x.category}{x.recurring && <span className="block text-sm">Recurring</span>}</td><td className="whitespace-nowrap font-semibold text-ink">{formatBDT(x.amount)}</td>
        <td><Badge value={STATUS[x.status][0]} tone={STATUS[x.status][1]} />{x.rejectReason && <span className="mt-1 block max-w-[30ch] text-sm">{x.rejectReason}</span>}{x.decidedByName && <span className="block text-sm">By {x.decidedByName}</span>}</td>
        <td>{x.paymentMethod ? METHOD_LABEL[x.paymentMethod] : '—'}{x.account && <span className="block text-sm">{x.account.name}</span>}</td><td>{x.paidBy}</td><td className="max-w-[40ch] whitespace-pre-wrap">{x.note}</td>
        <td>{x.receipt ? <a href={receiptUrl(x.receipt)} target="_blank" rel="noopener noreferrer"><Image unoptimized src={receiptUrl(x.receipt)} alt={`Receipt for ${x.category} on ${day(x.date)}`} width={56} height={56} className="size-14 rounded-lg object-cover" /></a> : '—'}</td>
        <td>{x.createdByName ?? '—'}{x.updatedByName && x.updatedByName !== x.createdByName && <span className="block text-sm">Edited by {x.updatedByName}</span>}</td>
        {manage && <td>{x.editable ? <span className="acts">{x.status === 'PENDING_APPROVAL' && <><Act onClick={() => setApproving(x)}>Approve</Act><Act danger onClick={() => setRejecting(x)}>Reject</Act></>}<Act onClick={() => setCur(x)}>Edit</Act><Act danger onClick={() => setRemoving(x)}>Delete</Act></span> : <Badge value="Month closed" tone="muted" />}</td>}
      </tr>)}</Table>
      <p className="panel mt-4" data-testid="expense-total">Total of {r.data.total} {r.data.total === 1 ? 'expense' : 'expenses'}: <b className="text-lg text-ink tabular-nums">{formatBDT(r.data.totalAmount)}</b>{!!waiting?.count && !s.status && <span className="block text-sm">Includes {formatBDT(waiting.amount)} that waits for approval and is in no report yet.</span>}</p>
      <Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} /></>}</State>
    <ExpenseDialog cur={cur} categories={categories} couriers={rules.data?.courierCategories ?? []} threshold={rules.data?.approvalThreshold ?? null} onClose={() => setCur(null)} onSaved={async () => { await r.reload(); }} />
    <Dialog open={!!approving} onClose={() => setApproving(null)} title="Approve expense">{approving && <Form submit="Approve" onSubmit={async (v) => { await api(`/admin/expenses/${approving.id}/approve`, 'POST', v); setApproving(null); notify('Expense approved'); await r.reload(); }}>
      <p>Approve the {formatBDT(approving.amount)} {approving.category} expense of {day(approving.date)}, paid by {approving.paidBy}? It then counts in the reports and leaves the wallet.</p><WalletField method={approving.paymentMethod ?? undefined} initial={approving.account?.id} current={approving.account} optional /></Form>}</Dialog>
    <ReasonDialog open={!!rejecting} title="Reject expense" submit="Reject expense" onClose={() => setRejecting(null)} onSubmit={async (note) => { await api(`/admin/expenses/${rejecting!.id}/reject`, 'POST', { note }); notify('Expense rejected'); await r.reload(); }}>{rejecting && <p>The {formatBDT(rejecting.amount)} {rejecting.category} expense stays in the list as rejected and counts nowhere.</p>}</ReasonDialog>
    <Dialog open={!!removing} onClose={() => setRemoving(null)} title="Delete expense">{removing && <Form submit="Delete expense" onSubmit={async (v) => { await api(`/admin/expenses/${removing.id}`, 'DELETE', { note: v.note }); setRemoving(null); notify('Expense deleted'); await Promise.all([r.reload(), due.reload()]); }}>
      <p>Delete the {formatBDT(removing.amount)} {removing.category} expense of {day(removing.date)}? It leaves the reports and net profit{removing.account && removing.status === 'APPROVED' && `, and the money goes back into ${removing.account.name}`}. The deletion is kept in the audit log.</p><Field name="note" label="Why?" optional maxLength={500} /></Form>}</Dialog>
    {manage && <CategoriesDialog open={cats} onClose={() => setCats(false)} categories={categories} onSaved={c.reload} />}</>;
}

/** From and to days in the URL, defaulting to the month so far (the report answers with the days it used). */
export function Range({ from, to }: { from?: string; to?: string }) {
  const s = useListState();
  return <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set({ from: String(f.get('from') ?? ''), to: String(f.get('to') ?? '') }); }}>
    <Pick id="rep-from" label="From"><SyncInput id="rep-from" name="from" type="date" required value={s.get('from') || from || ''} /></Pick>
    <Pick id="rep-to" label="To"><SyncInput id="rep-to" name="to" type="date" required value={s.get('to') || to || ''} /></Pick>
    <button className="btn">Show report</button></form>;
}

export const spendRows = (rows: CategoryRow[], total?: Spend['totals']) => [
  ...rows.map((x) => <tr key={x.category}><td>{x.category}</td><td>{x.count}</td><td className="whitespace-nowrap">{formatBDT(x.total)}</td></tr>),
  ...(total && rows.length ? [<tr key="total" className="font-semibold text-ink"><td>Total</td><td>{total.count}</td><td className="whitespace-nowrap">{formatBDT(total.total)}</td></tr>] : []),
];

export function ExpenseReport() {
  const { can, notify } = useAdmin(); const allowed = can(P.REPORT_VIEW) || can(P.EXPENSE_MANAGE); const s = useListState(); const [busy, setBusy] = useState(false);
  const query = new URLSearchParams(Object.entries({ from: s.get('from'), to: s.get('to') }).filter(([, x]) => x)).toString();
  const r = useData<Spend>(allowed ? `/admin/reports/expenses?${query}` : null);
  // Budgets are monthly, so the bars show the whole month the report ends in.
  const budget = useData<BudgetMonthDTO>(allowed && r.data ? `/admin/expenses/budgets?month=${r.data.to.slice(0, 7)}` : null);
  if (!allowed) return <Denied title="Expense report" what="see reports" />;
  return <><Head title="Expense report"><button type="button" className="btn btn-outline" disabled={busy || !r.data} onClick={async () => { setBusy(true); try { await download(`/api/v1/admin/reports/expenses/export.csv?${query}`, `expenses-${r.data?.from}-to-${r.data?.to}.csv`); } catch (e) { notify((e as Error).message); } finally { setBusy(false); } }}><Download size={16} aria-hidden />Export CSV</button></Head>
    <Range from={r.data?.from} to={r.data?.to} />
    <State {...r}>{r.data && <div className="max-w-3xl"><Table heads={['Category', 'Expenses', 'Total']} empty="No expenses in these days.">{spendRows(r.data.rows, r.data.totals)}</Table></div>}</State>
    {budget.data?.rows.some((x) => x.limit !== null) && <><h2 className="sec-h mt-8">Budget for {monthName(budget.data.month)}</h2><div className="panel max-w-3xl"><BudgetBars rows={budget.data.rows} /></div></>}</>;
}
