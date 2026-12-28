import { RequestMethod } from '@nestjs/common';
import { DiscoveryService, ModulesContainer, Reflector } from '@nestjs/core';
import { DEFAULT_ROLES } from '@roopelle/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, uniq, type TestApp, type TestClient } from './helpers.js';

interface PartnerRow { id: string; kind: string; name: string; phone: string | null; courierCode: string | null; isActive: boolean; employee: { id: string; name: string; email: string; status: string } | null; zones: number; stations: number }
interface ZoneRow { id: string; name: string; charge: string; freeOverAmount: string | null; estimatedDays: string | null; codAllowed: boolean; isFallback: boolean; deliveryPartnerId: string | null; deliveryPartner: { id: string; name: string; isActive: boolean } | null }
interface StationRow { id: string; deliveryPartnerId: string | null; assignedPartner: { partner: { id: string }; source: string } | null }

const password = 'Password123';
let t: TestApp; let admin: TestClient;
beforeAll(async () => { t = await boot(); admin = await t.admin(); });
afterAll(async () => {
  // Hand the seed back as found: no Zone or Police station keeps a test partner, and only the seeded Pathao partner remains.
  await t.db.zone.deleteMany({ where: { name: { startsWith: 'DP ' } } });
  await t.db.zone.updateMany({ where: { deliveryPartnerId: { not: null } }, data: { deliveryPartnerId: null } });
  await t.db.policeStation.updateMany({ where: { deliveryPartnerId: { not: null } }, data: { deliveryPartnerId: null } });
  await t.db.deliveryPartner.deleteMany({ where: { name: { startsWith: 'DP ' } } });
  await t.app.close();
});

const employee = async (roles: string[], status?: 'DISABLED') => {
  const email = `${uniq('dp')}@test.local`;
  const u = (await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Test Delivery Man', email, password, roles }).expect(201)).body;
  if (status) await admin.put(`/admin/staff/${u.id}`).send({ roles, status }).expect(200);
  return { id: u.id as string, email };
};
const login = async (email: string) => { const c = t.client(); await c.post('/auth/login').send({ email, password }).expect(200); return c; };
const partner = async (body: object): Promise<PartnerRow> => (await admin.post('/admin/delivery-partners').send(body).expect(201)).body;
const partners = async (): Promise<PartnerRow[]> => (await admin.get('/admin/delivery-partners').expect(200)).body;
const deliveryMan = async () => { const u = await employee(['DELIVERY_MAN']); return { u, p: await partner({ kind: 'IN_HOUSE', name: uniq('DP '), employeeId: u.id }) }; };
const courier = () => partner({ kind: 'COURIER', name: uniq('DP '), courierCode: uniq('DP') });
const setPartner = (p: PartnerRow, isActive: boolean) => admin.put(`/admin/delivery-partners/${p.id}`).send({ name: p.name, phone: p.phone, courierCode: p.courierCode, isActive });

const zone = async (o: Record<string, unknown> = {}): Promise<ZoneRow> => (await admin.post('/admin/zones').send({ name: uniq('DP '), charge: '95', ...o }).expect(201)).body;
const zones = async (): Promise<ZoneRow[]> => (await admin.get('/admin/zones').expect(200)).body;
const putZone = (z: ZoneRow, o: Record<string, unknown> = {}) => admin.put(`/admin/zones/${z.id}`).send({ name: z.name, charge: z.charge, ...o });
const assign = (z: ZoneRow, stationIds: string[]) => admin.post(`/admin/zones/${z.id}/stations`).send({ stationIds }).expect(201);
const stationsIn = async (district: string, atLeast: number) => {
  const rows = await t.db.policeStation.findMany({ where: { district: { name: district }, zoneId: null }, orderBy: { name: 'asc' } });
  expect(rows.length).toBeGreaterThanOrEqual(atLeast);
  return rows;
};
const patchStation = (id: string, body: object) => admin.patch(`/admin/locations/stations/${id}`).send(body);
const listed = async (districtId: string): Promise<StationRow[]> => (await admin.get(`/admin/locations/stations?districtId=${districtId}&perPage=200`).expect(200)).body.items;
const who = async (stationId: string) => (await admin.get(`/admin/delivery-partners/for-station/${stationId}`).expect(200)).body.assignment;
const via = (p: PartnerRow, source: string) => ({ partner: { id: p.id, name: p.name, kind: p.kind }, source });
const auditOf = async (id: string) => (await t.db.auditLog.findMany({ where: { entityType: 'DeliveryPartner', entityId: id } })).map((l) => l.action).sort();

describe('Delivery partners', () => {
  it('an Admin sets up in-house and courier partners; an in-house partner must be an active Employee who holds the Delivery man Role', async () => {
    const [man, clerk, gone] = [await employee(['DELIVERY_MAN']), await employee(['STORE']), await employee(['DELIVERY_MAN'], 'DISABLED')];
    const pickable = ((await admin.get('/admin/delivery-partners/employees').expect(200)).body as { id: string }[]).map((e) => e.id);
    expect(pickable).toContain(man.id); expect(pickable).not.toContain(clerk.id); expect(pickable).not.toContain(gone.id);

    const name = uniq('DP ');
    const inHouse = await partner({ kind: 'IN_HOUSE', name, phone: '+8801712345678', employeeId: man.id });
    expect(inHouse).toMatchObject({ kind: 'IN_HOUSE', name, phone: '01712345678', courierCode: null, isActive: true, zones: 0, stations: 0, employee: { id: man.id, email: man.email, status: 'ACTIVE' } });
    expect(((await admin.get('/admin/delivery-partners/employees').expect(200)).body as { id: string }[]).map((e) => e.id)).not.toContain(man.id);

    const post = (b: object) => admin.post('/admin/delivery-partners').send(b);
    await post({ kind: 'IN_HOUSE', name: uniq('DP '), employeeId: clerk.id }).expect(400);
    await post({ kind: 'IN_HOUSE', name: uniq('DP '), employeeId: gone.id }).expect(400);
    await post({ kind: 'IN_HOUSE', name: uniq('DP '), employeeId: 'missing' }).expect(400);
    await post({ kind: 'IN_HOUSE', name: uniq('DP ') }).expect(400);
    await post({ kind: 'IN_HOUSE', name: uniq('DP '), employeeId: man.id, courierCode: 'X' }).expect(400);
    await post({ kind: 'IN_HOUSE', name: uniq('DP '), employeeId: man.id }).expect(409);
    await post({ kind: 'COURIER', name: uniq('DP '), employeeId: man.id }).expect(400);
    await post({ kind: 'COURIER', name: '' }).expect(400);

    const code = uniq('dp-');
    const steadfast = await partner({ kind: 'COURIER', name: uniq('DP '), phone: '01812345678', courierCode: code });
    expect(steadfast).toMatchObject({ kind: 'COURIER', courierCode: code.toUpperCase(), employee: null, isActive: true });
    await post({ kind: 'COURIER', name: uniq('DP '), courierCode: code }).expect(409);
    expect((await partners()).find((p) => p.courierCode === 'PATHAO')).toMatchObject({ kind: 'COURIER', name: 'Pathao', isActive: true });

    const put = (id: string, b: object) => admin.put(`/admin/delivery-partners/${id}`).send(b);
    expect((await put(inHouse.id, { name: `${name} renamed`, phone: '01912345678', isActive: true }).expect(200)).body).toMatchObject({ id: inHouse.id, name: `${name} renamed`, phone: '01912345678', kind: 'IN_HOUSE', employee: { id: man.id } });
    expect((await put(steadfast.id, { name: steadfast.name, courierCode: 'dp-other-1' }).expect(200)).body).toMatchObject({ courierCode: 'DP-OTHER-1', phone: null });
    await put(inHouse.id, { name, courierCode: 'X' }).expect(400); await put('missing', { name: 'x' }).expect(404); await put(inHouse.id, { name: '' }).expect(400);
    expect(await auditOf(inHouse.id)).toEqual(['partner.create', 'partner.update']);
  });

  it('a Zone’s default Delivery partner applies to its Police stations, a station override wins, and the lookup answers for any station', async () => {
    const [s1, s2, s3, s4] = await stationsIn('Gopalganj', 4); const { p: a } = await deliveryMan(); const { p: b } = await deliveryMan();
    const z = await zone({ deliveryPartnerId: a.id });
    expect(z).toMatchObject({ deliveryPartnerId: a.id, deliveryPartner: { id: a.id, name: a.name, isActive: true } });
    await assign(z, [s1.id, s2.id]);
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(a, 'zone'), via(a, 'zone')]);

    await patchStation(s1.id, { deliveryPartnerId: b.id }).expect(200);
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(b, 'station'), via(a, 'zone')]);
    const rows = await listed(s1.districtId);
    expect(rows.find((s) => s.id === s1.id)).toMatchObject({ deliveryPartnerId: b.id, assignedPartner: via(b, 'station') });
    expect(rows.find((s) => s.id === s2.id)).toMatchObject({ deliveryPartnerId: null, assignedPartner: via(a, 'zone') });
    expect(rows.find((s) => s.id === s4.id)).toMatchObject({ deliveryPartnerId: null, assignedPartner: null });

    await patchStation(s3.id, { deliveryPartnerId: b.id }).expect(200); expect(await who(s3.id)).toEqual(via(b, 'station')); // a station without a Zone can still have an override
    expect(await who(s4.id)).toBeNull();
    const fallback = (await zones()).find((x) => x.isFallback)!; expect(fallback.deliveryPartnerId).toBeNull();
    await putZone(fallback, { isFallback: true, freeOverAmount: fallback.freeOverAmount, estimatedDays: fallback.estimatedDays, codAllowed: fallback.codAllowed, deliveryPartnerId: a.id }).expect(200);
    expect([await who(s4.id), await who(s3.id)]).toEqual([via(a, 'fallback'), via(b, 'station')]);
    await putZone(fallback, { isFallback: true, freeOverAmount: fallback.freeOverAmount, estimatedDays: fallback.estimatedDays, codAllowed: fallback.codAllowed, deliveryPartnerId: null }).expect(200);
    expect(await who(s4.id)).toBeNull();

    await patchStation(s1.id, { deliveryPartnerId: null }).expect(200); expect(await who(s1.id)).toEqual(via(a, 'zone'));
    expect((await putZone(z, { name: `${z.name} renamed` }).expect(200)).body).toMatchObject({ deliveryPartnerId: a.id }); // not mentioning the partner keeps it
    expect((await putZone(z, { deliveryPartnerId: b.id }).expect(200)).body).toMatchObject({ deliveryPartnerId: b.id, deliveryPartner: { id: b.id } });
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(b, 'zone'), via(b, 'zone')]);
    expect((await putZone(z, { deliveryPartnerId: null }).expect(200)).body).toMatchObject({ deliveryPartnerId: null, deliveryPartner: null });
    expect([await who(s1.id), await who(s2.id)]).toEqual([null, null]);

    await admin.get('/admin/delivery-partners/for-station/missing').expect(404);
    await patchStation(s2.id, { deliveryPartnerId: 'missing' }).expect(400); await admin.post('/admin/zones').send({ name: uniq('DP '), charge: '95', deliveryPartnerId: 'missing' }).expect(400);
    expect((await partners()).find((p) => p.id === b.id)).toMatchObject({ zones: 0, stations: 1 }); // only s3 still names b
  });

  it('a deactivated partner keeps its history and its links, and drops out of every lookup and new assignment; a partner whose Employee lost the Role does too', async () => {
    const [s1, s2, s3] = await stationsIn('Meherpur', 3); const { u, p: a } = await deliveryMan(); const b = await courier();
    const [za, zb] = [await zone({ deliveryPartnerId: a.id }), await zone({ deliveryPartnerId: b.id })];
    await assign(za, [s2.id]); await assign(zb, [s1.id]); await patchStation(s1.id, { deliveryPartnerId: a.id }).expect(200);
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(a, 'station'), via(a, 'zone')]);
    const c = await login(u.email);

    expect((await setPartner(a, false).expect(200)).body).toMatchObject({ id: a.id, isActive: false, zones: 1, stations: 1, employee: { id: u.id } });
    expect(await t.db.zone.findUniqueOrThrow({ where: { id: za.id } })).toMatchObject({ deliveryPartnerId: a.id });
    expect(await t.db.policeStation.findUniqueOrThrow({ where: { id: s1.id } })).toMatchObject({ deliveryPartnerId: a.id });
    expect((await partners()).find((p) => p.id === a.id)).toMatchObject({ isActive: false, zones: 1, stations: 1 });
    expect((await zones()).find((x) => x.id === za.id)).toMatchObject({ deliveryPartnerId: a.id, deliveryPartner: { id: a.id, isActive: false } });
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(b, 'zone'), null]); // the override falls back to its Zone, the default leaves the station unassigned
    expect(((await admin.get('/admin/delivery-partners/employees').expect(200)).body as { id: string }[]).map((e) => e.id)).not.toContain(u.id);

    await patchStation(s3.id, { deliveryPartnerId: a.id }).expect(400); await putZone(zb, { deliveryPartnerId: a.id }).expect(400);
    await admin.post('/admin/zones').send({ name: uniq('DP '), charge: '95', deliveryPartnerId: a.id }).expect(400);
    await patchStation(s1.id, { deliveryPartnerId: a.id }).expect(200); await putZone(za, { name: `${za.name} renamed`, deliveryPartnerId: a.id }).expect(200); // keeping what is already set is fine
    expect((await c.get('/admin/me/orders').expect(200)).body.partner).toMatchObject({ id: a.id }); // his own pages still know him

    await admin.put(`/admin/staff/${u.id}`).send({ roles: ['STORE'] }).expect(200);
    await setPartner(a, true).expect(400); expect((await partners()).find((p) => p.id === a.id)!.isActive).toBe(false);
    await admin.put(`/admin/staff/${u.id}`).send({ roles: ['DELIVERY_MAN'] }).expect(200);
    expect((await setPartner(a, true).expect(200)).body).toMatchObject({ isActive: true });
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(a, 'station'), via(a, 'zone')]);
    await admin.put(`/admin/staff/${u.id}`).send({ roles: ['STORE'] }).expect(200);
    expect([await who(s1.id), await who(s2.id)]).toEqual([via(b, 'zone'), null]); // still switched on, but no longer a Delivery man
    await admin.put(`/admin/staff/${u.id}`).send({ roles: ['DELIVERY_MAN'] }).expect(200);

    expect(await auditOf(a.id)).toEqual(['partner.activate', 'partner.create', 'partner.deactivate']);
    expect((await setPartner(b, false).expect(200)).body).toMatchObject({ isActive: false, zones: 1 });
    expect(await who(s1.id)).toEqual(via(a, 'station')); expect(await who(s2.id)).toEqual(via(a, 'zone'));
    await patchStation(s3.id, { deliveryPartnerId: b.id }).expect(400);
  });

  it('a Delivery man reaches only his own three pages: 403 on every other endpoint and on other Delivery men’s records', async () => {
    const [{ u: ua, p: pa }, { p: pb }, loose] = [await deliveryMan(), await deliveryMan(), await employee(['DELIVERY_MAN'])];
    const mine = await login(ua.email);
    expect((await mine.get('/auth/me').expect(200)).body.user.permissions.sort()).toEqual([...DEFAULT_ROLES.DELIVERY_MAN.permissions].sort());

    const ref = { id: pa.id, name: pa.name, kind: 'IN_HOUSE' };
    expect((await mine.get('/admin/me/handovers').expect(200)).body).toMatchObject({ items: [], total: 0, page: 1, partner: ref });
    expect((await mine.get('/admin/me/orders').expect(200)).body).toMatchObject({ items: [], total: 0, partner: ref });
    expect((await mine.get('/admin/me/ledger').expect(200)).body).toEqual({ partner: ref, balance: '0.00', lines: [] });
    expect((await (await login(loose.email)).get('/admin/me/ledger').expect(200)).body.partner).toBeNull(); // the Role without a partner record sees nothing of anyone else
    await (await login((await employee(['STORE'])).email)).get('/admin/me/orders').expect(403);
    await t.client().get('/admin/me/orders').expect(401);

    for (const id of [pb.id, pa.id]) for (const page of ['handovers', 'orders', 'ledger']) await mine.get(`/admin/delivery-men/${id}/${page}`).expect(403);
    for (const page of ['handovers', 'orders']) expect((await admin.get(`/admin/delivery-men/${pb.id}/${page}`).expect(200)).body).toMatchObject({ items: [], partner: { id: pb.id } });
    expect((await admin.get(`/admin/delivery-men/${pb.id}/ledger`).expect(200)).body).toMatchObject({ partner: { id: pb.id }, balance: '0.00', lines: [] });
    await admin.get('/admin/delivery-men/missing/ledger').expect(404);

    const reflector = t.app.get(Reflector); const verbs = ['get', 'post', 'put', 'delete', 'patch'] as const;
    const routes = new DiscoveryService(t.app.get(ModulesContainer)).getControllers().flatMap(({ metatype }) => Object.getOwnPropertyNames(metatype!.prototype).flatMap((name) => {
      const handler = metatype!.prototype[name] as () => unknown; const method = reflector.get<RequestMethod | undefined>('method', handler);
      const verb = verbs.find((v) => v === (method === undefined ? '' : RequestMethod[method].toLowerCase()));
      if (!verb) return [];
      const path = [reflector.get<string | string[]>('path', metatype!), reflector.get<string | string[]>('path', handler)].flat().join('/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '').replace(/:\w+/g, 'x');
      return [{ verb, path: `/${path}`, guarded: !!reflector.getAllAndOverride<string[] | undefined>('auth:perms', [handler, metatype!]) }];
    }));
    const unguarded = routes.filter((r) => r.path.startsWith('/admin') && !r.guarded).map((r) => `${r.verb} ${r.path}`);
    expect(unguarded).toEqual([]);
    expect(routes.filter((r) => r.guarded).length).toBeGreaterThan(100);
    // In batches: several hundred connections at once are reset by the operating system on some machines.
    const guarded = routes.filter((r) => r.guarded); const answers: (readonly [string, number])[] = [];
    for (let i = 0; i < guarded.length; i += 25) answers.push(...await Promise.all(guarded.slice(i, i + 25).map(async (r) => [`${r.verb.toUpperCase()} ${r.path}`, (await mine[r.verb](r.path)).status] as const)));
    // His own pages: the lists, one Handover to read and accept (404 for an id that is not his), reporting an outcome (400 for the empty body; his own order only, else 404),
    // and receiving a Return on an order he carried (ticket 23; 404 for an order that is not his) with the Return reasons it must pick from (ticket 33).
    // The daily cutoff is readable by every Employee, so his pages can show the countdown.
    expect(answers.filter(([, status]) => status !== 403).map(([route, status]) => `${route} ${status}`).sort()).toEqual(['GET /admin/cutoff 200', 'GET /admin/me/handovers 200', 'GET /admin/me/handovers/x 404', 'GET /admin/me/ledger 200', 'GET /admin/me/orders 200', 'GET /admin/orders/x/returns 404', 'GET /admin/returns/reasons 200', 'POST /admin/me/handovers/x/accept 404', 'POST /admin/me/orders/x/outcome 400', 'POST /admin/orders/x/returns 400']);
  });
});
