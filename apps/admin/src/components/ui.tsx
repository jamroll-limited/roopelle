'use client';
import { Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { Mark } from './logo';

export const label = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export const date = (s: string | null | undefined) => (s ? new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' }) : '—');

/** Dates are entered and shown in Bangladesh time (UTC+6, no daylight saving) wherever the viewer is. */
export const dhakaIso = (local: string) => new Date(`${local}+06:00`).toISOString();
export const day = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Dhaka' }) : '—');
/** ISO string to the value a datetime-local input expects. */
export const localDate = (v: unknown) => { if (typeof v !== 'string' || !v) return ''; return new Date(new Date(v).getTime() + 6 * 3_600_000).toISOString().slice(0, 16); };

export function useData<T>(path: string | null) {
  // Results belong to the path they were asked for; the newest request wins, so an old answer never shows under a new heading.
  const [got, setGot] = useState<{ path: string | null; data: T | null; error: string }>({ path: null, data: null, error: '' }); const turn = useRef(0);
  const load = useCallback(async () => { if (!path) return; const t = ++turn.current; try { const data = await api<T>(path); if (t === turn.current) setGot({ path, data, error: '' }); } catch (e) { if (t === turn.current) setGot((g) => ({ path, data: g.path === path ? g.data : null, error: (e as Error).message })); } }, [path]);
  useEffect(() => { const t = turn; void load(); return () => { t.current++; }; }, [load]);
  const failed = useRef(false); useEffect(() => { failed.current = !!got.error; }, [got.error]);
  useEffect(() => { const again = () => { if (failed.current) void load(); }; window.addEventListener('admin:signed-in', again); return () => window.removeEventListener('admin:signed-in', again); }, [load]);
  const mine = got.path === path; return { data: mine ? got.data : null, error: mine ? got.error : '', reload: load };
}
export function State({ data, error, reload, children }: { data: unknown; error: string; reload: () => void; children: React.ReactNode }) {
  const problem = error && <div className={`panel ${data ? 'mb-4' : ''}`} role="alert"><p className="mb-3 text-ink">{error}</p><button type="button" className="btn btn-outline" onClick={reload}>Try again</button></div>;
  if (problem && !data) return problem;
  if (!data) return <div aria-busy className="h-48 animate-pulse rounded-(--radius-card) bg-white" />;
  return <>{problem || null}{children}</>; // a failed refresh never throws away what is open
}
/** Set while a page holds unsaved work, so leaving by any route can ask first. */
export const unsaved = { on: false, ask: () => !unsaved.on || confirm('Leave without saving your changes?') };
/** Asks before the page is left while `dirty`, whichever way that happens. */
export function useUnsaved(dirty: boolean) {
  // Links inside the admin do not reload the page, so the browser's own warning never appears for them.
  useEffect(() => { if (!dirty) return; const h = (e: MouseEvent) => { const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null; if (!a || a.target === '_blank' || a.getAttribute('href')!.startsWith('#') || e.metaKey || e.ctrlKey || e.shiftKey || a.origin !== location.origin) return; if (!unsaved.ask()) { e.preventDefault(); e.stopPropagation(); } }; document.addEventListener('click', h, true); return () => document.removeEventListener('click', h, true); }, [dirty]);
  // Browser Back, where the browser lets a page ask.
  useEffect(() => { unsaved.on = dirty; if (!dirty) return; const nav = (window as { navigation?: EventTarget }).navigation; const h = (e: Event) => { const n = e as Event & { navigationType: string; destination: { sameDocument: boolean } }; if (n.navigationType === 'traverse' && n.cancelable && n.destination.sameDocument && !unsaved.ask()) e.preventDefault(); }; nav?.addEventListener('navigate', h); return () => { unsaved.on = false; nav?.removeEventListener('navigate', h); }; }, [dirty]);
  useEffect(() => { if (!dirty) return; const h = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, [dirty]);
}
/** Browser tab title. */
export function useTitle(title: string) { useEffect(() => { document.title = `${title} | Roopelle admin`; }, [title]); }
export function Head({ title, children }: { title: string; children?: React.ReactNode }) { useTitle(title); return <div className="relative isolate mb-4 flex min-h-16 flex-wrap items-center justify-between gap-3 overflow-hidden rounded-(--radius-card) bg-white py-3 pr-4 pl-5 shadow-[0_1px_2px_rgb(42_7_18/.04),0_0_0_1px_rgb(42_7_18/.03)]"><Mark className="bloom pointer-events-none absolute top-1/2 right-[18%] -z-10 w-36 -translate-y-1/2 rotate-[14deg] text-brand opacity-[.13] max-md:hidden" /><h1 className="min-w-0 break-words">{title}</h1><div className="flex flex-wrap gap-2 no-print [&>.btn]:min-h-9 [&>.btn]:px-4 [&>.btn]:text-sm">{children}</div></div>; }
export type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'calm' | 'muted';
export const TONE: Record<Tone, string> = { ok: 'bg-[#e3f5ec] text-ok', bad: 'bg-[#fde6ec] text-brand-dark', warn: 'bg-[#fff2d6] text-warn', info: 'bg-[#e5effc] text-[#17508f]', calm: 'bg-[#efe9fa] text-[#553089]', muted: 'bg-[#f1ecee] text-body' };
export const toneOf = (v: string): Tone => (/^(CANCEL|FAIL|REJECT|RETURNED|DISABLED|OUT|ARCHIVED|UNPAID|REFUNDED)|ERRORS/.test(v) ? 'bad' : /ACTIVE|PAID|DELIVERED|APPROVED|COMPLETED$|IN_STOCK|RESOLVED/.test(v) ? 'ok' : /HANDED_OVER/.test(v) ? 'calm' : /PROCESSING|CONFIRMED|PACKED|QUEUED|IN_PROGRESS|VALIDATED/.test(v) ? 'info' : 'warn');
export function Badge({ value, tone }: { value: string; tone?: Tone }) { return <span className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap ${TONE[tone ?? toneOf(value)]}`}>{label(value)}</span>; }
/** A list with nothing in it: the message, and optionally what to do next. */
export function Empty({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) { return <div className="panel empty"><Mark className="bloom" /><p className="max-w-[52ch]">{children}</p>{action}</div>; }
export function Table({ heads, children, empty }: { heads: React.ReactNode[]; children: React.ReactNode[]; empty: string }) {
  if (!children.length) return <Empty>{empty}</Empty>;
  return <div className="relative max-w-full overflow-x-auto rounded-(--radius-card) bg-white shadow-[0_1px_2px_rgb(42_7_18/.04),0_0_0_1px_rgb(42_7_18/.03)]" tabIndex={0} role="region" aria-label="Table, scrollable"><table className="tbl"><thead><tr>{heads.map((h, i) => <th key={i} scope="col">{h || <span className="sr-only">Actions</span>}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}
/** Centered modal: 600px, or 860px when `wide`. Width classes are written out in full because Tailwind cannot see class names built at runtime. */
export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const dirty = useRef(false); const leave = () => !dirty.current || confirm('Close without saving your changes?');
  useEffect(() => { const d = ref.current; if (!d) return; dirty.current = false; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  return <dialog ref={ref} aria-label={title} onClose={onClose} onInput={(e) => { if (!(e.target as HTMLElement).hasAttribute('data-picker-add')) dirty.current = true; }} onKeyDown={(e) => { if (e.key !== 'Escape' || e.nativeEvent.isComposing || (e.target as HTMLElement).closest('dialog') !== ref.current) return; e.preventDefault(); /* the browser stops asking after a few presses */ if (leave()) onClose(); }} onCancel={(e) => { if (e.target === ref.current && !leave()) e.preventDefault(); }} className={`modal m-auto max-h-[92dvh] ${wide ? 'w-[min(94vw,860px)]' : 'w-[min(94vw,600px)]'} rounded-3xl bg-white p-0 text-body shadow-[0_24px_70px_rgb(42_7_18/.28)]`}>{open && <><div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-line bg-white px-6 py-4"><h2 className="text-lg font-semibold text-ink">{title}</h2><button type="button" onClick={() => leave() && onClose()} aria-label={`Close ${title.toLowerCase()}`} className="icon-btn"><X size={18} aria-hidden /></button></div><div className="px-6 py-5">{children}</div></>}</dialog>;
}
/** Panel that slides in from the right. Native <dialog>: focus trap, Escape and focus restore come from the browser. */
export function Drawer({ open, onClose, title, subtitle, children }: { open: boolean; onClose: () => void; title: string; subtitle?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  return <dialog ref={ref} aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }} className="drawer mr-0 ml-auto h-dvh text-body max-h-none w-[min(460px,100vw)] max-w-none bg-white p-0 sm:rounded-l-3xl">{open && <div className="flex h-full flex-col"><div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4"><div className="min-w-0"><h2 className="truncate text-lg">{title}</h2>{subtitle && <p className="text-sm">{subtitle}</p>}</div><button type="button" onClick={onClose} aria-label="Close panel" className="icon-btn"><X size={18} aria-hidden /></button></div><div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div></div>}</dialog>;
}
/** List state lives in the URL so a page can be shared, reloaded and reached with Back. */
export function useListState() {
  const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  const set = (patch: Record<string, string>) => { const q = new URLSearchParams(sp); if (!('page' in patch)) q.delete('page'); for (const [k, v] of Object.entries(patch)) { if (v) q.set(k, v); else q.delete(k); } router.replace(`${path}?${q}`, { scroll: false }); };
  return { q: sp.get('q') ?? '', status: sp.get('status') ?? '', page: Number(sp.get('page') ?? 1), query: sp.toString(), get: (k: string) => sp.get(k) ?? '', set };
}
/** Text input that follows the URL without losing focus. */
export function SyncInput({ value, ...rest }: { value: string } & React.InputHTMLAttributes<HTMLInputElement>) { const ref = useRef<HTMLInputElement>(null); useEffect(() => { if (ref.current) ref.current.value = value; }, [value]); return <input ref={ref} defaultValue={value} {...rest} />; }
export function Filters({ statuses, placeholder, more = [] }: { statuses?: readonly string[]; placeholder: string; more?: [key: string, label: string, options: [string, string][]][] }) {
  const s = useListState();
  return <form role="search" className="filterbar no-print" onSubmit={(e) => { e.preventDefault(); s.set({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() }); }}><Find id="list-q" name="q" value={s.q} placeholder={placeholder} />{statuses && <Pick id="list-s" label="Status" on={!!s.status}><select id="list-s" value={s.status} onChange={(e) => s.set({ status: e.target.value })}><option value="">All</option>{statuses.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Pick>}{more.map(([k, l, o]) => <Pick key={k} id={`list-${k}`} label={l} on={!!s.get(k)}><select id={`list-${k}`} value={s.get(k)} onChange={(e) => s.set({ [k]: e.target.value })}><option value="">All</option>{o.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Pick>)}<button className="btn btn-outline">Search</button></form>;
}
/** Search box of a filter bar; named "Search" unless told otherwise. */
export function Find({ label = 'Search', ...rest }: { label?: string; value: string } & React.InputHTMLAttributes<HTMLInputElement>) { return <div className="fsearch"><Search size={16} aria-hidden /><SyncInput aria-label={label} className="field" {...rest} /></div>; }
/** One compact filter control: its label sits inside the control. The child carries the same id. */
export function Pick({ id, label, on, className = '', children }: { id: string; label: string; on?: boolean; className?: string; children: React.ReactNode }) { return <div className={`fpick ${className}`} data-on={on ? 'true' : undefined}><label htmlFor={id}>{label}</label>{children}</div>; }
/** A from–to pair under one label; each input names itself with aria-label. */
export function Range({ label, on, children }: { label: string; on?: boolean; children: [React.ReactNode, React.ReactNode] }) { return <div role="group" aria-label={label} className="fpick" data-on={on ? 'true' : undefined}><span aria-hidden>{label}</span>{children[0]}<span aria-hidden className="fsep">–</span>{children[1]}</div>; }
const PER = [10, 25, 50, 100];
export function RowsPerPage() { const s = useListState(); return <label className="no-print flex items-center gap-3 text-sm">Rows per page<select className="field w-18 min-h-9! border-line! py-1! text-[13px]! font-semibold" value={s.get('perPage') || '25'} onChange={(e) => s.set({ perPage: e.target.value })}>{PER.map((n) => <option key={n}>{n}</option>)}</select></label>; }
/** `plain` leaves out the count, for a list that shows it itself. */
export function Pager({ page, totalPages, total, sizes, plain }: { page: number; totalPages: number; total: number; sizes?: boolean; plain?: boolean }) {
  const s = useListState(); if (!total) return null; const near = [...new Set([1, page - 1, page, page + 1, totalPages])].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b); const cls = 'grid size-10 place-items-center rounded-xl font-semibold transition-colors disabled:opacity-40';
  return <div className={`no-print mt-4 flex flex-wrap items-center ${plain ? 'justify-center' : 'justify-between'} gap-3`}>{!plain && <p role="status">{totalPages > 1 ? `Page ${page} of ${totalPages}, ` : ''}{total.toLocaleString('en')} total</p>}{totalPages > 1 && <nav aria-label="Pagination" className="flex items-center gap-1.5"><button type="button" aria-label="Previous" className={`${cls} bg-white hover:bg-soft`} disabled={page <= 1} onClick={() => s.set({ page: String(page - 1) })}>‹</button>{near.map((n, i) => <span key={n} className="flex items-center gap-1.5">{i > 0 && n - near[i - 1] > 1 && <span aria-hidden>…</span>}<button type="button" aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} className={`${cls} ${n === page ? 'bg-night text-white' : 'bg-white hover:bg-soft'}`} onClick={() => s.set({ page: String(n) })}>{n}</button></span>)}<button type="button" aria-label="Next" className={`${cls} bg-white hover:bg-soft`} disabled={page >= totalPages} onClick={() => s.set({ page: String(page + 1) })}>›</button></nav>}{sizes && <label className="flex items-center gap-2 text-sm">Rows per page<select className="field w-20" value={s.get('perPage') || '25'} onChange={(e) => s.set({ perPage: e.target.value })}>{PER.map((n) => <option key={n}>{n}</option>)}</select></label>}</div>;
}
export const A = ({ href, children }: { href: string; children: React.ReactNode }) => <Link href={href} className="font-semibold text-brand underline decoration-brand/30 underline-offset-4 transition-colors hover:decoration-brand">{children}</Link>;
/** Small row action. `danger` marks a destructive one. */
export function Act({ danger, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }) { return <button type="button" className={`act ${danger ? 'act-danger' : ''} ${className}`} {...rest} />; }
