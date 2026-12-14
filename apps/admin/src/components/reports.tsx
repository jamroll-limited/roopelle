'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import { formatBDT } from '@roopelle/shared/money';
import type { AreaReportDTO, AreaTotalsDTO, SummaryReportDTO } from '@roopelle/shared';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useAdmin } from './shell';
import { Denied, download } from './supplier-payments';
import { A, Head, State, SyncInput, Table, useData, useListState } from './ui';

const RANGE = ['from', 'to'] as const;

/** First and last day, kept in the URL. Empty means this month so far. */
export function Days({ children }: { children?: React.ReactNode }) {
  const s = useListState(); const filtered = RANGE.some((k) => s.get(k));
  return <form role="search" className="panel no-print mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); s.set(Object.fromEntries(RANGE.map((k) => [k, String(f.get(k) ?? '').trim()]))); }}>
    <div className="w-40"><label className="label" htmlFor="r-from">From</label><SyncInput id="r-from" type="date" name="from" value={s.get('from')} className="field" /></div>
    <div className="w-40"><label className="label" htmlFor="r-to">To</label><SyncInput id="r-to" type="date" name="to" value={s.get('to')} className="field" /></div>
    {children}
    <button className="btn">Apply</button>
    {filtered && <button type="button" className="btn btn-outline" onClick={() => s.set({ from: '', to: '' })}>This month</button>}
  </form>;
}

export function Export({ url, name }: { url: string; name: string }) {
  const { notify } = useAdmin(); const [exporting, setExporting] = useState(false);
  return <button type="button" className="btn btn-outline btn-sm" disabled={exporting} onClick={async () => { setExporting(true); try { await download(url, name); } catch (e) { notify((e as Error).message); } finally { setExporting(false); } }}><Download size={16} aria-hidden />Export CSV</button>;
}

/** "+৳1,200.00" / "−৳300.00"; the sign shows direction at a glance. */
const signed = (v: string) => (v.startsWith('-') ? `−${formatBDT(v.slice(1))}` : `${Number(v) > 0 ? '+' : ''}${formatBDT(v)}`);
const pct = (v: string | null) => (v === null ? '—' : `${Number(v) > 0 ? '+' : v.startsWith('-') ? '−' : ''}${v.replace('-', '')}%`);

function Cells({ x }: { x: AreaTotalsDTO }) {
  return <><td>{x.orders}</td><td className="whitespace-nowrap">{formatBDT(x.sold)}</td><td>{x.previousOrders}</td><td className="whitespace-nowrap">{formatBDT(x.previousSold)}</td><td className="whitespace-nowrap">{signed(x.change)}</td><td className="whitespace-nowrap">{pct(x.changePercent)}</td></>;
}

/**
 * Sold value by Division, then its Districts, then the Police stations of one District, for the chosen days beside the same number of days right before.
 * The Order team (Area-wise only) and anyone who sees reports may open it.
 */
export function AreaReport() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_AREA) || can(P.REPORT_VIEW); const s = useListState();
  const query = new URLSearchParams([...RANGE, 'divisionId', 'districtId'].flatMap((k): [string, string][] => (s.get(k) ? [[k, s.get(k)]] : []))).toString();
  const r = useData<AreaReportDTO>(allowed ? `/admin/reports/area?${query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Area-wise report" what="see sales by area" />;
  const days = new URLSearchParams(RANGE.flatMap((k): [string, string][] => (s.get(k) ? [[k, s.get(k)]] : []))).toString();
  const link = (extra: Record<string, string>) => `/reports/area?${new URLSearchParams([...Object.entries(extra), ...new URLSearchParams(days)])}`;
  const next = (id: string | null) => (id === null || !d ? null : d.level === 'DIVISION' ? link({ divisionId: id }) : d.level === 'DISTRICT' ? link({ districtId: id }) : null);
  const heads = d ? [d.level === 'DIVISION' ? 'Division' : d.level === 'DISTRICT' ? 'District' : 'Police station', 'Orders', 'Sold', `Orders ${d.previousFrom} to ${d.previousTo}`, `Sold ${d.previousFrom} to ${d.previousTo}`, 'Change', 'Change %'] : [];
  return <><Head title="Area-wise report"><Export url={`/api/v1/admin/reports/area/export.csv?${query}`} name={`area-wise-${d?.level.toLowerCase() ?? 'division'}.csv`} /></Head>
    <Days />
    <State {...r}>{d && <>
      <nav aria-label="Area" className="mb-4 flex flex-wrap items-center gap-2 text-sm"><A href={link({})}>All Divisions</A>
        {d.division && <>{' / '}{d.district ? <A href={link({ divisionId: d.division.id })}>{d.division.name}</A> : <b className="text-ink">{d.division.name}</b>}</>}
        {d.district && <>{' / '}<b className="text-ink">{d.district.name}</b></>}
        <span className="ml-auto">Delivered orders, {d.from} to {d.to}, against {d.previousFrom} to {d.previousTo}</span></nav>
      <Table heads={heads} empty="No delivered orders in these days.">{d.rows.length ? [
        ...d.rows.map((x) => { const to = next(x.id); return <tr key={x.id ?? 'none'}><td>{to ? <A href={to}>{x.name}</A> : x.name}</td><Cells x={x} /></tr>; }),
        <tr key="total" className="font-semibold text-ink"><td>Total</td><Cells x={d.totals} /></tr>,
      ] : []}</Table>
    </>}</State></>;
}

/** Everything the business did in the chosen days, one section each; every figure comes from the list it is named for. */
export function MonthlySummary() {
  const { can } = useAdmin(); const allowed = can(P.REPORT_VIEW); const s = useListState();
  const query = new URLSearchParams(RANGE.flatMap((k): [string, string][] => (s.get(k) ? [[k, s.get(k)]] : []))).toString();
  const r = useData<SummaryReportDTO>(allowed ? `/admin/reports/summary?${query}` : null); const d = r.data;
  if (!allowed) return <Denied title="Monthly summary" what="see reports" />;
  const sections = d ? [...new Set(d.rows.map((x) => x.section))] : [];
  return <><Head title="Monthly summary"><Export url={`/api/v1/admin/reports/summary/export.csv?${query}`} name={`monthly-summary${d ? `-${d.from}-to-${d.to}` : ''}.csv`} /></Head>
    <Days />
    <State {...r}>{d && <>
      <p className="mb-4 text-sm">Figures for {d.from} to {d.to}, Bangladesh time.</p>
      <div className="grid gap-6">{sections.map((sec) => <section key={sec} aria-labelledby={`sum-${sec}`}>
        <h2 id={`sum-${sec}`} className="mb-2 text-lg font-semibold text-ink">{sec}</h2>
        <Table heads={['Figure', 'Quantity', 'Value']} empty="Nothing here.">{d.rows.filter((x) => x.section === sec).map((x) => <tr key={x.label}><td>{x.label}</td><td>{x.quantity ?? '—'}</td><td className="whitespace-nowrap">{x.value === null ? '—' : formatBDT(x.value)}</td></tr>)}</Table>
      </section>)}</div>
    </>}</State></>;
}
