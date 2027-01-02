'use client';
import { PERMISSIONS as P, type AccountCategory, type AccountType } from '@roopelle/shared/enums';
import type { AccountsOverviewDTO, CashFlowDTO, FinancialAccountDTO, ProfitTrendDTO } from '@roopelle/shared';
import { formatBDT } from '@roopelle/shared/money';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Banknote, Book, Calendar, Check, CircleAlert, CreditCard, Landmark, Plus, Tablet, TrendingUp, Wallet, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { CloseDayDialog, METHOD_LABEL, TransferDialog } from './accounts';
import { BalanceChart, compact } from './charts';
import { Art, Bar, Card, CardHead, count, daySpan, Donut, Dot, fullDay, GlowCard, GlowLink, GlowTile, GlowTitle, IconBox, longDay, More, PageHead, Pill, plural, RoundSelect, Section, shortDay, Split, Tile } from './kit';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { A, label, State, useData } from './ui';

const TYPE: Record<AccountType, [LucideIcon, React.ComponentProps<typeof Art>['name']]> = { CASH: [Banknote, 'cash'], BANK: [Landmark, 'bank'], MFS: [Tablet, 'phone'], GATEWAY: [CreditCard, 'cash'] };
/** Several of one kind, under the cash flow chart. */
const KINDS: Record<AccountCategory, string> = { ADVANCE: 'Advances', CASH_RECEIPT: 'Cash receipts', PATHAO_PAYOUT: 'Pathao payouts', ONLINE_PAYMENT: 'Online payments', SUPPLIER_PAYMENT: 'Supplier payments', EXPENSE: 'Expenses', REFUND: 'Refunds', TRANSFER_IN: 'Transfers in', TRANSFER_OUT: 'Transfers out', TRANSFER_FEE: 'Transfer fees', GATEWAY_FEE: 'Gateway fees', OPENING_ADJUSTMENT: 'Opening adjustments', CASH_DIFFERENCE: 'Cash differences' };
const RAMP = ['#bf1740', '#7a1230', '#e07090', '#f2b3c2', '#8b7e82'];
const bad = (v: string) => (v.startsWith('-') ? 'text-brand-dark' : 'text-ink');
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' });
/** "Bank, City Bank ending 1412": enough to tell wallets apart without showing a whole account number. */
const walletName = (w: FinancialAccountDTO) => { const last = w.accountNumber?.replace(/\s/g, '').slice(-4); const more = [w.provider && w.provider.toLowerCase() !== w.name.toLowerCase() ? w.provider : '', last ? `ending ${last}` : ''].filter(Boolean).join(' '); return more ? `${w.name}, ${more}` : w.name; };

function WalletCard({ w }: { w: FinancialAccountDTO }) {
  const [icon, art] = TYPE[w.type];
  return <li className="relative isolate flex min-h-[142px] min-w-0 flex-col justify-between overflow-hidden rounded-(--radius-card) bg-white px-6 py-5 shadow-[0_0_0_1px_var(--color-line)] transition-shadow hover:shadow-[0_0_0_1px_var(--color-line),0_10px_28px_rgb(42_7_18/.08)]">
    <Art name={art} className="-right-2 -bottom-7 size-28 text-soft" />
    <div className="flex items-start justify-between gap-2"><IconBox icon={icon} />{w.defaultForMethod && <Pill className="mt-1.5 bg-soft text-brand-dark">Default for {w.defaultForMethod === 'CASH' || w.defaultForMethod === 'BANK' ? w.defaultForMethod.toLowerCase() : METHOD_LABEL[w.defaultForMethod]}</Pill>}</div>
    <div className="mt-2"><p className={`text-2xl leading-7 font-semibold tabular-nums [overflow-wrap:anywhere] ${bad(w.balance)}`}>{formatBDT(w.balance)}</p><h3 className="mt-1 truncate text-sm leading-5 font-normal text-body"><Link href={`/accounts/wallets/${w.id}`} className="after:absolute after:inset-0 after:rounded-(--radius-card) focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-4 focus-visible:after:outline-brand">{walletName(w)}</Link></h3></div></li>;
}
function Wallets({ d, flow }: { d: AccountsOverviewDTO; flow: CashFlowDTO | null }) {
  const sum = (v: string | undefined) => (v === undefined ? '…' : formatBDT(v)); const n = d.wallets.length;
  return <Section title="Wallets"><div className={`grid grid-cols-1 gap-4 ${n ? 'xl:grid-cols-[minmax(0,384fr)_minmax(0,748fr)]' : ''}`}>
    <GlowCard className="flex min-h-75 flex-col"><Art name="cash" className="-right-8 bottom-8 size-52 [stroke-width:13] text-white/8" /><GlowTitle icon={Wallet}>In all wallets</GlowTitle>
      <p className="mt-[22px] text-sm leading-5 text-white/90">Total balance</p><p className="mt-1 text-[32px] leading-10 font-semibold tabular-nums [overflow-wrap:anywhere]">{formatBDT(d.walletTotal)}</p><p className="mt-1.5 flex h-6 w-fit items-center rounded-full bg-white px-2.5 text-xs font-medium text-brand-dark">{plural(n, 'active wallet')}</p>
      <dl className="mt-auto grid grid-cols-3 gap-3 pt-5 max-[420px]:grid-cols-1">{[['Opening', flow && Number(flow.opened) ? (Number(flow.opening) + Number(flow.opened)).toFixed(2) : flow?.opening], ['Money in', flow?.moneyIn], ['Money out', flow?.moneyOut]].map(([l, v]) => <div key={l} className="flex min-h-18 min-w-0 flex-col justify-center rounded-xl bg-white/12 px-3"><dt className="text-xs leading-4 text-white/90">{l}</dt><dd className="mt-1.5 text-[13px] leading-4 font-semibold tabular-nums [overflow-wrap:anywhere]">{sum(v)}</dd></div>)}</dl></GlowCard>
    {n > 0 && <ul className={`stagger grid grid-cols-1 gap-4 ${n > 1 ? 'sm:grid-cols-2' : ''}`}>{d.wallets.map((w) => <WalletCard key={w.id} w={w} />)}</ul>}</div></Section>;
}

function NeedsAction({ d, onClose }: { d: AccountsOverviewDTO; onClose?: () => void }) {
  const { can } = useAdmin(); const r = d.receivables; const waiting = d.expenses?.waiting;
  const tiles: [string, number, string | undefined][] = [
    ['Advances to verify', d.pendingAdvances.count, can(P.ADVANCE_VERIFY) ? '/advances' : undefined], ['Refunds to pay', d.pendingRefunds.count, can(P.ORDER_REFUND) ? '/refunds?status=PENDING' : undefined],
    ...(waiting ? [['Expenses to approve', waiting.count, can(P.EXPENSE_MANAGE) ? '/expenses' : undefined] as [string, number, string | undefined]] : []), ['Not in any wallet', d.unplaced, '/accounts/unplaced'],
    ...(r ? [['Unpaid by Pathao', r.pathaoOrders, '/pathao-unpaid'], ['Payout problems', r.payoutIssues, '/pathao-payouts'], ['Partners overdue', r.overduePartners, '/receivable-report']] as [string, number, string][] : []),
  ];
  const open = tiles.filter(([, n]) => n > 0).length; const money = [d.pendingAdvances, d.pendingRefunds, waiting].reduce((s, x) => s + Number(x?.amount ?? 0), 0);
  return <Section title="Needs action" badge={open ? <Pill>{money ? `${formatBDT(money.toFixed(2))} waiting` : plural(open, 'queue')}</Pill> : <Pill tone="ok">No money waiting</Pill>}>
    <Card className="grid gap-6 xl:grid-cols-[296px_minmax(0,1fr)] xl:gap-0">
      <div className="flex flex-wrap items-start justify-between gap-4 xl:flex-col"><div className="flex items-start gap-3"><IconBox icon={open ? CircleAlert : Check} className={`size-10 rounded-xl ${open ? 'bg-soft text-brand' : 'bg-[#e3f5ec] text-ok'}`} size={20} /><div><h3 className="text-base leading-[22px] font-semibold">{open ? `${plural(open, 'queue')} ${open === 1 ? 'is' : 'are'} waiting` : 'No queues are waiting'}</h3><p className="text-xs leading-[18px]">{d.closings.last ? `Last day closed: ${fullDay(d.closings.last)}` : 'No day has been closed yet'}</p></div></div>
        {onClose && <button type="button" className="btn btn-outline min-h-10! border-line! px-4! text-sm" onClick={onClose}><Calendar size={16} aria-hidden />Close a day</button>}</div>
      <ul className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4 xl:border-l xl:border-line xl:pl-6">{tiles.map(([l, n, href]) => { const cls = `flex min-h-14 items-center justify-between gap-2 rounded-xl px-3.5 text-xs ${n ? 'bg-soft text-ink' : 'bg-page'}`; const body = <><span>{l}</span><b className={`text-base font-semibold tabular-nums ${n ? 'text-brand-dark' : 'text-ink'}`}>{count(n)}</b></>; return <li key={l}>{href ? <Link href={href} className={`${cls} transition-colors hover:text-brand`}>{body}</Link> : <span className={cls}>{body}</span>}</li>; })}
        <li><Link href="/accounts/cashbook" className="flex min-h-14 items-center justify-between gap-2 rounded-xl bg-tint px-3.5 text-xs hover:text-brand"><span>Days closed</span><b className="text-base font-semibold text-brand-dark tabular-nums">{count(d.closings.month)}</b></Link></li></ul>
    </Card></Section>;
}

function CashFlow({ d }: { d: AccountsOverviewDTO }) {
  const [wallet, setWallet] = useState(''); const r = useData<CashFlowDTO>(`/admin/accounts/cash-flow${wallet ? `?accountId=${wallet}` : ''}`); const f = r.data; const name = d.wallets.find((w) => w.id === wallet)?.name ?? 'All wallets';
  const kinds = f?.categories.slice(0, 3) ?? []; const rest = f ? f.categories.length - kinds.length : 0; const flow = (c: { moneyIn: string; moneyOut: string }) => [Number(c.moneyIn) ? `${formatBDT(c.moneyIn)} in` : '', Number(c.moneyOut) ? `${formatBDT(c.moneyOut)} out` : ''].filter(Boolean).join(', ');
  const received = !!f && Number(f.moneyIn) > 0; const rows = f ? f.latest.slice(0, received ? 4 : 3) : [];
  return <Section title="Cash flow"><Split>
    <Card className="pb-[19px]!"><CardHead title="Cash flow this month"><RoundSelect label="Wallet of the cash flow" className="w-34 truncate" value={wallet} onChange={(e) => setWallet(e.target.value)}><option value="">All wallets</option>{d.wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</RoundSelect></CardHead>
      <State {...r}>{f && <><div className="mt-3.5 flex flex-wrap items-baseline gap-x-3"><p className={`text-2xl leading-8 font-semibold tabular-nums ${bad(f.closing)}`}>{formatBDT(f.closing)}</p><p className="text-sm">closing balance on {longDay(f.to)}</p></div><BalanceChart key={wallet} days={f.days} />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 border-t border-line pt-3 text-sm"><ul className="flex flex-wrap gap-x-5 gap-y-1.5">{kinds.map((c, i) => <li key={c.category} className="flex items-center gap-2"><Dot color={RAMP[i]!} />{KINDS[c.category]}<b className="font-semibold text-ink tabular-nums">{flow(c)}</b></li>)}{!kinds.length && <li>No money has moved yet</li>}{rest > 0 && <li><Link href="/accounts/cashbook" className="font-semibold text-brand">{rest} more</Link></li>}</ul>{!received ? <p>No money in yet</p> : <p className="tabular-nums">{formatBDT(f.moneyIn)} in, {formatBDT(f.moneyOut)} out</p>}</div></>}</State></Card>
    <Card className="flex flex-col"><CardHead title="Latest entries"><More href={`/accounts/cashbook${wallet ? `?accountId=${wallet}` : ''}`}>Cashbook</More></CardHead>
      {!f ? <div aria-busy={!r.error} className="mt-4 text-sm">{r.error && 'The entries could not be loaded.'}</div> : <><ul className="mt-4 divide-y divide-line">{rows.map((l) => { const out = l.direction === 'OUT'; return <Entry key={l.id} icon={out ? ArrowUpRight : ArrowDownLeft} tone={out ? 'bg-soft text-brand' : 'bg-[#e3f5ec] text-ok'} title={`${l.category ? label(l.category) : 'Entry'}${l.isReversal ? ' reversed' : ''}${l.referenceNumber ? `, ${l.referenceNumber}` : ''}`} sub={`${shortDay(l.occurredAt)}, ${time(l.occurredAt)}. ${l.accountName}`} amount={`${out ? '-' : ''}${formatBDT(l.amount)}`} note={`Balance ${formatBDT(l.balance)}`} />; })}
        {rows.length < 4 && <Entry icon={Wallet} tone="bg-page text-body" title="Opening balance" sub={`${shortDay(f.from)}. ${name}`} amount={formatBDT(f.opening)} note="Start of month" />}</ul>
        {!received && <div className="mt-auto rounded-xl bg-tint p-4"><p className="text-sm font-semibold text-ink">Nothing received this month</p><p className="mt-1 text-xs leading-[18px]">Cash receipts and Pathao payouts will show here.</p></div>}</>}</Card>
  </Split></Section>;
}
function Entry({ icon, tone, title, sub, amount, note }: { icon: LucideIcon; tone: string; title: string; sub: string; amount: string; note: string }) {
  return <li className="flex min-h-17 items-center gap-3 py-3"><IconBox icon={icon} size={17} className={`size-9 rounded-[10px] ${tone}`} /><div className="min-w-0 flex-1"><p className="truncate text-sm leading-5 font-medium text-ink" title={title}>{title}</p><p className="truncate text-xs leading-5">{sub}</p></div><div className="shrink-0 text-right tabular-nums"><p className="text-sm leading-5 font-semibold text-ink">{amount}</p><p className="text-xs leading-5">{note}</p></div></li>;
}

const AGES = ['0 to 1 day', '2 to 3 days', '4 to 7 days', '8 days or more'];
const Line = ({ label: text, children }: { label: string; children: React.ReactNode }) => <div className="flex min-h-6 items-center justify-between gap-4 text-sm"><dt>{text}</dt><dd className="text-right font-semibold text-ink tabular-nums">{children}</dd></div>;
function ToReceive({ r }: { r: NonNullable<AccountsOverviewDTO['receivables']> }) {
  const aged = r.aging.reduce((s, v) => s + Number(v), 0); const none = !Number(r.total); const last = r.lastReceipt;
  return <Card className="pb-5!"><CardHead title="To receive"><More href="/receivable-report">Receivable report</More></CardHead>
    <div className="mt-3 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1"><p className={`text-2xl leading-8 font-semibold tabular-nums ${bad(r.total)}`}>{formatBDT(r.total)}</p>{none ? <Pill tone="ok">Nobody owes you</Pill> : r.overduePartners > 0 && <Pill>{plural(r.overduePartners, 'partner')} overdue</Pill>}</div>
    <dl className="mt-3.5 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3"><Tile label="Delivery partners" value={formatBDT(r.partners)} /><Tile label="Pathao" value={formatBDT(r.pathao)} /><Tile label="Paid ahead (credit)" value={formatBDT(r.credit)} /></dl>
    <h4 className="mt-4 text-sm leading-5 font-semibold text-ink">Unpaid by age</h4><dl className="mt-2 grid grid-cols-4 gap-2.5 max-[420px]:grid-cols-2">{r.aging.map((v, i) => <div key={AGES[i]}><Bar share={aged ? Number(v) / aged : 0} track="bg-[#f3e2e7]" className="h-2" color={['#e07090', '#dc5478', '#bf1740', '#7a1230'][i]} /><dt className="mt-2 text-xs leading-4">{AGES[i]}</dt><dd className="text-xs leading-[18px] font-semibold text-ink tabular-nums">{formatBDT(v)}</dd></div>)}</dl>
    <dl className="mt-2.5 border-t border-line pt-2"><Line label="Expected from Pathao">{formatBDT(r.pathao)}</Line><Line label="Latest cash receipts">{last ? <Link href="/cash-receipts" className="hover:text-brand">{formatBDT(last.amount)} from {last.partner}, {shortDay(last.at)}</Link> : 'None yet'}</Line></dl>
    {r.pathaoUnknown > 0 && <p className="mt-2 text-xs">{r.pathaoUnknown} Pathao {r.pathaoUnknown === 1 ? 'order has' : 'orders have'} no known payout yet and {r.pathaoUnknown === 1 ? 'is' : 'are'} not counted.</p>}</Card>;
}
function ToPay({ p, pay }: { p: NonNullable<AccountsOverviewDTO['payables']>; pay: boolean }) {
  const last = p.lastPayment;
  return <Card className="pb-5!"><CardHead title="To pay suppliers"><More href="/payable-report">Payable report</More></CardHead>
    <div className="mt-3 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1"><p className="text-2xl leading-8 font-semibold text-ink tabular-nums">{formatBDT(p.toPay)}</p>{p.suppliers ? <Pill>{plural(p.suppliers, 'supplier')}</Pill> : <Pill tone="ok">Nothing to pay</Pill>}</div>
    <dl className="mt-3.5 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3"><Tile label="Overdue" value={formatBDT(p.overdue)} /><Tile label="Oldest unpaid" value={p.oldestDays === null ? 'None' : plural(p.oldestDays, 'day')} /><Tile label="Advances to suppliers" value={formatBDT(p.advance)} /></dl>
    {p.top.length > 0 ? <ul className="mt-4 grid gap-4">{p.top.map((x) => { const share = Number(x.billed) > 0 ? Math.max(0, Math.min(1, Number(x.settled) / Number(x.billed))) : 0; return <li key={x.id}><div className="flex min-h-8 items-center gap-3"><Link href={`/suppliers/${x.id}`} className="min-w-0 truncate text-sm font-semibold text-ink hover:text-brand">{x.name}</Link><span className="text-xs whitespace-nowrap">{plural(x.invoices, 'unpaid invoice')}</span>{pay && <Link href={`/suppliers/${x.id}`} aria-label={`Pay ${x.name}`} className="ml-auto grid h-8 w-19 shrink-0 place-items-center rounded-lg bg-brand text-xs font-medium text-white hover:bg-brand-dark">Pay</Link>}</div>
      <Bar share={share} track="bg-[#f3e2e7]" className="mt-2 h-2" /><p className="mt-1.5 flex justify-between gap-3 text-xs leading-5 tabular-nums"><span>Paid {formatBDT(x.settled)} of {formatBDT(x.billed)}</span><b className="font-semibold text-ink">{share < 1 ? Math.min(99, Math.round(share * 100)) : 100}% paid</b></p></li>; })}</ul> : <p className="mt-4 rounded-xl bg-tint px-4 py-6 text-center text-sm">Every supplier invoice is paid.</p>}
    <dl className="mt-3 border-t border-line pt-2"><Line label="Latest payments">{last ? `${formatBDT(last.amount)} to ${last.supplier}, ${shortDay(last.at)}` : 'None yet'}</Line><Line label={`Total paid ${formatBDT(p.totalPaid)}`}>{p.payments > 0 && <More href="/supplier-payments">{p.payments === 1 ? 'The payment' : `All ${count(p.payments)} payments`}</More>}</Line></dl></Card>;
}

const Row = ({ title, children }: { title: string; children: React.ReactNode }) => <li className="flex min-h-[42px] flex-wrap items-center justify-between gap-x-3 py-1 text-sm"><span className="text-ink">{title}</span><span className="flex items-center gap-3">{children}</span></li>;
const Soft = ({ href, name, children }: { href: string; name: string; children: React.ReactNode }) => <Link href={href} aria-label={name} className="grid h-[30px] w-13 place-items-center rounded-lg bg-soft text-xs font-medium text-brand-dark hover:bg-[#f6dbe3]">{children}</Link>;
function Expenses({ e, setup }: { e: NonNullable<AccountsOverviewDTO['expenses']>; setup: boolean }) {
  const spent = Number(e.spent); const top = [...e.byCategory].sort((a, b) => Number(b.total) - Number(a.total)); const shown = top.length > 4 ? top.slice(0, 3) : top; const rest = top.slice(shown.length); const rows = [...shown.map((c) => ({ name: c.category, total: Number(c.total) })), ...(rest.length ? [{ name: `${rest.length} more`, total: rest.reduce((s, c) => s + Number(c.total), 0) }] : [])];
  return <Card className="flex flex-col"><CardHead title="Expenses this month"><More href="/expense-report">Report</More></CardHead>
    <div className="my-4 flex items-start gap-6 max-[420px]:flex-col max-[420px]:items-stretch max-[420px]:[&>:first-child]:mx-auto"><Donut size={140} thick={18} parts={rows.map((c, i) => ({ value: c.total, color: RAMP[i]! }))}><b className="block text-[15px] leading-5 font-semibold text-ink tabular-nums">{formatBDT(e.spent)}</b><span className="text-xs">{plural(e.count, 'expense')}</span></Donut>
      <div className="min-w-0 flex-1 pt-3"><p className="text-xs leading-5">By category</p><ul className="mt-1 grid gap-1.5">{rows.map((c, i) => <li key={c.name} className="flex items-baseline gap-2 text-sm"><Dot color={RAMP[i]!} /><span className="min-w-0 flex-1"><span className="block truncate font-medium text-ink">{c.name}</span><span className="block text-xs leading-[18px] tabular-nums">{formatBDT(c.total.toFixed(2))}</span></span><span className="font-medium text-ink tabular-nums">{spent ? Math.round((c.total / spent) * 100) : 0}%</span></li>)}{!rows.length && <li className="text-sm">Nothing spent yet.</li>}</ul></div></div>
    <ul className="mt-auto divide-y divide-line border-t border-line"><Row title="Budget">{e.budget ? <span className="tabular-nums">{formatBDT(e.spent)} of {formatBDT(e.budget)}</span> : 'No budget set'}{setup && <Soft href="/expense-setup" name={e.budget ? 'Edit the budget' : 'Set a budget'}>{e.budget ? 'Edit' : 'Set'}</Soft>}</Row>
      <Row title="Recurring expenses">{e.recurring ? `${count(e.recurring)} active` : 'None yet'}{setup && <Soft href="/expense-setup" name={e.recurring ? 'Edit recurring expenses' : 'Add a recurring expense'}>{e.recurring ? 'Edit' : 'Add'}</Soft>}</Row>
      <Row title="Waiting for approval">{e.waiting.count > 0 && <span className="tabular-nums">{formatBDT(e.waiting.amount)}</span>}<b className="font-semibold text-ink tabular-nums">{count(e.waiting.count)}</b></Row></ul>
    {e.overBudget.length > 0 && <p className="mt-1 rounded-xl bg-soft px-3.5 py-2.5 text-xs font-semibold text-brand-dark">Over budget: {e.overBudget.join(', ')}</p>}</Card>;
}

/** Net profit of the last six months; the figures are in the full report. A loss hangs below the line. */
function SixMonths() {
  const { data } = useData<ProfitTrendDTO[]>('/admin/reports/net-profit/trend?months=6'); const all = (data ?? []).map((p) => Number(p.netProfit)); const W = 316, H = 102, slot = W / Math.max(1, all.length);
  const high = Math.max(0, ...all); const low = Math.min(0, ...all); const room = H - 52 - (high > 0 && low < 0 ? 12 : 0); const zero = high > 0 ? 14 + (high / (high - low || 1)) * room : 14; const size = (v: number) => Math.max(3, (Math.abs(v) / (high - low || 1)) * room); const name = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }).slice(0, 3);
  return <div className="min-h-33 min-w-0 rounded-xl bg-white/12 px-3.5 pt-2.5 pb-1"><p className="text-xs leading-4 text-white/90">Last six months</p>{data && <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Net profit: ${data.map((p) => `${name(p.month)} ${formatBDT(p.netProfit)}`).join(', ')}`} className="block w-full" fill="white" fontSize="12">
    <line x1="0" x2={W} y1={zero} y2={zero} stroke="white" strokeOpacity=".4" />
    {all.map((v, i) => { const x = (i + 0.5) * slot; const h = size(v); const end = v < 0 ? zero + h : zero - h; const now = i === all.length - 1; return <g key={data[i]!.month}>{v ? <rect x={x - 9} y={Math.min(zero, end)} width="18" height={h} rx="3" fillOpacity={now ? 1 : 0.55} /> : <circle cx={x} cy={zero} r="3" fill="#e5a9b8" />}{!!v && now && <text x={x - 14} y={v < 0 ? end - 8 : end + 10} textAnchor="end" fontWeight="500">{v < 0 ? '-' : ''}{compact(Math.abs(v))}</text>}<text x={x} y={H - 5} textAnchor="middle" fillOpacity=".92">{name(data[i]!.month)}</text></g>; })}</svg>}</div>;
}
function NetProfit({ p }: { p: NonNullable<AccountsOverviewDTO['profit']> }) {
  const tiles = [['Net sale', p.netSale], ['Cost of goods', p.cogs], ['Gross profit', p.grossProfit], ['Pathao and gateway fees', p.fees], ['Expenses', p.expenses], ['Stock loss', p.stockLoss]] as const;
  return <GlowCard className="flex flex-col"><Art name="pie" className="-top-16 -right-4 size-56 [stroke-width:10] text-white/8" /><div className="flex flex-wrap items-center justify-between gap-2"><GlowTitle icon={TrendingUp}>Net profit this month</GlowTitle><GlowLink href="/net-profit">Full report</GlowLink></div>
    <div className="mt-4 grid items-center gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,344px)]"><div><p className="text-sm leading-5 text-white/90">Net profit</p><p className="mt-1 text-[32px] leading-11 font-semibold tabular-nums [overflow-wrap:anywhere]">{formatBDT(p.netProfit)}</p><p className="mt-2.5 flex min-h-[26px] w-fit items-center rounded-full bg-white px-2.5 text-xs font-medium text-brand-dark">{p.margin === null ? 'Nothing sold yet this month' : `${p.margin}% of ${formatBDT(p.netSale)} net sale`}</p></div><SixMonths /></div>
    <dl className="mt-auto grid grid-cols-1 gap-x-3 gap-y-2 pt-4 min-[420px]:grid-cols-2 md:grid-cols-3">{tiles.map(([l, v]) => <GlowTile key={l} label={l} value={formatBDT(v)} />)}</dl></GlowCard>;
}

export function AccountsOverview() {
  const { can } = useAdmin(); const allowed = can(P.ACCOUNT_VIEW); const manage = can(P.ACCOUNT_MANAGE); const r = useData<AccountsOverviewDTO>(allowed ? '/admin/accounts/overview' : null); const flow = useData<CashFlowDTO>(allowed ? '/admin/accounts/cash-flow' : null); const d = r.data;
  const [open, setOpen] = useState<'transfer' | 'close' | null>(null); const [saved, setSaved] = useState(0);
  if (!allowed) return <Denied title="Accounts overview" what="see the accounts overview" />;
  const again = async () => { await Promise.all([r.reload(), flow.reload()]); setSaved((n) => n + 1); }; const wallets = d?.wallets ?? [];
  return <div className="pb-2"><PageHead title="Accounts overview" sub={d && daySpan(d.monthFrom, d.day, true)}>
      <Link href="/accounts/cashbook" className="btn btn-outline"><Book size={16} aria-hidden />Cashbook</Link>
      {manage && <button type="button" className="btn btn-outline" disabled={wallets.length < 2} title={d && wallets.length < 2 ? 'A transfer needs two wallets' : undefined} onClick={() => setOpen('transfer')}><ArrowLeftRight size={16} aria-hidden />Transfer</button>}
      {(can(P.EXPENSE_CREATE) || can(P.EXPENSE_MANAGE)) && <Link href="/expenses" className="btn btn-outline"><Plus size={16} aria-hidden />Add expense</Link>}
      {can(P.LEDGER_RECEIVE) && <Link href="/cash-receipt" className="btn"><Banknote size={16} aria-hidden />Take cash</Link>}</PageHead>
    <State {...r}>{d && <>
      {!wallets.length && <p role="status" className="card mb-8">No wallet is set up yet, so money is recorded but not placed anywhere. {manage && <A href="/accounts/wallets">Add your cash, bank and bKash wallets</A>}</p>}
      <Wallets d={d} flow={flow.data} />
      <NeedsAction d={d} onClose={manage && wallets.length ? () => setOpen('close') : undefined} />
      <CashFlow key={saved} d={d} />
      {(d.receivables || d.payables) && <Section title="Owed and owing"><Split even>{d.receivables ? <ToReceive r={d.receivables} /> : null}{d.payables ? <ToPay p={d.payables} pay={can(P.LEDGER_PAY)} /> : null}</Split></Section>}
      {(d.expenses || d.profit) && <Section title="Profit and expenses"><div className={`grid grid-cols-1 gap-4 ${d.expenses && d.profit ? 'xl:grid-cols-[minmax(0,384fr)_minmax(0,748fr)]' : ''}`}>{d.expenses && <Expenses e={d.expenses} setup={can(P.EXPENSE_MANAGE) || can(P.SETTINGS_EDIT)} />}{d.profit && <NetProfit p={d.profit} />}</div></Section>}
      <TransferDialog wallets={wallets} open={open === 'transfer'} onClose={() => setOpen(null)} onSaved={again} /><CloseDayDialog wallets={wallets} open={open === 'close'} onClose={() => setOpen(null)} onSaved={again} />
    </>}</State></div>;
}
