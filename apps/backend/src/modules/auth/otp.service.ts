import { BadRequestException, HttpException, Injectable, UnauthorizedException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { normalizeBdPhone } from '@roopelle/shared';
import argon2 from 'argon2';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { SmsService } from '../../infra/sms.service.js';

const labels = { REGISTRATION: 'registration', PASSWORD_RESET: 'password reset', PHONE_CHANGE: 'phone change', LOGIN: 'sign-in' };
type Purpose = keyof typeof labels;

// Changing an identity also binds the code to the account that requested it.
function challengeCode(purpose: Purpose, code: string, userId?: string) {
  if (purpose !== 'PHONE_CHANGE') return code;
  if (!userId) throw new UnauthorizedException('Please sign in');
  return `${userId}:${code}`;
}

@Injectable()
export class OtpService {
  constructor(private readonly db: PrismaService, private readonly redis: RedisService, private readonly sms: SmsService) {}

  async request(rawPhone: string, purpose: Purpose, ip: string, userId?: string) {
    const code = String(randomInt(100000, 1000000));
    const secret = challengeCode(purpose, code, userId);
    const phone = normalizeBdPhone(rawPhone);
    // Independent of the optional global HTTP limiter, across purposes and app instances.
    const [phoneHits, ipHits] = await Promise.all([this.redis.hit(`otp:phone:${phone}`, 900), this.redis.hit(`otp:ip:${ip}`, 900)]);
    if (phoneHits > 3 || ipHits > 10) throw new HttpException('Too many SMS code requests. Please wait 15 minutes and try again.', 429);
    const codeHash = await argon2.hash(secret);
    const challenge = await this.db.otpChallenge.upsert({
      where: { phone_purpose: { phone, purpose } },
      create: { phone, purpose, codeHash, expiresAt: new Date(Date.now() + 5 * 60_000) },
      update: { codeHash, expiresAt: new Date(Date.now() + 5 * 60_000), attempts: 0, usedAt: null },
    });
    try { await this.sms.send(phone, `Your Roopelle ${labels[purpose]} code is ${code}. It expires in 5 minutes.`, purpose); }
    catch (error) {
      await this.db.otpChallenge.updateMany({ where: { id: challenge.id, codeHash: challenge.codeHash }, data: { usedAt: new Date() } });
      throw error;
    }
  }

  async consume(rawPhone: string, purpose: Purpose, code: string, userId?: string) {
    const secret = challengeCode(purpose, code, userId);
    const phone = normalizeBdPhone(rawPhone);
    const challenge = await this.db.otpChallenge.findUnique({ where: { phone_purpose: { phone, purpose } } });
    const invalid = () => new BadRequestException('SMS code is incorrect, expired or has too many attempts. Request a new code.');
    if (!challenge) throw invalid();
    // Reserve each attempt atomically; even simultaneous guesses cannot exceed the cap.
    const attempt = await this.db.otpChallenge.updateMany({ where: { id: challenge.id, codeHash: challenge.codeHash, usedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } } });
    if (!attempt.count || !(await argon2.verify(challenge.codeHash, secret))) throw invalid();
    const used = await this.db.otpChallenge.updateMany({ where: { id: challenge.id, codeHash: challenge.codeHash, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (!used.count) throw invalid();
    return phone;
  }
}
