import { fromMinor, type MerchandiseReportDTO, type MerchandiseRowDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../infra/prisma.service.js';
import type { RangeInput } from './range.js';
import { SOLD_ORDERS } from './sold.js';

/** Return intake and short checks already adjust keptQuantity. Allocate the rounded discount on running kept subtotals so no poisha is lost across lines. */
export async function merchandise(db: PrismaService, { from, to }: Required<RangeInput>): Promise<MerchandiseReportDTO> {
  const rows = await db.$queryRaw<{ kind: string; id: string | null; name: string; units: number; minor: string }[]>(Prisma.sql`
    WITH RECURSIVE sold AS (${SOLD_ORDERS}), kept AS (
      SELECT i.id, i."orderId", i."productId", COALESCE(i."keptQuantity", i.quantity) AS units,
        round(i."lineTotal" * 100 * COALESCE(i."keptQuantity", i.quantity) / i.quantity) AS gross,
        o."discountTotal" AS discount, NULLIF(o.subtotal, 0) AS subtotal
      FROM sold x JOIN "Order" o ON o.id = x.id JOIN "OrderItem" i ON i."orderId" = x.id
      WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day BETWEEN ${from}::date AND ${to}::date
        AND (x.status = 'DELIVERED' OR i."keptQuantity" IS NOT NULL) -- a partial webhook alone confirms no quantities
        AND COALESCE(i."keptQuantity", i.quantity) > 0
    ), running AS (
      SELECT *, sum(gross) OVER (PARTITION BY "orderId" ORDER BY id) AS cumulative FROM kept
    ), products AS (
      SELECT "productId", sum(units) AS units,
        sum(gross - COALESCE(round(discount * cumulative / subtotal) - round(discount * (cumulative - gross) / subtotal), 0)) AS amount
      FROM running GROUP BY 1
    ), ancestors AS (
      SELECT p."productId", pc."categoryId" AS category FROM products p
      LEFT JOIN "ProductCategory" pc ON pc."productId" = p."productId" AND pc."isPrimary"
      UNION
      SELECT a."productId", c."parentId" FROM ancestors a JOIN "Category" c ON c.id = a.category WHERE c."parentId" IS NOT NULL
    )
    SELECT 'brand' AS kind, b.id, COALESCE(b.name, 'No Brand') AS name, sum(s.units)::int AS units, sum(s.amount)::text AS minor
    FROM products s LEFT JOIN "Product" p ON p.id = s."productId" LEFT JOIN "Brand" b ON b.id = p."brandId" GROUP BY b.id, b.name
    UNION ALL
    SELECT 'category', c.id, COALESCE(c.name, 'No primary category'), sum(s.units)::int, sum(s.amount)::text
    FROM products s LEFT JOIN ancestors a ON a."productId" = s."productId" LEFT JOIN "Category" c ON c.id = a.category GROUP BY c.id, c.name`);
  const categories: MerchandiseRowDTO[] = []; const brands: MerchandiseRowDTO[] = [];
  let units = 0; let amount = 0;
  for (const r of rows.sort((a, b) => Number(b.minor) - Number(a.minor) || a.name.localeCompare(b.name))) {
    const row = { id: r.id, name: r.name, units: r.units, value: fromMinor(Number(r.minor)) };
    if (r.kind === 'category') categories.push(row);
    else { brands.push(row); units += r.units; amount += Number(r.minor); }
  }
  return { from, to, categories, brands, totals: { units, value: fromMinor(amount) } };
}
