import { HttpException, Injectable } from '@nestjs/common';
import { fromMinor, toMinor, type PartnerRefDTO, type SessionUserDTO, type StationPartnerDTO } from '@roopelle/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { CutoffService } from '../cutoff/cutoff.service.js';
import { resolvePartners } from '../delivery/partners.js';
import { verifiedAdvances, verifiedTotal } from './advances.js';
import { OrdersService, orderNumber } from './orders.service.js';

/** A calendar day in Bangladesh, `offsetDays` from today, as YYYY-MM-DD. */
const dhakaDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });

const include = {
  items: { orderBy: { id: 'asc' } },
  addresses: { where: { type: 'SHIPPING' }, include: { policeStation: { select: { id: true, name: true, zoneId: true, deliveryPartnerId: true } } } },
  advances: verifiedAdvances,
  packingPartner: { select: { id: true, name: true, kind: true } },
  customDeliveryPartner: { select: { id: true, name: true, kind: true } },
} satisfies Prisma.OrderInclude;
type Row = Prisma.OrderGetPayload<{ include: typeof include }>;

/**
 * What the Delivery partner collects from the Customer at the door, shown on the label: nothing for an order already paid online, else the order
 * total (or the recomputed total once a Partial delivery was recorded, `outcomeTotal`, rule in outcome.ts) less the VERIFIED Advances, never below
 * zero. A pending or rejected Advance changes nothing. Money is a plain 2-place string. This is the one place that decides it: callers load
 * `advances: verifiedAdvances` (advances.ts) with the order.
 */
export function cashToCollect(o: Pick<Row, 'paymentStatus' | 'grandTotal'> & { outcomeTotal?: Row['grandTotal'] | null; advances?: { amount: Row['grandTotal'] }[] }): string {
  if (o.paymentStatus === 'PAID') return '0.00';
  return fromMinor(Math.max(0, toMinor((o.outcomeTotal ?? o.grandTotal).toFixed(2)) - verifiedTotal(o.advances)));
}

export interface PrintDeliveryMan { name: string; phone: string | null; partnerId: string | null; custom: boolean }
const deliveryManOf = (o: Row): PrintDeliveryMan | null => (o.customDeliveryManName ? { name: o.customDeliveryManName, phone: o.customDeliveryManPhone, partnerId: o.customDeliveryPartnerId, custom: !o.customDeliveryPartnerId } : null);

export interface PrintLine { id: string; productName: string; variantName: string | null; sku: string | null; imageUrl: string | null; unitPrice: string; quantity: number; lineTotal: string }
/** Everything the invoice and the label show for one order. Money is a 2-place string; `deliveryDate` is YYYY-MM-DD. */
export interface PrintOrder {
  id: string; orderNumber: string; invoiceNumber: number | null; placedAt: Date; deliveryDate: string | null;
  customerName: string; phone: string; address: string; policeStation: string | null; partner: PartnerRefDTO | null; deliveryMan: PrintDeliveryMan | null;
  paymentMethod: string; paymentStatus: string; items: PrintLine[];
  subtotal: string; discountTotal: string; couponCode: string | null; autoDiscountName: string | null; autoDiscountTotal: string | null; shippingTotal: string; shippingMethodName: string | null;
  packagingName: string | null; packagingTotal: string; grandTotal: string; cashToCollect: string;
  confirmedAt: Date | null; status: string; outcomeTotal: string | null; paidInAdvance: string; customerNote: string | null; addressLines: string[];
}
export type PrintResult = { id: string; orderNumber: string | null; ok: false; reason: string } | { id: string; orderNumber: string; ok: true; action: 'packed' | 'reprinted'; order: PrintOrder };

function printData(o: Row, partner: StationPartnerDTO | null): PrintOrder {
  const a = o.addresses[0];
  return {
    id: o.id, orderNumber: orderNumber(o.number), invoiceNumber: o.invoiceNumber, placedAt: o.placedAt, deliveryDate: o.deliveryDate?.toISOString().slice(0, 10) ?? null,
    customerName: a?.fullName ?? '', phone: a?.phone ?? o.phone, address: a ? [a.line1, a.line2, a.area, a.city, a.district, a.postcode].filter(Boolean).join(', ') : '',
    policeStation: a?.policeStation?.name ?? null, partner: o.customDeliveryPartner ?? o.packingPartner ?? partner?.partner ?? null, deliveryMan: deliveryManOf(o), paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus,
    items: o.items.map((i) => ({ id: i.id, productName: i.productName, variantName: i.variantName, sku: i.sku, imageUrl: i.imageUrl, unitPrice: i.unitPrice.toFixed(2), quantity: i.quantity, lineTotal: i.lineTotal.toFixed(2) })),
    subtotal: o.subtotal.toFixed(2), discountTotal: o.discountTotal.toFixed(2), couponCode: o.couponCode, autoDiscountName: o.autoDiscountName, autoDiscountTotal: o.autoDiscountTotal?.toFixed(2) ?? null, shippingTotal: o.shippingTotal.toFixed(2), shippingMethodName: o.shippingMethodName,
    packagingName: o.packagingName, packagingTotal: o.packagingTotal.toFixed(2), grandTotal: o.grandTotal.toFixed(2), cashToCollect: cashToCollect(o),
    confirmedAt: o.confirmedAt, status: o.status, outcomeTotal: o.outcomeTotal?.toFixed(2) ?? null, paidInAdvance: fromMinor(verifiedTotal(o.advances)), customerNote: o.customerNote,
    addressLines: a ? [[a.line1, a.line2], [a.area, a.city, a.district, a.postcode, 'Bangladesh']].map((l) => l.filter(Boolean).join(', ')).filter(Boolean) : [],
  };
}

type Kind = 'tomorrow' | 'later' | 'overdue' | 'none';
const RANK: Record<Kind, number> = { tomorrow: 0, later: 1, overdue: 2, none: 3 };

@Injectable()
export class PackingService {
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly cutoff: CutoffService) {}

  /** The Delivery partner of every Police station in `rows`, by station id, with one query for the Zones. */
  private async partners(rows: Row[]) {
    const stations = [...new Map(rows.flatMap((o) => o.addresses[0]?.policeStation ?? []).map((s) => [s.id, s])).values()];
    const found = await resolvePartners(this.db, stations, stations.length ? await this.db.zone.findMany() : []);
    return new Map(stations.map((s, i) => [s.id, found[i]]));
  }

  /**
   * Confirmed orders only, grouped by Delivery date then Police station. Groups run: tomorrow, then later dates (soonest first), then today and
   * earlier (overdue, oldest first), then orders without a date. Stations run A to Z with "No Police station" last; orders by invoice number.
   * `date` (YYYY-MM-DD) keeps one Delivery date.
   */
  async list(date?: string) {
    const rows = await this.db.order.findMany({ where: { status: 'CONFIRMED', ...(date ? { deliveryDate: new Date(`${date}T00:00:00Z`) } : {}) }, include, orderBy: { invoiceNumber: 'asc' } });
    const partners = await this.partners(rows);
    const today = dhakaDay(); const tomorrow = dhakaDay(1);

    const byDate = new Map<string | null, Map<string | null, Row[]>>();
    for (const o of rows) {
      const d = o.deliveryDate?.toISOString().slice(0, 10) ?? null; const s = o.addresses[0]?.policeStation?.id ?? null;
      const stations = byDate.get(d) ?? new Map<string | null, Row[]>(); byDate.set(d, stations);
      stations.set(s, [...(stations.get(s) ?? []), o]);
    }
    const groups = [...byDate].map(([d, stations]) => ({
      date: d, kind: (!d ? 'none' : d === tomorrow ? 'tomorrow' : d > today ? 'later' : 'overdue') as Kind,
      stations: [...stations].map(([id, orders]) => ({
        policeStationId: id, name: orders[0].addresses[0]?.policeStation?.name ?? 'No Police station', partner: id ? partners.get(id)?.partner ?? null : null,
        orders: orders.map((o) => ({ id: o.id, orderNumber: orderNumber(o.number), invoiceNumber: o.invoiceNumber, placedAt: o.placedAt, customerName: o.addresses[0]?.fullName ?? '', phone: o.addresses[0]?.phone ?? o.phone, itemCount: o.items.reduce((n, i) => n + i.quantity, 0), paymentMethod: o.paymentMethod, cashToCollect: cashToCollect(o), partner: o.customDeliveryPartner ?? o.packingPartner ?? (id ? partners.get(id)?.partner ?? null : null), deliveryMan: deliveryManOf(o) })),
      })).sort((a, b) => Number(a.policeStationId === null) - Number(b.policeStationId === null) || a.name.localeCompare(b.name)),
    })).sort((a, b) => RANK[a.kind] - RANK[b.kind] || (a.date ?? '').localeCompare(b.date ?? ''));
    return { groups, total: rows.length, today, tomorrow };
  }

  /**
   * The print itself: Confirmed becomes Packed, Packed is only logged as reprinted, anything else is refused. Each order stands alone. While the daily
   * cutoff locks packing, a print that would pack anything is refused whole (423) and changes nothing; reprinting Packed orders still works.
   */
  async print(ids: string[], user: SessionUserDTO): Promise<PrintResult[]> {
    const wanted = [...new Set(ids)]; const actorId = user.id;
    if (await this.db.order.count({ where: { id: { in: wanted }, status: 'CONFIRMED' } })) await this.cutoff.check('packing', user);
    const done = new Map<string, { number: number; action: 'packed' | 'reprinted' }>(); const refused = new Map<string, { number: number | null; reason: string }>();
    for (const id of wanted) {
      const o = await this.db.order.findUnique({ where: { id }, select: { number: true, status: true } });
      try {
        if (!o) refused.set(id, { number: null, reason: 'Order not found' });
        else if (o.status === 'PACKED') {
          await this.db.orderLog.create({ data: { orderId: id, actorId, field: 'print', fromValue: 'PACKED', toValue: 'reprinted', note: 'Reprinted' } });
          done.set(id, { number: o.number, action: 'reprinted' });
        } else if (o.status === 'CONFIRMED') {
          await this.orders.transition(id, 'PACKED', actorId, 'Invoice and label printed', false, user);
          done.set(id, { number: o.number, action: 'packed' });
        } else refused.set(id, { number: o.number, reason: `Only a Confirmed or Packed order can be printed (this one is ${o.status})` });
      } catch (e) {
        // Someone else changed the order in between: report it and carry on with the rest.
        if (!(e instanceof HttpException)) throw e;
        refused.set(id, { number: o?.number ?? null, reason: e.message });
      }
    }
    const rows = new Map((await this.db.order.findMany({ where: { id: { in: [...done.keys()] } }, include })).map((o) => [o.id, o]));
    const partners = await this.partners([...rows.values()]);
    return wanted.map((id): PrintResult => {
      const d = done.get(id); const o = rows.get(id);
      if (!d || !o) { const r = refused.get(id); return { id, orderNumber: r?.number ? orderNumber(r.number) : null, ok: false, reason: r?.reason ?? 'Order not found' }; }
      const s = o.addresses[0]?.policeStation?.id;
      return { id, orderNumber: orderNumber(d.number), ok: true, action: d.action, order: printData(o, s ? partners.get(s) ?? null : null) };
    });
  }
}
