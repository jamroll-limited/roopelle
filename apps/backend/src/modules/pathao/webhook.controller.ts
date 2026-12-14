import { timingSafeEqual } from 'node:crypto';
import { Body, Controller, Headers, HttpCode, Logger, Post, Res, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import { SkipOriginCheck } from '../../common/auth.js';
import { config } from '../../config.js';
import { PathaoService } from './pathao.service.js';

/** Pathao's fixed answer to its `webhook_integration` handshake (docs: research/pathao-api.md). It is a constant of Pathao's, not our secret. */
export const PATHAO_HANDSHAKE_SECRET = 'f3992ecc-59da-4cbe-a049-a13da2018d51';

const same = (a: string, b: string) => {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

/** Pathao's callbacks. Authenticated by the shared secret in `X-PATHAO-Signature`, not by a session. */
@Controller('webhooks')
export class PathaoWebhookController {
  private readonly log = new Logger('PathaoWebhook');
  constructor(private readonly pathao: PathaoService) {}

  /**
   * Always 202 for an accepted call, as Pathao asks for its handshake and does not document another code. The handshake is answered before the
   * signature check: the docs do not say it carries the signature, it does no work and only returns Pathao's own constant. Real events need
   * the right signature; a wrong or missing one is 401, and so is every event while no secret is configured.
   */
  @SkipOriginCheck() @HttpCode(202) @Post('pathao')
  async receive(@Body() b: Record<string, unknown>, @Headers('x-pathao-signature') signature: string | undefined, @Res({ passthrough: true }) res: Response) {
    const event = str(b.event) ?? '';
    if (event === 'webhook_integration') {
      res.setHeader('X-Pathao-Merchant-Webhook-Integration-Secret', PATHAO_HANDSHAKE_SECRET);
      return { ok: true };
    }
    if (!config.PATHAO_WEBHOOK_SECRET || !signature || !same(signature, config.PATHAO_WEBHOOK_SECRET)) throw new UnauthorizedException('Invalid signature');
    const consignmentId = str(b.consignment_id) ?? '';
    const updatedAt = str(b.updated_at) ?? '';
    if (!event || !consignmentId) { this.log.warn(`Ignored a Pathao event without ${event ? 'consignment_id' : 'event'}`); return { ok: true, result: 'ignored' }; }
    const result = await this.pathao.receive({
      event, consignmentId, updatedAt, reason: str(b.reason), collectedAmount: str(b.collected_amount), deliveryFee: str(b.delivery_fee), totalFee: str(b.total_fee), invoiceId: str(b.invoice_id),
    });
    return { ok: true, result };
  }
}
