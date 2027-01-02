'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { CashFlowDTO } from '@roopelle/shared';
import { Table as TableIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Table } from './ui';

export interface SalesPoint { date: string; future: boolean; revenue: string; orders: number; previous: string }
export const compact = (n: number) => (n >= 100_000 ? `৳${+(n / 100_000).toFixed(1)}L` : n >= 1000 ? `৳${+(n / 1000).toFixed(1)}k` : `৳${Math.round(n)}`);
/** A round axis maximum, so gridlines land on clean numbers. */
function niceMax(v: number) { if (v <= 0) return 1000; const p = 10 ** Math.floor(Math.log10(v)); for (const m of [1, 2, 4, 5, 8, 10]) if (v <= m * p) return m * p; return 10 * p; }
/** Follows the width of the box it is put on. */
function useWidth(first: number) {
  const box = useRef<HTMLDivElement>(null); const [w, setW] = useState(first);
  useEffect(() => { const e = box.current; if (!e) return; const o = new ResizeObserver(() => setW(Math.max(260, e.clientWidth))); o.observe(e); return () => o.disconnect(); }, []);
  return [box, w] as const;
}
/** Left and right arrow keys walk through the points of a chart. */
const arrows = (count: number, setAt: React.Dispatch<React.SetStateAction<number | null>>) => (e: React.KeyboardEvent) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setAt((v) => Math.max(0, Math.min(count - 1, (v ?? -1) + (e.key === 'ArrowRight' ? 1 : -1)))); } };
const orders = (n: number) => `${n} ${n === 1 ? 'order' : 'orders'}`;
/** Three steps of a round size that reach `v`, so four gridlines land on clean numbers. */
function niceStep(v: number, steps: number) { if (v <= 0) return 1000; const raw = v / steps; const p = 10 ** Math.floor(Math.log10(raw)); return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => raw <= m * p * 1.0000001) ?? 10) * p; }

/** Sales as bars, one per day or month. The table under it holds the same figures, with those of the period before. */
export function SalesChart({ points, range, foot }: { points: SalesPoint[]; range: 'year' | 'month'; foot: React.ReactNode }) {
  const [box, w] = useWidth(700); const [at, setAt] = useState<number | null>(null); const [table, setTable] = useState(false); const id = useId(); const H = 238, L = 48, T = 8, B = 24;
  const step = niceStep(Math.max(...points.map((p) => Number(p.revenue))), 3); const slot = (w - L) / Math.max(1, points.length); const bar = Math.min(range === 'year' ? 28 : 14, slot * 0.66); const y = (v: number) => H - B - (v / (step * 3)) * (H - T - B); const x = (i: number) => L + (i + 0.5) * slot;
  const name = (p: SalesPoint, long = false) => new Date(`${p.date}T12:00:00`).toLocaleDateString('en-GB', range === 'year' ? { month: long ? 'long' : 'short' } : { day: 'numeric', month: long ? 'long' : 'short' });
  const every = Math.ceil(points.length / Math.max(3, Math.floor((w - L) / (range === 'year' ? 40 : 78)))); const cur = at === null ? null : points[at]; const was = range === 'year' ? 'Last year' : 'Previous 30 days';
  return <figure className="mt-3">
    <div ref={box} role="group" tabIndex={0} aria-label={`Sales by ${range === 'year' ? 'month' : 'day'}. Use the left and right arrow keys to read values, or open the table below.`} className="relative rounded-lg" onPointerMove={(e) => setAt(Math.max(0, Math.min(points.length - 1, Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - L) / slot))))} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onKeyDown={arrows(points.length, setAt)}>
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} aria-hidden className="block max-w-full">
        {[0, 1, 2, 3].map((n) => <g key={n}><line x1={L} x2={w} y1={y(n * step)} y2={y(n * step)} stroke="var(--color-line)" /><text x={L - 11} y={y(n * step) + 4} textAnchor="end" fontSize="12" fill="var(--color-body)">{compact(n * step)}</text></g>)}
        {at !== null && <rect x={x(at) - slot / 2} y={T} width={slot} height={H - T - B} fill="var(--color-soft)" />}
        {points.map((p, i) => { const v = Number(p.revenue); const h = Math.max(2, y(0) - y(v)); const r = Math.min(4, h); return <g key={p.date}>
          {v > 0 && <path d={`M${x(i) - bar / 2} ${y(0)}v${r - h}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} fill={at === i ? '#7a1230' : 'var(--color-brand)'} />}
          {i % every === 0 && <text x={x(i)} y={H - 1} textAnchor="middle" fontSize="12" fill="var(--color-body)">{name(p)}</text>}</g>; })}
      </svg>
      {cur && at !== null && <div aria-hidden data-tip className="chart-tip min-w-37" style={{ left: Math.max(76, Math.min(w - 76, x(at))) }}><p>{name(cur, true)}</p><p className="mt-1.5 flex justify-between gap-5">{cur.future ? 'No sales yet' : <><b>{formatBDT(cur.revenue)}</b><span>{orders(cur.orders)}</span></>}</p></div>}
      <p aria-live="polite" className="sr-only">{cur ? `${name(cur, true)}: ${cur.future ? 'no sales yet' : `${formatBDT(cur.revenue)}, ${orders(cur.orders)}`}` : ''}</p>
    </div>
    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-[13px] text-sm"><p>{foot}</p><button type="button" aria-expanded={table} aria-controls={id} onClick={() => setTable(!table)} className="flex items-center gap-2 font-semibold text-brand hover:text-brand-dark">{table ? 'Hide table' : 'Show as table'}<TableIcon size={16} aria-hidden /></button></div>
    <div id={id} hidden={!table} className="mt-4 max-h-72 overflow-y-auto">{table && <Table heads={[range === 'year' ? 'Month' : 'Day', 'Sales', 'Orders', was]} empty="">{points.map((p) => <tr key={p.date}><td>{name(p, true)}</td><td>{p.future ? '—' : formatBDT(p.revenue)}</td><td>{p.future ? '—' : p.orders}</td><td>{formatBDT(p.previous)}</td></tr>)}</Table>}</div></figure>;
}

/** The wallets' balance at the end of each day. Zero is always on the scale, and the space between it and the line is tinted. */
export function BalanceChart({ days }: { days: CashFlowDTO['days'] }) {
  const [box, w] = useWidth(700); const [at, setAt] = useState<number | null>(null); const H = 210, L = 56, T = 10, B = 28;
  const all = days.map((d) => Number(d.balance)); const low = Math.min(0, ...all); const high = Math.max(0, ...all); const step = niceStep(high - low, low < 0 && high > 0 ? 3 : 2); const max = Math.ceil(high / step - 1e-9) * step || (low < 0 ? 0 : step * 2); const min = Math.floor(low / step + 1e-9) * step;
  const y = (v: number) => T + ((max - v) / (max - min)) * (H - T - B); const x = (i: number) => (days.length < 2 ? (L + w) / 2 : L + (i / (days.length - 1)) * (w - L)); const line = days.map((d, i) => `${i ? 'L' : 'M'}${x(i)} ${y(Number(d.balance))}`).join('');
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => max - i * step); const name = (d: string, month: 'long' | 'short' = 'short') => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month }); const cur = at === null ? null : days[at];
  const every = Math.max(1, Math.round((days.length - 1) / Math.max(1, Math.min(6, Math.floor((w - L) / 70))))); const last = days.length - 1; const named = (i: number) => i === last || (i % every === 0 && last - i >= every * 0.7);
  const rows = cur ? [['Money in', cur.moneyIn], ['Money out', cur.moneyOut], ['Balance', cur.balance]].filter(([l, v]) => l === 'Balance' || Number(v)) : [];
  return <div ref={box} role="group" tabIndex={0} aria-label="Balance by day. Use the left and right arrow keys to read values." className="relative mt-5 rounded-lg" onPointerMove={(e) => setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - e.currentTarget.getBoundingClientRect().left - L) / (w - L)) * last))))} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onKeyDown={arrows(days.length, setAt)}>
    <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} aria-hidden className="block max-w-full">
      <path d={`${line}L${x(last)} ${y(0)}L${x(0)} ${y(0)}Z`} fill="var(--color-soft)" />
      {ticks.map((v) => <g key={v}><line x1={L} x2={w} y1={y(v)} y2={y(v)} stroke="var(--color-line)" /><text x={L - 11} y={y(v) + 4} textAnchor="end" fontSize="12" fill="var(--color-body)">{v < 0 ? `-${compact(-v)}` : compact(v)}</text></g>)}
      {days.map((d, i) => named(i) && <text key={d.day} x={x(i)} y={H - 2} textAnchor={i === last && last > 0 ? 'end' : i === 0 ? 'start' : 'middle'} fontSize="12" fill="var(--color-body)">{name(d.day)}</text>)}
      <path d={line} fill="none" stroke="var(--color-brand)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      {cur && at !== null && <circle cx={x(at)} cy={y(Number(cur.balance))} r="7" fill="#7a1230" stroke="var(--color-soft)" strokeWidth="4" />}
    </svg>
    {cur && at !== null && <div aria-hidden data-tip className="chart-tip min-w-49 translate-x-0!" style={{ left: x(at) > 230 ? x(at) - 216 : x(at) + 20, top: Math.max(0, Math.min(H - B - 90, y(Number(cur.balance)) - 77)) }}><p>{name(cur.day, 'long')}</p>{rows.map(([l, v]) => <p key={l} className="mt-1.5 flex justify-between gap-5"><span>{l}</span><b>{formatBDT(v)}</b></p>)}</div>}
    <p aria-live="polite" className="sr-only">{cur ? `${name(cur.day, 'long')}: ${rows.map(([l, v]) => `${l} ${formatBDT(v)}`).join(', ')}` : ''}</p>
  </div>;
}

export interface TrendPoint { month: string; netSale: string; grossProfit: string; netProfit: string }
const SERIES = [['netSale', 'Net sale', 'var(--color-c2)'], ['netProfit', 'Net profit', 'var(--color-c1)']] as const;
/** Net sale beside net profit, month by month. A loss hangs below the zero line; every figure is also in the table. */
export function TrendChart({ points, name }: { points: TrendPoint[]; name: (month: string) => string }) {
  const box = useRef<HTMLDivElement>(null); const [w, setW] = useState(720); const [at, setAt] = useState<number | null>(null); const H = 240, L = 56, R = 8, T = 12, B = 30;
  useEffect(() => { const e = box.current; if (!e) return; const o = new ResizeObserver(() => setW(Math.max(280, e.clientWidth))); o.observe(e); return () => o.disconnect(); }, []);
  const all = points.flatMap((p) => SERIES.map(([k]) => Number(p[k]))); const low = Math.min(0, ...all); const high = Math.max(0, ...all);
  // One round step for both sides of zero, so zero is always a gridline and a large loss does not crowd the labels.
  const step = niceMax(Math.max(high, -low)) / 4; const max = Math.ceil(high / step) * step || (low < 0 ? 0 : step * 4); const min = -Math.ceil(-low / step) * step;
  const y = (v: number) => T + ((max - v) / (max - min)) * (H - T - B); const slot = (w - L - R) / Math.max(1, points.length); const bar = Math.min(24, slot * 0.32); const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
  const short = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }); const cur = at === null ? null : points[at];
  /** A bar square at the zero line and rounded at its far end. */
  const shape = (x: number, v: number) => { const z = y(0); const e = y(v); const r = Math.min(4, Math.abs(z - e)); const s = v < 0 ? -1 : 1; return `M${x} ${z}V${e + s * r}Q${x} ${e} ${x + r} ${e}H${x + bar - r}Q${x + bar} ${e} ${x + bar} ${e + s * r}V${z}Z`; };
  const axis = (v: number) => (v < 0 ? `−${compact(-v)}` : compact(v));
  return <figure><p className="mb-2 flex flex-wrap gap-4 text-sm">{SERIES.map(([k, l, c]) => <span key={k} className="flex items-center gap-2"><i className="size-2.5 rounded-[3px]" style={{ background: c }} />{l}</span>)}</p>
    <div ref={box} role="group" tabIndex={0} aria-label="Net sale and net profit by month. Use the left and right arrow keys to read values, or open the table below." className="relative rounded-lg" onPointerMove={(e) => { const r = box.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(points.length - 1, Math.floor((e.clientX - r.left - L) / slot)))); }} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
      onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setAt((v) => Math.max(0, Math.min(points.length - 1, (v ?? -1) + (e.key === 'ArrowRight' ? 1 : -1)))); } }}>
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} aria-hidden className="block max-w-full">
        {at !== null && <rect x={L + at * slot} y={T} width={slot} height={H - T - B} fill="var(--color-tint)" />}
        {ticks.map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke={Math.abs(v) < 1e-6 ? 'var(--color-edge)' : 'var(--color-line)'} /><text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="12" fill="var(--color-body)">{axis(v)}</text></g>)}
        {points.map((p, i) => <g key={p.month}>{SERIES.map(([k, , c], j) => Number(p[k]) !== 0 && <path key={k} d={shape(L + (i + 0.5) * slot + (j ? 1 : -bar - 1), Number(p[k]))} fill={c} />)}<text x={L + (i + 0.5) * slot} y={H - 8} textAnchor="middle" fontSize="12" fill="var(--color-body)">{short(p.month)}</text></g>)}
      </svg>
      {cur && at !== null && <div aria-hidden data-tip className="pointer-events-none absolute top-1 z-10 w-max max-w-56 -translate-x-1/2 rounded-xl bg-night px-3.5 py-2 text-sm text-white shadow-lg" style={{ left: Math.max(110, Math.min(w - 110, L + (at + 0.5) * slot)) }}><p className="font-semibold">{name(cur.month)}</p>{SERIES.map(([k, l]) => <p key={k}>{l}: {formatBDT(cur[k])}</p>)}</div>}
      <p aria-live="polite" className="sr-only">{cur ? `${name(cur.month)}: ${SERIES.map(([k, l]) => `${l} ${formatBDT(cur[k])}`).join(', ')}` : ''}</p>
    </div>
    <details className="mt-2 text-sm"><summary className="w-fit font-semibold text-brand hover:text-brand-dark">Show as table</summary><div className="mt-2"><Table heads={['Month', 'Net sale', 'Gross profit', 'Net profit']} empty="">{points.map((p) => <tr key={p.month}><td>{name(p.month)}</td><td>{formatBDT(p.netSale)}</td><td>{formatBDT(p.grossProfit)}</td><td>{formatBDT(p.netProfit)}</td></tr>)}</Table></div></details></figure>;
}
