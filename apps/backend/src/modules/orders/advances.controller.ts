import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import { advanceInputSchema, advanceRejectSchema, PERMISSIONS as P, refundInputSchema, type AdvanceInput, type RefundInput } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { AdvancesService } from './advances.service.js';

const listQuery = z.object({ status: z.enum(['PENDING', 'VERIFIED', 'REJECTED']).default('PENDING') });

/** Advances (order team records, Accounts verifies) and Refund records (Accounts). Each change is audited and writes an Order log row in the service. */
@Controller('admin')
export class AdvancesController {
  constructor(private readonly advances: AdvancesService, private readonly audit: AuditService) {}

  @RequirePermission(P.ADVANCE_CREATE) @Post('orders/:id/advances')
  async record(@Param('id') id: string, @ZBody(advanceInputSchema) b: AdvanceInput, @Req() req: AppRequest) {
    const a = await this.advances.record(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'advance.create', 'Advance', a.id, undefined, { orderId: id, method: a.method, transactionId: a.transactionId, amount: a.amount }, req.ip);
    return a;
  }

  /** Accounts' "Advances to verify" list. */
  @RequirePermission(P.ADVANCE_VERIFY) @Get('advances')
  list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.advances.list(q.status); }

  @RequirePermission(P.ADVANCE_VERIFY) @Post('advances/:id/verify')
  async verify(@Param('id') id: string, @Req() req: AppRequest) {
    const a = await this.advances.verify(id, req.user!.id);
    await this.audit.log(req.user!.id, 'advance.verify', 'Advance', id, { status: 'PENDING' }, { status: a.status, amount: a.amount }, req.ip);
    return a;
  }

  @RequirePermission(P.ADVANCE_VERIFY) @Post('advances/:id/reject')
  async reject(@Param('id') id: string, @ZBody(advanceRejectSchema) b: z.infer<typeof advanceRejectSchema>, @Req() req: AppRequest) {
    const a = await this.advances.reject(id, b.reason, req.user!.id);
    await this.audit.log(req.user!.id, 'advance.reject', 'Advance', id, undefined, { status: a.status, amount: a.amount, reason: b.reason }, req.ip);
    return a;
  }

  @RequirePermission(P.ORDER_REFUND) @Post('orders/:id/refunds')
  async refund(@Param('id') id: string, @ZBody(refundInputSchema) b: RefundInput, @Req() req: AppRequest) {
    const r = await this.advances.refund(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'order.refund', 'Order', id, undefined, { refundId: r.id, amount: r.amount, method: r.method, reference: r.reference }, req.ip);
    return r;
  }
}
