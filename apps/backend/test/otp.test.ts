import { randomInt } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import argon2 from 'argon2';
import { MemorySmsDriver, MuthofunDriver } from '../src/infra/sms.service.js';
import { boot, uniq } from './helpers.js';

let t: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { t = await boot(); });
afterAll(async () => { await t.app.close(); });
afterEach(() => vi.restoreAllMocks());
const phone = () => `018${randomInt(10000000, 100000000)}`;
const ip = () => `10.${randomInt(0, 256)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
function codeFor(number: string) {
  if (!(t.sms.driver instanceof MemorySmsDriver)) throw new Error('Memory driver required');
  return /code is (\d{6})/.exec(t.sms.driver.sent.findLast((m) => m.to === number)!.message)![1]!;
}
const requestCode = (number: string, purpose = 'REGISTRATION', source = ip()) => t.client().post('/auth/request-otp').set('X-Forwarded-For', source).send({ phone: number, purpose });

it('logs every SMS once, normalises numbers, masks OTPs and never calls Muthofun', async () => {
  const live = vi.spyOn(MuthofunDriver.prototype, 'send'); const number = phone();
  await t.sms.send(`+88${number}`, 'Order received', 'ORDER_PLACED');
  await requestCode(number).expect(202);
  const rows = await t.db.smsLog.findMany({ where: { phone: number }, orderBy: { createdAt: 'asc' }, select: { purpose: true, message: true, result: true, gatewayResult: true, error: true, createdAt: true } });
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ purpose: 'ORDER_PLACED', message: 'Order received', result: 'SENT', gatewayResult: 'Accepted', error: null });
  expect(rows[1]).toMatchObject({ purpose: 'REGISTRATION', result: 'SENT' });
  expect(rows[1]!.createdAt).toBeInstanceOf(Date);
  expect(rows[1]!.message).toContain('******');
  expect(JSON.stringify(rows)).not.toContain(codeFor(number));
  expect(live).not.toHaveBeenCalled();
});

it('records gateway failures without leaking the message, swallowing non-OTP but surfacing OTP failures', async () => {
  const number = phone(); vi.spyOn(t.sms.driver, 'send').mockRejectedValue(new Error('secret code 654321 gateway echo'));
  await expect(t.sms.send(number, 'Order notification', 'ORDER_PLACED')).resolves.toBe(false);
  await requestCode(number).expect(503);
  const rows = await t.db.smsLog.findMany({ where: { phone: number }, select: { message: true, result: true, gatewayResult: true, error: true } });
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => r.result === 'FAILED' && r.error)).toBe(true);
  expect(JSON.stringify(rows)).not.toContain('654321');
  const challenge = await t.db.otpChallenge.findUniqueOrThrow({ where: { phone_purpose: { phone: number, purpose: 'REGISTRATION' } } });
  expect(challenge.usedAt).not.toBeNull();
});

it('requires phone verification before creating an account, hashes codes, rejects wrong/expired codes and replay', async () => {
  const number = phone(); const email = `${uniq('otp')}@test.local`; const c = t.client();
  const body = { name: 'OTP Customer', email, phone: `+88${number}`, password: 'Password1' };
  await c.post('/auth/register').send(body).expect(400);
  await c.post('/auth/register').send({ ...body, code: '123456' }).expect(400);
  await requestCode(number).expect(202); const code = codeFor(number);
  const saved = await t.db.otpChallenge.findUniqueOrThrow({ where: { phone_purpose: { phone: number, purpose: 'REGISTRATION' } } });
  expect(saved.codeHash).not.toContain(code); expect(await argon2.verify(saved.codeHash, code)).toBe(true);
  expect(saved.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000);
  await c.post('/auth/register').send({ ...body, code: code === '111111' ? '222222' : '111111' }).expect(400);
  expect(await t.db.user.findUnique({ where: { email } })).toBeNull();
  await t.db.otpChallenge.update({ where: { id: saved.id }, data: { expiresAt: new Date(Date.now() - 1) } });
  await c.post('/auth/register').send({ ...body, code }).expect(400);
  await requestCode(number).expect(202);
  const freshCode = codeFor(number);
  await c.post('/auth/register').send({ ...body, code: freshCode }).expect(201);
  expect(await t.db.user.findUnique({ where: { email } })).toMatchObject({ phone: number, phoneVerifiedAt: expect.any(Date) });
  await t.client().post('/auth/register').send({ ...body, email: `${uniq('replay')}@test.local`, code: freshCode }).expect(400);
});

it('caps guesses, including concurrent attempts, and separates registration from reset codes', async () => {
  const number = phone(); await requestCode(number).expect(202); const code = codeFor(number);
  await t.client().post('/auth/reset-password-otp').send({ phone: number, code, password: 'NewPassword2' }).expect(400);
  const body = { name: 'OTP Customer', email: `${uniq('attempt')}@test.local`, phone: number, password: 'Password1' };
  const wrong = code === '111111' ? '222222' : '111111';
  await Promise.all(Array.from({ length: 8 }, () => t.client().post('/auth/register').send({ ...body, code: wrong }).expect(400)));
  const saved = await t.db.otpChallenge.findUniqueOrThrow({ where: { phone_purpose: { phone: number, purpose: 'REGISTRATION' } } });
  expect(saved.attempts).toBe(5);
  await t.client().post('/auth/register').send({ ...body, code }).expect(400);
});

it('resets a Customer password once, revokes all sessions and outstanding email reset tokens', async () => {
  const c = t.client(); const email = `${uniq('resetotp')}@test.local`;
  await t.register(c, { name: 'Reset Customer', email, password: 'Password1' });
  const customer = await t.db.user.findUniqueOrThrow({ where: { email } }); const number = customer.phone!;
  const other = t.client(); await other.post('/auth/login').send({ email, password: 'Password1' }).expect(200);
  await c.post('/auth/forgot-password').send({ email }).expect(202);
  await requestCode(number, 'PASSWORD_RESET').expect(202); const code = codeFor(number);
  await t.client().post('/auth/reset-password-otp').send({ phone: number, code, password: 'NewPassword2' }).expect(204);
  expect((await c.get('/auth/me')).body.user).toBeNull(); expect((await other.get('/auth/me')).body.user).toBeNull();
  await t.client().post('/auth/login').send({ email, password: 'Password1' }).expect(401);
  await t.client().post('/auth/login').send({ email, password: 'NewPassword2' }).expect(200);
  await t.client().post('/auth/reset-password-otp').send({ phone: number, code, password: 'NewPassword3' }).expect(400);
  expect(await t.db.verificationToken.count({ where: { userId: customer.id, type: 'PASSWORD_RESET', usedAt: null } })).toBe(0);
});

it('cannot reset Employees or a Customer whose phone was edited by staff without verification', async () => {
  const admin = await t.admin(); const employeePhone = phone();
  await t.db.user.update({ where: { email: 'admin@test.local' }, data: { phone: employeePhone, phoneVerifiedAt: new Date() } });
  await requestCode(employeePhone, 'PASSWORD_RESET').expect(202);
  await t.client().post('/auth/reset-password-otp').send({ phone: employeePhone, code: codeFor(employeePhone), password: 'NewPassword2' }).expect(400);
  const c = t.client(); const email = `${uniq('edited')}@test.local`; const { body } = await t.register(c, { name: 'Edited Phone', email, password: 'Password1' });
  const editedPhone = phone(); await admin.patch(`/admin/customers/${body.id}`).send({ phone: editedPhone }).expect(200);
  await requestCode(editedPhone, 'PASSWORD_RESET').expect(202);
  await t.client().post('/auth/reset-password-otp').send({ phone: editedPhone, code: codeFor(editedPhone), password: 'NewPassword2' }).expect(400);
  await admin.get('/admin/sms-log').expect(200);
});

it('limits requests per normalised phone and per IP even with the global limiter disabled', async () => {
  const number = phone();
  for (let i = 0; i < 3; i++) await requestCode(number).expect(202);
  const refused = await requestCode(`+88${number}`, 'PASSWORD_RESET').expect(429);
  expect(refused.body.message).toContain('wait 15 minutes');
  const source = ip();
  for (let i = 0; i < 10; i++) await requestCode(phone(), 'REGISTRATION', source).expect(202);
  await requestCode(phone(), 'PASSWORD_RESET', source).expect(429);
});

it('searches the paginated SMS log by number, purpose, result and inclusive Bangladesh dates, requiring sms.view', async () => {
  const admin = await t.admin(); const number = phone();
  await t.db.smsLog.createMany({ data: [
    { phone: number, purpose: 'FILTER_TEST', message: 'one', result: 'SENT', createdAt: new Date('2026-12-12T18:00:00Z') },
    { phone: number, purpose: 'FILTER_TEST', message: 'two', result: 'SENT', createdAt: new Date('2026-12-13T17:59:59Z') },
    { phone: number, purpose: 'FILTER_TEST', message: 'outside', result: 'SENT', createdAt: new Date('2026-12-13T18:00:00Z') },
    { phone: number, purpose: 'OTHER', message: 'different purpose', result: 'SENT' },
    { phone: number, purpose: 'FILTER_TEST', message: 'failed', result: 'FAILED' },
  ] });
  const query = { q: `+88${number}`, purpose: 'FILTER_TEST', result: 'SENT', from: '2026-12-13', to: '2026-12-13', perPage: 1 };
  const first = (await admin.get('/admin/sms-log').query(query).expect(200)).body;
  expect(first).toMatchObject({ total: 2, totalPages: 2, page: 1 }); expect(first.items[0].message).toBe('two');
  const second = (await admin.get('/admin/sms-log').query({ ...query, page: 2 }).expect(200)).body;
  expect(second.items[0].message).toBe('one');
  expect((await admin.get('/admin/sms-log').query({ q: number, result: 'FAILED' }).expect(200)).body.total).toBe(1);
  await admin.get('/admin/sms-log').query({ from: '2026-12-14', to: '2026-12-13' }).expect(400);
  await t.client().get('/admin/sms-log').expect(401);
  const c = t.client(); await t.register(c, { name: 'No Permission', email: `${uniq('nocan')}@test.local`, password: 'Password1' }); await c.get('/admin/sms-log').expect(403);
  const role = await t.db.role.create({ data: { name: uniq('NOSMS') } }); const email = `${uniq('employee')}@test.local`;
  await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Employee', email, password: 'Password1', roles: [role.name] }).expect(201);
  const staff = t.client(); await staff.post('/auth/login').send({ email, password: 'Password1' }).expect(200); await staff.get('/admin/sms-log').expect(403);
});

it('signs a Customer in with a sign-in code, and spends no SMS on a number nobody can sign in with', async () => {
  const number = phone();
  const before = (t.sms.driver as MemorySmsDriver).sent.length;
  await requestCode(number, 'LOGIN').expect(404);
  expect((t.sms.driver as MemorySmsDriver).sent.length).toBe(before);

  // A guest Customer (ordered by phone, no password) owns the account once the code proves the number.
  const guest = await t.db.user.create({ data: { name: 'Guest Buyer', phone: number, phoneKey: number } });
  await requestCode(number, 'LOGIN').expect(202);
  const c = t.client();
  await c.post('/auth/login-otp').send({ phone: number, code: '000000' }).expect(400);
  await c.post('/auth/login-otp').send({ phone: `+88${number}`, code: codeFor(number) }).expect(200);
  expect((await c.get('/auth/me').expect(200)).body.user).toMatchObject({ id: guest.id, isStaff: false });
  expect((await t.db.user.findUniqueOrThrow({ where: { id: guest.id } })).phoneVerifiedAt).not.toBeNull();
  // A code works once.
  await t.client().post('/auth/login-otp').send({ phone: number, code: codeFor(number) }).expect(400);

  // A disabled Customer gets no code.
  await t.db.user.update({ where: { id: guest.id }, data: { status: 'DISABLED' } });
  await requestCode(number, 'LOGIN').expect(404);
});
