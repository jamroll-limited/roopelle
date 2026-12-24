import { Prisma, type IncompleteOrderStatus } from '../../generated/prisma/client.js';
import type { PrismaService, Tx } from '../../infra/prisma.service.js';

/** An incomplete order staff can still work on. */
export const OPEN_LEAD: IncompleteOrderStatus[] = ['NEW', 'CONTACTED'];
/** The same phone within this time is the same visit, whatever cart it uses. */
export const LEAD_WINDOW_MS = 24 * 3_600_000;
export const DUPLICATE = 'Duplicate';

/**
 * A customer placed an order at checkout: nobody should call them about it. The open incomplete order of this cart, else the latest one with
 * this phone, becomes CONVERTED without a staff name. An order closes one record only (`convertedOrderId` is unique); any others are dismissed as duplicates.
 */
export async function closeLeadsForOrder(tx: Tx, o: { orderId: string; cartId: string; phone: string }) {
  const since = new Date(Date.now() - LEAD_WINDOW_MS);
  const open = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM "IncompleteOrder"
    WHERE status IN ('NEW', 'CONTACTED') AND ("cartId" = ${o.cartId} OR (phone = ${o.phone} AND "lastActivityAt" >= ${since}))
    ORDER BY ("cartId" IS NOT DISTINCT FROM ${o.cartId}) DESC, "lastActivityAt" DESC, id FOR UPDATE`);
  const [best, ...rest] = open.map((l) => l.id);
  if (!best) return;
  const now = new Date();
  await tx.incompleteOrder.update({ where: { id: best }, data: { status: 'CONVERTED', convertedOrderId: o.orderId, convertedById: null, convertedAt: now } });
  if (rest.length) await tx.incompleteOrder.updateMany({ where: { id: { in: rest } }, data: { status: 'DISMISSED', dismissReason: DUPLICATE, dismissedById: null, dismissedAt: now } });
}

/**
 * An online payment failed or ran out of time, so the order it closed never happened: the customer goes back to the callers as NEW.
 * Left alone when they already started another checkout (that one is followed up instead) or when staff converted it.
 */
export async function reopenLeadForOrder(db: PrismaService, orderId: string) {
  const lead = await db.incompleteOrder.findUnique({ where: { convertedOrderId: orderId }, select: { id: true, cartId: true, phone: true, convertedById: true } });
  if (!lead || lead.convertedById) return;
  const newer = await db.incompleteOrder.count({ where: { status: { in: OPEN_LEAD }, OR: [{ phone: lead.phone }, ...(lead.cartId ? [{ cartId: lead.cartId }] : [])] } });
  if (newer) return;
  await db.incompleteOrder.updateMany({ where: { id: lead.id, status: 'CONVERTED', convertedById: null }, data: { status: 'NEW', convertedOrderId: null, convertedAt: null } });
}
