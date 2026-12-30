'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { BudgetMonthDTO, DashboardAlertName, DashboardFiguresDTO } from '@roopelle/shared';
import { isUnpaidOnline, PERMISSIONS as P } from '@roopelle/shared/enums';
import { Award, Boxes, LayoutGrid, Package, TrendingDown, TrendingUp, Users, type LucideIcon } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { SalesChart, type SalesPoint } from './charts';
import { initials, useAdmin } from './shell';
import { TargetBar } from './targets';
import { A, Badge, date, day, label, State, Table, useData, useTitle } from './ui';

interface D { recentOrders: { id: string; orderNumber: string; status: string; paymentMethod: string; paymentStatus: string; grandTotal: string; placedAt: string }[] }
interface Sales { range: 'year' | 'month'; total: string; previousTotal: string; points: SalesPoint[] }
interface Top { id: string | null; name: string; image: string | null; quantity: number; revenue: string }
const RANGES = [['all', 'All'], ['today', 'Today'], ['week', '7 days'], ['month', '30 days']] as const;
const n = (v: number) => v.toLocaleString('en');
const Card = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => <section className={`panel min-w-0 transition-shadow duration-200 hover:shadow-[0_10px_30px_rgb(42_7_18/.07)] ${className}`}>{children}</section>;
function Tabs({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) { return <div role="group" aria-label={label} className="flex flex-wrap gap-0.5">{RANGES.map(([v, l]) => <button key={v} type="button" className="tab" aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}</div>; }
const Pill = ({ children, dark }: { children: React.ReactNode; dark?: boolean }) => <span className={`inline-grid min-w-9 place-items-center rounded-full px-2.5 py-0.5 text-sm font-semibold tabular-nums ${dark ? 'bg-page text-body' : 'bg-soft text-brand-dark'}`}>{children}</span>;
function Stat({ icon: Icon, title, value, href, children }: { icon: LucideIcon; title: string; value: number; href?: string; children: React.ReactNode }) {
  return <section className="panel group relative min-h-44 min-w-0 overflow-hidden transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgb(42_7_18/.08)]"><Icon aria-hidden size={128} strokeWidth={1} className="absolute -right-7 -bottom-9 text-soft transition-transform duration-500 group-hover:scale-110 group-hover:-rotate-6" /><div className="relative flex items-start justify-between gap-3"><div><h2 className="text-base font-semibold text-ink">{href ? <Link href={href} className="hover:text-brand">{title}</Link> : title}</h2><p className="mt-1 text-[30px] leading-9 font-semibold tracking-tight text-ink tabular-nums">{n(value)}</p></div><span className="grid size-11 shrink-0 place-items-center rounded-xl bg-soft text-brand-dark transition-colors duration-200 group-hover:bg-brand group-hover:text-white"><Icon size={20} strokeWidth={1.75} aria-hidden /></span></div><div className="relative mt-5 grid gap-2">{children}</div></section>;
}
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => <p className="flex items-center gap-2.5">{label}{children}</p>;
function TopList({ by, title, hrefOf }: { by: 'category' | 'brand'; title: string; hrefOf?: string }) {
  const [range, setRange] = useState('all'); const r = useData<Top[]>(`/admin/dashboard/top?by=${by}&range=${range}`);
  return <Card><h2 className="text-base font-semibold text-ink">{title}</h2><p className="mb-2 text-sm">By sales</p><Tabs value={range} onChange={setRange} label={`${title}, period`} /><div className="mt-4"><State {...r}>{r.data && (r.data.length ? <ol className="stagger grid gap-3">{r.data.map((t) => <li key={t.id} className="flex items-center gap-3"><span className="relative grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-page text-sm font-semibold text-brand-dark">{t.image ? <Image src={t.image} alt="" fill sizes="44px" className="object-contain p-1" /> : initials(t.name)}</span><span className="min-w-0 flex-1 truncate">{t.name}</span><span className="font-semibold text-ink tabular-nums">{formatBDT(t.revenue)}</span></li>)}</ol> : <p className="py-6 text-center">No sales in this period.</p>)}</State></div>{hrefOf && <Link href={hrefOf} className="mt-4 inline-block text-sm font-semibold text-brand hover:underline">See all</Link>}</Card>;
}
function SalesCard() {
  const [range, setRange] = useState<'year' | 'month'>('year'); const r = useData<Sales>(`/admin/dashboard/sales?range=${range}`); const d = r.data?.range === range ? r.data : null; const change = d && Number(d.previousTotal) > 0 ? ((Number(d.total) - Number(d.previousTotal)) / Number(d.previousTotal)) * 100 : null;
  return <Card className="xl:col-span-3"><div className="mb-3 flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-base font-semibold text-ink">Sales overview</h2><p className="text-sm">Value of orders placed</p><p className="mt-1 text-[26px] leading-8 font-semibold text-ink tabular-nums">{d ? formatBDT(d.total) : '…'} <span className="text-base font-medium text-body">{range === 'year' ? 'this year' : 'in 30 days'}</span></p>{change !== null && <p className={`mt-1 flex items-center gap-1.5 text-sm font-semibold ${change >= 0 ? 'text-ok' : 'text-brand-dark'}`}>{change >= 0 ? <TrendingUp size={16} aria-hidden /> : <TrendingDown size={16} aria-hidden />}{change >= 0 ? '+' : ''}{change.toFixed(0)}% against {range === 'year' ? 'last year' : 'the 30 days before'}</p>}</div><label><span className="sr-only">Period of sales overview</span><select className="field w-40 border-line" value={range} onChange={(e) => setRange(e.target.value as 'year')}><option value="year">This year</option><option value="month">Last 30 days</option></select></label></div><State {...r} data={d}>{d && <SalesChart points={d.points} range={d.range} />}</State></Card>;
}
function TopProducts() {
  const [range, setRange] = useState('all'); const r = useData<Top[]>(`/admin/dashboard/top?by=product&range=${range}`); const { can } = useAdmin();
  return <Card className="xl:col-span-2"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-base font-semibold text-ink">Top products</h2><p className="text-sm">By sales</p></div><Tabs value={range} onChange={setRange} label="Top products, period" /></div><State {...r}>{r.data && <Table heads={['Item', 'Quantity', 'Total']} empty="No sales in this period.">{r.data.map((t) => <tr key={(t.id ?? '') + t.name}><td><span className="flex items-center gap-3"><span className="relative size-11 shrink-0 overflow-hidden rounded-xl bg-page">{t.image && <Image src={t.image} alt="" fill sizes="44px" className="object-contain" />}</span><span className="line-clamp-2">{t.id && can(P.PRODUCT_VIEW) ? <A href={`/products/${t.id}`}>{t.name}</A> : t.name}</span></span></td><td className="tabular-nums">× {t.quantity}</td><td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(t.revenue)}</td></tr>)}</Table>}</State></Card>;
}
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' });
const plural = (v: number, one: string) => `${v} ${v === 1 ? one : `${one}s`}`;
/** Today's order counts by the status they entered; Delivered also counts a Partial delivery. */
const TODAY = [['pending', 'New Pending', 'PENDING'], ['confirmed', 'Confirmed', 'CONFIRMED'], ['rejected', 'Rejected', 'REJECTED'], ['delivered', 'Delivered', 'DELIVERED,PARTIAL_DELIVERY'], ['returned', 'Returned', 'RETURNED']] as const;
/** Each alert: its title, the page that lists exactly its items, and the rule in force (from the Settings thresholds). */
const ALERTS: Record<DashboardAlertName, [string, string, (t: DashboardFiguresDTO['thresholds']) => string]> = {
  pending: ['Pending too long', '/alerts/pending', (t) => `Waiting over ${plural(t.pendingHours, 'hour')}`],
  handovers: ['Handovers not accepted', '/alerts/handovers', () => 'Delivery date has passed'],
  cash: ['Partners holding cash', '/alerts/cash', (t) => `Oldest unpaid order over ${plural(t.cashDays, 'day')}`],
  pathao: ['Unpaid by Pathao', '/alerts/pathao', (t) => `Delivered ${plural(t.pathaoDays, 'day')} ago or more`],
  lowStock: ['Low stock', '/low-stock', () => 'At or under the alert level'],
  expiry: ['Batches expiring', '/alerts/expiry', (t) => `Within ${plural(t.expiryDays, 'day')}`],
  belowCost: ['Sold below cost', '/alerts/below-cost', (t) => `Orders of the last ${plural(t.belowCostDays, 'day')}`],
};
const Item = ({ href, label: text, sub, value }: { href: string; label: string; sub?: string; value: number }) => <li><Link href={href} className="-mx-2 flex min-h-10 items-center justify-between gap-3 rounded-xl px-2 transition-colors hover:bg-tint hover:text-brand"><span>{text}{sub && <span className="block text-xs text-body">{sub}</span>}</span><Pill dark={!value}>{n(value)}</Pill></Link></li>;
/** One day card: orders going out on that Delivery date (Confirmed or later, not Rejected or Cancelled). The title opens the Orders list on that Delivery date. */
function DayCard({ title, c }: { title: string; c: NonNullable<DashboardFiguresDTO['days']>['today'] }) {
  const rows = [['Customers', n(c.customers)], ['Invoices', n(c.invoices)], ['Units', n(c.units)], ...(c.value !== undefined ? [['Total value', formatBDT(c.value)]] : [])];
  return <Card><h2 className="text-base font-semibold text-ink"><Link href={`/orders?deliveryFrom=${c.day}&deliveryTo=${c.day}`} className="hover:text-brand">{title}</Link></h2><p className="mb-2 text-sm">Delivery date {day(c.day)}</p><dl className="grid gap-1">{rows.map(([l, v]) => <div key={l} className="flex min-h-10 items-center justify-between gap-3"><dt>{l}</dt><dd className="font-semibold text-ink tabular-nums">{v}</dd></div>)}</dl></Card>;
}
/** The Current month summary: only the tiles whose part the server sent. Delivered amount is the Reports' Sold for the month, so it opens that report. */
function MonthSummary({ m }: { m: NonNullable<DashboardFiguresDTO['month']> }) {
  const o = m.orders;
  const tiles: [string, string, string?][] = [
    ...(o ? [['Total orders', n(o.orders)], ['Total Customers', n(o.customers)], ['Order units', n(o.units)], ['Rejected units', n(o.rejectedUnits)], ['Cancelled units', n(o.cancelledUnits)], ['Delivered units', n(o.deliveredUnits)], ['New Customers', n(o.newCustomers)]] as [string, string][] : []),
    ...(m.purchases ? [['Purchase units', n(m.purchases.units)], ['Purchase amount', formatBDT(m.purchases.amount)]] as [string, string][] : []),
    ...(m.deliveredAmount !== undefined ? [['Delivered amount', formatBDT(m.deliveredAmount), `/reports/summary?from=${m.from}&to=${m.to}`]] as [string, string, string][] : []),
  ];
  return <Card className="lg:col-span-2"><h2 className="text-base font-semibold text-ink">Current month</h2><p className="mb-3 text-sm">{day(m.from)} to {day(m.to)}</p><dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-3">{tiles.map(([l, v, href]) => <div key={l} className="min-w-0 rounded-2xl bg-page px-3 py-2"><dt className="text-sm">{l}</dt><dd className="text-lg font-semibold text-ink tabular-nums [overflow-wrap:anywhere]">{href ? <Link href={href} className="hover:text-brand">{v}</Link> : v}</dd></div>)}</dl></Card>;
}
/** Today's counts, tomorrow's workload, value sold and the seven alerts: only what the Role may see (the server leaves the rest out). Cached a few minutes. */
function Figures() {
  const [refresh, setRefresh] = useState(0);
  const r = useData<DashboardFiguresDTO>(refresh ? `/admin/dashboard/figures?refresh=1&request=${refresh}` : '/admin/dashboard/figures'); const d = r.data;
  return <><div className="flex flex-wrap items-center justify-between gap-2 px-1">
    <p role="status" className="text-sm">{d ? `Figures updated at ${hhmm(d.updatedAt)}. Cached for ${plural(d.cacheSeconds / 60, 'minute')}.` : r.error ? 'Figures unavailable' : 'Updating figures…'}</p>
    <button type="button" className="btn btn-outline btn-sm" disabled={!d} onClick={() => setRefresh((n) => n + 1)}>Refresh</button>
  </div><State {...r}>{d && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-4">
    {d.orders && <Card><h2 className="text-base font-semibold text-ink">Orders today</h2><p className="mb-2 text-sm">Moved into the status today</p><ul className="grid gap-1">{TODAY.map(([k, l, q]) => <Item key={k} label={l} value={d.orders!.today[k]} href={`/orders?entered=${q}&enteredFrom=${d.day}&enteredTo=${d.day}`} />)}</ul></Card>}
    {d.orders && <Card><h2 className="text-base font-semibold text-ink">Delivery tomorrow</h2><p className="mb-2 text-sm">Orders with Delivery date {day(d.orders.tomorrow.day)}</p>{d.orders.tomorrow.rows.length ? <ul className="grid gap-1">{d.orders.tomorrow.rows.map((x) => <Item key={x.status} label={x.status === 'AWAITING_PAYMENT' ? 'Awaiting payment' : label(x.status)} value={x.count} href={`/orders?${x.status === 'AWAITING_PAYMENT' ? 'awaiting=1' : `status=${x.status}`}&deliveryFrom=${d.orders!.tomorrow.day}&deliveryTo=${d.orders!.tomorrow.day}`} />)}</ul> : <p>No orders are due tomorrow.</p>}</Card>}
    {d.sold && <Card><h2 className="text-base font-semibold text-ink">Value sold</h2><p className="mb-2 text-sm">Delivered minus returns</p><dl className="grid gap-3">{([['Today', d.sold.today, d.day], ['This month', d.sold.month, d.sold.monthFrom]] as const).map(([l, v, from]) => <div key={l}><dt className="text-sm">{l}</dt><dd className="text-[26px] leading-8 font-semibold text-ink tabular-nums"><Link href={`/reports/summary?from=${from}&to=${d.day}`} className="hover:text-brand">{formatBDT(v)}</Link></dd></div>)}</dl></Card>}
    {d.days && <DayCard title="Today's deliveries" c={d.days.today} />}
    {d.days && <DayCard title="Tomorrow's deliveries" c={d.days.tomorrow} />}
    {d.month && <MonthSummary m={d.month} />}
    {Object.keys(d.alerts).length > 0 && <Card><h2 className="text-base font-semibold text-ink">Alerts</h2><ul className="mt-2 grid gap-1">{(Object.keys(ALERTS) as DashboardAlertName[]).filter((k) => d.alerts[k] !== undefined).map((k) => <Item key={k} label={ALERTS[k][0]} sub={ALERTS[k][2](d.thresholds)} value={d.alerts[k]!} href={ALERTS[k][1]} />)}</ul></Card>}
  </div>}</State></>;
}
/** Expense categories near or over this month's budget. Its own request, because the figures above are cached and count other things. */
function BudgetAlerts() {
  const { can } = useAdmin(); const d = useData<BudgetMonthDTO>(can(P.REPORT_VIEW) || can(P.EXPENSE_MANAGE) ? '/admin/expenses/budgets' : null).data; const rows = d?.rows.filter((x) => x.level === 'warn' || x.level === 'over') ?? [];
  if (!rows.length) return null;
  return <Card><h2 className="text-base font-semibold text-ink"><Link href="/expense-report" className="hover:text-brand">Expense budgets to watch</Link></h2><ul className="mt-2 grid gap-1 sm:grid-cols-2 sm:gap-x-8">{rows.map((x) => <li key={x.category} className="flex min-h-10 items-center justify-between gap-3"><span>{x.category}<span className="block text-xs">{formatBDT(x.spent)} of {formatBDT(x.limit!)}</span></span><Badge value={x.level === 'over' ? 'Over budget' : `${x.percent}% used`} tone={x.level === 'over' ? 'bad' : 'warn'} /></li>)}</ul></Card>;
}
const METHOD: Record<string, string> = { cod: 'Cash on delivery', paystation: 'PayStation', sslcommerz: 'SSL Commerz' };
export function Dashboard() {
  const { user, can, overview: o, overviewError, reloadOverview } = useAdmin(); useTitle('Dashboard'); const reports = can(P.REPORT_VIEW); const r = useData<D>(can(P.ORDER_VIEW) ? '/admin/dashboard' : null); const pay = o?.payments ?? []; const hourBD = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Dhaka' })); const all = pay.reduce((s, p) => s + Number(p.revenue), 0); const orders = pay.reduce((s, p) => s + p.orders, 0);
  const todo = o && ([['New requests', o.todo.requests, '/requests'], ['Reviews to approve', o.todo.reviews, '/reviews']] as const).filter((t) => t[1] !== null);
  return <><h1 className="sr-only">Dashboard</h1>
    {o && !o.emailReady && <p className="mb-4 rounded-2xl bg-soft px-5 py-3 text-ink">Customer emails are not being sent yet. Set <code className="font-semibold">MAIL_DRIVER=smtp</code> and <code className="font-semibold">SMTP_URL</code> on the server.</p>}
    <div className="mb-4 flex flex-wrap items-end justify-between gap-2 px-1"><p className="text-xl font-semibold text-ink">Good {hourBD < 12 ? 'morning' : hourBD < 17 ? 'afternoon' : 'evening'}, {user.name}</p><p>{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dhaka' })}</p></div>
    <div className="grid grid-cols-1 gap-4">
      <TargetBar />
      <Figures />
      <BudgetAlerts />
      <State data={o} error={overviewError} reload={reloadOverview}>{o && <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Users} title="Total customers" value={o.customers.total} href={can(P.CUSTOMER_VIEW) ? '/customers' : undefined}><Row label="New in 30 days"><Pill>{n(o.customers.recent)}</Pill></Row>{!!o.customers.top?.length && <div className="flex items-center gap-2"><span className="sr-only">Top customers: {o.customers.top.map((c) => c.name).join(', ')}</span><span aria-hidden className="text-sm">Top customers</span><span aria-hidden className="flex -space-x-2">{o.customers.top.map((c, i) => <span key={i} title={`${c.name}, ${c.orders} orders`} className="grid size-8 place-items-center rounded-full border-2 border-white bg-soft text-xs font-semibold text-brand-dark">{initials(c.name)}</span>)}</span></div>}</Stat>
        <Stat icon={Package} title="Total products" value={o.products.active + o.products.drafts} href={can(P.PRODUCT_VIEW) ? '/products' : undefined}><Row label="Active"><Pill>{n(o.products.active)}</Pill></Row><Row label="Drafts"><Pill dark>{n(o.products.drafts)}</Pill></Row></Stat>
        <Stat icon={LayoutGrid} title="Total categories" value={o.categories.total} href={can(P.PRODUCT_VIEW) ? '/categories' : undefined}><Row label="In store menu"><Pill>{n(o.categories.inMenu)}</Pill></Row><Row label="Not in menu"><Pill dark>{n(o.categories.total - o.categories.inMenu)}</Pill></Row></Stat>
        <Stat icon={Award} title="Total brands" value={o.brands.total} href={can(P.PRODUCT_VIEW) ? '/brands' : undefined}><Row label="On homepage"><Pill>{n(o.brands.featured)}</Pill></Row><Row label="Others"><Pill dark>{n(o.brands.total - o.brands.featured)}</Pill></Row></Stat>
      </div>}</State>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-4">{reports && <SalesCard />}{!!todo?.length && <Card><div className="flex items-start justify-between"><div><h2 className="text-base font-semibold text-ink">Needs attention</h2><p className="mt-1 text-[28px] leading-9 font-semibold text-ink tabular-nums">{n(todo.reduce((s, t) => s + (t[1] ?? 0), 0))}</p></div><span className="grid size-12 place-items-center rounded-full bg-soft text-brand-dark"><Boxes size={22} strokeWidth={1.75} aria-hidden /></span></div><ul className="mt-5 grid gap-1">{todo.map(([t, v, h]) => <li key={h}><Link href={h} className="-mx-2 flex min-h-10 items-center justify-between rounded-xl px-2 transition-colors hover:bg-tint hover:text-brand">{t}<Pill dark={!v}>{n(v ?? 0)}</Pill></Link></li>)}</ul></Card>}</div>
      {reports && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2"><TopList by="category" title="Top categories" /><TopList by="brand" title="Top brands" /></div>}
      {reports && <div className="grid grid-cols-1 gap-4 xl:grid-cols-4"><Card className="xl:col-span-2"><h2 className="text-base font-semibold text-ink">Store totals</h2>{o && <div className="mt-3 grid gap-6 sm:grid-cols-[1fr_170px]"><div><p className="text-[28px] leading-9 font-semibold text-ink tabular-nums">{formatBDT(all.toFixed(2))}</p><p className="mb-5 text-sm">Total sales, all time</p>{pay.length ? <ul className="grid gap-4">{pay.map((p) => { const share = all ? Math.round((Number(p.revenue) / all) * 100) : 0; return <li key={p.method}><p className="mb-1.5 flex justify-between"><span>{METHOD[p.method] ?? p.method}</span><b className="text-ink tabular-nums">{share}%</b></p><span className="block h-2.5 overflow-hidden rounded-full bg-page"><span className="block h-full origin-left animate-grow rounded-full bg-brand" style={{ width: `${share}%` }} /></span></li>; })}</ul> : <p>No sales yet.</p>}{can(P.ORDER_VIEW) && <Link href="/orders" className="btn mt-6 w-full">See all orders</Link>}</div><dl className="grid grid-cols-3 gap-3 sm:grid-cols-1">{[['Active products', n(o.products.active)], [o.rating.count ? `Rating, ${n(o.rating.count)} ${o.rating.count === 1 ? 'review' : 'reviews'}` : 'No reviews yet', o.rating.average ? o.rating.average.toFixed(1) : '—'], ['Orders with sales', n(orders)]].map(([l, v]) => <div key={l} className="flex flex-col-reverse rounded-2xl bg-tint p-4"><dt className="text-sm">{l}</dt><dd className="text-2xl font-semibold text-ink tabular-nums">{v}</dd></div>)}</dl></div>}</Card><TopProducts /></div>}
      {can(P.ORDER_VIEW) && <section><div className="mb-3 flex items-center justify-between px-1"><h2 className="sec-h mb-0">Recent orders</h2><Link href="/orders" className="text-sm font-semibold text-brand hover:underline">View all</Link></div><State {...r}>{r.data && <Table heads={['Order', 'Placed', 'Status', 'Payment', 'Total']} empty="No orders yet.">{r.data.recentOrders.map((x) => <tr key={x.id}><td><A href={`/orders/${x.id}`}>{x.orderNumber}</A></td><td>{date(x.placedAt)}</td><td>{isUnpaidOnline(x) ? <Badge value="Awaiting payment" tone="warn" /> : <Badge value={x.status} />}</td><td><span className="block text-sm text-ink">{METHOD[x.paymentMethod] ?? x.paymentMethod}</span><span className={`text-xs font-semibold ${x.paymentStatus === 'PAID' ? 'text-ok' : 'text-body'}`}>{label(x.paymentStatus)}</span></td><td className="font-semibold text-ink tabular-nums">{formatBDT(x.grandTotal)}</td></tr>)}</Table>}</State></section>}
    </div></>;
}
