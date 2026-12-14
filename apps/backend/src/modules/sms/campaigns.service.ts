import { Injectable, Logger, NotFoundException, BadRequestException, type OnModuleInit } from '@nestjs/common';
import { fromMinor, moneySchema, normalizeBdPhone, smsParts, toMinor, type SmsCampaignFilter } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import type { Prisma, SmsCampaign } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { SmsService } from '../../infra/sms.service.js';
import { customerAreaWhere } from '../customers/customers.service.js';

/** SmsLog.purpose of every campaign message. */
export const CAMPAIGN_PURPOSE = 'CAMPAIGN';
/** Customers per queued job. */
const CHUNK = 50;
const day = (d: string) => new Date(`${d}T00:00:00+06:00`);

/** The Customers a campaign filter selects: non-staff Users with a phone identity, opted-out ones included. */
export function campaignWhere(f: SmsCampaignFilter): Prisma.UserWhereInput {
  return {
    isStaff: false,
    phoneKey: { not: null },
    ...(f.tag ? { tag: f.tag } : {}),
    // Customers who never ordered have no last order date, so a date range leaves them out.
    ...(f.lastOrderFrom || f.lastOrderTo ? { lastOrderAt: { ...(f.lastOrderFrom ? { gte: day(f.lastOrderFrom) } : {}), ...(f.lastOrderTo ? { lt: new Date(day(f.lastOrderTo).getTime() + 86_400_000) } : {}) } } : {}),
    AND: customerAreaWhere(f),
  };
}

@Injectable()
export class SmsCampaignsService implements OnModuleInit {
  private readonly log = new Logger('SmsCampaign');
  constructor(private readonly db: PrismaService, private readonly queue: QueueService, private readonly sms: SmsService, private readonly audit: AuditService) {}

  onModuleInit() {
    this.queue.process<{ campaignId: string; userIds: string[] }>('sms-campaign', (d) => this.chunk(d.campaignId, d.userIds), 2);
  }

  /** Setting `sms.pricePerPart` (BDT per SMS part); 0 until a price is set. */
  private async price() {
    const s = await this.db.setting.findUnique({ where: { key: 'sms.pricePerPart' } });
    const p = moneySchema.safeParse(s?.value);
    return p.success ? p.data : '0.00';
  }
  private cost(parts: number, messages: number, price: string) { return fromMinor(parts * messages * toMinor(price)); }

  async preview(b: { message: string; filter: SmsCampaignFilter }) {
    const where = campaignWhere(b.filter);
    const [count, optedOut, price] = await Promise.all([this.db.user.count({ where }), this.db.user.count({ where: { ...where, smsOptOut: true } }), this.price()]);
    const p = smsParts(b.message);
    const recipients = count - optedOut;
    return { count, optedOut, recipients, encoding: p.encoding, length: p.length, parts: p.parts, pricePerPart: price, estimatedCost: this.cost(p.parts, recipients, price) };
  }

  /** Creates the campaign and queues its Customers in chunks; the worker sends them and finishes the campaign. */
  async send(b: { message: string; filter: SmsCampaignFilter }, userId: string, ip?: string) {
    const users = await this.db.user.findMany({ where: campaignWhere(b.filter), select: { id: true }, orderBy: { id: 'asc' } });
    if (!users.length) throw new BadRequestException('No customers match this filter');
    const c = await this.db.smsCampaign.create({
      data: { message: b.message, filter: b.filter as Prisma.InputJsonObject, totalCount: users.length, parts: smsParts(b.message).parts, pricePerPart: await this.price(), createdById: userId },
    });
    await this.audit.log(userId, 'sms.campaign.send', 'SmsCampaign', c.id, undefined, { filter: b.filter, totalCount: c.totalCount, parts: c.parts }, ip);
    for (let i = 0; i < users.length; i += CHUNK) await this.queue.add('sms-campaign', { campaignId: c.id, userIds: users.slice(i, i + CHUNK).map((u) => u.id) });
    return this.view(c);
  }

  /**
   * Sends one chunk. Safe to run again: a number already logged for the campaign is not sent twice, its logged result is
   * counted instead. Counters change once, at the end, so a crashed run counts nothing.
   */
  private async chunk(campaignId: string, userIds: string[]) {
    const c = await this.db.smsCampaign.findUnique({ where: { id: campaignId } });
    if (!c) return;
    const users = await this.db.user.findMany({ where: { id: { in: userIds } }, select: { phoneKey: true, smsOptOut: true } });
    // Opted out (or no longer a Customer with a phone) since the campaign was queued: skipped, never sent.
    const phones = users.flatMap((u) => (u.smsOptOut || !u.phoneKey ? [] : [u.phoneKey]));
    const logged = new Map((await this.db.smsLog.findMany({ where: { campaignId, phone: { in: phones } }, select: { phone: true, result: true } })).map((l) => [l.phone, l.result]));
    let sent = 0; let failed = 0; const skipped = userIds.length - phones.length;
    for (const phone of phones) {
      let ok = logged.get(phone) === 'SENT';
      if (!logged.has(phone)) {
        // One number failing never stops the rest.
        try { ok = await this.sms.send(phone, c.message, CAMPAIGN_PURPOSE, campaignId); } catch (e) { this.log.warn(`${campaignId} ${phone}: ${(e as Error).message}`); }
      }
      if (ok) sent++; else failed++;
    }
    const now = await this.db.smsCampaign.update({ where: { id: campaignId }, data: { sentCount: { increment: sent }, failedCount: { increment: failed }, skippedCount: { increment: skipped } } });
    if (now.sentCount + now.failedCount + now.skippedCount >= now.totalCount) await this.db.smsCampaign.updateMany({ where: { id: campaignId, status: 'SENDING' }, data: { status: 'COMPLETED', finishedAt: new Date() } });
  }

  private view(c: SmsCampaign) {
    return { ...c, pricePerPart: c.pricePerPart.toString(), cost: this.cost(c.parts, c.sentCount, c.pricePerPart.toString()) };
  }

  async list(page: number, perPage: number) {
    const [total, rows] = await this.db.$transaction([
      this.db.smsCampaign.count(),
      this.db.smsCampaign.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * perPage, take: perPage, include: { createdBy: { select: { id: true, name: true } } } }),
    ]);
    return { items: rows.map((c) => this.view(c)), total, page, perPage, totalPages: Math.ceil(total / perPage) };
  }

  async one(id: string) {
    const c = await this.db.smsCampaign.findUnique({ where: { id }, include: { createdBy: { select: { id: true, name: true } } } });
    if (!c) throw new NotFoundException();
    return this.view(c);
  }

  /** The campaign's SmsLog rows, for staff who can run campaigns but not open the whole SMS log. */
  async messages(id: string, q: { page: number; perPage: number; result?: string; q?: string }) {
    await this.one(id);
    const where: Prisma.SmsLogWhereInput = { campaignId: id, ...(q.result ? { result: q.result } : {}), ...(q.q ? { phone: { contains: normalizeBdPhone(q.q) } } : {}) };
    const [total, items] = await this.db.$transaction([
      this.db.smsLog.count({ where }),
      this.db.smsLog.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage }),
    ]);
    return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }
}
