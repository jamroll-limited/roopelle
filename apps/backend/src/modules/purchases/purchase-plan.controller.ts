import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { PERMISSIONS as P, purchasePlanLineInputSchema, purchasePlanLinePatchSchema, type PurchasePlanLineInput, type PurchasePlanLinePatch } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { PurchasePlanService } from './purchase-plan.service.js';

/** The Purchase plan. Lines are marked done by saving a Purchase that carries them (`planLineIds`), never by a route here. */
@Controller('admin/purchase-plan')
export class PurchasePlanController {
  constructor(private readonly plan: PurchasePlanService, private readonly audit: AuditService) {}

  @RequirePermission(P.PURCHASE_VIEW) @Get()
  list() { return this.plan.list(); }

  @RequirePermission(P.PURCHASE_MANAGE) @Post('lines')
  async add(@ZBody(purchasePlanLineInputSchema) b: PurchasePlanLineInput, @Req() req: AppRequest) {
    const l = await this.plan.add(b, req.user!.id);
    await this.audit.log(req.user!.id, 'purchase-plan.add', 'PurchasePlanLine', l.id, undefined, { title: l.title, quantity: l.quantity }, req.ip);
    return l;
  }

  @RequirePermission(P.PURCHASE_MANAGE) @Patch('lines/:id')
  async update(@Param('id') id: string, @ZBody(purchasePlanLinePatchSchema) b: PurchasePlanLinePatch, @Req() req: AppRequest) {
    const l = await this.plan.update(id, b);
    await this.audit.log(req.user!.id, 'purchase-plan.update', 'PurchasePlanLine', id, undefined, { title: l.title, quantity: l.quantity, note: l.note }, req.ip);
    return l;
  }

  @RequirePermission(P.PURCHASE_MANAGE) @HttpCode(204) @Delete('lines/:id')
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    await this.plan.remove(id);
    await this.audit.log(req.user!.id, 'purchase-plan.remove', 'PurchasePlanLine', id, undefined, undefined, req.ip);
  }
}
