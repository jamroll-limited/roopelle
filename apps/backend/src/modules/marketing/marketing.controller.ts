import { Controller, Get, HttpCode, Post, Put, Req } from '@nestjs/common';
import {
  marketingConfigInputSchema,
  marketingTestSchema,
  marketingTrackEventSchema,
  PERMISSIONS as P,
  type MarketingConfigInput,
  type MarketingTestInput,
  type MarketingTrackEventInput,
} from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { RateLimit, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { MarketingService } from './marketing.service.js';

@Controller()
export class MarketingController {
  constructor(private readonly marketing: MarketingService, private readonly audit: AuditService) {}

  /** Public marketing IDs and feature flags for the storefront. Never exposes tokens or test event codes. */
  @Get('marketing/config')
  publicConfig() {
    return this.marketing.publicConfig();
  }

  /** Receives storefront conversion events to forward to Meta CAPI & TikTok Events API with event_id deduplication. */
  @RateLimit(240, 600)
  @HttpCode(202)
  @Post('marketing/events')
  track(@ZBody(marketingTrackEventSchema) body: MarketingTrackEventInput, @Req() req: AppRequest) {
    void this.marketing.relayBrowserEvent(req, body);
    return { accepted: true, eventId: body.eventId };
  }

  /** Admin view of all marketing & tracking settings. */
  @RequirePermission(P.SETTINGS_EDIT)
  @Get('admin/marketing')
  adminConfig() {
    return this.marketing.adminConfig();
  }

  /** Admin save of all marketing & tracking settings. */
  @RequirePermission(P.SETTINGS_EDIT)
  @Put('admin/marketing')
  async save(@ZBody(marketingConfigInputSchema) body: MarketingConfigInput, @Req() req: AppRequest) {
    const { saved, auditDiff } = await this.marketing.saveConfig(body);
    await this.audit.log(req.user!.id, 'marketing.update', 'Setting', 'marketing.config', undefined, auditDiff, req.ip);
    return saved;
  }

  /** Admin verification button: sends a real test ViewContent event to Meta CAPI and/or TikTok Events API. */
  @RequirePermission(P.SETTINGS_EDIT)
  @HttpCode(200)
  @Post('admin/marketing/test')
  test(@ZBody(marketingTestSchema) body: MarketingTestInput, @Req() req: AppRequest) {
    return this.marketing.sendTestEvents(req, body.platform);
  }
}
