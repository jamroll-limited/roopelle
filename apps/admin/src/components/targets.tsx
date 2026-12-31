'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { TargetCandidateDTO, TargetFiguresDTO, TargetProgressDTO } from '@roopelle/shared';
import Link from 'next/link';
import { api } from '@/lib/client';
import { monthName } from './expense-setup';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Denied } from './supplier-payments';
import { Head, State, Table, useData, useListState } from './ui';

const pct = (v: number) => `${v.toLocaleString('en', { maximumFractionDigits: 1 })}%`;
const orders = (n: number) => `${n} ${n === 1 ? 'order' : 'orders'}`;
const KIND = { ORDER_TEAM: 'Order team', DELIVERY_MAN: 'Delivery man' };

/** The bar stops at 100%; the percent beside it does not, so a beaten Target still shows by how much. */
function Bar({ label, percent }: { label: string; percent: number }) {
  return <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(percent))} className="h-2.5 overflow-hidden rounded-full bg-soft"><div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${Math.min(100, percent)}%` }} /></div>;
}

/** One Target's numbers: sold so far, the goal, the bar, and what is left per remaining day. */
function Progress({ f, daysLeft }: { f: TargetFiguresDTO; daysLeft: number }) {
  const left = Number(f.left) > 0;
  return <div className="grid gap-2">
    <p className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="text-[28px] leading-9 font-semibold text-ink tabular-nums">{formatBDT(f.achieved)}</span><span className="text-xl font-semibold text-brand tabular-nums">{pct(f.percent)}</span></p>
    <Bar label="Sales Target" percent={f.percent} />
    <p className="text-sm">of {formatBDT(f.salesValue)}. {left ? `${formatBDT(f.left)} to go${daysLeft ? `, ${formatBDT(f.perDay)} a day over ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}` : ''}.` : 'Target met.'}</p>
    {f.orderCount !== null && f.orderPercent !== null && <div className="mt-2 grid gap-2 border-t border-line pt-3">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="text-lg font-semibold text-ink tabular-nums">{orders(f.delivered)}</span><span className="font-semibold text-brand tabular-nums">{pct(f.orderPercent)}</span></p>
      <Bar label="Order Target" percent={f.orderPercent} />
      <p className="text-sm">of {f.orderCount}. {f.ordersLeft ? `${f.ordersLeft} to go${daysLeft ? `, ${f.ordersPerDay} a day` : ''}.` : 'Target met.'}</p>
    </div>}
  </div>;
}

/** Dashboard panel: the month total for a Manager, the Employee's own split for everyone else. Shows nothing when there is no Target to show. */
export function TargetBar() {
  const { can } = useAdmin(); const allowed = can(P.TARGET_MANAGE) || can(P.DASHBOARD_VIEW);
  const r = useData<TargetProgressDTO>(allowed ? '/admin/targets/progress' : null); const p = r.data;
  if (!allowed) return null;
  const f = p?.target?.total ?? p?.target?.splits[0];
  if (!r.error && !p) return null;
  if (!r.error && p && !f && !p.canManage) return null;
  const hasOrders = !!(f && f.orderCount !== null && f.orderPercent !== null);
  const left = f ? Number(f.left) > 0 : false;
  return <State {...r}>{p && (f || p.canManage) && <section className="panel min-w-0 border-l-4 border-l-brand">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h3 className="text-base font-semibold text-ink">{p.canManage ? 'Monthly target' : 'Your target'}</h3>
        <span className="text-sm text-body">{monthName(p.month)} · {p.daysLeft} of {p.daysInMonth} {p.daysLeft === 1 ? 'day' : 'days'} left</span>
      </div>
      {p.canManage && can(P.TARGET_MANAGE) && <Link href={`/targets?month=${p.month}`} className="btn btn-soft btn-sm">{f ? 'Target details' : 'Set target'}</Link>}
    </div>
    {f ? <div className={`mt-4 grid gap-4 ${hasOrders ? 'lg:grid-cols-2 lg:gap-6' : ''}`}>
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-xs font-semibold tracking-wide text-body uppercase">Sales target</span>
          <span className="text-base font-bold text-brand tabular-nums">{pct(f.percent)}</span>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-2xl leading-tight font-bold text-ink tabular-nums">{formatBDT(f.achieved)}</span>
          <span className="text-sm text-body">of {formatBDT(f.salesValue)}</span>
        </div>
        <Bar label="Sales Target" percent={f.percent} />
        <p className="text-xs text-body">{left ? `${formatBDT(f.left)} remaining${p.daysLeft ? ` · ${formatBDT(f.perDay)}/day pace needed` : ''}` : 'Sales target achieved.'}</p>
      </div>
      {hasOrders && <div className="grid gap-1.5 border-t border-line pt-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-xs font-semibold tracking-wide text-body uppercase">Order target</span>
          <span className="text-base font-bold text-brand tabular-nums">{pct(f.orderPercent!)}</span>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-2xl leading-tight font-bold text-ink tabular-nums">{orders(f.delivered)}</span>
          <span className="text-sm text-body">of {f.orderCount}</span>
        </div>
        <Bar label="Order Target" percent={f.orderPercent!} />
        <p className="text-xs text-body">{f.ordersLeft ? `${f.ordersLeft} orders remaining${p.daysLeft ? ` · ${f.ordersPerDay}/day pace needed` : ''}` : 'Order target achieved.'}</p>
      </div>}
    </div> : <p className="mt-2 text-sm text-body">No target is set for {monthName(p.month)} yet.</p>}
  </section>}</State>;
}

/** The month's rows: every Employee who can take a split, plus any already holding one who no longer can. */
const splitRows = (p: TargetProgressDTO) => {
  const rows: TargetCandidateDTO[] = [...(p.candidates ?? [])];
  for (const s of p.target?.splits ?? []) if (!rows.some((c) => c.employeeId === s.employeeId)) rows.push(s);
  return rows;
};

function TargetForm({ p, onSaved }: { p: TargetProgressDTO; onSaved: () => Promise<void> }) {
  const { notify } = useAdmin(); const t = p.target; const rows = splitRows(p); const mine = new Map((t?.splits ?? []).map((s) => [s.employeeId, s]));
  return <section className="panel max-w-2xl"><h2 className="mb-1 text-lg">{t ? 'Change the target' : 'Set the target'}</h2><p className="mb-4 text-sm">Sold means delivered value minus returns, counted on the delivery day. The splits do not have to add up to the month total.</p>
    <Form key={`${p.month}-${t?.updatedAt ?? 'new'}`} submit="Save target" onSubmit={async (v) => {
      const splits = rows.filter((c) => v[`${c.employeeId}.salesValue`]).map((c) => ({ employeeId: c.employeeId, salesValue: v[`${c.employeeId}.salesValue`], orderCount: v[`${c.employeeId}.orderCount`] ? Number(v[`${c.employeeId}.orderCount`]) : null }));
      await api(`/admin/targets/${p.month}`, 'PUT', { salesValue: v.salesValue, orderCount: v.orderCount ? Number(v.orderCount) : null, splits });
      notify('Target saved'); await onSaved();
    }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="salesValue" label="Month sales target (BDT)" inputMode="decimal" defaultValue={t?.total?.salesValue ?? ''} />
        <Field name="orderCount" label="Month order target" type="number" min={1} step={1} optional defaultValue={t?.total?.orderCount ?? ''} />
      </div>
      <h3 className="text-base">Splits</h3>
      {rows.length ? rows.map((c) => <fieldset key={c.employeeId} className="grid grid-cols-1 gap-3 rounded-2xl border border-line p-4 sm:grid-cols-2">
        <legend className="px-1 font-semibold text-ink">{c.name} <span className="text-sm font-normal text-body">{KIND[c.kind]}</span></legend>
        <Field name={`${c.employeeId}.salesValue`} label="Sales target (BDT)" inputMode="decimal" optional defaultValue={mine.get(c.employeeId)?.salesValue ?? ''} />
        <Field name={`${c.employeeId}.orderCount`} label="Order target" type="number" min={1} step={1} optional defaultValue={mine.get(c.employeeId)?.orderCount ?? ''} />
      </fieldset>) : <p>No Employee can be given a split yet. Order team staff and Delivery men appear here.</p>}
      <p className="text-sm">An Employee with no sales amount gets no split.</p>
    </Form></section>;
}

export function Targets() {
  const { can } = useAdmin(); const allowed = can(P.TARGET_MANAGE); const s = useListState(); const month = s.get('month');
  const r = useData<TargetProgressDTO>(allowed ? `/admin/targets/progress${month ? `?month=${month}` : ''}` : null); const p = r.data; const t = p?.target;
  if (!allowed) return <Denied title="Targets" what="manage targets" />;
  return <><Head title="Targets"><input type="month" aria-label="Month" className="field w-44" value={month || p?.month || ''} onChange={(e) => e.target.value && s.set({ month: e.target.value })} /></Head>
    <State {...r}>{p && <div className="grid gap-4">
      <p>{monthName(p.month)}: {p.locked ? 'this month is over, so its target can no longer be changed.' : `${p.daysLeft} of ${p.daysInMonth} days left, today included.`}</p>
      {t?.total ? <section className="panel max-w-2xl"><h2 className="mb-3 text-base font-semibold text-ink">Month total</h2><Progress f={t.total} daysLeft={p.daysLeft} />
        {t.splitsTotal !== undefined && <p className="mt-3 text-sm">Splits add up to {formatBDT(t.splitsTotal)}{t.difference !== undefined && Number(t.difference) !== 0 && <>, {formatBDT(t.difference.replace('-', ''))} {t.difference.startsWith('-') ? 'over' : 'under'} the month total</>}.</p>}</section> : p.locked && <p className="panel">No target was set for this month.</p>}
      {!!t?.splits.length && <Table heads={['Employee', 'Sales target', 'Sold', 'Progress', 'To go', 'Per day']} empty="">{t.splits.map((x) => <tr key={x.employeeId}>
        <td>{x.name}<span className="block text-sm text-body">{KIND[x.kind]}</span></td>
        <td className="tabular-nums">{formatBDT(x.salesValue)}{x.orderCount !== null && <span className="block text-sm">{orders(x.orderCount)}</span>}</td>
        <td className="tabular-nums">{formatBDT(x.achieved)}<span className="block text-sm">{orders(x.delivered)}</span></td>
        <td className="min-w-32"><Bar label={`${x.name} sales Target`} percent={x.percent} /><span className="text-sm">{pct(x.percent)}</span></td>
        <td className="tabular-nums">{formatBDT(x.left)}{x.ordersLeft !== null && <span className="block text-sm">{orders(x.ordersLeft)}</span>}</td>
        <td className="tabular-nums">{formatBDT(x.perDay)}{x.ordersPerDay !== null && <span className="block text-sm">{orders(x.ordersPerDay)} a day</span>}</td>
      </tr>)}</Table>}
      {!p.locked && <TargetForm p={p} onSaved={r.reload} />}
    </div>}</State></>;
}
