import { BadRequestException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { PERMISSIONS as P } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { csv } from '../../common/csv.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { imageUpload } from '../content/content.controller.js';
import { AdjustmentsService } from './adjustments.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
/** Multipart fields arrive as text, so the quantity is coerced; plus or minus is a separate field, so the sign is never a typo. */
const createSchema = z.object({ variantId: text(64), batchId: text(64), direction: z.enum(['PLUS', 'MINUS']), quantity: z.coerce.number().int().min(1).max(1_000_000), reason: text(80), note: text(500) });
const declineSchema = z.object({ note: text(500) });
const listQuery = z.object({ q: z.string().trim().max(120).optional(), status: z.enum(['PENDING', 'APPLIED', 'DECLINED']).optional(), variantId: z.string().max(64).optional(), page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) });
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12');
const reportQuery = z.object({ from: month.optional(), to: month.optional() });
const here = (d: Date) => d.toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }).slice(0, 7);

@Controller('admin')
export class AdjustmentsController {
  constructor(private readonly adjustments: AdjustmentsService) {}

  @RequirePermission(P.ADJUSTMENT_CREATE) @Post('adjustments') @UseInterceptors(imageUpload())
  create(@ZBody(createSchema) b: z.infer<typeof createSchema>, @Req() req: AppRequest, @UploadedFile() photo?: Express.Multer.File) {
    const { direction, quantity, ...rest } = b;
    return this.adjustments.create({ ...rest, quantity: direction === 'MINUS' ? -quantity : quantity }, photo?.buffer, { id: req.user!.id, canApprove: req.user!.permissions.includes(P.ADJUSTMENT_APPROVE) }, req.ip);
  }

  @RequirePermission(P.ADJUSTMENT_CREATE) @Get('adjustments') list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.adjustments.list(q); }
  @RequirePermission(P.ADJUSTMENT_APPROVE) @Get('adjustments/pending') pending(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.adjustments.list({ ...q, status: 'PENDING' }); }
  /** The reasons from App settings. Own route because Store cannot read settings. */
  @RequirePermission(P.ADJUSTMENT_CREATE) @Get('adjustments/reasons') reasons() { return this.adjustments.reasons(); }
  @RequirePermission(P.ADJUSTMENT_CREATE) @Get('adjustments/variants') variants(@Query('q') q?: string) { return this.adjustments.variants((q ?? '').trim().slice(0, 120)); }
  @RequirePermission(P.ADJUSTMENT_CREATE) @Get('adjustments/variants/:id') variant(@Param('id') id: string) { return this.adjustments.variant(id); }

  @RequirePermission(P.ADJUSTMENT_APPROVE) @HttpCode(200) @Post('adjustments/:id/approve')
  approve(@Param('id') id: string, @Req() req: AppRequest) { return this.adjustments.approve(id, req.user!.id, req.ip); }

  @RequirePermission(P.ADJUSTMENT_APPROVE) @HttpCode(200) @Post('adjustments/:id/decline')
  decline(@Param('id') id: string, @ZBody(declineSchema) b: z.infer<typeof declineSchema>, @Req() req: AppRequest) { return this.adjustments.decline(id, b.note, req.user!.id, req.ip); }

  @RequirePermission(P.REPORT_VIEW) @Get('adjustments/report')
  report(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>) { const { from, to } = this.range(q); return this.adjustments.report(from, to); }

  @RequirePermission(P.REPORT_VIEW) @Get('adjustments/report.csv')
  async reportCsv(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>, @Res() res: Response) {
    const { from, to } = this.range(q);
    const r = await this.adjustments.report(from, to);
    const body = csv(['Month', 'Reason', 'Quantity lost', 'Loss value'], [...r.rows.map((x) => [x.month, x.reason, x.quantity, x.value]), ['Total', '', r.totalQuantity, r.totalValue]]);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="adjustment-loss-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store' }).send(body);
  }

  /** Adjustment photos are private to staff; /media does not serve this folder. */
  @RequirePermission(P.ADJUSTMENT_CREATE) @Get('adjustments/image/:file')
  async image(@Param('file') file: string, @Res() res: Response) {
    if (!/^[a-f0-9-]+\.webp$/.test(file)) throw new NotFoundException();
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(await this.adjustments.photo(file));
  }

  /** Twelve months ending this month unless the caller says otherwise. */
  private range(q: z.infer<typeof reportQuery>) {
    const to = q.to ?? here(new Date());
    const [y, m] = to.split('-').map(Number);
    const from = q.from ?? here(new Date(Date.UTC(y, m - 12, 15)));
    if (from > to) throw new BadRequestException('The first month is after the last month');
    return { from, to };
  }
}
