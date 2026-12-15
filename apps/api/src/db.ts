import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { config } from './config.js';

// numeric يبقى نصاً لتفادي أخطاء الفاصلة العائمة؛ يُحوَّل عند العرض فقط
pg.types.setTypeParser(1700, (v) => v);
pg.types.setTypeParser(20, (v) => Number(v)); // bigint ids

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
pool.on('connect', (c) => { c.query("SET search_path = midad, public; SET TIME ZONE 'Asia/Muscat'"); });
export const db = new Kysely<any>({ dialect: new PostgresDialect({ pool }) });

export interface TenantContext { userId: string; institutionId: string | null; platformAdmin?: boolean }

// كل عملية على بيانات مؤسسة تمر هنا: Transaction + سياق RLS محلي لها فقط
export async function withTenant<T>(ctx: TenantContext, fn: (tx: Transaction<any>) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.user_id', ${ctx.userId}, true),
                     set_config('app.institution_id', ${ctx.institutionId ?? ''}, true),
                     set_config('app.platform_admin', ${ctx.platformAdmin ? 'on' : 'off'}, true)`.execute(tx);
    return fn(tx);
  });
}
export { sql };
