import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type MissingGoodsInput, type MissingGoodsRowDTO, type OrderRefusedDTO } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { OUTCOME_STATUSES } from '../orders/outcome.js';
import { orderNumber } from '../orders/orders.service.js';
import { StockService } from '../stock/stock.service.js';
import { deliveryInclude, outcomeLine } from './outcomes.service.js';
import { deliveryPartnersOf, postMissingGoods } from './partner-ledger.js';

const row = (m: Prisma.MissingGoodsGetPayload<{ include: { orderItem: { select: { productName: true } }; createdBy: { select: { name: true } } } }>): MissingGoodsRowDTO => ({
  id: m.id, orderItemId: m.orderItemId, productName: m.orderItem.productName, quantity: m.quantity, unitPrice: m.unitPrice.toFixed(2), amount: m.amount.toFixed(2),
  note: m.note, createdBy: m.createdBy?.name ?? null, createdAt: m.createdAt.toISOString(),
});

/** Units of an order line a Return already accounts for: received and waiting for the check (the whole quantity), or checked and found fit or Unfit. Checked units not found are Missing goods rows. */
export async function returnedUnits(tx: Tx, orderItemId: string) {
  const lines = await tx.returnLine.findMany({ where: { orderItemId }, select: { open: true, quantity: true, fitQuantity: true, unfitQuantity: true } });
  return lines.reduce((n, l) => n + (l.open ? l.quantity : (l.fitQuantity ?? 0) + (l.unfitQuantity ?? 0)), 0);
}

/**
 * Store records refused goods the Delivery man did not bring back. Per order line the limit is what the Customer refused (`quantity - keptQuantity`)
 * minus what was already recorded. Each record writes a MissingGoods row (the value `quantity x unit sale price`, owed by the Delivery partner whose accepted
 * Handover carried the order, and a MISSING_GOODS entry for it on that partner's ledger, in the same transaction) and writes the stock off as Lost on the line's original Batch(es).
 * Ticket 23 (Return check) calls `recordIn` when the checked quantity is below the received one.
 */
@Injectable()
export class MissingGoodsService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService, private readonly audit: AuditService) {}

  /** The refused lines of an order, what was recorded as missing, and the Delivery partner the goods are expected back from. */
  async get(orderId: string): Promise<OrderRefusedDTO> {
    const o = await this.db.order.findUnique({ where: { id: orderId }, include: { ...deliveryInclude, customDeliveryPartner: { select: { id: true, name: true, kind: true } }, missingGoods: { orderBy: { createdAt: 'asc' }, include: { orderItem: { select: { productName: true } }, createdBy: { select: { name: true } } } } } });
    if (!o) throw new NotFoundException('Order not found');
    const handover = await this.db.handoverItem.findFirst({ where: { orderId, flagged: false, handover: { status: 'ACCEPTED' } }, select: { handover: { select: { partner: { select: { id: true, name: true, kind: true } } } } } });
    return { orderId, partner: handover?.handover.partner ?? o.customDeliveryPartner ?? null, lines: o.items.map(outcomeLine).filter((l) => l.refused > 0), missingGoods: o.missingGoods.map(row) };
  }

  async record(orderId: string, input: MissingGoodsInput, actorId: string, ip?: string) {
    const created = await this.db.$transaction((tx) => this.recordIn(tx, orderId, input, actorId), { timeout: 30_000 });
    await this.audit.log(actorId, 'order.missing-goods', 'Order', orderId, undefined, { missingGoodsId: created.id, orderItemId: created.orderItemId, quantity: created.quantity, amount: created.amount.toFixed(2), deliveryPartnerId: created.deliveryPartnerId }, ip);
    return this.get(orderId);
  }

  /**
   * Records Missing goods inside the caller's transaction (also used by the Return check for the units a Return did not bring back). The line is locked first,
   * so two Store users cannot both pass the limit check for the same units. Units a Return already brought back (fit or Unfit, or waiting to be checked) are not
   * refused-and-missing, so they come off the limit and are skipped when the Batches are picked.
   */
  async recordIn(tx: Tx, orderId: string, input: MissingGoodsInput, actorId: string) {
    const [locked] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "OrderItem" WHERE id = ${input.orderItemId} AND "orderId" = ${orderId} FOR UPDATE`);
    if (!locked) throw new NotFoundException('Order line not found');
    const item = await tx.orderItem.findUniqueOrThrow({ where: { id: input.orderItemId }, include: { order: { select: { status: true, number: true } } } });
    if (!OUTCOME_STATUSES.includes(item.order.status) || item.keptQuantity === null) throw new BadRequestException('Missing goods can only be recorded after the delivery outcome is set');
    const recorded = (await tx.missingGoods.aggregate({ where: { orderItemId: item.id }, _sum: { quantity: true } }))._sum.quantity ?? 0;
    const accounted = recorded + (await returnedUnits(tx, item.id));
    const open = item.quantity - item.keptQuantity - accounted;
    if (input.quantity > open) throw new BadRequestException({ message: open > 0 ? `Only ${open} refused ${open === 1 ? 'unit is' : 'units are'} still expected back` : 'Nothing refused on this line is still expected back', errors: [{ path: 'quantity', message: `At most ${Math.max(open, 0)}` }] });
    const partnerId = await this.partnerOf(tx, orderId);
    const amount = fromMinor(toMinor(item.unitPrice.toFixed(2)) * input.quantity);
    const m = await tx.missingGoods.create({ data: { deliveryPartnerId: partnerId, orderId, orderItemId: item.id, quantity: input.quantity, unitPrice: item.unitPrice, amount, note: input.note ?? null, createdById: actorId } });
    await postMissingGoods(tx, { partnerId, orderId, orderNumber: orderNumber(item.order.number), missingGoodsId: m.id, amount: m.amount.toFixed(2), quantity: m.quantity, productName: item.productName, actorId });
    if (item.variantId) await this.stock.lose(tx, { variantId: item.variantId, orderId, orderItemId: item.id, fallbackBatchId: item.batchId, quantity: input.quantity, referenceId: m.id, note: input.note, actorId, skip: accounted });
    return m;
  }

  /** The Delivery partner the goods are expected back from: the one whose accepted Handover carried the order, else Pathao for an order booked with a Pathao Consignment. */
  private async partnerOf(tx: Tx, orderId: string) {
    const partner = (await deliveryPartnersOf(tx, [orderId])).get(orderId);
    if (!partner) throw new BadRequestException('This order was not handed to a Delivery partner');
    return partner.id;
  }
}
