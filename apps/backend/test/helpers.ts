import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/infra/prisma.service.js';
import { MailService } from '../src/infra/mail.service.js';

export const ORIGIN = 'http://localhost:3000';
export async function boot() {
  const app: NestExpressApplication = await createApp();
  await app.init();
  const db = app.get(PrismaService);
  const mail = app.get(MailService);
  /** Browser-like client: cookie jar + Origin header. */
  const client = () => {
    const a = request.agent(app.getHttpServer());
    const wrap = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string) => a[m](`/api/v1${p}`).set('Origin', ORIGIN);
    return { get: wrap('get'), post: wrap('post'), put: wrap('put'), patch: wrap('patch'), delete: wrap('delete') };
  };
  const admin = async () => { const c = client(); await c.post('/auth/login').send({ email: 'admin@test.local', password: 'TestAdmin123' }).expect(200); return c; };
  return { app, db, mail, client, admin, raw: () => request(app.getHttpServer()) };
}
let n = 0;
export const uniq = (p: string) => `${p}${Date.now().toString(36)}${n++}`;
export const productBody = (o: Record<string, unknown> = {}, v: Record<string, unknown> = {}) => ({ name: uniq('Product '), type: 'SIMPLE', status: 'ACTIVE', variants: [{ sku: uniq('SKU-'), regularPrice: '1000', stockQuantity: 10, ...v }], ...o });
export const address = { fullName: 'Test Buyer', phone: '01712345678', line1: 'House 1, Road 2', area: 'Mirpur', district: 'Dhaka' };
