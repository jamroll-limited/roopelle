import { dayText, MONEY_METHODS, type MoneyMethod } from '@roopelle/shared';
import { z } from 'zod';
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

/** Instants inside the Bangladesh days from..to (inclusive, either may be missing), for a Prisma date filter. */
export function dhakaBetween(from?: string, to?: string) {
  if (!from && !to) return undefined;
  return { gte: from ? new Date(`${from}T00:00:00+06:00`) : undefined, lt: to ? new Date(Date.parse(`${to}T00:00:00+06:00`) + 86_400_000) : undefined };
}
/** The query of a money list: a day range, a search, the page. Unknown values are ignored, so an old or edited link still opens. */
export const listFilter = {
  from: day, to: day, q: z.string().trim().max(120).optional().transform((v) => v || undefined),
  method: z.enum(MONEY_METHODS).optional().catch(undefined), accountId: z.string().max(64).optional().transform((v) => v || undefined),
};
export const listPaging = { page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) };
export interface ListFilter { from?: string; to?: string; q?: string; method?: MoneyMethod; accountId?: string }
export interface Paging { page: number; perPage: number }
/** A page of a list; `p` null means every row (the CSV). */
export const paged = <T>(items: T[], total: number, p: Paging | null) => ({ items, total, page: p?.page ?? 1, perPage: p?.perPage ?? Math.max(total, 1), totalPages: p ? Math.ceil(total / p.perPage) : 1 });
export const slice = (p: Paging | null): { skip?: number; take?: number } => (p ? { skip: (p.page - 1) * p.perPage, take: p.perPage } : {});
/** The order number in a search box: RP-100001 or 100001. */
export const orderNumberIn = (q?: string) => { const m = /^(?:RP-)?(\d{1,9})$/i.exec(q ?? ''); return m ? Number(m[1]) : null; };
