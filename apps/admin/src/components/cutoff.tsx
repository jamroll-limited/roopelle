'use client';
import type { CutoffStatusDTO, OrderStatus } from '@roopelle/shared';
import { dhakaTimeLabel, extendedTime, orderCycle, timeLabel, type CutoffScope } from '@roopelle/shared/cutoff';
import { Clock, Lock, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { api } from '@/lib/client';
import { useCutoffClock, type LiveCutoff } from './cutoff-pill';
import { Field, Form } from './form';
import { useAdmin } from './shell';
import { Badge, TONE } from './ui';

const SCOPE_NAME: Record<CutoffScope, string> = { dispatch: 'Dispatch', packing: 'Packing', confirm: 'Order confirmation' };
/** What the lock covers, in the words of the settings form. */
const SCOPE_TEXT: Record<CutoffScope, [string, string]> = {
  dispatch: ['Dispatch', 'Pathao booking, Handovers and custom delivery men'],
  packing: ['Packing', 'The packing list and marking orders Packed'],
  confirm: ['Order confirmation', 'Confirming and rejecting orders. New orders can still be entered'],
};
const SCOPES = Object.keys(SCOPE_NAME) as CutoffScope[];
const DAYS: [number, string][] = [[6, 'Sat'], [0, 'Sun'], [1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri']];

/** Whether this work is locked for the person signed in. The server decides; this only keeps buttons from promising what it will refuse. */
export function useCutoffLock() {
  const { cutoff, superAdmin } = useAdmin(); const s = cutoff?.status;
  const covered = (scope: CutoffScope) => !!s?.locked && s.lockScope[scope];
  const bypass = !!s?.allowSuperAdminBypass && superAdmin;
  return { covered, bypass, locked: (scope: CutoffScope) => covered(scope) && !bypass };
}

/** Short reason beside a button that is off. */
export function LockNote({ scope }: { scope: CutoffScope }) {
  const { cutoff } = useAdmin(); const { locked } = useCutoffLock();
  if (!cutoff || !locked(scope)) return null;
  const until = cutoff.status.nextChangeIso;
  return <p className="flex items-center gap-1.5 text-sm font-semibold text-brand-dark"><Lock size={14} aria-hidden className="shrink-0" />{SCOPE_NAME[scope]} is locked{until ? ` until ${dhakaTimeLabel(until)} BD` : ''}.</p>;
}

/** Top of every page whose work the cutoff can lock: a reminder in the last hour, then what is locked and when it opens. */
export function CutoffBanner({ scope }: { scope: CutoffScope | CutoffScope[] }) {
  const { cutoff } = useAdmin();
  return cutoff?.status.enabled ? <Banner cutoff={cutoff} scopes={[scope].flat()} /> : null;
}
function Banner({ cutoff, scopes }: { cutoff: LiveCutoff; scopes: CutoffScope[] }) {
  const { superAdmin } = useAdmin(); const { bypass } = useCutoffLock(); const { state, left } = useCutoffClock(cutoff); const s = cutoff.status;
  const mine = scopes.filter((x) => s.lockScope[x]);
  if (!mine.length || (state !== 'WARNING' && state !== 'LOCKED')) return null;
  const names = mine.map((x) => SCOPE_NAME[x]).join(', '); const at = s.nextChangeIso ? `${dhakaTimeLabel(s.nextChangeIso)} BD` : '';
  const manage = superAdmin && <Link href="/settings#cutoff" className="ml-auto shrink-0 font-semibold underline underline-offset-4">Manage / Extend Cutoff</Link>;
  const box = 'no-print mb-4 flex flex-wrap items-start gap-x-4 gap-y-2 rounded-2xl p-4';
  if (state === 'WARNING') return <div className={`${box} ${TONE.warn}`}><Clock size={20} aria-hidden className="mt-0.5 shrink-0" /><p className="min-w-0 flex-1 basis-60"><b className="tabular-nums">Cutoff in {left} ({at}).</b> Finish what is waiting before then: {names.toLowerCase()} will lock until the next cycle.</p>{manage}</div>;
  if (bypass) return <div role="status" className={`${box} ${TONE.warn}`}><ShieldAlert size={20} aria-hidden className="mt-0.5 shrink-0" /><p className="min-w-0 flex-1 basis-60"><b>Super Admin bypass active.</b> {names} is locked for everyone else{at ? ` until ${at}` : ''}. What you do here goes through and is written to the audit log.</p>{manage}</div>;
  return <div role="status" className={`${box} ${TONE.bad}`}><Lock size={20} aria-hidden className="mt-0.5 shrink-0" /><div className="min-w-0 flex-1 basis-60"><p>{s.reasonText}</p><p className="mt-1 text-sm font-semibold">Locked now: {names}.</p></div>{manage}</div>;
}

const OPEN_WORK: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PACKED'];
/** Which cycle an order that still needs work belongs to. Nothing while the cutoff is off. */
export function CycleTag({ placedAt, status }: { placedAt: string; status: OrderStatus }) {
  const { cutoff } = useAdmin(); const cycle = OPEN_WORK.includes(status) ? orderCycle(cutoff?.status ?? null, placedAt) : null;
  if (!cycle) return null;
  return <span className={`mt-1 block w-fit rounded-lg px-2 py-0.5 text-xs leading-snug font-semibold whitespace-nowrap ${TONE[cycle === 'before' ? 'info' : 'muted']}`}>{cycle === 'before' ? 'Before cutoff' : 'After cutoff'}<span className="block font-normal">{cycle === 'before' ? 'Today’s cycle' : 'Next cycle'}</span></span>;
}
export const CUTOFF_FILTER: [string, string][] = [['before', 'Before cutoff (Today’s cycle)'], ['after', 'After cutoff (Next cycle)']];

/* ---------- Setup, Store ---------- */

export function CutoffSettings() {
  const { cutoff, superAdmin } = useAdmin();
  return <section id="cutoff" aria-labelledby="cutoff-title" className="panel mb-5 grid max-w-5xl scroll-mt-24 gap-5">
    <div><h2 id="cutoff-title" className="sec-h mb-1">Daily Operations Cutoff</h2><p>After the cutoff, staff cannot pack or dispatch until the next cycle opens. Orders keep arriving all day and night. All times are Bangladesh time.</p></div>
    {!cutoff ? <div aria-busy className="h-24 animate-pulse rounded-2xl bg-tint" /> : superAdmin ? <><Schedule s={cutoff.status} /><Today cutoff={cutoff} /></> : <Summary s={cutoff.status} />}
  </section>;
}

function Summary({ s }: { s: CutoffStatusDTO }) {
  const rows: [string, string][] = [
    ['Daily cutoff lock', s.enabled ? 'On' : 'Off'], ['Daily cutoff time', timeLabel(s.cutoffTime)], ['Reopen time', timeLabel(s.reopenTime)],
    ['Active days', DAYS.filter(([d]) => s.activeDays.includes(d)).map(([, l]) => l).join(', ')],
    ['Locked after cutoff', SCOPES.filter((x) => s.lockScope[x]).map((x) => SCOPE_NAME[x]).join(', ')], ['Super Admin bypass', s.allowSuperAdminBypass ? 'On' : 'Off'],
  ];
  return <><dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{rows.map(([k, v]) => <div key={k} className="rounded-xl bg-tint p-3"><dt className="text-sm">{k}</dt><dd className="font-semibold text-ink">{v}</dd></div>)}</dl>
    {s.enabled && <p>{s.reasonText}</p>}<p className="text-sm">Only a Super Admin can change these.</p></>;
}

function Schedule({ s }: { s: CutoffStatusDTO }) {
  const { notify, reloadCutoff } = useAdmin();
  const saved = JSON.stringify([s.enabled, s.cutoffTime, s.reopenTime, s.activeDays, s.lockScope, s.allowSuperAdminBypass]); // the 30-second refresh must not undo what is being typed
  return <Form key={saved} submit="Save cutoff" className="grid gap-5 [&>.btn]:justify-self-start" onSubmit={async (v) => {
    const activeDays = DAYS.map(([d]) => d).filter((d) => v[`day-${d}`] === 'on'); const lockScope = Object.fromEntries(SCOPES.map((x) => [x, v[`lock-${x}`] === 'on']));
    if (!activeDays.length) throw new Error('Choose at least one active day.');
    if (!Object.values(lockScope).includes(true)) throw new Error('Choose at least one operation to lock.');
    await api('/admin/cutoff', 'PATCH', { enabled: v.enabled === 'on', cutoffTime: v.cutoffTime, reopenTime: v.reopenTime, activeDays, lockScope, allowSuperAdminBypass: v.bypass === 'on' });
    notify('Cutoff saved'); await reloadCutoff();
  }}>
    <label className="flex min-h-10 items-center gap-3"><input type="checkbox" role="switch" name="enabled" className="switch" defaultChecked={s.enabled} /><b className="text-ink">Enable Daily Cutoff Lock</b></label>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field name="cutoffTime" label="Daily Cutoff Time (BD Time)" type="time" defaultValue={s.cutoffTime} hint="Work locks at this time." />
      <Field name="reopenTime" label="Reopen Time (BD Time)" type="time" defaultValue={s.reopenTime} hint="A time earlier than the cutoff means the next day. 12:00 AM reopens at midnight." />
    </div>
    <fieldset><legend className="label">Active Days</legend><div className="flex flex-wrap gap-2">{DAYS.map(([d, l]) => <label key={d} className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-edge px-4 font-semibold text-ink has-checked:border-brand has-checked:bg-soft has-checked:text-brand-dark"><input type="checkbox" name={`day-${d}`} className="check" defaultChecked={s.activeDays.includes(d)} />{l}</label>)}</div></fieldset>
    <fieldset><legend className="label">What gets locked after cutoff</legend><div className="grid gap-1">{SCOPES.map((x) => <label key={x} className="flex min-h-10 items-start gap-3 py-1"><input type="checkbox" name={`lock-${x}`} className="check mt-1" defaultChecked={s.lockScope[x]} /><span><b className="text-ink">{SCOPE_TEXT[x][0]}</b><span className="block text-sm">{SCOPE_TEXT[x][1]}.</span></span></label>)}</div></fieldset>
    <label className="flex min-h-10 items-start gap-3"><input type="checkbox" role="switch" name="bypass" className="switch" defaultChecked={s.allowSuperAdminBypass} /><span><b className="text-ink">Allow Super Admin bypass</b><span className="block text-sm">Off: the lock stops Super Admins too, so nothing is dispatched by accident. On: they can work through it, and each time is logged.</span></span></label>
  </Form>;
}

function Today({ cutoff }: { cutoff: LiveCutoff }) {
  const { notify, reloadCutoff } = useAdmin(); const { now, state, left } = useCutoffClock(cutoff); const s = cutoff.status;
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const reason = useRef<HTMLInputElement>(null);
  const send = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setError('');
    try { await work(); if (reason.current) reason.current.value = ''; notify(done); await reloadCutoff(); } catch (e) { const x = e as Error & { fields?: Record<string, string> }; setError(Object.values(x.fields ?? {})[0] ?? x.message); } finally { setBusy(false); }
  };
  const set = (mode: 'EXTENDED' | 'UNLOCKED' | 'LOCKED', done: string, extendedCutoffTime?: string) => {
    const why = reason.current?.value.trim();
    if (!why) { setError('Give a reason first. Staff see it and it is kept in the audit log.'); reason.current?.focus(); return; }
    if (mode === 'LOCKED' && !confirm('Lock operations for everyone now?')) return;
    void send(() => api('/admin/cutoff/override', 'POST', { mode, extendedCutoffTime, reason: why }), done);
  };
  const activeToday = s.activeDays.includes(new Date(`${s.bdDate}T00:00:00Z`).getUTCDay());
  const extend = (add: number, name: string) => {
    const to = extendedTime(s.effectiveCutoffTime, now, add);
    return <button type="button" className="btn btn-outline btn-sm" disabled={busy || !to || !activeToday} onClick={() => set('EXTENDED', `Cutoff extended to ${timeLabel(to!)}`, to!)}>Extend {name}{to && activeToday ? ` (to ${timeLabel(to)})` : ''}</button>;
  };
  return <section aria-labelledby="cutoff-today" className="grid gap-4 rounded-2xl border border-line bg-tint p-4">
    <div className="flex flex-wrap items-center gap-3"><h3 id="cutoff-today" className="font-semibold">Today’s Emergency Override</h3><Badge value={state} tone={state === 'LOCKED' ? 'bad' : state === 'WARNING' ? 'warn' : state === 'OPEN' ? 'ok' : 'muted'} /><span className="ml-auto text-sm tabular-nums">Bangladesh time now: <b className="text-ink">{dhakaTimeLabel(now)}</b></span></div>
    {!s.enabled ? <p>Turn on the daily cutoff above to make an exception for today.</p> : <>
      <p>{s.reasonText}{s.nextChangeIso && <> <span className="tabular-nums">{s.locked ? 'Reopens' : 'Locks'} in {left}.</span></>}</p>
      <div><label className="label" htmlFor="cutoff-reason">Reason</label><input id="cutoff-reason" ref={reason} className="field bg-white" maxLength={300} placeholder="e.g. Courier pickup is late" aria-invalid={!!error} aria-describedby={error ? 'cutoff-error' : undefined} /></div>
      {error && <p id="cutoff-error" role="alert" className="text-brand-dark">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {extend(30, '+30 min')}{extend(60, '+1 hr')}
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || s.override?.mode === 'UNLOCKED'} onClick={() => set('UNLOCKED', 'Unlocked for today')}>Unlock for today</button>
        <button type="button" className="btn btn-sm" disabled={busy || s.override?.mode === 'LOCKED'} onClick={() => set('LOCKED', 'Operations locked')}><Lock size={15} aria-hidden />Lock immediately</button>
        {s.override && <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => void send(() => api('/admin/cutoff/override', 'DELETE'), 'Back to the regular schedule')}>Clear today’s override</button>}
      </div>
      <p className="text-sm">An override counts for today only and resets by itself at midnight BD time.{!activeToday && ' Today is not an active day, so there is no cutoff to extend.'}</p>
    </>}
  </section>;
}
