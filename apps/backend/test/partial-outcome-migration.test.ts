import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { expect, it } from 'vitest';

const target = '20261216000300_backfill_pathao_partial_outcomes';
const migrations = path.resolve(import.meta.dirname, '../prisma/migrations');

it('settles only complete Pathao partials once, including multiple orders for one customer', async () => {
  const url = new URL(process.env.DATABASE_URL!);
  const admin = new pg.Client({ connectionString: url.href });
  const name = `partial_${randomUUID()}`;
  url.pathname = `/${name}`;
  const db = new pg.Client({ connectionString: url.href });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    await db.connect();
    for (const folder of readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name < target).map((e) => e.name).sort()) {
      await db.query(readFileSync(path.join(migrations, folder, 'migration.sql'), 'utf8'));
    }
    await db.query(`
      INSERT INTO "User" (id, name, "totalSpent", "deliveredCount", "updatedAt") VALUES ('buyer', 'Buyer', 2000, 8, now());
      INSERT INTO "Order" (id, "userId", phone, status, "paymentMethod", "paymentStatus", subtotal, "discountTotal", "shippingTotal", "packagingTotal", "taxTotal", "grandTotal", "outcomeTotal", "updatedAt")
      SELECT id, 'buyer', '01712345678', 'PARTIAL_DELIVERY', CASE WHEN id = 'online' THEN 'stripe' ELSE 'cod' END,
        'PAID', 200.02, 30.02, 70, 2, 4, 246, CASE WHEN id = 'settled' THEN 88 END, now()
      FROM unnest(ARRAY['cod', 'online', 'unknown', 'returned', 'delivered', 'invalid', 'settled', 'local']) AS orders(id);
      INSERT INTO "Consignment" (id, "orderId", state, "consignmentId", "updatedAt")
      SELECT id, id, 'BOOKED', id, now() FROM "Order" WHERE id <> 'local';
      INSERT INTO "Payment" (id, "orderId", provider, status, amount, "updatedAt")
      SELECT id, id, "paymentMethod", 'PAID', 246, now() FROM "Order";
      INSERT INTO "OrderItem" (id, "orderId", "productName", "unitPrice", "regularPrice", quantity, "lineTotal", "keptQuantity")
      SELECT id || '-a', id, 'A', 50.01, 50.01, 2, 100.01,
        CASE id WHEN 'returned' THEN 0 WHEN 'delivered' THEN 2 WHEN 'invalid' THEN -1 ELSE 1 END FROM "Order"
      UNION ALL
      SELECT id || '-b', id, 'B', 100.01, 100.01, 1, 100.01,
        CASE id WHEN 'unknown' THEN NULL WHEN 'delivered' THEN 1 WHEN 'invalid' THEN 2 ELSE 0 END FROM "Order";
    `);
    // Half of 100.01 rounds to 50.01; its share of 30.02 rounds to 7.51. All 76.00 of fees remain.
    const backfill = readFileSync(path.join(migrations, target, 'migration.sql'), 'utf8');
    await db.query(backfill);
    await db.query(backfill);
    const rows = await db.query('SELECT o.id, o."outcomeTotal", p.amount FROM "Order" o JOIN "Payment" p ON p."orderId" = o.id ORDER BY o.id');
    expect(rows.rows).toEqual([
      { id: 'cod', outcomeTotal: '118.50', amount: '118.50' },
      { id: 'delivered', outcomeTotal: null, amount: '246.00' },
      { id: 'invalid', outcomeTotal: null, amount: '246.00' },
      { id: 'local', outcomeTotal: null, amount: '246.00' },
      { id: 'online', outcomeTotal: '118.50', amount: '246.00' },
      { id: 'returned', outcomeTotal: null, amount: '246.00' },
      { id: 'settled', outcomeTotal: '88.00', amount: '246.00' },
      { id: 'unknown', outcomeTotal: null, amount: '246.00' },
    ]);
    expect((await db.query(`SELECT "totalSpent", "deliveredCount" FROM "User" WHERE id = 'buyer'`)).rows).toEqual([{ totalSpent: '1745.00', deliveredCount: 8 }]);
  } finally {
    await db.end();
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
  }
}, 60_000);
