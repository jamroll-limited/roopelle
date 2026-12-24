import { BadRequestException, Controller, Get, HttpCode, NotFoundException, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { importOptionsSchema, PERMISSIONS as P } from '@roopelle/shared';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { FIELDS, templateCsv } from './parse.js';
import { ImportsService } from './imports.service.js';
import { MigrationImagesService } from './migration-images.service.js';

const previewQuery = z.object({ page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(20), type: z.enum(['SIMPLE', 'VARIABLE']).optional(), q: z.string().trim().max(120).optional() });
const sendCsv = (res: Response, name: string, body: string) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(body);
const validateSchema = z.object({ mapping: z.partialRecord(z.enum(FIELDS), z.string().max(200)).optional(), options: importOptionsSchema });

@Controller('admin')
export class ImportsController {
  constructor(private readonly imports: ImportsService, private readonly images: MigrationImagesService, private readonly db: PrismaService, private readonly audit: AuditService, private readonly storage: StorageService) {}
  @RequirePermission(P.IMPORT_RUN) @Get('imports') list() { return this.db.importJob.findMany({ orderBy: { createdAt: 'desc' }, take: 50, omit: { preview: true, storageKey: true } }); }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/fields') fields() { return FIELDS; }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/template.csv') template(@Res() res: Response) { sendCsv(res, 'roopelle-product-upload-template.csv', templateCsv()); }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/:id') get(@Param('id') id: string) { return this.imports.detail(id); }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/:id/products') preview(@Param('id') id: string, @ZQuery(previewQuery) q: z.infer<typeof previewQuery>) { return this.imports.previewProducts(id, q); }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/:id/errors.csv') async errorsCsv(@Param('id') id: string, @Res() res: Response) { sendCsv(res, `migration-${id}-errors.csv`, await this.imports.errorsCsv(id)); }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/:id/report.csv') async reportCsv(@Param('id') id: string, @Res() res: Response) { sendCsv(res, `migration-${id}-report.csv`, await this.imports.reportCsv(id)); }
  @RequirePermission(P.IMPORT_RUN) @HttpCode(202) @Post('imports/:id/retry-images') async retryImages(@Param('id') id: string, @Req() req: AppRequest) { await this.images.retry(id); await this.audit.log(req.user!.id, 'import.retryImages', 'ImportJob', id, undefined, undefined, req.ip); return this.imports.detail(id); }
  @RequirePermission(P.IMPORT_RUN) @HttpCode(202) @Post('imports/:id/images-zip') @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 300 * 1024 * 1024, files: 1 } }))
  async zip(@Param('id') id: string, @Req() req: AppRequest, @UploadedFile() f?: Express.Multer.File) { await this.imports.detail(id); if (!f) throw new BadRequestException('No file uploaded'); await this.images.addZip(id, f.buffer); await this.audit.log(req.user!.id, 'import.zip', 'ImportJob', id, undefined, { bytes: f.size }, req.ip); return this.imports.detail(id); }
  @RequirePermission(P.IMPORT_RUN) @Get('imports/:id/errors') errors(@Param('id') id: string) { return this.db.importError.findMany({ where: { jobId: id, retriedAt: null }, orderBy: [{ level: 'asc' }, { rowNumber: 'asc' }], take: 1000, omit: { raw: true } }); }
  @RequirePermission(P.IMPORT_RUN) @Post('imports') @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } }))
  async upload(@Req() req: AppRequest, @UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('No file uploaded');
    const j = await this.imports.upload(f.originalname, f.buffer, req.user!.id);
    await this.audit.log(req.user!.id, 'import.upload', 'ImportJob', j.id, undefined, { fileName: j.fileName }, req.ip);
    return j;
  }
  @RequirePermission(P.IMPORT_RUN) @HttpCode(200) @Post('imports/:id/validate') validate(@Param('id') id: string, @ZBody(validateSchema) b: z.infer<typeof validateSchema>) { return this.imports.validate(id, b.mapping, b.options); }
  @RequirePermission(P.IMPORT_RUN) @HttpCode(202) @Post('imports/:id/start') async start(@Param('id') id: string, @Req() req: AppRequest) { const j = await this.imports.start(id); await this.audit.log(req.user!.id, 'import.start', 'ImportJob', id, undefined, j.options, req.ip); return j; }
  @RequirePermission(P.IMPORT_RUN) @HttpCode(202) @Post('imports/:id/retry') retry(@Param('id') id: string) { return this.imports.retry(id); }
  @RequirePermission(P.IMPORT_RUN) @HttpCode(200) @Post('imports/:id/cancel') cancel(@Param('id') id: string) { return this.imports.cancel(id); }
  /** Customer reference uploads are private to staff. */
  @RequirePermission(P.REQUEST_MANAGE) @Get('requests/image/:file') async requestImage(@Param('file') file: string, @Res() res: Response) {
    if (!/^[a-f0-9-]+\.webp$/.test(file)) throw new NotFoundException();
    const data = await this.storage.read(`public/requests/${file}`);
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store' }).send(data);
  }
}
