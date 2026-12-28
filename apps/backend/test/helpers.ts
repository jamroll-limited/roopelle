import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/infra/prisma.service.js';
import { MailService } from '../src/infra/mail.service.js';
import { randomInt } from 'node:crypto';
import { MemorySmsDriver, SmsService } from '../src/infra/sms.service.js';

export const ORIGIN = 'http://localhost:3000';
type Call = (path: string) => request.Test;
/** Browser-like client: cookie jar + Origin header, one request builder per verb. */
export interface TestClient { get: Call; post: Call; put: Call; patch: Call; delete: Call }
/** A booted app with its database, mailbox and request builders. */
export interface TestApp {
  app: NestExpressApplication; db: PrismaService; mail: MailService; sms: SmsService;
  client: () => TestClient;
  /** Registers a customer through a real phone OTP; resolves to the 201 response. */
  register: (c: TestClient, data: { name: string; email: string; password: string }) => Promise<request.Response>;
  /** A client already signed in as the seeded Admin. */
  admin: () => Promise<TestClient>;
  /** Scan packed orders and have the assigned Delivery man accept the Handover. */
  handOver: (admin: TestClient, ...orderIds: string[]) => Promise<string>;
  raw: () => request.Agent;
}
export async function boot(): Promise<TestApp> {
  const app: NestExpressApplication = await createApp();
  await app.init();
  const db = app.get(PrismaService);
  const mail = app.get(MailService);
  const sms = app.get(SmsService);
  const client = (): TestClient => {
    const a = request.agent(app.getHttpServer());
    const wrap = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string) => a[m](`/api/v1${p}`).set('Origin', ORIGIN);
    return { get: wrap('get'), post: wrap('post'), put: wrap('put'), patch: wrap('patch'), delete: wrap('delete') };
  };
  const admin = async (): Promise<TestClient> => { const c = client(); await c.post('/auth/login').send({ email: 'admin@test.local', password: 'TestAdmin123' }).expect(200); return c; };
  const register = async (c: TestClient, data: { name: string; email: string; password: string }) => {
    const phone = `017${randomInt(10000000, 100000000)}`;
    await c.post('/auth/request-otp').set('X-Forwarded-For', `192.0.${randomInt(0, 256)}.${randomInt(1, 255)}`).send({ phone, purpose: 'REGISTRATION' }).expect(202);
    if (!(sms.driver instanceof MemorySmsDriver)) throw new Error('Tests require the memory SMS driver');
    const code = /code is (\d{6})/.exec(sms.driver.sent.findLast((m) => m.to === phone)!.message)![1];
    return c.post('/auth/register').send({ ...data, phone, code }).expect(201);
  };
  let rider: { client: TestClient; partnerId: string } | undefined;
  const handOver = async (admin: TestClient, ...orderIds: string[]) => {
    if (!rider) {
      const email = `${uniq('rider')}@test.local`; const password = 'Password123';
      const employeeId: string = (await admin.post('/admin/staff').send({ name: 'Test Rider', phone: '01700000000', joiningDate: '2024-01-01', email, password, roles: ['DELIVERY_MAN'] }).expect(201)).body.id;
      const partnerId: string = (await admin.post('/admin/delivery-partners').send({ kind: 'IN_HOUSE', name: uniq('Rider '), employeeId, phone: '01811111111' }).expect(201)).body.id;
      const c = client(); await c.post('/auth/login').send({ email, password }).expect(200);
      rider = { client: c, partnerId };
    }
    const deliveryDate = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
    const id: string = (await admin.post('/admin/handovers').send({ partnerId: rider.partnerId, deliveryDate }).expect(201)).body.id;
    for (const orderId of orderIds) {
      const { invoiceNumber } = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { invoiceNumber: true } });
      await admin.post(`/admin/handovers/${id}/scan`).send({ code: String(invoiceNumber) }).expect(200);
    }
    await rider.client.post(`/admin/me/handovers/${id}/accept`).send({ flagged: [] }).expect(200);
    return id;
  };
  return { app, db, mail, sms, register, client, admin, handOver, raw: () => request(app.getHttpServer()) };
}
/** Takes a saved invoice through receiving, a clean quality check and approval, so its stock is in; `payment` is what is paid while approving. Resolves to the approved Purchase. */
export const approvePurchase = async (admin: TestClient, id: string, payment: Record<string, unknown> = {}) => {
  const p = (await admin.post(`/admin/purchases/${id}/receive`).send({}).expect(200)).body as { lines: { id: string }[] };
  await admin.post(`/admin/purchases/${id}/qa`).send({ lines: p.lines.map((l) => ({ lineId: l.id, damagedQuantity: 0 })) }).expect(200);
  return (await admin.post(`/admin/purchases/${id}/approve`).send(payment).expect(200)).body;
};
/** Buys stock from a Supplier: saves the invoice and approves it. */
export const buyStock = async (admin: TestClient, { paidNow, paymentMethod, paymentReference, accountId, ...invoice }: Record<string, unknown>) =>
  approvePurchase(admin, (await admin.post('/admin/purchases').send(invoice).expect(201)).body.id, { paidNow, paymentMethod, paymentReference, accountId });
let n = 0;
export const uniq = (p: string) => `${p}${Date.now().toString(36)}${n++}`;
export const productBody = (o: Record<string, unknown> = {}, v: Record<string, unknown> = {}) => ({ name: uniq('Product '), type: 'SIMPLE', status: 'ACTIVE', variants: [{ sku: uniq('SKU-'), regularPrice: '1000', stockQuantity: 10, ...v }], ...o });
export const address = { fullName: 'Test Buyer', phone: '01712345678', line1: 'House 1, Road 2', area: 'Mirpur', district: 'Dhaka' };
/** A listed Dhaka Police station (priced by the seeded Inside Dhaka Zone): checkout needs one, so the shipping address of an order is `{ ...address, policeStationId }`. */
export const dhakaStationId = async (db: PrismaService) => (await db.policeStation.findFirstOrThrow({ where: { name: 'Mirpur Model', isActive: true, district: { name: 'Dhaka' } }, select: { id: true } })).id;
export const checkoutAddress = async (db: PrismaService) => ({ ...address, policeStationId: await dhakaStationId(db) });
