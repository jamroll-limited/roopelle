import { Controller, Get, Req, Res } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, toMinor } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZQuery } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { dhakaStart } from '../dashboard/order-filters.js';
import { orderNumber, paymentCancellation } from '../orders/orders.service.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { range, reportRange } from './range.js';

const query = z.object(range);
const paymentNotes = Object.values(paymentCancellation);

@Controller('admin/reports/cancellations')
export class CancellationsController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  @RequirePermission(P.REPORT_VIEW) @Get()
  async report(@ZQuery(query) q: z.infer<typeof query>) {
    const { from, to } = reportRange(q);
    // Never substitute the placement day for a missing cancellation date, or the buyer for a missing actor.
    const data = await this.db.$queryRaw<{ id: string; number: number; value: string; at: Date; note: string | null; actorId: string | null; name: string | null; isStaff: boolean | null }[]>`
      SELECT o.id, o.number, o."grandTotal"::text AS value, COALESCE(o."cancelledAt", h."createdAt") AS at,
        h.note, h."actorId", u.name, u."isStaff"
      FROM "Order" o LEFT JOIN LATERAL (
        SELECT "createdAt", note, "actorId" FROM "OrderStatusHistory"
        WHERE "orderId" = o.id AND "toStatus" = 'CANCELLED' ORDER BY "createdAt" DESC, id DESC LIMIT 1
      ) h ON true LEFT JOIN "User" u ON u.id = h."actorId"
      WHERE o.status = 'CANCELLED' AND COALESCE(o."cancelledAt", h."createdAt") >= ${dhakaStart(from)}
        AND COALESCE(o."cancelledAt", h."createdAt") < ${dhakaStart(to, 86_400_000)}
      ORDER BY at DESC, o.number DESC`;
    const groups = new Map<string, { count: number; minor: number }>();
    let total = 0;
    const rows = data.map((o) => {
      const source = o.isStaff === true ? 'Staff' : o.isStaff === false ? 'Customer' : !o.actorId && paymentNotes.includes(o.note ?? '') ? 'Automatic payment' : 'Unknown';
      const group = groups.get(source) ?? { count: 0, minor: 0 };
      const value = toMinor(o.value);
      group.count++; group.minor += value; total += value;
      groups.set(source, group);
      return { id: o.id, orderNumber: orderNumber(o.number), day: dhakaDay(o.at), source, who: o.name ?? (source === 'Automatic payment' ? 'System' : 'Unknown'), reason: o.note || 'Unknown', value: o.value };
    });
    return { from, to, total: fromMinor(total), groups: Array.from(groups, ([source, g]) => ({ source, count: g.count, value: fromMinor(g.minor) })), rows };
  }

  @RequirePermission(P.REPORT_VIEW) @Get('export.csv')
  async export(@ZQuery(query) q: z.infer<typeof query>, @Req() req: AppRequest, @Res() res: Response) {
    const { rows, from, to } = await this.report(q);
    await this.audit.log(req.user!.id, 'report.export', 'Report', null, undefined, { report: 'cancellations', from, to, rows: rows.length }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cancellations-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store' })
      .send(csv(['Cancelled on', 'Order', 'Source', 'Cancelled by', 'Reason', 'Order value'], rows.map((x) => [x.day, x.orderNumber, x.source, x.who, x.reason, x.value])));
  }
}
