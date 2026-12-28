import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { CUTOFF_DEFAULTS, CUTOFF_KEY, cutoffSettingsSchema, dhakaTimeLabel, evaluateCutoff, timeLabel, type CutoffOverrideInput, type CutoffScope, type CutoffSettings, type CutoffStatusDTO, type CutoffUpdateInput, type PublicCutoffDTO, type SessionUserDTO } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';

const isSuperAdmin = (u: SessionUserDTO | undefined) => !!u?.isStaff && u.roles.includes('ADMIN');
const NAMES: Record<CutoffScope, string> = { dispatch: 'Dispatch', packing: 'Packing', confirm: 'Confirming and rejecting orders' };
const invalid = (path: string, message: string) => new BadRequestException({ message: 'Validation failed', errors: [{ path, message }] });

/** The daily operations cutoff (`operations.cutoff` setting). The time rules are in `evaluateCutoff` of the shared package; this stores them and refuses locked work. */
@Injectable()
export class CutoffService {
  private readonly log = new Logger('Cutoff');
  constructor(private readonly db: PrismaService, private readonly redis: RedisService, private readonly audit: AuditService) {}

  /** Always from the database: a lock that staff rely on must not wait for a cache to expire. */
  async getSettings(tx: Tx = this.db): Promise<CutoffSettings> {
    const stored = (await tx.setting.findUnique({ where: { key: CUTOFF_KEY } }))?.value;
    if (stored === undefined || stored === null) return CUTOFF_DEFAULTS;
    const r = cutoffSettingsSchema.safeParse(stored);
    if (r.success) return r.data;
    this.log.error(`The ${CUTOFF_KEY} setting is not valid, so the cutoff is off: ${r.error.issues[0].message}`);
    return CUTOFF_DEFAULTS;
  }
  async getStatus(now = new Date()): Promise<CutoffStatusDTO> { return evaluateCutoff(await this.getSettings(), now); }

  /** For the storefront, where every visitor of the checkout may ask. Only the settings are cached; the time is always now. */
  async getPublic(): Promise<PublicCutoffDTO> {
    const s = evaluateCutoff(await this.redis.cached(['cutoff'], 'cutoff:settings', 60, () => this.getSettings()));
    return { enabled: s.enabled, locked: s.locked, cutoffTime: s.effectiveCutoffTime, reopenTime: s.reopenTime };
  }

  async updateSettings(input: CutoffUpdateInput, actor: SessionUserDTO, ip?: string) {
    return this.write(actor, 'cutoff.update', ip, (s) => {
      const next = { ...s, ...input };
      // An extension that is not later than the new cutoff would now shorten the day.
      if (next.override?.mode === 'EXTENDED' && next.override.extendedCutoffTime! <= next.cutoffTime) next.override = null;
      return next;
    });
  }

  /** Counts for the current Bangladesh day only. */
  async setOverride(input: CutoffOverrideInput, actor: SessionUserDTO, ip?: string) {
    return this.write(actor, 'cutoff.override', ip, (s, now) => {
      if (!s.enabled) throw new BadRequestException('Turn on the daily cutoff before changing today');
      const status = evaluateCutoff(s, now);
      if (input.mode === 'EXTENDED') {
        const time = input.extendedCutoffTime!;
        if (!s.activeDays.includes(new Date(`${status.bdDate}T00:00:00Z`).getUTCDay())) throw invalid('extendedCutoffTime', 'Today has no cutoff to extend');
        if (time <= s.cutoffTime) throw invalid('extendedCutoffTime', `Choose a time after the regular cutoff, ${timeLabel(s.cutoffTime)}`);
        if (Date.parse(`${status.bdDate}T${time}:00+06:00`) <= now.getTime()) throw invalid('extendedCutoffTime', `Choose a time after now, ${status.bdTimeLabel}`);
      }
      return { ...s, override: { date: status.bdDate, ...input, updatedByName: actor.name, updatedAt: now.toISOString() } };
    });
  }
  async clearOverride(actor: SessionUserDTO, ip?: string) { return this.write(actor, 'cutoff.override.clear', ip, (s) => ({ ...s, override: null })); }

  /** The one writer. Edits run one at a time, so a schedule change and an override made together both stay. */
  private async write(actor: SessionUserDTO, action: string, ip: string | undefined, change: (s: CutoffSettings, now: Date) => CutoffSettings) {
    if (!isSuperAdmin(actor)) throw new ForbiddenException('Only a Super Admin can change the daily cutoff');
    const now = new Date();
    const saved = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "Setting" IN SHARE ROW EXCLUSIVE MODE`;
      const before = await this.getSettings(tx);
      const r = cutoffSettingsSchema.safeParse(change(before, now));
      if (!r.success) throw new BadRequestException({ message: 'Validation failed', errors: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
      if (isDeepStrictEqual(before, r.data)) return before;
      const value = r.data as unknown as Prisma.InputJsonValue;
      await tx.setting.upsert({ where: { key: CUTOFF_KEY }, create: { key: CUTOFF_KEY, value }, update: { value } });
      await this.audit.log(actor.id, action, 'Setting', CUTOFF_KEY, before, r.data, ip, tx);
      return r.data;
    });
    await this.redis.invalidate('cutoff');
    return evaluateCutoff(saved, now);
  }

  /** Refuses with 423 while `scope` is locked. True when a Super Admin is let through the lock. */
  async check(scope: CutoffScope, user?: SessionUserDTO): Promise<boolean> {
    const s = await this.getStatus();
    if (!s.locked || !s.lockScope[scope]) return false;
    if (s.allowSuperAdminBypass && isSuperAdmin(user)) return true;
    const reopens = s.nextChangeIso ? ` until ${dhakaTimeLabel(s.nextChangeIso)} BD` : '';
    throw new HttpException({ code: 'CUTOFF_LOCKED', message: `${NAMES[scope]} is locked${reopens}. ${s.reasonText}`, cutoffTime: s.effectiveCutoffTime, reopenTime: s.reopenTime, scope }, 423);
  }
  /** `check`, with every pass through the lock written to the audit log against `orderId` or the Handover. */
  async assertAllowed(scope: CutoffScope, user?: SessionUserDTO, entity?: { type: 'Order' | 'Handover'; id: string }, ip?: string) {
    if (await this.check(scope, user)) await this.audit.log(user!.id, 'cutoff.bypass', entity?.type ?? 'Setting', entity?.id ?? CUTOFF_KEY, undefined, { scope }, ip);
  }
}
