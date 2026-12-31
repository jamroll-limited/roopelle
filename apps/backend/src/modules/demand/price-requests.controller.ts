import { Controller, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { dayText, PERMISSIONS as P, priceRequestSchema, type PriceRequestInput, type SessionUserDTO } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { CurrentUser, RateLimit, RequireAuth, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { PriceRequestsService } from './price-requests.service.js';

const status = z.enum(['NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']);
const listQuery = z.object({ q: z.string().trim().max(120).optional(), status: status.optional().catch(undefined), from: dayText.optional().catch(undefined), to: dayText.optional().catch(undefined), page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) });
const mineQuery = z.object({ productId: z.string().max(64) });
const statusBody = z.object({ status });

@Controller()
export class PriceRequestsController {
  constructor(private readonly requests: PriceRequestsService, private readonly audit: AuditService) {}

  @RequireAuth() @RateLimit(20, 3600) @HttpCode(200) @Post('price-requests')
  submit(@ZBody(priceRequestSchema) b: PriceRequestInput, @CurrentUser() u: SessionUserDTO) { return this.requests.submit(u.id, b); }
  @RequireAuth() @Get('price-requests/mine')
  mine(@ZQuery(mineQuery) q: z.infer<typeof mineQuery>, @CurrentUser() u: SessionUserDTO) { return this.requests.mine(u.id, q.productId); }

  @RequirePermission(P.REQUEST_MANAGE) @Get('admin/price-requests')
  list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.requests.list(q); }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('admin/price-requests/:id')
  async setStatus(@Param('id') id: string, @ZBody(statusBody) b: z.infer<typeof statusBody>, @Req() req: AppRequest) {
    const r = await this.requests.setStatus(id, b.status);
    await this.audit.log(req.user!.id, 'priceRequest.status', 'PriceRequest', id, { status: r.from }, { status: r.status }, req.ip);
    return { id, status: r.status };
  }
}
