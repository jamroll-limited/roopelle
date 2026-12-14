/**
 * Loads the old WooCommerce address redirects into the database.
 *   pnpm --filter @roopelle/backend exec tsx src/scripts/load-redirects.ts <import-report.csv> <woocommerce-redirects.csv> [--dry-run]
 * The import report is `GET /admin/imports/:id/report.csv` from the production import. The address list is docs/admin-upgrade/research/data/woocommerce-redirects.csv.
 * Safe to repeat. Rows that cannot be matched are printed and never guessed.
 */
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';
import { RedirectsService } from '../modules/redirects/redirects.service.js';

const [reportPath, wooPath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!reportPath || !wooPath) { console.error('Usage: load-redirects.ts <import-report.csv> <woocommerce-redirects.csv> [--dry-run]'); process.exit(2); }
const db = new PrismaService(); const redis = new RedisService(); const service = new RedirectsService(db, redis);
let code = 0;
try {
  const [report, woo] = await Promise.all([readFile(reportPath, 'utf8'), readFile(wooPath, 'utf8')]);
  if (process.argv.includes('--dry-run')) {
    const p = await service.plan(report, woo);
    console.log(`Would load ${p.rows.length} redirects (${p.sameSlug} addresses keep their slug and need none)`);
    for (const u of p.unmatched) console.log(`No redirect: ${u.type} ${u.oldUrl} (${u.reason})`);
  } else {
    const r = await service.importFiles(report, woo);
    console.log(`Redirects: ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged; ${r.sameSlug} addresses keep their slug and need none`);
    for (const u of r.unmatched) console.log(`No redirect: ${u.type} ${u.oldUrl} (${u.reason})`);
    await sleep(1500); // lets the storefront refresh call finish
  }
} catch (e) { console.error((e as Error).message); code = 1; } finally { await redis.onModuleDestroy(); await db.$disconnect(); }
process.exit(code);
