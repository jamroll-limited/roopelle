import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import argon2 from 'argon2';
import { config } from '../../config.js';
import { escapeHtml, MailService } from '../../infra/mail.service.js';
import { hashToken, newToken } from '../../common/auth.js';
import { PrismaService } from '../../infra/prisma.service.js';

export const hashPassword = (p: string) => argon2.hash(p, { type: argon2.argon2id });
const dummyHash = hashPassword('dummy-password-for-timing');

@Injectable()
export class AuthService {
  constructor(private readonly db: PrismaService, private readonly mail: MailService) {}

  async register(d: { name: string; email: string; phone?: string; password: string }) {
    if (await this.db.user.findUnique({ where: { email: d.email } })) throw new ConflictException('An account with this email already exists');
    const user = await this.db.user.create({ data: { name: d.name, email: d.email, phone: d.phone, passwordHash: await hashPassword(d.password), profile: { create: {} } } });
    const token = await this.issueToken(user.id, 'EMAIL_VERIFY', 48);
    await this.mail.send(user.email, 'Welcome to Roopelle', `<p>Hi ${escapeHtml(user.name)},</p><p>Please <a href="${config.STOREFRONT_URL}/verify-email?token=${token}">verify your email address</a>.</p>`);
    return user;
  }

  async login(email: string, password: string) {
    const u = await this.db.user.findUnique({ where: { email } });
    const ok = await argon2.verify(u?.passwordHash ?? (await dummyHash), password);
    if (!u?.passwordHash || !ok || u.status !== 'ACTIVE') throw new UnauthorizedException('Email or password is incorrect');
    await this.db.user.update({ where: { id: u.id }, data: { lastLoginAt: new Date() } });
    return u;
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
    await this.mail.send(u.email, 'Reset your Roopelle password', `<p><a href="${config.STOREFRONT_URL}/reset-password?token=${token}">Choose a new password</a>. This link expires in 1 hour.</p>`);
  }
  async reset(token: string, password: string) {
    const userId = await this.consume(token, 'PASSWORD_RESET');
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password) } }),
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
