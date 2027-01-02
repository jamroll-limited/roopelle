'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { AccountsOverviewDTO, BudgetMonthDTO, DashboardDayDTO, DashboardFiguresDTO, DashboardMonthDTO, DashboardQueueDTO, DashboardQueueName } from '@roopelle/shared';
import { isUnpaidOnline, PERMISSIONS as P } from '@roopelle/shared/enums';
import { AlertTriangle, ArrowDownLeft, Award, Box, Calendar, Check, Clock, Landmark, LayoutGrid, MessageSquare, Plus, RefreshCw, ShoppingBag, TrendingUp, Truck, Users, Wallet, type LucideIcon } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { SalesChart, type SalesPoint } from './charts';
import { Art, Bar, Card, CardHead, count, daySpan, Donut, Dot, fullDay, GlowCard, GlowLink, GlowTitle, IconBox, List, longDay, More, PageHead, Pill, plural, RoundSelect, Section, Seg, Split, Tag, taka, type Part } from './kit';
import { pathaoLabel } from './pathao-timeline';
import { useAdmin, type Overview } from './shell';
import { hasTarget, TargetCard, useTarget } from './targets';
import { label, State, toneOf, useData } from './ui';

interface Recent { recentOrders: { id: string; orderNumber: string; status: string; paymentMethod: string; paymentStatus: string; grandTotal: string; placedAt: string; customerName: string; courier: string | null }[] }
interface Sales { range: 'year' | 'month'; basis: 'placed' | 'delivered'; orders: number; total: string; lastYearTotal: string; points: SalesPoint[] }
interface Top { id: string | null; name: string; image: string | null; quantity: number; revenue: string }

const RANGES = [['all', 'All'], ['today', 'Today'], ['week', '7 days'], ['month', '30 days']] as const;
type RangeKey = (typeof RANGES)[number][0];
const METHOD: Record<string, string> = { cod: 'Cash on delivery', paystation: 'PayStation', sslcommerz: 'SSL Commerz' };
/** Shades of the brand colour, from the darkest, then greys. */
const SHADE = ['#7a1230', '#bf1740', '#e07090', '#f2b3c2', '#8b7e82', '#c9bdc1'];
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' });
const placed = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' });
const waited = (iso: string) => { const h = Math.max(0, (Date.now() - Date.parse(iso)) / 3_600_000); return h < 1 ? 'under an hour' : h < 48 ? plural(Math.floor(h), 'hour') : plural(Math.floor(h / 24), 'day'); };

/* ---------- Key figures ---------- */

interface Kpi { title: string; value: string; note?: string; icon: LucideIcon; art: React.ComponentProps<typeof Art>['name']; href: string }
/** The first card stands out in the brand colour. The whole card opens the page behind its figure. */
function KpiCard({ k, first }: { k: Kpi; first: boolean }) {
  return <section className={`group relative isolate flex min-h-38 min-w-0 flex-col justify-between overflow-hidden rounded-(--radius-card) p-6 transition-shadow hover:shadow-[0_10px_28px_rgb(42_7_18/.1)] max-sm:p-5 ${first ? 'glow text-white' : 'bg-white shadow-[0_0_0_1px_var(--color-line)]'}`}>
    <Art name={k.art} className={`-right-3 -bottom-6 size-28 ${first ? 'text-white/20' : 'text-soft'}`} />
    <div className="flex items-start justify-between gap-2"><IconBox icon={k.icon} className={`size-10 rounded-xl ${first ? 'bg-white text-brand' : 'bg-soft text-brand'}`} />{k.note && <Pill className={`mt-1.5 max-w-[calc(100%-48px)] ${first ? 'bg-white text-brand-dark' : 'bg-soft text-brand-dark'}`}><span className="truncate">{k.note}</span></Pill>}</div>
    <div className="mt-3"><p className={`text-2xl leading-7 font-semibold tabular-nums [overflow-wrap:anywhere] ${first ? '' : k.value.startsWith('-') ? 'text-brand-dark' : 'text-ink'}`}>{k.value}</p><h3 className={`mt-1 text-sm leading-5 font-normal ${first ? 'text-white/90' : 'text-body'}`}><Link href={k.href} className="after:absolute after:inset-0 after:rounded-(--radius-card) focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-4 focus-visible:after:outline-current">{k.title}</Link></h3></div>
  </section>;
}
/** Up to four figures the Role may see: money first, then today's orders for a Role without Accounts. */
function keyFigures(fig: DashboardFiguresDTO, acc: AccountsOverviewDTO | null): Kpi[] {
  const out: Kpi[] = []; const { sold, orders, days, day } = fig;
  if (sold) out.push({ title: 'Value sold today', value: formatBDT(sold.today), note: `${formatBDT(sold.month)} this month`, icon: TrendingUp, art: 'bars', href: `/reports/summary?from=${day}&to=${day}` });
  if (acc) out.push({ title: 'Cash & wallets', value: formatBDT(acc.walletTotal), note: plural(acc.wallets.length, 'wallet'), icon: Wallet, art: 'notes', href: '/accounts/wallets' });
  if (acc?.profit) {
    const { netProfit, margin, expenses, stockLoss } = acc.profit; const cost = [[expenses, 'expenses'], [stockLoss, 'loss']].filter(([v]) => v!.startsWith('-')).map(([v, l]) => `${taka(v!.slice(1))} ${l}`).join(', ');
    out.push({ title: 'Net profit this month', value: formatBDT(netProfit), note: margin !== null ? `${margin}% margin` : cost || 'Nothing sold yet', icon: Landmark, art: 'pie', href: '/net-profit' });
  }
  if (acc?.receivables) out.push({ title: 'To receive', value: formatBDT(acc.receivables.total), note: acc.payables && `${formatBDT(acc.payables.toPay)} to pay`, icon: ArrowDownLeft, art: 'tray', href: '/receivable-report' });
  if (orders) out.push({ title: 'Delivered today', value: count(orders.today.delivered), note: `${count(orders.today.pending)} new pending`, icon: ShoppingBag, art: 'bars', href: `/orders?entered=DELIVERED,PARTIAL_DELIVERY&enteredFrom=${day}&enteredTo=${day}` });
  if (days) for (const [title, d] of [['Due today', days.today], ['Due tomorrow', days.tomorrow]] as const) out.push({ title, value: d.value !== undefined ? formatBDT(d.value) : plural(d.invoices, 'invoice'), note: plural(d.customers, 'customer'), icon: Truck, art: 'tray', href: `/orders?deliveryFrom=${d.day}&deliveryTo=${d.day}` });
  return out.slice(0, 4);
}

/* ---------- Action center ---------- */

const AREAS = ['Delivery', 'Orders', 'Stock', 'Customers', 'Money'] as const;
type Area = (typeof AREAS)[number];
const AREA_ICON: Record<Area, LucideIcon> = { Delivery: Truck, Orders: ShoppingBag, Stock: Box, Customers: MessageSquare, Money: Wallet };
interface Queue { key: string; title: string; area: Area; action: string; href: string; count: number; hint?: string; late?: boolean }

function pickup(q: DashboardQueueDTO) {
  if (!q.ref) return 'needs a person to look'; const s = pathaoLabel(q.ref).toLowerCase();
  if (!/^pickup cancell?ed$/.test(s)) return `Pathao says ${s}`;
  return q.count === 1 ? 'the pickup was cancelled' : `${q.count === 2 ? 'both' : 'all'} pickups were cancelled`;
}
const oldest = (q: DashboardQueueDTO) => (q.oldestAt ? `oldest waiting ${waited(q.oldestAt)}` : undefined);
const cash = (q: DashboardQueueDTO) => (q.amount ? formatBDT(q.amount) : undefined);
/** Each queue: its title, area, button, the page that lists exactly its items, and what to say about them. */
const QUEUES: Record<DashboardQueueName, [title: string, area: Area, action: string, href: string, hint: (q: DashboardQueueDTO, t: DashboardFiguresDTO['thresholds']) => string | undefined]> = {
  pending: ['Pending too long', 'Orders', 'Review', '/alerts/pending', oldest],
  pathaoSend: ['Not sent to Pathao', 'Delivery', 'Send', '/pathao', (q) => q.amount && `${formatBDT(q.amount)} to collect`],
  pathaoCheck: ['Pathao to check', 'Delivery', 'Check', '/pathao', pickup],
  handovers: ['Handovers waiting', 'Delivery', 'Open', '/handovers', oldest],
  incomplete: ['Incomplete orders', 'Orders', 'Call', '/incomplete-orders', (q) => (q.count === 1 ? 'one customer to call' : `${count(q.count)} customers to call`)],
  qa: ['Pending QA', 'Stock', 'Inspect', '/purchases?status=RECEIVED', (q) => q.ref && `${q.count > 1 ? 'first ' : ''}purchase ${q.ref}`],
  requests: ['New requests', 'Customers', 'Reply', '/requests', (q) => q.oldestAt && `${q.count > 1 ? 'oldest ' : ''}message from ${longDay(q.oldestAt)}`],
  belowCost: ['Sold below cost', 'Orders', 'Review', '/alerts/below-cost', (_, t) => `in the last ${plural(t.belowCostDays, 'day')}`],
  returns: ['Returns to check', 'Delivery', 'Receive', '/returns', () => 'waiting to be received'],
  expiry: ['Batches expiring', 'Stock', 'View', '/alerts/expiry', (_, t) => `within ${plural(t.expiryDays, 'day')}`],
  adjustments: ['Adjustments', 'Stock', 'Approve', '/adjustments/pending', oldest],
  cash: ['Partners with cash', 'Money', 'Collect', '/alerts/cash', (_, t) => `oldest unpaid order over ${plural(t.cashDays, 'day')}`],
  pathao: ['Unpaid by Pathao', 'Money', 'View', '/alerts/pathao', (_, t) => `delivered ${plural(t.pathaoDays, 'day')} ago or more`],
  advances: ['Advances to verify', 'Money', 'Verify', '/advances', cash],
  refunds: ['Refunds to pay', 'Money', 'Pay', '/refunds?status=PENDING', cash],
  expenses: ['Expenses to approve', 'Money', 'Approve', '/expenses', cash],
  reviews: ['Reviews to approve', 'Customers', 'Read', '/reviews', () => 'not shown in the store yet'],
};
/** The server's queues, then two that only show up when something is wrong: money in no wallet, and budgets nearly or fully spent. */
function allQueues(fig: DashboardFiguresDTO, acc: AccountsOverviewDTO | null, budgets: BudgetMonthDTO | null): Queue[] {
  const out: Queue[] = fig.queues.map((q) => { const [title, area, action, href, hint] = QUEUES[q.key]; return { key: q.key, title, area, action, href, count: q.count, hint: hint(q, fig.thresholds), late: q.key === 'pending' }; });
  if (acc?.unplaced) out.push({ key: 'unplaced', title: 'Not in any wallet', area: 'Money', action: 'Place', href: '/accounts/unplaced', count: acc.unplaced, hint: 'money that no wallet shows' });
  const tight = budgets?.rows.filter((x) => x.level === 'warn' || x.level === 'over') ?? [];
  if (tight.length) out.push({ key: 'budgets', title: 'Budgets to watch', area: 'Money', action: 'View', href: '/expense-report', count: tight.length, hint: tight.map((x) => `${x.category} ${x.level === 'over' ? 'over budget' : `at ${x.percent}%`}`).join(', '), late: tight.some((x) => x.level === 'over') });
  return out;
}
function ActionCenter({ queues, lowStock }: { queues: Queue[]; lowStock?: number }) {
  const [area, setArea] = useState<Area | ''>(''); const open = queues.filter((q) => q.count > 0); const rows = open.filter((q) => !area || q.area === area); const clear = queues.filter((q) => !q.count); const total = open.reduce((s, q) => s + q.count, 0);
  const areas = AREAS.filter((a) => queues.some((q) => q.area === a)).map((a) => [a, open.filter((q) => q.area === a).reduce((s, q) => s + q.count, 0)] as const); const most = Math.max(1, ...areas.map(([, n]) => n));
  return <Section title="Action center" badge={total ? <span className="flex h-[26px] items-center rounded-full bg-brand px-3.5 text-xs font-medium text-white tabular-nums">{count(total)} waiting</span> : <Pill tone="ok">All clear</Pill>}>
    <Split>
      <Card><CardHead title="Do these first">{areas.length > 1 && <RoundSelect label="Area" className="w-31" value={area} onChange={(e) => setArea(e.target.value as Area | '')}><option value="">All areas</option>{areas.map(([a]) => <option key={a}>{a}</option>)}</RoundSelect>}</CardHead>
        {rows.length ? <ul className="mt-3 -mb-2 divide-y divide-line">{rows.map((q, i) => <li key={q.key} className="flex min-h-13 items-center gap-4 py-[7.5px] max-sm:gap-3">
          <IconBox icon={AREA_ICON[q.area]} size={18} className="size-9 rounded-[10px] bg-soft text-brand" />
          <div className="min-w-0 flex-1"><p className="text-sm leading-[18px] font-medium text-ink">{q.title}</p><p className={`truncate text-xs leading-[18px] ${q.late ? 'text-brand-dark' : ''}`} title={q.hint}>{q.area}{q.hint && `, ${q.hint}`}</p></div>
          <span className="grid h-6 min-w-8 place-items-center rounded-full bg-soft px-2 text-xs font-semibold text-brand-dark tabular-nums">{count(q.count)}</span>
          <Link href={q.href} aria-label={`${q.action}: ${q.title}`} className={`ml-2 grid h-8 w-22 place-items-center rounded-lg text-xs font-medium transition-colors max-sm:ml-0 max-sm:w-17 ${i === 0 ? 'bg-brand text-white hover:bg-brand-dark' : 'border border-line text-ink hover:border-brand hover:text-brand'}`}>{q.action}</Link></li>)}</ul>
          : <p className="mt-4 rounded-xl bg-tint px-4 py-8 text-center text-sm">{area ? `Nothing is waiting in ${area}.` : 'Nothing is waiting. Every queue is clear.'}</p>}
      </Card>
      <Card><CardHead title="Waiting by area" />
        <ul className="mt-3">{areas.map(([a, n]) => { const Icon = AREA_ICON[a]; return <li key={a} className="flex h-[38px] items-center text-sm text-ink"><Icon size={18} aria-hidden className={`mr-3 shrink-0 ${n ? 'text-brand' : 'text-ok'}`} /><span className="w-[86px] shrink-0">{a}</span>{n ? <><Bar share={n / most} className="h-2 flex-1" /><b className="w-11 text-right font-semibold tabular-nums">{count(n)}</b></> : <span className="ml-auto flex h-[26px] items-center gap-1.5 rounded-full bg-[#e3f5ec] px-3 text-xs font-semibold text-ok"><Check size={14} aria-hidden />All clear</span>}</li>; })}</ul>
        {lowStock !== undefined && <div className="mt-3 flex items-start justify-between gap-3 border-t border-line pt-3 text-sm"><div><Link href="/low-stock" className="text-ink hover:text-brand">Low stock products</Link><p className="text-xs leading-[18px]">{total ? `Not included in the ${count(total)} waiting` : 'At or under the alert level'}</p></div><b className="font-semibold text-ink tabular-nums">{count(lowStock)}</b></div>}
        {clear.length > 0 && <div className="mt-2 border-t border-line pt-1.5 text-xs leading-4"><p className="mb-0.5 font-semibold leading-5 text-ok">{plural(clear.length, 'queue')} clear</p><p>{clear.map((q) => q.title).join(', ')}</p></div>}
      </Card>
    </Split></Section>;
}

/* ---------- Revenue ---------- */

function SalesCard({ today }: { today: string }) {
  const [range, setRange] = useState<'year' | 'month'>('month'); const [basis, setBasis] = useState<'placed' | 'delivered'>('placed');
  const r = useData<Sales>(`/admin/dashboard/sales?range=${range}&basis=${basis}`); const d = r.data;
  return <Card className="pb-4!"><CardHead title="Sales overview"><div className="flex flex-wrap gap-3"><Seg label="Count sales by" value={basis} onChange={setBasis} options={[['placed', 'Placed'], ['delivered', 'Delivered']]} /><RoundSelect label="Period of sales overview" className="w-35" value={range} onChange={(e) => setRange(e.target.value as 'year' | 'month')}><option value="month">Last 30 days</option><option value="year">This year</option></RoundSelect></div></CardHead>
    <div className="mt-3.5 flex min-h-8 flex-wrap items-baseline gap-x-6"><p className="text-2xl leading-8 font-semibold text-ink tabular-nums">{d ? formatBDT(d.total) : '…'}</p>{d?.points[0] && <p className="text-sm">from {plural(d.orders, 'order')} {basis}, {daySpan(d.points[0].date.slice(0, 10), today)}</p>}</div>
    <State {...r}>{d && <SalesChart key={range} points={d.points} range={range} foot={<>Same period last year: <span className="tabular-nums">{formatBDT(d.lastYearTotal)}</span></>} />}</State></Card>;
}

/* ---------- Daily operations ---------- */

type Stage = keyof NonNullable<DashboardFiguresDTO['pipeline']>;
const STAGES: [Stage, LucideIcon, color: string, disc: string][] = [
  ['PENDING', Clock, '#f2b3c2', 'bg-soft text-brand'], ['CONFIRMED', Check, '#e88aa3', 'bg-[#f9dde4] text-brand-dark'], ['PACKED', Box, '#dc5478', 'bg-[#f6d0da] text-brand-dark'], ['HANDED_OVER', Truck, '#a11238', 'bg-[#a11238] text-white'], ['DELIVERED', Check, '#5c0c24', 'bg-wine text-white'],
];
const ENDED: [Stage, string][] = [['CANCELLED', '#8b7e82'], ['RETURNED', '#b5a8ad'], ['REJECTED', '#6b5f63'], ['PARTIAL_DELIVERY', '#7a1230'], ['AWAITING_PAYMENT', '#e5b14a']];
const stageHref = (s: Stage) => (s === 'AWAITING_PAYMENT' ? '/orders?awaiting=1' : `/orders?status=${s}`);
function Pipeline({ p }: { p: NonNullable<DashboardFiguresDTO['pipeline']> }) {
  const parts: Part[] = [...STAGES.map(([s, , color]) => ({ value: p[s], color })), ...ENDED.map(([s, color]) => ({ value: p[s], color }))]; const total = parts.reduce((n, x) => n + x.value, 0);
  return <Card><CardHead title="Order pipeline"><p className="text-sm">All orders by stage</p></CardHead>
    <div className="mt-7 flex items-center gap-8 max-md:flex-col max-md:items-stretch max-md:[&>:first-child]:mx-auto">
      <Donut parts={parts} size={168} thick={23.5}><p className="text-[32px] leading-9 font-semibold text-ink tabular-nums">{count(total)}</p><p className="text-sm leading-5">{total === 1 ? 'order' : 'orders'}</p></Donut>
      <div className="min-w-0 flex-1"><ol className="grid grid-cols-5 min-[1400px]:-mr-7 max-sm:grid-cols-2 max-sm:gap-y-5">{STAGES.map(([s, Icon, color, disc], i) => <li key={s} className="min-w-0"><Link href={stageHref(s)} className="group block">
          <span className="flex items-center"><span className={`grid size-10 shrink-0 place-items-center rounded-full ${p[s] ? disc : 'bg-page text-body'}`}><Icon size={18} aria-hidden /></span>{i < 4 && <span aria-hidden className="mx-1.5 h-0.5 flex-1 rounded-full bg-line max-sm:hidden" />}</span>
          <b className={`mt-3 block text-2xl leading-7 tabular-nums ${p[s] ? 'font-bold text-ink' : 'font-medium'}`}>{count(p[s])}</b><span className="mt-2 flex items-center gap-1.5 text-sm leading-5 whitespace-nowrap group-hover:text-brand xl:max-[1400px]:text-xs xl:max-[1400px]:[&>:first-child]:hidden">{p[s] > 0 && <Dot color={color} />}{label(s)}</span></Link></li>)}</ol>
        <ul className="mt-[30px] flex flex-wrap gap-1">{ENDED.map(([s, color]) => <li key={s}><Link href={stageHref(s)} className="flex h-7 items-center gap-1.5 rounded-full bg-page px-2 text-xs whitespace-nowrap hover:bg-soft hover:text-brand-dark">{p[s] > 0 && <Dot color={color} />}{label(s)}<b className="font-semibold text-ink tabular-nums">{count(p[s])}</b></Link></li>)}</ul></div>
    </div></Card>;
}
/** Today's order counts by the status they entered; Delivered also counts a Partial delivery. */
const TODAY = [['pending', 'New pending', 'PENDING', '#f2b3c2'], ['confirmed', 'Confirmed', 'CONFIRMED', '#e88aa3'], ['delivered', 'Delivered', 'DELIVERED,PARTIAL_DELIVERY', '#5c0c24'], ['rejected', 'Rejected', 'REJECTED', '#8b7e82'], ['returned', 'Returned', 'RETURNED', '#c9bdc1']] as const;
function OrdersToday({ day, t }: { day: string; t: NonNullable<DashboardFiguresDTO['orders']>['today'] }) {
  const most = Math.max(1, ...Object.values(t));
  return <Card><CardHead title="Orders today"><p className="text-xs">Moved into each status</p></CardHead><ul className="mt-5">{TODAY.map(([k, l, q, color]) => <li key={k}><Link href={`/orders?entered=${q}&enteredFrom=${day}&enteredTo=${day}`} className="flex h-9 items-center text-sm text-ink hover:text-brand"><Dot color={color} className="mr-2.5" /><span className="w-[110px] shrink-0">{l}</span><Bar share={t[k] / most} color={color} className="h-1.5 flex-1" /><b className={`w-10 text-right tabular-nums ${t[k] ? 'font-bold' : 'font-medium text-body'}`}>{count(t[k])}</b></Link></li>)}</ul></Card>;
}
function DayCard({ title, d, empty }: { title: string; d: DashboardDayDTO; empty: string }) {
  return <Card className="py-5!"><CardHead title={title}><p className="text-sm">{fullDay(d.day)}</p></CardHead>
    <div className="mt-2 flex flex-wrap items-center justify-between gap-3">{d.value !== undefined && <div><p className="text-2xl leading-8 font-semibold text-ink tabular-nums">{formatBDT(d.value)}</p><p className="mt-0.5 text-xs leading-5">Total dispatch value</p></div>}
      <dl className="flex gap-2 max-sm:w-full">{([['Customers', d.customers], ['Invoices', d.invoices], ['Units', d.units]] as const).map(([l, v]) => <div key={l} className="flex h-14 w-22 flex-col-reverse items-center justify-center rounded-xl bg-page max-sm:flex-1"><dt className="text-xs leading-4">{l}</dt><dd className="leading-5 font-semibold text-ink tabular-nums">{count(v)}</dd></div>)}</dl></div>
    <p className="mt-3 flex min-h-10 items-center gap-3 rounded-[10px] bg-tint px-3.5 py-2 text-sm"><Calendar size={16} aria-hidden className="shrink-0" />{d.invoices ? <Link href={`/orders?deliveryFrom=${d.day}&deliveryTo=${d.day}`} className="font-semibold text-brand hover:text-brand-dark">See {plural(d.invoices, 'order')} due</Link> : empty}</p></Card>;
}

/* ---------- Month and store mix ---------- */

function MonthCard({ m }: { m: DashboardMonthDTO }) {
  const o = m.orders; const days = `from=${m.from}&to=${m.to}`; const report = m.deliveredAmount !== undefined;
  const top = [report && ['Delivered amount', formatBDT(m.deliveredAmount!), `/reports/summary?${days}`], o && ['Total orders', count(o.orders), `/orders?${days}`], m.purchases && ['Purchase amount', formatBDT(m.purchases.amount), '/purchase-reports']].filter((x): x is string[] => !!x);
  const rest: [string, number | undefined][] = [['Total customers', o?.customers], ['New customers', o?.newCustomers], ['Purchase units', m.purchases?.units], ['Order units', o?.units], ['Delivered units', o?.deliveredUnits], ['Rejected units', o?.rejectedUnits], ['Cancelled units', o?.cancelledUnits]];
  return <GlowCard><div className="flex flex-wrap items-center gap-x-4 gap-y-2"><GlowTitle icon={Calendar}>Current month</GlowTitle><p className="text-sm text-white/90">{daySpan(m.from, m.to, true)}</p>{report && <div className="ml-auto"><GlowLink href={`/reports/summary?${days}`}>Monthly report</GlowLink></div>}</div>
    <dl className="mt-4 grid gap-3.5 sm:auto-cols-fr sm:grid-flow-col">{top.map(([l, v, href]) => <div key={l} className="flex min-h-23 min-w-0 flex-col justify-center rounded-xl bg-white/12 px-4"><dt className="text-sm text-white/90"><Link href={href!} className="hover:underline">{l}</Link></dt><dd className="mt-2 text-xl leading-6 font-semibold tabular-nums [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>
    <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-white/20 pt-4 sm:grid-cols-4 lg:grid-cols-7 lg:gap-x-2">{rest.map(([l, v]) => v !== undefined && <div key={l} className="flex min-w-0 flex-col-reverse justify-end gap-[3px]"><dt className="text-xs leading-5 text-white/90">{l}</dt><dd className="text-lg leading-6 font-semibold tabular-nums">{count(v)}</dd></div>)}</dl></GlowCard>;
}
function StoreTotals({ o, orders }: { o: Overview; orders: boolean }) {
  const pay = o.payments ?? []; const total = pay.reduce((s, p) => s + Number(p.revenue), 0); const most = Math.max(0, ...pay.map((p) => Number(p.revenue))); const all = pay.reduce((s, p) => s + p.orders, 0); const color = (i: number) => SHADE[(i + 1) % SHADE.length]!;
  return <Card><CardHead title="Store totals">{orders && <More href="/orders">All orders</More>}</CardHead>
    <div className="mt-3 flex min-h-27 items-center gap-6"><Donut size={108} thick={14} parts={pay.map((p, i) => ({ value: Number(p.revenue), color: color(i) }))}><b className="text-lg font-semibold text-ink tabular-nums">{total ? Math.round((most / total) * 100) : 0}%</b></Donut>
      <div className="min-w-0"><p className="text-xs leading-5">Total sales, all time</p><p className="text-2xl leading-8 font-semibold text-ink tabular-nums [overflow-wrap:anywhere]">{formatBDT(total.toFixed(2))}</p>
        <ul className="mt-2 grid gap-1">{pay.map((p, i) => <li key={p.method} className="flex items-baseline gap-2 text-sm leading-5"><Dot color={color(i)} /><span><span className="font-medium text-ink">{METHOD[p.method] ?? p.method}</span><span className="block text-xs">{plural(p.orders, 'order')}{pay.length > 1 && `, ${taka(p.revenue)}`}</span></span></li>)}{!pay.length && <li className="text-sm">No sales recorded yet.</li>}</ul></div></div>
    <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-4">{[['Active products', count(o.products.active)], ['Orders', count(all)], [o.rating.count ? `Rating (${count(o.rating.count)})` : 'Rating', o.rating.average ? o.rating.average.toFixed(1) : 'None yet']].map(([l, v]) => <div key={l} className="flex min-w-0 flex-col-reverse justify-end gap-[3px]"><dt className="text-xs leading-5">{l}</dt><dd className={`text-lg leading-6 font-semibold tabular-nums ${v === 'None yet' ? 'text-base!' : 'text-ink'}`}>{v}</dd></div>)}</dl></Card>;
}

/* ---------- Merchandising and catalog ---------- */

/** A ranking with its own period. */
function TopCard({ by, title, className, children }: { by: 'category' | 'brand' | 'product'; title: string; className?: string; children: (rows: Top[]) => React.ReactNode }) {
  const [range, setRange] = useState<RangeKey>('all'); const r = useData<Top[]>(`/admin/dashboard/top?by=${by}&range=${range}`);
  return <Card className={className}><CardHead title={title}><Seg label={`${title}, period`} value={range} onChange={setRange} options={RANGES} /></CardHead><State {...r}>{r.data && (r.data.length ? children(r.data) : <p className="mt-6 rounded-xl bg-tint px-4 py-8 text-center text-sm">No sales in this period.</p>)}</State></Card>;
}
const most = (rows: Top[]) => Math.max(1, ...rows.map((x) => Number(x.revenue)));
const Categories = ({ rows }: { rows: Top[] }) => <ol className="mt-[26px] grid gap-5">{rows.map((t) => <li key={(t.id ?? '') + t.name}><div className="flex items-baseline gap-4 text-sm leading-5"><span className="min-w-[74px] truncate font-medium text-ink">{t.name}</span><span className="text-xs whitespace-nowrap">{count(t.quantity)} sold</span><b className="ml-auto font-semibold text-ink tabular-nums">{formatBDT(t.revenue)}</b></div><Bar share={Number(t.revenue) / most(rows)} className="mt-2 h-2.5" /></li>)}</ol>;
function Brands({ rows }: { rows: Top[] }) {
  const total = rows.reduce((s, x) => s + Number(x.revenue), 0); const units = rows.reduce((s, x) => s + x.quantity, 0);
  return <div className="@container"><div className="mt-6 flex items-center gap-8 @max-[420px]:flex-col @max-[420px]:items-stretch @max-[420px]:[&>:first-child]:mx-auto"><Donut size={168} thick={23.5} parts={rows.map((x, i) => ({ value: Number(x.revenue), color: SHADE[i % SHADE.length]! }))}><b className="block text-base leading-5 font-semibold text-ink tabular-nums">{formatBDT(total.toFixed(2))}</b><span className="text-xs">{plural(units, 'unit')}</span></Donut>
    <ol className="min-w-0 flex-1 divide-y divide-line">{rows.map((x, i) => <li key={(x.id ?? '') + x.name} className="flex min-h-[42px] items-center gap-2.5 text-sm"><Dot color={SHADE[i % SHADE.length]!} /><span className="min-w-14 truncate font-medium text-ink">{x.name}</span><span className="text-xs whitespace-nowrap @min-[420px]:@max-[500px]:hidden">{count(x.quantity)} sold</span><span className="ml-auto whitespace-nowrap tabular-nums">{formatBDT(x.revenue)}</span><b className="w-12 shrink-0 text-right font-semibold text-ink tabular-nums">{total ? ((Number(x.revenue) / total) * 100).toFixed(1) : '0.0'}%</b></li>)}</ol></div></div>;
}
function Products({ rows, link }: { rows: Top[]; link: boolean }) {
  return <ol className="mt-3 -mb-2 divide-y divide-line">{rows.map((t) => <li key={(t.id ?? '') + t.name} className="flex min-h-[61px] items-center gap-4 py-2 max-sm:gap-3">
    <span className="relative grid size-11 shrink-0 place-items-center overflow-hidden rounded-[10px] bg-page">{t.image ? <span className="relative size-9 bg-white"><Image src={t.image} alt="" fill sizes="36px" className="object-contain" /></span> : <Box size={18} aria-hidden />}</span>
    <span className="min-w-0 flex-1 text-sm"><span className="line-clamp-2 leading-[18px] font-medium text-ink">{t.id && link ? <Link href={`/products/${t.id}`} className="hover:text-brand">{t.name}</Link> : t.name}</span><span className="text-xs leading-[18px]">{count(t.quantity)} sold</span></span>
    <Bar share={Number(t.revenue) / most(rows)} className="h-1.5 w-[110px] max-sm:hidden" /><b className="min-w-24 text-right text-sm font-semibold text-ink tabular-nums max-sm:min-w-0">{formatBDT(t.revenue)}</b></li>)}</ol>;
}
function CatalogCard({ icon, title, total, href, rows }: { icon: LucideIcon; title: string; total: number; href?: string; rows: [string, number][] }) {
  return <section className="card p-5!"><IconBox icon={icon} /><p className="mt-3 text-2xl leading-7 font-semibold text-ink tabular-nums">{count(total)}</p><h3 className="mt-0.5 text-sm leading-5 font-normal text-body">{href ? <Link href={href} className="hover:text-brand">{title}</Link> : title}</h3>
    <Bar share={total ? rows[0]![1] / total : 0} track="bg-[#f3e2e7]" className="mt-3 h-1.5" /><dl className="mt-3 grid gap-1 text-xs leading-5">{rows.map(([l, v]) => <div key={l} className="flex justify-between"><dt>{l}</dt><dd className="font-semibold text-ink tabular-nums">{count(v)}</dd></div>)}</dl></section>;
}
function Catalog({ o, wide }: { o: Overview; wide: boolean }) {
  const { can } = useAdmin(); const products = can(P.PRODUCT_VIEW); const { customers: c, products: p, categories: k, brands: b } = o;
  return <div className={`grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 ${wide ? 'xl:grid-cols-4' : ''}`}>
    <CatalogCard icon={Users} title="Total customers" total={c.total} href={can(P.CUSTOMER_VIEW) ? '/customers' : undefined} rows={[['New in 30 days', c.recent], ['Earlier', c.total - c.recent]]} />
    <CatalogCard icon={Box} title="Total products" total={p.active + p.drafts} href={products ? '/products' : undefined} rows={[['Active', p.active], ['Drafts', p.drafts]]} />
    <CatalogCard icon={LayoutGrid} title="Total categories" total={k.total} href={products ? '/categories' : undefined} rows={[['In menu', k.inMenu], ['Hidden', k.total - k.inMenu]]} />
    <CatalogCard icon={Award} title="Total brands" total={b.total} href={products ? '/brands' : undefined} rows={[['Featured', b.featured], ['Others', b.total - b.featured]]} /></div>;
}

function RecentOrders({ rows }: { rows: Recent['recentOrders'] }) {
  if (!rows.length) return <Card><p className="py-6 text-center text-sm">No orders yet.</p></Card>;
  return <Card className="pt-5! pb-2.5!"><List heads={['Order', 'Customer', 'Placed', 'Status', 'Courier', 'Payment', { key: 'total', cell: 'Total', right: true }]}>{rows.map((x) => { const wait = isUnpaidOnline(x); return <tr key={x.id}>
    <td><Link href={`/orders/${x.id}`} className="font-semibold whitespace-nowrap text-brand hover:text-brand-dark hover:underline">{x.orderNumber}</Link></td><td className="text-ink">{x.customerName}</td><td className="whitespace-nowrap">{placed(x.placedAt)}</td><td><Tag tone={wait ? 'warn' : toneOf(x.status)}>{wait ? 'Awaiting payment' : label(x.status)}</Tag></td>
    <td className={x.courier ? 'text-ink' : ''}>{x.courier ?? 'Unassigned'}</td><td className="leading-[19px]"><span className="block whitespace-nowrap text-ink">{METHOD[x.paymentMethod] ?? x.paymentMethod}</span><span className={`text-xs ${x.paymentStatus === 'FAILED' ? 'text-brand-dark' : x.paymentStatus === 'PAID' ? 'text-ok' : ''}`}>{label(x.paymentStatus)}</span></td><td className="text-right font-semibold whitespace-nowrap text-ink">{formatBDT(x.grandTotal)}</td></tr>; })}</List></Card>;
}

export function Dashboard() {
  const { user, can, overview: o, overviewError, reloadOverview } = useAdmin(); const [refresh, setRefresh] = useState(0);
  const reports = can(P.REPORT_VIEW); const accounts = can(P.ACCOUNT_VIEW); const orders = can(P.ORDER_VIEW); const spend = reports || can(P.EXPENSE_MANAGE);
  const figRes = useData<DashboardFiguresDTO>(refresh ? `/admin/dashboard/figures?refresh=1&request=${refresh}` : '/admin/dashboard/figures'); const accRes = useData<AccountsOverviewDTO>(accounts ? '/admin/accounts/overview' : null); const budgetRes = useData<BudgetMonthDTO>(spend ? '/admin/expenses/budgets' : null); const recentRes = useData<Recent>(orders ? '/admin/dashboard' : null); const target = useTarget();
  const fig = figRes.data; const acc = accRes.data; const now = new Date(); const hour = Number(now.toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Dhaka' })) % 24;
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' }); const dated = `${now.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'Asia/Dhaka' })}, ${fullDay(today)}.`;
  const kpis = fig && (acc || !accounts || accRes.error) ? keyFigures(fig, acc) : []; const queues = fig ? allQueues(fig, acc, budgetRes.data) : []; const again = () => { setRefresh((c) => c + 1); reloadOverview(); void target.reload(); if (accounts) void accRes.reload(); if (spend) void budgetRes.reload(); if (orders) void recentRes.reload(); };
  return <div className="pb-2">
    <PageHead title="Dashboard" heading={`Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${user.name}`} sub={`${dated} ${fig ? `Figures updated at ${time(fig.updatedAt)}.` : figRes.error ? 'Figures are not available.' : 'Updating figures…'}`}>
      <button type="button" className="btn btn-outline" disabled={!fig && !figRes.error} onClick={again}><RefreshCw size={16} aria-hidden className={!fig && !figRes.error ? 'animate-spin' : ''} />Refresh</button>
      {accounts && <Link href="/accounts" className="btn btn-outline"><Landmark size={16} aria-hidden />Accounts</Link>}{can(P.PRODUCT_VIEW) && <Link href="/inventory" className="btn btn-outline"><Box size={16} aria-hidden />Inventory</Link>}{can(P.ORDER_CREATE) && <Link href="/orders/new" className="btn"><Plus size={16} aria-hidden />New order</Link>}</PageHead>
    {o && !o.emailReady && <div role="status" className="mb-8 flex flex-wrap items-center gap-2 rounded-2xl bg-soft px-4 py-3 text-sm text-ink"><AlertTriangle size={16} aria-hidden className="shrink-0 text-brand-dark" /><span>Customer emails are not configured yet. Set <code className="font-semibold">MAIL_DRIVER=smtp</code> and <code className="font-semibold">SMTP_URL</code> on the server.</span></div>}
    {(!fig || figRes.error) && <div className="mb-8"><State {...figRes}>{null}</State></div>}
    {accRes.error && <div className="mb-8"><State {...accRes}>{null}</State></div>}
    {kpis.length > 0 && <Section title="Key figures"><div className={`stagger grid grid-cols-1 gap-4 sm:grid-cols-2 ${['', '', '', 'xl:grid-cols-3', 'xl:grid-cols-4'][kpis.length]}`}>{kpis.map((k, i) => <KpiCard key={k.title} k={k} first={!i} />)}</div></Section>}
    {queues.length > 0 && <ActionCenter queues={queues} lowStock={fig?.alerts.lowStock} />}
    {(reports || hasTarget(target.data)) && <Section title={!reports ? 'Target' : hasTarget(target.data) ? 'Revenue and target' : 'Revenue'}><Split>{reports ? <SalesCard key={refresh} today={today} /> : null}{hasTarget(target.data) ? <TargetCard p={target.data!} /> : null}</Split></Section>}
    {fig && (fig.pipeline || fig.orders || fig.days) && <Section title="Daily operations" action={orders && <More href="/orders">Manage orders</More>}><div className="grid gap-4"><Split>{fig.pipeline ? <Pipeline p={fig.pipeline} /> : null}{fig.orders ? <OrdersToday day={fig.day} t={fig.orders.today} /> : null}</Split>
      {fig.days && <Split even><DayCard title="Today’s deliveries" d={fig.days.today} empty="No deliveries due today." /><DayCard title="Tomorrow’s deliveries" d={fig.days.tomorrow} empty="No orders scheduled for tomorrow." /></Split>}</div></Section>}
    {(fig?.month || (reports && o)) && <Section title={reports && fig?.month ? 'Monthly performance and store mix' : reports ? 'Store mix' : 'Monthly performance'}><Split>{fig?.month ? <MonthCard m={fig.month} /> : null}{reports && o ? <StoreTotals o={o} orders={orders} /> : null}</Split></Section>}
    <Section title={reports ? 'Merchandising and catalog' : 'Catalog'} action={reports && <More href="/reports/merchandise">Full report</More>}><div className="grid gap-4">
      {reports && <Split even><TopCard by="category" title="Top categories">{(rows) => <Categories rows={rows} />}</TopCard><TopCard by="brand" title="Top brands">{(rows) => <Brands rows={rows} />}</TopCard></Split>}
      <Split>{reports ? <TopCard by="product" title="Top products">{(rows) => <Products rows={rows} link={can(P.PRODUCT_VIEW)} />}</TopCard> : null}<State data={o} error={overviewError} reload={reloadOverview}>{o && <Catalog o={o} wide={!reports} />}</State></Split></div></Section>
    {orders && <Section title="Recent orders" action={<More href="/orders">View all orders</More>}><State {...recentRes}>{recentRes.data && <RecentOrders rows={recentRes.data.recentOrders} />}</State></Section>}
  </div>;
}
