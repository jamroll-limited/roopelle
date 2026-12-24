import { Controller, ForbiddenException, Get, HttpCode, Param, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { dayText, idSchema, INCOMPLETE_ORDER_STATUSES, incompleteConvertSchema, PERMISSIONS as P, type IncompleteConvertInput } from '@roopelle/shared';
import { z } from 'zod';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { imageUpload } from '../content/content.controller.js';
import { IncompleteOrdersService } from './incomplete-orders.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const listQuery = z.object({
  status: z.enum([...INCOMPLETE_ORDER_STATUSES, 'ALL']).default('ALL'), q: z.string().trim().max(120).optional(), callerId: idSchema.optional(),
  from: dayText.optional(), to: dayText.optional(), mine: z.literal('1').optional().transform((v) => v === '1'),
  page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25),
});
/** Multipart fields arrive as text; the screenshot is the optional `image` file, served by `admin/drop/image/:file`. */
const callSchema = z.object({ outcome: text(80), note: text(1000) });
const assignSchema = z.object({ callerId: idSchema });
const dismissSchema = z.object({ reason: text(200) });

/** Checkouts customers left unfinished: callers follow them up, and anyone who can create orders can accept one as an Order. */
@Controller('admin/drop/incomplete-orders')
export class IncompleteOrdersController {
  constructor(private readonly leads: IncompleteOrdersService) {}

  @RequireAnyPermission(P.DROP_CALL, P.DROP_ASSIGN, P.ORDER_CREATE) @Get() list(@ZQuery(listQuery) q: z.infer<typeof listQuery>, @Req() req: AppRequest) { return this.leads.list(q, req.user!.id); }
  /** Declared before `:id`, so the word is never read as an id. */
  @RequireAnyPermission(P.DROP_CALL, P.DROP_ASSIGN, P.ORDER_CREATE) @Get('new-count') newCount() { return this.leads.readyCount(); }
  @RequireAnyPermission(P.DROP_CALL, P.DROP_ASSIGN, P.ORDER_CREATE) @Get(':id') detail(@Param('id') id: string) { return this.leads.detail(id); }

  @RequirePermission(P.DROP_CALL) @Post(':id/call') @UseInterceptors(imageUpload())
  call(@Param('id') id: string, @ZBody(callSchema) b: z.infer<typeof callSchema>, @Req() req: AppRequest, @UploadedFile() screenshot?: Express.Multer.File) { return this.leads.call(id, b, screenshot?.buffer, req.user!.id, req.ip); }

  @RequirePermission(P.DROP_ASSIGN) @HttpCode(200) @Post(':id/assign')
  assign(@Param('id') id: string, @ZBody(assignSchema) b: z.infer<typeof assignSchema>, @Req() req: AppRequest) { return this.leads.assign(id, b.callerId, req.user!.id, req.ip); }

  @RequireAnyPermission(P.DROP_CALL, P.DROP_ASSIGN) @HttpCode(200) @Post(':id/dismiss')
  dismiss(@Param('id') id: string, @ZBody(dismissSchema) b: z.infer<typeof dismissSchema>, @Req() req: AppRequest) { return this.leads.dismiss(id, b.reason, req.user!.id, req.ip); }

  @RequirePermission(P.ORDER_CREATE) @Post(':id/convert')
  convert(@Param('id') id: string, @ZBody(incompleteConvertSchema) b: IncompleteConvertInput, @Req() req: AppRequest) {
    if (b.confirm && !req.user!.permissions.includes(P.ORDER_CONFIRM)) throw new ForbiddenException('You do not have permission to confirm orders');
    return this.leads.convert(id, b, req.user!.id, req.ip);
  }
}
