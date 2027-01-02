import { HttpException, Inject, Injectable, Logger, NotFoundException, BadRequestException, type OnModuleInit } from '@nestjs/common';
import { fromMinor, normalizeBdPhone, toMinor, type OrderStatus, type SessionUserDTO } from '@roopelle/shared';
import { config } from '../../config.js';
import { Prisma, type Consignment } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { CutoffService } from '../cutoff/cutoff.service.js';
import { resolvePartners } from '../delivery/partners.js';
import { verifiedAdvances } from '../orders/advances.js';
import { OrderSmsService } from '../orders/order-sms.service.js';
import { OrdersService, orderNumber } from '../orders/orders.service.js';
import { cashToCollect } from '../orders/packing.service.js';
import { missingPathaoConfig, PathaoError, trackingUrl, type PathaoAdapter, type PathaoCustomerSuccess } from './adapter.js';
import { PATHAO_ADAPTER, pathaoCredentials } from './pathao.providers.js';
import { PathaoPayoutService } from './pathao-payout.service.js';

const LOCATIONS_JOB = 'pathao-locations';
const SYNC_KEY = 'pathao.locations.sync';
/** A booking that has been STARTED this long without an answer was cut off (crash or restart): staff may clear it. */
const STUCK_MS = 300_000;

function httpOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : '';
  } catch { return ''; }
}

function pathaoMode() {
  if (config.PATHAO_DRIVER === 'fake') return 'fake';
  switch (httpOrigin(config.PATHAO_BASE_URL ?? '')) {
    case 'https://api-hermes.pathao.com': return 'production';
    case 'https://courier-api-sandbox.pathao.com': return 'sandbox';
    default: return 'custom';
  }
}

export type BookResult = { orderId: string; orderNumber: string | null } & ({ ok: true; consignmentId: string; trackingUrl: string } | { ok: false; reason: string });
export interface SyncStatus { state: 'idle' | 'running' | 'done' | 'failed'; startedAt?: string; finishedAt?: string; cities?: number; zones?: number; areas?: number; failedZones?: number; error?: string }
export interface WebhookEvent { event: string; consignmentId: string; updatedAt: string; reason?: string; collectedAmount?: string; deliveryFee?: string; /** Pathao's whole fee (delivery fee + COD fee + extra charge - discounts). */ totalFee?: string; invoiceId?: string; /** Resync: the status text when it maps to no event. */ label?: string }

/** What each Pathao event does to our Order: a status it moves to, and whether staff must look at it. Events not listed only write the Order log. */
const RULES: Record<string, { to?: Extract<OrderStatus, 'DELIVERED' | 'PARTIAL_DELIVERY' | 'RETURNED'>; flag?: boolean }> = {
  'order.delivered': { to: 'DELIVERED' },
  'order.partial-delivery': { to: 'PARTIAL_DELIVERY' },
  'order.returned': { to: 'RETURNED' },
  'order.pickup-failed': { flag: true },
  'order.pickup-cancelled': { flag: true },
  'order.on-hold': { flag: true },
  'order.delivery-failed': { flag: true },
  // Meaning not documented (research/pathao-api.md): log and let staff decide.
  'order.paid-return': { flag: true },
  'order.exchanged': { flag: true },
};
/** The info call names statuses differently from the webhook (sample slug `Pending`): lower-cased letters of the slug or text, to the event they mean. */
const STATUS_EVENT: Record<string, string> = {
  delivered: 'order.delivered', partialdelivery: 'order.partial-delivery', return: 'order.returned', returned: 'order.returned',
  pickupfailed: 'order.pickup-failed', pickupcancelled: 'order.pickup-cancelled', onhold: 'order.on-hold', deliveryfailed: 'order.delivery-failed',
  paidreturn: 'order.paid-return', exchange: 'order.exchanged',
};
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
/** Pathao's `updated_at` is Bangladesh local time without an offset. */
const bdTime = (s: string) => {
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? new Date(`${s.replace(' ', 'T')}+06:00`) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

const orderInclude = {
  items: { select: { productName: true, quantity: true, variantId: true } },
  addresses: { where: { type: 'SHIPPING' as const }, take: 1, include: { policeStation: { select: { id: true, name: true, zoneId: true, deliveryPartnerId: true, pathaoCityId: true, pathaoZoneId: true, pathaoAreaId: true } } } },
  consignment: true,
  advances: verifiedAdvances,
} satisfies Prisma.OrderInclude;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

@Injectable()
export class PathaoService implements OnModuleInit {
  private readonly log = new Logger('Pathao');
  constructor(
    private readonly db: PrismaService, private readonly orders: OrdersService, private readonly orderSms: OrderSmsService, private readonly payouts: PathaoPayoutService,
    private readonly queue: QueueService, @Inject(PATHAO_ADAPTER) readonly adapter: PathaoAdapter, private readonly redis: RedisService, private readonly cutoff: CutoffService,
  ) {}

  /**
   * Pathao's delivery record for each phone, for the Success rate column. A phone's answer is kept 24 hours and a failed check
   * 10 minutes, so an order list reloading does not ask Pathao again. `null` = could not check. Outside production, or without credentials, nothing is asked.
   */
  async customerSuccess(phones: string[]): Promise<{ available: boolean; rates: Record<string, (PathaoCustomerSuccess & { rate: number | null }) | null> }> {
    const wanted = [...new Set(phones.map(normalizeBdPhone).filter((p) => /^01\d{9}$/.test(p)))];
    // The merchant panel holds live data only, so a sandbox or half-configured setup asks nothing.
    const mode = pathaoMode();
    if (mode !== 'fake' && (mode !== 'production' || missingPathaoConfig(pathaoCredentials()).length)) return { available: false, rates: {} };
    const rates: Record<string, (PathaoCustomerSuccess & { rate: number | null }) | null> = {};
    const one = async (phone: string) => {
      const key = `pathao:success:v2:${phone}`; // v2: entries from before the rating was kept
      const hit = await this.redis.client.get(key).catch(() => null);
      let got: PathaoCustomerSuccess | null;
      if (hit) got = (JSON.parse(hit) as { r: PathaoCustomerSuccess | null }).r;
      else {
        try { got = await this.adapter.customerSuccess(phone); } catch (e) { this.log.warn(`Customer success check failed: ${(e as Error).message}`); got = null; }
        await this.redis.client.set(key, JSON.stringify({ r: got }), 'EX', got ? 86_400 : 600).catch(() => undefined);
      }
      rates[phone] = got && { ...got, rating: got.rating ?? null, rate: got.total ? Math.round((got.delivered / got.total) * 100) : null };
    };
    // Four at a time: a full page of new phones finishes quickly without a burst at Pathao.
    const queue = [...wanted];
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => { for (let p = queue.shift(); p; p = queue.shift()) await one(p); }));
    return { available: true, rates };
  }

  onModuleInit() {
    this.queue.process(LOCATIONS_JOB, () => this.syncLocations());
  }

  setup() {
    const origin = httpOrigin(config.PUBLIC_API_URL);
    return {
      mode: pathaoMode(), missingConfig: missingPathaoConfig(pathaoCredentials()), storeId: config.PATHAO_STORE_ID ?? null,
      webhookConfigured: !!config.PATHAO_WEBHOOK_SECRET, webhookUrl: origin ? `${origin}/api/v1/webhooks/pathao` : '',
    };
  }

  async checkStore() {
    if (config.PATHAO_DRIVER === 'fake') throw new BadRequestException('Set PATHAO_DRIVER to http to check the merchant account.');
    const missing = missingPathaoConfig(pathaoCredentials());
    if (missing.length) throw new BadRequestException(`Pathao is not configured: set ${missing.join(', ')}`);
    const store = await this.adapter.configuredStore().catch((e: unknown) => {
      const detail = e instanceof Error && /did not answer|Could not reach/i.test(e.message) ? ` (${e.message})` : '';
      throw new BadRequestException(`Could not read Pathao stores${detail}. Check the API URL and merchant credentials, then try again.`);
    });
    if (!store) throw new BadRequestException('PATHAO_STORE_ID does not match a store in this merchant account. Check the ID in the Pathao panel.');
    if (!store.active) throw new BadRequestException('The configured store is inactive. Activate it in Pathao or set PATHAO_STORE_ID to an active store.');
    return { storeName: store.name };
  }

  /* ---------- Booking ---------- */

  /** The ids of the stations in `stations` whose Delivery partner is a courier with code PATHAO. */
  private async pathaoStations(stations: { id: string; zoneId: string | null; deliveryPartnerId: string | null }[]) {
    if (!stations.length) return new Set<string>();
    const picks = await resolvePartners(this.db, stations, await this.db.zone.findMany());
    const ids = picks.flatMap((p) => (p ? [p.partner.id] : []));
    const pathao = new Set((await this.db.deliveryPartner.findMany({ where: { id: { in: ids }, courierCode: 'PATHAO' }, select: { id: true } })).map((p) => p.id));
    return new Set(stations.filter((_, i) => picks[i] && pathao.has(picks[i].partner.id)).map((s) => s.id));
  }

  /** Packed orders going to Pathao, and the Consignments staff must follow: open ones and those flagged. */
  async queueView() {
    const packed = await this.db.order.findMany({ where: { status: 'PACKED' }, include: orderInclude, orderBy: { invoiceNumber: 'asc' } });
    const stations = [...new Map(packed.flatMap((o) => o.addresses[0]?.policeStation ?? []).map((s) => [s.id, s])).values()];
    const pathao = await this.pathaoStations(stations);
    const ready = packed.filter((o) => { const s = o.addresses[0]?.policeStation; return s && pathao.has(s.id); }).map((o) => {
      const a = o.addresses[0]; const c = o.consignment;
      return {
        id: o.id, orderNumber: orderNumber(o.number), invoiceNumber: o.invoiceNumber, customerName: a?.fullName ?? '', phone: a?.phone ?? o.phone,
        address: addressText(a), policeStation: a?.policeStation?.name ?? null, mapped: !!(a?.policeStation?.pathaoCityId && a.policeStation.pathaoZoneId),
        cashToCollect: cashToCollect(o), consignment: c ? this.consignmentView(c) : null,
      };
    });
    const open = await this.db.consignment.findMany({ where: { OR: [{ needsStaffCheck: true }, { state: 'BOOKED', order: { status: 'HANDED_OVER' } }] }, include: { order: { select: { number: true, status: true } } }, orderBy: { updatedAt: 'desc' }, take: 200 });
    return {
      driver: config.PATHAO_DRIVER,
      missingConfig: config.PATHAO_DRIVER === 'http' ? missingPathaoConfig(pathaoCredentials()) : [],
      ready,
      open: open.map((c) => ({ orderId: c.orderId, orderNumber: orderNumber(c.order.number), orderStatus: c.order.status, ...this.consignmentView(c) })),
    };
  }

  /** For the menu: Packed orders waiting to be sent to Pathao, and Consignments staff must check. */
  async waitingCount() { const w = await this.waiting(); return w.send.count + w.check.count; }

  /** The same two queues apart, for the Dashboard: what there is to collect on the unsent orders, and the status the Consignments to check share, if they do. */
  async waiting() {
    const packed = await this.db.order.findMany({ where: { status: 'PACKED' }, select: { id: true, paymentStatus: true, grandTotal: true, outcomeTotal: true, advances: orderInclude.advances, addresses: { where: { type: 'SHIPPING' }, take: 1, select: { policeStation: { select: { id: true, zoneId: true, deliveryPartnerId: true } } } } } });
    const stations = [...new Map(packed.flatMap((o) => o.addresses[0]?.policeStation ?? []).map((s) => [s.id, s])).values()];
    const pathao = await this.pathaoStations(stations); const ready = packed.filter((o) => pathao.has(o.addresses[0]?.policeStation?.id ?? ''));
    const check = await this.db.consignment.findMany({ where: { needsStaffCheck: true, orderId: { notIn: ready.map((o) => o.id) } }, select: { pathaoStatus: true } });
    const status = check[0]?.pathaoStatus ?? null;
    return { send: { count: ready.length, toCollect: fromMinor(ready.reduce((n, o) => n + toMinor(cashToCollect(o)), 0)) }, check: { count: check.length, status: check.every((c) => c.pathaoStatus === status) ? status : null } };
  }

  private consignmentView(c: Consignment) {
    return {
      state: c.state, consignmentId: c.consignmentId, trackingUrl: c.trackingUrl, pathaoStatus: c.pathaoStatus, failureReason: c.failureReason,
      needsStaffCheck: c.needsStaffCheck, staffCheckNote: c.staffCheckNote, deliveryFee: c.deliveryFee?.toFixed(2) ?? null, collectedAmount: c.collectedAmount?.toFixed(2) ?? null,
      amountToCollect: c.amountToCollect.toFixed(2), bookedAt: c.bookedAt, canClear: c.needsStaffCheck || this.stuck(c),
    };
  }
  private stuck(c: Pick<Consignment, 'state' | 'startedAt'>) { return c.state === 'STARTED' && Date.now() - c.startedAt.getTime() > STUCK_MS; }

  /** Each order stands alone: one failing or refused never stops the rest. The daily cutoff is checked once, before the first: a run that started in time finishes. */
  async bookMany(ids: string[], user: SessionUserDTO): Promise<BookResult[]> {
    await this.cutoff.assertAllowed('dispatch', user);
    const results: BookResult[] = [];
    for (const id of [...new Set(ids)]) {
      try { results.push(await this.bookOrder(id, user, { direct: false })); } catch (e) {
        // The booking may exist at Pathao and its Consignment stays STARTED: staff check the panel before booking again.
        this.log.error(`Booking ${id} stopped: ${(e as Error).message}`);
        results.push({ orderId: id, orderNumber: null, ok: false, reason: 'The booking stopped unexpectedly. Check the Pathao panel before booking this order again.' });
      }
    }
    return results;
  }

  /** One order straight from Order Detail. */
  async bookDirect(orderId: string, user: SessionUserDTO): Promise<BookResult> {
    await this.cutoff.assertAllowed('dispatch', user, { type: 'Order', id: orderId });
    return this.bookOrder(orderId, user, { direct: true });
  }

  /** Lightweight readiness check for Order Detail: whether Pathao is in test mode or missing credentials. */
  availability() {
    return { driver: config.PATHAO_DRIVER, missingConfig: config.PATHAO_DRIVER === 'http' ? missingPathaoConfig(pathaoCredentials()) : [] };
  }

  /**
   * Books one order with Pathao and hands it over. From the Pathao queue (`direct: false`), only Packed orders whose station uses Pathao are accepted.
   * From Order Detail (`direct: true`), any Confirmed or Packed order with a shipping address can be sent directly (packing Confirmed orders first).
   */
  private async bookOrder(orderId: string, user: SessionUserDTO, { direct }: { direct: boolean }): Promise<BookResult> {
    const actorId = user.id;
    let o = await this.db.order.findUnique({ where: { id: orderId }, include: { ...orderInclude, handoverItems: { where: { open: true }, take: 1, select: { id: true } } } });
    const refuse = (reason: string): BookResult => ({ orderId, orderNumber: o ? orderNumber(o.number) : null, ok: false, reason });
    if (!o) return refuse('Order not found');
    if (direct) {
      if (o.status === 'PENDING') return refuse('Confirm the order first before sending to Pathao');
      if (o.status !== 'CONFIRMED' && o.status !== 'PACKED') return refuse(`Only a Confirmed or Packed order can be sent to Pathao (this one is ${o.status})`);
      if (o.handoverItems.length) return refuse('This order is already in an open Handover');
    } else if (o.status !== 'PACKED') {
      return refuse(`Only a Packed order can be booked (this one is ${o.status})`);
    }
    const a = o.addresses[0]; const station = a?.policeStation;
    if (!a) return refuse('This order has no shipping address');
    if (!direct) {
      if (!station) return refuse('The order has no Police station, so its Delivery partner is unknown');
      if (!(await this.pathaoStations([station])).has(station.id)) return refuse('This order\'s Delivery partner is not Pathao');
    }

    const prior = o.consignment;
    if (prior && prior.state !== 'FAILED') {
      if (prior.state === 'BOOKED') return refuse(`Already booked with Pathao (consignment ${prior.consignmentId})`);
      if (prior.state === 'STARTED') return refuse('A booking for this order is already in progress');
      return refuse('The last booking got no answer from Pathao. Check the Pathao panel, then clear the check before booking again');
    }
    const cash = cashToCollect(o);
    const amountToCollect = Number(cash);
    if (!Number.isSafeInteger(amountToCollect)) return refuse(`Pathao collects only whole taka. Adjust the order or verified advances so the cash due (${cash}) has no paisa before booking`);
    if (direct && config.PATHAO_DRIVER === 'http') {
      const missing = missingPathaoConfig(pathaoCredentials());
      if (missing.length) return refuse(`Pathao is not configured: set ${missing.join(', ')}`);
    }

    if (direct && o.status === 'CONFIRMED') {
      try {
        await this.orders.transition(orderId, 'PACKED', actorId, 'Packed for Pathao booking', false, user);
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === 423) throw e;
        return refuse(e instanceof HttpException ? e.message : 'Could not pack this order before booking with Pathao');
      }
      o = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: { ...orderInclude, handoverItems: { where: { open: true }, take: 1, select: { id: true } } } });
    }

    const claim = { state: 'STARTED' as const, startedAt: new Date(), failureReason: null, needsStaffCheck: false, staffCheckNote: null, amountToCollect: cash };
    const claimed = prior
      ? (await this.db.consignment.updateMany({ where: { orderId, state: 'FAILED' }, data: claim })).count === 1
      : await this.db.consignment.create({ data: { orderId, ...claim } }).then(() => true, (e: unknown) => { if (isUnique(e)) return false; throw e; });
    if (!claimed) return refuse('A booking for this order was just started by someone else');

    const weights = new Map((await this.db.productVariant.findMany({ where: { id: { in: o.items.flatMap((i) => i.variantId ?? []) } }, select: { id: true, weightGrams: true } })).map((v) => [v.id, v.weightGrams ?? 0]));
    const grams = o.items.reduce((n, i) => n + (i.variantId ? weights.get(i.variantId) ?? 0 : 0) * i.quantity, 0);
    const phone = normalizeBdPhone(a.phone || o.phone);
    const mapped = !!(station?.pathaoCityId && station.pathaoZoneId);
    let res;
    try {
      res = await this.adapter.createOrder({
        merchantOrderId: orderNumber(o.number), recipientName: a.fullName, recipientPhone: phone, recipientAddress: addressText(a).slice(0, 220),
        ...(mapped && station ? { recipientCity: station.pathaoCityId!, recipientZone: station.pathaoZoneId!, ...(station.pathaoAreaId ? { recipientArea: station.pathaoAreaId } : {}) } : {}),
        itemQuantity: o.items.reduce((n, i) => n + i.quantity, 0), itemWeight: Math.min(10, Math.max(0.5, grams / 1000)), amountToCollect,
      });
    } catch (e) {
      // A refusal means no booking exists. Anything else (silence, a 5xx, a bug) may have created one: block until staff have looked.
      const refused = e instanceof PathaoError;
      const reason = (e as Error).message;
      await this.db.consignment.update({ where: { orderId }, data: refused ? { state: 'FAILED', failureReason: reason } : { state: 'TIMED_OUT', failureReason: reason, needsStaffCheck: true, staffCheckNote: 'No answer from Pathao: check the Pathao panel for this order before booking again' } });
      await this.db.orderLog.create({ data: { orderId, actorId, field: 'pathao', toValue: refused ? 'booking failed' : 'booking timed out', note: reason } });
      return refuse(refused ? reason : `${reason}. Check the Pathao panel before booking this order again`);
    }

    const url = trackingUrl(res.consignmentId, phone);
    const shipment = await this.db.$transaction(async (tx) => {
      await tx.consignment.update({ where: { orderId }, data: { state: 'BOOKED', consignmentId: res.consignmentId, trackingUrl: url, pathaoStatus: 'Pending', deliveryFee: res.deliveryFee, bookedAt: new Date(), bookedById: actorId, failureReason: null } });
      if (o.customDeliveryManName || o.customDeliveryPartnerId || o.customDeliveryStatus) {
        await tx.order.update({ where: { id: orderId }, data: { customDeliveryPartnerId: null, customDeliveryManName: null, customDeliveryManPhone: null, customDeliveryManNote: null, customDeliveryStatus: null } });
      }
      await tx.orderLog.create({ data: { orderId, actorId, field: 'pathao', toValue: 'booked', note: `Consignment ${res.consignmentId}` } });
      return tx.shipment.create({ data: { orderId, carrier: 'PATHAO', trackingNumber: res.consignmentId, trackingUrl: url } });
    });
    try {
      await this.db.$transaction((tx) => this.orders.handOverIn(tx, orderId, actorId, `Booked with Pathao: ${res.consignmentId}`));
    } catch (e) {
      // The parcel is booked but the order changed under us (cancelled meanwhile): staff decide.
      const reason = (e as Error).message;
      await this.db.consignment.update({ where: { orderId }, data: { needsStaffCheck: true, staffCheckNote: `Booked as ${res.consignmentId}, but the order could not move to Handed over: ${reason}` } });
      return refuse(`Booked with Pathao as ${res.consignmentId}, but the order could not move to Handed over: ${reason}`);
    }
    await this.orders.notifyHandedOver(orderId);
    await this.orderSms.send(orderId, 'handedOver', { trackingUrl: url });
    await this.orders.sendShipmentEmail(shipment);
    return { orderId, orderNumber: orderNumber(o.number), ok: true, consignmentId: res.consignmentId, trackingUrl: url };
  }

  /** Staff looked at the flag or the Pathao panel. A silent or cut-off booking becomes FAILED, so the order can be booked again. */
  async clearCheck(orderId: string, actorId: string, note?: string) {
    const c = await this.db.consignment.findUnique({ where: { orderId } });
    if (!c) throw new NotFoundException('This order has no Pathao Consignment');
    const stuck = this.stuck(c);
    if (!c.needsStaffCheck && !stuck) throw new BadRequestException('Nothing to check on this order');
    const reopen = c.state === 'TIMED_OUT' || stuck;
    const saved = await this.db.consignment.update({ where: { orderId }, data: { needsStaffCheck: false, staffCheckNote: null, ...(reopen ? { state: 'FAILED', failureReason: 'Checked in the Pathao panel: no booking was made' } : {}) } });
    await this.db.orderLog.create({ data: { orderId, actorId, field: 'pathao', fromValue: c.staffCheckNote, toValue: 'check cleared', note } });
    return this.consignmentView(saved);
  }

  /* ---------- Events: webhook and Resync ---------- */

  /** A webhook event. Idempotent on (consignment, event, updated_at); an unknown consignment is logged and acknowledged. */
  async receive(e: WebhookEvent): Promise<'applied' | 'duplicate' | 'unknown'> {
    const c = e.consignmentId ? await this.db.consignment.findUnique({ where: { consignmentId: e.consignmentId } }) : null;
    if (!c) { this.log.warn(`Pathao event ${e.event} for unknown consignment ${e.consignmentId || '(none)'}`); return 'unknown'; }
    let seen;
    try {
      seen = await this.db.pathaoWebhookEvent.create({ data: { consignmentId: e.consignmentId, event: e.event, updatedAt: e.updatedAt } });
    } catch (err) {
      if (isUnique(err)) return 'duplicate';
      throw err;
    }
    try {
      await this.apply(c, e);
      await this.payouts.fromConsignment(c.id);
    } catch (err) {
      // Not applied: forget the event so Pathao's retry is not mistaken for a duplicate.
      await this.db.pathaoWebhookEvent.delete({ where: { id: seen.id } }).catch(() => undefined);
      throw err;
    }
    return 'applied';
  }

  /**
   * The one place a Pathao event changes our data: the Consignment, an Order log row, and (for delivered, partial and returned) the Order
   * through OrdersService, which also updates the Customer's counts. Events older than the newest applied are ignored; an order that is no
   * longer Handed over is never moved again.
   */
  private async apply(c: Consignment, e: WebhookEvent, resync = false): Promise<{ from: OrderStatus; to: OrderStatus; changed: boolean }> {
    const order = await this.db.order.findUniqueOrThrow({ where: { id: c.orderId }, select: { status: true } });
    const same = { from: order.status, to: order.status };
    const at = bdTime(e.updatedAt);
    if (at && c.lastEventAt && at < c.lastEventAt) return { ...same, changed: false };
    const invoiceId = e.invoiceId?.trim() || undefined;
    // `order.paid` only links the payout invoice; the payout itself is posted by PathaoPayoutService once the invoice, collected amount and total fee are known.
    if (e.event === 'order.paid') {
      if (invoiceId && invoiceId !== c.invoiceId) await this.db.consignment.update({ where: { id: c.id }, data: { invoiceId } });
      return { ...same, changed: false };
    }
    const rule = RULES[e.event] ?? {};
    const label = e.label ?? e.event;
    // A Resync of an order already past Handed over (polled only to find its payout invoice) is news only when Pathao's status text changed.
    const news = !resync || label !== c.pathaoStatus || (!!rule.to && order.status === 'HANDED_OVER');
    // Blank webhook fields mean unknown, not a confirmed zero collection or fee.
    const money = (v?: string) => v && /^\d{1,10}(\.\d{1,2})?$/.test(v.trim()) ? Number(v).toFixed(2) : undefined;
    const collectedAmount = money(e.collectedAmount);
    await this.db.consignment.update({ where: { id: c.id }, data: {
      pathaoStatus: label,
      ...(at && (!c.lastEventAt || at > c.lastEventAt) ? { lastEventAt: at } : {}),
      deliveryFee: money(e.deliveryFee), totalFee: money(e.totalFee), collectedAmount, invoiceId,
      ...(rule.to === 'DELIVERED' || rule.to === 'PARTIAL_DELIVERY' ? { deliveredAt: c.deliveredAt ?? at ?? new Date() } : {}),
      ...(rule.flag && news ? { needsStaffCheck: true, staffCheckNote: e.reason || label } : {}),
    } });
    if (!news) return { ...same, changed: false };

    const detail = [e.reason, collectedAmount && `collected ${collectedAmount}`].filter(Boolean).join('; ');
    let note = detail || undefined; let moved = false;
    if (rule.to && order.status === 'HANDED_OVER') {
      try {
        await this.orders.transition(c.orderId, rule.to, null, `Pathao: ${label}${detail ? ` (${detail})` : ''}`);
        moved = true;
        if (rule.to !== 'RETURNED') await this.orderSms.send(c.orderId, 'delivered'); // Delivered and Partial delivery (ticket 18); apply() moves an order only once
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        note = `Order not moved to ${rule.to}: ${err.message}`;
        await this.db.consignment.update({ where: { id: c.id }, data: { needsStaffCheck: true, staffCheckNote: note } });
      }
    } else if (rule.to) note = `Order stays ${order.status} (Pathao says ${label})${detail ? `; ${detail}` : ''}`;
    await this.db.orderLog.create({ data: { orderId: c.orderId, actorId: null, field: 'pathao', fromValue: c.pathaoStatus, toValue: label, note } });
    return { from: order.status, to: moved ? rule.to! : order.status, changed: true };
  }

  /** The order page's own refresh while it is open. However many people have the order open, Pathao is asked at most once a minute. */
  async autoResyncOrder(orderId: string) {
    if ((await this.redis.client.set(`pathao:auto:${orderId}`, '1', 'EX', 60, 'NX').catch(() => null)) !== 'OK') return { changed: false };
    return this.resyncOrder(orderId);
  }

  /** Refreshes one order's booked Pathao Consignment directly from Order Detail. */
  async resyncOrder(orderId: string) {
    const c = await this.db.consignment.findUnique({ where: { orderId }, include: { order: { select: { number: true } } } });
    if (!c || c.state !== 'BOOKED' || !c.consignmentId) throw new BadRequestException('This order does not have a booked Pathao consignment');
    const info = await this.adapter.orderInfo(c.consignmentId);
    const event = STATUS_EVENT[letters(info.statusSlug)] ?? STATUS_EVENT[letters(info.status)];
    const label = event ?? (info.statusSlug || info.status);
    const r = await this.apply(c, { event: event ?? `status:${label}`, label, consignmentId: c.consignmentId, updatedAt: info.updatedAt, invoiceId: info.invoiceId ?? undefined }, true);
    await this.payouts.fromConsignment(c.id);
    const updated = await this.db.consignment.findUniqueOrThrow({ where: { id: c.id } });
    return { changed: r.changed, from: c.pathaoStatus ?? c.state, to: r.to === r.from ? label : r.to, consignment: this.consignmentView(updated) };
  }

  /**
   * Asks Pathao for the current status of up to 100 open Consignments, least recently checked first, and applies each like a webhook. Open means Handed over,
   * or Delivered / Partial delivery with no payout invoice yet (Resync is what fills `invoiceId` when the `order.paid` webhook was lost, and that posts the payout).
   */
  async resync() {
    const open = await this.db.consignment.findMany({ where: { state: 'BOOKED', consignmentId: { not: null }, OR: [{ order: { status: 'HANDED_OVER' } }, { invoiceId: null, order: { status: { in: ['DELIVERED', 'PARTIAL_DELIVERY'] } } }] }, include: { order: { select: { number: true } } }, orderBy: { updatedAt: 'asc' }, take: 100 });
    const changed: { orderNumber: string; consignmentId: string; from: string; to: string }[] = []; const errors: { orderNumber: string; reason: string }[] = [];
    for (const c of open) {
      const number = orderNumber(c.order.number);
      try {
        const info = await this.adapter.orderInfo(c.consignmentId!);
        const event = STATUS_EVENT[letters(info.statusSlug)] ?? STATUS_EVENT[letters(info.status)];
        const label = event ?? (info.statusSlug || info.status);
        const r = await this.apply(c, { event: event ?? `status:${label}`, label, consignmentId: c.consignmentId!, updatedAt: info.updatedAt, invoiceId: info.invoiceId ?? undefined }, true);
        await this.payouts.fromConsignment(c.id);
        if (r.changed) changed.push({ orderNumber: number, consignmentId: c.consignmentId!, from: c.pathaoStatus ?? c.state, to: r.to === r.from ? label : r.to });
        else await this.db.consignment.update({ where: { id: c.id }, data: { pathaoStatus: c.pathaoStatus } }); // moves it to the back of the queue
      } catch (e) {
        errors.push({ orderNumber: number, reason: (e as Error).message });
      }
    }
    return { checked: open.length, changed, unchanged: open.length - changed.length - errors.length, errors };
  }

  /* ---------- Pathao locations ---------- */

  async syncStatus(): Promise<SyncStatus> {
    return ((await this.db.setting.findUnique({ where: { key: SYNC_KEY } }))?.value as SyncStatus | undefined) ?? { state: 'idle' };
  }
  private setSync(s: SyncStatus) { return this.db.setting.upsert({ where: { key: SYNC_KEY }, create: { key: SYNC_KEY, value: { ...s } }, update: { value: { ...s } } }); }

  /** Queues the fetch: Pathao answers a zone list in about 20 seconds, so it never runs inside a request. */
  async requestSync() {
    const cur = await this.syncStatus();
    if (cur.state === 'running') return cur;
    await this.setSync({ state: 'running', startedAt: new Date().toISOString() });
    await this.queue.add(LOCATIONS_JOB, {});
    return this.syncStatus();
  }

  /** The job: every city, its zones and their areas, stored as they arrive. A zone that fails is counted and skipped, and the run goes on. */
  async syncLocations() {
    const startedAt = new Date().toISOString();
    await this.setSync({ state: 'running', startedAt });
    try {
      let zones = 0; let areas = 0; let failedZones = 0;
      const cities = await this.adapter.cities();
      for (const city of cities) {
        await this.db.pathaoCity.upsert({ where: { id: city.id }, create: city, update: { name: city.name } });
        let list;
        try { list = await this.adapter.zones(city.id); } catch (e) { failedZones++; this.log.warn(`Zones of city ${city.id}: ${(e as Error).message}`); continue; }
        for (const z of list) {
          await this.db.pathaoZone.upsert({ where: { id: z.id }, create: { ...z, cityId: city.id }, update: { name: z.name, cityId: city.id } });
          zones++;
          let rows;
          try { rows = await this.adapter.areas(z.id); } catch (e) { failedZones++; this.log.warn(`Areas of zone ${z.id}: ${(e as Error).message}`); continue; }
          await this.db.$transaction([this.db.pathaoArea.deleteMany({ where: { zoneId: z.id } }), this.db.pathaoArea.createMany({ data: rows.map((r) => ({ ...r, zoneId: z.id })), skipDuplicates: true })]);
          areas += rows.length;
        }
        await this.db.pathaoZone.deleteMany({ where: { cityId: city.id, id: { notIn: list.map((z) => z.id) } } });
      }
      await this.setSync({ state: 'done', startedAt, finishedAt: new Date().toISOString(), cities: cities.length, zones, areas, failedZones });
    } catch (e) {
      await this.setSync({ state: 'failed', startedAt, finishedAt: new Date().toISOString(), error: (e as Error).message });
      throw e;
    }
  }

  /** The stored lists: all cities; the zones of `cityId`; the areas of `zoneId`. Status is read first: `done` is written after the last row, so a `done` status never comes with half-stored lists. */
  async locations(cityId?: number, zoneId?: number) {
    const status = await this.syncStatus();
    const [cities, zones, areas] = await Promise.all([
      this.db.pathaoCity.findMany({ orderBy: { name: 'asc' } }),
      cityId ? this.db.pathaoZone.findMany({ where: { cityId }, orderBy: { name: 'asc' } }) : [],
      zoneId ? this.db.pathaoArea.findMany({ where: { zoneId }, orderBy: { name: 'asc' } }) : [],
    ]);
    return { status, cities: cities.map((c) => ({ id: c.id, name: c.name })), zones: zones.map((z) => ({ id: z.id, cityId: z.cityId, name: z.name })), areas: areas.map((a) => ({ id: a.id, zoneId: a.zoneId, name: a.name, homeDeliveryAvailable: a.homeDeliveryAvailable, pickupAvailable: a.pickupAvailable })) };
  }
}

function addressText(a: OrderRow['addresses'][number] | undefined) {
  return a ? [a.line1, a.line2, a.area, a.city, a.district, a.postcode].filter(Boolean).join(', ') : '';
}
