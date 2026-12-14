import { randomInt } from 'node:crypto';
import { PERMISSIONS as P, smsParts } from '@roopelle/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { QueueService } from '../src/infra/queue.service.js';
import { MemorySmsDriver } from '../src/infra/sms.service.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { address, boot, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
afterAll(async () => { await t.app.close(); });
const driver = t.sms.driver as MemorySmsDriver;

/** A day in 2001 that no other test touches, so the date filter isolates this file's Customers. */
const day = `2001-${String(randomInt(1, 13)).padStart(2, '0')}-${String(randomInt(1, 29)).padStart(2, '0')}`;
const start = new Date(`${day}T00:00:00+06:00`);
const at = (ms: number) => new Date(start.getTime() + ms);
const DAY = 86_400_000;
let seq = randomInt(10_000_000, 90_000_000);
const row = (name: string, o: Partial<Prisma.UserCreateManyInput> = {}) => { const phone = `018${seq++}`; return { name, phone, phoneKey: phone, tag: 'REGULAR' as const, lastOrderAt: at(DAY / 2), ...o }; };
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T32_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t32')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'T32 Employee', email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200); return c;
};
const FILTER = { tag: 'REGULAR', lastOrderFrom: day, lastOrderTo: day };
const MESSAGE = 'Eid sale: 20% off all week at Roopelle.';
const preview = async (c: TestClient, filter: object, message = MESSAGE) => (await c.post('/admin/sms-campaigns/preview').send({ message, filter }).expect(200)).body;

// 120 Customers on the day (the first and last at the very edges of it): 3 chunks of 50, 50 and 20.
const inDay = await t.db.user.createManyAndReturn({ data: Array.from({ length: 120 }, (_, i) => row(`T32 Customer ${i}`, i === 0 ? { lastOrderAt: at(0) } : i === 119 ? { lastOrderAt: at(DAY - 1000) } : {})) });
// Not selected by FILTER: the day before and after, never ordered, another tag, a staff member, no phone identity.
await t.db.user.createMany({ data: [
  row('T32 Day before', { lastOrderAt: at(-1) }), row('T32 Day after', { lastOrderAt: at(DAY) }), row('T32 Never ordered', { lastOrderAt: null }),
  row('T32 Loyal', { tag: 'LOYAL' }), row('T32 Staff', { isStaff: true }), row('T32 Legacy duplicate', { phoneKey: null }),
] });

describe('SMS campaign preview', () => {
  it('counts exactly the Customers the filter selects, with parts and cost', async () => {
    await admin.put('/admin/settings/sms.pricePerPart').send({ value: '0.35' }).expect(200);
    const gte = at(0); const lt = at(DAY);
    const expected = await t.db.user.count({ where: { isStaff: false, phoneKey: { not: null }, tag: 'REGULAR', lastOrderAt: { gte, lt } } });
    expect(expected).toBe(120);
    expect(await preview(admin, FILTER)).toMatchObject({ count: 120, optedOut: 0, recipients: 120, encoding: 'GSM', parts: 1, pricePerPart: '0.35', estimatedCost: '42.00' });
    expect((await preview(admin, { ...FILTER, tag: 'LOYAL' })).count).toBe(1);
    expect((await preview(admin, { lastOrderFrom: day, lastOrderTo: day })).count).toBe(121); // every tag: 120 REGULAR + the LOYAL one
  });

  it('prices Bangla (Unicode, 70 per part) and long GSM messages by their parts', async () => {
    expect(smsParts('a'.repeat(160)).parts).toBe(1); expect(smsParts('a'.repeat(161)).parts).toBe(2); expect(smsParts('a'.repeat(307)).parts).toBe(3);
    expect(smsParts('{'.repeat(81)).parts).toBe(2); // extension characters count twice
    expect(smsParts('অ'.repeat(70)).parts).toBe(1); expect(smsParts('অ'.repeat(71)).parts).toBe(2); expect(smsParts('অ'.repeat(135)).parts).toBe(3);
    expect(await preview(admin, FILTER, 'ঈদ উপলক্ষে সব পণ্যে ২০% ছাড়! রূপেল থেকে এখনই কিনুন, সীমিত সময়ের জন্য অফারটি চলবে।')).toMatchObject({ encoding: 'UNICODE', parts: 2, estimatedCost: '84.00' });
  });

  it('narrows by area: division, district and Police station of a saved address', async () => {
    const [savar] = await t.db.policeStation.findMany({ where: { name: 'Savar', district: { name: 'Dhaka' } }, include: { district: true } });
    const sylhet = await t.db.policeStation.findFirstOrThrow({ where: { district: { name: 'Sylhet' } }, include: { district: true } });
    const [a, b] = await t.db.user.createManyAndReturn({ data: [row('T32 Savar', { tag: 'RISKY' }), row('T32 Sylhet', { tag: 'RISKY' })] });
    for (const [u, s] of [[a!, savar!], [b!, sylhet]] as const) await t.db.address.create({ data: { ...address, userId: u.id, district: s.district.name, policeStationId: s.id } });
    const risky = { tag: 'RISKY', lastOrderFrom: day, lastOrderTo: day };
    expect((await preview(admin, risky)).count).toBe(2);
    expect((await preview(admin, { ...risky, divisionId: savar!.district.divisionId })).count).toBe(1);
    expect((await preview(admin, { ...risky, districtId: savar!.district.id })).count).toBe(1);
    expect((await preview(admin, { ...risky, policeStationId: sylhet.id })).count).toBe(1);
    expect((await preview(admin, { ...risky, divisionId: savar!.district.divisionId, policeStationId: sylhet.id })).count).toBe(0);
  });

  it('rejects an empty message, a reversed date range and a filter nobody matches', async () => {
    await admin.post('/admin/sms-campaigns/preview').send({ message: '   ', filter: FILTER }).expect(400);
    await admin.post('/admin/sms-campaigns/preview').send({ message: MESSAGE, filter: { lastOrderFrom: '2001-02-02', lastOrderTo: '2001-02-01' } }).expect(400);
    await admin.post('/admin/sms-campaigns').send({ message: MESSAGE, filter: { tag: 'NEW', lastOrderFrom: '1999-01-01', lastOrderTo: '1999-01-01' } }).expect(400);
  });
});

describe('Opt-out', () => {
  it('lets staff with customer.edit set the flag, and nobody else', async () => {
    const id = inDay[1]!.id;
    await (await staff([P.CUSTOMER_VIEW])).patch(`/admin/customers/${id}`).send({ smsOptOut: true }).expect(403);
    expect((await (await staff([P.CUSTOMER_VIEW, P.CUSTOMER_EDIT])).patch(`/admin/customers/${id}`).send({ smsOptOut: true }).expect(200)).body).toMatchObject({ id, smsOptOut: true });
    expect((await admin.get(`/admin/customers/${id}`).expect(200)).body.smsOptOut).toBe(true);
    await admin.patch(`/admin/customers/${id}`).send({ smsOptOut: 'yes' }).expect(400);
    expect(await t.db.auditLog.count({ where: { action: 'customer.update', entityId: id } })).toBe(1);
  });
});

describe('Sending a campaign', () => {
  it('queues chunks, skips opted-out numbers, survives one failing number and logs every message', async () => {
    await t.db.user.updateMany({ where: { id: { in: [inDay[2]!.id, inDay[3]!.id] } }, data: { smsOptOut: true } }); // inDay[1] opted out above: 3 in all
    const optedOut = [inDay[1]!, inDay[2]!, inDay[3]!];
    const bad = inDay[10]!.phoneKey!;
    expect(await preview(admin, FILTER)).toMatchObject({ count: 120, optedOut: 3, recipients: 117, estimatedCost: '40.95' });

    const add = vi.spyOn(t.app.get(QueueService), 'add');
    const real = driver.send.bind(driver);
    driver.send = async (to, message) => { if (to === bad) throw new Error('gateway refused'); return real(to, message); };
    let id = '';
    let chunkSizes: number[] = [];
    try {
      const sent = (await admin.post('/admin/sms-campaigns').send({ message: MESSAGE, filter: FILTER }).expect(201)).body;
      id = sent.id;
      expect(sent).toMatchObject({ status: 'SENDING', totalCount: 120, message: MESSAGE, filter: FILTER, parts: 1, pricePerPart: '0.35' });
      await vi.waitFor(async () => { expect((await t.db.smsCampaign.findUniqueOrThrow({ where: { id } })).status).toBe('COMPLETED'); }, { timeout: 30_000, interval: 100 });
      // Read before mockRestore, which clears the recorded calls.
      chunkSizes = add.mock.calls.flatMap(([name, data]) => (name === 'sms-campaign' && typeof data === 'object' && data && 'userIds' in data && Array.isArray(data.userIds) ? [data.userIds.length] : []));
    } finally { driver.send = real; add.mockRestore(); }

    expect(chunkSizes).toEqual([50, 50, 20]);
    const c = await t.db.smsCampaign.findUniqueOrThrow({ where: { id } });
    expect(c).toMatchObject({ totalCount: 120, sentCount: 116, failedCount: 1, skippedCount: 3 });
    expect(c.finishedAt).toBeTruthy();

    // Every message that was tried is in the SMS log under the campaign; the failure is recorded and the rest went out.
    const logs = await t.db.smsLog.findMany({ where: { campaignId: id } });
    expect(logs).toHaveLength(117);
    expect(logs.every((l) => l.purpose === 'CAMPAIGN' && l.message === MESSAGE)).toBe(true);
    expect(logs.filter((l) => l.result === 'SENT')).toHaveLength(116);
    expect(logs.filter((l) => l.result === 'FAILED').map((l) => l.phone)).toEqual([bad]);
    expect(driver.sent.filter((m) => m.message === MESSAGE && inDay.some((u) => u.phoneKey === m.to))).toHaveLength(116);
    for (const u of optedOut) { expect(logs.some((l) => l.phone === u.phoneKey)).toBe(false); expect(driver.sent.some((m) => m.to === u.phoneKey && m.message === MESSAGE)).toBe(false); }

    // The same rows through the admin API: the SMS log filter, the campaign detail and its messages.
    expect((await admin.get(`/admin/sms-log?campaignId=${id}&perPage=100`).expect(200)).body).toMatchObject({ total: 117 });
    expect((await admin.get(`/admin/sms-campaigns/${id}`).expect(200)).body).toMatchObject({ id, status: 'COMPLETED', sentCount: 116, failedCount: 1, skippedCount: 3, cost: '40.60' });
    expect((await admin.get(`/admin/sms-campaigns/${id}/messages?result=FAILED`).expect(200)).body).toMatchObject({ total: 1, items: [{ phone: bad, campaignId: id }] });
    expect((await admin.get('/admin/sms-campaigns').expect(200)).body.items.some((x: { id: string }) => x.id === id)).toBe(true);
    expect(await t.db.auditLog.count({ where: { action: 'sms.campaign.send', entityId: id } })).toBe(1);
  }, 60_000);

  it('still sends order and sign-in SMS to an opted-out Customer', async () => {
    const u = inDay[1]!; expect((await t.db.user.findUniqueOrThrow({ where: { id: u.id } })).smsOptOut).toBe(true);
    expect(await t.sms.send(u.phoneKey!, 'Your order RP-1001 is confirmed.', 'ORDER_PLACED')).toBe(true);
    expect(driver.sent.some((m) => m.to === u.phoneKey && m.message.startsWith('Your order RP-1001'))).toBe(true);
    expect(await t.db.smsLog.findFirst({ where: { phone: u.phoneKey!, purpose: 'ORDER_PLACED' } })).toMatchObject({ result: 'SENT', campaignId: null });
    await t.client().post('/auth/request-otp').set('X-Forwarded-For', `192.0.${randomInt(0, 256)}.${randomInt(1, 255)}`).send({ phone: u.phoneKey, purpose: 'PASSWORD_RESET' }).expect(202);
    expect(driver.sent.some((m) => m.to === u.phoneKey && /code is \d{6}/.test(m.message))).toBe(true);
  });
});

describe('Permission', () => {
  it('needs sms.campaign for every route', async () => {
    const id = (await t.db.smsCampaign.findFirstOrThrow()).id;
    for (const [c, status] of [[await staff([P.CUSTOMER_VIEW, P.CUSTOMER_EDIT, P.SMS_VIEW]), 403], [t.client(), 401]] as const) {
      await c.get('/admin/sms-campaigns').expect(status);
      await c.get(`/admin/sms-campaigns/${id}`).expect(status); await c.get(`/admin/sms-campaigns/${id}/messages`).expect(status);
      await c.post('/admin/sms-campaigns/preview').send({ message: MESSAGE, filter: FILTER }).expect(status);
      await c.post('/admin/sms-campaigns').send({ message: MESSAGE, filter: FILTER }).expect(status);
    }
    expect(await t.db.smsCampaign.count({ where: { message: MESSAGE } })).toBe(1); // only the admin's send
    const manager = await staff([P.SMS_CAMPAIGN]);
    await manager.get('/admin/sms-campaigns').expect(200); await manager.get(`/admin/sms-campaigns/${id}`).expect(200); await preview(manager, FILTER);
    await manager.get('/admin/sms-log').expect(403); // sms.campaign does not open the whole SMS log
  });
});
