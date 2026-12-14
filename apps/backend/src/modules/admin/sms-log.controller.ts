import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import { normalizeBdPhone, PERMISSIONS as P } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZQuery } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { OrderSmsService } from '../orders/order-sms.service.js';
import { pageQuery } from './admin-catalog.controller.js';

const day = z.string().date();
const query = pageQuery.extend({ purpose: z.string().trim().max(80).optional(), result: z.enum(['PENDING', 'SENT', 'FAILED', 'SKIPPED']).optional(), campaignId: z.string().max(64).optional(), orderId: z.string().max(64).optional(), from: day.optional(), to: day.optional() }).refine((q) => !q.from || !q.to || q.from <= q.to, 'Start date must not be after end date');

@Controller('admin/sms-log')
export class SmsLogController {
  constructor(private readonly db: PrismaService, private readonly orderSms: OrderSmsService, private readonly audit: AuditService) {}

  @RequirePermission(P.SMS_VIEW) @Get()
  async list(@ZQuery(query) q: z.infer<typeof query>) {
    const where = {
      ...(q.q ? { phone: { contains: normalizeBdPhone(q.q) } } : {}),
      ...(q.purpose ? { purpose: q.purpose } : {}),
      ...(q.result ? { result: q.result } : {}),
      ...(q.campaignId ? { campaignId: q.campaignId } : {}),
      ...(q.orderId ? { orderId: q.orderId } : {}),
      createdAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00+06:00`) } : {}), ...(q.to ? { lt: new Date(new Date(`${q.to}T00:00:00+06:00`).getTime() + 86_400_000) } : {}) },
    };
    const [total, items] = await this.db.$transaction([
      this.db.smsLog.count({ where }),
      this.db.smsLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.perPage, take: q.perPage }),
    ]);
    return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  /** Sends a FAILED order SMS again (one new log row). Same gate as viewing the log: `sms.view`. */
  @RequirePermission(P.SMS_VIEW) @Post(':id/resend')
  async resend(@Param('id') id: string, @Req() req: AppRequest) {
    const r = await this.orderSms.resend(id);
    await this.audit.log(req.user!.id, 'sms.resend', 'SmsLog', id, undefined, r, req.ip);
    return r;
  }
}
