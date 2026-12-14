import { Controller, Get, HttpCode, NotFoundException, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { CUSTOMER_TAGS, PERMISSIONS as P } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { imageUpload } from '../content/content.controller.js';
import { DropService } from './drop.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.string().min(1).max(64);
const page = { page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) };
const buildSchema = z.object({
  days: z.union([z.literal(30), z.literal(60), z.literal(90)]),
  tag: z.enum(CUSTOMER_TAGS).optional(),
  divisionId: id.optional(),
  districtId: id.optional(),
  policeStationId: id.optional(),
  callerIds: z.array(id).min(1).max(50),
});
const moveSchema = z.object({ contactIds: z.array(id).min(1).max(500), callerId: id });
/** Multipart fields arrive as text; the screenshot is the optional `image` file. */
const callSchema = z.object({ outcome: text(80), note: text(1000) });
const listQuery = z.object({ status: z.enum(['OPEN', 'CLOSED']).optional(), ...page });
const contactsQuery = z.object({ callerId: id.optional(), called: z.enum(['yes', 'no']).optional(), q: z.string().trim().max(120).optional(), ...page });
const mineQuery = z.object({ status: z.enum(['todo', 'done']).optional(), q: z.string().trim().max(120).optional(), ...page });

/** Drop customers: Managers (drop.assign) build, split, move and close batches; callers (drop.call) work only their own contacts. */
@Controller('admin/drop')
export class DropController {
  constructor(private readonly drop: DropService) {}

  @RequirePermission(P.DROP_ASSIGN) @Post('batches')
  build(@ZBody(buildSchema) b: z.infer<typeof buildSchema>, @Req() req: AppRequest) { return this.drop.build(b, req.user!.id, req.ip); }

  @RequirePermission(P.DROP_ASSIGN) @Get('batches') list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) { return this.drop.list(q); }
  @RequirePermission(P.DROP_ASSIGN) @Get('batches/:id') batch(@Param('id') batchId: string) { return this.drop.batch(batchId); }
  @RequirePermission(P.DROP_ASSIGN) @Get('batches/:id/contacts') contacts(@Param('id') batchId: string, @ZQuery(contactsQuery) q: z.infer<typeof contactsQuery>) { return this.drop.batchContacts(batchId, q); }

  @RequirePermission(P.DROP_ASSIGN) @HttpCode(200) @Post('batches/:id/close')
  close(@Param('id') batchId: string, @Req() req: AppRequest) { return this.drop.close(batchId, req.user!.id, req.ip); }

  /** Active staff who can be given contacts. Own route because Managers cannot list staff. */
  @RequirePermission(P.DROP_ASSIGN) @Get('callers') callers() { return this.drop.callers(); }

  @RequirePermission(P.DROP_ASSIGN) @HttpCode(200) @Post('contacts/move')
  move(@ZBody(moveSchema) b: z.infer<typeof moveSchema>, @Req() req: AppRequest) { return this.drop.move(b, req.user!.id, req.ip); }

  /** The caller's own contacts in open batches, with the outcome list for the form. */
  @RequirePermission(P.DROP_CALL) @Get('my') mine(@ZQuery(mineQuery) q: z.infer<typeof mineQuery>, @Req() req: AppRequest) { return this.drop.mine(req.user!.id, q); }

  @RequirePermission(P.DROP_CALL) @Post('contacts/:id/call') @UseInterceptors(imageUpload())
  call(@Param('id') contactId: string, @ZBody(callSchema) b: z.infer<typeof callSchema>, @Req() req: AppRequest, @UploadedFile() screenshot?: Express.Multer.File) {
    return this.drop.call(contactId, b, screenshot?.buffer, req.user!.id, req.ip);
  }

  /** Call screenshots are private to staff who work with Drop batches; /media does not serve this folder. */
  @RequireAnyPermission(P.DROP_ASSIGN, P.DROP_CALL) @Get('image/:file')
  async image(@Param('file') file: string, @Res() res: Response) {
    if (!/^[a-f0-9-]+\.webp$/.test(file)) throw new NotFoundException();
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(await this.drop.screenshot(file));
  }
}
