import { applyDecorators, CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, HttpException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALL_PERMISSIONS, type Permission, type SessionUserDTO } from '@roopelle/shared';
import type { Request } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';

export const SESSION_COOKIE = 'rp_session';
export const CART_COOKIE = 'rp_cart';
export const WISHLIST_COOKIE = 'rp_wl';
export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
export const cookieOptions = (maxAgeDays?: number) => ({ httpOnly: true, secure: config.COOKIE_SECURE, sameSite: 'lax' as const, path: '/', ...(maxAgeDays ? { maxAge: maxAgeDays * 86_400_000 } : {}) });
/** The sign-in cookie may be shared by the store's subdomains (COOKIE_DOMAIN); guest cart and wishlist cookies never are. */
export const sessionCookieOptions = (maxAgeDays?: number) => ({ ...cookieOptions(maxAgeDays), ...(config.COOKIE_DOMAIN ? { domain: config.COOKIE_DOMAIN } : {}) });

export interface AppRequest extends Request { user?: SessionUserDTO; sessionId?: string }
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>().user);

const AUTH = 'auth:required';
const PERMS = 'auth:perms';
const ANY_PERMS = 'auth:any-perms';
const RATE = 'rate';
export const RequireAuth = () => SetMetadata(AUTH, true);
/** Staff + all listed permissions. */
export const RequirePermission = (...p: Permission[]) => SetMetadata(PERMS, p);
/** Staff + at least one of the listed permissions. Checked in the guard, so a caller without them gets 403 before any body validation. */
export const RequireAnyPermission = (...p: Permission[]) => applyDecorators(SetMetadata(PERMS, []), SetMetadata(ANY_PERMS, p));
export const RateLimit = (limit: number, windowSeconds: number) => SetMetadata(RATE, { limit, windowSeconds });

const IDLE_EXTEND_MS = 24 * 3600_000;

/** Global guard: Origin check → rate limit → session lookup → auth → permissions. */
@Injectable()
export class AppGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: PrismaService, private readonly redis: RedisService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const meta = <T>(k: string) => this.reflector.getAllAndOverride<T | undefined>(k, [ctx.getHandler(), ctx.getClass()]);

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !meta<boolean>('csrf:skip')) {
      const origin = req.headers.origin ?? (req.headers.referer ? safeOrigin(req.headers.referer) : undefined);
      if (!origin || !config.ALLOWED_ORIGINS.includes(origin)) throw new ForbiddenException('Origin not allowed');
    }

    const rate = meta<{ limit: number; windowSeconds: number }>(RATE);
    if (rate && config.RATE_LIMIT_ENABLED) {
      const n = await this.redis.hit(`${ctx.getClass().name}.${ctx.getHandler().name}:${req.ip}`, rate.windowSeconds);
      if (n > rate.limit) throw new HttpException('Too many requests. Please try again later.', 429);
    }

    const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    if (token) await this.loadSession(req, token);

    const perms = meta<Permission[]>(PERMS);
    if ((meta<boolean>(AUTH) || perms) && !req.user) throw new UnauthorizedException('Please sign in');
    if (perms) {
      if (!req.user!.isStaff) throw new ForbiddenException();
      if (!perms.every((p) => req.user!.permissions.includes(p))) throw new ForbiddenException('You do not have permission for this action');
      const any = meta<Permission[]>(ANY_PERMS);
      if (any && !any.some((p) => req.user!.permissions.includes(p))) throw new ForbiddenException('You do not have permission for this action');
    }
    return true;
  }

  private async loadSession(req: AppRequest, token: string) {
    const s = await this.db.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } } } },
    });
    if (!s || s.expiresAt < new Date() || s.user.status !== 'ACTIVE') return;
    req.sessionId = s.id;
    req.user = {
      id: s.user.id, email: s.user.email, name: s.user.name, phone: s.user.phone, isStaff: s.user.isStaff,
      roles: s.user.roles.map((r) => r.role.name),
      permissions: s.user.isStaff ? (s.user.roles.some((r) => r.role.name === 'ADMIN') ? ALL_PERMISSIONS : [...new Set(s.user.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.key)))]) : [],
    };
    if (Date.now() - s.lastUsedAt.getTime() > IDLE_EXTEND_MS) await this.db.session.updateMany({ where: { id: s.id }, data: { lastUsedAt: new Date() } });
  }
}
/** For server-to-server payment callbacks only: they are authenticated by provider validation instead. */
export const SkipOriginCheck = () => SetMetadata('csrf:skip', true);
function safeOrigin(u: string) {
  try { return new URL(u).origin; } catch { return undefined; }
}
