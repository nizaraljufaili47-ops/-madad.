// إعداد قاعدة مُدارة (مثل Neon عبر Vercel) أثناء البناء: إنشاء دور التطبيق، الترحيلات، والبذر عند الطلب.
// لا يعمل إلا إذا ضُبط APP_DB_PASSWORD (أي بيئة مُدارة)؛ في غير ذلك لا يفعل شيئاً.
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'node:child_process';
import { resolveDbUrls } from '../config.js';

const { owner, managed } = resolveDbUrls();
if (!managed) { console.log('ليست بيئة مُدارة؛ تخطي الإعداد'); process.exit(0); }
const pw = process.env.APP_DB_PASSWORD!;
if (pw.length < 16) throw new Error('APP_DB_PASSWORD يجب ألا يقل عن 16 حرفاً');
const c = new pg.Client({ connectionString: owner }); await c.connect();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const exists = (await c.query("SELECT 1 FROM pg_roles WHERE rolname='midad_app'")).rowCount;
await c.query(`${exists ? 'ALTER' : 'CREATE'} ROLE midad_app LOGIN PASSWORD ${lit(pw)}`);
await c.query('CREATE SCHEMA IF NOT EXISTS midad');
await c.end();
console.log('دور التطبيق جاهز');
execSync('npx tsx src/scripts/migrate.ts', { stdio: 'inherit' });
if (process.env.SEED_DEMO === 'true') execSync('npx tsx src/scripts/seed.ts', { stdio: 'inherit' });
else execSync('npx tsx src/scripts/seed.ts --no-demo', { stdio: 'inherit' });
