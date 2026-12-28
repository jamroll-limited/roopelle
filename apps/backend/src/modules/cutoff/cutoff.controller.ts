import { Controller, Delete, Get, HttpCode, Patch, Post, Req } from '@nestjs/common';
import { cutoffOverrideSchema, cutoffUpdateSchema, PERMISSIONS as P, type CutoffOverrideInput, type CutoffUpdateInput } from '@roopelle/shared';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { CutoffService } from './cutoff.service.js';

/** The daily operations cutoff. Every Employee may read it, so the admin can show the countdown; the service lets only a Super Admin (role ADMIN) change it, whatever Permissions others hold. */
@Controller()
export class CutoffController {
  constructor(private readonly cutoff: CutoffService) {}

  @RequirePermission() @Get('admin/cutoff') status() { return this.cutoff.getStatus(); }
  @RequirePermission(P.SETTINGS_EDIT) @Patch('admin/cutoff') update(@ZBody(cutoffUpdateSchema) b: CutoffUpdateInput, @Req() req: AppRequest) { return this.cutoff.updateSettings(b, req.user!, req.ip); }
  @RequirePermission(P.SETTINGS_EDIT) @HttpCode(200) @Post('admin/cutoff/override') override(@ZBody(cutoffOverrideSchema) b: CutoffOverrideInput, @Req() req: AppRequest) { return this.cutoff.setOverride(b, req.user!, req.ip); }
  @RequirePermission(P.SETTINGS_EDIT) @Delete('admin/cutoff/override') clear(@Req() req: AppRequest) { return this.cutoff.clearOverride(req.user!, req.ip); }

  /** For the notice at checkout. Checkout itself never closes. */
  @Get('store/cutoff') store() { return this.cutoff.getPublic(); }
}
