import { execSync } from 'node:child_process';
import pg from 'pg';
import './env.js';

export default async function () {
  const url = process.env.DATABASE_URL!;
  if (!/_test(\?|$)/.test(url)) throw new Error('Refusing to reset a database whose name does not end in _test');
  execSync('npx prisma migrate deploy', { env: process.env, stdio: 'pipe' });
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const t = await c.query(`select tablename from pg_tables where schemaname='public' and tablename <> '_prisma_migrations'`);
  await c.query(`truncate ${t.rows.map((r) => `"${r.tablename}"`).join(',')} cascade`);
  await c.end();
  execSync('npx tsx prisma/seed.ts', { env: process.env, stdio: 'pipe' });
}
