import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BD_PHONE_REGEX, CUSTOMER_TAG_DEFAULTS, normalizeBdPhone, type AddressInput } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';

export type Outcome = 'PLACED' | 'DELIVERED' | 'RETURNED' | 'REJECTED';
type Thresholds = typeof CUSTOMER_TAG_DEFAULTS;

const PHONE_TAKEN = 'Another customer already uses this phone number';

/**
 * Drop batches and SMS campaigns match the Customers list: any saved or shipped address in the area.
 */
export function customerAreaWhere(a: { divisionId?: string; districtId?: string; policeStationId?: string }): Prisma.UserWhereInput[] {
  if (!a.policeStationId && !a.districtId && !a.divisionId) return [];
  const station: Prisma.PoliceStationWhereInput = { ...(a.policeStationId ? { id: a.policeStationId } : {}), ...(a.districtId ? { districtId: a.districtId } : {}), ...(a.divisionId ? { district: { divisionId: a.divisionId } } : {}) };
  return [{ OR: [{ addresses: { some: { policeStation: station } } }, { orders: { some: { addresses: { some: { type: 'SHIPPING', policeStation: station } } } } }] }];
}

/**
 * A Customer is a non-staff User identified by a unique normalised mobile number (User.phoneKey).
 * Every counter and tag change goes through record(); nothing else writes them.
 */
@Injectable()
export class CustomersService {
  constructor(private readonly db: PrismaService) {}

  /** The normalised phone, or null when it is not a valid Bangladeshi mobile number. */
  phoneKey(raw: string) {
    const p = normalizeBdPhone(raw);
    return BD_PHONE_REGEX.test(p) ? p : null;
  }

  /* ---------- counts and tags ---------- */

  async thresholds(db: Tx = this.db): Promise<Thresholds> {
    const t: Thresholds = { ...CUSTOMER_TAG_DEFAULTS };
    for (const r of await db.setting.findMany({ where: { key: { startsWith: 'customers.' } } })) {
      const k = r.key.slice('customers.'.length) as keyof Thresholds;
      if (k in t && typeof r.value === 'number' && Number.isInteger(r.value)) t[k] = r.value;
    }
    return t;
  }

  /** Throws 400 unless `key` is a customers.* threshold and `value` a whole number in its range. */
  checkThreshold(key: string, value: unknown) {
    const k = key.slice('customers.'.length);
    const [min, max] = k.endsWith('Rate') ? [0, 100] : [1, 100_000];
    if (!(k in CUSTOMER_TAG_DEFAULTS) || typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      throw new BadRequestException(`${key} must be a whole number from ${min} to ${max}`);
  }

  /** Risky (success rate under riskyRate after riskyMinOrders finished orders) beats Loyal, then Regular, else New. */
  private async retag(tx: Tx, where: Prisma.Sql) {
    const t = await this.thresholds(tx);
    await tx.$executeRaw(Prisma.sql`UPDATE "User" SET "tag" = CASE
      WHEN "deliveredCount" + "returnedCount" >= ${t.riskyMinOrders}::int AND "deliveredCount" * 100 < ${t.riskyRate}::int * ("deliveredCount" + "returnedCount") THEN 'RISKY'::"CustomerTag"
      WHEN "deliveredCount" >= ${t.loyalMin}::int AND "deliveredCount" * 100 >= ${t.loyalRate}::int * ("deliveredCount" + "returnedCount") THEN 'LOYAL'::"CustomerTag"
      WHEN "deliveredCount" >= ${t.regularMin}::int THEN 'REGULAR'::"CustomerTag"
      ELSE 'NEW'::"CustomerTag" END
      WHERE "isStaff" = false AND ${where}`);
  }

  retagAll(tx: Tx) { return this.retag(tx, Prisma.sql`true`); }

  /**
   * The outcome a status change counts as for the Customer, if any. A Cancel (from Confirmed or Packed, before the parcel left) counts as
   * nothing: the order stays in the placed count and never reaches the success rate. Partial delivery counts as delivered (ticket 18 refines the amount).
   */
  orderOutcome(to: string): Outcome | null {
    return to === 'DELIVERED' || to === 'PARTIAL_DELIVERY' ? 'DELIVERED' : to === 'REJECTED' ? 'REJECTED' : to === 'RETURNED' ? 'RETURNED' : null;
  }

  /** Counts one order outcome for the Customer and refreshes their tag, in the caller's transaction. */
  async record(tx: Tx, userId: string | null | undefined, outcome: Outcome, amount: Prisma.Decimal | string | number = 0) {
    if (!userId) return;
    const data: Prisma.UserUpdateManyMutationInput =
      outcome === 'PLACED' ? { ordersCount: { increment: 1 }, lastOrderAt: new Date() }
      : outcome === 'DELIVERED' ? { deliveredCount: { increment: 1 }, totalSpent: { increment: amount } }
      : outcome === 'RETURNED' ? { returnedCount: { increment: 1 } }
      : { rejectedCount: { increment: 1 } };
    if ((await tx.user.updateMany({ where: { id: userId, isStaff: false }, data })).count && outcome !== 'PLACED') await this.retag(tx, Prisma.sql`"id" = ${userId}`); // the tag looks at finished orders only
  }

  /** Takes one counted outcome back (a Manager changed the delivery outcome): counts never go below zero, then the tag is refreshed. */
  async reverse(tx: Tx, userId: string | null | undefined, outcome: 'DELIVERED' | 'RETURNED', amount: Prisma.Decimal | string | number = 0) {
    if (!userId) return;
    const set = outcome === 'DELIVERED' ? Prisma.sql`"deliveredCount" = GREATEST("deliveredCount" - 1, 0), "totalSpent" = GREATEST("totalSpent" - ${amount}::numeric, 0)` : Prisma.sql`"returnedCount" = GREATEST("returnedCount" - 1, 0)`;
    if (await tx.$executeRaw(Prisma.sql`UPDATE "User" SET ${set} WHERE "id" = ${userId} AND "isStaff" = false`)) await this.retag(tx, Prisma.sql`"id" = ${userId}`);
  }

  /** Takes value off Total spent only (a late Return took goods back from a Delivered order); never below zero. No count moves, so the tag stays. */
  async lowerSpent(tx: Tx, userId: string | null | undefined, amount: Prisma.Decimal | string | number) {
    if (!userId) return;
    await tx.$executeRaw(Prisma.sql`UPDATE "User" SET "totalSpent" = GREATEST("totalSpent" - ${amount}::numeric, 0) WHERE "id" = ${userId} AND "isStaff" = false`);
  }

  /* ---------- phone identity ---------- */

  /** `forGuestOrder` without creating anybody: undefined when no Customer has this phone yet. */
  async knownByPhone(rawPhone: string, db: Tx = this.db): Promise<string | null | undefined> {
    const key = this.phoneKey(rawPhone);
    if (!key) return null;
    const [linked, unresolved, own] = await Promise.all([
      db.customerPhone.findUnique({ where: { phoneKey: key }, select: { userId: true } }),
      db.user.count({ where: { isStaff: false, phone: key, phoneKey: null } }),
      db.user.findUnique({ where: { phoneKey: key }, select: { id: true } }),
    ]);
    // A number staff linked to a Customer leads to them, from the storefront as from a manual order.
    if (linked) return linked.userId;
    return unresolved ? null : own?.id;
  }
  /**
   * The Customer a guest order belongs to: the one with this phone, created (without a password) when there is none.
   * Null when the phone is invalid or is shared by legacy duplicate rows that a person has not resolved yet.
   */
  async forGuestOrder(tx: Tx, rawPhone: string, name: string) {
    const known = await this.knownByPhone(rawPhone, tx);
    if (known !== undefined) return known;
    const key = this.phoneKey(rawPhone)!;
    // ON CONFLICT upsert: two simultaneous first orders for one phone must not abort the transaction.
    return (await tx.user.upsert({ where: { phoneKey: key }, create: { name, phone: key, phoneKey: key, profile: { create: {} } }, update: {}, select: { id: true } })).id;
  }

  /**
   * Staff phone search: the Customer with this phone (main or linked) and their saved addresses, or null customer when nobody has it.
   * `linked` says the number is one of their other numbers rather than the main one.
   */
  async lookup(raw: string) {
    const key = this.phoneKey(raw);
    if (!key) throw new BadRequestException('Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
    const customer = await this.db.user.findFirst({
      where: { isStaff: false, OR: [{ phoneKey: key }, { extraPhones: { some: { phoneKey: key } } }] },
      select: { id: true, name: true, phone: true, tag: true, extraPhones: { orderBy: { createdAt: 'asc' }, select: { id: true, phoneKey: true } }, ordersCount: true, deliveredCount: true, returnedCount: true, rejectedCount: true, addresses: { orderBy: [{ isDefaultShipping: 'desc' }, { createdAt: 'desc' }], select: { id: true, label: true, fullName: true, line1: true, district: true, policeStationId: true, policeStation: { select: { name: true } } } } },
    });
    return { phone: key, customer, linked: !!customer && customer.phone !== key };
  }

  /** Customers whose name or any of whose numbers matches, for picking one while taking an order. */
  search(raw: string) {
    const q = raw.trim(); const digits = q.replace(/\D/g, '').replace(/^88(?=01)/, '');
    if (q.length < 2 && digits.length < 3) return Promise.resolve([]);
    const phone = digits.length >= 3 ? [{ phone: { contains: digits } }, { extraPhones: { some: { phoneKey: { contains: digits } } } }] : [];
    return this.db.user.findMany({
      where: { isStaff: false, OR: [{ name: { contains: q, mode: 'insensitive' } }, ...phone] },
      select: { id: true, name: true, phone: true, tag: true, ordersCount: true, deliveredCount: true, returnedCount: true, extraPhones: { orderBy: { createdAt: 'asc' }, select: { id: true, phoneKey: true } } },
      orderBy: [{ ordersCount: 'desc' }, { name: 'asc' }, { id: 'asc' }], take: 8,
    });
  }

  /**
   * A manual order for a Customer staff picked: the number becomes one of theirs when nobody has it yet.
   * A number that already belongs to someone else is refused, so two Customers are never joined by accident.
   */
  async forChosenCustomer(tx: Tx, userId: string, raw: string) {
    const key = this.phoneKey(raw);
    if (!key) throw new BadRequestException('Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
    if (!(await tx.user.count({ where: { id: userId, isStaff: false } }))) throw new NotFoundException('This customer no longer exists. Choose another.');
    const linked = await tx.customerPhone.findUnique({ where: { phoneKey: key }, select: { userId: true } });
    if (linked) { if (linked.userId !== userId) throw new ConflictException(PHONE_TAKEN); return userId; }
    const owner = await this.phoneTaken(tx, key);
    if (owner) { if (owner.id !== userId) throw new ConflictException(PHONE_TAKEN); return userId; }
    await tx.customerPhone.create({ data: { userId, phoneKey: key } });
    return userId;
  }

  /** Staff link another number to a Customer from their page. */
  async addPhone(userId: string, raw: string) {
    return this.db.$transaction((tx) => this.forChosenCustomer(tx, userId, raw).then(() => this.extraPhones(tx, userId)))
      .catch((e) => { throw e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? new ConflictException(PHONE_TAKEN) : e; });
  }
  async removePhone(userId: string, phoneId: string) {
    const r = await this.db.customerPhone.deleteMany({ where: { id: phoneId, userId } });
    if (!r.count) throw new NotFoundException();
  }
  extraPhones(tx: Tx | PrismaService, userId: string) {
    return tx.customerPhone.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, phoneKey: true } });
  }

  /** Adds a delivery address to the Customer's saved ones unless the same Police station and street line is already there. */
  async rememberAddress(tx: Tx, userId: string, a: { fullName: string; phone: string; line1: string; area?: string; district: string; policeStationId: string }) {
    const saved = await tx.address.findMany({ where: { userId }, select: { line1: true, policeStationId: true } });
    if (saved.some((s) => s.policeStationId === a.policeStationId && s.line1.trim().toLowerCase() === a.line1.toLowerCase())) return;
    await tx.address.create({ data: { ...a, userId, isDefaultShipping: !saved.length } });
  }

  /** When only one row still shares a legacy duplicate phone, that row becomes the Customer for it. */
  private async promoteLeftover(tx: Tx, phone: string) {
    if (!this.phoneKey(phone)) return;
    const left = await tx.user.findMany({ where: { isStaff: false, phone, phoneKey: null }, select: { id: true }, take: 2 });
    if (left.length === 1) await tx.user.update({ where: { id: left[0]!.id }, data: { phoneKey: phone } });
  }

  /** Whether another Customer already holds this phone (as identity, as a linked other number, or as a legacy duplicate). */
  phoneTaken(tx: Tx, key: string, exceptId?: string) {
    return tx.user.findFirst({ where: { isStaff: false, ...(exceptId ? { id: { not: exceptId } } : {}), OR: [{ phoneKey: key }, { phone: key }, { extraPhones: { some: { phoneKey: key } } }] }, select: { id: true } });
  }

  /** A verified self-service change carries its proof timestamp; staff edits clear verification. */
  async setPhone(userId: string, raw: string, verifiedAt: Date | null) {
    const key = this.phoneKey(raw);
    if (!key) throw new BadRequestException('Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
    return this.db.$transaction(async (tx) => {
      const me = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { isStaff: true, phone: true } });
      if (me.phone === key) return key;
      if (!me.isStaff && (await this.phoneTaken(tx, key, userId))) throw new ConflictException(PHONE_TAKEN);
      // One of their own other numbers becomes the main one: it stops being listed twice.
      if (!me.isStaff) await tx.customerPhone.deleteMany({ where: { userId, phoneKey: key } });
      await tx.user.update({ where: { id: userId }, data: { phone: key, phoneKey: me.isStaff ? null : key, phoneVerifiedAt: verifiedAt } });
      if (!me.isStaff && me.phone) await this.promoteLeftover(tx, me.phone);
      return key;
    }).catch((e) => { throw e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? new ConflictException(PHONE_TAKEN) : e; });
  }

  /** Staff edit of a Customer's name and/or phone. */
  async update(id: string, b: { name?: string; phone?: string }) {
    if (!(await this.db.user.count({ where: { id, isStaff: false } }))) throw new NotFoundException();
    if (b.phone !== undefined) await this.setPhone(id, b.phone, null);
    if (b.name !== undefined) await this.db.user.update({ where: { id }, data: { name: b.name } });
    return this.db.user.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, phone: true } });
  }

  /* ---------- addresses (the Customer's own account and staff edits share these) ---------- */

  /** A saved address may name a Police station only when it is active and in the address's district. */
  private async stationFor(b: AddressInput) {
    if (!b.policeStationId) return null;
    const s = await this.db.policeStation.findFirst({ where: { id: b.policeStationId, isActive: true, district: { name: { equals: b.district, mode: 'insensitive' } } }, select: { id: true } });
    if (!s) throw new BadRequestException('This Police station is not available in the district you chose');
    return s.id;
  }

  async addAddress(userId: string, b: AddressInput) {
    const policeStationId = await this.stationFor(b);
    return this.db.$transaction(async (tx) => {
      await this.clearDefaults(tx, userId, b);
      return tx.address.create({ data: { ...b, policeStationId, userId } });
    });
  }

  async updateAddress(userId: string, id: string, b: AddressInput) {
    const policeStationId = await this.stationFor(b);
    return this.db.$transaction(async (tx) => {
      await this.clearDefaults(tx, userId, b);
      if (!(await tx.address.updateMany({ where: { id, userId }, data: { ...b, policeStationId } })).count) throw new NotFoundException();
      return tx.address.findUnique({ where: { id } });
    });
  }

  async removeAddress(userId: string, id: string) {
    if (!(await this.db.address.deleteMany({ where: { id, userId } })).count) throw new NotFoundException();
  }

  private async clearDefaults(tx: Tx, userId: string, b: AddressInput) {
    if (b.isDefaultShipping) await tx.address.updateMany({ where: { userId }, data: { isDefaultShipping: false } });
    if (b.isDefaultBilling) await tx.address.updateMany({ where: { userId }, data: { isDefaultBilling: false } });
  }
}
