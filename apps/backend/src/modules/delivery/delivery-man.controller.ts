import { Controller, Get, HttpCode, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { deliveryOutcomeSchema, fromMinor, handoverAcceptSchema, missingGoodsSchema, outcomeChangeSchema, PERMISSIONS as P, type DeliveryManLedgerDTO, type DeliveryManPageDTO, type PartnerRefDTO } from '@roopelle/shared';
import { z } from 'zod';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { pageQuery, type PageQuery } from '../admin/admin-catalog.controller.js';
import { HandoversService } from './handovers.service.js';
import { MissingGoodsService } from './missing-goods.service.js';
import { OutcomesService } from './outcomes.service.js';
import { PartnerLedgerService } from './partner-ledger.service.js';

const partnerRef = { id: true, name: true, kind: true } as const;
const emptyPage = (partner: PartnerRefDTO | null, q: PageQuery): DeliveryManPageDTO<never> => ({ items: [], total: 0, page: q.page, perPage: q.perPage, totalPages: 0, partner });
const emptyLedger = (): DeliveryManLedgerDTO => ({ partner: null, balance: fromMinor(0), lines: [] });

/**
 * The Delivery man pages and the delivery outcome. `me/*` is always the signed-in Delivery man's own records, found through his Delivery partner;
 * `delivery-men/:partnerId/*` is another Delivery man's records and needs the office permission, so a Delivery man gets 403 there.
 * Handovers (16), Orders in delivery with their outcome (18), Missing goods (19) and the Partner ledger (20) are all real; the ledger lines come from `PartnerLedgerService`.
 */
@Controller('admin')
export class DeliveryManController {
  constructor(private readonly db: PrismaService, private readonly handovers: HandoversService, private readonly outcomes: OutcomesService, private readonly missing: MissingGoodsService, private readonly ledgers: PartnerLedgerService) {}

  private own(req: AppRequest) { return this.db.deliveryPartner.findUnique({ where: { employeeId: req.user!.id }, select: partnerRef }); }
  private async partner(partnerId: string) {
    const p = await this.db.deliveryPartner.findUnique({ where: { id: partnerId }, select: partnerRef });
    if (!p) throw new NotFoundException();
    return p;
  }

  /** His Handovers not accepted yet (`?status=ACCEPTED` or `all` for the rest), each with its parcels so the phone can accept or flag from the list. */
  @RequirePermission(P.HANDOVER_ACCEPT) @Get('me/handovers') async myHandovers(@ZQuery(pageQuery) q: PageQuery, @Req() req: AppRequest) {
    const partner = await this.own(req);
    return partner ? { ...(await this.handovers.list({ ...q, partnerId: partner.id }, true)), partner } : emptyPage(null, q);
  }
  @RequirePermission(P.HANDOVER_ACCEPT) @Get('me/handovers/:id') myHandover(@Param('id') id: string, @Req() req: AppRequest) { return this.handovers.getOwn(req.user!.id, id); }
  /** He accepts everything except the parcels listed as not received; another Delivery man's Handover is a 404. */
  @RequirePermission(P.HANDOVER_ACCEPT) @HttpCode(200) @Post('me/handovers/:id/accept')
  accept(@Param('id') id: string, @ZBody(handoverAcceptSchema) b: z.infer<typeof handoverAcceptSchema>, @Req() req: AppRequest) { return this.handovers.accept(req.user!.id, id, b.flagged, req.ip); }
  /** His Handed-over orders still to report (`?status=all` adds the finished ones), each with its lines so the phone can report from the list. */
  @RequirePermission(P.DELIVERY_OWN) @Get('me/orders') async myOrders(@ZQuery(pageQuery) q: PageQuery, @Req() req: AppRequest) {
    const partner = await this.own(req);
    return partner ? { ...(await this.outcomes.list(partner.id, q)), partner } : emptyPage(null, q);
  }
  /** Delivered, Partial delivery (kept quantity per line) or Returned, with the cash taken. Final; another Delivery man's order is a 404. */
  @RequirePermission(P.DELIVERY_OWN) @HttpCode(200) @Post('me/orders/:id/outcome')
  myOutcome(@Param('id') id: string, @ZBody(deliveryOutcomeSchema) b: z.infer<typeof deliveryOutcomeSchema>, @Req() req: AppRequest) { return this.outcomes.recordOwn(req.user!.id, id, b, req.ip); }
  /** His own Partner ledger: what he holds (outcome cash, Missing goods) less the Cash receipts Accounts took, oldest first with the running balance. */
  @RequirePermission(P.LEDGER_OWN) @Get('me/ledger') async myLedger(@Req() req: AppRequest) { const partner = await this.own(req); return partner ? this.ledgers.ledger(partner) : emptyLedger(); }

  @RequirePermission(P.HANDOVER_MANAGE) @Get('delivery-men/:partnerId/handovers') async partnerHandovers(@Param('partnerId') id: string, @ZQuery(pageQuery) q: PageQuery) { const partner = await this.partner(id); return { ...(await this.handovers.list({ ...q, partnerId: id }, false)), partner }; }
  @RequirePermission(P.DELIVERY_VIEW) @Get('delivery-men/:partnerId/orders') async orders(@Param('partnerId') id: string, @ZQuery(pageQuery) q: PageQuery) { const partner = await this.partner(id); return { ...(await this.outcomes.list(id, q)), partner }; }
  @RequirePermission(P.LEDGER_VIEW) @Get('delivery-men/:partnerId/ledger') async ledger(@Param('partnerId') id: string) { return this.ledgers.ledger(await this.partner(id)); }

  /** An Admin (`delivery.update`) reports the outcome of any Handed-over order. */
  @RequirePermission(P.DELIVERY_UPDATE) @HttpCode(200) @Post('orders/:id/outcome')
  outcome(@Param('id') id: string, @ZBody(deliveryOutcomeSchema) b: z.infer<typeof deliveryOutcomeSchema>, @Req() req: AppRequest) { return this.outcomes.recordAny(id, b, req.user!.id, req.ip); }
  /** A Manager corrects an outcome already set; the note is required. */
  @RequirePermission(P.ORDER_OUTCOME_CHANGE) @HttpCode(200) @Post('orders/:id/outcome/change')
  changeOutcome(@Param('id') id: string, @ZBody(outcomeChangeSchema) b: z.infer<typeof outcomeChangeSchema>, @Req() req: AppRequest) { return this.outcomes.change(id, b, b.note, req.user!.id, req.ip); }

  /** Refused lines of an order and the Missing goods recorded for them. */
  @RequirePermission(P.ORDER_VIEW) @Get('orders/:id/missing-goods') refused(@Param('id') id: string) { return this.missing.get(id); }
  /** Store records refused goods that were not brought back: Lost stock on the original Batch and the sale-price value against the Delivery man. */
  @RequirePermission(P.RETURN_CHECK) @HttpCode(200) @Post('orders/:id/missing-goods')
  recordMissing(@Param('id') id: string, @ZBody(missingGoodsSchema) b: z.infer<typeof missingGoodsSchema>, @Req() req: AppRequest) { return this.missing.record(id, b, req.user!.id, req.ip); }
}
