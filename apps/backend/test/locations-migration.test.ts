import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The old district-name Shipping zones and Shipping methods are moved into Zones and Police station Zone assignments by
 * migration 20261214030000. This builds the schema as it was before that migration in a scratch database, fills it with
 * the old data and runs the migration, so the move itself (not only a fresh install) is proven.
 */
const TARGET = '20261214030000_locations_zones_charges';
const migrations = path.resolve(import.meta.dirname, '../prisma/migrations');
const mainUrl = new URL(process.env.DATABASE_URL!);
const scratchName = `${mainUrl.pathname.slice(1)}_mig`;
const scratchUrl = new URL(mainUrl); scratchUrl.pathname = `/${scratchName}`;

interface OldMethod { id: string; name: string; cost: number; freeOver: number | null; days: string | null; cod: boolean; active: boolean; sort: number }
interface OldZone { id: string; name: string; districts: string[]; fallback: boolean; active: boolean; sort: number; methods: OldMethod[] }
const method = (id: string, name: string, cost: number, o: Partial<OldMethod> = {}): OldMethod => ({ id, name, cost, freeOver: null, days: null, cod: true, active: true, sort: 0, ...o });
/** Old data, including what a long-lived shop collects: dead zones, two methods in one zone, overlapping districts, old spellings and a second fallback. */
const OLD: OldZone[] = [
  { id: 'oz_dead', name: 'Retired', districts: ['Rangpur', 'Dhaka'], fallback: false, active: false, sort: 0, methods: [method('om_dead', 'Old', 5)] },
  { id: 'oz_inside', name: 'Inside Dhaka', districts: ['Dhaka', 'gazipur'], fallback: false, active: true, sort: 1, methods: [
    method('om_std', 'Standard', 80, { freeOver: 2500, days: '1–2 business days', sort: 0 }), method('om_exp', 'Express', 60, { freeOver: 1800, days: 'Same day', cod: false, sort: 1 }), method('om_off', 'Retired', 10, { active: false, sort: 2 })] },
  { id: 'oz_overlap', name: 'Rest of the east', districts: ['Dhaka', 'Sylhet', 'Netrokona', 'Chapainawabganj'], fallback: false, active: true, sort: 2, methods: [method('om_east', 'Courier', 150, { freeOver: 3000, days: '3 days' })] },
  { id: 'oz_twin', name: 'Inside Dhaka', districts: ['Khulna'], fallback: false, active: true, sort: 3, methods: [method('om_twin', 'Courier', 90, { cod: false })] },
  { id: 'oz_rest', name: 'Outside Dhaka', districts: [], fallback: true, active: true, sort: 9, methods: [method('om_rest', 'Standard', 130, { freeOver: 2000, days: '2–5 business days' }), method('om_rest_off', 'Retired', 1, { active: false, sort: 1 })] },
  { id: 'oz_rest2', name: 'Another fallback', districts: [], fallback: true, active: true, sort: 10, methods: [method('om_rest2', 'Standard', 999)] },
];
/** The old lookup: the first active zone listing the district (any letter case), else the first active fallback; its cheapest active method sets the charge. */
const priced = OLD.filter((z) => z.active).sort((a, b) => a.sort - b.sort).map((zone) => ({ zone, method: zone.methods.filter((m) => m.active).sort((a, b) => a.cost - b.cost)[0] }));
const oldPrice = (district: string) => {
  const d = district.trim().toLowerCase();
  const hit = priced.find((p) => p.zone.districts.some((x) => x.toLowerCase() === d)) ?? priced.find((p) => p.zone.fallback)!;
  return { zone: hit.zone.id, charge: hit.method.cost, freeOver: hit.method.freeOver, days: hit.method.days, cod: hit.method.cod };
};
/** Spellings the old shop used; the open data spells these two differently. */
const OLD_SPELLING: Record<string, string> = { Netrakona: 'Netrokona', Chapainababganj: 'Chapainawabganj' };

let db: pg.Client;
beforeAll(async () => {
  const admin = new pg.Client({ connectionString: mainUrl.href }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`); await admin.query(`CREATE DATABASE "${scratchName}"`); await admin.end();
  db = new pg.Client({ connectionString: scratchUrl.href }); await db.connect();

  const folders = readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  expect(folders).toContain(TARGET);
  for (const f of folders.filter((n) => n < TARGET)) await db.query(readFileSync(path.join(migrations, f, 'migration.sql'), 'utf8'));
  expect((await db.query(`SELECT to_regclass('"ShippingZone"') AS t, to_regclass('"Zone"') AS z`)).rows[0]).toEqual({ t: '"ShippingZone"', z: null });

  for (const z of OLD) {
    await db.query(`INSERT INTO "ShippingZone" ("id","name","districts","isFallback","isActive","sortOrder","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,now())`, [z.id, z.name, z.districts, z.fallback, z.active, z.sort]);
    for (const m of z.methods) await db.query(`INSERT INTO "ShippingMethod" ("id","zoneId","name","cost","freeOverAmount","codAllowed","estimatedDays","isActive","sortOrder","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`, [m.id, z.id, m.name, m.cost, m.freeOver, m.cod, m.days, m.active, m.sort]);
  }
  await db.query(`INSERT INTO "User" ("id","email","name","updatedAt") VALUES ('u_old','old@test.local','Old Customer',now())`);
  await db.query(`INSERT INTO "Address" ("id","userId","fullName","phone","line1","district","updatedAt") VALUES ('a_net','u_old','Old Customer','01712345678','House 1','netrokona',now()), ('a_chp','u_old','Old Customer','01712345678','House 2','Chapainawabganj',now()), ('a_dha','u_old','Old Customer','01712345678','House 3','Dhaka',now())`);
  await db.query(`INSERT INTO "Cart" ("id","guestTokenHash","district","shippingMethodId","updatedAt") VALUES ('c_net','h1','Netrokona','om_east',now()), ('c_dha','h2','Dhaka','om_exp',now()), ('c_none','h3',NULL,NULL,now())`);
  await db.query(`INSERT INTO "Order" ("id","email","phone","paymentMethod","subtotal","shippingTotal","grandTotal","shippingMethodId","shippingMethodName","updatedAt") VALUES ('o_old','old@test.local','01712345678','cod',1000,60,1060,'om_exp','Express',now())`);

  await db.query(readFileSync(path.join(migrations, TARGET, 'migration.sql'), 'utf8'));
});
afterAll(async () => {
  await db.end();
  const admin = new pg.Client({ connectionString: mainUrl.href }); await admin.connect(); await admin.query(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`); await admin.end();
});

describe('migration 20261214030000: old Shipping zones become Zones', () => {
  it('every district and every Police station prices exactly as the old zone and its cheapest method did', async () => {
    const { rows } = await db.query<{ district: string; zone: string; charge: string; free: string | null; days: string | null; cod: boolean }>(
      `SELECT d."name" AS district, ez."id" AS zone, ez."charge", ez."freeOverAmount" AS free, ez."estimatedDays" AS days, ez."codAllowed" AS cod
       FROM "PoliceStation" s JOIN "District" d ON d."id" = s."districtId"
       JOIN "Zone" ez ON ez."id" = COALESCE(s."zoneId", (SELECT "id" FROM "Zone" WHERE "isFallback"))`);
    expect(rows).toHaveLength(612); expect(new Set(rows.map((r) => r.district)).size).toBe(64);
    const got = rows.map((r) => [r.district, r.zone, Number(r.charge), r.free === null ? null : Number(r.free), r.days, r.cod]);
    const want = rows.map((r) => { const o = oldPrice(OLD_SPELLING[r.district] ?? r.district); return [r.district, `zone_${o.zone}`, o.charge, o.freeOver, o.days, o.cod]; });
    expect(got).toEqual(want);
    const by = (zone: string) => new Set(rows.filter((r) => r.zone === `zone_${zone}`).map((r) => r.district));
    expect([by('oz_inside'), by('oz_overlap'), by('oz_twin')]).toEqual([new Set(['Dhaka', 'Gazipur']), new Set(['Sylhet', 'Netrakona', 'Chapainababganj']), new Set(['Khulna'])]);
    expect(by('oz_rest').size).toBe(64 - 6); expect(by('oz_dead').size + by('oz_rest2').size).toBe(0);
  });

  it('each active old zone with an active method becomes one Zone carrying its cheapest method; the first active fallback stays the only fallback', async () => {
    const { rows } = await db.query<{ id: string; name: string; charge: string; free: string | null; days: string | null; cod: boolean; fallback: boolean }>(`SELECT "id","name","charge","freeOverAmount" AS free,"estimatedDays" AS days,"codAllowed" AS cod,"isFallback" AS fallback FROM "Zone" ORDER BY "id"`);
    const want = priced.map((p) => ({ id: `zone_${p.zone.id}`, charge: p.method.cost, free: p.method.freeOver, days: p.method.days, cod: p.method.cod, fallback: p.zone.id === 'oz_rest' })).sort((a, b) => a.id.localeCompare(b.id));
    expect(rows.map((r) => ({ id: r.id, charge: Number(r.charge), free: r.free === null ? null : Number(r.free), days: r.days, cod: r.cod, fallback: r.fallback }))).toEqual(want);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.name]))).toEqual({ zone_oz_inside: 'Inside Dhaka', zone_oz_overlap: 'Rest of the east', zone_oz_twin: 'Inside Dhaka (2)', zone_oz_rest: 'Outside Dhaka', zone_oz_rest2: 'Another fallback' });
    expect(rows.filter((r) => r.fallback).map((r) => r.id)).toEqual(['zone_oz_rest']);
  });

  it('saved and cart districts take the open data spelling, orders keep their name and money, and the old tables and ids are gone', async () => {
    expect((await db.query(`SELECT "id","district" FROM "Address" ORDER BY "id"`)).rows).toEqual([{ id: 'a_chp', district: 'Chapainababganj' }, { id: 'a_dha', district: 'Dhaka' }, { id: 'a_net', district: 'Netrakona' }]);
    expect((await db.query(`SELECT "id","district","policeStationId" FROM "Cart" ORDER BY "id"`)).rows).toEqual([{ id: 'c_dha', district: 'Dhaka', policeStationId: null }, { id: 'c_net', district: 'Netrakona', policeStationId: null }, { id: 'c_none', district: null, policeStationId: null }]);
    const o = (await db.query(`SELECT "shippingMethodName","shippingTotal","grandTotal" FROM "Order" WHERE "id" = 'o_old'`)).rows[0]; expect([o.shippingMethodName, Number(o.shippingTotal), Number(o.grandTotal)]).toEqual(['Express', 60, 1060]);
    expect((await db.query(`SELECT to_regclass('"ShippingZone"') AS z, to_regclass('"ShippingMethod"') AS m`)).rows[0]).toEqual({ z: null, m: null });
    expect((await db.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'shippingMethodId'`)).rows).toEqual([]);
    expect((await db.query(`SELECT count(*)::int AS n FROM "Division"`)).rows[0].n).toBe(8);
  });

  it('only one Zone can ever be the fallback', async () => {
    await expect(db.query(`UPDATE "Zone" SET "isFallback" = true WHERE "id" = 'zone_oz_inside'`)).rejects.toThrow(/duplicate key|unique/i);
  });
});
