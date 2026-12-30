'use client';
import { ACCOUNT_CATEGORIES, ACCOUNT_TYPE_LABELS, ACCOUNT_TYPES, MONEY_METHODS, PERMISSIONS as P, type AccountType } from '@roopelle/shared/enums';
import type { AccountLineDTO, AccountOptionDTO, AccountsOverviewDTO, AccountTransferDTO, CashbookDTO, CashClosingDTO, FinancialAccountDTO, MoneyPage, Paginated, UnplacedDTO } from '@roopelle/shared';
import { formatBDT, fromMinor, toMinor } from '@roopelle/shared/money';
import { ArrowLeftRight, Download, Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied, download } from './supplier-payments';
import { A, Act, Badge, date, day, Dialog, Find, Head, label, Pager, Pick, State, SyncInput, Table, useData, useListState } from './ui';

export const METHOD_LABEL: Record<string, string> = { BKASH: 'bKash', NAGAD: 'Nagad', BANK: 'Bank', CASH: 'Cash' };
export const todayIso = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
const minorOf = (v: string) => { try { return toMinor(v); } catch { return 0; } };

/** A row of figures. `tone` colours one that needs a look; `hint` says what is in it. */
export interface Figure { label: string; value: string; hint?: React.ReactNode; href?: string; tone?: 'bad' }
export function Figures({ items, cols = 'sm:grid-cols-3' }: { items: Figure[]; cols?: string }) {
  return <dl className={`mb-6 grid gap-3 ${cols}`}>{items.map((x) => <div key={x.label} className="panel"><dt className="text-sm">{x.href ? <A href={x.href}>{x.label}</A> : x.label}</dt><dd className={`mt-1 text-2xl font-semibold tabular-nums ${x.tone === 'bad' ? 'text-brand-dark' : 'text-ink'}`}>{x.value}</dd>{x.hint && <dd className="mt-1 text-sm">{x.hint}</dd>}</div>)}</dl>;
}

export function ExportButton({ url, name, disabled, label: text = 'Export CSV' }: { url: string; name: string; disabled?: boolean; label?: string }) {
  const { notify } = useAdmin(); const [busy, setBusy] = useState(false);
  return <button type="button" className="btn btn-outline btn-sm" disabled={busy || disabled} onClick={async () => { setBusy(true); try { await download(`/api/v1${url}`, name); } catch (e) { notify((e as Error).message); } finally { setBusy(false); } }}><Download size={16} aria-hidden />{text}</button>;
}

/** Active wallets by name. Null while loading or when the Role may not see them. */
export const useWallets = (enabled = true) => useData<AccountOptionDTO[]>(enabled ? '/admin/accounts/options' : null).data;

/** Which wallet the money goes to or comes from. It follows the default wallet of `method` until somebody picks another; hidden while no wallet is set up. */
export function WalletField({ method, label: text = 'Wallet', hint, name = 'accountId', initial, current, optional }: { method?: string; label?: string; hint?: string; name?: string; initial?: string | null; /** The wallet the record is in, offered even when it is no longer active. */ current?: { id: string; name: string } | null; /** May be left empty: the money then goes to the method's default wallet, or to none. */ optional?: boolean }) {
  const wallets = useWallets(); const [picked, setPicked] = useState<string | null>(initial || null);
  useEffect(() => { setPicked(initial || null); }, [method, initial]);
  if (!wallets?.length) return null;
  const list = current && !wallets.some((w) => w.id === current.id) ? [...wallets, current] : wallets;
  const value = picked ?? wallets.find((w) => w.defaultForMethod === method)?.id ?? '';
  return <Field name={name} label={text} as="select" hint={hint} optional={optional} value={value} onChange={(e) => setPicked(e.target.value)}><option value="" disabled={!optional}>{optional ? 'Not chosen' : 'Choose a wallet'}</option>{list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Field>;
}
export const MethodField = ({ value, onChange, label: text = 'Paid by', methods = MONEY_METHODS }: { value: string; onChange: (m: string) => void; label?: string; methods?: readonly string[] }) => <Field name="method" label={text} as="select" value={value} onChange={(e) => onChange(e.target.value)}>{methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Field>;

/** Filters kept in the URL: a search box, pickers and a pair of days. */
export function FilterBar({ find, picks = [], days = true, from, to }: { find?: string; picks?: [key: string, label: string, options: [string, string][], all?: string][]; days?: boolean; from?: string; to?: string }) {
  const s = useListState();
  return <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries([...(find ? ['q'] : []), ...picks.map((p) => p[0]), ...(days ? ['from', 'to'] : [])].map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
    {find && <Find id="fb-q" name="q" value={s.q} placeholder={find} />}
    {picks.map(([k, l, options, all]) => <Pick key={k} id={`fb-${k}`} label={l} on={!!s.get(k)}><select id={`fb-${k}`} name={k} key={s.get(k)} defaultValue={s.get(k)}><option value="">{all ?? 'All'}</option>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Pick>)}
    {days && <><Pick id="fb-from" label="From" on={!!s.get('from')}><SyncInput id="fb-from" name="from" type="date" value={s.get('from') || from || ''} /></Pick><Pick id="fb-to" label="To" on={!!s.get('to')}><SyncInput id="fb-to" name="to" type="date" value={s.get('to') || to || ''} /></Pick></>}
    <button className="btn">Filter</button></form>;
}
export const walletPick = (w: AccountOptionDTO[] | null): [string, string, [string, string][]] => ['accountId', 'Wallet', (w ?? []).map((x) => [x.id, x.name])];
export const methodPick: [string, string, [string, string][]] = ['method', 'Method', MONEY_METHODS.map((m) => [m, METHOD_LABEL[m]])];

/** The status tabs of a money list, kept in the URL as `status`; `first` is the one shown without it. */
export function StatusTabs({ tabs, first, counts }: { tabs: [value: string, label: string][]; first: string; counts?: Record<string, number> }) {
  const s = useListState(); const on = s.status || first;
  return <div role="group" aria-label="Status" className="no-print mb-4 flex flex-wrap gap-2">{tabs.map(([v, l]) => <button key={v} type="button" aria-pressed={on === v} className={`btn btn-sm ${on === v ? '' : 'btn-outline'}`} onClick={() => s.set({ status: v === first ? '' : v })}>{l}{counts && v !== 'ALL' ? ` (${counts[v] ?? 0})` : ''}</button>)}</div>;
}

/** Asks for the reason every reversal, cancellation or reopening needs. */
export function ReasonDialog({ open, title, submit, children, onClose, onSubmit, name = 'note' }: { open: boolean; title: string; submit: string; children: React.ReactNode; onClose: () => void; onSubmit: (note: string) => Promise<void>; name?: string }) {
  return <Dialog open={open} onClose={onClose} title={title}><Form submit={submit} onSubmit={async (v) => { await onSubmit(v[name]); onClose(); }}>{children}<Field name={name} label="Why?" as="textarea" maxLength={500} /></Form></Dialog>;
}

/* ---------- Overview ---------- */

export function AccountsOverview() {
  const { can } = useAdmin(); const allowed = can(P.ACCOUNT_VIEW); const r = useData<AccountsOverviewDTO>(allowed ? '/admin/accounts/overview' : null); const d = r.data;
  if (!allowed) return <Denied title="Accounts overview" what="see the accounts overview" />;
  const items: Figure[] = d ? [
    { label: 'In all wallets', value: formatBDT(d.walletTotal), href: '/accounts/wallets', hint: `${d.wallets.length} active ${d.wallets.length === 1 ? 'wallet' : 'wallets'}` },
    ...(d.receivables ? [{ label: 'To receive', value: formatBDT(d.receivables.total), href: '/receivable-report', hint: <>Delivery partners {formatBDT(d.receivables.partners)}, Pathao {formatBDT(d.receivables.pathao)}{d.receivables.pathaoUnknown > 0 && <span className="block">{d.receivables.pathaoUnknown} Pathao {d.receivables.pathaoUnknown === 1 ? 'order has' : 'orders have'} no known payout yet and {d.receivables.pathaoUnknown === 1 ? 'is' : 'are'} not counted.</span>}</> }] : []),
    ...(d.payables ? [{ label: 'To pay suppliers', value: formatBDT(d.payables.toPay), href: '/payable-report', hint: `${d.payables.suppliers} ${d.payables.suppliers === 1 ? 'supplier' : 'suppliers'}${d.payables.advance === '0.00' ? '' : `, ${formatBDT(d.payables.advance)} paid ahead`}` }] : []),
    { label: 'Advances to verify', value: String(d.pendingAdvances.count), href: can(P.ADVANCE_VERIFY) ? '/advances' : undefined, hint: formatBDT(d.pendingAdvances.amount) },
    { label: 'Refunds to pay', value: String(d.pendingRefunds.count), href: can(P.ORDER_REFUND) ? '/refunds?status=PENDING' : undefined, hint: formatBDT(d.pendingRefunds.amount) },
    ...(d.expenses ? [{ label: 'Expenses this month', value: formatBDT(d.expenses.spent), href: '/expense-report', tone: d.expenses.overBudget.length ? 'bad' as const : undefined, hint: d.expenses.overBudget.length ? `Over budget: ${d.expenses.overBudget.join(', ')}` : d.expenses.budget ? `of ${formatBDT(d.expenses.budget)} budget` : undefined }] : []),
    ...(d.unplaced ? [{ label: 'Not in any wallet', value: String(d.unplaced), href: '/accounts/unplaced', tone: 'bad' as const, hint: d.unplaced === 1 ? 'record of money that no wallet shows' : 'records of money that no wallet shows' }] : []),
    ...(d.profit ? [{ label: 'Net profit this month', value: formatBDT(d.profit.netProfit), href: '/net-profit', tone: d.profit.netProfit.startsWith('-') ? 'bad' as const : undefined, hint: d.profit.margin === null ? 'Nothing sold yet this month' : `${d.profit.margin}% of ${formatBDT(d.profit.netSale)} net sale` }] : []),
  ] : [];
  return <><Head title="Accounts overview"><Link href="/accounts/cashbook" className="btn btn-outline btn-sm">Cashbook</Link></Head>
    <State {...r}>{d && <>
      {!d.wallets.length && <p role="status" className="panel mb-4">No wallet is set up yet, so money is recorded but not placed anywhere. {can(P.ACCOUNT_MANAGE) && <A href="/accounts/wallets">Add your cash, bank and bKash wallets</A>}</p>}
      <Figures items={items} cols="sm:grid-cols-2 xl:grid-cols-4" />
      <h2 className="sec-h">Wallets</h2>
      <WalletCards wallets={d.wallets} />
    </>}</State></>;
}

const WalletCards = ({ wallets }: { wallets: FinancialAccountDTO[] }) => <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{wallets.map((w) => <li key={w.id} className="panel"><A href={`/accounts/wallets/${w.id}`}>{w.name}</A><span className="block text-sm">{[ACCOUNT_TYPE_LABELS[w.type], w.provider, w.accountNumber].filter(Boolean).join(' · ')}</span><b className={`mt-2 block text-xl tabular-nums ${w.balance.startsWith('-') ? 'text-brand-dark' : 'text-ink'}`}>{formatBDT(w.balance)}</b></li>)}</ul>;

/** Money on record that no wallet shows, because nobody chose one and its method had no default. */
export function Unplaced() {
  const { can, notify } = useAdmin(); const allowed = can(P.ACCOUNT_VIEW); const manage = can(P.ACCOUNT_MANAGE); const s = useListState(); const r = useData<MoneyPage<UnplacedDTO>>(allowed ? `/admin/accounts/unplaced?page=${s.page}` : null); const [cur, setCur] = useState<UnplacedDTO | null>(null);
  if (!allowed) return <Denied title="Not in any wallet" what="see wallets" />;
  return <><Head title="Not in any wallet"><Link href="/accounts" className="btn btn-outline btn-sm">Overview</Link></Head>
    <p className="mb-4 max-w-[80ch]">These records count in orders, ledgers and reports, but no wallet balance includes them. Put each one in the wallet its money really went through. To stop it happening, give every method a default wallet on the <A href="/accounts/wallets">Wallets</A> page.</p>
    <State {...r}>{r.data && <><Table heads={['Date', 'Record', 'Method', 'Money in', 'Money out', ...(manage ? [''] : [])]} empty="All money is in a wallet.">{r.data.items.map((x) => <tr key={x.type + x.id}>
      <td className="whitespace-nowrap">{date(x.at)}</td><td><A href={x.href}>{x.label}</A></td><td>{x.method ? METHOD_LABEL[x.method] : x.type === 'payment' ? 'Online payment' : '—'}</td>
      <td className="whitespace-nowrap text-ink tabular-nums">{x.direction === 'IN' ? formatBDT(x.amount) : ''}</td><td className="whitespace-nowrap text-ink tabular-nums">{x.direction === 'OUT' ? formatBDT(x.amount) : ''}</td>
      {manage && <td><Act onClick={() => setCur(x)}>Put in a wallet</Act></td>}</tr>)}</Table><Pager page={r.data.page} totalPages={r.data.totalPages} total={r.data.total} /></>}</State>
    <Dialog open={!!cur} onClose={() => setCur(null)} title="Put in a wallet">{cur && <Form submit="Put in wallet" onSubmit={async (v) => { await api('/admin/accounts/unplaced/place', 'POST', { type: cur.type, id: cur.id, accountId: v.accountId }); setCur(null); notify('Placed in the wallet'); await r.reload(); }}>
      <p>{cur.label}, {formatBDT(cur.amount)} {cur.direction === 'IN' ? 'in' : 'out'}. It is entered on {day(cur.at)}, the day the money moved, so that day must still be open in the wallet.</p><WalletField method={cur.method ?? undefined} /></Form>}</Dialog></>;
}

/* ---------- Wallets ---------- */

function WalletDialog({ cur, onClose, onSaved }: { cur: FinancialAccountDTO | 'new' | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { notify } = useAdmin(); const x = cur && cur !== 'new' ? cur : null;
  return <Dialog open={!!cur} onClose={onClose} title={x ? `Edit ${x.name}` : 'Add wallet'}><Form submit={x ? 'Save wallet' : 'Add wallet'} onSubmit={async (v, f) => {
    const body = { ...v, isActive: x ? (f.elements.namedItem('isActive') as HTMLInputElement).checked : true, ...(x?.locked ? { openingBalance: x.openingBalance, openingDate: x.openingDate } : {}) };
    await api(x ? `/admin/accounts/wallets/${x.id}` : '/admin/accounts/wallets', x ? 'PUT' : 'POST', body); onClose(); notify(x ? 'Wallet saved' : 'Wallet added'); await onSaved();
  }}>
    <Field name="name" label="Name" maxLength={80} defaultValue={x?.name} placeholder="Main Cash" />
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="type" label="Type" as="select" defaultValue={x?.type ?? 'CASH'}>{ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>)}</Field>
      <Field name="defaultForMethod" label="Default for" as="select" optional defaultValue={x?.defaultForMethod ?? ''} hint="Picked for you when money comes or goes this way."><option value="">No method</option>{MONEY_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Field>
      <Field name="provider" label="Provider" optional maxLength={80} defaultValue={x?.provider ?? ''} placeholder="City Bank, bKash" />
      <Field name="accountNumber" label="Account number" optional maxLength={60} defaultValue={x?.accountNumber ?? ''} autoComplete="off" />
      {x?.locked ? <p className="text-sm sm:col-span-2">Opened on {day(x.openingDate)} with {formatBDT(x.openingBalance)}. Money has moved since, so correct it with an opening adjustment.</p> : <>
        <Field name="openingBalance" label="Opening balance, ৳" inputMode="decimal" defaultValue={x?.openingBalance ?? '0'} hint="What it held at the start of the opening date." />
        <Field name="openingDate" label="Opening date" type="date" max={todayIso()} defaultValue={x?.openingDate ?? todayIso()} hint="Money moved before this day is not added to the wallet." /></>}
    </div>
    {x && <label className="flex items-center gap-2"><input type="checkbox" name="isActive" className="check" defaultChecked={x.isActive} />Active</label>}
  </Form></Dialog>;
}

function TransferDialog({ wallets, open, onClose, onSaved }: { wallets: FinancialAccountDTO[]; open: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { notify } = useAdmin(); const [from, setFrom] = useState(''); const [sum, setSum] = useState({ amount: '', fee: '' });
  const held = wallets.find((w) => w.id === from); const left = held ? minorOf(held.balance) - minorOf(sum.amount) - minorOf(sum.fee) : 0;
  const options = (skip?: string) => <><option value="" disabled>Choose a wallet</option>{wallets.filter((w) => w.isActive && w.id !== skip).map((w) => <option key={w.id} value={w.id}>{w.name} · {formatBDT(w.balance)}</option>)}</>;
  const close = () => { setFrom(''); setSum({ amount: '', fee: '' }); onClose(); };
  return <Dialog open={open} onClose={close} title="Transfer between wallets"><Form submit="Transfer" onSubmit={async (v) => { await api('/admin/accounts/transfers', 'POST', v); close(); notify('Transfer recorded'); await onSaved(); }}>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="fromAccountId" label="From" as="select" value={from} onChange={(e) => setFrom(e.target.value)}>{options()}</Field>
      <Field name="toAccountId" label="To" as="select" defaultValue="" key={from}>{options(from)}</Field>
      <Field name="amount" label="Amount that arrives, ৳" inputMode="decimal" placeholder="0.00" onChange={(e) => { const amount = e.target.value; setSum((s) => ({ ...s, amount })); }} />
      <Field name="fee" label="Fee, ৳" optional inputMode="decimal" placeholder="0.00" hint="Taken from the sending wallet on top." onChange={(e) => { const fee = e.target.value; setSum((s) => ({ ...s, fee })); }} />
      <Field name="transferredAt" label="Date" type="date" max={todayIso()} defaultValue={todayIso()} />
      <Field name="reference" label="Reference" optional maxLength={120} autoComplete="off" />
    </div>
    <Field name="note" label="Note" optional maxLength={500} />
    {held && left < 0 && <p role="status" className="rounded-xl border border-brand bg-soft p-3 text-ink">This leaves {held.name} at {formatBDT(fromMinor(left))}. Check that every receipt is entered.</p>}
  </Form></Dialog>;
}

export function Wallets() {
  const { can, notify } = useAdmin(); const allowed = can(P.ACCOUNT_VIEW); const manage = can(P.ACCOUNT_MANAGE); const s = useListState();
  const r = useData<FinancialAccountDTO[]>(allowed ? '/admin/accounts/wallets' : null); const moves = useData<Paginated<AccountTransferDTO>>(allowed ? `/admin/accounts/transfers?page=${s.page}&perPage=25` : null);
  const [cur, setCur] = useState<FinancialAccountDTO | 'new' | null>(null); const [moving, setMoving] = useState(false); const [undo, setUndo] = useState<AccountTransferDTO | null>(null); const [fix, setFix] = useState<FinancialAccountDTO | null>(null); const [gone, setGone] = useState<FinancialAccountDTO | null>(null);
  if (!allowed) return <Denied title="Wallets" what="see wallets" />;
  const again = async () => { await Promise.all([r.reload(), moves.reload()]); };
  return <><Head title="Wallets">{manage && <><button type="button" className="btn btn-outline" disabled={(r.data?.filter((w) => w.isActive).length ?? 0) < 2} onClick={() => setMoving(true)}><ArrowLeftRight size={16} aria-hidden />Transfer</button><button type="button" className="btn" onClick={() => setCur('new')}><Plus size={16} aria-hidden />Add wallet</button></>}</Head>
    <State {...r}>{r.data && <Table heads={['Wallet', 'Type', 'Default for', 'Closed through', 'Balance', ...(manage ? [''] : [])]} empty="No wallets yet. Add your cash drawer, bank account and bKash with the balance each holds today.">{r.data.map((w) => <tr key={w.id}>
      <td><A href={`/accounts/wallets/${w.id}`}>{w.name}</A><span className="block text-sm">{[w.provider, w.accountNumber].filter(Boolean).join(' · ')}</span>{!w.isActive && <Badge value="Inactive" tone="muted" />}</td>
      <td>{ACCOUNT_TYPE_LABELS[w.type as AccountType]}</td><td>{w.defaultForMethod ? METHOD_LABEL[w.defaultForMethod] : '—'}</td><td className="whitespace-nowrap">{day(w.closedThrough)}</td>
      <td className={`font-semibold whitespace-nowrap tabular-nums ${w.balance.startsWith('-') ? 'text-brand-dark' : 'text-ink'}`}>{formatBDT(w.balance)}</td>
      {manage && <td><span className="acts"><Act onClick={() => setCur(w)}>Edit</Act>{w.locked ? w.isActive && <Act onClick={() => setFix(w)}>Adjust opening</Act> : <Act danger onClick={() => setGone(w)}>Delete</Act>}</span></td>}
    </tr>)}</Table>}</State>
    <h2 className="sec-h mt-8">Transfers</h2>
    <State {...moves}>{moves.data && <><Table heads={['Date', 'From', 'To', 'Amount', 'Fee', 'Reference', 'Entered by', ...(manage ? [''] : [])]} empty="No money has been moved between wallets.">{moves.data.items.map((x) => <tr key={x.id}>
      <td className="whitespace-nowrap">{date(x.transferredAt)}</td><td>{x.from.name}</td><td>{x.to.name}</td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.amount)}</td><td className="whitespace-nowrap tabular-nums">{x.fee === '0.00' ? '—' : formatBDT(x.fee)}</td>
      <td>{x.reference}{x.note && <span className="block text-sm">{x.note}</span>}{x.reversalOfId && <Badge value="Reversal" tone="info" />}{x.reversedById && <Badge value="Reversed" tone="muted" />}</td><td>{x.createdBy ?? '—'}</td>
      {manage && <td>{!x.reversalOfId && !x.reversedById && <Act danger onClick={() => setUndo(x)}>Reverse</Act>}</td>}
    </tr>)}</Table><Pager page={moves.data.page} totalPages={moves.data.totalPages} total={moves.data.total} /></>}</State>
    <WalletDialog cur={cur} onClose={() => setCur(null)} onSaved={again} />
    <TransferDialog wallets={r.data ?? []} open={moving} onClose={() => setMoving(false)} onSaved={again} />
    <ReasonDialog open={!!undo} title="Reverse transfer" submit="Reverse transfer" onClose={() => setUndo(null)} onSubmit={async (note) => { await api(`/admin/accounts/transfers/${undo!.id}/reverse`, 'POST', { note }); notify('Transfer reversed'); await again(); }}>
      {undo && <p>This moves {formatBDT(undo.amount)} back from {undo.to.name} to {undo.from.name}{undo.fee !== '0.00' && ` and cancels the ${formatBDT(undo.fee)} fee`}. Both transfers stay in the cashbook.</p>}</ReasonDialog>
    <Dialog open={!!fix} onClose={() => setFix(null)} title={`Adjust the opening balance of ${fix?.name ?? ''}`}><Form submit="Post adjustment" onSubmit={async (v) => { await api(`/admin/accounts/wallets/${fix!.id}/opening-adjustment`, 'POST', v); setFix(null); notify('Adjustment posted'); await again(); }}>
      <Field name="amount" label="Change, ৳" inputMode="decimal" placeholder="-50.00" hint="Above zero adds money, below zero takes it off. It is posted today as its own line." />
      <Field name="note" label="Why?" as="textarea" maxLength={500} /></Form></Dialog>
    <Dialog open={!!gone} onClose={() => setGone(null)} title="Delete wallet">{gone && <Form submit="Delete wallet" onSubmit={async () => { await api(`/admin/accounts/wallets/${gone.id}`, 'DELETE'); setGone(null); notify('Wallet deleted'); await again(); }}><p>Delete {gone.name}? No money has moved through it.</p></Form>}</Dialog></>;
}

/* ---------- Cashbook and statement ---------- */

function reference(x: AccountLineDTO) {
  const text = x.referenceNumber ?? '';
  if (x.referenceType === 'cash-receipt') return <A href={`/cash-receipts/${x.referenceId}/voucher`}>{text || 'Voucher'}</A>;
  if (x.referenceType === 'supplier-payment') return <A href={`/supplier-payments/${x.referenceId}/receipt`}>{text || 'Receipt'}</A>;
  if (/^RP-\d+$/.test(text)) return <A href={`/orders?q=${text}`}>{text}</A>;
  if (x.referenceType === 'pathao-invoice') return <A href={`/pathao-payouts?tab=history&q=${encodeURIComponent(text)}`}>{text}</A>;
  return text || '—';
}

function BookTable({ book: b, showWallet }: { book: CashbookDTO; showWallet: boolean }) {
  return <>
    <Figures cols="sm:grid-cols-2 xl:grid-cols-4" items={[{ label: `Opening, ${day(b.from)}`, value: formatBDT(b.opening), hint: b.opened !== '0.00' ? `plus ${formatBDT(b.opened)} from wallets that start in these days` : undefined }, { label: 'Money in', value: formatBDT(b.moneyIn) }, { label: 'Money out', value: formatBDT(b.moneyOut) }, { label: `Closing, ${day(b.to)}`, value: formatBDT(b.closing), tone: b.closing.startsWith('-') ? 'bad' : undefined }]} />
    <Table heads={['Date', ...(showWallet ? ['Wallet'] : []), 'Category', 'Reference', 'Money in', 'Money out', 'Balance', 'Entered by']} empty="No money moved in these days with these filters.">{b.items.map((x) => <tr key={x.id}>
      <td className="whitespace-nowrap">{x.kind === 'OPENING' ? day(x.occurredAt) : date(x.occurredAt)}</td>{showWallet && <td>{x.accountName}</td>}
      <td>{x.category ? label(x.category) : 'Opening balance'}{x.isReversal && <span className="block"><Badge value="Reversal" tone="info" /></span>}{x.reversed && <span className="block"><Badge value="Reversed" tone="muted" /></span>}</td>
      <td>{x.kind === 'ENTRY' && reference(x)}{x.note && x.kind === 'ENTRY' && <span className="block max-w-[42ch] text-sm">{x.note}</span>}</td>
      <td className="whitespace-nowrap text-ink tabular-nums">{x.direction === 'IN' ? formatBDT(x.amount) : ''}</td><td className="whitespace-nowrap text-ink tabular-nums">{x.direction === 'OUT' ? formatBDT(x.amount) : ''}</td>
      <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.balance)}</td><td>{x.createdBy ?? '—'}</td>
    </tr>)}</Table>
    <Pager page={b.page} totalPages={b.totalPages} total={b.total} /></>;
}
const categoryPick: [string, string, [string, string][]] = ['category', 'Category', ACCOUNT_CATEGORIES.map((c) => [c, label(c)])];
const wayPick: [string, string, [string, string][]] = ['direction', 'Direction', [['IN', 'Money in'], ['OUT', 'Money out']]];

/** One wallet: its lines with the running balance, filters and CSV. */
export function WalletStatement({ id }: { id: string }) {
  const { can } = useAdmin(); const allowed = can(P.ACCOUNT_VIEW); const s = useListState(); const r = useData<CashbookDTO & { wallet: FinancialAccountDTO }>(allowed ? `/admin/accounts/wallets/${id}/statement?${s.query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Wallet statement" what="see wallets" />;
  const query = new URLSearchParams(s.query); query.delete('page'); query.set('accountId', id);
  return <><Head title={d ? d.wallet.name : 'Wallet statement'}><Link href="/accounts/wallets" className="btn btn-outline btn-sm">All wallets</Link><ExportButton url={`/admin/accounts/cashbook/export.csv?${query}`} name={`statement-${d?.from}-to-${d?.to}.csv`} disabled={!d} /></Head>
    <FilterBar find="Reference or note" picks={[categoryPick, wayPick]} from={d?.from} to={d?.to} />
    <State {...r}>{d && <><p className="mb-4">{[ACCOUNT_TYPE_LABELS[d.wallet.type], d.wallet.provider, d.wallet.accountNumber].filter(Boolean).join(' · ')} · holds <b className="text-ink">{formatBDT(d.wallet.balance)}</b> now</p><BookTable book={d} showWallet={false} /></>}</State></>;
}

function CloseDayDialog({ wallets, open, onClose, onSaved }: { wallets: AccountOptionDTO[]; open: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { notify } = useAdmin(); const [at, setAt] = useState({ accountId: '', day: todayIso() }); const [counted, setCounted] = useState('');
  const e = useData<{ expectedBalance: string; closedThrough: string | null }>(open && at.accountId && at.day ? `/admin/accounts/closings/expected?${new URLSearchParams(at)}` : null);
  const diff = e.data && counted.trim() ? minorOf(counted) - toMinor(e.data.expectedBalance) : 0;
  const close = () => { setCounted(''); onClose(); };
  return <Dialog open={open} onClose={close} title="Close a day"><Form submit="Close the day" onSubmit={async (v, f) => { await api('/admin/accounts/closings', 'POST', { ...v, postDifference: !!(f.elements.namedItem('postDifference') as HTMLInputElement | null)?.checked }); close(); notify('Day closed'); await onSaved(); }}>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="accountId" label="Wallet" as="select" value={at.accountId} onChange={(x) => setAt({ ...at, accountId: x.target.value })}><option value="" disabled>Choose a wallet</option>{wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Field>
      <Field name="day" label="Day" type="date" max={todayIso()} value={at.day} onChange={(x) => setAt({ ...at, day: x.target.value })} />
    </div>
    {e.error && <p role="alert" className="text-brand">{e.error}</p>}
    {e.data && <p>The ledger says <b className="text-ink">{formatBDT(e.data.expectedBalance)}</b> at the end of that day.{e.data.closedThrough && ` Closed through ${day(e.data.closedThrough)}.`}</p>}
    <Field name="countedBalance" label="Counted, ৳" inputMode="decimal" placeholder="0.00" value={counted} onChange={(x) => setCounted(x.target.value)} />
    {diff !== 0 && <><p role="status" className="rounded-xl border border-brand bg-soft p-3 text-ink">{diff > 0 ? 'Over' : 'Short'} by <b>{formatBDT(fromMinor(Math.abs(diff)))}</b>.</p>
      <label className="flex items-start gap-2"><input type="checkbox" name="postDifference" className="check mt-1" /><span>Set the wallet to what was counted. The difference is posted as its own line.</span></label></>}
    <Field name="note" label="Note" optional={diff === 0} maxLength={500} hint={diff !== 0 ? 'Say what explains the difference.' : undefined} />
    <p className="text-sm">After closing, nothing can be entered in this wallet for that day or earlier until it is reopened.</p>
  </Form></Dialog>;
}

/** Every wallet's money in date order, and the daily count against it. */
export function Cashbook() {
  const { can, notify } = useAdmin(); const allowed = can(P.ACCOUNT_VIEW); const manage = can(P.ACCOUNT_MANAGE); const s = useListState(); const wallets = useWallets(allowed);
  const [closingPage, setClosingPage] = useState(1); const accountFilter = s.get('accountId');
  useEffect(() => { setClosingPage(1); }, [accountFilter]);
  const r = useData<CashbookDTO>(allowed ? `/admin/accounts/cashbook?${s.query}` : null); const c = useData<Paginated<CashClosingDTO>>(allowed ? `/admin/accounts/closings?page=${closingPage}&perPage=20${accountFilter ? `&accountId=${accountFilter}` : ''}` : null);
  const [closing, setClosing] = useState(false); const [undo, setUndo] = useState<CashClosingDTO | null>(null); const d = r.data;
  if (!allowed) return <Denied title="Cashbook" what="see the cashbook" />;
  const query = new URLSearchParams(s.query); query.delete('page'); const again = async () => { await Promise.all([r.reload(), c.reload()]); };
  return <><Head title="Cashbook"><ExportButton url={`/admin/accounts/cashbook/export.csv?${query}`} name={`cashbook-${d?.from}-to-${d?.to}.csv`} disabled={!d} />{manage && <button type="button" className="btn" disabled={!wallets?.length} onClick={() => setClosing(true)}>Close a day</button>}</Head>
    <FilterBar find="Reference, note or wallet" picks={[walletPick(wallets), categoryPick, wayPick]} from={d?.from} to={d?.to} />
    <State {...r}>{d && <BookTable book={d} showWallet />}</State>
    <h2 className="sec-h mt-8">Daily closings</h2>
    <State {...c}>{c.data && <><Table heads={['Day', 'Wallet', 'Ledger', 'Counted', 'Difference', 'Note', 'Closed by', ...(manage ? [''] : [])]} empty="No day has been closed yet.">{c.data.items.map((x) => <tr key={x.id}>
      <td className="whitespace-nowrap">{day(x.day)}</td><td>{x.accountName}</td><td className="whitespace-nowrap tabular-nums">{formatBDT(x.expectedBalance)}</td><td className="whitespace-nowrap tabular-nums">{formatBDT(x.countedBalance)}</td>
      <td className={`font-semibold whitespace-nowrap tabular-nums ${x.difference === '0.00' ? '' : 'text-brand-dark'}`}>{x.difference === '0.00' ? 'None' : formatBDT(x.difference)}{x.posted && <span className="block text-sm font-normal">Posted to the wallet</span>}</td>
      <td className="max-w-[36ch]">{x.note}{x.reopenedAt && <span className="block text-sm">Reopened by {x.reopenedBy} on {date(x.reopenedAt)}: {x.reopenReason}</span>}</td><td>{x.closedBy ?? '—'}<span className="block text-sm">{date(x.closedAt)}</span></td>
      {manage && <td>{x.reopenedAt ? <Badge value="Reopened" tone="muted" /> : <Act danger onClick={() => setUndo(x)}>Reopen</Act>}</td>}
    </tr>)}</Table>
    {c.data.totalPages > 1 && <div className="no-print mt-4 flex flex-wrap items-center justify-between gap-3"><p role="status">Page {c.data.page} of {c.data.totalPages}, {c.data.total.toLocaleString('en')} total</p><div className="flex gap-2"><button type="button" className="btn btn-outline btn-sm" disabled={c.data.page <= 1} onClick={() => setClosingPage((p) => Math.max(1, p - 1))}>Previous</button><button type="button" className="btn btn-outline btn-sm" disabled={c.data.page >= c.data.totalPages} onClick={() => setClosingPage((p) => Math.min(c.data!.totalPages, p + 1))}>Next</button></div></div>}</>}</State>
    <CloseDayDialog wallets={wallets ?? []} open={closing} onClose={() => setClosing(false)} onSaved={again} />
    <ReasonDialog open={!!undo} title="Reopen day" submit="Reopen day" onClose={() => setUndo(null)} onSubmit={async (note) => { await api(`/admin/accounts/closings/${undo!.id}/reopen`, 'POST', { note }); notify('Day reopened'); await again(); }}>
      {undo && <p>{undo.accountName} can take entries for {day(undo.day)} again.{undo.posted && ' The posted difference is cancelled.'} The closing stays in this list.</p>}</ReasonDialog></>;
}
