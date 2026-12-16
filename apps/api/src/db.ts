import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { config } from './config.js';

// numeric يبقى نصاً لتفادي أخطاء الفاصلة العائمة؛ يُحوَّل عند العرض فقط
pg.types.setTypeParser(1700, (v) => v);
pg.types.setTypeParser(20, (v) => Number(v)); // bigint ids
pg.types.setTypeParser(1082, (v) => v); // date يبقى YYYY-MM-DD دون تحويل منطقة زمنية

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: process.env.VERCEL ? 3 : 20 });
// المخطط محدد صراحة في كل استعلام (لا نعتمد على إعدادات الجلسة لأن مجمّعات الاتصال في الاستضافة لا تحفظها)
export const db = new Kysely<any>({ dialect: new PostgresDialect({ pool }) }).withSchema('midad');

export interface TenantContext { userId: string; institutionId: string | null; platformAdmin?: boolean }

// كل عملية على بيانات مؤسسة تمر هنا: Transaction + سياق RLS محلي لها فقط
export async function withTenant<T>(ctx: TenantContext, fn: (tx: Transaction<any>) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.user_id', ${ctx.userId}, true),
                     set_config('app.institution_id', ${ctx.institutionId ?? ''}, true),
                     set_config('app.platform_admin', ${ctx.platformAdmin ? 'on' : 'off'}, true),
                     set_config('search_path', 'midad, public', true),
                     set_config('timezone', 'Asia/Muscat', true)`.execute(tx);
    return fn(tx);
  });
}
export { sql };
