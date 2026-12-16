import { randomInt } from 'node:crypto';
import { CUSTOMER_TAG_DEFAULTS, PERMISSIONS as P } from '@roopelle/shared';
import { afterAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/generated/prisma/client.js';
import { MemorySmsDriver } from '../src/infra/sms.service.js';
import { CustomersService } from '../src/modules/customers/customers.service.js';
import { address, boot, dhakaStationId, productBody, uniq, type TestClient } from './helpers.js';

const t = await boot(); const admin = await t.admin();
const product = (await admin.post('/admin/products').send(productBody({}, { regularPrice: '1000', stockQuantity: 1000 })).expect(201)).body;
afterAll(async () => { await t.app.close(); });

const phone = () => `019${randomInt(10000000, 100000000)}`;
const letters = () => Array.from({ length: 10 }, () => String.fromCharCode(97 + randomInt(26))).join('');
const sms = t.sms.driver as MemorySmsDriver;
const otp = async (n: string, purpose: 'REGISTRATION' | 'PASSWORD_RESET' | 'PHONE_CHANGE', c = t.client()) => {
  await c.post('/auth/request-otp').set('X-Forwarded-For', `10.${randomInt(0, 256)}.${randomInt(0, 256)}.${randomInt(1, 255)}`).send({ phone: n, purpose }).expect(202);
  return /code is (\d{6})/.exec(sms.sent.findLast((m) => m.to === n)!.message)![1]!;
};
const signUp = async (c: TestClient, n: string, status = 201, body: Record<string, unknown> = {}) =>
  c.post('/auth/register').send({ name: 'Sign Up', password: 'Password1', phone: n, code: await otp(n, 'REGISTRATION'), ...body }).expect(status);
/** A guest (or the given client) checks out one product; `station` ships it to that Police station. */
const buy = async (n: string, o: { name?: string; client?: TestClient; station?: string } = {}) => {
  const c = o.client ?? t.client();
  await c.post('/cart/items').send({ variantId: product.variants[0].id, quantity: 1 }).expect(201);
  await c.put('/cart/shipping').send(o.station ? { policeStationId: o.station } : { district: 'Dhaka' }).expect(200);
  const r = (await c.post('/checkout').send({ phone: n, shippingAddress: { ...address, phone: n, fullName: o.name ?? address.fullName, policeStationId: o.station ?? await dhakaStationId(t.db) }, paymentMethod: 'cod', acceptTerms: true }).expect(201)).body;
  return t.db.order.findFirstOrThrow({ where: { number: Number(r.orderNumber.slice(3)) } });
};
type Flow = 'deliver' | 'return' | 'reject' | 'drop';
const finish = async (o: Order, flow: Flow) => {
  if (flow === 'reject') {
    await admin.post(`/admin/orders/${o.id}/reject`).send({ reason: 'Customer unreachable' }).expect(200);
    return o;
  }
  const steps = flow === 'drop' ? ['CONFIRMED'] : ['CONFIRMED', 'PACKED'];
  for (const status of steps) await admin.patch(`/admin/orders/${o.id}/status`).send({ status, notifyCustomer: false }).expect(200);
  if (flow === 'drop') await admin.post(`/admin/orders/${o.id}/cancel`).send({ reason: 'Out of stock' }).expect(200);
  else {
    await t.handOver(admin, o.id);
    await admin.post(`/admin/orders/${o.id}/outcome`).send(flow === 'deliver' ? { outcome: 'DELIVERED', cashCollected: String(o.grandTotal) } : { outcome: 'RETURNED', cashCollected: '0' }).expect(200);
  }
  return o;
};
const place = async (n: string, flow: Flow) => finish(await buy(n), flow);
const customer = async (id: string) => (await admin.get(`/admin/customers/${id}`).expect(200)).body;
const counts = (b: Record<string, unknown>) => ({ orders: b.ordersCount, delivered: b.deliveredCount, returned: b.returnedCount, rejected: b.rejectedCount, tag: b.tag, success: b.successRate, returnRate: b.returnRate });
const setting = (k: string, value: unknown) => admin.put(`/admin/settings/customers.${k}`).send({ value });
const staff = async (permissions: string[]) => {
  const role = (await admin.post('/admin/roles').send({ name: uniq('T04_').toUpperCase(), permissions }).expect(201)).body;
  const email = `${uniq('t04')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'T04 Employee', email, password: 'Password123', roles: [role.name] }).expect(201);
  const c = t.client(); await c.post('/auth/login').send({ email, password: 'Password123' }).expect(200); return c;
};

describe('Customers identified by phone', () => {
  it('numbers in any common format are one Customer, and no two Customers can share it', async () => {
    const n = phone(); const orders = [await buy(`+88${n}`), await buy(`88${n}`), await buy(n)];
    expect(orders.map((o) => [o.phone, o.userId === orders[0]!.userId && !!o.userId])).toEqual([[n, true], [n, true], [n, true]]);
    expect(await t.db.user.findMany({ where: { phone: n }, select: { phone: true, phoneKey: true, ordersCount: true } })).toEqual([{ phone: n, phoneKey: n, ordersCount: 3 }]);
    await expect(t.db.user.create({ data: { name: 'Dup', phone: n, phoneKey: n } })).rejects.toThrow(/Unique constraint/);

    const mine = phone(); const c = t.client(); await signUp(c, mine);
    await c.patch('/account/profile').send({ phone: `+88${n}`, code: await otp(n, 'PHONE_CHANGE', c) }).expect(409);
    await admin.patch(`/admin/customers/${(await t.db.user.findUniqueOrThrow({ where: { phoneKey: mine } })).id}`).send({ phone: `88${n}` }).expect(409);
    await signUp(t.client(), mine, 409); // the owner of a number with a password cannot be registered again
  });

  it('only links guest purchases after the Customer verifies their new number', async () => {
    const mine = phone(); const unrelated = phone(); const next = phone(); const c = t.client();
    const { id } = (await signUp(c, mine)).body;
    await c.patch('/account/profile').send({ name: 'New Name', phone: `+88${mine}` }).expect(200);
    await c.patch('/account/profile').send({ name: 'Not saved', phone: unrelated }).expect(400);
    expect((await c.get('/auth/me')).body.user).toMatchObject({ name: 'New Name', phone: mine });
    expect((await buy(unrelated)).userId).not.toBe(id);
    expect((await c.get('/account/orders').expect(200)).body).toEqual([]);

    await t.client().post('/auth/request-otp').send({ phone: next, purpose: 'PHONE_CHANGE' }).expect(401);
    await admin.post('/auth/request-otp').send({ phone: next, purpose: 'PHONE_CHANGE' }).expect(403);
    await c.patch('/account/profile').send({ phone: next, code: await otp(next, 'REGISTRATION') }).expect(400);
    const code = await otp(next, 'PHONE_CHANGE', c);
    expect(await t.db.smsLog.findFirstOrThrow({ where: { phone: next, purpose: 'PHONE_CHANGE' } })).toMatchObject({ message: expect.stringContaining('******') });
    const other = t.client(); await signUp(other, phone());
    await other.patch('/account/profile').send({ phone: next, code }).expect(400);
    await c.patch('/account/profile').send({ phone: next, code: '000000' }).expect(400);
    expect((await c.get('/auth/me')).body.user.phone).toBe(mine);
    const saved = await c.patch('/account/profile').send({ phone: `+88${next}`, code }).expect(200);
    expect(saved.body).toEqual({ id, name: 'New Name', email: null, phone: next });
    expect(await t.db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ phoneKey: next, phoneVerifiedAt: expect.any(Date) });
    expect((await buy(next)).userId).toBe(id);
    expect((await c.get('/account/orders').expect(200)).body).toHaveLength(1);
    await t.client().post('/auth/reset-password-otp').send({ phone: next, code: await otp(next, 'PASSWORD_RESET'), password: 'NewPassword2' }).expect(204);
  });

  it('checks the same Customer’s coupon limit after their phone changes, even on guest checkout without email', async () => {
    const code = uniq('ONE').toUpperCase();
    await admin.post('/admin/coupons').send({ code, type: 'FIXED', value: '50', usageLimitPerCustomer: 1 }).expect(201);
    const checkout = async (n: string) => {
      const c = t.client();
      await c.post('/cart/items').send({ variantId: product.variants[0].id, quantity: 1 }).expect(201);
      await c.put('/cart/shipping').send({ district: 'Dhaka' }).expect(200);
      await c.post('/cart/coupon').send({ code }).expect(200);
      return c.post('/checkout').send({ phone: n, shippingAddress: { ...address, phone: n, policeStationId: await dhakaStationId(t.db) }, paymentMethod: 'cod', acceptTerms: true });
    };
    const before = phone(); const after = phone();
    expect((await checkout(before)).status).toBe(201);
    const owner = await t.db.user.findUniqueOrThrow({ where: { phoneKey: before } });
    await admin.patch(`/admin/customers/${owner.id}`).send({ phone: after }).expect(200);
    const again = await checkout(after);
    expect([again.status, again.body.message]).toEqual([409, 'You have already used this coupon']);
    expect((await customer(owner.id)).ordersCount).toBe(1);
  });

  it('a guest order creates the Customer from the shipping name, and a known phone reuses the Customer without touching the password', async () => {
    const n = phone(); const o = await buy(n, { name: 'Rina Akter' });
    const u = await t.db.user.findUniqueOrThrow({ where: { phoneKey: n } });
    expect(o.userId).toBe(u.id);
    expect(u).toMatchObject({ name: 'Rina Akter', email: null, phone: n, passwordHash: null, isStaff: false, ordersCount: 1, tag: 'NEW' }); expect(u.lastOrderAt).not.toBeNull();

    const known = phone(); const c = t.client(); const reg = (await signUp(c, known, 201, { name: 'Known Customer', email: `${uniq('known')}@test.local` })).body;
    const hash = (await t.db.user.findUniqueOrThrow({ where: { id: reg.id } })).passwordHash;
    expect((await buy(`+88${known}`, { name: 'Someone Else' })).userId).toBe(reg.id); // a guest typing the number
    expect((await buy(known, { client: c })).userId).toBe(reg.id); // the signed-in Customer
    expect(await t.db.user.findUniqueOrThrow({ where: { id: reg.id } })).toMatchObject({ passwordHash: hash, name: 'Known Customer', ordersCount: 2 });
    expect(await t.db.user.count({ where: { phone: known } })).toBe(1);
    await t.client().post('/auth/login').send({ phone: known, password: 'Password1' }).expect(200);
  });

  it('a guest Customer sets a password through OTP and signs in with phone and password', async () => {
    const n = phone(); const o = await buy(n);
    await t.client().post('/auth/login').send({ phone: n, password: 'Password1' }).expect(401);
    await t.client().post('/auth/reset-password-otp').send({ phone: phone(), code: '123456', password: 'Password1' }).expect(400);
    await t.client().post('/auth/reset-password-otp').send({ phone: n, code: await otp(n, 'PASSWORD_RESET'), password: 'Password1' }).expect(204);
    for (const who of [n, `+88${n}`]) {
      const c = t.client(); expect((await c.post('/auth/login').send({ phone: who, password: 'Password1' }).expect(200)).body).toMatchObject({ id: o.userId, email: null, isStaff: false });
      expect((await c.get('/auth/me')).body.user).toMatchObject({ id: o.userId });
    }
    await t.client().post('/auth/login').send({ phone: n, password: 'Wrong-Password1' }).expect(401);
    const stranger = phone(); await t.client().post('/auth/login').send({ phone: stranger, password: 'Password1' }).expect(401);
    await t.client().post('/auth/login').send({ password: 'Password1' }).expect(400);
    // LoginHistory.email holds what the person typed: the normalised phone for a phone sign-in.
    const history = await t.db.loginHistory.findMany({ where: { email: { in: [n, stranger] } }, orderBy: { createdAt: 'asc' }, select: { userId: true, email: true, success: true, reason: true } });
    expect(history).toEqual([
      { userId: o.userId, email: n, success: false, reason: 'INVALID_PASSWORD' }, { userId: o.userId, email: n, success: true, reason: null }, { userId: o.userId, email: n, success: true, reason: null },
      { userId: o.userId, email: n, success: false, reason: 'INVALID_PASSWORD' }, { userId: null, email: stranger, success: false, reason: 'UNKNOWN_PHONE' },
    ]);
  });

  it('registering with the phone of a guest Customer claims it with its orders, and the email is optional', async () => {
    const n = phone(); const o = await buy(n, { name: 'Guest Name' }); const c = t.client();
    const listed = async () => (await admin.get(`/admin/customers?q=${n}`).expect(200)).body.items[0];
    expect(await listed()).toMatchObject({ id: o.userId, registered: false, successRate: null, returnRate: 0 });
    const r = (await signUp(c, n, 201, { name: 'Real Name' })).body;
    expect(r).toMatchObject({ id: o.userId, email: null, name: 'Real Name' });
    const row = await listed(); expect(row).toMatchObject({ id: r.id, email: null, registered: true }); expect(row).not.toHaveProperty('passwordHash');
    expect(await t.db.user.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ name: 'Real Name', phone: n, phoneKey: n, ordersCount: 1 });
    const u = await t.db.user.findUniqueOrThrow({ where: { id: r.id } }); expect(u.passwordHash).not.toBeNull(); expect(u.phoneVerifiedAt).not.toBeNull();
    expect((await c.get('/auth/me')).body.user).toMatchObject({ id: r.id, email: null });
    expect(await t.db.user.count({ where: { phone: n } })).toBe(1);
    await signUp(t.client(), n, 409);
    const email = `${uniq('claim')}@test.local`; const m = phone(); await buy(m);
    expect((await signUp(t.client(), m, 201, { email })).body.email).toBe(email);
  });
});

describe('Customer counts, Success rate, return rate and tags', () => {
  it('every order outcome changes the counts through the one path, and the rates and tag follow', async () => {
    const n = phone(); const o1 = await buy(n); const id = o1.userId!;
    const one = await customer(id);
    expect(counts(one)).toEqual({ orders: 1, delivered: 0, returned: 0, rejected: 0, tag: 'NEW', success: null, returnRate: 0 });
    expect(one.lastOrderAt).not.toBeNull(); expect(Number(one.totalSpent)).toBe(0);

    await finish(o1, 'deliver'); expect(counts(await customer(id))).toEqual({ orders: 1, delivered: 1, returned: 0, rejected: 0, tag: 'NEW', success: 100, returnRate: 0 });
    const o2 = await place(n, 'deliver'); const two = await customer(id);
    expect(counts(two)).toEqual({ orders: 2, delivered: 2, returned: 0, rejected: 0, tag: 'REGULAR', success: 100, returnRate: 0 });
    expect(Number(two.totalSpent)).toBe(Number(o1.grandTotal) + Number(o2.grandTotal));
    await place(n, 'return'); expect(counts(await customer(id))).toEqual({ orders: 3, delivered: 2, returned: 1, rejected: 0, tag: 'REGULAR', success: 67, returnRate: 33 });
    await place(n, 'reject'); expect(counts(await customer(id))).toEqual({ orders: 4, delivered: 2, returned: 1, rejected: 1, tag: 'REGULAR', success: 67, returnRate: 25 });
    await place(n, 'drop'); expect(counts(await customer(id))).toEqual({ orders: 5, delivered: 2, returned: 1, rejected: 1, tag: 'REGULAR', success: 67, returnRate: 20 }); // cancelled after Confirmed is neither
    await place(n, 'return'); const six = await customer(id);
    expect(counts(six)).toEqual({ orders: 6, delivered: 2, returned: 2, rejected: 1, tag: 'RISKY', success: 50, returnRate: 33 });
    expect(Number(six.totalSpent)).toBe(Number(two.totalSpent));
  });

  it('Loyal needs five delivered at 80% or better; dropping under it drops the tag; staff and missing Customers are never counted', async () => {
    const n = phone(); const tags: string[] = []; let id = '';
    for (let i = 0; i < 5; i++) { id = (await place(n, 'deliver')).userId!; tags.push((await customer(id)).tag); }
    expect(tags).toEqual(['NEW', 'REGULAR', 'REGULAR', 'REGULAR', 'LOYAL']);
    await place(n, 'return'); expect(counts(await customer(id))).toMatchObject({ delivered: 5, returned: 1, tag: 'LOYAL', success: 83 });
    await place(n, 'return'); expect(counts(await customer(id))).toMatchObject({ delivered: 5, returned: 2, tag: 'REGULAR', success: 71 });

    const svc = t.app.get(CustomersService); const direct = await t.db.user.create({ data: { name: 'Direct', phone: phone() } });
    for (const [outcome, amount] of [['PLACED'], ['DELIVERED', '250'], ['RETURNED'], ['REJECTED']] as const) await t.db.$transaction((tx) => svc.record(tx, direct.id, outcome, amount));
    expect(counts(await customer(direct.id))).toEqual({ orders: 1, delivered: 1, returned: 1, rejected: 1, tag: 'RISKY', success: 50, returnRate: 100 });
    expect(Number((await customer(direct.id)).totalSpent)).toBe(250);
    const root = await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    await t.db.$transaction(async (tx) => { await svc.record(tx, root.id, 'DELIVERED', '99'); await svc.record(tx, null, 'DELIVERED', '99'); });
    expect((await t.db.user.findUniqueOrThrow({ where: { id: root.id } })).deliveredCount).toBe(0);
  });

  it('thresholds are whole numbers in range, and changing one re-tags every Customer', async () => {
    const bad = (k: string, v: unknown) => setting(k, v).expect(400);
    await bad('loyalMin', 'five'); await bad('loyalMin', 0); await bad('regularMin', 2.5); await bad('loyalRate', 101); await bad('riskyRate', -1); await bad('riskyMinOrders', null); await bad('nonsense', 3);
    const mk = (d: number, r: number) => t.db.user.create({ data: { name: `Rate ${d}/${r}`, phone: phone(), deliveredCount: d, returnedCount: r, ordersCount: d + r } });
    const [x, y] = [await mk(5, 2), await mk(1, 1)]; const tag = async (id: string) => (await t.db.user.findUniqueOrThrow({ where: { id } })).tag;
    try {
      await setting('riskyRate', 60).expect(200);
      expect([await tag(x.id), await tag(y.id)]).toEqual(['REGULAR', 'RISKY']); // 71% is not Loyal (80%) nor Risky (<60%); 50% over two finished orders is Risky
      await setting('loyalRate', 70).expect(200); expect(await tag(x.id)).toBe('LOYAL');
      await setting('riskyRate', 75).expect(200); expect(await tag(x.id)).toBe('RISKY'); // Risky overrides Loyal
      await setting('riskyMinOrders', 8).expect(200); expect([await tag(x.id), await tag(y.id)]).toEqual(['LOYAL', 'NEW']); // too few finished orders to call anyone Risky
      await setting('riskyMinOrders', 2).expect(200); await setting('loyalRate', 80).expect(200); await setting('riskyRate', 40).expect(200);
      expect([await tag(x.id), await tag(y.id)]).toEqual(['REGULAR', 'NEW']); // y has one delivered order: not Regular, and 50% is no longer Risky
      await setting('regularMin', 6).expect(200); expect([await tag(x.id), await tag(y.id)]).toEqual(['NEW', 'NEW']);
      expect(await t.db.setting.findUniqueOrThrow({ where: { key: 'customers.regularMin' } })).toMatchObject({ value: 6 });
    } finally { for (const [k, v] of Object.entries(CUSTOMER_TAG_DEFAULTS)) await setting(k, v).expect(200); }
    expect([await tag(x.id), await tag(y.id)]).toEqual(['REGULAR', 'RISKY']);
  });
});

describe('Customers list and detail for the order team', () => {
  it('sorts filtered Customers across page boundaries by each rate, with stable ties and missing denominators last', async () => {
    const p = letters();
    const seed = [
      { id: 'a', ordersCount: 4, deliveredCount: 1, returnedCount: 1, rejectedCount: 2 },
      { id: 'b', ordersCount: 3, deliveredCount: 2, returnedCount: 1 },
      { id: 'c', ordersCount: 2, deliveredCount: 0, returnedCount: 2 },
      { id: 'd', ordersCount: 0 },
      { id: 'e', ordersCount: 2, rejectedCount: 2 },
      { id: 'f', ordersCount: 2, deliveredCount: 1, returnedCount: 1 },
    ];
    await t.db.user.createMany({ data: seed.map((u) => ({ ...u, id: p + u.id, name: p + u.id })) });
    await t.db.user.create({ data: { name: p, status: 'DISABLED', ordersCount: 1, deliveredCount: 1 } });
    const list = async (sort: string, dir: string) => {
      const ids: string[] = [];
      for (const page of [1, 2, 3]) {
        const result = (await admin.get(`/admin/customers?q=${p}&status=ACTIVE&sort=${sort}&dir=${dir}&perPage=2&page=${page}`).expect(200)).body;
        expect(result).toMatchObject({ total: 6, totalPages: 3, page });
        ids.push(...result.items.map((r: { id: string }) => r.id.slice(p.length)));
      }
      return ids.join('');
    };
    expect(await list('successRate', 'asc')).toBe('cafbde'); expect(await list('successRate', 'desc')).toBe('bafcde');
    expect(await list('returnRate', 'asc')).toBe('eabfcd'); expect(await list('returnRate', 'desc')).toBe('cfbaed');
    const rows = (await admin.get(`/admin/customers?q=${p}d`).expect(200)).body.items;
    expect(rows).toContainEqual(expect.objectContaining({ id: `${p}d`, successRate: null, returnRate: null, registered: false, policeStation: null, district: null }));
  });

  it('sorts by every count column and filters by tag, Police station, district and division', async () => {
    const p = letters();
    const seed = [
      { s: 'A', ordersCount: 5, deliveredCount: 1, returnedCount: 4, rejectedCount: 0, totalSpent: 100, lastOrderAt: new Date('2026-03-01'), tag: 'RISKY' },
      { s: 'B', ordersCount: 6, deliveredCount: 3, returnedCount: 0, rejectedCount: 2, totalSpent: 300, lastOrderAt: new Date('2026-01-01'), tag: 'REGULAR' },
      { s: 'C', ordersCount: 9, deliveredCount: 0, returnedCount: 1, rejectedCount: 3, totalSpent: 50, lastOrderAt: null, tag: 'NEW' },
      { s: 'D', ordersCount: 8, deliveredCount: 5, returnedCount: 2, rejectedCount: 1, totalSpent: 500, lastOrderAt: new Date('2026-02-01'), tag: 'LOYAL' },
    ] as const;
    const made: Record<string, string> = {};
    for (const { s, ...data } of seed) { const n = phone(); made[s] = (await t.db.user.create({ data: { name: `${p}${s}`, phone: n, phoneKey: n, ...data } })).id; }
    const names = async (q: string) => ((await admin.get(`/admin/customers?q=${p}&${q}`).expect(200)).body.items as { name: string }[]).map((i) => i.name.slice(p.length)).join('');

    for (const [sort, field] of [['orders', 'ordersCount'], ['delivered', 'deliveredCount'], ['returned', 'returnedCount'], ['rejected', 'rejectedCount'], ['totalSpent', 'totalSpent']] as const) {
      const asc = [...seed].sort((a, b) => a[field] - b[field]).map((r) => r.s).join('');
      expect([await names(`sort=${sort}&dir=asc`), await names(`sort=${sort}&dir=desc`)]).toEqual([asc, [...asc].reverse().join('')]);
    }
    expect([await names('sort=lastOrderAt&dir=asc'), await names('sort=lastOrderAt&dir=desc')]).toEqual(['BDAC', 'ADBC']); // never-ordered Customers stay last either way
    expect(await names('sort=nonsense&dir=sideways')).toHaveLength(4);
    const rates = (await admin.get(`/admin/customers?q=${p}&sort=name&dir=asc`).expect(200)).body.items.map((i: Record<string, unknown>) => [i.successRate, i.returnRate]);
    expect(rates).toEqual([[20, 80], [100, 0], [0, 11], [71, 25]]);

    const [savar, mirpur] = await t.db.policeStation.findMany({ where: { district: { name: 'Dhaka' }, name: { in: ['Savar', 'Mirpur Model'] } }, orderBy: { name: 'desc' }, include: { district: true } });
    const sylhet = await t.db.policeStation.findFirstOrThrow({ where: { district: { name: 'Sylhet' } }, include: { district: true } });
    const saved = (userId: string, s: { id: string; district: { name: string } }) => t.db.address.create({ data: { ...address, userId, district: s.district.name, policeStationId: s.id } });
    await saved(made.A!, savar!); await saved(made.B!, mirpur!); await saved(made.D!, sylhet);
    const g = await buy(phone(), { name: `${p}G`, station: mirpur!.id }); // shipped there by a guest order, never saved
    const by = (q: string) => names(`sort=name&dir=asc&${q}`);
    expect(await by(`policeStationId=${savar!.id}`)).toBe('A');
    expect(await by(`policeStationId=${mirpur!.id}`)).toBe('BG');
    expect(await by(`districtId=${savar!.districtId}`)).toBe('ABG');
    expect(await by(`divisionId=${savar!.district.divisionId}`)).toBe('ABG');
    expect([await by(`districtId=${sylhet.districtId}`), await by(`divisionId=${sylhet.district.divisionId}`), await by(`policeStationId=${sylhet.id}&districtId=${savar!.districtId}`)]).toEqual(['D', 'D', '']);
    expect([await by('tag=RISKY'), await by('tag=REGULAR'), await by('tag=LOYAL'), await by('tag=NEW'), await by('tag=nope')]).toEqual(['A', 'B', 'D', 'CG', 'ABCDG']);
    expect(await by(`tag=NEW&divisionId=${savar!.district.divisionId}`)).toBe('G');
    expect(g.userId).not.toBeNull();
    const byArea = async (id: string) => (await admin.get(`/admin/customers?q=${p}&policeStationId=${id}&sort=successRate&dir=asc`).expect(200)).body.items;
    expect(await byArea(savar!.id)).toEqual([expect.objectContaining({ id: made.A, policeStation: savar!.name, district: 'Dhaka' })]);
    await saved(g.userId!, sylhet);
    await buy(g.phone, { station: savar!.id });
    const latest = expect.objectContaining({ id: g.userId, policeStation: savar!.name, district: 'Dhaka', registered: false });
    expect(await byArea(sylhet.id)).toContainEqual(latest); // saved address
    expect(await byArea(mirpur!.id)).toContainEqual(latest); // earlier shipment
    expect(await byArea(savar!.id)).toContainEqual(latest);
    const none = (await admin.get('/admin/customers?q=admin@test.local').expect(200)).body; expect(none.total).toBe(0); // staff are not Customers
  });

  it('lists legacy shared phones without merging them, keeps their guest orders unlinked, and the survivor owns the number once the other changes', async () => {
    const n = phone(); const a = await t.db.user.create({ data: { name: 'Legacy A', phone: n } }); const b = await t.db.user.create({ data: { name: 'Legacy B', phone: n } });
    await t.db.user.create({ data: { name: 'Staff Same', phone: n, email: `${uniq('dupstaff')}@test.local`, isStaff: true } });
    const found = async () => ((await admin.get('/admin/customers/duplicates').expect(200)).body as { phone: string; customers: { id: string }[] }[]).find((d) => d.phone === n);
    expect((await found())?.customers.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    expect((await buy(n)).userId).toBeNull();
    expect(await t.db.user.findMany({ where: { phone: n, isStaff: false }, select: { ordersCount: true } })).toEqual([{ ordersCount: 0 }, { ordersCount: 0 }]);
    await admin.patch(`/admin/customers/${b.id}`).send({ phone: phone() }).expect(200);
    expect(await found()).toBeUndefined();
    expect((await t.db.user.findUniqueOrThrow({ where: { id: a.id } })).phoneKey).toBe(n);
    expect((await buy(n)).userId).toBe(a.id);
  });

  it('the order team edits a Customer name, phone and addresses, and the phone must stay unique', async () => {
    const n = phone(); const other = phone(); const o = await buy(n, { name: 'Edit Me' }); const id = o.userId!; const url = `/admin/customers/${id}`;
    const otherId = (await buy(other)).userId!;
    const savar = await t.db.policeStation.findFirstOrThrow({ where: { name: 'Savar', district: { name: 'Dhaka' } } });
    const sylhet = await t.db.policeStation.findFirstOrThrow({ where: { district: { name: 'Sylhet' } } });
    expect((await admin.patch(url).send({ name: 'Edited Name' }).expect(200)).body).toMatchObject({ name: 'Edited Name', phone: n });
    await admin.patch(url).send({ phone: other }).expect(409); await admin.patch(url).send({ phone: `+88${other}` }).expect(409);
    await admin.patch(url).send({ phone: '12345' }).expect(400); await admin.patch(url).send({}).expect(400); await admin.patch('/admin/customers/missing').send({ name: 'Nobody' }).expect(404);
    const moved = phone(); await admin.patch(url).send({ phone: `+88${moved}` }).expect(200);
    expect(await t.db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ phone: moved, phoneKey: moved, phoneVerifiedAt: null });
    expect((await buy(n)).userId).not.toBe(id); expect((await buy(moved)).userId).toBe(id); // the old number is free, the new one is theirs

    const body = { ...address, label: 'Home', policeStationId: savar.id, isDefaultShipping: true };
    const home = (await admin.post(`${url}/addresses`).send(body).expect(201)).body;
    const office = (await admin.post(`${url}/addresses`).send({ ...body, label: 'Office', line1: 'Office road' }).expect(201)).body;
    expect(await t.db.address.findMany({ where: { userId: id }, orderBy: { label: 'asc' }, select: { label: true, isDefaultShipping: true } })).toEqual([{ label: 'Home', isDefaultShipping: false }, { label: 'Office', isDefaultShipping: true }]);
    expect((await admin.put(`${url}/addresses/${home.id}`).send({ ...body, line1: 'House 9, new line' }).expect(200)).body).toMatchObject({ line1: 'House 9, new line', policeStationId: savar.id });
    await admin.put(`${url}/addresses/${home.id}`).send({ ...body, policeStationId: sylhet.id }).expect(400); // a Police station of another district
    const theirs = (await admin.post(`/admin/customers/${otherId}/addresses`).send(body).expect(201)).body;
    await admin.put(`${url}/addresses/${theirs.id}`).send(body).expect(404); await admin.delete(`${url}/addresses/${theirs.id}`).expect(404); // never through the wrong Customer
    await admin.delete(`${url}/addresses/${office.id}`).expect(204);
    const detail = await customer(id);
    expect(detail.addresses.map((a: { line1: string; policeStation: { name: string } }) => [a.line1, a.policeStation.name])).toEqual([['House 9, new line', 'Savar']]);
    expect(detail.orders.length).toBeGreaterThan(0);
    expect((await t.db.auditLog.findMany({ where: { entityType: 'User', entityId: id } })).map((l) => l.action).sort()).toEqual(['customer.address', 'customer.address', 'customer.address', 'customer.address', 'customer.update', 'customer.update']);
  });

  it('viewing needs customer.view, changing needs customer.edit, and thresholds need settings access', async () => {
    const id = (await buy(phone())).userId!; const url = `/admin/customers/${id}`;
    const viewer = await staff([P.CUSTOMER_VIEW]); const editor = await staff([P.CUSTOMER_VIEW, P.CUSTOMER_EDIT]); const nobody = await staff([P.ORDER_VIEW]);
    for (const path of ['/admin/customers', '/admin/customers/duplicates', url]) { await viewer.get(path).expect(200); await nobody.get(path).expect(403); }
    await viewer.patch(url).send({ name: 'No Change' }).expect(403); await viewer.post(`${url}/addresses`).send(address).expect(403);
    await viewer.put(`${url}/addresses/x`).send(address).expect(403); await viewer.delete(`${url}/addresses/x`).expect(403);
    await editor.put('/admin/settings/customers.loyalMin').send({ value: 6 }).expect(403);
    expect((await editor.patch(url).send({ name: 'Yes Please' }).expect(200)).body.name).toBe('Yes Please');
    await editor.post(`${url}/addresses`).send(address).expect(201);
  });
});
