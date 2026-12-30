'use client';
import { BUDGET_WARN_PERCENT, MONEY_METHODS, PERMISSIONS as P } from '@roopelle/shared/enums';
import type { BudgetMonthDTO, BudgetRowDTO, ExpenseMonthDTO, RecurringExpenseDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/client';
import { METHOD_LABEL, ReasonDialog, todayIso, WalletField } from './accounts';
import { ChoiceChips } from './choice-chips';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { Act, Badge, date, day, Dialog, Head, State, Table, useData } from './ui';

export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const money = { inputMode: 'decimal' as const, pattern: '\\d{1,10}(\\.\\d{1,2})?', placeholder: '0.00', title: 'An amount such as 1500 or 1500.50' };
const ordinal = (n: number) => `${n}${n > 3 && n < 21 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** How money was paid, for an Expense. Old Expenses have none, so an edit may leave it empty; `required` is for new ones. */
export const PaidWithField = ({ value, onChange, required }: { value: string; onChange: (v: string) => void; required?: boolean }) => <Field name="paymentMethod" label="Paid with" as="select" optional={!required} value={value} onChange={(e) => onChange(e.target.value)}><option value="" disabled={required}>{required ? 'Choose a method' : 'Not recorded'}</option>{MONEY_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Field>;

/** Spent against the month's limits. The words beside each bar say its state, so colour is never the only sign. */
export function BudgetBars({ rows }: { rows: BudgetRowDTO[] }) {
  const said = (x: BudgetRowDTO) => (x.level === 'over' ? 'Over budget' : x.level === 'warn' ? `${x.percent}% used, close to the limit` : `${x.percent}% used`);
  return <ul className="grid gap-4">{rows.filter((x) => x.limit !== null).map((x) => <li key={x.category}>
    <p className="mb-1.5 flex flex-wrap justify-between gap-x-4"><span className="font-semibold text-ink">{x.category}</span><span className="tabular-nums">{formatBDT(x.spent)} of {formatBDT(x.limit!)}</span></p>
    <span aria-hidden className="block h-2.5 overflow-hidden rounded-full bg-page"><span className="block h-full rounded-full" style={{ width: `${Math.min(100, x.percent ?? 0)}%`, background: x.level === 'over' ? 'var(--color-brand)' : x.level === 'warn' ? 'var(--color-c3)' : 'var(--color-c4)' }} /></span>
    <p className={`mt-1 text-sm ${x.level === 'over' ? 'font-semibold text-brand-dark' : x.level === 'warn' ? 'font-semibold text-warn' : ''}`}>{said(x)}{x.waiting !== '0.00' && <span className="font-normal text-body">, {formatBDT(x.waiting)} more waits for approval</span>}</p>
  </li>)}</ul>;
}

interface Made { made: { amount: string }[]; failed: { id: string; category: string; message: string }[] }
/** Makes this month's due Expenses from the templates. Pressing it twice makes nothing twice. */
export function GenerateDue({ due, onDone }: { due: RecurringExpenseDTO[]; onDone: () => Promise<void> }) {
  const { notify } = useAdmin(); const [busy, setBusy] = useState(false); const [failed, setFailed] = useState<Made['failed']>([]);
  if (!due.length && !failed.length) return null;
  return <div className="panel mb-4 grid gap-2" role="status">
    {due.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3"><p>{due.length} recurring {due.length === 1 ? 'expense is' : 'expenses are'} due this month: {due.map((x) => x.category).join(', ')}.</p>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={async () => { setBusy(true); try { const r = await api<Made>('/admin/expenses/recurring/generate', 'POST'); setFailed(r.failed); notify(r.made.length ? `${r.made.length} ${r.made.length === 1 ? 'expense' : 'expenses'} added` : 'No expense was added'); await onDone(); } catch (e) { notify((e as Error).message); } finally { setBusy(false); } }}>Generate due expenses for this month</button></div>}
    {failed.length > 0 && <div role="alert" className="text-ink"><p className="font-semibold">Not added:</p><ul>{failed.map((x) => <li key={x.id}>{x.category}: {x.message}</li>)}</ul></div>}
  </div>;
}

function RecurringDialog({ cur, categories, couriers, onClose, onSaved }: { cur: RecurringExpenseDTO | 'new' | null; categories: string[]; couriers: string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const x = cur && cur !== 'new' ? cur : null;
  return <Dialog open={!!cur} onClose={onClose} title={x ? 'Edit recurring expense' : 'Add recurring expense'}><RecurringForm key={x?.id ?? 'new'} x={x} categories={categories} couriers={couriers} onClose={onClose} onSaved={onSaved} /></Dialog>;
}
function RecurringForm({ x, categories, couriers, onClose, onSaved }: { x: RecurringExpenseDTO | null; categories: string[]; couriers: string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const { user, notify } = useAdmin(); const [method, setMethod] = useState(x?.paymentMethod ?? ''); const same = !!x && method === (x.paymentMethod ?? '');
  const taken = (c: string) => couriers.some((k) => k.toLowerCase() === c.toLowerCase());
  const list = [...categories.filter((c) => !taken(c) || c === x?.category), ...(x && !categories.includes(x.category) ? [x.category] : [])];
  return <Form submit={x ? 'Save' : 'Add recurring expense'} onSubmit={async (v, f) => {
    await api(x ? `/admin/expenses/recurring/${x.id}` : '/admin/expenses/recurring', x ? 'PUT' : 'POST', { ...v, isActive: x ? (f.elements.namedItem('isActive') as HTMLInputElement).checked : true }); onClose(); notify('Recurring expense saved'); await onSaved();
  }}>
    <Field name="category" label="Category" as="select" defaultValue={x?.category ?? ''}><option value="" disabled>Choose a category</option>{list.map((c) => <option key={c}>{c}</option>)}</Field>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="defaultAmount" label="Amount, BDT" {...money} defaultValue={x?.defaultAmount} />
      <Field name="dayOfMonth" label="Day of the month" type="number" min={1} max={31} defaultValue={x?.dayOfMonth ?? 1} hint="In a shorter month, its last day." />
      <PaidWithField value={method} onChange={setMethod} required={!x} />
      <WalletField method={same ? undefined : method} initial={same ? x.account?.id : null} current={x?.account} optional />
    </div>
    <Field name="paidBy" label="Paid by" maxLength={120} defaultValue={x?.paidBy ?? user.name} />
    <Field name="note" label="Note" optional maxLength={500} defaultValue={x?.note ?? ''} />
    {x && <label className="flex items-center gap-2"><input type="checkbox" name="isActive" className="check" defaultChecked={x.isActive} />Active</label>}
  </Form>;
}

function Recurring({ categories, couriers }: { categories: string[]; couriers: string[] }) {
  const { notify } = useAdmin(); const r = useData<RecurringExpenseDTO[]>('/admin/expenses/recurring'); const [cur, setCur] = useState<RecurringExpenseDTO | 'new' | null>(null); const [gone, setGone] = useState<RecurringExpenseDTO | null>(null);
  const state = (x: RecurringExpenseDTO) => (!x.isActive ? ['Inactive', 'muted'] : x.made ? ['Added this month', 'ok'] : x.due ? ['Due', 'warn'] : ['Not due yet', 'info']) as [string, 'muted' | 'ok' | 'warn' | 'info'];
  return <section className="mb-8"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="sec-h">Recurring expenses</h2><button type="button" className="btn btn-sm mb-3" onClick={() => setCur('new')}><Plus size={16} aria-hidden />Add recurring expense</button></div>
    <GenerateDue due={r.data?.filter((x) => x.due) ?? []} onDone={r.reload} />
    <State {...r}>{r.data && <Table heads={['Category', 'Amount', 'Date this month', 'Paid with', 'Paid by', 'Status', '']} empty="Nothing recurring yet. Add rent, salaries and other costs that come every month.">{r.data.map((x) => <tr key={x.id}>
      <td>{x.category}{x.note && <span className="block max-w-[40ch] text-sm">{x.note}</span>}</td><td className="font-semibold whitespace-nowrap text-ink">{formatBDT(x.defaultAmount)}</td><td className="whitespace-nowrap">{day(x.dueOn)}<span className="block text-sm">Every {ordinal(x.dayOfMonth)}</span></td>
      <td>{x.paymentMethod ? METHOD_LABEL[x.paymentMethod] : '—'}{x.account && <span className="block text-sm">{x.account.name}</span>}</td><td>{x.paidBy}</td><td><Badge value={state(x)[0]} tone={state(x)[1]} /></td>
      <td><span className="acts"><Act onClick={() => setCur(x)}>Edit</Act><Act danger onClick={() => setGone(x)}>Delete</Act></span></td></tr>)}</Table>}</State>
    <RecurringDialog cur={cur} categories={categories} couriers={couriers} onClose={() => setCur(null)} onSaved={r.reload} />
    <Dialog open={!!gone} onClose={() => setGone(null)} title="Delete recurring expense">{gone && <Form submit="Delete" onSubmit={async () => { await api(`/admin/expenses/recurring/${gone.id}`, 'DELETE'); setGone(null); notify('Recurring expense deleted'); await r.reload(); }}><p>Stop {gone.category} of {formatBDT(gone.defaultAmount)}? One that has already made expenses cannot be deleted: edit it and turn Active off.</p></Form>}</Dialog></section>;
}

function Budgets({ categories }: { categories: string[] }) {
  const { notify } = useAdmin(); const [month, setMonth] = useState(todayIso().slice(0, 7)); const r = useData<BudgetMonthDTO>(/^\d{4}-\d{2}$/.test(month) ? `/admin/expenses/budgets?month=${month}` : null); const [open, setOpen] = useState(false); const d = r.data;
  const limit = (c: string) => d?.rows.find((x) => x.category === c)?.limit ?? ''; const names = [...new Set([...categories, ...(d?.rows ?? []).filter((x) => x.limit !== null).map((x) => x.category)])];
  return <section className="mb-8"><h2 className="sec-h">Budgets</h2>
    <div className="mb-3 flex flex-wrap items-end gap-3"><div className="w-48"><label htmlFor="budget-month" className="label">Month</label><input id="budget-month" type="month" className="field" required value={month} onChange={(e) => setMonth(e.target.value)} /></div><button type="button" className="btn btn-outline" disabled={!d} onClick={() => setOpen(true)}>Set budgets</button></div>
    <State {...r}>{d && <div className="panel max-w-3xl">{d.rows.some((x) => x.limit !== null) ? <BudgetBars rows={d.rows} /> : <p>No budget is set for {monthName(d.month)}.</p>}</div>}</State>
    <Dialog open={open} onClose={() => setOpen(false)} title={`Budgets for ${d ? monthName(d.month) : ''}`}>{d && <Form submit="Save budgets" onSubmit={async (v) => {
      await api('/admin/expenses/budgets', 'PUT', { month: d.month, items: names.flatMap((category, i) => (v[`limit${i}`] ? [{ category, limitAmount: v[`limit${i}`] }] : [])) }); setOpen(false); notify('Budgets saved'); await r.reload();
    }}><p>Leave a category empty for no limit. The dashboard warns at {BUDGET_WARN_PERCENT}% and when a limit is passed.</p><div className="grid gap-4 sm:grid-cols-2">{names.map((c, i) => <Field key={c} name={`limit${i}`} label={`${c}, BDT`} optional {...money} defaultValue={limit(c)} />)}</div></Form>}</Dialog></section>;
}

function Rules() {
  const { notify } = useAdmin(); const r = useData<{ approvalThreshold: string | null; courierCategories: string[] }>('/admin/expenses/policy');
  return <section className="mb-8"><h2 className="sec-h">Approval and courier rules</h2><State {...r}>{r.data && <div className="panel max-w-3xl"><Form key={JSON.stringify(r.data)} submit="Save rules" onSubmit={async (v) => {
    await api('/admin/expenses/policy', 'PUT', { approvalThreshold: v.approvalThreshold ?? null, courierCategories: (v.courierCategories ?? '').split('\n').map((x) => x.trim()).filter(Boolean) }); notify('Rules saved'); await r.reload();
  }}>
    <Field name="approvalThreshold" label="Ask for approval above, BDT" optional {...money} defaultValue={r.data.approvalThreshold ?? ''} hint="A larger expense waits and touches no wallet or report until it is approved. Leave empty for no limit." />
    <ChoiceChips name="courierCategories" label="Courier categories" initial={r.data.courierCategories} maxLength={60} limit={30} hint="Net profit already takes Pathao’s fees from its payouts, so new expenses in these categories are refused." />
  </Form></div>}</State></section>;
}

function Months() {
  const { notify } = useAdmin(); const r = useData<ExpenseMonthDTO[]>('/admin/expenses/months'); const [close, setClose] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const set = async (month: string, isOpen: boolean, note?: string) => { await api('/admin/expenses/months', 'POST', { month, open: isOpen, note }); notify(`${monthName(month)} ${isOpen ? 'reopened' : 'closed'}`); await r.reload(); };
  return <section><h2 className="sec-h">Month closing</h2><p className="mb-3">Expenses can be added, changed or deleted only in an open month. A month closes by itself when the next one starts, unless you reopen it.</p>
    <State {...r}>{r.data && <div className="max-w-4xl"><Table heads={['Month', 'State', 'Last changed', 'Reason', '']} empty="No months yet.">{r.data.map((x) => <tr key={x.month}>
      <td className="font-semibold text-ink">{monthName(x.month)}</td><td><Badge value={x.open ? 'Open' : 'Closed'} tone={x.open ? 'ok' : 'muted'} /></td><td>{x.changedAt ? <>{date(x.changedAt)}<span className="block text-sm">{x.changedBy ?? '—'}</span></> : '—'}</td><td className="max-w-[40ch]">{x.reason ?? '—'}</td>
      <td>{x.open ? <Act onClick={() => setClose(x.month)}>Close</Act> : <Act danger onClick={() => setOpen(x.month)}>Reopen</Act>}</td></tr>)}</Table></div>}</State>
    <Dialog open={!!close} onClose={() => setClose(null)} title="Close month">{close && <Form submit="Close month" onSubmit={async (v) => { await set(close, false, v.note); setClose(null); }}><p>Close {monthName(close)}? Nobody can add, change or delete its expenses until it is reopened.</p><Field name="note" label="Note" optional maxLength={500} /></Form>}</Dialog>
    <ReasonDialog open={!!open} title="Reopen month" submit="Reopen month" onClose={() => setOpen(null)} onSubmit={(note) => set(open!, true, note)}>{open && <p>{monthName(open)} takes expense changes again until somebody closes it. Reports for it may change.</p>}</ReasonDialog></section>;
}

export function ExpenseSetup() {
  const { can } = useAdmin(); const manage = can(P.EXPENSE_MANAGE); const c = useData<string[]>(manage ? '/admin/expenses/categories' : null);
  const rules = useData<{ approvalThreshold: string | null; courierCategories: string[] }>(manage ? '/admin/expenses/policy' : null);
  if (!manage && !can(P.SETTINGS_EDIT)) return <Denied title="Expense setup" what="change how expenses work" />;
  return <><Head title="Expense setup" />{manage && <State {...c}>{c.data && <><Recurring categories={c.data} couriers={rules.data?.courierCategories ?? []} /><Budgets categories={c.data} /><Rules /></>}</State>}<Months /></>;
}
