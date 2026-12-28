'use client';
import type { CutoffState, CutoffStatusDTO } from '@roopelle/shared';
import { CUTOFF_WARNING_SECONDS, dhakaTimeLabel, durationLabel } from '@roopelle/shared/cutoff';
import { Clock, Lock } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { TONE } from './ui';

/** The last status the server gave, with how far its clock is ahead of this device's (ms), so a wrong device clock never moves the cutoff. */
export interface LiveCutoff { status: CutoffStatusDTO; offset: number }

/** The server's time, ticking once a second. Only the parts that show a countdown use it, so the rest of the page does not redraw. */
export function useCutoffClock({ status, offset }: LiveCutoff): { now: Date; seconds: number; state: CutoffState; left: string } {
  const [local, setLocal] = useState(() => Date.now());
  useEffect(() => { const tick = () => setLocal(Date.now()); tick(); const t = setInterval(tick, 1000); return () => clearInterval(t); }, []);
  const now = local + offset;
  const seconds = status.nextChangeIso ? Math.max(0, Math.ceil((Date.parse(status.nextChangeIso) - now) / 1000)) : 0;
  const state = (status.state === 'OPEN' || status.state === 'WARNING') && status.nextChangeIso ? (seconds <= CUTOFF_WARNING_SECONDS ? 'WARNING' : 'OPEN') : status.state;
  return { now: new Date(now), seconds, state, left: seconds < 600 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` : durationLabel(seconds) };
}

/** The cutoff in the top bar: time left while open, amber in the last hour, red while locked. Narrow screens show only the short part, phones only the icon. */
export function CutoffPill({ cutoff, manage }: { cutoff: LiveCutoff; manage: boolean }) {
  const { state, left } = useCutoffClock(cutoff); const { status } = cutoff;
  if (state === 'DISABLED') return null;
  const at = status.nextChangeIso && `${dhakaTimeLabel(status.nextChangeIso)} BD`;
  const [short, long] = state === 'LOCKED' ? ['Locked', `Operations Locked${at ? ` · Reopens ${at}` : ''}`] : !at ? ['Open', 'Operations open'] : [left, state === 'WARNING' ? `Cutoff in ${left} (${at})` : `Cutoff ${at} · ${left} left`];
  const Icon = state === 'LOCKED' ? Lock : Clock;
  const cls = `inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center gap-2 rounded-full px-3 text-sm font-semibold whitespace-nowrap tabular-nums ${state === 'LOCKED' ? 'bg-brand text-white' : TONE[state === 'WARNING' ? 'warn' : 'muted']}`;
  const body = <><Icon size={15} aria-hidden /><span className="max-xl:sr-only">{long}</span><span aria-hidden className="hidden sm:inline xl:hidden">{short}</span></>;
  return manage ? <Link href="/settings#cutoff" title={`${long}. Manage the cutoff`} className={cls}>{body}</Link> : <span title={long} className={cls}>{body}</span>;
}
