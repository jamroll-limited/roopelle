import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The order lifecycle arrives with migration 20261214090000. This builds the schema as it was before it in a scratch
 * database, fills it with orders in every old status (and the histories a long-lived shop has) and runs the migration, so
 * the old -> new mapping is proven on data, not only on a fresh install.
 */
const TARGET = '20261214090000_order_status_cancel';
const migrations = path.resolve(import.meta.dirname, '../prisma/migrations');
const mainUrl = new URL(process.env.DATABASE_URL!);
const scratchName = `${mainUrl.pathname.slice(1)}_ost`;
const scratchUrl = new URL(mainUrl); scratchUrl.pathname = `/${scratchName}`;
const NEW_STATUSES = ['PENDING', 'REJECTED', 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'CANCELLED'];

let db: pg.Client; let totalsBefore: string;
/** One order in an old status; `history` lists status changes as 'FROM>TO'; `logs` the same as Order log status rows. */
const order = async (id: string, status: string, o: { payment?: string; method?: string; reject?: string; history?: string[]; logs?: string[] } = {}) => {
  await db.query(`INSERT INTO "Order" ("id","email","phone","paymentMethod","paymentStatus","rejectReason","subtotal","grandTotal","status","placedAt","updatedAt") VALUES ($1,'o@test.local','01911000001',$2,$3::"PaymentStatus",$4,$5,$5,$6::"OrderStatus",'2026-01-05T10:00:00Z',now())`,
    [id, o.method ?? 'cod', o.payment ?? 'UNPAID', o.reject ?? null, 100 + id.length, status]);
  for (const [i, h] of (o.history ?? []).entries()) { const [from, to] = h.split('>'); await db.query(`INSERT INTO "OrderStatusHistory" ("id","orderId","fromStatus","toStatus","createdAt") VALUES ($1,$2,$3::"OrderStatus",$4::"OrderStatus",$5)`, [`${id}_h${i}`, id, from || null, to, new Date(Date.UTC(2026, 0, 5, 10, i))]); }
  for (const [i, h] of (o.logs ?? []).entries()) { const [from, to] = h.split('>'); await db.query(`INSERT INTO "OrderLog" ("id","orderId","field","fromValue","toValue") VALUES ($1,$2,'status',$3,$4)`, [`${id}_l${i}`, id, from, to]); }
};
const status = async (id: string) => (await db.query(`SELECT "status"::text AS s FROM "Order" WHERE "id" = $1`, [id])).rows[0].s as string;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: mainUrl.href }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`); await admin.query(`CREATE DATABASE "${scratchName}"`); await admin.end();
  db = new pg.Client({ connectionString: scratchUrl.href }); await db.connect();

  const folders = readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  expect(folders).toContain(TARGET);
  for (const f of folders.filter((n) => n < TARGET)) await db.query(readFileSync(path.join(migrations, f, 'migration.sql'), 'utf8'));
  expect((await db.query(`SELECT enum_range(NULL::"OrderStatus")::text AS r`)).rows[0].r).toContain('AWAITING_PAYMENT');

  await order('pend', 'PENDING');
  await order('await', 'AWAITING_PAYMENT', { method: 'sslcommerz', payment: 'PENDING', history: ['>AWAITING_PAYMENT', 'AWAITING_PAYMENT>PENDING'], logs: ['PENDING>AWAITING_PAYMENT'] });
  await order('proc', 'PROCESSING', { history: ['PENDING>PROCESSING'], logs: ['PENDING>PROCESSING'] });
  await order('conf', 'CONFIRMED', { history: ['PENDING>CONFIRMED'] });
  await order('pack', 'PACKED', { history: ['CONFIRMED>PACKED'] });
  await order('ship', 'SHIPPED', { history: ['PACKED>SHIPPED'], logs: ['PACKED>SHIPPED'] });
  await order('deliv', 'DELIVERED', { payment: 'PAID', history: ['SHIPPED>DELIVERED'], logs: ['SHIPPED>DELIVERED'] });
  await order('fail', 'FAILED', { method: 'sslcommerz', payment: 'FAILED', history: ['PENDING>FAILED'] });
  await order('refd', 'REFUNDED', { payment: 'REFUNDED', history: ['SHIPPED>DELIVERED', 'DELIVERED>REFUNDED'], logs: ['DELIVERED>REFUNDED'] });
  await order('refc', 'REFUNDED', { payment: 'REFUNDED', history: ['PROCESSING>REFUNDED'] });
  await order('refn', 'REFUNDED', { payment: 'REFUNDED' });
  await order('retn', 'CANCELLED', { history: ['PACKED>SHIPPED', 'SHIPPED>CANCELLED'], logs: ['SHIPPED>CANCELLED'] });
  await order('rejp', 'CANCELLED', { history: ['PENDING>CANCELLED'], logs: ['PENDING>CANCELLED'] });
  await order('rejr', 'CANCELLED', { reject: 'Customer unreachable' });
  await order('canc', 'CANCELLED', { history: ['CONFIRMED>CANCELLED'] });
  await order('cancp', 'CANCELLED', { history: ['PROCESSING>CANCELLED'], logs: ['PROCESSING>CANCELLED'] });
  await db.query(`INSERT INTO "OrderLog" ("id","orderId","field","fromValue","toValue") VALUES ('note_1','ship','note','SHIPPED','SHIPPED')`);
  await db.query(`INSERT INTO "User" ("id","email","name","ordersCount","deliveredCount","returnedCount","rejectedCount","updatedAt") VALUES ('u_c','c@test.local','C',9,4,2,1,now())`);
  totalsBefore = JSON.stringify((await db.query(`SELECT "id","subtotal"::text,"grandTotal"::text,"paymentStatus"::text FROM "Order" ORDER BY "id"`)).rows);

  await db.query(readFileSync(path.join(migrations, TARGET, 'migration.sql'), 'utf8'));
});
afterAll(async () => {
  await db.end();
  const admin = new pg.Client({ connectionString: mainUrl.href }); await admin.connect(); await admin.query(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`); await admin.end();
});

describe('migration 20261214090000: order lifecycle statuses', () => {
  it('maps every old Order status to a new one', async () => {
    const got: Record<string, string> = {};
    for (const id of ['pend', 'await', 'proc', 'conf', 'pack', 'ship', 'deliv', 'fail', 'refd', 'refc', 'refn', 'retn', 'rejp', 'rejr', 'canc', 'cancp']) got[id] = await status(id);
    expect(got).toEqual({
      pend: 'PENDING', await: 'PENDING', proc: 'CONFIRMED', conf: 'CONFIRMED', pack: 'PACKED', ship: 'HANDED_OVER', deliv: 'DELIVERED',
      fail: 'CANCELLED',
      refd: 'DELIVERED', refc: 'CONFIRMED', refn: 'CANCELLED', // a refund goes back to the status before it, else Cancelled
      retn: 'RETURNED', rejp: 'REJECTED', rejr: 'REJECTED', canc: 'CANCELLED', cancp: 'CANCELLED',
    });
  });

  it('leaves no old status value in the type or in any row, and the columns use the new type', async () => {
    expect((await db.query(`SELECT enumlabel FROM pg_enum WHERE enumtypid = '"OrderStatus"'::regtype ORDER BY enumsortorder`)).rows.map((r) => r.enumlabel)).toEqual(NEW_STATUSES);
    const cols = (await db.query(`SELECT table_name, column_name, udt_name FROM information_schema.columns WHERE (table_name = 'Order' AND column_name = 'status') OR (table_name = 'OrderStatusHistory' AND column_name IN ('fromStatus','toStatus'))`)).rows;
    expect(cols).toHaveLength(3);
    for (const c of cols) expect(c.udt_name).toBe('OrderStatus');
    const old = `('AWAITING_PAYMENT','PROCESSING','SHIPPED','REFUNDED','FAILED')`;
    expect((await db.query(`SELECT count(*)::int AS n FROM "Order" WHERE "status"::text IN ${old}`)).rows[0].n).toBe(0);
    expect((await db.query(`SELECT count(*)::int AS n FROM "OrderStatusHistory" WHERE "fromStatus"::text IN ${old} OR "toStatus"::text IN ${old}`)).rows[0].n).toBe(0);
    expect((await db.query(`SELECT count(*)::int AS n FROM "OrderLog" WHERE "field" = 'status' AND ("fromValue" IN ${old} OR "toValue" IN ${old})`)).rows[0].n).toBe(0);
    expect((await db.query(`SELECT column_default FROM information_schema.columns WHERE table_name = 'Order' AND column_name = 'status'`)).rows[0].column_default).toContain("'PENDING'");
  });

  it('keeps every order, its totals and its payment status; Customer counters are untouched', async () => {
    expect((await db.query(`SELECT count(*)::int AS n FROM "Order"`)).rows[0].n).toBe(16);
    expect(JSON.stringify((await db.query(`SELECT "id","subtotal"::text,"grandTotal"::text,"paymentStatus"::text FROM "Order" ORDER BY "id"`)).rows)).toBe(totalsBefore);
    expect((await db.query(`SELECT "paymentStatus"::text AS p FROM "Order" WHERE "id" IN ('fail','refd')`)).rows.map((r) => r.p).sort()).toEqual(['FAILED', 'REFUNDED']);
    expect((await db.query(`SELECT "ordersCount","deliveredCount","returnedCount","rejectedCount" FROM "User" WHERE "id" = 'u_c'`)).rows[0]).toEqual({ ordersCount: 9, deliveredCount: 4, returnedCount: 2, rejectedCount: 1 });
  });

  it('maps the status history and the Order log status rows the same way, and keeps the rows', async () => {
    const hist = async (id: string) => (await db.query(`SELECT "fromStatus"::text AS f, "toStatus"::text AS t FROM "OrderStatusHistory" WHERE "orderId" = $1 ORDER BY "createdAt", "id"`, [id])).rows.map((r) => `${r.f ?? ''}>${r.t}`);
    expect(await hist('await')).toEqual(['>PENDING', 'PENDING>PENDING']);
    expect(await hist('proc')).toEqual(['PENDING>CONFIRMED']);
    expect(await hist('ship')).toEqual(['PACKED>HANDED_OVER']);
    expect(await hist('deliv')).toEqual(['HANDED_OVER>DELIVERED']);
    expect(await hist('fail')).toEqual(['PENDING>CANCELLED']);
    expect(await hist('refd')).toEqual(['HANDED_OVER>DELIVERED', 'DELIVERED>DELIVERED']);
    expect(await hist('refc')).toEqual(['CONFIRMED>CONFIRMED']);
    expect(await hist('retn')).toEqual(['PACKED>HANDED_OVER', 'HANDED_OVER>RETURNED']);
    expect(await hist('rejp')).toEqual(['PENDING>REJECTED']);
    expect(await hist('canc')).toEqual(['CONFIRMED>CANCELLED']);
    expect(await hist('cancp')).toEqual(['CONFIRMED>CANCELLED']);
    const log = async (id: string) => (await db.query(`SELECT "field","fromValue","toValue" FROM "OrderLog" WHERE "orderId" = $1 ORDER BY "id"`, [id])).rows.map((r) => `${r.field}:${r.fromValue}>${r.toValue}`);
    expect(await log('await')).toEqual(['status:PENDING>PENDING']);
    expect(await log('retn')).toEqual(['status:HANDED_OVER>RETURNED']);
    expect(await log('rejp')).toEqual(['status:PENDING>REJECTED']);
    expect(await log('refd')).toEqual(['status:DELIVERED>DELIVERED']);
    expect(await log('ship')).toEqual(['note:SHIPPED>SHIPPED', 'status:PACKED>HANDED_OVER']); // a non-status row is not a status
  });

  it('adds the default cancel reasons, and never overwrites an edited list', async () => {
    const read = async () => (await db.query(`SELECT "value" FROM "Setting" WHERE "key" = 'order.cancelReasons'`)).rows[0].value as string[];
    expect(await read()).toEqual(['Customer asked to cancel', 'Customer unreachable', 'Out of stock', 'Item damaged or expired', 'Delivery not possible to this address', 'Duplicate order']);
    await db.query(`UPDATE "Setting" SET "value" = '["Only this"]'::jsonb WHERE "key" = 'order.cancelReasons'`);
    const sql = readFileSync(path.join(migrations, TARGET, 'migration.sql'), 'utf8');
    await db.query(sql.slice(sql.indexOf('INSERT INTO "Setting"')));
    expect(await read()).toEqual(['Only this']);
  });
});
