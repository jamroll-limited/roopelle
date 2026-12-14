import { Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { PERMISSIONS as P } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { PackingService } from './packing.service.js';

const listQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Not a real date').optional().catch(undefined) });
const printSchema = z.object({ ids: z.array(z.string().max(64)).min(1).max(100) });

/** The Packing list and the print that packs: invoice and label together, one request per print. */
@Controller('admin')
export class PackingController {
  constructor(private readonly packing: PackingService, private readonly audit: AuditService) {}

  @RequirePermission(P.PACK_MANAGE) @Get('packing') list(@ZQuery(listQuery) { date }: z.infer<typeof listQuery>) {
    return this.packing.list(date);
  }

  /** Each order stands alone: Confirmed becomes Packed, Packed is logged as reprinted, anything else is refused with its reason. */
  @RequirePermission(P.PACK_MANAGE) @HttpCode(200) @Post('orders/print') async print(@ZBody(printSchema) b: z.infer<typeof printSchema>, @Req() req: AppRequest) {
    const results = await this.packing.print(b.ids, req.user!.id);
    await this.audit.log(req.user!.id, 'order.print', 'Order', null, undefined, { packed: results.filter((r) => r.ok && r.action === 'packed').length, reprinted: results.filter((r) => r.ok && r.action === 'reprinted').length, refused: results.filter((r) => !r.ok).length }, req.ip);
    return { results };
  }
}
