import { ConflictException, Injectable } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, toMinor, type SessionUserDTO, type TargetCandidateDTO, type TargetProgressDTO, type TargetSaveInput, type TargetSplitDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit.service.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { dhakaDay, fieldError } from '../purchases/purchases.service.js';
import { SOLD, SOLD_ORDERS } from '../reports/sold.js';
import { daysInMonth, daysLeft, figures } from './progress.js';

type Got = { sold: number; delivered: number };
const none: Got = { sold: 0, delivered: 0 };

const view = (t: { month: string; salesValue: { toString(): string }; orderCount: number | null; splits: { employeeId: string; salesValue: { toString(): string }; orderCount: number | null }[] }) => ({
  month: t.month, salesValue: t.salesValue.toString(), orderCount: t.orderCount,
  splits: t.splits.map((s) => ({ employeeId: s.employeeId, salesValue: s.salesValue.toString(), orderCount: s.orderCount })).sort((a, b) => a.employeeId.localeCompare(b.employeeId)),
});

/**
 * Monthly Targets (ticket 26). One Target per Bangladesh calendar month with optional per-Employee splits; the current and future months can be changed, a past month is locked.
 * Achievement is never stored: it is Sold (delivered minus late returns, the one definition in reports/sold.ts) for orders delivered in the month, by Bangladesh delivery day.
 * An Employee is credited with an order when it is his Target credit (`Order.targetCreditId`: whoever entered or confirmed it) or when it is on an accepted, unflagged Handover of his
 * Delivery partner (a Delivery man). The month total counts every delivered order, credited or not (a courier order, an order confirmed by an Employee who has no split).
 */
@Injectable()
export class TargetsService {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  today() { return dhakaDay(new Date()); }

  /** Active staff who can be given a split: Delivery men (the Employee behind an in-house Delivery partner) and Employees whose Roles let them enter or confirm orders. */
  async candidates(): Promise<TargetCandidateDTO[]> {
    const [users, partners] = await Promise.all([
      this.db.user.findMany({ where: { isStaff: true, status: 'ACTIVE' }, select: { id: true, name: true, roles: { select: { role: { select: { name: true, permissions: { select: { permission: { select: { key: true } } } } } } } } }, orderBy: { name: 'asc' } }),
      this.db.deliveryPartner.findMany({ where: { employeeId: { not: null } }, select: { employeeId: true } }),
    ]);
    const carriers = new Set(partners.map((p) => p.employeeId));
    const orderKeys: string[] = [P.ORDER_CONFIRM, P.ORDER_CREATE];
    const out: TargetCandidateDTO[] = [];
    for (const u of users) {
      if (carriers.has(u.id)) out.push({ employeeId: u.id, name: u.name, kind: 'DELIVERY_MAN' });
      else if (u.roles.some((r) => r.role.name === 'ADMIN' || r.role.permissions.some((p) => orderKeys.includes(p.permission.key)))) out.push({ employeeId: u.id, name: u.name, kind: 'ORDER_TEAM' });
    }
    return out;
  }

  /** Set or change a month's Target and replace its splits. */
  async save(month: string, b: TargetSaveInput, actorId: string, ip?: string) {
    if (month < this.today().slice(0, 7)) throw new ConflictException(`${month} is a past month: its Target is locked and can no longer be changed`);
    const ok = new Set((await this.candidates()).map((c) => c.employeeId));
    b.splits.forEach((s, i) => { if (!ok.has(s.employeeId)) throw fieldError(`splits.${i}.employeeId`, 'Choose an active order-team member or Delivery man'); });
    const include = { splits: true } as const;
    const { before, after } = await this.db.$transaction(async (tx) => {
      const old = await tx.target.findUnique({ where: { month }, include });
      const data = { salesValue: b.salesValue, orderCount: b.orderCount ?? null, updatedById: actorId };
      const t = old ? await tx.target.update({ where: { id: old.id }, data }) : await tx.target.create({ data: { ...data, month, createdById: actorId } });
      await tx.targetSplit.deleteMany({ where: { targetId: t.id } });
      await tx.targetSplit.createMany({ data: b.splits.map((s) => ({ targetId: t.id, employeeId: s.employeeId, salesValue: s.salesValue, orderCount: s.orderCount ?? null })) });
      return { before: old && view(old), after: view((await tx.target.findUnique({ where: { id: t.id }, include }))!) };
    });
    await this.audit.log(actorId, 'target.save', 'Target', month, before ?? undefined, after, ip);
    return after;
  }

  /** Sold and delivered orders for the month in total, and per Employee credited with them. */
  private async achieved(month: string): Promise<{ total: Got; byEmployee: Map<string, Got> }> {
    const rows = await this.db.$queryRaw<{ who: string | null; sold: string; delivered: number }[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS}),
      r AS (
        SELECT x.id, ${SOLD} AS sold, o."targetCreditId" AS credit,
          (SELECT p."employeeId" FROM "HandoverItem" hi JOIN "Handover" h ON h.id = hi."handoverId" JOIN "DeliveryPartner" p ON p.id = h."partnerId"
            WHERE hi."orderId" = x.id AND NOT hi.flagged AND h.status = 'ACCEPTED' LIMIT 1) AS carrier
        FROM x JOIN "Order" o ON o.id = x.id
        WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day >= ${`${month}-01`}::date AND x.day < ${`${month}-01`}::date + interval '1 month')
      SELECT NULL AS who, COALESCE(sum(sold), 0)::text AS sold, count(*)::int AS delivered FROM r
      UNION ALL
      SELECT w.who, sum(r.sold)::text, count(*)::int
      FROM r CROSS JOIN LATERAL (SELECT DISTINCT v AS who FROM (VALUES (r.credit), (r.carrier)) t(v) WHERE v IS NOT NULL) w
      GROUP BY w.who`);
    const byEmployee = new Map<string, Got>();
    let total = none;
    for (const r of rows) {
      const got = { sold: Number(r.sold), delivered: r.delivered };
      if (r.who === null) total = got; else byEmployee.set(r.who, got);
    }
    return { total, byEmployee };
  }

  /**
   * Progress for `month` as `user` may see it. A caller with `target.manage` gets the month total, every split and the candidates; anyone else gets only their own split
   * (and nothing at all when they have none), so a team member never learns the month total or a colleague's share.
   */
  async progress(month: string, user: Pick<SessionUserDTO, 'id' | 'permissions'>): Promise<TargetProgressDTO> {
    const today = this.today();
    const days = daysLeft(month, today);
    const canManage = user.permissions.includes(P.TARGET_MANAGE);
    const head = { month, today, daysLeft: days, daysInMonth: daysInMonth(month), locked: month < today.slice(0, 7), canManage };
    const t = await this.db.target.findUnique({ where: { month }, include: { splits: { include: { employee: { select: { name: true } } } } } });
    const own = t?.splits.filter((s) => s.employeeId === user.id) ?? [];
    if (!t || (!canManage && !own.length)) return { ...head, target: null, ...(canManage ? { candidates: await this.candidates() } : {}) };
    const [{ total, byEmployee }, candidates] = await Promise.all([this.achieved(month), canManage ? this.candidates() : undefined]);
    const carriers = new Set((await this.db.deliveryPartner.findMany({ where: { employeeId: { not: null } }, select: { employeeId: true } })).map((p) => p.employeeId));
    const splits: TargetSplitDTO[] = (canManage ? t.splits : own).map((s) => ({
      employeeId: s.employeeId, name: s.employee.name, kind: carriers.has(s.employeeId) ? 'DELIVERY_MAN' as const : 'ORDER_TEAM' as const,
      ...figures({ sales: toMinor(s.salesValue.toString()), orders: s.orderCount }, byEmployee.get(s.employeeId) ?? none, days),
    })).sort((a, b) => a.name.localeCompare(b.name));
    if (!canManage) return { ...head, target: { splits, updatedAt: t.updatedAt.toISOString() } };
    const sum = t.splits.reduce((n, s) => n + toMinor(s.salesValue.toString()), 0);
    const goal = toMinor(t.salesValue.toString());
    return {
      ...head, candidates,
      target: { total: figures({ sales: goal, orders: t.orderCount }, total, days), splits, splitsTotal: fromMinor(sum), difference: fromMinor(goal - sum), updatedAt: t.updatedAt.toISOString() },
    };
  }
}
