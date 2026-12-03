import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { addressSchema, changePasswordSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, updateProfileSchema, type AddressInput, type SessionUserDTO } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { CART_COOKIE, cookieOptions, CurrentUser, RateLimit, RequireAuth, SESSION_COOKIE, sessionCookieOptions, WISHLIST_COOKIE, type AppRequest } from '../../common/auth.js';
import { config } from '../../config.js';
import { ZBody } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { CartService } from '../cart/cart.service.js';
import { WishlistService } from '../cart/wishlist.service.js';
import { AuthService } from './auth.service.js';

const tokenSchema = z.object({ token: z.string().min(20).max(200) });

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly carts: CartService, private readonly wishlists: WishlistService, private readonly db: PrismaService) {}

  private async startSession(userId: string, remember: boolean, req: AppRequest, res: Response) {
    const days = remember ? 30 : 1;
    const token = await this.auth.createSession(userId, days, req.ip, req.headers['user-agent']);
    // A sign-in cookie from before COOKIE_DOMAIN was set would be sent first and hide the new one.
    if (config.COOKIE_DOMAIN) res.clearCookie(SESSION_COOKIE, cookieOptions());
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(remember ? days : undefined));
    const cookies = req.cookies as Record<string, string>;
    if (cookies[CART_COOKIE]) { await this.carts.merge(cookies[CART_COOKIE], userId); res.clearCookie(CART_COOKIE, cookieOptions()); }
    if (cookies[WISHLIST_COOKIE]) { await this.wishlists.merge(cookies[WISHLIST_COOKIE], userId); res.clearCookie(WISHLIST_COOKIE, cookieOptions()); }
  }

  @RateLimit(10, 3600) @Post('auth/register')
  async register(@ZBody(registerSchema) b: z.infer<typeof registerSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const u = await this.auth.register(b);
    await this.startSession(u.id, false, req, res);
    return { id: u.id, email: u.email, name: u.name };
  }
  @RateLimit(10, 900) @HttpCode(200) @Post('auth/login')
  async login(@ZBody(loginSchema) b: z.infer<typeof loginSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const u = await this.auth.login(b.email, b.password);
    await this.startSession(u.id, b.remember ?? false, req, res);
    return { id: u.id, email: u.email, name: u.name, isStaff: u.isStaff };
  }
  @HttpCode(204) @Post('auth/logout')
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    if (req.sessionId) await this.db.session.deleteMany({ where: { id: req.sessionId } });
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
    if (config.COOKIE_DOMAIN) res.clearCookie(SESSION_COOKIE, cookieOptions());
  }
  @Get('auth/me') me(@CurrentUser() u?: SessionUserDTO) { return { user: u ?? null }; }
  @RateLimit(5, 900) @HttpCode(202) @Post('auth/forgot-password')
  async forgot(@ZBody(forgotPasswordSchema) b: { email: string }) { await this.auth.forgot(b.email); return { message: 'If an account exists, a reset link has been sent.' }; }
  @RateLimit(10, 900) @HttpCode(204) @Post('auth/reset-password')
  async reset(@ZBody(resetPasswordSchema) b: { token: string; password: string }) { await this.auth.reset(b.token, b.password); }
  @RateLimit(10, 900) @HttpCode(204) @Post('auth/verify-email')
  async verify(@ZBody(tokenSchema) b: { token: string }) { await this.auth.verifyEmail(b.token); }

  @RequireAuth() @RateLimit(10, 900) @HttpCode(204) @Post('account/password')
  async password(@ZBody(changePasswordSchema) b: { currentPassword: string; newPassword: string }, @Req() req: AppRequest) { await this.auth.changePassword(req.user!.id, req.sessionId!, b.currentPassword, b.newPassword); }
  @RequireAuth() @Patch('account/profile')
  profile(@ZBody(updateProfileSchema) b: z.infer<typeof updateProfileSchema>, @CurrentUser() u: SessionUserDTO) {
    return this.db.user.update({ where: { id: u.id }, data: b, select: { id: true, name: true, email: true, phone: true } });
  }
  @RequireAuth() @Get('account/addresses') addresses(@CurrentUser() u: SessionUserDTO) { return this.db.address.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' } }); }
  @RequireAuth() @Post('account/addresses')
  addAddress(@ZBody(addressSchema) b: AddressInput, @CurrentUser() u: SessionUserDTO) {
    return this.db.$transaction(async (tx) => {
      if (b.isDefaultShipping) await tx.address.updateMany({ where: { userId: u.id }, data: { isDefaultShipping: false } });
      if (b.isDefaultBilling) await tx.address.updateMany({ where: { userId: u.id }, data: { isDefaultBilling: false } });
      return tx.address.create({ data: { ...b, userId: u.id } });
    });
  }
  @RequireAuth() @Put('account/addresses/:id')
  async updateAddress(@Param('id') id: string, @ZBody(addressSchema) b: AddressInput, @CurrentUser() u: SessionUserDTO) {
    return this.db.$transaction(async (tx) => {
      if (b.isDefaultShipping) await tx.address.updateMany({ where: { userId: u.id }, data: { isDefaultShipping: false } });
      if (b.isDefaultBilling) await tx.address.updateMany({ where: { userId: u.id }, data: { isDefaultBilling: false } });
      const r = await tx.address.updateMany({ where: { id, userId: u.id }, data: b });
      if (!r.count) throw new NotFoundException();
      return tx.address.findUnique({ where: { id } });
    });
  }
  @RequireAuth() @HttpCode(204) @Delete('account/addresses/:id')
  async removeAddress(@Param('id') id: string, @CurrentUser() u: SessionUserDTO) {
    const r = await this.db.address.deleteMany({ where: { id, userId: u.id } });
    if (!r.count) throw new NotFoundException();
  }
}
