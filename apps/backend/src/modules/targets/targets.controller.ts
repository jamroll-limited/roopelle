import { Controller, Get, Param, Put, Req } from '@nestjs/common';
import { monthSchema, PERMISSIONS as P, targetProgressQuerySchema, targetSaveSchema } from '@roopelle/shared';
import type { z } from 'zod';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { fieldError } from '../purchases/purchases.service.js';
import { TargetsService } from './targets.service.js';

/** Monthly Targets. `target.manage` (Admin, Manager) sets them and sees everyone's progress; anyone with the Dashboard sees only their own split. */
@Controller('admin/targets')
export class TargetsController {
  constructor(private readonly targets: TargetsService) {}

  /** Progress for a month (the current one unless `?month=YYYY-MM`), filtered to the caller on the server. */
  @RequireAnyPermission(P.TARGET_MANAGE, P.DASHBOARD_VIEW) @Get('progress')
  progress(@ZQuery(targetProgressQuerySchema) q: z.infer<typeof targetProgressQuerySchema>, @Req() req: AppRequest) {
    return this.targets.progress(q.month ?? this.targets.today().slice(0, 7), req.user!);
  }

  /** Create or change the month's Target and replace its splits. A past month answers 409. */
  @RequirePermission(P.TARGET_MANAGE) @Put(':month')
  save(@Param('month') month: string, @ZBody(targetSaveSchema) b: z.infer<typeof targetSaveSchema>, @Req() req: AppRequest) {
    if (!monthSchema.safeParse(month).success) throw fieldError('month', 'Use a month like 2026-12');
    return this.targets.save(month, b, req.user!.id, req.ip);
  }
}
