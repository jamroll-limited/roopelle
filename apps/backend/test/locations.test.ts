import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisService } from '../src/infra/redis.service.js';
import { address, boot, productBody, uniq, type TestApp, type TestClient } from './helpers.js';

interface ZoneRow { id: string; name: string; charge: string; freeOverAmount: string | null; estimatedDays: string | null; codAllowed: boolean; isFallback: boolean; stationCount: number }
interface StationRow { id: string; name: string; bnName: string | null; kind: string; isActive: boolean; district: { id: string; name: string; division: { name: string } }; zone: { id: string; name: string } | null; chargeOverride: string | null; effectiveCharge: string | null; chargeSource: string | null; pricedBy: string | null }
interface CartView {
  shippingTotal: string | null; grandTotal: string; district: string | null; policeStationId: string | null; freeShippingThreshold: string | null;
  delivery: { zone: string; estimatedDays: string | null; codAllowed: boolean; isFree: boolean; source: string } | null;
  deliveryZones: { id: string; name: string; cost: string; isFree: boolean; isSelected: boolean }[];
}
interface TreeDivision { id: string; name: string; districts: { id: string; name: string; stations: { id: string; name: string }[] }[] }

let t: TestApp; let admin: TestClient;
beforeAll(async () => { t = await boot(); admin = await t.admin(); await t.app.get(RedisService).invalidate('locations'); });
afterAll(async () => {
  // Hand the seed back as found: the other test files price Dhaka at 70 and every other district at 130.
  await t.db.zone.deleteMany({ where: { name: { startsWith: 'LZ ' } } });
  await t.db.policeStation.updateMany({ where: { OR: [{ chargeOverride: { not: null } }, { isActive: false }] }, data: { chargeOverride: null, isActive: true } });
  await t.db.policeStation.deleteMany({ where: { kind: 'CUSTOM', addresses: { none: {} }, orderAddresses: { none: {} } } });
  await t.app.get(RedisService).invalidate('locations');
  await t.app.close();
});

const stations = (district: string) => t.db.policeStation.findMany({ where: { district: { name: district } }, orderBy: { name: 'asc' } });
const zone = async (o: Record<string, unknown> = {}): Promise<ZoneRow> => (await admin.post('/admin/zones').send({ name: uniq('LZ '), charge: '95', ...o }).expect(201)).body;
const zones = async (): Promise<ZoneRow[]> => (await admin.get('/admin/zones').expect(200)).body;
const assign = (zoneId: string, body: object) => admin.post(`/admin/zones/${zoneId}/stations`).send(body);
const patchStation = (id: string, body: object) => admin.patch(`/admin/locations/stations/${id}`).send(body);
const listed = async (districtId: string): Promise<StationRow[]> => (await admin.get(`/admin/locations/stations?districtId=${districtId}&perPage=200`).expect(200)).body.items;
const shopper = async (price = '1000', quantity = 1, c = t.client()) => {
  const p = (await admin.post('/admin/products').send(productBody({}, { regularPrice: price, stockQuantity: 50 })).expect(201)).body;
  await c.post('/cart/items').send({ variantId: p.variants[0].id, quantity }).expect(201);
  return c;
};
const deliver = async (c: TestClient, where: { district?: string; policeStationId?: string }): Promise<CartView> => (await c.put('/cart/shipping').send(where).expect(200)).body;
const view = (c: CartView) => [c.shippingTotal, c.delivery?.zone, c.delivery?.source];

describe('locations: the Police station list', () => {
  it('serves every division, district and active Police station to the pickers; an Admin-added station shows at once and a disabled one disappears', async () => {
    const read = async (): Promise<TreeDivision[]> => (await t.client().get('/locations').expect(200)).body;
    const tree = await read(); const districts = tree.flatMap((d) => d.districts);
    expect([tree.length, districts.length]).toEqual([8, 64]);
    expect([await t.db.policeStation.count({ where: { kind: 'UPAZILA' } }), await t.db.policeStation.count({ where: { kind: 'METRO_THANA' } })]).toEqual([495, 117]);
    expect(districts.flatMap((d) => d.stations).length).toBe(await t.db.policeStation.count({ where: { isActive: true } }));
    const dhaka = tree.find((d) => d.name === 'Dhaka')!.districts.find((d) => d.name === 'Dhaka')!;
    expect(dhaka.stations.map((s) => s.name)).toContain('Savar'); expect(Object.keys(dhaka.stations[0]).sort()).toEqual(['id', 'name']);

    const [first] = await stations('Pirojpur'); const name = uniq('Fatullah ');
    const made = (await admin.post('/admin/locations/stations').send({ districtId: first.districtId, name, bnName: 'ফতুল্লা' }).expect(201)).body;
    expect(made).toMatchObject({ name, bnName: 'ফতুল্লা', kind: 'CUSTOM', code: null, isActive: true, zoneId: null, chargeOverride: null });
    const names = async () => (await read()).flatMap((d) => d.districts).find((d) => d.id === first.districtId)!.stations.map((s) => s.name);
    expect(await names()).toContain(name);
    await patchStation(made.id, { isActive: false }).expect(200); expect(await names()).not.toContain(name);
    await patchStation(made.id, { isActive: true, name: `${name} Bazar` }).expect(200); expect(await names()).toContain(`${name} Bazar`);
    expect(await t.db.auditLog.count({ where: { entityType: 'PoliceStation', entityId: made.id } })).toBe(3);
  });

  it('an Admin-added station must be new, named and inside a real district', async () => {
    const [first] = await stations('Pirojpur'); const post = (b: object) => admin.post('/admin/locations/stations').send(b);
    await post({ districtId: first.districtId, name: first.name }).expect(409); await post({ districtId: 'nowhere', name: 'Somewhere' }).expect(400); await post({ districtId: first.districtId, name: 'A' }).expect(400); await post({ name: 'No district' }).expect(400);
    await patchStation('missing', { name: 'Renamed' }).expect(404); await patchStation(first.id, { name: (await stations('Pirojpur'))[1].name }).expect(409);
  });

  it('is browsable and searchable by name, Bangla name, division, district and Zone, a page at a time', async () => {
    const get = async (q: string): Promise<{ items: StationRow[]; total: number; page: number; perPage: number; totalPages: number }> => (await admin.get(`/admin/locations/stations?${q}`).expect(200)).body;
    const districtList = (await admin.get('/admin/locations/districts').expect(200)).body as { name: string; division: { name: string }; stationCount: number }[];
    expect(districtList).toHaveLength(64); expect(districtList.find((d) => d.name === 'Sylhet')).toMatchObject({ division: { name: 'Sylhet' }, stationCount: 22 });
    const savar = (await get('q=savar')).items.find((s) => s.name === 'Savar')!;
    expect(savar).toMatchObject({ bnName: 'সাভার', kind: 'UPAZILA', isActive: true, district: { name: 'Dhaka', division: { name: 'Dhaka' } }, zone: { name: 'Inside Dhaka' }, chargeOverride: null, effectiveCharge: '70.00', chargeSource: 'zone', pricedBy: 'Inside Dhaka' });
    expect((await get(`q=${encodeURIComponent('সাভার')}`)).items.map((s) => s.name)).toContain('Savar');
    const sylhet = (await get('q=sylhet%20sadar')).items.find((s) => s.name === 'Sylhet Sadar')!;
    expect(sylhet).toMatchObject({ zone: null, effectiveCharge: '130.00', chargeSource: 'fallback', pricedBy: 'Outside Dhaka' });

    const dhaka = await t.db.policeStation.count({ where: { district: { name: 'Dhaka' } } }); const sylhetDistrict = (await stations('Sylhet'))[0].districtId; const inside = (await zones()).find((z) => z.name === 'Inside Dhaka')!;
    expect((await get(`districtId=${sylhetDistrict}&perPage=200`)).total).toBe(22); expect((await get(`zoneId=${inside.id}&perPage=1`)).total).toBe(dhaka);
    expect((await get('zoneId=none&perPage=1')).total).toBe(await t.db.policeStation.count({ where: { zoneId: null } }));
    const division = (await t.db.division.findFirstOrThrow({ where: { name: 'Sylhet' } })).id; expect((await get(`divisionId=${division}&perPage=200`)).items.every((s) => s.district.division.name === 'Sylhet')).toBe(true);
    const page2 = await get('perPage=10&page=2'); expect([page2.page, page2.perPage, page2.items.length, page2.totalPages]).toEqual([2, 10, 10, Math.ceil(page2.total / 10)]);
    expect((await get('q=zzzzzz')).items).toEqual([]); await admin.get('/admin/locations/stations?perPage=201').expect(400);
  });
});

describe('locations: who may change them', () => {
  it('only a role holding location.manage can read or change Police stations and Zones', async () => {
    const email = `${uniq('mgr')}@test.local`; await admin.post('/admin/staff').send({ phone: '01700000000', joiningDate: '2024-01-01', name: 'Floor Manager', email, password: 'Password1', roles: ['MANAGER'] }).expect(201);
    const manager = t.client(); await manager.post('/auth/login').send({ email, password: 'Password1' }).expect(200);
    const customer = t.client(); await t.register(customer, { name: 'Just Customer', email: `${uniq('cu')}@test.local`, password: 'Password1' });
    const calls = [
      ['get', '/admin/locations/districts', {}], ['get', '/admin/locations/stations', {}], ['post', '/admin/locations/stations', { districtId: 'x', name: 'Nowhere' }], ['patch', '/admin/locations/stations/x', { isActive: false }],
      ['get', '/admin/zones', {}], ['post', '/admin/zones', { name: 'Nope', charge: '1' }], ['put', '/admin/zones/x', { name: 'Nope', charge: '1' }], ['delete', '/admin/zones/x', {}],
      ['post', '/admin/zones/x/stations', { stationIds: ['x'] }], ['delete', '/admin/zones/x/stations', { stationIds: ['x'] }],
    ] as const;
    for (const [verb, path, body] of calls) {
      await manager[verb](path).send(body).expect(403); await customer[verb](path).send(body).expect(403); await t.client()[verb](path).send(body).expect(401);
    }
    await manager.get('/admin/zones').expect(403); await admin.get('/admin/zones').expect(200);
    expect((await t.client().get('/locations').expect(200)).body).toHaveLength(8);
  });
});

describe('locations: Zones', () => {
  it('creates, edits and deletes a Zone; its Police stations go back to the fallback Zone', async () => {
    const z = await zone({ charge: '95', freeOverAmount: '2500', estimatedDays: '3 days', codAllowed: false });
    expect(z).toEqual({ id: z.id, name: z.name, charge: '95.00', freeOverAmount: '2500.00', estimatedDays: '3 days', codAllowed: false, isFallback: false, stationCount: 0, deliveryPartnerId: null, deliveryPartner: null });
    expect((await zones()).find((x) => x.id === z.id)).toEqual(z); expect((await zones()).at(-1)).toMatchObject({ name: 'Outside Dhaka', isFallback: true });
    const plain = await zone({ charge: '0' }); expect(plain).toMatchObject({ charge: '0.00', freeOverAmount: null, estimatedDays: null, codAllowed: true });

    const [stn] = await stations('Barguna'); await assign(z.id, { stationIds: [stn.id] }).expect(201);
    const put = (id: string, b: object) => admin.put(`/admin/zones/${id}`).send(b);
    expect((await put(z.id, { name: `${z.name} renamed`, charge: '120.5', freeOverAmount: null, estimatedDays: null, codAllowed: true }).expect(200)).body).toEqual({ ...z, name: `${z.name} renamed`, charge: '120.50', freeOverAmount: null, estimatedDays: null, codAllowed: true, stationCount: 1 });
    await put(z.id, { name: plain.name, charge: '1' }).expect(409); await put('missing', { name: 'x', charge: '1' }).expect(404);
    for (const bad of [{ name: '', charge: '1' }, { name: 'Bad', charge: '-5' }, { name: 'Bad', charge: 'abc' }, { name: 'Bad', charge: '1.234' }, { name: 'Bad' }]) await admin.post('/admin/zones').send(bad).expect(400);
    await admin.post('/admin/zones').send({ name: plain.name, charge: '1' }).expect(409);

    await admin.delete(`/admin/zones/${z.id}`).expect(200); await admin.delete(`/admin/zones/${z.id}`).expect(404);
    expect((await t.db.policeStation.findUniqueOrThrow({ where: { id: stn.id } })).zoneId).toBeNull(); expect((await zones()).some((x) => x.id === z.id)).toBe(false);
    expect((await t.db.auditLog.findMany({ where: { entityType: 'Zone', entityId: z.id }, orderBy: { createdAt: 'asc' } })).map((l) => l.action)).toEqual(['zone.create', 'zone.stations.add', 'zone.update', 'zone.delete']);
  });

  it('there is always exactly one fallback Zone: it cannot be deleted or demoted, and promoting another demotes it', async () => {
    const fallbackOf = async () => (await zones()).filter((z) => z.isFallback);
    const [old] = await fallbackOf(); expect(old.name).toBe('Outside Dhaka');
    const restore = { name: old.name, charge: old.charge, freeOverAmount: old.freeOverAmount, estimatedDays: old.estimatedDays, codAllowed: old.codAllowed, isFallback: true };
    await admin.delete(`/admin/zones/${old.id}`).expect(400); await admin.put(`/admin/zones/${old.id}`).send({ ...restore, isFallback: false }).expect(400);
    await assign(old.id, { stationIds: ['x'] }).expect(400);

    const created = await zone({ charge: '150', isFallback: true }); expect((await fallbackOf()).map((z) => z.id)).toEqual([created.id]);
    expect((await admin.put(`/admin/zones/${old.id}`).send(restore).expect(200)).body).toMatchObject({ id: old.id, isFallback: true }); expect((await fallbackOf()).map((z) => z.id)).toEqual([old.id]);

    const [stn] = await stations('Bhola'); await assign(created.id, { stationIds: [stn.id] }).expect(201);
    const promoted = (await admin.put(`/admin/zones/${created.id}`).send({ name: created.name, charge: '150', isFallback: true }).expect(200)).body;
    expect(promoted).toMatchObject({ isFallback: true, stationCount: 0 }); expect((await fallbackOf()).map((z) => z.id)).toEqual([created.id]); expect((await t.db.policeStation.findUniqueOrThrow({ where: { id: stn.id } })).zoneId).toBeNull();
    const far = await shopper(); expect(view(await deliver(far, { district: 'Sylhet' }))).toEqual(['150.00', created.name, 'fallback']);

    await admin.put(`/admin/zones/${old.id}`).send(restore).expect(200); await admin.delete(`/admin/zones/${created.id}`).expect(200);
    expect((await fallbackOf()).map((z) => z.name)).toEqual(['Outside Dhaka']); expect(view(await deliver(far, { district: 'Sylhet' }))).toEqual(['130.00', 'Outside Dhaka', 'fallback']);
  });

  it('a Police station belongs to at most one Zone: assigning moves it, by station or by whole district', async () => {
    const bhola = await stations('Bhola'); const [a, b] = [await zone(), await zone()]; const ids = bhola.slice(0, 3).map((s) => s.id);
    expect((await assign(a.id, { stationIds: ids }).expect(201)).body).toEqual({ moved: 3 });
    expect((await assign(b.id, { stationIds: [ids[0]] }).expect(201)).body).toEqual({ moved: 1 });
    expect((await zones()).filter((z) => [a.id, b.id].includes(z.id)).map((z) => [z.id, z.stationCount])).toEqual([[a.id, 2], [b.id, 1]]);
    const rows = await listed(bhola[0].districtId); expect(rows.find((s) => s.id === ids[0])!.zone).toEqual({ id: b.id, name: b.name }); expect(rows.find((s) => s.id === ids[1])!.zone!.id).toBe(a.id);
    const inAZone = await t.db.policeStation.count({ where: { zoneId: { not: null } } }); expect((await zones()).reduce((n, z) => n + z.stationCount, 0)).toBe(inAZone);

    expect((await assign(a.id, { districtId: bhola[0].districtId }).expect(201)).body).toEqual({ moved: bhola.length }); expect((await zones()).find((z) => z.id === b.id)!.stationCount).toBe(0);
    expect((await admin.delete(`/admin/zones/${a.id}/stations`).send({ stationIds: [ids[0], 'not-a-station'] }).expect(200)).body).toEqual({ removed: 1 });
    expect((await admin.delete(`/admin/zones/${b.id}/stations`).send({ stationIds: [ids[1]] }).expect(200)).body).toEqual({ removed: 0 }); expect((await t.db.policeStation.findUniqueOrThrow({ where: { id: ids[1] } })).zoneId).toBe(a.id);
    expect((await admin.delete(`/admin/zones/${a.id}/stations`).send({ districtId: bhola[0].districtId }).expect(200)).body).toEqual({ removed: bhola.length - 1 }); expect((await listed(bhola[0].districtId)).every((s) => s.zone === null)).toBe(true);

    await assign(a.id, {}).expect(400); await assign(a.id, { stationIds: ids, districtId: bhola[0].districtId }).expect(400); await assign(a.id, { stationIds: [] }).expect(400); await assign('missing', { stationIds: ids }).expect(404);
    await admin.delete('/admin/zones/missing/stations').send({ stationIds: ids }).expect(404);
  });

  it('a single Police station can be moved into a Zone or out of one from its own page, but never into the fallback Zone', async () => {
    const [stn] = await stations('Bhola'); const z = await zone(); const fallback = (await zones()).find((x) => x.isFallback)!;
    expect((await patchStation(stn.id, { zoneId: z.id }).expect(200)).body.zoneId).toBe(z.id); expect((await listed(stn.districtId)).find((s) => s.id === stn.id)!.pricedBy).toBe(z.name);
    await patchStation(stn.id, { zoneId: fallback.id }).expect(400); await patchStation(stn.id, { zoneId: 'missing' }).expect(400); expect((await t.db.policeStation.findUniqueOrThrow({ where: { id: stn.id } })).zoneId).toBe(z.id);
    expect((await patchStation(stn.id, { zoneId: null }).expect(200)).body.zoneId).toBeNull(); expect((await listed(stn.districtId)).find((s) => s.id === stn.id)!.pricedBy).toBe('Outside Dhaka');
  });
});

describe('locations: the one delivery charge lookup', () => {
  it('a Police station’s own charge wins over its Zone and the fallback; removing it falls back; free delivery, time and cash on delivery still follow the Zone', async () => {
    const [s1, s2, s3] = await stations('Barguna'); const z = await zone({ charge: '95', freeOverAmount: '1500', estimatedDays: '2 days', codAllowed: false }); await assign(z.id, { stationIds: [s1.id, s2.id] }).expect(201);
    const c = await shopper('1000'); const row = async (id: string) => (await listed(s1.districtId)).find((s) => s.id === id)!;
    const zoned = await deliver(c, { policeStationId: s1.id }); expect(view(zoned)).toEqual(['95.00', z.name, 'zone']); expect(zoned).toMatchObject({ policeStationId: s1.id, district: 'Barguna', grandTotal: '1095.00', freeShippingThreshold: '1500.00' });

    await patchStation(s1.id, { chargeOverride: '40' }).expect(200);
    const own = await deliver(c, { policeStationId: s1.id }); expect(view(own)).toEqual(['40.00', z.name, 'station']); expect(own.delivery).toMatchObject({ estimatedDays: '2 days', codAllowed: false, isFree: false }); expect(own.grandTotal).toBe('1040.00'); expect(own.freeShippingThreshold).toBe('1500.00');
    expect(own.deliveryZones.find((zone) => zone.isSelected)).toMatchObject({ cost: '40.00', isFree: false });
    expect(await row(s1.id)).toMatchObject({ chargeOverride: '40.00', effectiveCharge: '40.00', chargeSource: 'station', pricedBy: z.name }); expect(view(await deliver(c, { policeStationId: s2.id }))).toEqual(['95.00', z.name, 'zone']);
    expect(view(await deliver(await shopper('1500'), { policeStationId: s1.id }))).toEqual(['0.00', z.name, 'station']);

    await patchStation(s1.id, { chargeOverride: '0' }).expect(200); const free = await deliver(c, { policeStationId: s1.id }); expect([...view(free), free.delivery!.isFree]).toEqual(['0.00', z.name, 'station', true]);
    await patchStation(s1.id, { chargeOverride: null }).expect(200); expect(view(await deliver(c, { policeStationId: s1.id }))).toEqual(['95.00', z.name, 'zone']);
    expect(await row(s1.id)).toMatchObject({ chargeOverride: null, effectiveCharge: '95.00', chargeSource: 'zone' });

    await patchStation(s3.id, { chargeOverride: '55' }).expect(200); expect(view(await deliver(c, { policeStationId: s3.id }))).toEqual(['55.00', 'Outside Dhaka', 'station']);
    await patchStation(s3.id, { chargeOverride: null }).expect(200); expect(view(await deliver(c, { policeStationId: s3.id }))).toEqual(['130.00', 'Outside Dhaka', 'fallback']);
    for (const bad of ['-5', 'abc', '1.234']) await patchStation(s3.id, { chargeOverride: bad }).expect(400);
  });

  it('with only a district, the Zone shared by all its active Police stations applies, otherwise the fallback; with neither there is no charge yet', async () => {
    const jh = await stations('Jhalokati'); const [a, b] = [await zone({ charge: '95', freeOverAmount: '1500', estimatedDays: '2 days' }), await zone({ charge: '60' })]; const c = await shopper('1000');
    expect(view(await deliver(c, { district: 'Atlantis' }))).toEqual(['130.00', 'Outside Dhaka', 'fallback']);
    expect(view(await deliver(c, { district: 'Jhalokati' }))).toEqual(['130.00', 'Outside Dhaka', 'fallback']); // no station has a Zone yet
    await assign(a.id, { districtId: jh[0].districtId }).expect(201);
    const shared = await deliver(c, { district: 'Jhalokati' }); expect(view(shared)).toEqual(['95.00', a.name, 'zone']); expect(shared).toMatchObject({ policeStationId: null, district: 'Jhalokati' }); expect(shared.delivery!.estimatedDays).toBe('2 days');
    expect(view(await deliver(c, { district: ' jhalokati ' }))).toEqual(['95.00', a.name, 'zone']);
    expect(shared.deliveryZones.map((z) => [z.name, z.cost, z.isSelected])).toEqual(expect.arrayContaining([['Inside Dhaka', '70.00', false], [a.name, '95.00', true], ['Outside Dhaka', '130.00', false]]));

    await patchStation(jh[0].id, { zoneId: b.id }).expect(200); expect(view(await deliver(c, { district: 'Jhalokati' }))).toEqual(['130.00', 'Outside Dhaka', 'fallback']);
    await patchStation(jh[0].id, { isActive: false }).expect(200); expect(view(await deliver(c, { district: 'Jhalokati' }))).toEqual(['95.00', a.name, 'zone']);
    expect(view(await deliver(c, { policeStationId: jh[1].id }))).toEqual(['95.00', a.name, 'zone']); await c.put('/cart/shipping').send({ policeStationId: jh[0].id }).expect(400);
    await patchStation(jh[0].id, { isActive: true }).expect(200);

    const fresh = await shopper(); const cart = (await fresh.get('/cart').expect(200)).body as CartView; expect([cart.shippingTotal, cart.delivery]).toEqual([null, null]);
  });

  it('delivery is free from the Zone’s own free-over amount, exactly at it too; a Zone without one never is', async () => {
    const jh = await stations('Pirojpur'); const [a, b] = [await zone({ charge: '95', freeOverAmount: '1500' }), await zone({ charge: '60' })]; await assign(a.id, { stationIds: [jh[0].id] }).expect(201); await assign(b.id, { stationIds: [jh[1].id] }).expect(201);
    const near = await deliver(await shopper('1499'), { policeStationId: jh[0].id }); expect(view(near)).toEqual(['95.00', a.name, 'zone']);
    const exact = await deliver(await shopper('1500'), { policeStationId: jh[0].id }); expect([...view(exact), exact.delivery!.isFree, exact.grandTotal, exact.freeShippingThreshold]).toEqual(['0.00', a.name, 'zone', true, '1500.00', '1500.00']);
    expect(exact.deliveryZones.find((z) => z.id === a.id)).toMatchObject({ cost: '0.00', isFree: true, isSelected: true }); expect(exact.deliveryZones.find((z) => z.id === b.id)).toMatchObject({ cost: '60.00', isFree: false, isSelected: false });
    const never = await deliver(await shopper('9000'), { policeStationId: jh[1].id }); expect([...view(never), never.freeShippingThreshold]).toEqual(['60.00', b.name, 'zone', null]);
  });

  it('cash on delivery follows the station’s Zone', async () => {
    const [stn, other] = await stations('Narail'); const z = await zone({ codAllowed: false }); await assign(z.id, { stationIds: [stn.id] }).expect(201);
    const body = (s: { id: string }) => ({ phone: '01712345678', shippingAddress: { ...address, district: 'Narail', policeStationId: s.id }, paymentMethod: 'cod', acceptTerms: true });
    const c = await shopper(); await c.post('/checkout').send(body(stn)).expect(400); expect((await deliver(c, { policeStationId: stn.id })).delivery!.codAllowed).toBe(false);
    await c.post('/checkout').send(body(other)).expect(201);
  });
});

describe('locations: addresses and orders keep the Police station', () => {
  it('a saved address accepts an active Police station of its district and keeps the free-text line', async () => {
    const c = t.client(); await t.register(c, { name: 'Address Owner', email: `${uniq('ad')}@test.local`, password: 'Password1' });
    const [savar, mirpur] = await t.db.policeStation.findMany({ where: { district: { name: 'Dhaka' }, name: { in: ['Savar', 'Mirpur Model'] } }, orderBy: { name: 'desc' } }); const [sylhet] = await stations('Sylhet');
    const body = { ...address, label: 'Home', line1: 'House 7, Lane 3, Beside the mosque' };
    const saved = (await c.post('/account/addresses').send({ ...body, policeStationId: savar.id }).expect(201)).body; expect(saved).toMatchObject({ policeStationId: savar.id, line1: body.line1, district: 'Dhaka', area: 'Mirpur' });
    expect((await c.post('/account/addresses').send({ ...body, district: 'dhaka', policeStationId: mirpur.id }).expect(201)).body.policeStationId).toBe(mirpur.id);
    expect((await c.post('/account/addresses').send(body).expect(201)).body.policeStationId).toBeNull(); expect((await c.post('/account/addresses').send({ ...body, policeStationId: null }).expect(201)).body.policeStationId).toBeNull();
    expect((await c.get('/account/addresses').expect(200)).body.map((a: { policeStationId: string | null; line1: string }) => [a.policeStationId, a.line1]).sort()).toEqual([[null, body.line1], [null, body.line1], [mirpur.id, body.line1], [savar.id, body.line1]].sort());

    await c.post('/account/addresses').send({ ...body, policeStationId: sylhet.id }).expect(400); await c.post('/account/addresses').send({ ...body, policeStationId: 'missing' }).expect(400);
    await patchStation(savar.id, { isActive: false }).expect(200); await c.post('/account/addresses').send({ ...body, policeStationId: savar.id }).expect(400);
    await c.put(`/account/addresses/${saved.id}`).send({ ...body, policeStationId: sylhet.id }).expect(400); expect((await t.db.address.findUniqueOrThrow({ where: { id: saved.id } })).policeStationId).toBe(savar.id);
    expect((await c.put(`/account/addresses/${saved.id}`).send({ ...body, line1: 'House 9, new line', policeStationId: mirpur.id }).expect(200)).body).toMatchObject({ policeStationId: mirpur.id, line1: 'House 9, new line' });
    await patchStation(savar.id, { isActive: true }).expect(200);
  });

  it('an order keeps the Police station on both addresses, the Zone name and the charge it was sold at; the cart forgets the station', async () => {
    const [stn, quiet] = await stations('Patuakhali'); const z = await zone({ charge: '88' }); await assign(z.id, { stationIds: [stn.id] }).expect(201);
    const c = t.client(); await t.register(c, { name: 'Station Buyer', email: `${uniq('sb')}@test.local`, password: 'Password1' }); await shopper('1000', 1, c);
    const cart = await deliver(c, { policeStationId: stn.id }); expect([cart.policeStationId, cart.district, cart.grandTotal]).toEqual([stn.id, 'Patuakhali', '1088.00']);
    const placed = (await c.post('/checkout').send({ phone: '01712345678', shippingAddress: { ...address, district: 'Patuakhali', area: 'Amtali', policeStationId: stn.id }, paymentMethod: 'cod', acceptTerms: true, saveAddress: true, expectedTotal: '1088.00' }).expect(201)).body;
    const order = await t.db.order.findFirstOrThrow({ where: { number: Number(placed.orderNumber.slice(3)) }, include: { addresses: true } });
    expect([order.shippingTotal.toFixed(2), order.grandTotal.toFixed(2), order.shippingMethodName]).toEqual(['88.00', '1088.00', z.name]);
    expect(order.addresses.map((a) => [a.type, a.policeStationId, a.line1, a.district]).sort()).toEqual([['BILLING', stn.id, address.line1, 'Patuakhali'], ['SHIPPING', stn.id, address.line1, 'Patuakhali']]);
    expect(((await c.get('/cart').expect(200)).body as CartView).policeStationId).toBeNull();
    expect((await c.get('/account/addresses').expect(200)).body).toMatchObject([{ policeStationId: stn.id, line1: address.line1, district: 'Patuakhali' }]);

    await patchStation(stn.id, { chargeOverride: '1' }).expect(200); await admin.put(`/admin/zones/${z.id}`).send({ name: z.name, charge: '5' }).expect(200);
    expect((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).shippingTotal.toFixed(2)).toBe('88.00');

    const byDistrict = await shopper(); const noStation = { phone: '01712345678', shippingAddress: { ...address, district: 'Patuakhali' }, paymentMethod: 'cod', acceptTerms: true };
    expect((await byDistrict.post('/checkout').send(noStation).expect(400)).body.errors.map((e: { path: string }) => e.path)).toContain('shippingAddress.policeStationId');
    const second = (await byDistrict.post('/checkout').send({ ...noStation, shippingAddress: { ...noStation.shippingAddress, policeStationId: quiet.id } }).expect(201)).body;
    const plain = await t.db.order.findFirstOrThrow({ where: { number: Number(second.orderNumber.slice(3)) }, include: { addresses: true } });
    expect([plain.shippingTotal.toFixed(2), plain.shippingMethodName, ...plain.addresses.map((a) => a.policeStationId)]).toEqual(['130.00', 'Outside Dhaka', quiet.id, quiet.id]);

    await patchStation(quiet.id, { isActive: false }).expect(200);
    const off = await shopper(); await off.post('/checkout').send({ phone: '01712345678', shippingAddress: { ...address, district: 'Patuakhali', policeStationId: quiet.id }, paymentMethod: 'cod', acceptTerms: true }).expect(400);
    await patchStation(quiet.id, { isActive: true }).expect(200);
  });
});
