import { BadRequestException, Controller, Get, HttpCode, Param, Post, Req, Res, UploadedFile, UseInterceptors, NotFoundException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { contactRequestSchema, newsletterSchema, productRequestSchema } from '@roopelle/shared';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import type { z } from 'zod';
import { RateLimit, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { ContentService } from './content.service.js';

export const imageUpload = () => FileInterceptor('image', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 20, fieldSize: 20_000 } });

@Controller()
export class ContentController {
  constructor(private readonly content: ContentService, private readonly db: PrismaService, private readonly storage: StorageService) {}
  @Get('homepage') homepage() { return this.content.homepage(); }
  @Get('settings') settings() { return this.content.settings(); }
  @Get('delivery') delivery() { return this.content.delivery(); }
  @Get('pages/:slug') page(@Param('slug') slug: string) { return this.content.page(slug); }

  @RateLimit(5, 3600) @Post('contact') async contact(@ZBody(contactRequestSchema) b: z.infer<typeof contactRequestSchema>, @Req() req: AppRequest) {
    await this.db.contactRequest.create({ data: { ...b, ip: req.ip } });
    return { ok: true };
  }
  @RateLimit(5, 3600) @Post('newsletter') async newsletter(@ZBody(newsletterSchema) b: { email: string }) {
    await this.db.newsletterSubscription.upsert({ where: { email: b.email }, create: { email: b.email, source: 'storefront' }, update: { isActive: true, unsubscribedAt: null } });
    return { ok: true };
  }
  @RateLimit(5, 3600) @Post('product-requests') @UseInterceptors(imageUpload())
  async productRequest(@ZBody(productRequestSchema) b: z.infer<typeof productRequestSchema>, @Req() req: AppRequest, @UploadedFile() file?: Express.Multer.File) {
    if (!file && !b.referenceUrl) throw new BadRequestException('Add a reference image or link');
    // Customer uploads are private: served only through the admin API.
    const img = file ? await this.storage.putImage(file.buffer, 'requests') : null;
    await this.db.productRequest.create({ data: { ...b, imageUrl: img?.url, ip: req.ip } });
    return { ok: true };
  }
}

@Controller('media')
export class MediaController {
  constructor(private readonly storage: StorageService) {}
  @HttpCode(200) @Get(':folder/:file') async file(@Param('folder') folder: string, @Param('file') file: string, @Res() res: Response) {
    if (['requests', 'adjustments', 'drop', 'expenses', 'advances'].includes(folder) || !/^[a-z-]+$/.test(folder) || !/^[a-f0-9-]+\.webp$/.test(file)) throw new NotFoundException();
    const data = await this.storage.read(`public/${folder}/${file}`);
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(data);
  }
}
