import { Controller, Get, Query, Req } from '@nestjs/common';
import { PERMISSIONS as P } from '@roopelle/shared';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ALERT_PERMISSION, DashboardService } from './dashboard.service.js';

/** The Dashboard's figures (what the Role may see, cached) and the live list behind each alert, each list behind its own area's Permission. */
@Controller('admin/dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @RequirePermission(P.DASHBOARD_VIEW) @Get('figures') figures(@Req() req: AppRequest, @Query('refresh') refresh?: string) { return this.dashboard.figures(req.user!.permissions, refresh === '1'); }

  @RequirePermission(ALERT_PERMISSION.pending) @Get('alerts/pending') pending() { return this.dashboard.alert('pending'); }
  @RequirePermission(ALERT_PERMISSION.handovers) @Get('alerts/handovers') handovers() { return this.dashboard.alert('handovers'); }
  @RequirePermission(ALERT_PERMISSION.cash) @Get('alerts/cash') cash() { return this.dashboard.alert('cash'); }
  @RequirePermission(ALERT_PERMISSION.pathao) @Get('alerts/pathao') pathao() { return this.dashboard.alert('pathao'); }
  @RequirePermission(ALERT_PERMISSION.lowStock) @Get('alerts/low-stock') lowStock() { return this.dashboard.alert('lowStock'); }
  @RequirePermission(ALERT_PERMISSION.expiry) @Get('alerts/expiry') expiry() { return this.dashboard.alert('expiry'); }
  @RequirePermission(ALERT_PERMISSION.belowCost) @Get('alerts/below-cost') belowCost() { return this.dashboard.alert('belowCost'); }
}
