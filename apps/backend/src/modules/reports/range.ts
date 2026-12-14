import { dayText } from '@roopelle/shared';
import { dhakaDay, fieldError } from '../purchases/purchases.service.js';

/** Malformed days are ignored, so an old or edited link still opens (this month so far). */
const day = dayText.optional().catch(undefined);
export const range = { from: day, to: day };
export interface RangeInput { from?: string; to?: string }

export function reportRange(f: RangeInput) {
  const today = dhakaDay(new Date());
  const from = f.from ?? `${today.slice(0, 8)}01`;
  const to = f.to ?? today;
  if (from > to) throw fieldError('from', 'The first day cannot be after the last day');
  return { from, to };
}
