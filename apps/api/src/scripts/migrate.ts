import 'dotenv/config';
import pg from 'pg';
import { resolveDbUrls } from '../config.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../../../db/migrations');
const url = resolveDbUrls().owner;
if (!url) throw new Error('DATABASE_OWNER_URL غير مضبوط');
const c = new pg.Client({ connectionString: url });
await c.connect();
await c.query('CREATE TABLE IF NOT EXISTS midad.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
const done = new Set((await c.query('SELECT name FROM midad.schema_migrations')).rows.map((r) => r.name));
for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (done.has(f)) continue;
  process.stdout.write(`تطبيق ${f} ... `);
  try {
    await c.query('BEGIN');
    await c.query(readFileSync(join(dir, f), 'utf8'));
    await c.query('INSERT INTO midad.schema_migrations(name) VALUES ($1)', [f]);
    await c.query('COMMIT');
    console.log('تم');
  } catch (e) { await c.query('ROLLBACK'); console.error('فشل'); throw e; }
}
await c.end();
