import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { addressSchema, changePasswordSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, updateProfileSchema, type AddressInput, type SessionUserDTO } from '@roopelle/shared';
import { otpLoginSchema, otpRequestSchema, otpResetSchema } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { CART_COOKIE, cookieOptions, CurrentUser, RateLimit, RequireAuth, SESSION_COOKIE, sessionCookieOptions, WISHLIST_COOKIE, type AppRequest } from '../../common/auth.js';
import { config } from '../../config.js';
import { ZBody } from '../../common/zod.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { CartService } from '../cart/cart.service.js';
import { WishlistService } from '../cart/wishlist.service.js';
import { AuthService } from './auth.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { OtpService } from './otp.service.js';

const tokenSchema = z.object({ token: z.string().min(20).max(200) });

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly carts: CartService, private readonly wishlists: WishlistService, private readonly db: PrismaService, private readonly otp: OtpService, private readonly customers: CustomersService, private readonly audit: AuditService) {}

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
    const u = await this.auth.login({ email: b.email, phone: b.phone }, b.password, req.ip, req.headers['user-agent']);
    await this.startSession(u.id, b.remember ?? false, req, res);
    return { id: u.id, email: u.email, name: u.name, isStaff: u.isStaff };
  }
  @RateLimit(10, 900) @HttpCode(200) @Post('auth/login-otp')
  async loginOtp(@ZBody(otpLoginSchema) b: z.infer<typeof otpLoginSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const u = await this.auth.loginByOtp(b.phone, b.code, req.ip, req.headers['user-agent']);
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
  @HttpCode(202) @Post('auth/request-otp')
  async requestOtp(@ZBody(otpRequestSchema) b: z.infer<typeof otpRequestSchema>, @Req() req: AppRequest) {
    if (b.purpose === 'PHONE_CHANGE' && req.user?.isStaff) throw new ForbiddenException('Only Customers can request a phone change code');
    // No SMS is spent on a number nobody can sign in with.
    if (b.purpose === 'LOGIN' && !(await this.auth.canSignInByPhone(b.phone))) throw new NotFoundException('No account uses this number. Check it, or register now.');
    await this.otp.request(b.phone, b.purpose, req.ip ?? 'unknown', req.user?.id);
    return { message: 'An SMS code has been sent. It expires in 5 minutes.' };
  }
  @HttpCode(204) @Post('auth/reset-password-otp')
  async resetOtp(@ZBody(otpResetSchema) b: z.infer<typeof otpResetSchema>) { await this.auth.resetByPhone(b.phone, b.code, b.password); }
  @RateLimit(5, 900) @HttpCode(202) @Post('auth/forgot-password')
  async forgot(@ZBody(forgotPasswordSchema) b: { email: string }) { await this.auth.forgot(b.email); return { message: 'If an account exists, a reset link has been sent.' }; }
  @RateLimit(10, 900) @HttpCode(204) @Post('auth/reset-password')
  async reset(@ZBody(resetPasswordSchema) b: { token: string; password: string }) { await this.auth.reset(b.token, b.password); }
  @RateLimit(10, 900) @HttpCode(204) @Post('auth/verify-email')
  async verify(@ZBody(tokenSchema) b: { token: string }) { await this.auth.verifyEmail(b.token); }

  @RequireAuth() @RateLimit(10, 900) @HttpCode(204) @Post('account/password')
  async password(@ZBody(changePasswordSchema) b: { currentPassword: string; newPassword: string }, @Req() req: AppRequest) { await this.auth.changePassword(req.user!.id, req.sessionId!, b.currentPassword, b.newPassword); }
  @RequireAuth() @Patch('account/profile')
  async profile(@ZBody(updateProfileSchema) b: z.infer<typeof updateProfileSchema>, @CurrentUser() u: SessionUserDTO, @Req() req: AppRequest) {
    if (u.isStaff && b.code !== undefined) throw new BadRequestException('Staff contact changes do not use SMS codes');
    if (b.phone !== undefined && b.phone !== u.phone) {
      if (!u.isStaff) {
        if (!b.code) throw new BadRequestException('Verify the new mobile number with an SMS code');
        await this.otp.consume(b.phone, 'PHONE_CHANGE', b.code, u.id);
      }
      await this.customers.setPhone(u.id, b.phone, u.isStaff ? null : new Date());
    }
    if (b.name !== undefined) await this.db.user.update({ where: { id: u.id }, data: { name: b.name } });
    if (u.isStaff) await this.audit.log(u.id, 'staff.profile', 'User', u.id, { name: u.name, phone: u.phone }, b, req.ip);
    return this.db.user.findUniqueOrThrow({ where: { id: u.id }, select: { id: true, name: true, email: true, phone: true } });
  }
  @RequireAuth() @Get('account/addresses') addresses(@CurrentUser() u: SessionUserDTO) { return this.db.address.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' } }); }
  @RequireAuth() @Post('account/addresses') addAddress(@ZBody(addressSchema) b: AddressInput, @CurrentUser() u: SessionUserDTO) { return this.customers.addAddress(u.id, b); }
  @RequireAuth() @Put('account/addresses/:id') updateAddress(@Param('id') id: string, @ZBody(addressSchema) b: AddressInput, @CurrentUser() u: SessionUserDTO) { return this.customers.updateAddress(u.id, id, b); }
  @RequireAuth() @HttpCode(204) @Delete('account/addresses/:id') removeAddress(@Param('id') id: string, @CurrentUser() u: SessionUserDTO) { return this.customers.removeAddress(u.id, id); }
}
