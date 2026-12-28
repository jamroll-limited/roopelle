import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type HandoverCreateInput, type HandoverDTO, type HandoverItemDTO, type HandoverRowDTO, type HandoverScanDTO, type PartnerKind, type SessionUserDTO } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { verifiedAdvances } from '../orders/advances.js';
import { CutoffService } from '../cutoff/cutoff.service.js';
import { OrderSmsService } from '../orders/order-sms.service.js';
import { OrdersService, orderNumber } from '../orders/orders.service.js';
import { cashToCollect } from '../orders/packing.service.js';
import { assignablePartner, partnerForStation } from './partners.js';

const include = {
  partner: { select: { id: true, name: true, kind: true } },
  createdBy: { select: { name: true } },
  acceptedBy: { select: { name: true } },
  items: { orderBy: { scannedAt: 'desc' }, include: { order: { select: { number: true, invoiceNumber: true, phone: true, paymentStatus: true, grandTotal: true, advances: verifiedAdvances, addresses: { where: { type: 'SHIPPING' }, take: 1, include: { policeStation: { select: { name: true } } } } } } } },
} satisfies Prisma.HandoverInclude;
type Row = Prisma.HandoverGetPayload<{ include: typeof include }>;

// Orders already past Packed: a parcel scanned for one of these is refused as "already handed over".
const AFTER_HANDOVER = ['HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'];

function item(i: Row['items'][number]): HandoverItemDTO {
  const o = i.order; const a = o.addresses[0];
  return {
    id: i.id, orderId: i.orderId, orderNumber: orderNumber(o.number), invoiceNumber: o.invoiceNumber, customerName: a?.fullName ?? '', phone: a?.phone ?? o.phone,
    address: a ? [a.line1, a.line2, a.area, a.city, a.district, a.postcode].filter(Boolean).join(', ') : '', policeStation: a?.policeStation?.name ?? null,
    cashToCollect: cashToCollect(o), scannedAt: i.scannedAt.toISOString(), flagged: i.flagged, flagReason: i.flagReason,
  };
}

/** `parcels` and `cashToCollect` count the parcels not flagged. The age runs from opening to acceptance, or to now while it waits. */
function row(h: Row): HandoverRowDTO {
  const kept = h.items.filter((i) => !i.flagged);
  return {
    id: h.id, partner: { id: h.partner.id, name: h.partner.name, kind: h.partner.kind as PartnerKind }, deliveryDate: h.deliveryDate.toISOString().slice(0, 10), status: h.status, createdAt: h.createdAt.toISOString(),
    createdBy: h.createdBy?.name ?? null, acceptedAt: h.acceptedAt?.toISOString() ?? null, acceptedBy: h.acceptedBy?.name ?? null,
    ageMinutes: Math.max(0, Math.floor(((h.acceptedAt?.getTime() ?? Date.now()) - h.createdAt.getTime()) / 60_000)),
    parcels: kept.length, flagged: h.items.length - kept.length, cashToCollect: fromMinor(kept.reduce((s, i) => s + toMinor(cashToCollect(i.order)), 0)),
  };
}
const full = (h: Row): HandoverDTO => ({ ...row(h), items: h.items.map(item) });

/**
 * Store scans Packed parcels into a Handover for one in-house Delivery man; he accepts it (or flags parcels he did not receive) and the
 * accepted orders become Handed over. The database allows an order in one open parcel row only (HandoverItem_one_open), and every write
 * to an open Handover first takes a share lock on it so a scan can never land after the Handover was accepted or cancelled.
 * The daily cutoff locks opening, scanning and accepting; taking a parcel back or cancelling a Handover only undoes, so it stays possible.
 */
@Injectable()
export class HandoversService {
  private readonly log = new Logger('Handovers');
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly orderSms: OrderSmsService, private readonly audit: AuditService, private readonly cutoff: CutoffService) {}

  /** Active in-house Delivery men Store can open a Handover for. */
  partners() {
    return this.db.deliveryPartner.findMany({ where: { kind: 'IN_HOUSE', ...assignablePartner }, orderBy: { name: 'asc' }, select: { id: true, name: true, phone: true } });
  }

  /** Not yet accepted by default (oldest first, so the longest wait leads); `status` ACCEPTED or all shows the rest. `before` (a Bangladesh day) keeps the ones whose delivery date is earlier: still open when their day ended. */
  async list(q: { partnerId?: string; status?: string; before?: string; page: number; perPage: number }, withItems: boolean) {
    const where: Prisma.HandoverWhereInput = { ...(q.partnerId ? { partnerId: q.partnerId } : {}), ...(q.before ? { deliveryDate: { lt: new Date(`${q.before}T00:00:00.000Z`) } } : {}), ...(q.status === 'all' ? {} : { status: q.status === 'ACCEPTED' ? 'ACCEPTED' : 'OPEN' }) };
    const [total, rows] = await Promise.all([
      this.db.handover.count({ where }),
      this.db.handover.findMany({ where, include, orderBy: { createdAt: where.status === 'OPEN' ? 'asc' : 'desc' }, skip: (q.page - 1) * q.perPage, take: q.perPage }),
    ]);
    return { items: rows.map(withItems ? full : row), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  async get(id: string, partnerId?: string): Promise<HandoverDTO> {
    const h = await this.db.handover.findFirst({ where: { id, ...(partnerId ? { partnerId } : {}) }, include });
    if (!h) throw new NotFoundException('Handover not found');
    return full(h);
  }

  async create(b: HandoverCreateInput, user: SessionUserDTO, ip?: string) {
    const actorId = user.id;
    await this.cutoff.assertAllowed('dispatch', user, undefined, ip);
    const partner = await this.db.deliveryPartner.findFirst({ where: { id: b.partnerId, kind: 'IN_HOUSE', ...assignablePartner }, select: { id: true } });
    if (!partner) throw new BadRequestException('Choose an active in-house Delivery man');
    const h = await this.db.handover.create({ data: { partnerId: partner.id, deliveryDate: new Date(`${b.deliveryDate}T00:00:00.000Z`), createdById: actorId }, include });
    await this.audit.log(actorId, 'handover.create', 'Handover', h.id, undefined, { partnerId: partner.id, deliveryDate: b.deliveryDate }, ip);
    return full(h);
  }

  private async lockOpen(tx: Tx, id: string) {
    const [h] = await tx.$queryRaw<{ status: string; partnerId: string }[]>(Prisma.sql`SELECT "status"::text AS "status", "partnerId" FROM "Handover" WHERE "id" = ${id} FOR SHARE`);
    if (!h) throw new NotFoundException('Handover not found');
    if (h.status !== 'OPEN') throw new ConflictException('This Handover was already accepted');
    return h;
  }

  /** `code` is what the label barcode carries: the invoice number. Every refusal is a 400 with the reason and adds nothing. A parcel for another Delivery man's Police station is still added, with a `warning`. */
  async scan(id: string, scanned: string, user: SessionUserDTO, ip?: string): Promise<HandoverScanDTO> {
    const actorId = user.id;
    await this.cutoff.assertAllowed('dispatch', user, { type: 'Handover', id }, ip);
    const code = scanned.replace(/^#?INV-\d{4}-0*(?=\d)/i, ''); // staff may type the number as the invoice prints it
    let warning: HandoverScanDTO['warning'];
    try {
      await this.db.$transaction(async (tx) => {
        const h = await this.lockOpen(tx, id);
        if (!/^\d{1,9}$/.test(code)) throw new BadRequestException(`"${code}" is not an invoice number. Scan the barcode on the label.`);
        const o = await tx.order.findUnique({ where: { invoiceNumber: Number(code) }, select: { id: true, number: true, status: true, addresses: { where: { type: 'SHIPPING' }, take: 1, select: { policeStationId: true } } } });
        if (!o) throw new BadRequestException(`No order has invoice number ${code}`);
        const n = orderNumber(o.number);
        if (AFTER_HANDOVER.includes(o.status)) throw new BadRequestException(`${n} was already handed over`);
        if (o.status !== 'PACKED') throw new BadRequestException(`${n} is ${o.status.replace('_', ' ').toLowerCase()}; only a Packed order can be scanned`);
        const open = await tx.handoverItem.findFirst({ where: { orderId: o.id, open: true }, select: { handoverId: true, handover: { select: { partner: { select: { name: true } } } } } });
        if (open) throw new BadRequestException(open.handoverId === id ? `${n} is already scanned into this Handover` : `${n} is already in an open Handover for ${open.handover.partner.name}`);
        await tx.handoverItem.create({ data: { handoverId: id, orderId: o.id, scannedById: actorId } });
        const stationId = o.addresses[0]?.policeStationId;
        const hit = stationId ? await partnerForStation(tx, stationId) : null;
        if (hit && hit.partner.id !== h.partnerId) warning = { assignedPartner: { id: hit.partner.id, name: hit.partner.name }, message: `${n} is assigned to ${hit.partner.name}, not this Delivery man. It was added anyway.` };
        await this.audit.log(actorId, 'handover.scan', 'Handover', id, undefined, { orderId: o.id }, ip, tx);
      });
    } catch (e) {
      // Two scans of one order raced past the checks; the partial unique index let one through.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('That order is already in an open Handover');
      throw e;
    }
    return { ...(await this.get(id)), ...(warning ? { warning } : {}) };
  }

  /** Take back a mis-scan before the Handover is accepted. */
  async remove(id: string, orderId: string, actorId: string, ip?: string) {
    await this.db.$transaction(async (tx) => {
      await this.lockOpen(tx, id);
      if (!(await tx.handoverItem.deleteMany({ where: { handoverId: id, orderId } })).count) throw new NotFoundException('That parcel is not in this Handover');
    });
    await this.audit.log(actorId, 'handover.remove', 'Handover', id, { orderId }, undefined, ip);
    return this.get(id);
  }

  /** Drop a Handover opened by mistake; its orders were never moved, so they stay Packed. */
  async cancel(id: string, actorId: string, ip?: string) {
    if (!(await this.db.handover.deleteMany({ where: { id, status: 'OPEN' } })).count) {
      throw (await this.db.handover.count({ where: { id } })) ? new ConflictException('This Handover was already accepted') : new NotFoundException('Handover not found');
    }
    await this.audit.log(actorId, 'handover.cancel', 'Handover', id, { status: 'OPEN' }, undefined, ip);
  }

  private ownPartner(userId: string) {
    return this.db.deliveryPartner.findUnique({ where: { employeeId: userId }, select: { id: true, name: true, phone: true, employee: { select: { phone: true } } } });
  }

  /** A Delivery man's own Handover; anyone else's is a 404, never a 403, so its existence is not revealed. */
  async getOwn(userId: string, id: string) {
    const p = await this.ownPartner(userId);
    if (!p) throw new NotFoundException('Handover not found');
    return this.get(id, p.id);
  }

  /**
   * He accepts the whole Handover except the parcels he lists as not received. All moves to Handed over commit together; a parcel whose
   * order stopped being Packed meanwhile (for example Cancelled) is set aside the same way as a flagged one. The Customer SMS goes
   * out after the commit, once per moved order: only the request that wins the OPEN to ACCEPTED change gets that far.
   */
  async accept(user: SessionUserDTO, id: string, flagged: { orderId: string; reason?: string }[], ip?: string) {
    const userId = user.id;
    const p = await this.ownPartner(userId);
    const own = p && (await this.db.handover.findFirst({ where: { id, partnerId: p.id }, select: { id: true } }));
    if (!p || !own) throw new NotFoundException('Handover not found');
    await this.cutoff.assertAllowed('dispatch', user, { type: 'Handover', id }, ip);
    const flags = new Map(flagged.map((f) => [f.orderId, f.reason]));
    const moved: string[] = [];
    await this.db.$transaction(async (tx) => {
      const won = await tx.handover.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedById: userId } });
      if (!won.count) throw new ConflictException('This Handover was already accepted');
      const items = await tx.handoverItem.findMany({ where: { handoverId: id }, include: { order: { select: { status: true } } } });
      if (!items.length) throw new BadRequestException('There are no parcels in this Handover');
      if ([...flags.keys()].some((orderId) => !items.some((i) => i.orderId === orderId))) throw new BadRequestException('A flagged parcel is not in this Handover');
      const at = new Date();
      for (const i of items) {
        const stale = i.order.status !== 'PACKED';
        if (flags.has(i.orderId) || stale) {
          const reason = stale ? `Order is ${i.order.status.toLowerCase().replace('_', ' ')}` : flags.get(i.orderId) ?? null;
          await tx.handoverItem.update({ where: { id: i.id }, data: { flagged: true, flagReason: reason, flaggedAt: at } });
          if (!stale) await tx.orderLog.create({ data: { orderId: i.orderId, actorId: userId, field: 'handover', fromValue: 'scanned', toValue: 'flagged', note: `${p.name} did not receive this parcel${reason ? `: ${reason}` : ''}` } });
        } else {
          await this.orders.handOverIn(tx, i.orderId, userId, `Handover accepted by ${p.name}`);
          moved.push(i.orderId);
        }
      }
      await tx.handoverItem.updateMany({ where: { handoverId: id }, data: { open: false } });
    }, { timeout: 30_000 });
    const info = { deliveryManName: p.name, deliveryManPhone: p.phone ?? p.employee?.phone ?? undefined };
    await Promise.all(moved.map(async (orderId) => {
      await this.orderSms.send(orderId, 'handedOver', info);
      await this.orders.notifyHandedOver(orderId).catch((e: Error) => this.log.warn(e.message));
    }));
    await this.audit.log(userId, 'handover.accept', 'Handover', id, { status: 'OPEN' }, { status: 'ACCEPTED', handedOver: moved.length, flagged: flags.size }, ip);
    return this.get(id, p.id);
  }
}
