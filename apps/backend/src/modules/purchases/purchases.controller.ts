import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { dayText, PERMISSIONS as P, purchaseInputSchema, purchaseIssueInputSchema, type PurchaseInput, type PurchaseIssueInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { dhakaDay, PurchasesService } from './purchases.service.js';

/** Unknown or malformed filter values are ignored, so an old or edited link still opens. */
const filterId = z.string().max(64).optional().catch(undefined);
const range = { supplierId: filterId, from: dayText.optional().catch(undefined), to: dayText.optional().catch(undefined) };
const listQuery = pageQuery.pick({ q: true, page: true, perPage: true }).extend(range);
const reportQuery = z.object({ by: z.enum(['supplier', 'product']).default('supplier').catch('supplier'), productId: filterId, ...range });
const variantQuery = z.object({ q: z.string().trim().max(120).optional() });
const issueFilters = z.object({ ...range, productId: filterId, employeeId: filterId, purchaseId: filterId });
const issueQuery = pageQuery.pick({ page: true, perPage: true }).extend(issueFilters.shape);

/**
 * Saved Purchases are read-only: there is no edit or delete route. A correction is made through an Adjustment or a Supplier return.
 */
@Controller('admin')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService, private readonly audit: AuditService) {}

  @RequirePermission(P.PURCHASE_MANAGE) @Post('purchases')
  async create(@ZBody(purchaseInputSchema) b: PurchaseInput, @Req() req: AppRequest) {
    const p = await this.purchases.create(b, req.user!.id, req.user!.permissions.includes(P.PRODUCT_COST));
    await this.audit.log(req.user!.id, 'purchase.create', 'Purchase', p.id, undefined, { number: p.purchaseNumber, supplierId: p.supplierId, total: p.total, paid: p.paid, lines: p.lines.length, issueId: p.issueId }, req.ip);
    return p;
  }

  @RequirePermission(P.PURCHASE_VIEW) @Get('purchases')
  list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.purchases.list(q, q.page, q.perPage); }

  /** Registered before `purchases/:id`, so "variants" is never read as an id. */
  @RequirePermission(P.PURCHASE_VIEW) @Get('purchases/variants')
  variants(@ZQuery(variantQuery) q: z.infer<typeof variantQuery>) { return this.purchases.variants(q.q); }

  @RequirePermission(P.PURCHASE_VIEW) @Get('purchases/:id')
  detail(@Param('id') id: string, @Req() req: AppRequest) { return this.purchases.detail(id, req.user!.permissions.includes(P.PRODUCT_COST)); }

  @RequirePermission(P.PURCHASE_MANAGE) @Post('purchase-issues')
  async recordIssue(@ZBody(purchaseIssueInputSchema) b: PurchaseIssueInput, @Req() req: AppRequest) {
    const issue = await this.purchases.recordIssue(b, req.user!.id);
    await this.audit.log(req.user!.id, 'purchase-issue.create', 'PurchaseIssue', issue.id, undefined, b, req.ip);
    return issue;
  }

  @RequirePermission(P.PURCHASE_VIEW) @Get('purchase-issues')
  issues(@ZQuery(issueQuery) q: z.infer<typeof issueQuery>, @Req() req: AppRequest) { return this.purchases.issues(q, req.user!.permissions.includes(P.PRODUCT_COST), { page: q.page, perPage: q.perPage }); }

  @RequirePermission(P.PURCHASE_VIEW) @Get('purchase-issues/options')
  issueOptions() { return this.purchases.issueOptions(); }

  @RequirePermission(P.PURCHASE_VIEW, P.REPORT_VIEW) @Get('purchase-issues/export.csv')
  async exportIssues(@ZQuery(issueFilters) q: z.infer<typeof issueFilters>, @Req() req: AppRequest, @Res() res: Response) {
    const { items } = await this.purchases.issues(q, req.user!.permissions.includes(P.PRODUCT_COST));
    await this.audit.log(req.user!.id, 'purchase-issue.export', 'PurchaseIssue', null, undefined, { rows: items.length }, req.ip);
    const head = ['Date', 'Employee', 'Supplier', 'Product', 'Variant', 'SKU', 'Requested', 'Available', 'Max unit price', 'Quoted unit price', 'Bought', 'Bought unit price (average)', 'Bought total', 'Purchase', 'Invoice date', 'Note'];
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="purchase-issues.csv"', 'Cache-Control': 'no-store' })
      .send(csv(head, items.map((x) => [dhakaDay(x.createdAt), x.createdByName, x.supplierName, x.productName, x.variantName, x.sku, x.requestedQuantity, x.availableQuantity, x.maxUnitPrice, x.quotedUnitPrice, x.boughtQuantity, x.boughtUnitPrice, x.boughtTotal, x.purchaseNumber, x.purchasedAt && dhakaDay(x.purchasedAt), x.note])));
  }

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
