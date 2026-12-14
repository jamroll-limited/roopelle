import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Phone-unique Customers arrive with migration 20261214040000. This builds the schema as it was before it in a scratch
 * database, fills it with what a long-lived shop collects (formatted and shared phones, a staff row on a customer's number,
 * guest orders) and runs the migration, so the data move itself (not only a fresh install) is proven.
 */
const TARGET = '20261214040000_phone_customers';
const migrations = path.resolve(import.meta.dirname, '../prisma/migrations');
const mainUrl = new URL(process.env.DATABASE_URL!);
const scratchName = `${mainUrl.pathname.slice(1)}_cust`;
const scratchUrl = new URL(mainUrl); scratchUrl.pathname = `/${scratchName}`;

let db: pg.Client; const notices: string[] = [];
const user = (id: string, phone: string | null, staff = false) =>
  db.query(`INSERT INTO "User" ("id","email","name","phone","isStaff","updatedAt") VALUES ($1,$2,$3,$4,$5,now())`, [id, `${id}@test.local`, `Name ${id}`, phone, staff]);
/** One order; `history` lists status changes as 'FROM>TO'; `shipTo` is the name on its shipping address. */
const order = async (id: string, userId: string | null, phone: string, status: string, total: number, day: number, history: string[] = [], shipTo?: string) => {
  await db.query(`INSERT INTO "Order" ("id","email","phone","paymentMethod","subtotal","grandTotal","userId","status","placedAt","updatedAt") VALUES ($1,'o@test.local',$2,'cod',$3,$3,$4,$5,$6,now())`, [id, phone, total, userId, status, `2026-01-${String(day).padStart(2, '0')}T10:00:00Z`]);
  if (shipTo) await db.query(`INSERT INTO "OrderAddress" ("id","orderId","type","fullName","phone","line1","district") VALUES ($1,$2,'SHIPPING',$3,$4,'House 1','Dhaka')`, [`${id}_a`, id, shipTo, phone]);
  for (const [i, h] of history.entries()) { const [from, to] = h.split('>'); await db.query(`INSERT INTO "OrderStatusHistory" ("id","orderId","fromStatus","toStatus") VALUES ($1,$2,$3,$4)`, [`${id}_h${i}`, id, from, to]); }
};

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: mainUrl.href }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`); await admin.query(`CREATE DATABASE "${scratchName}"`); await admin.end();
  db = new pg.Client({ connectionString: scratchUrl.href }); await db.connect(); db.on('notice', (n) => notices.push(n.message ?? ''));

  const folders = readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  expect(folders).toContain(TARGET);
  for (const f of folders.filter((n) => n < TARGET)) await db.query(readFileSync(path.join(migrations, f, 'migration.sql'), 'utf8'));
  expect((await db.query(`SELECT to_regclass('"CustomerTag"') AS t`)).rows[0].t).toBeNull();

  await user('u_a', '+8801911000001'); await user('u_b', '019-1100 0002');
  await user('u_d1', '01911000003'); await user('u_d2', '+8801911000003');
  await user('u_s', '01911000004', true); await user('u_c', '01911000004');
  await user('u_bad', '12345'); await user('u_none', null); await user('u_l', '01911000005'); await user('u_x', '01911000006');

  await order('a1', 'u_a', '01911000001', 'DELIVERED', 1000, 1, ['SHIPPED>DELIVERED']);
  await order('a2', 'u_a', '01911000001', 'CANCELLED', 400, 2, ['PENDING>CONFIRMED', 'SHIPPED>CANCELLED']);
  await order('a3', 'u_a', '01911000001', 'DELIVERED', 500, 3, ['SHIPPED>DELIVERED']);
  await order('g2', null, '+8801911000001', 'PENDING', 300, 9);
  await order('b1', 'u_b', '01911000002', 'DELIVERED', 100, 1, ['SHIPPED>DELIVERED']);
  await order('b2', 'u_b', '01911000002', 'CANCELLED', 100, 2, ['SHIPPED>CANCELLED']);
  await order('b3', 'u_b', '01911000002', 'CANCELLED', 100, 3, ['SHIPPED>CANCELLED']);
  await order('b4', 'u_b', '01911000002', 'CANCELLED', 100, 4, ['PENDING>CANCELLED']);
  await order('d1', 'u_d1', '01911000003', 'DELIVERED', 200, 5, ['SHIPPED>DELIVERED']);
  for (const n of [1, 2, 3, 4, 5]) await order(`l${n}`, 'u_l', '01911000005', 'DELIVERED', 100, 9 + n, ['SHIPPED>DELIVERED']);
  await order('g1a', null, '01911000010', 'CANCELLED', 250, 6, ['PENDING>CANCELLED'], 'Old Name');
  await order('g1b', null, '+8801911000010', 'DELIVERED', 700, 7, ['SHIPPED>DELIVERED'], '  New Name ');
  await order('g3', null, '01911000003', 'PENDING', 100, 8);
  await order('g4', null, '123', 'PENDING', 100, 8);
  await order('g5', null, '01911000011', 'PENDING', 50, 11);

  await db.query(readFileSync(path.join(migrations, TARGET, 'migration.sql'), 'utf8'));
});
afterAll(async () => {
  await db.end();
  const admin = new pg.Client({ connectionString: mainUrl.href }); await admin.connect(); await admin.query(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`); await admin.end();
});

describe('migration 20261214040000: phone-unique Customers', () => {
  it('normalises every phone and gives phoneKey only to a valid number no other Customer holds (staff never count)', async () => {
    const { rows } = await db.query(`SELECT "id","phone","phoneKey" FROM "User" WHERE "id" LIKE 'u\\_%' ORDER BY "id"`);
    expect(rows).toEqual([
      { id: 'u_a', phone: '01911000001', phoneKey: '01911000001' },
      { id: 'u_b', phone: '01911000002', phoneKey: '01911000002' },
      { id: 'u_bad', phone: '12345', phoneKey: null },
      { id: 'u_c', phone: '01911000004', phoneKey: '01911000004' },
      { id: 'u_d1', phone: '01911000003', phoneKey: null },
      { id: 'u_d2', phone: '01911000003', phoneKey: null },
      { id: 'u_l', phone: '01911000005', phoneKey: '01911000005' },
      { id: 'u_none', phone: null, phoneKey: null },
      { id: 'u_s', phone: '01911000004', phoneKey: null },
      { id: 'u_x', phone: '01911000006', phoneKey: '01911000006' },
    ]);
  });

  it('never merges Customers that share a phone: both stay, keep their own orders and are reported', async () => {
    expect((await db.query(`SELECT "userId", count(*)::int AS n FROM "Order" WHERE "id" = 'd1' GROUP BY 1`)).rows).toEqual([{ userId: 'u_d1', n: 1 }]);
    expect((await db.query(`SELECT count(*)::int AS n FROM "User" WHERE "phone" = '01911000003'`)).rows[0].n).toBe(2);
    expect(notices).toContain('duplicate customer phone 01911000003 held by 2 rows: u_d1, u_d2');
    expect(notices).toContain('1 duplicate customer phone(s) left for a person to merge (see GET /admin/customers/duplicates)');
  });

  it('links guest orders to the Customer with that phone, creates a passwordless one named from the latest shipping address, and leaves shared or invalid phones unlinked', async () => {
    const owner = Object.fromEntries((await db.query(`SELECT "id","userId" FROM "Order" WHERE "id" LIKE 'g%'`)).rows.map((r) => [r.id, r.userId]));
    const g1 = `cg${(await db.query(`SELECT md5('01911000010') AS h`)).rows[0].h}`; const g5 = `cg${(await db.query(`SELECT md5('01911000011') AS h`)).rows[0].h}`;
    expect(owner).toEqual({ g1a: g1, g1b: g1, g2: 'u_a', g3: null, g4: null, g5 });
    expect((await db.query(`SELECT "id","name","phone","phoneKey","email","passwordHash","isStaff" FROM "User" WHERE "id" LIKE 'cg%' ORDER BY "phone"`)).rows).toEqual([
      { id: g1, name: 'New Name', phone: '01911000010', phoneKey: '01911000010', email: null, passwordHash: null, isStaff: false },
      { id: g5, name: 'Customer', phone: '01911000011', phoneKey: '01911000011', email: null, passwordHash: null, isStaff: false },
    ]);
  });

  it('counts delivered, returned (cancelled after SHIPPED) and rejected (cancelled while PENDING) orders from the status history and derives the tag', async () => {
    const { rows } = await db.query(`SELECT "id","ordersCount" AS orders,"deliveredCount" AS delivered,"returnedCount" AS returned,"rejectedCount" AS rejected,"totalSpent"::float AS spent,"lastOrderAt" AS last,"tag" FROM "User" WHERE "ordersCount" > 0 OR "id" = 'u_x' ORDER BY "id"`);
    const day = (d: number) => new Date(`2026-01-${String(d).padStart(2, '0')}T10:00:00Z`);
    const got = Object.fromEntries(rows.map(({ id, ...r }) => [id.startsWith('cg') ? (r.orders === 2 ? 'g1' : 'g5') : id, r]));
    expect(got).toEqual({
      u_a: { orders: 4, delivered: 2, returned: 1, rejected: 0, spent: 1500, last: day(9), tag: 'REGULAR' },
      u_b: { orders: 4, delivered: 1, returned: 2, rejected: 1, spent: 100, last: day(4), tag: 'RISKY' },
      u_d1: { orders: 1, delivered: 1, returned: 0, rejected: 0, spent: 200, last: day(5), tag: 'NEW' },
      u_l: { orders: 5, delivered: 5, returned: 0, rejected: 0, spent: 500, last: day(14), tag: 'LOYAL' },
      g1: { orders: 2, delivered: 1, returned: 0, rejected: 1, spent: 700, last: day(7), tag: 'NEW' },
      g5: { orders: 1, delivered: 0, returned: 0, rejected: 0, spent: 0, last: day(11), tag: 'NEW' },
      u_x: { orders: 0, delivered: 0, returned: 0, rejected: 0, spent: 0, last: null, tag: 'NEW' },
    });
  });

  it('keeps one Customer per phone from now on, lets a Customer exist without an email, and leaves staff outside the rule', async () => {
    await expect(db.query(`INSERT INTO "User" ("id","name","phone","phoneKey","updatedAt") VALUES ('u_again','Again','01911000001','01911000001',now())`)).rejects.toThrow(/duplicate key|unique/i);
    await db.query(`INSERT INTO "User" ("id","name","phone","phoneKey","updatedAt") VALUES ('u_no_email','No Email','01911000099','01911000099',now())`);
    expect((await db.query(`SELECT "email" FROM "User" WHERE "id" = 'u_no_email'`)).rows[0].email).toBeNull();
    expect((await db.query(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'ProductReview' AND column_name = 'email'`)).rows[0].is_nullable).toBe('YES');
  });
});
