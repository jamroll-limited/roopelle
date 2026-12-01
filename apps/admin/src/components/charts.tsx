'use client';
import { formatBDT } from '@roopelle/shared/money';
import { useEffect, useRef, useState } from 'react';
import { Table } from './ui';

export interface SalesPoint { date: string; future: boolean; revenue: string; orders: number; previous: string }
const compact = (n: number) => (n >= 100_000 ? `৳${+(n / 100_000).toFixed(1)}L` : n >= 1000 ? `৳${+(n / 1000).toFixed(1)}k` : `৳${Math.round(n)}`);
/** A round axis maximum, so gridlines land on clean numbers. */
function niceMax(v: number) { if (v <= 0) return 1000; const p = 10 ** Math.floor(Math.log10(v)); for (const m of [1, 2, 4, 5, 8, 10]) if (v <= m * p) return m * p; return 10 * p; }
/** Smooth line that never swings past its own points (monotone cubic). */
function path(pts: [number, number][]) {
  if (pts.length < 2) return pts.length ? `M${pts[0][0]} ${pts[0][1]}` : '';
  const n = pts.length; const d = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / (p[0] - pts[i][0])); const m = pts.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])));
  return pts.slice(1).reduce((s, p, i) => { const h = (p[0] - pts[i][0]) / 3; return `${s}C${pts[i][0] + h} ${pts[i][1] + m[i] * h} ${p[0] - h} ${p[1] - m[i + 1] * h} ${p[0]} ${p[1]}`; }, `M${pts[0][0]} ${pts[0][1]}`);
}
export function SalesChart({ points, range }: { points: SalesPoint[]; range: 'year' | 'month' }) {
  const box = useRef<HTMLDivElement>(null); const [w, setW] = useState(720); const [at, setAt] = useState<number | null>(null); const H = 250, L = 52, R = 14, T = 16, B = 34;
  useEffect(() => { const e = box.current; if (!e) return; const o = new ResizeObserver(() => setW(Math.max(280, e.clientWidth))); o.observe(e); return () => o.disconnect(); }, []);
  const real = points.filter((p) => !p.future); const max = niceMax(Math.max(...points.map((p) => Math.max(Number(p.revenue), Number(p.previous))))); const x = (i: number) => L + (i * (w - L - R)) / Math.max(1, points.length - 1); const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const name = (p: SalesPoint, long = false) => new Date(`${p.date}T12:00:00`).toLocaleDateString('en-GB', range === 'year' ? { month: long ? 'long' : 'short' } : { day: 'numeric', month: 'short' });
  const now = path(real.map((p, i) => [x(i), y(Number(p.revenue))])); const before = path(points.map((p, i) => [x(i), y(Number(p.previous))])); const every = Math.ceil(points.length / Math.max(3, Math.floor((w - L) / (range === 'year' ? 48 : 64)))); const cur = at === null ? null : points[at]; const hasBefore = points.some((p) => Number(p.previous) > 0); const was = range === 'year' ? 'Last year' : 'Previous 30 days';
  const move = (clientX: number) => { const r = box.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(points.length - 1, Math.round(((clientX - r.left - L) / (w - L - R)) * (points.length - 1))))); };
  return <figure className="relative"><div ref={box} role="group" tabIndex={0} aria-label={`Sales by ${range === 'year' ? 'month' : 'day'}. Use the left and right arrow keys to read values, or open the table below.`} className="relative rounded-lg" onPointerMove={(e) => move(e.clientX)} onPointerLeave={() => setAt(null)} onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setAt((v) => Math.max(0, Math.min(points.length - 1, (v ?? -1) + (e.key === 'ArrowRight' ? 1 : -1)))); } }} onBlur={() => setAt(null)}>
    <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} aria-hidden className="block max-w-full">
      {[0, 0.25, 0.5, 0.75, 1].map((f) => <g key={f}><line x1={L} x2={w - R} y1={y(max * f)} y2={y(max * f)} stroke="var(--color-line)" /><text x={L - 10} y={y(max * f) + 4} textAnchor="end" fontSize="12" fill="var(--color-body)">{compact(max * f)}</text></g>)}
      {points.map((p, i) => i % every === 0 && <text key={p.date} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : 'middle'} fontSize="12" fontWeight={at === i ? 700 : 400} fill={at === i ? 'var(--color-ink)' : 'var(--color-body)'}>{name(p)}</text>)}
      {hasBefore && <path d={before} fill="none" stroke="#a8989e" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray="1" className="animate-draw" />}
      {real.length > 1 && <path key={`a${range}`} d={`${now}L${x(real.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} fill="var(--color-c1)" opacity=".09" className="animate-rise" />}
      <path key={range} d={now} fill="none" stroke="var(--color-c1)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray="1" className="animate-draw" />
      {range === 'year' && real.map((p, i) => <circle key={p.date} cx={x(i)} cy={y(Number(p.revenue))} r="4" fill="#fff" stroke="var(--color-c1)" strokeWidth="2" />)}
      {cur && at !== null && <><line x1={x(at)} x2={x(at)} y1={T} y2={y(0)} stroke="var(--color-night)" /><circle cx={x(at)} cy={y(Number(cur.future ? cur.previous : cur.revenue))} r="6" fill="var(--color-night)" stroke="#fff" strokeWidth="2" /></>}
    </svg>
    {cur && at !== null && <div aria-hidden data-tip className="pointer-events-none absolute top-1 z-10 w-max max-w-48 -translate-x-1/2 rounded-xl bg-night px-3.5 py-2 text-sm text-white shadow-lg" style={{ left: Math.max(92, Math.min(w - 92, x(at))) }}><p className="font-semibold">{name(cur, true)}</p>{!cur.future && <p>{formatBDT(cur.revenue)}, {cur.orders} {cur.orders === 1 ? 'order' : 'orders'}</p>}{hasBefore && <p className="text-white/80">{was}: {formatBDT(cur.previous)}</p>}</div>}
    <p aria-live="polite" className="sr-only">{cur ? `${name(cur, true)}: ${cur.future ? 'no sales yet' : `${formatBDT(cur.revenue)}, ${cur.orders} ${cur.orders === 1 ? 'order' : 'orders'}`}${hasBefore ? `. ${was}: ${formatBDT(cur.previous)}` : ''}` : ''}</p>
  </div>
    {hasBefore && <p className="mt-1 flex flex-wrap gap-4 text-sm"><span className="flex items-center gap-2"><i className="size-2.5 rounded-full bg-c1" />{range === 'year' ? 'This year' : 'Last 30 days'}</span><span className="flex items-center gap-2"><i className="size-2.5 rounded-full bg-[#a8989e]" />{was}</span></p>}
    <details className="mt-2 text-sm"><summary className="w-fit underline">Show as table</summary><div className="mt-2 max-h-72 overflow-y-auto"><Table heads={[range === 'year' ? 'Month' : 'Day', 'Sales', 'Orders', was]} empty="">{points.map((p) => <tr key={p.date}><td>{name(p, true)}</td><td>{p.future ? '—' : formatBDT(p.revenue)}</td><td>{p.future ? '—' : p.orders}</td><td>{formatBDT(p.previous)}</td></tr>)}</Table></div></details></figure>;
}

export interface Slice { key: string; name: string; value: number; color: string; href?: string }
/** Ring of parts. Colours keep a fixed order in which every neighbour stays distinguishable; the list beside it carries names and numbers. */
export function Donut({ slices, total, caption }: { slices: Slice[]; total: number; caption: string }) {
  const [on, setOn] = useState<string | null>(null); const R = 78, W = 30, C = 2 * Math.PI * R; let from = 0; const shown = slices.find((s) => s.key === on);
  return <svg viewBox="0 0 200 200" className="mx-auto w-full max-w-60" role="img" aria-label={`${caption}: ${total}. ${slices.map((s) => `${s.name} ${s.value}`).join(', ')}.`}>
    <circle cx="100" cy="100" r={R} fill="none" stroke="var(--color-page)" strokeWidth={W} />
    <g transform="rotate(-90 100 100)">{total > 0 && slices.filter((s) => s.value > 0).map((s) => { const len = (s.value / total) * C; const gap = s.value === total ? 0 : 3; const el = <circle key={s.key} cx="100" cy="100" r={R} fill="none" stroke={s.color} strokeWidth={on === s.key ? W + 6 : W} strokeDasharray={`${Math.max(1, len - gap)} ${C}`} strokeDashoffset={-from} className="transition-[stroke-width,opacity] duration-200" opacity={on && on !== s.key ? 0.35 : 1} onPointerEnter={() => setOn(s.key)} onPointerLeave={() => setOn(null)} />; from += len; return el; })}</g>
    <text x="100" y="100" textAnchor="middle" fontSize="30" fontWeight="600" fill="var(--color-ink)">{shown ? shown.value : total}</text><text x="100" y="120" textAnchor="middle" fontSize="12" fill="var(--color-body)">{shown ? shown.name : caption}</text>
  </svg>;
}
