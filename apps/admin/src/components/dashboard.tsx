'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { AccountsOverviewDTO, BudgetMonthDTO, DashboardAlertName, DashboardFiguresDTO } from '@roopelle/shared';
import { isUnpaidOnline, PERMISSIONS as P } from '@roopelle/shared/enums';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Boxes,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Landmark,
  LayoutGrid,
  Package,
  Plus,
  RefreshCw,
  ShoppingBag,
  TrendingDown,
  TrendingUp,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { SalesChart, type SalesPoint } from './charts';
import { Mark } from './logo';
import { initials, useAdmin } from './shell';
import { TargetBar } from './targets';
import { A, Badge, date, day, label, State, Table, useData, useTitle } from './ui';

interface D {
  recentOrders: { id: string; orderNumber: string; status: string; paymentMethod: string; paymentStatus: string; grandTotal: string; placedAt: string }[];
}
interface Sales { range: 'year' | 'month'; total: string; previousTotal: string; points: SalesPoint[] }
interface Top { id: string | null; name: string; image: string | null; quantity: number; revenue: string }

const RANGES = [['all', 'All'], ['today', 'Today'], ['week', '7 days'], ['month', '30 days']] as const;
const METHOD: Record<string, string> = { cod: 'Cash on delivery', paystation: 'PayStation', sslcommerz: 'SSL Commerz' };
const n = (v: number) => v.toLocaleString('en');
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' });
const plural = (v: number, one: string) => `${v} ${v === 1 ? one : `${one}s`}`;

/** Today's order counts by the status they entered; Delivered also counts a Partial delivery. */
const TODAY = [
  ['pending', 'New Pending', 'PENDING', 'bg-[#d97706]'],
  ['confirmed', 'Confirmed', 'CONFIRMED', 'bg-c2'],
  ['delivered', 'Delivered', 'DELIVERED,PARTIAL_DELIVERY', 'bg-ok'],
  ['rejected', 'Rejected', 'REJECTED', 'bg-brand'],
  ['returned', 'Returned', 'RETURNED', 'bg-body'],
] as const;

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

/* ---------- Shared visual primitives ---------- */

const Card = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => (
  <section className={`panel min-w-0 transition-shadow duration-200 hover:shadow-[0_10px_28px_rgb(42_7_18/.07)] ${className}`}>
    {children}
  </section>
);

function SectionHead({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-2 px-0.5">
      <div>
        <h2 className="sec-h mb-0 text-[17px] tracking-tight">{title}</h2>
        {subtitle && <p className="mt-0.5 pl-3.5 text-xs text-body">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

function Tabs({ value, onChange, label: ariaLabel }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex flex-wrap items-center gap-0.5 rounded-full bg-page p-0.5">
      {RANGES.map(([v, l]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`min-h-7 rounded-full px-2.5 text-xs font-semibold transition-colors ${value === v ? 'bg-white text-brand shadow-[0_1px_2px_rgb(42_7_18/.12)]' : 'text-body hover:text-ink'}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

const Pill = ({ children, tone = 'brand' }: { children: React.ReactNode; tone?: 'brand' | 'muted' | 'ok' | 'warn' }) => {
  const cls = tone === 'muted'
    ? 'bg-page text-body'
    : tone === 'ok'
      ? 'bg-[#e3f5ec] text-ok'
      : tone === 'warn'
        ? 'bg-[#fff2d6] text-warn'
        : 'bg-soft text-brand-dark';
  return <span className={`inline-grid min-w-8 place-items-center rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${cls}`}>{children}</span>;
};

interface KpiProps {
  title: string;
  value: string;
  sub: React.ReactNode;
  icon: LucideIcon;
  href?: string;
  tone?: 'default' | 'good' | 'bad';
  badge?: React.ReactNode;
}

function KpiCard({ title, value, sub, icon: Icon, href, tone = 'default', badge }: KpiProps) {
  const valCls = tone === 'bad' ? 'text-brand-dark' : tone === 'good' ? 'text-ok' : 'text-ink';
  return (
    <section className="panel group flex min-w-0 flex-col justify-between transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_28px_rgb(42_7_18/.08)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold tracking-wide text-body uppercase">
            {href ? <Link href={href} className="hover:text-brand">{title}</Link> : title}
          </h3>
          <p className={`mt-1.5 text-2xl leading-tight font-bold tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-[26px] ${valCls}`}>
            {href ? <Link href={href} className="hover:underline">{value}</Link> : value}
          </p>
        </div>
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-soft text-brand-dark transition-colors duration-200 group-hover:bg-brand group-hover:text-white">
          <Icon size={19} strokeWidth={1.8} aria-hidden />
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs text-body">
        <span className="min-w-0">{sub}</span>
        {badge}
      </div>
    </section>
  );
}

const OpRow = ({ href, label: text, sub, value, dot }: { href: string; label: string; sub?: string; value: number; dot?: string }) => (
  <li>
    <Link href={href} className="-mx-2 flex min-h-9 items-center justify-between gap-3 rounded-xl px-2 py-1 transition-colors hover:bg-tint hover:text-brand">
      <span className="flex min-w-0 items-center gap-2">
        {dot && <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />}
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-ink">{text}</span>
          {sub && <span className="block truncate text-xs text-body">{sub}</span>}
        </span>
      </span>
      <Pill tone={value > 0 ? 'brand' : 'muted'}>{n(value)}</Pill>
    </Link>
  </li>
);

/* ---------- Revenue & Action Center ---------- */

function SalesCard({ fullWidth }: { fullWidth?: boolean }) {
  const [range, setRange] = useState<'year' | 'month'>('year');
  const r = useData<Sales>(`/admin/dashboard/sales?range=${range}`);
  const d = r.data?.range === range ? r.data : null;
  const change = d && Number(d.previousTotal) > 0 ? ((Number(d.total) - Number(d.previousTotal)) / Number(d.previousTotal)) * 100 : null;
  return (
    <Card className={`flex flex-col justify-between ${fullWidth ? 'xl:col-span-12' : 'xl:col-span-8'}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-ink">Sales overview</h3>
          <p className="text-xs text-body">Gross value of orders placed (excluding cancelled &amp; rejected)</p>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <p className="text-[26px] leading-8 font-bold text-ink tabular-nums">
              {d ? formatBDT(d.total) : '…'}
            </p>
            <span className="text-sm font-medium text-body">{range === 'year' ? 'this year' : 'last 30 days'}</span>
            {change !== null && (
              <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${change >= 0 ? 'bg-[#e3f5ec] text-ok' : 'bg-[#fde6ec] text-brand-dark'}`}>
                {change >= 0 ? <TrendingUp size={14} aria-hidden /> : <TrendingDown size={14} aria-hidden />}
                {change >= 0 ? '+' : ''}{change.toFixed(0)}% vs {range === 'year' ? 'last year' : 'prev 30d'}
              </span>
            )}
          </div>
        </div>
        <label className="shrink-0">
          <span className="sr-only">Period of sales overview</span>
          <select className="field min-h-9 w-40 border-edge py-1.5 text-sm font-semibold" value={range} onChange={(e) => setRange(e.target.value as 'year' | 'month')}>
            <option value="year">This year</option>
            <option value="month">Last 30 days</option>
          </select>
        </label>
      </div>
      <State {...r} data={d}>{d && <SalesChart points={d.points} range={d.range} />}</State>
    </Card>
  );
}

function ActionCenter({
  figures,
  budgets,
  accounts,
  todo,
  can,
  fullWidth,
}: {
  figures: DashboardFiguresDTO | null;
  budgets: BudgetMonthDTO | null;
  accounts: AccountsOverviewDTO | null;
  todo: readonly (readonly [string, number | null, string])[];
  can: (p: string) => boolean;
  fullWidth?: boolean;
}) {
  const alertKeys = figures ? (Object.keys(ALERTS) as DashboardAlertName[]).filter((k) => figures.alerts[k] !== undefined) : [];
  const budgetRows = budgets?.rows.filter((x) => x.level === 'warn' || x.level === 'over') ?? [];
  const financeQueue: { label: string; count: number; sub?: string; href: string }[] = accounts ? [
    ...(can(P.ADVANCE_VERIFY) && accounts.pendingAdvances.count > 0 ? [{ label: 'Advances to verify', count: accounts.pendingAdvances.count, sub: formatBDT(accounts.pendingAdvances.amount), href: '/advances' }] : []),
    ...(can(P.ORDER_REFUND) && accounts.pendingRefunds.count > 0 ? [{ label: 'Refunds to pay', count: accounts.pendingRefunds.count, sub: formatBDT(accounts.pendingRefunds.amount), href: '/refunds?status=PENDING' }] : []),
    ...(accounts.unplaced > 0 ? [{ label: 'Not in any wallet', count: accounts.unplaced, sub: 'Money records unassigned', href: '/accounts/unplaced' }] : []),
  ] : [];

  const alertTotal = alertKeys.reduce((s, k) => s + (figures?.alerts[k] ?? 0), 0);
  const todoTotal = todo.reduce((s, t) => s + (t[1] ?? 0), 0);
  const financeTotal = financeQueue.reduce((s, x) => s + x.count, 0);
  const totalOpen = alertTotal + todoTotal + financeTotal + budgetRows.length;

  const hasContent = alertKeys.length > 0 || todo.length > 0 || financeQueue.length > 0 || budgetRows.length > 0;
  if (!hasContent) return null;

  return (
    <Card className={`flex flex-col ${fullWidth ? 'xl:col-span-12' : 'xl:col-span-4'}`}>
      <div className="mb-3 flex items-start justify-between gap-3 border-b border-line pb-3">
        <div>
          <h3 className="text-base font-semibold text-ink">Action center</h3>
          <p className="text-xs text-body">Alerts, queues &amp; budget warnings</p>
        </div>
        {totalOpen > 0 ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#fde6ec] px-2.5 py-1 text-xs font-semibold text-brand-dark tabular-nums">
            <AlertTriangle size={13} aria-hidden />
            {n(totalOpen)} open
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#e3f5ec] px-2.5 py-1 text-xs font-semibold text-ok">
            <CheckCircle2 size={13} aria-hidden />
            All clear
          </span>
        )}
      </div>

      <div className="grid gap-3">
        {budgetRows.length > 0 && (
          <div className="rounded-xl bg-tint p-3">
            <p className="mb-1.5 text-xs font-semibold tracking-wide text-brand-dark uppercase">
              <Link href="/expense-report" className="hover:underline">Expense budgets to watch</Link>
            </p>
            <ul className="grid gap-1.5">
              {budgetRows.map((x) => (
                <li key={x.category} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-ink">
                    <b className="font-semibold">{x.category}</b> · {formatBDT(x.spent)} / {formatBDT(x.limit!)}
                  </span>
                  <Badge value={x.level === 'over' ? 'Over budget' : `${x.percent}%`} tone={x.level === 'over' ? 'bad' : 'warn'} />
                </li>
              ))}
            </ul>
          </div>
        )}

        {alertKeys.length > 0 && figures && (
          <div>
            <p className="mb-1 text-xs font-semibold tracking-wide text-body uppercase">Operational alerts</p>
            <ul className="grid gap-0.5">
              {alertKeys.map((k) => (
                <OpRow
                  key={k}
                  label={ALERTS[k][0]}
                  sub={ALERTS[k][2](figures.thresholds)}
                  value={figures.alerts[k]!}
                  href={ALERTS[k][1]}
                />
              ))}
            </ul>
          </div>
        )}

        {(todo.length > 0 || financeQueue.length > 0) && (
          <div className={alertKeys.length > 0 ? 'border-t border-line pt-3' : ''}>
            <p className="mb-1 text-xs font-semibold tracking-wide text-body uppercase">Store &amp; finance queue</p>
            <ul className="grid gap-0.5">
              {todo.map(([title, value, href]) => (
                <OpRow key={href} label={title} value={value ?? 0} href={href} />
              ))}
              {financeQueue.map((q) => (
                <OpRow key={q.href} label={q.label} sub={q.sub} value={q.count} href={q.href} />
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}

/* ---------- Daily Operations ---------- */

function DayCard({ title, c, badge }: { title: string; c: NonNullable<DashboardFiguresDTO['days']>['today']; badge: string }) {
  return (
    <Card className="flex flex-col justify-between">
      <div>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-ink">
              <Link href={`/orders?deliveryFrom=${c.day}&deliveryTo=${c.day}`} className="hover:text-brand">{title}</Link>
            </h3>
            <p className="text-xs text-body">Delivery date {day(c.day)}</p>
          </div>
          <span className="rounded-full bg-page px-2.5 py-0.5 text-xs font-semibold text-body">{badge}</span>
        </div>
        {c.value !== undefined && (
          <div className="mt-4 rounded-xl bg-tint px-3.5 py-2.5">
            <p className="text-xs font-medium text-body">Total dispatch value</p>
            <p className="mt-0.5 text-xl font-bold text-ink tabular-nums">{formatBDT(c.value)}</p>
          </div>
        )}
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3 text-center">
        {([['Customers', n(c.customers)], ['Invoices', n(c.invoices)], ['Units', n(c.units)]] as const).map(([l, v]) => (
          <div key={l} className="rounded-xl bg-page px-2 py-2">
            <dd className="text-base font-bold text-ink tabular-nums">{v}</dd>
            <dt className="mt-0.5 text-[11px] font-medium text-body">{l}</dt>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/* ---------- Monthly Summary & Store Mix ---------- */

function MonthSummary({ m, fullWidth }: { m: NonNullable<DashboardFiguresDTO['month']>; fullWidth?: boolean }) {
  const o = m.orders;
  const highlights: { label: string; value: string; href?: string }[] = [
    ...(m.deliveredAmount !== undefined ? [{ label: 'Delivered amount', value: formatBDT(m.deliveredAmount), href: `/reports/summary?from=${m.from}&to=${m.to}` }] : []),
    ...(o ? [{ label: 'Total orders', value: n(o.orders), href: `/orders?from=${m.from}&to=${m.to}` }] : []),
    ...(m.purchases ? [{ label: 'Purchase amount', value: formatBDT(m.purchases.amount), href: '/purchase-reports' }] : []),
  ];
  const details: [string, string][] = [
    ...(o ? [
      ['Total Customers', n(o.customers)],
      ['New Customers', n(o.newCustomers)],
      ['Order units', n(o.units)],
      ['Delivered units', n(o.deliveredUnits)],
      ['Rejected units', n(o.rejectedUnits)],
      ['Cancelled units', n(o.cancelledUnits)],
    ] as [string, string][] : []),
    ...(m.purchases ? [['Purchase units', n(m.purchases.units)] as [string, string]] : []),
  ];
  return (
    <Card className={fullWidth ? 'xl:col-span-12' : 'xl:col-span-7'}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-ink">Current month</h3>
          <p className="text-xs text-body">{day(m.from)} to {day(m.to)}</p>
        </div>
        {m.deliveredAmount !== undefined && (
          <Link href={`/reports/summary?from=${m.from}&to=${m.to}`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
            Monthly report <ArrowRight size={13} aria-hidden />
          </Link>
        )}
      </div>

      {highlights.length > 0 && (
        <dl className={`mb-4 grid gap-3 ${highlights.length === 1 ? 'grid-cols-1' : highlights.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          {highlights.map((h) => (
            <div key={h.label} className="min-w-0 rounded-2xl bg-tint px-4 py-3">
              <dt className="text-xs font-medium text-body">{h.label}</dt>
              <dd className="mt-1 text-xl font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
                {h.href ? <Link href={h.href} className="hover:text-brand">{h.value}</Link> : h.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {details.length > 0 && (
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {details.map(([l, v]) => (
            <div key={l} className="min-w-0 rounded-xl border border-line bg-white px-3 py-2.5">
              <dt className="truncate text-xs text-body">{l}</dt>
              <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

/* ---------- Merchandising & Catalog ---------- */

function TopList({ by, title, className = '' }: { by: 'category' | 'brand'; title: string; className?: string }) {
  const [range, setRange] = useState('all');
  const r = useData<Top[]>(`/admin/dashboard/top?by=${by}&range=${range}`);
  const maxRev = r.data?.length ? Math.max(...r.data.map((x) => Number(x.revenue)), 1) : 1;
  return (
    <Card className={`flex flex-col ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-ink">{title}</h3>
          <p className="text-xs text-body">Ranked by sales</p>
        </div>
        <Tabs value={range} onChange={setRange} label={`${title}, period`} />
      </div>
      <div className="flex-1">
        <State {...r}>
          {r.data && (r.data.length ? (
            <ol className="stagger grid gap-3">
              {r.data.map((t, idx) => {
                const width = Math.max(6, Math.round((Number(t.revenue) / maxRev) * 100));
                return (
                  <li key={(t.id ?? '') + t.name} className="grid gap-1.5">
                    <div className="flex items-center gap-2.5">
                      <span className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-page text-xs font-semibold text-brand-dark">
                        {t.image ? <Image src={t.image} alt="" fill sizes="36px" className="object-contain p-1" /> : initials(t.name)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">
                          <span className="mr-1.5 text-xs font-semibold text-body tabular-nums">{idx + 1}.</span>
                          {t.name}
                        </p>
                        <p className="text-xs text-body tabular-nums">{n(t.quantity)} sold</p>
                      </div>
                      <span className="text-sm font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(t.revenue)}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-page">
                      <div className="h-full origin-left animate-grow rounded-full bg-brand/80" style={{ width: `${width}%` }} />
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="py-8 text-center text-sm text-body">No sales in this period.</p>
          ))}
        </State>
      </div>
    </Card>
  );
}

function TopProducts({ className = 'xl:col-span-7' }: { className?: string }) {
  const [range, setRange] = useState('all');
  const r = useData<Top[]>(`/admin/dashboard/top?by=product&range=${range}`);
  const { can } = useAdmin();
  return (
    <Card className={className}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-ink">Top products</h3>
          <p className="text-xs text-body">Best-selling items by revenue</p>
        </div>
        <Tabs value={range} onChange={setRange} label="Top products, period" />
      </div>
      <State {...r}>
        {r.data && (
          <Table heads={['Item', 'Qty', 'Revenue']} empty="No sales in this period.">
            {r.data.map((t) => (
              <tr key={(t.id ?? '') + t.name}>
                <td>
                  <span className="flex items-center gap-3">
                    <span className="relative size-10 shrink-0 overflow-hidden rounded-xl bg-page">
                      {t.image && <Image src={t.image} alt="" fill sizes="40px" className="object-contain" />}
                    </span>
                    <span className="line-clamp-2 text-sm font-medium text-ink">
                      {t.id && can(P.PRODUCT_VIEW) ? <A href={`/products/${t.id}`}>{t.name}</A> : t.name}
                    </span>
                  </span>
                </td>
                <td className="whitespace-nowrap text-sm tabular-nums">× {n(t.quantity)}</td>
                <td className="text-sm font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(t.revenue)}</td>
              </tr>
            ))}
          </Table>
        )}
      </State>
    </Card>
  );
}

function CatalogStat({ icon: Icon, title, value, href, children }: { icon: LucideIcon; title: string; value: number; href?: string; children: React.ReactNode }) {
  return (
    <section className="panel group min-w-0 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_28px_rgb(42_7_18/.07)]">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold tracking-wide text-body uppercase">
            {href ? <Link href={href} className="hover:text-brand">{title}</Link> : title}
          </h3>
          <p className="mt-1 text-2xl leading-tight font-bold text-ink tabular-nums">{n(value)}</p>
        </div>
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-soft text-brand-dark transition-colors duration-200 group-hover:bg-brand group-hover:text-white">
          <Icon size={18} strokeWidth={1.8} aria-hidden />
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-2.5 text-xs text-body">
        {children}
      </div>
    </section>
  );
}

/* ---------- Main Executive Dashboard ---------- */

export function Dashboard() {
  const { user, can, overview: o, overviewError, reloadOverview } = useAdmin();
  useTitle('Dashboard');

  const [refresh, setRefresh] = useState(0);
  const reports = can(P.REPORT_VIEW);
  const canAccounts = can(P.ACCOUNT_VIEW);
  const canOrders = can(P.ORDER_VIEW);

  const figRes = useData<DashboardFiguresDTO>(refresh ? `/admin/dashboard/figures?refresh=1&request=${refresh}` : '/admin/dashboard/figures');
  const accRes = useData<AccountsOverviewDTO>(canAccounts ? '/admin/accounts/overview' : null);
  const budgetRes = useData<BudgetMonthDTO>(reports || can(P.EXPENSE_MANAGE) ? '/admin/expenses/budgets' : null);
  const recentRes = useData<D>(canOrders ? '/admin/dashboard' : null);

  const fig = figRes.data;
  const acc = accRes.data;
  const pay = o?.payments ?? [];
  const allRevenue = pay.reduce((s, p) => s + Number(p.revenue), 0);
  const allOrders = pay.reduce((s, p) => s + p.orders, 0);
  const hourBD = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Dhaka' }));
  const todayFormatted = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dhaka' });

  const todo = o
    ? ([['New requests', o.todo.requests, '/requests'], ['Reviews to approve', o.todo.reviews, '/reviews']] as const).filter((t) => t[1] !== null)
    : [];

  const handleRefresh = () => {
    setRefresh((c) => c + 1);
    reloadOverview();
    if (canAccounts) void accRes.reload();
    if (reports || can(P.EXPENSE_MANAGE)) void budgetRes.reload();
    if (canOrders) void recentRes.reload();
  };

  /* Build up to 4 balanced top KPI cards based on role permissions */
  const kpis: KpiProps[] = [];
  if (fig?.sold) {
    kpis.push({
      title: 'Value sold',
      value: formatBDT(fig.sold.today),
      icon: TrendingUp,
      href: `/reports/summary?from=${fig.day}&to=${fig.day}`,
      sub: (
        <>
          This month:{' '}
          <Link href={`/reports/summary?from=${fig.sold.monthFrom}&to=${fig.day}`} className="font-semibold text-ink hover:text-brand">
            {formatBDT(fig.sold.month)}
          </Link>
        </>
      ),
      badge: <span className="rounded-full bg-page px-2 py-0.5 text-[11px] font-semibold text-body">Today</span>,
    });
  }
  if (acc) {
    kpis.push({
      title: 'Cash & wallets',
      value: formatBDT(acc.walletTotal),
      icon: Wallet,
      href: '/accounts/wallets',
      sub: `${n(acc.wallets.length)} active ${acc.wallets.length === 1 ? 'wallet' : 'wallets'}`,
      badge: acc.unplaced > 0 ? <Pill tone="warn">{acc.unplaced} unplaced</Pill> : <Link href="/accounts" className="font-semibold text-brand hover:underline">Overview</Link>,
    });
  }
  if (acc?.profit) {
    const loss = acc.profit.netProfit.startsWith('-');
    kpis.push({
      title: 'Net profit (MTD)',
      value: formatBDT(acc.profit.netProfit),
      icon: Landmark,
      href: '/net-profit',
      tone: loss ? 'bad' : 'good',
      sub: acc.profit.margin !== null ? `${acc.profit.margin}% margin on ${formatBDT(acc.profit.netSale)}` : 'No delivered sales yet this month',
      badge: acc.expenses ? <span className="tabular-nums">Exp {formatBDT(acc.expenses.spent)}</span> : undefined,
    });
  }
  if (acc && (acc.receivables || acc.payables)) {
    kpis.push({
      title: 'To receive',
      value: acc.receivables ? formatBDT(acc.receivables.total) : '—',
      icon: CreditCard,
      href: '/receivable-report',
      sub: acc.payables ? (
        <>
          To pay suppliers:{' '}
          <Link href="/payable-report" className="font-semibold text-ink hover:text-brand">
            {formatBDT(acc.payables.toPay)}
          </Link>
        </>
      ) : (
        'Delivery partners & Pathao'
      ),
    });
  }
  /* Fallbacks for roles without Accounts access so the top strip stays rich and balanced */
  if (kpis.length < 4 && fig?.orders) {
    const t = fig.orders.today;
    kpis.push({
      title: 'Delivered today',
      value: n(t.delivered),
      icon: ShoppingBag,
      href: `/orders?entered=DELIVERED,PARTIAL_DELIVERY&enteredFrom=${fig.day}&enteredTo=${fig.day}`,
      sub: `${n(t.pending)} new pending · ${n(t.confirmed)} confirmed`,
    });
  }
  if (kpis.length < 4 && fig?.days) {
    kpis.push({
      title: 'Due today',
      value: fig.days.today.value !== undefined ? formatBDT(fig.days.today.value) : `${n(fig.days.today.invoices)} invoices`,
      icon: Truck,
      href: `/orders?deliveryFrom=${fig.days.today.day}&deliveryTo=${fig.days.today.day}`,
      sub: `${n(fig.days.today.customers)} customers · ${n(fig.days.today.units)} units`,
    });
  }
  if (kpis.length < 4 && fig?.days) {
    kpis.push({
      title: 'Due tomorrow',
      value: fig.days.tomorrow.value !== undefined ? formatBDT(fig.days.tomorrow.value) : `${n(fig.days.tomorrow.invoices)} invoices`,
      icon: CalendarClock,
      href: `/orders?deliveryFrom=${fig.days.tomorrow.day}&deliveryTo=${fig.days.tomorrow.day}`,
      sub: `${n(fig.days.tomorrow.customers)} customers · ${n(fig.days.tomorrow.units)} units`,
    });
  }

  const hasDailyOps = !!(fig?.orders || fig?.days);
  const hasMonthlyOrMix = !!(fig?.month || reports);
  const hasActionCenter = !!(
    (fig && Object.keys(fig.alerts).length > 0) ||
    todo.length > 0 ||
    (budgetRes.data?.rows.some((x) => x.level === 'warn' || x.level === 'over')) ||
    (acc && ((can(P.ADVANCE_VERIFY) && acc.pendingAdvances.count > 0) || (can(P.ORDER_REFUND) && acc.pendingRefunds.count > 0) || acc.unplaced > 0))
  );

  return (
    <div className="grid gap-6 pb-4">
      {/* ---------- 0. Executive Command Header ---------- */}
      <header className="relative isolate overflow-hidden rounded-(--radius-card) bg-white px-5 py-4 shadow-[0_1px_2px_rgb(42_7_18/.04),0_0_0_1px_rgb(42_7_18/.03)]">
        <Mark className="bloom pointer-events-none absolute top-1/2 right-[22%] -z-10 w-44 -translate-y-1/2 rotate-[14deg] text-brand opacity-[.10] max-md:hidden" />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl leading-tight font-bold text-ink sm:text-2xl">
              Good {hourBD < 12 ? 'morning' : hourBD < 17 ? 'afternoon' : 'evening'}, {user.name}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-body">
              <span>{todayFormatted}</span>
              <span aria-hidden className="text-edge">•</span>
              <span role="status">
                {fig
                  ? `Figures updated at ${hhmm(fig.updatedAt)} (cached ${plural(fig.cacheSeconds / 60, 'min')})`
                  : figRes.error
                    ? 'Figures unavailable'
                    : 'Updating figures…'}
              </span>
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-outline btn-sm" disabled={!fig} onClick={handleRefresh}>
              <RefreshCw size={15} aria-hidden className={!fig ? 'animate-spin' : ''} />
              Refresh
            </button>
            {canAccounts && (
              <Link href="/accounts" className="btn btn-outline btn-sm">
                <Landmark size={15} aria-hidden />
                Accounts
              </Link>
            )}
            {can(P.PRODUCT_VIEW) && (
              <Link href="/inventory" className="btn btn-outline btn-sm">
                <Boxes size={15} aria-hidden />
                Inventory
              </Link>
            )}
            {can(P.ORDER_CREATE) && (
              <Link href="/orders/new" className="btn btn-sm">
                <Plus size={15} aria-hidden />
                New order
              </Link>
            )}
          </div>
        </div>
      </header>

      {o && !o.emailReady && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-2xl border border-brand/20 bg-soft px-4 py-3 text-sm text-ink">
          <AlertTriangle size={16} aria-hidden className="shrink-0 text-brand-dark" />
          <span>Customer emails are not configured yet. Set <code className="font-semibold">MAIL_DRIVER=smtp</code> and <code className="font-semibold">SMTP_URL</code> on the server.</span>
        </div>
      )}

      {/* ---------- 1. Executive Summary (KPI Strip + Monthly Target) ---------- */}
      <section aria-labelledby="dash-exec-heading" className="grid gap-4">
        <h2 id="dash-exec-heading" className="sr-only">Executive summary</h2>
        <State {...figRes}>
          {fig && kpis.length > 0 && (
            <div className={`stagger grid grid-cols-1 gap-4 sm:grid-cols-2 ${kpis.length >= 4 ? 'xl:grid-cols-4' : kpis.length === 3 ? 'xl:grid-cols-3' : 'xl:grid-cols-2'}`}>
              {kpis.slice(0, 4).map((k) => <KpiCard key={k.title} {...k} />)}
            </div>
          )}
        </State>
        <TargetBar />
      </section>

      {/* ---------- 2. Revenue & Action Center ---------- */}
      {(reports || hasActionCenter) && (
        <section>
          <SectionHead
            title={reports && hasActionCenter ? 'Revenue & action center' : reports ? 'Revenue trend' : 'Action center'}
            subtitle={reports ? 'Order revenue trajectory alongside operational alerts and pending queues' : 'Operational alerts and pending queues requiring attention'}
          />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {reports && <SalesCard fullWidth={!hasActionCenter} />}
            {hasActionCenter && (
              <ActionCenter
                figures={fig}
                budgets={budgetRes.data}
                accounts={acc}
                todo={todo}
                can={can}
                fullWidth={!reports}
              />
            )}
          </div>
        </section>
      )}

      {/* ---------- 3. Daily Operations & Fulfillment ---------- */}
      {hasDailyOps && fig && (
        <section>
          <SectionHead
            title="Daily operations"
            subtitle="Live order movement today and scheduled dispatch workload for today & tomorrow"
            action={canOrders && <Link href="/orders" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">Manage orders <ArrowRight size={13} aria-hidden /></Link>}
          />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {fig.orders && (
              <Card>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-ink">Orders today</h3>
                    <p className="text-xs text-body">Moved into status on {day(fig.day)}</p>
                  </div>
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-soft text-brand-dark">
                    <ShoppingBag size={16} aria-hidden />
                  </span>
                </div>
                <ul className="grid gap-0.5">
                  {TODAY.map(([k, l, q, dot]) => (
                    <OpRow
                      key={k}
                      label={l}
                      dot={dot}
                      value={fig.orders!.today[k]}
                      href={`/orders?entered=${q}&enteredFrom=${fig.day}&enteredTo=${fig.day}`}
                    />
                  ))}
                </ul>
              </Card>
            )}

            {fig.orders && (
              <Card>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-ink">Delivery tomorrow</h3>
                    <p className="text-xs text-body">Scheduled for {day(fig.orders.tomorrow.day)}</p>
                  </div>
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-soft text-brand-dark">
                    <CalendarClock size={16} aria-hidden />
                  </span>
                </div>
                {fig.orders.tomorrow.rows.length ? (
                  <ul className="grid gap-0.5">
                    {fig.orders.tomorrow.rows.map((x) => (
                      <OpRow
                        key={x.status}
                        label={x.status === 'AWAITING_PAYMENT' ? 'Awaiting payment' : label(x.status)}
                        value={x.count}
                        href={`/orders?${x.status === 'AWAITING_PAYMENT' ? 'awaiting=1' : `status=${x.status}`}&deliveryFrom=${fig.orders!.tomorrow.day}&deliveryTo=${fig.orders!.tomorrow.day}`}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="rounded-xl bg-page px-3 py-6 text-center text-sm text-body">No orders scheduled for tomorrow.</p>
                )}
              </Card>
            )}

            {fig.days && <DayCard title="Today's deliveries" c={fig.days.today} badge="Today" />}
            {fig.days && <DayCard title="Tomorrow's deliveries" c={fig.days.tomorrow} badge="Tomorrow" />}
          </div>
        </section>
      )}

      {/* ---------- 4. Monthly Performance & Payment Mix ---------- */}
      {hasMonthlyOrMix && (
        <section>
          <SectionHead
            title="Monthly performance & store mix"
            subtitle="Month-to-date order & purchase volume alongside all-time payment channel breakdown"
          />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {fig?.month && <MonthSummary m={fig.month} fullWidth={!reports} />}
            {reports && (
              <Card className={fig?.month ? 'xl:col-span-5' : 'xl:col-span-12'}>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-ink">Store totals</h3>
                    <p className="text-xs text-body">All-time sales by payment channel</p>
                  </div>
                  {canOrders && (
                    <Link href="/orders" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
                      All orders <ArrowRight size={13} aria-hidden />
                    </Link>
                  )}
                </div>

                {o && (
                  <div className="grid gap-4">
                    <div className="rounded-2xl bg-tint px-4 py-3">
                      <p className="text-xs font-medium text-body">Total sales, all time</p>
                      <p className="mt-0.5 text-[26px] leading-8 font-bold text-ink tabular-nums">{formatBDT(allRevenue.toFixed(2))}</p>
                    </div>

                    {pay.length ? (
                      <ul className="grid gap-3">
                        {pay.map((p) => {
                          const share = allRevenue ? Math.round((Number(p.revenue) / allRevenue) * 100) : 0;
                          return (
                            <li key={p.method}>
                              <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
                                <span className="font-semibold text-ink">{METHOD[p.method] ?? p.method}</span>
                                <span className="text-body tabular-nums">
                                  {formatBDT(p.revenue)} · {n(p.orders)} {p.orders === 1 ? 'order' : 'orders'} · <b className="text-ink">{share}%</b>
                                </span>
                              </div>
                              <span className="block h-2 overflow-hidden rounded-full bg-page">
                                <span className="block h-full origin-left animate-grow rounded-full bg-brand" style={{ width: `${share}%` }} />
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-sm text-body">No sales recorded yet.</p>
                    )}

                    <dl className="grid grid-cols-3 gap-2 border-t border-line pt-3 text-center">
                      {[
                        ['Active products', n(o.products.active)],
                        [o.rating.count ? `Rating (${n(o.rating.count)})` : 'Rating', o.rating.average ? o.rating.average.toFixed(1) : '—'],
                        ['Orders', n(allOrders)],
                      ].map(([l, v]) => (
                        <div key={l} className="rounded-xl bg-page px-2 py-2.5">
                          <dd className="text-lg font-bold text-ink tabular-nums">{v}</dd>
                          <dt className="mt-0.5 truncate text-[11px] font-medium text-body">{l}</dt>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </Card>
            )}
          </div>
        </section>
      )}

      {/* ---------- 5. Merchandising & Catalog ---------- */}
      <section>
        <SectionHead
          title="Merchandising & catalog"
          subtitle="Top-performing products, categories, brands and active directory counts"
          action={can(P.REPORT_VIEW) && <Link href="/reports/merchandise" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">Full report <ArrowRight size={13} aria-hidden /></Link>}
        />
        <div className="grid gap-4">
          {reports && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <TopList by="category" title="Top categories" />
              <TopList by="brand" title="Top brands" />
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {reports && <TopProducts className="xl:col-span-7" />}
            <div className={reports ? 'xl:col-span-5' : 'xl:col-span-12'}>
              <State data={o} error={overviewError} reload={reloadOverview}>
                {o && (
                  <div className={`stagger grid h-full grid-cols-1 gap-4 sm:grid-cols-2 ${reports ? '' : 'xl:grid-cols-4'}`}>
                    <CatalogStat icon={Users} title="Total customers" value={o.customers.total} href={can(P.CUSTOMER_VIEW) ? '/customers' : undefined}>
                      <span className="inline-flex items-center gap-1.5">New 30d <Pill>{n(o.customers.recent)}</Pill></span>
                      {!!o.customers.top?.length && (
                        <span className="ml-auto flex items-center gap-1.5">
                          <span className="sr-only">Top customers: {o.customers.top.map((c) => c.name).join(', ')}</span>
                          <span aria-hidden className="flex -space-x-2">
                            {o.customers.top.slice(0, 4).map((c, i) => (
                              <span key={i} title={`${c.name}, ${c.orders} orders`} className="grid size-7 place-items-center rounded-full border-2 border-white bg-soft text-[11px] font-semibold text-brand-dark">
                                {initials(c.name)}
                              </span>
                            ))}
                          </span>
                        </span>
                      )}
                    </CatalogStat>

                    <CatalogStat icon={Package} title="Total products" value={o.products.active + o.products.drafts} href={can(P.PRODUCT_VIEW) ? '/products' : undefined}>
                      <span className="inline-flex items-center gap-1.5">Active <Pill>{n(o.products.active)}</Pill></span>
                      <span className="inline-flex items-center gap-1.5">Drafts <Pill tone="muted">{n(o.products.drafts)}</Pill></span>
                    </CatalogStat>

                    <CatalogStat icon={LayoutGrid} title="Total categories" value={o.categories.total} href={can(P.PRODUCT_VIEW) ? '/categories' : undefined}>
                      <span className="inline-flex items-center gap-1.5">In menu <Pill>{n(o.categories.inMenu)}</Pill></span>
                      <span className="inline-flex items-center gap-1.5">Hidden <Pill tone="muted">{n(o.categories.total - o.categories.inMenu)}</Pill></span>
                    </CatalogStat>

                    <CatalogStat icon={Award} title="Total brands" value={o.brands.total} href={can(P.PRODUCT_VIEW) ? '/brands' : undefined}>
                      <span className="inline-flex items-center gap-1.5">Featured <Pill>{n(o.brands.featured)}</Pill></span>
                      <span className="inline-flex items-center gap-1.5">Others <Pill tone="muted">{n(o.brands.total - o.brands.featured)}</Pill></span>
                    </CatalogStat>
                  </div>
                )}
              </State>
            </div>
          </div>
        </div>
      </section>

      {/* ---------- 6. Recent Orders ---------- */}
      {canOrders && (
        <section>
          <SectionHead
            title="Recent orders"
            subtitle="Latest incoming orders placed across storefront and admin"
            action={<Link href="/orders" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">View all orders <ArrowRight size={13} aria-hidden /></Link>}
          />
          <State {...recentRes}>
            {recentRes.data && (
              <Table heads={['Order', 'Placed', 'Status', 'Payment', 'Total']} empty="No orders yet.">
                {recentRes.data.recentOrders.map((x) => (
                  <tr key={x.id}>
                    <td><A href={`/orders/${x.id}`}>{x.orderNumber}</A></td>
                    <td className="whitespace-nowrap text-sm">{date(x.placedAt)}</td>
                    <td>{isUnpaidOnline(x) ? <Badge value="Awaiting payment" tone="warn" /> : <Badge value={x.status} />}</td>
                    <td>
                      <span className="block text-sm font-medium text-ink">{METHOD[x.paymentMethod] ?? x.paymentMethod}</span>
                      <span className={`text-xs font-semibold ${x.paymentStatus === 'PAID' ? 'text-ok' : 'text-body'}`}>{label(x.paymentStatus)}</span>
                    </td>
                    <td className="font-semibold whitespace-nowrap text-ink tabular-nums">{formatBDT(x.grandTotal)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </State>
        </section>
      )}
    </div>
  );
}
