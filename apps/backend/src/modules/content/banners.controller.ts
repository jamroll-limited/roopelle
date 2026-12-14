import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { BANNER_PLACEMENTS } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppRequest } from '../../common/auth.js';
import { ZQuery } from '../../common/zod.js';
import { BannersService } from './banners.service.js';

@Controller('banners')
export class BannersController {
  constructor(private readonly banners: BannersService) {}

  @Get() list(@ZQuery(z.object({ placement: z.enum(BANNER_PLACEMENTS).optional() })) q: { placement?: (typeof BANNER_PLACEMENTS)[number] }) { return this.banners.list(q.placement); }

  /** Every banner link on the storefront goes through here so clicks are counted. */
  @Get(':id/go') async go(@Param('id') id: string, @Req() req: AppRequest, @Res() res: Response) {
    const to = await this.banners.go(id, { ip: req.ip ?? '', userAgent: req.get('user-agent') ?? '', method: req.method });
    res.set('Cache-Control', 'no-store');
    res.redirect(302, to);
  }
}
