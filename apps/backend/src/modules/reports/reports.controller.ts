import { Controller, Get, Req, Res } from '@nestjs/common';
import { dayText, PERMISSIONS as P, SHIPMENT_STATUSES } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZQuery } from '../../common/zod.js';
import { shipmentTable } from './delivery.js';
import { range } from './range.js';
import { areaTable, ReportsService, summaryTable } from './reports.service.js';

const areaQuery = z.object({ ...range, divisionId: z.string().max(64).optional().catch(undefined), districtId: z.string().max(64).optional().catch(undefined) });
const summaryQuery = z.object(range);
const handoverQuery = z.object({ ...range, partnerId: z.string().min(1).max(64).optional() });
const shipmentQuery = z.object({ ...range, day: dayText.optional(), status: z.enum(SHIPMENT_STATUSES).optional() });
const csvHeaders = (name: string, from: string, to: string) => ({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store' });

/**
 * Area-wise sales is open to the Order team (REPORT_AREA) and to anyone who sees reports (REPORT_VIEW); the Monthly summary holds purchase and stock cost
 * and so needs REPORT_VIEW alone.
 */
@Controller('admin')
export class ReportsController {
  constructor(private readonly reports: ReportsService, private readonly audit: AuditService) {}

  @RequireAnyPermission(P.REPORT_AREA, P.REPORT_VIEW) @Get('reports/area')
  area(@ZQuery(areaQuery) q: z.infer<typeof areaQuery>) { return this.reports.area(q); }

  @RequireAnyPermission(P.REPORT_AREA, P.REPORT_VIEW) @Get('reports/area/export.csv')
  async exportArea(@ZQuery(areaQuery) q: z.infer<typeof areaQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.reports.area(q);
    await this.audit.log(req.user!.id, 'report.export', 'Report', null, undefined, { report: 'area', level: r.level, from: r.from, to: r.to, rows: r.rows.length }, req.ip);
    const t = areaTable(r);
    res.set(csvHeaders(`area-${r.level.toLowerCase()}`, r.from, r.to)).send(csv(t.head, t.rows));
  }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/summary')
  summary(@ZQuery(summaryQuery) q: z.infer<typeof summaryQuery>) { return this.reports.summary(q); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/summary/export.csv')
  async exportSummary(@ZQuery(summaryQuery) q: z.infer<typeof summaryQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.reports.summary(q);
    await this.audit.log(req.user!.id, 'report.export', 'Report', null, undefined, { report: 'summary', from: r.from, to: r.to, rows: r.rows.length }, req.ip);
    const t = summaryTable(r);
    res.set(csvHeaders('monthly-summary', r.from, r.to)).send(csv(t.head, t.rows));
  }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/merchandise')
  merchandise(@ZQuery(summaryQuery) q: z.infer<typeof summaryQuery>) { return this.reports.merchandise(q); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/handovers')
  handovers(@ZQuery(handoverQuery) q: z.infer<typeof handoverQuery>) { return this.reports.handovers(q); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/pathao')
  pathao(@ZQuery(shipmentQuery) q: z.infer<typeof shipmentQuery>) { return this.reports.pathao(q); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/pathao/export.csv')
  async exportPathao(@ZQuery(shipmentQuery) q: z.infer<typeof shipmentQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.reports.pathao(q, true);
    await this.audit.log(req.user!.id, 'report.export', 'Report', null, undefined, { report: 'pathao', from: r.from, to: r.to, status: q.status, day: q.day, rows: r.consignments.length }, req.ip);
    const t = shipmentTable(r);
    res.set(csvHeaders('pathao-shipments', q.day ?? r.from, q.day ?? r.to)).send(csv(t.head, t.rows));
  }
}
