import { Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { PERMISSIONS as P, smsCampaignSchema } from '@roopelle/shared';
import { z } from 'zod';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { pageQuery } from '../admin/admin-catalog.controller.js';
import { SmsCampaignsService } from './campaigns.service.js';

const messagesQuery = pageQuery.extend({ result: z.enum(['PENDING', 'SENT', 'FAILED']).optional() });

/** Promotional SMS to filtered Customers. Every route needs `sms.campaign`. */
@Controller('admin/sms-campaigns')
export class SmsCampaignsController {
  constructor(private readonly campaigns: SmsCampaignsService) {}

  @RequirePermission(P.SMS_CAMPAIGN) @Get() list(@ZQuery(pageQuery) q: z.infer<typeof pageQuery>) { return this.campaigns.list(q.page, q.perPage); }

  /** Count, cost and part count for a message and filter, without sending. */
  @RequirePermission(P.SMS_CAMPAIGN) @HttpCode(200) @Post('preview') preview(@ZBody(smsCampaignSchema) b: z.infer<typeof smsCampaignSchema>) { return this.campaigns.preview(b); }

  @RequirePermission(P.SMS_CAMPAIGN) @Post() send(@ZBody(smsCampaignSchema) b: z.infer<typeof smsCampaignSchema>, @Req() req: AppRequest) { return this.campaigns.send(b, req.user!.id, req.ip); }

  @RequirePermission(P.SMS_CAMPAIGN) @Get(':id') one(@Param('id') id: string) { return this.campaigns.one(id); }

  @RequirePermission(P.SMS_CAMPAIGN) @Get(':id/messages') messages(@Param('id') id: string, @ZQuery(messagesQuery) q: z.infer<typeof messagesQuery>) { return this.campaigns.messages(id, q); }
}
