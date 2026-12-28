import { BadRequestException, Controller, Get, HttpCode, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PERMISSIONS as P, PURCHASE_SHEET_MAX_BYTES } from '@roopelle/shared';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { RequirePermission } from '../../common/auth.js';
import { purchaseTemplateCsv, purchaseTemplateXlsx } from './purchase-sheet.js';
import { PurchaseSheetService } from './purchase-sheet.service.js';

const send = (res: Response, name: string, type: string, body: string | Buffer) => res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(body);

/** The sheet of the Bulk purchase page. Nothing here writes: the checked Purchases are saved with `POST /admin/purchases/bulk`. */
@Controller('admin/purchases/bulk')
export class PurchaseSheetController {
  constructor(private readonly sheets: PurchaseSheetService) {}

  @RequirePermission(P.PURCHASE_MANAGE) @Get('template.xlsx')
  async xlsx(@Res() res: Response) { send(res, 'roopelle-bulk-purchase-template.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await purchaseTemplateXlsx()); }

  @RequirePermission(P.PURCHASE_MANAGE) @Get('template.csv')
  csv(@Res() res: Response) { send(res, 'roopelle-bulk-purchase-template.csv', 'text/csv; charset=utf-8', purchaseTemplateCsv()); }

  @RequirePermission(P.PURCHASE_MANAGE) @HttpCode(200) @Post('preview')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: PURCHASE_SHEET_MAX_BYTES, files: 1 } }))
  preview(@UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('Choose an Excel (.xlsx) or CSV (.csv) file');
    return this.sheets.preview(f.originalname, f.buffer);
  }
}
