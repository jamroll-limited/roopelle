'use client';
import { label, date } from './ui';

export interface PathaoLog { id: string; field: string; toValue: string | null; note: string | null; createdAt: string }
type Mood = 'go' | 'ok' | 'warn' | 'bad';

/** Pathao names a status "order.in-transit" in its callbacks and "In_Transit" elsewhere; both read "In transit". */
export const pathaoLabel = (s: string) => label(s.replace(/^order\./, '').replace(/-/g, '_'));

const STAGES = ['Accepted', 'Picked', 'In transit', 'Ready for delivery', 'Delivered'];
/** Which of the five stages a Pathao status belongs to, by its letters only, since callbacks and the info call spell it differently. */
const STAGE_OF: Record<string, number> = {
  booked: 0, pending: 0, created: 0, pickuprequested: 0, assignedforpickup: 0, pickupfailed: 0, pickupcancelled: 0,
  picked: 1, atthesortinghub: 2, intransit: 2, receivedatlastmilehub: 3, assignedfordelivery: 3, deliveryfailed: 3,
  delivered: 4, partialdelivery: 4, exchange: 4, exchanged: 4,
  return: 4, returned: 4, paidreturn: 4, returnidcreated: 4, returnintransit: 4, returnedtomerchant: 4,
};
const key = (s: string) => s.toLowerCase().replace(/^order[._]/, '').replace(/[^a-z]/g, '');
const moodOf = (s: string): Mood => (/return|fail|cancel/.test(s) ? 'bad' : /hold|partial|exchange/.test(s) ? 'warn' : s === 'delivered' ? 'ok' : 'go');

/** Where the parcel is, from the Order log's Pathao lines of the current booking. A status without a stage of its own (On hold, or one we do not know) leaves the parcel where it was. */
export function pathaoProgress(orderStatus: string, pathaoStatus: string | null, logs: PathaoLog[]) {
  const all = logs.filter((l) => l.field === 'pathao' && l.toValue && l.toValue !== 'check cleared').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const updates = all.slice(Math.max(0, all.findLastIndex((l) => l.toValue === 'booked')));
  const at: (string | null)[] = STAGES.map(() => null); let stage = 0;
  for (const u of updates) { const s = STAGE_OF[key(u.toValue!)]; if (s === undefined) continue; stage = s; at[s] ??= u.createdAt; }
  const now = key(pathaoStatus ?? 'booked'); stage = STAGE_OF[now] ?? stage;
  let mood = moodOf(now); let last = STAGES[4]!;
  // Our Order has the last word on how it ended: goods of a partial delivery travel back too, and staff can correct an outcome.
  if (orderStatus === 'DELIVERED') { stage = 4; mood = 'ok'; }
  else if (orderStatus === 'PARTIAL_DELIVERY') { stage = 4; mood = 'warn'; last = 'Partial delivery'; }
  else if (orderStatus === 'RETURNED') { stage = 4; mood = 'bad'; last = 'Returned'; }
  else if (stage === 4 && now !== 'delivered') last = pathaoLabel(pathaoStatus ?? '');
  return { stage, mood, at, updates: updates.reverse(), names: [...STAGES.slice(0, 4), last] };
}

const BAR: Record<Mood, string> = { go: 'bg-brand', ok: 'bg-ok', warn: 'bg-c3', bad: 'bg-brand-dark' };
const TEXT: Record<Mood, string> = { go: 'text-brand', ok: 'text-ok', warn: 'text-warn', bad: 'text-brand-dark' };

function Van({ back, className }: { back: boolean; className: string }) {
  return <svg aria-hidden viewBox="0 0 48 28" className={`h-7 w-12 ${back ? '-scale-x-100' : ''} ${className}`}>
    <rect x="1" y="3" width="28" height="18" rx="2.5" fill="currentColor" /><path d="M31 8h8.5l6.5 7v6H31z" fill="currentColor" /><path d="M34 10.5h4.6l3.6 4H34z" fill="#fff" />
    <path d="M7 9h12M7 13h8" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
    {[10, 38].map((x) => <g key={x}><circle cx={x} cy="22" r="5" fill="#241a1d" stroke="#fff" strokeWidth="1.5" /><circle cx={x} cy="22" r="1.6" fill="#fff" /></g>)}
  </svg>;
}

/** A booked Pathao parcel on its way, with every status Pathao has reported, newest first. */
export function PathaoTimeline({ orderStatus, pathaoStatus, logs, facts, action, children }: { orderStatus: string; pathaoStatus: string | null; logs: PathaoLog[]; /** Empty ones are left out. */ facts: [string, React.ReactNode][]; action?: React.ReactNode; /** What staff must look at. */ children?: React.ReactNode }) {
  const { stage, mood, at, updates, names } = pathaoProgress(orderStatus, pathaoStatus, logs);
  // Five equal columns: the middle of column n is 10% + 20% x n.
  return <div className="rounded-2xl border border-line p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h3>Pathao timeline</h3><p className="text-sm">Now: <b className={TEXT[mood]}>{pathaoStatus ? pathaoLabel(pathaoStatus) : 'Booked'}</b></p></div>{action}</div>
    <div aria-hidden className="relative mt-3 h-10">
      <span className="absolute inset-x-[10%] bottom-0 h-1.5 rounded-full bg-line" />
      <span className={`absolute bottom-0 left-[10%] h-1.5 rounded-full transition-[width] duration-700 ${BAR[mood]}`} style={{ width: `${stage * 20}%` }} />
      <span className="absolute bottom-1.5 -translate-x-1/2 transition-[left] duration-700" style={{ left: `${10 + stage * 20}%` }}><Van back={mood === 'bad' && stage === 4} className={TEXT[mood]} /></span>
    </div>
    <ol aria-label="Pathao progress" className="mt-2 grid grid-cols-5 gap-1 text-center text-xs sm:text-sm">{names.map((n, i) => <li key={i} aria-current={i === stage ? 'step' : undefined}>
      <span className={`block ${i === stage ? `font-semibold ${TEXT[mood]}` : i < stage ? 'font-semibold text-ink' : ''}`}>{n}</span>{i <= stage && at[i] && <span className="block text-xs">{date(at[i])}</span>}
    </li>)}</ol>
    {children}
    <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-2 border-t border-line pt-3 text-sm">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex gap-2"><dt>{k}:</dt><dd className="font-semibold text-ink">{v}</dd></div>)}</dl>
    {updates.length > 0 && <div className="mt-3 border-t border-line pt-3"><h4 className="mb-2 text-sm font-semibold text-ink">All Pathao updates</h4>
      <ol className="grid gap-2 text-sm">{updates.map((u) => <li key={u.id} className="flex gap-3"><span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${BAR[moodOf(key(u.toValue!))]}`} /><span className="min-w-0"><b className="text-ink">{pathaoLabel(u.toValue!)}</b> <span className="whitespace-nowrap">{date(u.createdAt)}</span>{u.note && <span className="block break-words">{u.note}</span>}</span></li>)}</ol></div>}
  </div>;
}
