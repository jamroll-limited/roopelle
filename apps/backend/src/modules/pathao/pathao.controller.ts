import { Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { PERMISSIONS as P } from '@roopelle/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { PathaoService } from './pathao.service.js';

const bookSchema = z.object({ orderIds: z.array(z.string().max(64)).min(1).max(100) });
const clearSchema = z.object({ note: z.string().trim().max(500).optional() });
const phonesQuery = z.object({ phones: z.string().max(2000).transform((v) => v.split(',').map((p) => p.trim()).filter(Boolean).slice(0, 100)) });
const idQuery = z.object({ cityId: z.coerce.number().int().positive().optional().catch(undefined), zoneId: z.coerce.number().int().positive().optional().catch(undefined) });

/** Pathao for staff: the booking queue, booking, Resync and the stored location lists. Pathao's own callbacks are in webhook.controller.ts. */
@Controller('admin/pathao')
export class PathaoController {
  constructor(private readonly pathao: PathaoService, private readonly audit: AuditService) {}

  /** Pathao's delivery success record for each phone on an orders page. */
  @RequirePermission(P.ORDER_VIEW) @Get('success') success(@ZQuery(phonesQuery) q: z.infer<typeof phonesQuery>) { return this.pathao.customerSuccess(q.phones); }
  @RequirePermission(P.SETTINGS_EDIT) @Get('setup') setup() { return this.pathao.setup(); }
  @RequirePermission(P.SETTINGS_EDIT) @HttpCode(200) @Post('check') check() { return this.pathao.checkStore(); }

  /** Packed orders going to Pathao, and the Consignments staff must follow. */
  @RequirePermission(P.HANDOVER_MANAGE) @Get() queue() { return this.pathao.queueView(); }

  /** Lightweight readiness check for Order Detail (test mode / missing credentials). */
  @RequirePermission(P.HANDOVER_MANAGE) @Get('availability') availability() { return this.pathao.availability(); }

  /** Send one Confirmed or Packed order directly to Pathao from Order Detail, regardless of its Police station's default partner. */
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post('orders/:orderId/send') async sendOne(@Param('orderId') orderId: string, @Req() req: AppRequest) {
    const res = await this.pathao.bookDirect(orderId, req.user!);
    await this.audit.log(req.user!.id, 'pathao.book', 'Order', orderId, undefined, res, req.ip);
    return res;
  }

  /** Refresh one order's booked Pathao consignment status from Order Detail. */
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post('orders/:orderId/resync') async resyncOne(@Param('orderId') orderId: string, @Req() req: AppRequest) {
    const res = await this.pathao.resyncOrder(orderId);
    await this.audit.log(req.user!.id, 'pathao.resync', 'Order', orderId, undefined, { changed: res.changed, from: res.from, to: res.to }, req.ip);
    return res;
  }

  /** The same refresh, made by the open order page itself, so only a change is audited. */
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post('orders/:orderId/auto-resync') async autoResync(@Param('orderId') orderId: string, @Req() req: AppRequest) {
    const res = await this.pathao.autoResyncOrder(orderId);
    if (res.changed) await this.audit.log(req.user!.id, 'pathao.resync', 'Order', orderId, undefined, { auto: true, ...('from' in res && { from: res.from, to: res.to }) }, req.ip);
    return { changed: res.changed };
  }

  /** Each order stands alone: a refusal or failure of one never stops the others. */
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post('book') async book(@ZBody(bookSchema) b: z.infer<typeof bookSchema>, @Req() req: AppRequest) {
    const results = await this.pathao.bookMany(b.orderIds, req.user!);
    await this.audit.log(req.user!.id, 'pathao.book', 'Order', null, undefined, { booked: results.filter((r) => r.ok).length, refused: results.filter((r) => !r.ok).length, orderIds: b.orderIds }, req.ip);
    return { results };
  }

  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post('resync') async resync(@Req() req: AppRequest) {
    const r = await this.pathao.resync();
    await this.audit.log(req.user!.id, 'pathao.resync', 'Consignment', null, undefined, { checked: r.checked, changed: r.changed.length, errors: r.errors.length }, req.ip);
    return r;
  }

  /** Staff have looked at a flagged or silent booking. After a timeout this is what allows booking the order again. */
  @RequirePermission(P.HANDOVER_MANAGE) @HttpCode(200) @Post('orders/:orderId/clear-check') async clear(@Param('orderId') orderId: string, @ZBody(clearSchema) b: z.infer<typeof clearSchema>, @Req() req: AppRequest) {
    const c = await this.pathao.clearCheck(orderId, req.user!.id, b.note);
    await this.audit.log(req.user!.id, 'pathao.clear-check', 'Order', orderId, undefined, { note: b.note }, req.ip);
    return c;
  }

  @RequirePermission(P.LOCATION_MANAGE) @Get('locations') locations(@ZQuery(idQuery) q: z.infer<typeof idQuery>) { return this.pathao.locations(q.cityId, q.zoneId); }

  /** Queues the background fetch of Pathao's city, zone and area lists; poll GET locations for its status. */
  @RequirePermission(P.LOCATION_MANAGE) @HttpCode(202) @Post('locations/sync') async sync(@Req() req: AppRequest) {
    const status = await this.pathao.requestSync();
    await this.audit.log(req.user!.id, 'pathao.locations.sync', 'Setting', 'pathao.locations.sync', undefined, undefined, req.ip);
    return status;
  }
}
