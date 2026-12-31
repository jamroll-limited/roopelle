'use client';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { day } from './ui';

/** A filter-bar control that opens a panel. It closes on Escape (focus goes back to the button) and on a press outside. */
function Popover({ label, value, on, icon, panel, children }: { label: string; value: string; on: boolean; icon?: React.ReactNode; panel: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null); const id = useId();
  const pop = useRef<HTMLDivElement>(null); const close = () => { setOpen(false); btn.current?.focus(); };
  // The panel starts at its button and moves left as far as needed to stay on the screen.
  useLayoutEffect(() => { if (!open) return; const fit = () => { const p = pop.current; const b = box.current; if (!p || !b) return; const x = b.getBoundingClientRect().left; p.style.left = `${Math.max(12 - x, Math.min(0, document.documentElement.clientWidth - 12 - p.offsetWidth - x))}px`; }; fit(); window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit); }, [open]);
  useEffect(() => { if (!open) return; const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('pointerdown', off); return () => document.removeEventListener('pointerdown', off); }, [open]);
  return <div ref={box} className="relative max-sm:flex-1" onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(); } }}>
    <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} className="fpick w-full gap-2 px-3 text-left" data-on={on ? 'true' : undefined}>
      {icon}<span className="p-0!">{label}</span><b className="max-w-44 truncate font-semibold text-ink">{value}</b><ChevronDown size={14} aria-hidden className="ml-auto shrink-0" />
    </button>
    {open && <div ref={pop} id={id} role="dialog" aria-label={label} className={`absolute top-[calc(100%+6px)] z-40 animate-pop rounded-2xl border border-line bg-white p-3 shadow-xl ${panel}`}>{children(close)}</div>}
  </div>;
}

export interface SearchOption { value: string; label: string; note?: string }
/** A dropdown for a long list, with a box to type in. Arrow keys move, Enter picks. */
export function SearchPick({ label, all, options, value, onChange }: { label: string; /** The choice that clears the filter. */ all: string; options: SearchOption[]; value: string; onChange: (v: string) => void }) {
  return <Popover label={label} value={options.find((o) => o.value === value)?.label ?? all} on={!!value} panel="w-72 max-w-[calc(100vw-2rem)]">{(close) => <SearchList label={label} options={[{ value: '', label: all }, ...options]} value={value} onPick={(v) => { onChange(v); close(); }} />}</Popover>;
}
function SearchList({ label, options, value, onPick }: { label: string; options: SearchOption[]; value: string; onPick: (v: string) => void }) {
  const [q, setQ] = useState(''); const [at, setAt] = useState(() => Math.max(0, options.findIndex((o) => o.value === value))); const input = useRef<HTMLInputElement>(null); const list = useRef<HTMLUListElement>(null); const id = useId();
  const term = q.trim().toLowerCase(); const shown = term ? options.filter((o) => o.value && o.label.toLowerCase().includes(term)) : options;
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); }, [at, q]);
  return <>
    <div className="relative"><Search size={16} aria-hidden className="absolute top-1/2 left-3 -translate-y-1/2" />
      <input ref={input} role="combobox" aria-expanded aria-controls={id} aria-autocomplete="list" aria-activedescendant={shown[at] ? `${id}-${at}` : undefined} aria-label={`Search ${label.toLowerCase()}`} placeholder={`Search ${label.toLowerCase()}`} autoComplete="off" className="field pl-9!" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (shown[at]) onPick(shown[at].value); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.min(shown.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))); } }} /></div>
    <ul ref={list} id={id} role="listbox" aria-label={label} className="mt-2 max-h-72 overflow-y-auto">{shown.map((o, i) => <li key={o.value} id={`${id}-${i}`} role="option" aria-selected={o.value === value} onClick={() => onPick(o.value)} onPointerMove={() => setAt(i)}
      className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm ${i === at ? 'bg-tint' : ''} ${o.value === value ? 'font-semibold text-brand' : 'text-ink'}`}><span className="min-w-0 truncate">{o.label}</span>{o.note && <span className="shrink-0 text-xs text-body tabular-nums">{o.note}</span>}</li>)}</ul>
    {!shown.length && <p role="status" className="px-3 py-2 text-sm">Nothing matches.</p>}
  </>;
}

/* ---------- dates: plain YYYY-MM-DD texts, counted in UTC so no time zone can shift a day ---------- */
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const text = (d: Date) => d.toISOString().slice(0, 10);
const plus = (d: string, days: number) => { const x = utc(d); x.setUTCDate(x.getUTCDate() + days); return text(x); };
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const month = (d: string) => d.slice(0, 7);
const shift = (m: string, n: number) => { const x = utc(`${m}-01`); x.setUTCMonth(x.getUTCMonth() + n); return month(text(x)); };
const lastOf = (m: string) => plus(`${shift(m, 1)}-01`, -1);
const valid = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(utc(d).getTime());
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2024, i, 1)).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }));
const presets = (t: string): [string, string, string][] => { const last = shift(month(t), -1); return [
  ['Today', t, t], ['Yesterday', plus(t, -1), plus(t, -1)], ['Last 7 days', plus(t, -6), t], ['Last 30 days', plus(t, -29), t],
  ['Last month', `${last}-01`, lastOf(last)], ['This week', plus(t, -utc(t).getUTCDay()), t], ['This month', `${month(t)}-01`, t],
]; };

function Month({ m, from, to, now, onMonth, onPick }: { m: string; from: string; to: string; now: string; onMonth: (m: string) => void; onPick: (d: string) => void }) {
  const [y, mo] = m.split('-'); const start = plus(`${m}-01`, -utc(`${m}-01`).getUTCDay()); const thisYear = Number(now.slice(0, 4)); const years = [...new Set([...Array.from({ length: 8 }, (_, i) => thisYear - i), Number(y)])].sort((a, b) => b - a);
  const pick = 'field min-h-9! w-auto! py-1! pl-2.5! text-sm';
  return <div><div className="mb-2 flex justify-center gap-2"><select aria-label="Month" className={pick} value={mo} onChange={(e) => onMonth(`${y}-${e.target.value}`)}>{MONTHS.map((n, i) => <option key={n} value={String(i + 1).padStart(2, '0')}>{n}</option>)}</select><select aria-label="Year" className={pick} value={y} onChange={(e) => onMonth(`${e.target.value}-${mo}`)}>{years.map((n) => <option key={n}>{n}</option>)}</select></div>
    <div className="grid grid-cols-7 text-center text-sm tabular-nums">{['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => <span key={d} aria-hidden className="py-1 text-xs font-semibold text-ink">{d}</span>)}
      {Array.from({ length: 42 }, (_, i) => plus(start, i)).map((d) => { if (month(d) !== m) return <span key={d} />; const edge = d === from || d === to; const inside = !!from && !!to && d > from && d < to;
        return <button key={d} type="button" aria-label={day(d)} aria-pressed={edge || inside} aria-current={d === now ? 'date' : undefined} onClick={() => onPick(d)} className={`h-9 min-w-9 ${edge ? 'rounded-lg bg-brand font-semibold text-white' : inside ? 'bg-soft text-ink' : `rounded-lg text-ink hover:bg-tint ${d === now ? 'font-semibold text-brand ring-1 ring-brand ring-inset' : ''}`}`}>{Number(d.slice(8))}</button>; })}</div></div>;
}

/** Two calendars with ready-made ranges. `actions` replaces Apply and Clear, for a panel that stands on its own. */
export function RangePanel({ from: f0, to: t0, onApply, actions }: { from: string; to: string; onApply: (from: string, to: string) => void; actions?: (from: string, to: string, bad: boolean) => React.ReactNode }) {
  const now = today(); const [from, setFrom] = useState(f0); const [to, setTo] = useState(t0); const [custom, setCustom] = useState(false);
  const [left, setLeft] = useState(() => (f0 && month(f0) !== month(t0 || now) ? month(f0) : shift(month(t0 || now), -1)));
  const list = presets(now); const hit = custom ? undefined : list.find(([, a, b]) => a === from && b === to)?.[0]; const bad = !!from && !!to && from > to;
  // The first press starts a range, the second ends it; a press before the start starts again.
  const pick = (d: string) => { setCustom(true); if (!from || to || d < from) { setFrom(d); setTo(''); } else setTo(d); };
  const chip = (on: boolean) => `min-h-9 rounded-lg px-3 text-left text-sm font-semibold transition-colors ${on ? 'bg-brand text-white' : 'bg-tint text-ink hover:bg-soft'}`;
  const field = (name: string, v: string, set: (v: string) => void) => <input type="date" aria-label={name} aria-invalid={bad || undefined} className="field min-w-0 text-sm" value={v} onChange={(e) => { const x = e.target.value; setCustom(true); set(x); if (valid(x) && x >= '2000-01-01') setLeft(name === 'From' ? month(x) : shift(month(x), -1)); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!bad) onApply(from, to); } }} />;
  return <div className="flex flex-col gap-4 md:flex-row">
    <div className="min-w-0 flex-1"><div className="mb-3 grid grid-cols-2 gap-3">{field('From', from, setFrom)}{field('To', to, setTo)}</div>
      <div className="relative grid gap-6 sm:grid-cols-2"><button type="button" aria-label="Earlier month" className="absolute top-0 left-0 grid size-9 place-items-center rounded-lg hover:bg-tint" onClick={() => setLeft(shift(left, -1))}><ChevronLeft size={18} aria-hidden /></button><button type="button" aria-label="Later month" className="absolute top-0 right-0 grid size-9 place-items-center rounded-lg hover:bg-tint" onClick={() => setLeft(shift(left, 1))}><ChevronRight size={18} aria-hidden /></button>
        <div className="max-sm:hidden"><Month m={left} {...{ from, to, now }} onMonth={setLeft} onPick={pick} /></div><Month m={shift(left, 1)} {...{ from, to, now }} onMonth={(m) => setLeft(shift(m, -1))} onPick={pick} /></div>
      {bad && <p role="alert" className="mt-2 text-sm text-brand">The first day is after the last day.</p>}</div>
    <div className="grid content-start gap-2 max-md:grid-cols-2 md:w-36">{list.map(([n, a, b]) => <button key={n} type="button" aria-pressed={hit === n} className={chip(hit === n)} onClick={() => { setCustom(false); setFrom(a); setTo(b); setLeft(shift(month(b), -1)); }}>{n}</button>)}
      <button type="button" aria-pressed={!hit && !!(from || to)} className={chip(!hit && !!(from || to))} onClick={() => setCustom(true)}>Custom</button>
      {actions ? <div className="mt-1 grid gap-2 max-md:col-span-2">{actions(from, to, bad)}</div> : <div className="mt-1 flex gap-2 max-md:col-span-2"><button type="button" className="btn btn-sm flex-1" disabled={bad} onClick={() => onApply(from, to)}>Apply</button><button type="button" className="btn btn-outline btn-sm" onClick={() => onApply('', '')}>Clear</button></div>}</div>
  </div>;
}

/** A from–to day filter with two calendars and ready-made ranges. Either end may be left open; nothing changes until Apply. */
export function DateRangePick({ label, from, to, onChange }: { label: string; from: string; to: string; onChange: (from: string, to: string) => void }) {
  const a = valid(from) ? from : ''; const b = valid(to) ? to : ''; const value = a && b ? (a === b ? day(a) : `${day(a)} – ${day(b)}`) : a ? `From ${day(a)}` : b ? `Up to ${day(b)}` : 'Any time';
  return <Popover label={label} value={value} on={!!(a || b)} icon={<CalendarDays size={15} aria-hidden className="shrink-0" />} panel="w-[min(44rem,calc(100vw-1.5rem))]">{(close) => <RangePanel from={a} to={b} onApply={(x, y) => { onChange(x, y); close(); }} />}</Popover>;
}
