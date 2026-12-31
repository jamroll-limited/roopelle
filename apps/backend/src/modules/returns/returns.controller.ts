import { Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { dayText as day, PERMISSIONS as P, returnCheckSchema, returnIntakeSchema, returnReceiveSchema, supplierReturnSchema, unfitWriteOffSchema } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { ReturnsService } from './returns.service.js';
import { UnfitService } from './unfit.service.js';

/** Unknown or malformed filter values are ignored, so an old or edited link still opens. `status=ALL` is the explicit "every status". */
const filters = {
  status: z.enum(['OPEN', 'CHECKED', 'ALL']).transform((v) => (v === 'ALL' ? undefined : v)).optional().catch(undefined), partnerId: z.string().max(64).optional().catch(undefined), from: day.optional().catch(undefined), to: day.optional().catch(undefined),
  productId: z.string().max(64).optional().catch(undefined), variantId: z.string().max(64).optional().catch(undefined), late: z.enum(['true', 'false']).transform((v) => v === 'true').optional().catch(undefined),
};
const listQuery = pageQuery.omit({ status: true }).extend(filters);
const exportQuery = listQuery.omit({ page: true, perPage: true });

@Controller('admin')
export class ReturnsController {
  constructor(private readonly returns: ReturnsService, private readonly unfit: UnfitService, private readonly audit: AuditService) {}

  /** An order's Returns and the units each line can still take. Order viewers, Store (check) and the Delivery man who carried the order (create). */
  @RequireAnyPermission(P.ORDER_VIEW, P.RETURN_CREATE, P.RETURN_CHECK) @Get('orders/:id/returns') async forOrder(@Param('id') id: string, @Req() req: AppRequest) {
    await this.returns.access(id, req.user!);
    return this.returns.forOrder(id);
  }
  /** Receives a Return: the lines and units that came back. */
  @RequirePermission(P.RETURN_CREATE) @HttpCode(200) @Post('orders/:id/returns')
  receive(@Param('id') id: string, @ZBody(returnIntakeSchema) b: z.infer<typeof returnIntakeSchema>, @Req() req: AppRequest) { return this.returns.intake(id, b, req.user!, req.ip); }

  /** Verifies and receives goods that are at the store, in one step: the fit units are in stock at once. */
  @RequirePermission(P.RETURN_CHECK) @HttpCode(200) @Post('orders/:id/returns/receive')
  receiveAndCheck(@Param('id') id: string, @ZBody(returnReceiveSchema) b: z.infer<typeof returnReceiveSchema>, @Req() req: AppRequest) { return this.returns.receive(id, b, req.user!, req.ip); }
  /** Orders whose returned goods are not in stock yet. Declared before `returns/:id`. */
  @RequirePermission(P.RETURN_CHECK) @Get('returns/pending') pending(@ZQuery(pageQuery) q: z.infer<typeof pageQuery>) { return this.returns.pending(q); }

  /** Returns by the filters (`status`, `partnerId`, `from`/`to` received days, `productId`/`variantId`, `late`); every status when `status` is left out. */
  @RequirePermission(P.RETURN_CHECK) @Get('returns') list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.returns.list(q); }
  /** The same filters as a CSV, one row per Return line, no paging. Declared before `returns/:id`. */
  @RequirePermission(P.RETURN_CHECK) @Get('returns/export.csv') async exportCsv(@ZQuery(exportQuery) q: z.infer<typeof exportQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.returns.exportCsv(q);
    await this.audit.log(req.user!.id, 'return.export', 'Return', null, undefined, { ...q, rows: r.rows }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="returns-${q.from ?? 'start'}-to-${q.to ?? 'today'}.csv"`, 'Cache-Control': 'no-store' }).send(r.body);
  }
  /** The reasons from App settings (`returns.reasons`), for the intake form. The Delivery man who receives a Return cannot read settings. */
  @RequireAnyPermission(P.RETURN_CREATE, P.RETURN_CHECK) @Get('returns/reasons') async reasons() { return { reasons: await this.returns.reasons() }; }
  /** Delivery partners for the Returns filter. */
  @RequirePermission(P.RETURN_CHECK) @Get('returns/partners') partners() { return this.returns.partners(); }
  @RequirePermission(P.RETURN_CHECK) @Get('returns/:id') one(@Param('id') id: string) { return this.returns.get(id); }
  /** Store's fit / Unfit check, once per Return. */
  @RequirePermission(P.RETURN_CHECK) @HttpCode(200) @Post('returns/:id/check')
  check(@Param('id') id: string, @ZBody(returnCheckSchema) b: z.infer<typeof returnCheckSchema>, @Req() req: AppRequest) { return this.returns.check(id, b, req.user!.id, req.ip); }

  @RequirePermission(P.RETURN_CHECK) @Get('unfit') list2(@Req() req: AppRequest) { return this.unfit.list(req.user!.permissions.includes(P.PRODUCT_COST)); }
  /** Write Unfit stock off through an Adjustment: Store's waits for approval (ticket 19), a Manager's applies at once. */
  @RequirePermission(P.RETURN_CHECK, P.ADJUSTMENT_CREATE) @HttpCode(200) @Post('unfit/:id/write-off')
  writeOff(@Param('id') id: string, @ZBody(unfitWriteOffSchema) b: z.infer<typeof unfitWriteOffSchema>, @Req() req: AppRequest) { return this.unfit.writeOff(id, b, { id: req.user!.id, canApprove: req.user!.permissions.includes(P.ADJUSTMENT_APPROVE) }, req.ip); }
  /** Send Unfit stock back to the Supplier that sold the Batch; credits their ledger at Batch cost. */
  @RequirePermission(P.RETURN_CHECK, P.SUPPLIER_EDIT) @HttpCode(200) @Post('unfit/:id/supplier-return')
  supplierReturn(@Param('id') id: string, @ZBody(supplierReturnSchema) b: z.infer<typeof supplierReturnSchema>, @Req() req: AppRequest) { return this.unfit.supplierReturn(id, b, req.user!.id, req.user!.permissions.includes(P.PRODUCT_COST), req.ip); }
}
