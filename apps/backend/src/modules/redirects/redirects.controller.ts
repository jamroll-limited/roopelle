import { BadRequestException, Controller, Get, HttpCode, NotFoundException, Post, Req, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { PERMISSIONS as P } from '@roopelle/shared';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZQuery } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedirectsService } from './redirects.service.js';

const lookupQuery = z.object({ path: z.string().min(1).max(600) });
const listQuery = z.object({ q: z.string().trim().max(120).optional(), page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(200).default(50) });
const upload = FileFieldsInterceptor([{ name: 'report', maxCount: 1 }, { name: 'woocommerce', maxCount: 1 }], { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 2 } });

@Controller()
export class RedirectsController {
  constructor(private readonly redirects: RedirectsService, private readonly db: PrismaService, private readonly audit: AuditService) {}

  /** Where an old WooCommerce address now lives. Public: the storefront asks before it renders a product, category or brand page. */
  @Get('redirects') async lookup(@ZQuery(lookupQuery) q: z.infer<typeof lookupQuery>) {
    const to = await this.redirects.lookup(q.path);
    if (!to) throw new NotFoundException();
    return { to };
  }

  @RequirePermission(P.IMPORT_RUN) @Get('admin/redirects') async list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) {
    const where = q.q ? { OR: [{ fromPath: { contains: q.q.toLowerCase() } }, { toPath: { contains: q.q.toLowerCase() } }] } : {};
    const [items, total] = await Promise.all([this.db.redirect.findMany({ where, orderBy: { fromPath: 'asc' }, skip: (q.page - 1) * q.perPage, take: q.perPage }), this.db.redirect.count({ where })]);
    return { items, total, page: q.page, perPage: q.perPage };
  }

  /** Builds the redirect rows from a product import report (`report`) and the WooCommerce address list (`woocommerce`). Safe to repeat. */
  @RequirePermission(P.IMPORT_RUN) @HttpCode(200) @Post('admin/redirects/import') @UseInterceptors(upload)
  async importFiles(@Req() req: AppRequest, @UploadedFiles() files: { report?: Express.Multer.File[]; woocommerce?: Express.Multer.File[] }) {
    const report = files.report?.[0]; const woo = files.woocommerce?.[0];
    if (!report || !woo) throw new BadRequestException('Upload both the import report (report) and the WooCommerce address list (woocommerce)');
    let result;
    try { result = await this.redirects.importFiles(report.buffer.toString('utf8'), woo.buffer.toString('utf8')); } catch (e) { throw new BadRequestException((e as Error).message); }
    await this.audit.log(req.user!.id, 'redirects.import', 'Redirect', null, undefined, { created: result.created, updated: result.updated, unchanged: result.unchanged, unmatched: result.unmatched.length }, req.ip);
    return result;
  }
}
