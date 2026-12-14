import { BadRequestException, Controller, Get, HttpCode, Param, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PERMISSIONS as P } from '@roopelle/shared';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { PathaoPayoutService } from './pathao-payout.service.js';

const resolveSchema = z.object({ note: z.string().trim().min(1, 'Write what was done about it').max(500) });

/** Pathao payouts for Accounts: the paid-invoice file, what needs a person, and the Unpaid by Pathao report. The webhook side is in pathao.service.ts. */
@Controller('admin/pathao/payouts')
export class PathaoPayoutController {
  constructor(private readonly payouts: PathaoPayoutService, private readonly audit: AuditService) {}

  /** A paid-invoice CSV (multipart field `file`). Every row is posted or listed on its own; the result says which. */
  @RequirePermission(P.LEDGER_RECEIVE) @HttpCode(200) @Post('upload') @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async upload(@Req() req: AppRequest, @UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('No file uploaded');
    const r = await this.payouts.upload(f.buffer, req.user!.id);
    await this.audit.log(req.user!.id, 'pathao.payout.upload', 'PathaoPayoutLine', null, undefined, { fileName: f.originalname, matched: r.matched, alreadyPosted: r.alreadyPosted, unmatched: r.unmatched, differences: r.differences }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('issues') issues() { return this.payouts.issues(); }

  @RequirePermission(P.LEDGER_RECEIVE) @HttpCode(200) @Post('issues/:id/resolve') async resolve(@Param('id') id: string, @ZBody(resolveSchema) b: z.infer<typeof resolveSchema>, @Req() req: AppRequest) {
    const r = await this.payouts.resolve(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'pathao.payout.resolve', 'PathaoPayoutIssue', id, undefined, { note: b.note }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('unpaid') unpaid() { return this.payouts.unpaid(); }
}
