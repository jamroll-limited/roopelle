import type { CutoffOverride, CutoffSettings, CutoffState, CutoffStatusDTO } from './types';

/**
 * The daily operations cutoff: once it is reached, staff cannot pack or dispatch until the next cycle opens. Orders keep arriving all the time.
 * Everything here is pure and works in Bangladesh time (UTC+6, no daylight saving) whatever the timezone of the machine.
 */
export const CUTOFF_KEY = 'operations.cutoff';
export const CUTOFF_SCOPES = ['dispatch', 'packing', 'confirm'] as const;
export type CutoffScope = (typeof CUTOFF_SCOPES)[number];
export const CUTOFF_OVERRIDE_MODES = ['UNLOCKED', 'LOCKED', 'EXTENDED'] as const;
export type CutoffOverrideMode = (typeof CUTOFF_OVERRIDE_MODES)[number];

export const CUTOFF_DEFAULTS: CutoffSettings = {
  enabled: false, cutoffTime: '16:00', reopenTime: '09:00', activeDays: [0, 1, 2, 3, 4, 5, 6],
  lockScope: { dispatch: true, packing: true, confirm: false }, allowSuperAdminBypass: false, override: null,
};
export const CUTOFF_WARNING_SECONDS = 3600;

const DAY = 86_400_000;
const MINUTE = 60_000;
const OFFSET = 6 * 3_600_000;
/** Days since 1 January 1970 on the Bangladesh calendar. */
const dayNumber = (ms: number) => Math.floor((ms + OFFSET) / DAY);
const dayText = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const instant = (n: number, t: string) => n * DAY - OFFSET + minutes(t) * MINUTE;
const isActive = (s: CutoffSettings, n: number) => s.activeDays.includes(new Date(n * DAY).getUTCDay());
const overrideOn = (s: CutoffSettings, n: number) => (s.override?.date === dayText(n) ? s.override : null);
const sameDay = (s: CutoffSettings) => minutes(s.cutoffTime) < minutes(s.reopenTime);
const cutoffOn = (s: CutoffSettings, n: number) => { const o = overrideOn(s, n); return (o?.mode === 'EXTENDED' && o.extendedCutoffTime) || s.cutoffTime; };

export const dhakaDate = (now: Date) => dayText(dayNumber(now.getTime()));
/** "16:00" to "4:00 PM". */
export const timeLabel = (t: string) => { const m = minutes(t); const h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
/** The Bangladesh clock time of a moment, as "4:00 PM". */
export const dhakaTimeLabel = (at: Date | string) => timeLabel(new Date(new Date(at).getTime() + OFFSET).toISOString().slice(11, 16));
/** "2h 15m", "34m", or "1d 3h" past a day. Rounded up, so it never says 0m while time is left. */
export function durationLabel(seconds: number) {
  const m = Math.max(0, Math.ceil(seconds / 60)); const h = Math.floor(m / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function lockedAt(s: CutoffSettings, at: number): boolean {
  const n = dayNumber(at); const o = overrideOn(s, n);
  if (o?.mode === 'UNLOCKED') return false;
  if (o?.mode === 'LOCKED') return true;
  const started = isActive(s, n) && at >= instant(n, cutoffOn(s, n));
  if (sameDay(s)) return started && at < instant(n, s.reopenTime);
  return started || (isActive(s, n - 1) && at < instant(n, s.reopenTime)); // yesterday's lock, still running
}

/** The next moment the lock starts or ends. Only these times of day can change it, so each is tried in turn. */
function nextChange(s: CutoffSettings, now: number, locked: boolean): number | null {
  const today = dayNumber(now);
  for (let n = today; n <= today + 8; n++) {
    const times = [instant(n, '00:00'), instant(n, cutoffOn(s, n)), instant(n, s.reopenTime)].filter((t) => t > now).sort((a, b) => a - b);
    for (const t of times) if (lockedAt(s, t) !== locked) return t;
  }
  return null;
}

/** The cutoff of the cycle being worked on: the one that is running a lock now, else the next one to come. */
function cycleCutoff(s: CutoffSettings, now: number, locked: boolean): number | null {
  const today = dayNumber(now);
  for (let n = locked ? today - 1 : today; n <= today + 8; n++) {
    const early = overrideOn(s, n)?.mode === 'LOCKED' ? Date.parse(s.override!.updatedAt) : Infinity;
    const active = isActive(s, n);
    const start = Math.min(early, active ? instant(n, cutoffOn(s, n)) : Infinity);
    if (start === Infinity) continue;
    const end = Math.max(early === Infinity ? 0 : instant(n + 1, '00:00'), active ? instant(sameDay(s) ? n : n + 1, s.reopenTime) : 0);
    if (end > now) return start;
  }
  return null;
}

function reasonOf(s: CutoffSettings, today: CutoffOverride | null, state: CutoffState, cutoff: string, change: number | null) {
  const at = change === null ? '' : `${dhakaTimeLabel(new Date(change))} BD`;
  if (state === 'DISABLED') return 'The daily operations cutoff is off.';
  if (state === 'LOCKED') {
    const why = today?.mode === 'LOCKED' ? `Daily operations were locked by ${today.updatedByName}: ${today.reason}.` : `Daily operations are locked (Cutoff: ${timeLabel(cutoff)} BD).`;
    return `${why} New orders continue to arrive and will be processed in the next cycle${at ? ` starting at ${at}` : ''}.`;
  }
  if (today?.mode === 'UNLOCKED') return `Unlocked for today by ${today.updatedByName}: ${today.reason}.`;
  if (today?.mode === 'EXTENDED') return `Today’s cutoff was extended to ${timeLabel(cutoff)} BD by ${today.updatedByName}: ${today.reason}.`;
  return at ? `Pack and dispatch before the cutoff at ${at}.` : 'Operations are open.';
}

export function evaluateCutoff(settings: CutoffSettings, now: Date = new Date()): CutoffStatusDTO {
  const ms = now.getTime(); const today = dayNumber(ms); const s = settings;
  const locked = s.enabled && lockedAt(s, ms);
  const change = s.enabled ? nextChange(s, ms, locked) : null;
  const seconds = change === null ? null : Math.ceil((change - ms) / 1000);
  const state: CutoffState = !s.enabled ? 'DISABLED' : locked ? 'LOCKED' : seconds !== null && seconds <= CUTOFF_WARNING_SECONDS ? 'WARNING' : 'OPEN';
  const cycle = s.enabled ? cycleCutoff(s, ms, locked) : null;
  const override = overrideOn(s, today); const effectiveCutoffTime = cutoffOn(s, today);
  return {
    enabled: s.enabled, locked, state, serverNowIso: now.toISOString(), bdTimeLabel: dhakaTimeLabel(now), bdDate: dayText(today),
    cutoffTime: s.cutoffTime, effectiveCutoffTime, reopenTime: s.reopenTime, activeDays: s.activeDays,
    secondsUntilChange: seconds, nextChangeIso: change === null ? null : new Date(change).toISOString(), cycleCutoffIso: cycle === null ? null : new Date(cycle).toISOString(),
    lockScope: s.lockScope, allowSuperAdminBypass: s.allowSuperAdminBypass, override, reasonText: reasonOf(s, override, state, effectiveCutoffTime, change),
  };
}

/** Whether an order placed at `placedAt` is part of the current cycle; null when the cutoff is off. */
export const orderCycle = (status: Pick<CutoffStatusDTO, 'cycleCutoffIso'> | null, placedAt: string | Date): 'before' | 'after' | null =>
  (status?.cycleCutoffIso ? (new Date(placedAt).getTime() < Date.parse(status.cycleCutoffIso) ? 'before' : 'after') : null);

/** Today's cutoff moved by `add` minutes, counted from now when it has already passed. Null when that runs past midnight. */
export function extendedTime(effectiveCutoffTime: string, now: Date, add: number): string | null {
  const passed = Math.ceil((now.getTime() + OFFSET - dayNumber(now.getTime()) * DAY) / MINUTE);
  const m = Math.max(minutes(effectiveCutoffTime), passed) + add;
  return m < 24 * 60 ? clock(m) : null;
}
