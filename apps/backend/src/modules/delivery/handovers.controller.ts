import { Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { handoverCreateSchema, handoverScanSchema, PERMISSIONS as P } from '@roopelle/shared';
import { z } from 'zod';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { HandoversService } from './handovers.service.js';

const listQuery = pageQuery.extend({ partnerId: z.string().max(64).optional() });

/** Store's side of a Handover: open one, scan parcels in, take a mis-scan back, see which are not accepted yet. The Delivery man's side lives in DeliveryManController (`me/handovers`). */
@Controller('admin/handovers')
export class HandoversController {
  constructor(private readonly handovers: HandoversService) {}

  /** Not yet accepted unless `status` says ACCEPTED or all; the age of each runs to now (or to acceptance). */
  @RequirePermission(P.HANDOVER_MANAGE) @Get() list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.handovers.list(q, false); }
  @RequirePermission(P.HANDOVER_MANAGE) @Get('partners') partners() { return this.handovers.partners(); }
  @RequirePermission(P.HANDOVER_MANAGE) @Get(':id') get(@Param('id') id: string) { return this.handovers.get(id); }

  @RequirePermission(P.HANDOVER_MANAGE) @Post() create(@ZBody(handoverCreateSchema) b: z.infer<typeof handoverCreateSchema>, @Req() req: AppRequest) { return this.handovers.create(b, req.user!.id, req.ip); }
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post(':id/scan') scan(@Param('id') id: string, @ZBody(handoverScanSchema) b: z.infer<typeof handoverScanSchema>, @Req() req: AppRequest) { return this.handovers.scan(id, b.code, req.user!.id, req.ip); }
  @RequirePermission(P.HANDOVER_MANAGE) @Delete(':id/items/:orderId') remove(@Param('id') id: string, @Param('orderId') orderId: string, @Req() req: AppRequest) { return this.handovers.remove(id, orderId, req.user!.id, req.ip); }
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(204) @Delete(':id') async cancel(@Param('id') id: string, @Req() req: AppRequest) { await this.handovers.cancel(id, req.user!.id, req.ip); }
}
