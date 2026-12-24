import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { normalizeBdPhone } from '@roopelle/shared';
import argon2 from 'argon2';
import { config } from '../../config.js';
import { escapeHtml, MailService } from '../../infra/mail.service.js';
import { hashToken, newToken } from '../../common/auth.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { OtpService } from './otp.service.js';

export const hashPassword = (p: string) => argon2.hash(p, { type: argon2.argon2id });
const dummyHash = hashPassword('dummy-password-for-timing');

@Injectable()
export class AuthService {
  constructor(private readonly db: PrismaService, private readonly mail: MailService, private readonly otp: OtpService) {}

  async register(d: { name: string; email?: string; phone: string; code: string; password: string }) {
    if (d.email && (await this.db.user.findUnique({ where: { email: d.email } }))) throw new ConflictException('An account with this email already exists');
    const phone = await this.otp.consume(d.phone, 'REGISTRATION', d.code);
    const taken = new ConflictException('An account with this phone number or email already exists. Sign in or reset your password.');
    const existing = await this.db.user.findFirst({ where: { isStaff: false, OR: [{ phoneKey: phone }, { phone }] }, select: { id: true, passwordHash: true, phoneKey: true } });
    // A guest who ordered by phone already has a Customer without a password: its verified owner claims it. Anything else holding the number is a conflict.
    if (existing && (existing.passwordHash || !existing.phoneKey)) throw taken;
    // A number staff linked to a Customer as one of their other numbers belongs to that Customer.
    if (!existing && (await this.db.customerPhone.count({ where: { phoneKey: phone } }))) throw taken;
    const data = { name: d.name, email: d.email, phone, phoneKey: phone, phoneVerifiedAt: new Date(), passwordHash: await hashPassword(d.password) };
    const user = await (existing
      ? this.db.user.updateMany({ where: { id: existing.id, passwordHash: null }, data }).then(async (r) => { if (r.count !== 1) throw taken; return this.db.user.findUniqueOrThrow({ where: { id: existing.id } }); })
      : this.db.user.create({ data: { ...data, profile: { create: {} } } })
    ).catch((e: unknown) => { throw e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? taken : e; });
    if (user.email) {
      const token = await this.issueToken(user.id, 'EMAIL_VERIFY', 48);
      await this.mail.send(user.email, 'Welcome to Roopelle', `<p>Hi ${escapeHtml(user.name)},</p><p>Please <a href="${config.STOREFRONT_URL}/verify-email?token=${token}">verify your email address</a>.</p>`);
    }
    return user;
  }

  /** Customers sign in with their phone number or email; staff with email. LoginHistory.email holds whichever was typed (the normalised phone for a phone sign-in). */
  async login(who: { email?: string; phone?: string }, password: string, ip?: string, userAgent?: string) {
    const identity = who.email ?? normalizeBdPhone(who.phone ?? '');
    const u = await this.db.user.findUnique({ where: who.email ? { email: who.email } : { phoneKey: identity } });
    const ok = await argon2.verify(u?.passwordHash ?? (await dummyHash), password);
    const success = !!u?.passwordHash && ok && u.status === 'ACTIVE';
    const reason = !u ? (who.email ? 'UNKNOWN_EMAIL' : 'UNKNOWN_PHONE') : !u.passwordHash || !ok ? 'INVALID_PASSWORD' : u.status !== 'ACTIVE' ? 'DISABLED' : null;
    await this.db.loginHistory.create({ data: { userId: u?.id, email: identity, success, reason, ip, userAgent: userAgent?.slice(0, 300) } });
    if (!success || !u) throw new UnauthorizedException('Email, mobile number or password is incorrect');
    await this.db.user.update({ where: { id: u.id }, data: { lastLoginAt: new Date() } });
    return u;
  }

  /** Who may get a sign-in code: an active Customer whose main number this is (a guest Customer too, who then owns the account). */
  async canSignInByPhone(rawPhone: string) {
    return !!(await this.db.user.count({ where: { phoneKey: normalizeBdPhone(rawPhone), isStaff: false, status: 'ACTIVE' } }));
  }
  /** Sign-in with an SMS code: the code proves the phone, so the number counts as verified from now on. */
  async loginByOtp(rawPhone: string, code: string, ip?: string, userAgent?: string) {
    const phone = await this.otp.consume(rawPhone, 'LOGIN', code);
    const u = await this.db.user.findUnique({ where: { phoneKey: phone } });
    const success = !!u && !u.isStaff && u.status === 'ACTIVE';
    await this.db.loginHistory.create({ data: { userId: u?.id, email: phone, success, reason: !u ? 'UNKNOWN_PHONE' : success ? null : 'DISABLED', ip, userAgent: userAgent?.slice(0, 300) } });
    if (!success || !u) throw new UnauthorizedException('This account cannot sign in. Please contact us.');
    return this.db.user.update({ where: { id: u.id }, data: { lastLoginAt: new Date(), phoneVerifiedAt: u.phoneVerifiedAt ?? new Date() } });
  }

  async createSession(userId: string, days: number, ip?: string, userAgent?: string) {
    const token = newToken();
    await this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await this.db.session.create({ data: { userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + days * 86_400_000), ip, userAgent: userAgent?.slice(0, 300) } });
    return token;
  }

  async issueToken(userId: string, type: 'EMAIL_VERIFY' | 'PASSWORD_RESET', hours: number) {
    const token = newToken();
    await this.db.verificationToken.create({ data: { userId, type, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + hours * 3_600_000) } });
    return token;
  }

  private async consume(token: string, type: 'EMAIL_VERIFY' | 'PASSWORD_RESET') {
    const tokenHash = hashToken(token);
    const r = await this.db.verificationToken.updateMany({ where: { tokenHash, type, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (r.count !== 1) throw new BadRequestException('This link is invalid or has expired');
    return (await this.db.verificationToken.findUniqueOrThrow({ where: { tokenHash } })).userId;
  }

  async forgot(email: string) {
    const u = await this.db.user.findUnique({ where: { email } });
    if (!u || u.status !== 'ACTIVE') return; // same response either way: no account enumeration
    const token = await this.issueToken(u.id, 'PASSWORD_RESET', 1);
    await this.mail.send(email, 'Reset your Roopelle password', `<p><a href="${config.STOREFRONT_URL}/reset-password?token=${token}">Choose a new password</a>. This link expires in 1 hour.</p>`);
  }
  async reset(token: string, password: string) {
    const userId = await this.consume(token, 'PASSWORD_RESET');
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password) } }),
      this.db.session.deleteMany({ where: { userId } }),
      this.db.verificationToken.updateMany({ where: { userId, type: 'PASSWORD_RESET', usedAt: null }, data: { usedAt: new Date() } }),
    ]);
  }
  /** The verified owner of a Customer's phone sets a new password. A guest Customer (no password yet) gets one this way too. */
  async resetByPhone(phone: string, code: string, password: string) {
    const verified = await this.otp.consume(phone, 'PASSWORD_RESET', code);
    const customer = await this.db.user.findUnique({ where: { phoneKey: verified }, select: { id: true, isStaff: true, status: true, passwordHash: true, phoneVerifiedAt: true } });
    // A phone edited without verification must not reset an account that already has a password.
    if (!customer || customer.isStaff || customer.status !== 'ACTIVE' || (customer.passwordHash && !customer.phoneVerifiedAt)) throw new BadRequestException('No verified Customer account for this phone. Use email password reset.');
    const userId = customer.id;
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password), phoneVerifiedAt: new Date() } }),
      this.db.session.deleteMany({ where: { userId } }),
      this.db.verificationToken.updateMany({ where: { userId, type: 'PASSWORD_RESET', usedAt: null }, data: { usedAt: new Date() } }),
    ]);
  }
  async verifyEmail(token: string) {
    const userId = await this.consume(token, 'EMAIL_VERIFY');
    await this.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
  }
  async changePassword(userId: string, sessionId: string, current: string, next: string) {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.passwordHash || !(await argon2.verify(u.passwordHash, current))) throw new BadRequestException('Current password is incorrect');
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next) } }),
      this.db.session.deleteMany({ where: { userId, id: { not: sessionId } } }),
    ]);
  }
}
