import type { OrderStatus, Prisma } from '../../generated/prisma/client.js';

/** An online order the gateway has not confirmed (see isUnpaidOnline): Pending in status, shown under Awaiting payment instead of Pending. */
export const UNPAID_ONLINE: Prisma.OrderWhereInput = { status: 'PENDING', paymentMethod: { not: 'cod' }, paymentStatus: { not: 'PAID' } };

/** The Bangladesh day `d` (YYYY-MM-DD) starts at this moment; `plus` moves it on. */
export const dhakaStart = (d: string, plus = 0) => new Date(new Date(`${d}T00:00:00+06:00`).getTime() + plus);

/**
 * Orders that moved into one of `statuses` within the Bangladesh days from..to (inclusive, either end optional), each once however often it did.
 * It reads OrderStatusHistory, the row OrdersService.move writes together with the Order log's status line, and that order creation writes for Pending (the log has no
 * row at creation). The Dashboard figures and the Orders list's `entered` filter both use this, so a figure and the list its link opens always agree.
 */
export function enteredWhere(statuses: OrderStatus[], from?: string, to?: string): Prisma.OrderWhereInput {
  return { statusHistory: { some: { toStatus: { in: statuses }, createdAt: { ...(from ? { gte: dhakaStart(from) } : {}), ...(to ? { lt: dhakaStart(to, 86_400_000) } : {}) } } } };
}
