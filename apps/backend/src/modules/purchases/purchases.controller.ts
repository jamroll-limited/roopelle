import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { PERMISSIONS as P, purchaseInputSchema, type PurchaseInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { PurchasesService } from './purchases.service.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)));
/** Unknown or malformed filter values are ignored, so an old or edited link still opens. */
const range = { supplierId: z.string().max(64).optional().catch(undefined), from: day.optional().catch(undefined), to: day.optional().catch(undefined) };
const listQuery = pageQuery.pick({ q: true, page: true, perPage: true }).extend(range);
const reportQuery = z.object({ by: z.enum(['supplier', 'product']).default('supplier').catch('supplier'), productId: z.string().max(64).optional().catch(undefined), ...range });
const variantQuery = z.object({ q: z.string().trim().max(120).optional() });

/**
 * Saved Purchases are read-only: there is no edit or delete route. A correction is made through an Adjustment or a Supplier return.
 */
@Controller('admin')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService, private readonly audit: AuditService) {}

  @RequirePermission(P.PURCHASE_MANAGE) @Post('purchases')
  async create(@ZBody(purchaseInputSchema) b: PurchaseInput, @Req() req: AppRequest) {
    const p = await this.purchases.create(b, req.user!.id);
    await this.audit.log(req.user!.id, 'purchase.create', 'Purchase', p.id, undefined, { number: p.purchaseNumber, supplierId: p.supplierId, total: p.total, paid: p.paid, lines: p.lines.length }, req.ip);
    return p;
  }

  @RequirePermission(P.PURCHASE_VIEW) @Get('purchases')
  list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.purchases.list(q, q.page, q.perPage); }

  /** Registered before `purchases/:id`, so "variants" is never read as an id. */
  @RequirePermission(P.PURCHASE_VIEW) @Get('purchases/variants')
  variants(@ZQuery(variantQuery) q: z.infer<typeof variantQuery>) { return this.purchases.variants(q.q); }

  @RequirePermission(P.PURCHASE_VIEW) @Get('purchases/:id')
  detail(@Param('id') id: string) { return this.purchases.detail(id); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/purchases')
  report(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>) { return this.purchases.report(q); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/purchases/export.csv')
  async export(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.purchases.report(q);
    await this.audit.log(req.user!.id, 'purchase.export', 'Purchase', null, undefined, { by: r.by, rows: r.rows.length }, req.ip);
    const head = [r.by === 'supplier' ? 'Supplier' : 'Product', 'Purchases', 'Units', 'Total'];
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="purchases-by-${r.by}.csv"`, 'Cache-Control': 'no-store' })
      .send(csv(head, [...r.rows.map((x) => [x.name, x.purchases, x.units, x.total]), ['Total', r.totals.purchases, r.totals.units, r.totals.total]]));
  }
}
