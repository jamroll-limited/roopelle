'use client';
import { formatBDT } from '@roopelle/shared/money';
import { ArrowRight, ArrowUpRight, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { TONE, useTitle, type Tone } from './ui';

/* The look of the Dashboard, the Accounts overview and the Orders list: plain page heading, titled sections, white cards and deep brand cards. */

export const count = (v: number) => v.toLocaleString('en');
export const plural = (v: number, one: string, many = `${one}s`) => `${count(v)} ${v === 1 ? one : many}`;
/** Taka without empty paisa, for places with little room: ৳100, ৳99.50. */
export const taka = (v: string | number) => formatBDT(v).replace(/\.00$/, '');
const part = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso.length === 10 ? `${iso}T00:00:00+06:00` : iso).toLocaleDateString('en-GB', { ...o, timeZone: 'Asia/Dhaka' });
/** 24 Dec */
export const shortDay = (iso: string) => part(iso, { day: 'numeric', month: 'short' });
/** 24 December */
export const longDay = (iso: string) => part(iso, { day: 'numeric', month: 'long' });
/** 24 December 2026 */
export const fullDay = (iso: string) => part(iso, { day: 'numeric', month: 'long', year: 'numeric' });
/** 1 to 31 December, or 2 December to 1 January when it crosses a month. */
export const daySpan = (from: string, to: string, year = false) => { const end = year ? fullDay(to) : longDay(to); return from === to ? end : from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8, 10))} to ${end}` : `${from.slice(0, 4) === to.slice(0, 4) ? longDay(from) : fullDay(from)} to ${from.slice(0, 4) === to.slice(0, 4) ? end : fullDay(to)}`; };

/** Heading of the page, straight on the background. `children` are its buttons. */
export function PageHead({ title, heading, sub, children }: { /** Browser tab title. */ title: string; heading?: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  useTitle(title);
  return <div className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 max-sm:mb-6"><div className="min-w-0"><h1 className="leading-8 font-semibold break-words">{heading ?? title}</h1><p role="status" className="mt-1 min-h-5 text-sm leading-5">{sub}</p></div><div className="head-acts no-print">{children}</div></div>;
}
export function Section({ title, badge, action, children }: { title: string; badge?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="mb-8 last-of-type:mb-0"><div className="mb-4 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1"><div className="flex flex-wrap items-center gap-3"><h2 className="text-xl leading-7 font-semibold">{title}</h2>{badge}</div>{action}</div>{children}</section>;
}
/** Two cards side by side, the first about twice as wide; one alone takes the full width. */
export function Split({ children, even }: { children: [React.ReactNode, React.ReactNode]; even?: boolean }) {
  const both = !!children[0] && !!children[1];
  return <div className={`grid grid-cols-1 gap-4 ${!both ? '' : even ? 'lg:grid-cols-2' : 'xl:grid-cols-[minmax(0,748fr)_minmax(0,384fr)]'}`}>{children[0]}{children[1]}</div>;
}
export const Card = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => <section className={`card ${className}`}>{children}</section>;
export function CardHead({ title, children }: { title: string; children?: React.ReactNode }) { return <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2"><h3 className="text-lg leading-6 font-semibold">{title}</h3>{children}</div>; }
/** Link to the full page, with an arrow. */
export const More = ({ href, children }: { href: string; children: React.ReactNode }) => <Link href={href} className="group inline-flex items-center gap-2 text-sm font-semibold text-brand hover:text-brand-dark">{children}<ArrowRight size={16} aria-hidden className="transition-transform group-hover:translate-x-0.5" /></Link>;

export const Pill = ({ tone, className = 'bg-soft text-brand-dark', children }: { tone?: Tone; className?: string; children: React.ReactNode }) => <span className={`inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap tabular-nums ${tone ? TONE[tone] : className}`}>{children}</span>;
export const IconBox = ({ icon: Icon, className = 'size-10 rounded-xl bg-soft text-brand', size = 20 }: { icon: LucideIcon; className?: string; size?: number }) => <span className={`grid shrink-0 place-items-center ${className}`}><Icon size={size} strokeWidth={1.9} aria-hidden /></span>;

/** One choice out of a few, as a pill bar. */
export function Seg<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; label: string }) {
  return <div role="group" aria-label={label} className="flex h-9 items-center rounded-full bg-page p-1">{options.map(([v, l]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`h-7 rounded-full text-xs whitespace-nowrap transition-colors max-sm:px-2.5 ${options.length > 2 ? 'px-[17px]' : 'px-[22px]'} ${value === v ? 'bg-white font-semibold text-brand-dark shadow-[0_1px_3px_rgb(42_7_18/.1)]' : 'font-medium hover:text-ink'}`}>{l}</button>)}</div>;
}
export const RoundSelect = ({ label, className = '', ...rest }: { label: string } & React.SelectHTMLAttributes<HTMLSelectElement>) => <label><span className="sr-only">{label}</span><select className={`round-select ${className}`} {...rest} /></label>;

export interface Part { value: number; color: string }
/** Ring of shares. The figures in it are always written out beside it, so it is hidden from screen readers. */
export function Donut({ parts, size, thick, children }: { parts: Part[]; size: number; thick: number; children: React.ReactNode }) {
  const r = (size - thick) / 2; const round = 2 * Math.PI * r; const on = parts.filter((p) => p.value > 0); const total = on.reduce((s, p) => s + p.value, 0); const gap = on.length > 1 ? 3 : 0;
  const arcs = on.map((p, i) => ({ ...p, len: (p.value / total) * round, from: (on.slice(0, i).reduce((s, x) => s + x.value, 0) / total) * round }));
  return <div className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
    <svg viewBox={`0 0 ${size} ${size}`} aria-hidden className="absolute inset-0 -rotate-90"><g fill="none" strokeWidth={thick}>{!total && <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--color-page)" />}{arcs.map((a, i) => <circle key={i} cx={size / 2} cy={size / 2} r={r} stroke={a.color} strokeDasharray={`${Math.max(1, a.len - gap)} ${round}`} strokeDashoffset={-(a.from + gap / 2)} />)}</g></svg>
    <div className="relative text-center">{children}</div></div>;
}
/** Thin horizontal bar; `share` is 0 to 1. Any value above zero stays visible. */
export const Bar = ({ share, className = 'h-1.5', track = 'bg-page', color = 'var(--color-brand)' }: { share: number; className?: string; track?: string; color?: string }) => <span aria-hidden className={`block overflow-hidden rounded-full ${track} ${className}`}>{share > 0 && <span className="block h-full origin-left animate-grow rounded-full" style={{ width: `max(${Math.min(100, share * 100)}%, 7px)`, background: color }} />}</span>;
export const Dot = ({ color, className = '' }: { color: string; className?: string }) => <i aria-hidden className={`size-2 shrink-0 rounded-full ${className}`} style={{ background: color }} />;

/* ---------- Deep brand cards ---------- */

export const GlowCard = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => <section className={`glow relative isolate min-w-0 overflow-hidden rounded-(--radius-card) p-6 text-white max-sm:p-5 ${className}`}>{children}</section>;
/** Title of a brand card: a dark pill ending in a white disc. */
export const GlowTitle = ({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) => <h3 className="flex h-10 w-fit items-center gap-3 rounded-full bg-wine pr-1 pl-4 text-sm font-medium whitespace-nowrap text-white">{children}<span className="grid size-8 place-items-center rounded-full bg-white text-brand"><Icon size={17} aria-hidden /></span></h3>;
export const GlowLink = ({ href, children }: { href: string; children: React.ReactNode }) => <Link href={href} className="flex h-10 items-center gap-2 rounded-full bg-white/15 px-3.5 text-xs font-medium whitespace-nowrap transition-colors hover:bg-white/25">{children}<ArrowUpRight size={14} strokeWidth={2.4} aria-hidden /></Link>;
export const GlowTile = ({ label, value, sub, className = '' }: { label: string; value: string; sub?: string; className?: string }) => <div className={`min-w-0 rounded-xl bg-white/12 px-3.5 py-2.5 ${className}`}><dt className="text-xs leading-4 text-white/90">{label}</dt><dd className="mt-1 text-sm leading-5 font-semibold tabular-nums [overflow-wrap:anywhere]">{value}</dd>{sub && <dd className=" text-xs leading-4 text-white/90">{sub}</dd>}</div>;

/** Quiet grey tile: a small label over a figure. */
export const Tile = ({ label, value }: { label: string; value: string }) => <div className="min-w-0 rounded-xl bg-page px-3.5 py-2.5"><dt className="text-xs leading-4">{label}</dt><dd className="mt-1 text-sm leading-5 font-semibold text-ink tabular-nums [overflow-wrap:anywhere]">{value}</dd></div>;

/* Large outline drawings in the corner of a card. */
const ART = {
  bars: <><rect x="6" y="62" width="24" height="70" rx="7" transform="rotate(8 18 97)" /><rect x="44" y="34" width="24" height="98" rx="7" transform="rotate(8 56 83)" /><rect x="84" y="8" width="24" height="124" rx="7" transform="rotate(8 96 70)" /></>,
  notes: <g transform="rotate(-15 60 70)"><path d="M18 40V28a10 10 0 0 1 10-10h110" /><rect x="6" y="40" width="140" height="78" rx="11" /><circle cx="66" cy="82" r="17" /><path d="M22 58v26" /><path d="M118 58v26" /></g>,
  cash: <g transform="rotate(-15 60 70)"><path d="M18 40V28a10 10 0 0 1 10-10h110" /><rect x="6" y="40" width="140" height="78" rx="11" /><circle cx="66" cy="82" r="17" /></g>,
  pie: <><path d="M58 30a46 46 0 1 0 48 54 6 6 0 0 0-6-7H72a10 10 0 0 1-10-10V34a4 4 0 0 0-4-4Z" /><path d="M80 12v38a8 8 0 0 0 8 8h36a4 4 0 0 0 4-5A48 48 0 0 0 84 8a4 4 0 0 0-4 4Z" /></>,
  tray: <><path d="M48 10h20a6 6 0 0 1 6 6v24h16a4 4 0 0 1 3 7L62 80a6 6 0 0 1-8 0L23 47a4 4 0 0 1 3-7h16V16a6 6 0 0 1 6-6Z" /><path d="M6 130V72a6 6 0 0 1 6-6h12v18a8 8 0 0 0 8 8h52a8 8 0 0 0 8-8V66h40" /></>,
  bank: <><path d="M4 48 60 8a6 6 0 0 1 7 0l56 40a4 4 0 0 1-2 7H6a4 4 0 0 1-2-7Z" /><path d="M14 130V74a8 8 0 0 1 8-8h5a8 8 0 0 1 8 8v56" /><path d="M53 130V74a8 8 0 0 1 8-8h5a8 8 0 0 1 8 8v56" /><path d="M92 130V74a8 8 0 0 1 8-8h5a8 8 0 0 1 8 8v56" /></>,
  phone: <g transform="rotate(10 60 70)"><rect x="22" y="10" width="78" height="150" rx="12" /><path d="M49 28h24" /><rect x="36" y="48" width="50" height="38" rx="8" /></g>,
};
export const Art = ({ name, className = '' }: { name: keyof typeof ART; className?: string }) => <svg viewBox="0 0 132 132" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={`pointer-events-none absolute -z-10 overflow-visible ${className}`}>{ART[name]}</svg>;

/** Rows under a tinted heading strip, inside a card. */
export function List({ heads, children, className = '' }: { heads: (string | { key: string; cell: React.ReactNode; right?: boolean })[]; children: React.ReactNode; className?: string }) {
  return <div className="relative max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Table, scrollable"><table className={`lst ${className}`}><thead><tr>{heads.map((h) => (typeof h === 'string' ? <th key={h} scope="col">{h}</th> : <th key={h.key} scope="col" className={h.right ? 'text-right' : ''}>{h.cell}</th>))}</tr></thead><tbody>{children}</tbody></table></div>;
}
export const Tag = ({ tone, children }: { tone: Tone; children: React.ReactNode }) => <span className={`inline-flex h-[27px] items-center gap-2 rounded-full px-3 text-xs font-medium whitespace-nowrap ${TONE[tone]}`}>{children}</span>;
