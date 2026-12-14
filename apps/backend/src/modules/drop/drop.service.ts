import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, toMinor } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { Prisma, type CustomerTag, type DropBatchStatus } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { customerAreaWhere } from '../customers/customers.service.js';

export const OUTCOMES_KEY = 'drop.callOutcomes';
export const RECOVERY_DAYS = 15;
/** An order that was rejected or cancelled brought in no money, so it earns no credit. */
const NOT_A_SALE: readonly string[] = ['CANCELLED', 'REJECTED'];

/** Whole Bangladesh calendar days since 1970, so "day 15" means the calendar, not 360 hours. */
const dhakaDay = (d: Date) => Date.parse(d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' })) / 86_400_000;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

/**
 * The one rule for Recovered. The candidate is the Customer's first order placed after the contact's first call that was
 * not cancelled or failed (those brought in no money); later orders never take its place. It is Recovered when it came
 * at most RECOVERY_DAYS Bangladesh calendar days after the call: day 15 is in, day 16 is out. Credit goes to whoever
 * made that first call, even if the contact was moved later. Batch totals and contacts both come from here, so they
 * cannot disagree.
 */
export function recovery<C extends { calledAt: Date }, O extends { status: string; placedAt: Date }>(calls: C[], orders: O[]): { call: C; order: O } | null {
  const call = calls.reduce<C | undefined>((a, c) => (!a || c.calledAt < a.calledAt ? c : a), undefined);
  if (!call) return null;
  const order = orders.filter((o) => o.placedAt > call.calledAt && !NOT_A_SALE.includes(o.status)).reduce<O | undefined>((a, o) => (!a || o.placedAt < a.placedAt ? o : a), undefined);
  return order && dhakaDay(order.placedAt) - dhakaDay(call.calledAt) <= RECOVERY_DAYS ? { call, order } : null;
}

export type BuildInput = { days: 30 | 60 | 90; tag?: CustomerTag; divisionId?: string; districtId?: string; policeStationId?: string; callerIds: string[] };

const contactInclude = { caller: { select: { name: true } }, calls: { orderBy: [{ calledAt: 'asc' }, { id: 'asc' }], include: { caller: { select: { name: true } } } } } satisfies Prisma.DropContactInclude;
type ContactRow = Prisma.DropContactGetPayload<{ include: typeof contactInclude }>;
/** The order that counts as Recovered for a contact, and the call that gets the credit for it. */
export interface RecoveredOrder { orderId: string; orderNumber: number; amount: string; placedAt: Date; callId: string; callerId: string; callerName: string }
export interface ContactCall { id: string; callerId: string; callerName: string; outcome: string; note: string; screenshot: string | null; calledAt: Date }
/** A Customer in a batch as the API sends it. `screenshot` on a call is the file name the admin image route serves; the storage key never leaves the server. */
export interface ContactView {
  id: string; batchId: string; customerId: string; callerId: string; callerName: string; open: boolean; customerName: string; phone: string | null;
  tag: CustomerTag; ordersCount: number; totalSpent: string; lastOrderAt: Date | null; createdAt: Date; calls: ContactCall[]; recovered: RecoveredOrder | null;
}
const contactView = ({ caller, calls, totalSpent, ...c }: ContactRow, recovered: RecoveredOrder | null): ContactView => ({
  ...c,
  totalSpent: totalSpent.toFixed(2),
  callerName: caller.name,
  calls: calls.map((k) => ({ id: k.id, callerId: k.callerId, callerName: k.caller.name, outcome: k.outcome, note: k.note, screenshot: k.screenshotKey ? k.screenshotKey.split('/').pop()! : null, calledAt: k.calledAt })),
  recovered,
});

const batchInclude = { createdBy: { select: { name: true } }, closedBy: { select: { name: true } } } satisfies Prisma.DropBatchInclude;
const batchView = ({ createdBy, closedBy, ...b }: Prisma.DropBatchGetPayload<{ include: typeof batchInclude }>) => ({ ...b, createdByName: createdBy?.name ?? null, closedByName: closedBy?.name ?? null });

const paged = <T>(items: T[], total: number, page: number, perPage: number) => ({ items, total, page, perPage, totalPages: Math.max(1, Math.ceil(total / perPage)) });

/**
 * Drop batches: lapsed Customers split among callers, the calls they make, and what comes back. A Customer is in at
 * most one open batch (partial unique index on DropContact.customerId where open). Calls are append-only and stay with
 * the contact, so moving it to another caller keeps its history.
 */
@Injectable()
export class DropService {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService, private readonly storage: StorageService) {}

  /** The outcomes in App settings. Edited there, so a missing or malformed value is simply an empty list. */
  async outcomes(): Promise<string[]> {
    const s = await this.db.setting.findUnique({ where: { key: OUTCOMES_KEY } });
    return Array.isArray(s?.value) ? s.value.filter((r): r is string => typeof r === 'string') : [];
  }

  /** Active staff who can make Drop calls: Admins, and anyone with a Role holding drop.call. */
  callers() {
    return this.db.user.findMany({
      where: { isStaff: true, status: 'ACTIVE', roles: { some: { role: { OR: [{ name: 'ADMIN' }, { permissions: { some: { permission: { key: P.DROP_CALL } } } }] } } } },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Builds a batch of the Customers (not staff, active) who have at least one order and none placed in the last `days`
   * days, whatever became of those orders. Customers already in an open batch are left out and counted in `skipped`.
   * The oldest last order is dealt first, one to each caller in turn, so callers differ by at most one Customer.
   */
  async build(b: BuildInput, actorId: string, ip?: string) {
    const callerIds = [...new Set(b.callerIds)];
    const callers = await this.callers();
    if (callerIds.some((id) => !callers.some((c) => c.id === id))) throw new BadRequestException('Every caller must be active staff who can make Drop calls');
    const area = await this.areaLabel(b);
    const cutoff = new Date(Date.now() - b.days * 86_400_000);
    const matching: Prisma.UserWhereInput = { isStaff: false, status: 'ACTIVE', ...(b.tag && { tag: b.tag }), AND: [...customerAreaWhere(b), { orders: { some: {} } }, { orders: { none: { placedAt: { gt: cutoff } } } }] };
    const [skipped, found] = await Promise.all([
      this.db.user.count({ where: { ...matching, dropCustomerContacts: { some: { open: true } } } }),
      this.db.user.findMany({ where: { ...matching, dropCustomerContacts: { none: { open: true } } }, select: { id: true, name: true, phone: true, tag: true, totalSpent: true, _count: { select: { orders: true } }, orders: { select: { placedAt: true }, orderBy: { placedAt: 'desc' }, take: 1 } } }),
    ]);
    if (!found.length) throw new BadRequestException(`No Customers match${skipped ? ` (${skipped} already in an open batch)` : ''}`);
    found.sort((x, y) => x.orders[0]!.placedAt.getTime() - y.orders[0]!.placedAt.getTime() || x.id.localeCompare(y.id));
    const filter = { ...(b.tag && { tag: b.tag }), ...(b.divisionId && { divisionId: b.divisionId }), ...(b.districtId && { districtId: b.districtId }), ...(b.policeStationId && { policeStationId: b.policeStationId }), ...(area && { area }) };
    const batch = await this.db.$transaction(async (tx) => {
      const made = await tx.dropBatch.create({ data: { days: b.days, filter, createdById: actorId } });
      await tx.dropContact.createMany({ data: found.map((u, i) => ({ batchId: made.id, customerId: u.id, callerId: callerIds[i % callerIds.length]!, customerName: u.name, phone: u.phone, tag: u.tag, ordersCount: u._count.orders, totalSpent: u.totalSpent, lastOrderAt: u.orders[0]!.placedAt })) });
      return made;
    }).catch((e) => { throw e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? new ConflictException('Another batch was built with some of these Customers at the same moment. Build again.') : e; });
    await this.audit.log(actorId, 'drop.build', 'DropBatch', batch.id, undefined, { days: b.days, filter, callerIds, contacts: found.length, skipped }, ip);
    return { ...(await this.batch(batch.id)), skipped };
  }

  async list(q: { status?: DropBatchStatus; page: number; perPage: number }) {
    const where: Prisma.DropBatchWhereInput = q.status ? { status: q.status } : {};
    const [total, rows] = await Promise.all([this.db.dropBatch.count({ where }), this.db.dropBatch.findMany({ where, include: batchInclude, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage })]);
    const items = await Promise.all(rows.map(async (b) => ({ ...batchView(b), totals: this.totals(await this.contacts({ batchId: b.id })).total })));
    return paged(items, total, q.page, q.perPage);
  }

  /** One batch with its totals and a row per caller, all worked out from the contacts so the numbers match them. */
  async batch(id: string) {
    const b = await this.db.dropBatch.findUnique({ where: { id }, include: batchInclude });
    if (!b) throw new NotFoundException('Batch not found');
    const { total, perCaller } = this.totals(await this.contacts({ batchId: id }));
    return { ...batchView(b), totals: total, perCaller };
  }

  async batchContacts(id: string, q: { callerId?: string; called?: 'yes' | 'no'; q?: string; page: number; perPage: number }) {
    if (!(await this.db.dropBatch.count({ where: { id } }))) throw new NotFoundException('Batch not found');
    const where: Prisma.DropContactWhereInput = { batchId: id, ...(q.callerId && { callerId: q.callerId }), ...(q.called === 'yes' && { calls: { some: {} } }), ...(q.called === 'no' && { calls: { none: {} } }), ...(q.q && { OR: [{ customerName: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }] }) };
    const [total, rows] = await Promise.all([this.db.dropContact.count({ where }), this.db.dropContact.findMany({ where, include: contactInclude, orderBy: [{ lastOrderAt: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage })]);
    return paged(await this.enrich(rows), total, q.page, q.perPage);
  }

  /** Moves open contacts to another caller. Their calls stay on them, and credit for past calls stays with whoever made them. */
  async move(b: { contactIds: string[]; callerId: string }, actorId: string, ip?: string) {
    if (!(await this.callers()).some((c) => c.id === b.callerId)) throw new BadRequestException('Choose active staff who can make Drop calls');
    const ids = [...new Set(b.contactIds)];
    const rows = await this.db.dropContact.findMany({ where: { id: { in: ids } }, select: { id: true, callerId: true, open: true } });
    if (rows.length !== ids.length) throw new NotFoundException('Some Customers were not found');
    if (rows.some((r) => !r.open)) throw new ConflictException('A closed batch cannot be changed');
    const moving = rows.filter((r) => r.callerId !== b.callerId);
    if (moving.length) {
      await this.db.dropContact.updateMany({ where: { id: { in: moving.map((r) => r.id) }, open: true }, data: { callerId: b.callerId } });
      await this.audit.log(actorId, 'drop.move', 'DropContact', null, moving.map((r) => ({ id: r.id, callerId: r.callerId })), { callerId: b.callerId, contactIds: moving.map((r) => r.id) }, ip);
    }
    return { moved: moving.length };
  }

  /** Closing frees every Customer in the batch for a new one. Calls and Recovered credit stay readable. */
  async close(id: string, actorId: string, ip?: string) {
    const closed = await this.db.$transaction(async (tx) => {
      const r = await tx.dropBatch.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CLOSED', closedAt: new Date(), closedById: actorId } });
      if (r.count) await tx.dropContact.updateMany({ where: { batchId: id }, data: { open: false } });
      return r.count;
    });
    if (!closed) throw (await this.db.dropBatch.count({ where: { id } })) ? new ConflictException('This batch is already closed') : new NotFoundException('Batch not found');
    await this.audit.log(actorId, 'drop.close', 'DropBatch', id, { status: 'OPEN' }, { status: 'CLOSED' }, ip);
    return this.batch(id);
  }

  /** A caller's own contacts in open batches, not yet called first, with the outcome list and their numbers. */
  async mine(callerId: string, q: { status?: 'todo' | 'done'; q?: string; page: number; perPage: number }) {
    const all = await this.contacts({ callerId, open: true });
    const needle = q.q?.toLowerCase();
    const shown = all.filter((c) => (q.status === 'todo' ? !c.calls.length : q.status === 'done' ? c.calls.length : true) && (!needle || c.customerName.toLowerCase().includes(needle) || (c.phone ?? '').includes(needle)));
    shown.sort((a, b) => Number(a.calls.length > 0) - Number(b.calls.length > 0));
    return { ...paged(shown.slice((q.page - 1) * q.perPage, q.page * q.perPage), shown.length, q.page, q.perPage), outcomes: await this.outcomes(), summary: this.totals(all).total };
  }

  /** A caller records a call on one of their own open contacts. Another caller's contact is a 404, not a 403, so ids do not leak. */
  async call(contactId: string, b: { outcome: string; note: string }, screenshot: Buffer | undefined, actorId: string, ip?: string) {
    const contact = await this.db.dropContact.findFirst({ where: { id: contactId, callerId: actorId }, select: { open: true } });
    if (!contact) throw new NotFoundException('Customer not found in your list');
    if (!(await this.outcomes()).includes(b.outcome)) throw new BadRequestException('Choose an outcome from the list in App settings');
    if (!contact.open) throw new ConflictException('This batch is closed');
    const screenshotKey = screenshot ? (await this.storage.putImage(screenshot, 'drop')).storageKey : null;
    const call = await this.db.dropCall.create({ data: { contactId, callerId: actorId, outcome: b.outcome, note: b.note, screenshotKey } }).catch(async (e) => {
      if (screenshotKey) await this.storage.remove(screenshotKey).catch(() => undefined);
      throw e;
    });
    await this.audit.log(actorId, 'drop.call', 'DropContact', contactId, undefined, call, ip);
    return (await this.contacts({ id: contactId }))[0]!;
  }

  /** Call screenshots are private to staff; /media does not serve this folder. */
  screenshot(file: string) {
    return this.storage.read(`public/drop/${file}`).catch(() => { throw new NotFoundException(); });
  }

  /** Totals and one row per caller: current contacts, how many were called, calls made, and Recovered credited to them. */
  private totals(contacts: ContactView[]) {
    const rows = new Map<string, { callerId: string; callerName: string; assigned: number; contacted: number; calls: number; newOrders: number; minor: number }>();
    const row = (callerId: string, callerName: string) => rows.get(callerId) ?? rows.set(callerId, { callerId, callerName, assigned: 0, contacted: 0, calls: 0, newOrders: 0, minor: 0 }).get(callerId)!;
    for (const c of contacts) {
      const mine = row(c.callerId, c.callerName);
      mine.assigned++;
      if (c.calls.length) mine.contacted++;
      for (const k of c.calls) row(k.callerId, k.callerName).calls++;
      if (c.recovered) { const r = row(c.recovered.callerId, c.recovered.callerName); r.newOrders++; r.minor += toMinor(c.recovered.amount); }
    }
    const perCaller = [...rows.values()].map(({ minor, ...r }) => ({ ...r, contactedPct: pct(r.contacted, r.assigned), amountRecovered: fromMinor(minor) })).sort((a, b) => a.callerName.localeCompare(b.callerName) || a.callerId.localeCompare(b.callerId));
    const sum = (f: (r: (typeof perCaller)[number]) => number) => perCaller.reduce((n, r) => n + f(r), 0);
    const contacted = sum((r) => r.contacted);
    return { perCaller, total: { contacts: contacts.length, contacted, contactedPct: pct(contacted, contacts.length), calls: sum((r) => r.calls), newOrders: sum((r) => r.newOrders), amountRecovered: fromMinor(perCaller.reduce((n, r) => n + toMinor(r.amountRecovered), 0)) } };
  }

  private async contacts(where: Prisma.DropContactWhereInput) {
    return this.enrich(await this.db.dropContact.findMany({ where, include: contactInclude, orderBy: [{ lastOrderAt: 'asc' }, { id: 'asc' }] }));
  }

  /** Adds Recovered to each contact, from the Customers' orders placed after their first call. */
  private async enrich(rows: ContactRow[]): Promise<ContactView[]> {
    const called = rows.filter((r) => r.calls.length);
    const orders = called.length ? await this.db.order.findMany({ where: { userId: { in: called.map((r) => r.customerId) }, placedAt: { gt: called.reduce((m, r) => (r.calls[0]!.calledAt < m ? r.calls[0]!.calledAt : m), called[0]!.calls[0]!.calledAt) } }, select: { id: true, number: true, userId: true, status: true, placedAt: true, grandTotal: true }, orderBy: { placedAt: 'asc' } }) : [];
    return rows.map((r) => {
      const hit = recovery(r.calls, orders.filter((o) => o.userId === r.customerId));
      return contactView(r, hit && { orderId: hit.order.id, orderNumber: hit.order.number, amount: hit.order.grandTotal.toFixed(2), placedAt: hit.order.placedAt, callId: hit.call.id, callerId: hit.call.callerId, callerName: hit.call.caller.name });
    });
  }

  /** Names of the chosen area for the batch list, e.g. "Mirpur, Dhaka". Unknown ids are an error, not an empty batch. */
  private async areaLabel(a: { divisionId?: string; districtId?: string; policeStationId?: string }) {
    const [station, district, division] = await Promise.all([
      a.policeStationId ? this.db.policeStation.findUnique({ where: { id: a.policeStationId }, select: { name: true } }) : null,
      a.districtId ? this.db.district.findUnique({ where: { id: a.districtId }, select: { name: true } }) : null,
      a.divisionId ? this.db.division.findUnique({ where: { id: a.divisionId }, select: { name: true } }) : null,
    ]);
    if ((a.policeStationId && !station) || (a.districtId && !district) || (a.divisionId && !division)) throw new BadRequestException('Unknown area');
    return [station?.name, district?.name, division?.name].filter(Boolean).join(', ');
  }
}
