import 'dotenv/config';

// يدعم بيئتين:
// 1) خادم عادي: DATABASE_URL (حساب التطبيق) + DATABASE_OWNER_URL (الترحيلات)
// 2) استضافة مُدارة (Vercel + Neon): المزوّد يحقن DATABASE_URL بحساب المالك، ونحن نضبط APP_DB_PASSWORD
//    فيُشتق اتصال التطبيق بحساب midad_app الخاضع لـ RLS من الرابط نفسه.
function withCredentials(url: string, user: string, password: string) {
  const u = new URL(url); u.username = user; u.password = password; return u.toString();
}
export function resolveDbUrls() {
  const appPw = process.env.APP_DB_PASSWORD;
  const injected = process.env.DATABASE_URL;
  if (!injected) throw new Error('متغير البيئة DATABASE_URL غير مضبوط');
  if (appPw) {
    const owner = process.env.DATABASE_OWNER_URL ?? process.env.DATABASE_URL_UNPOOLED ?? injected;
    return { app: process.env.APP_DATABASE_URL ?? withCredentials(injected, 'midad_app', appPw), owner, managed: true };
  }
  return { app: injected, owner: process.env.DATABASE_OWNER_URL, managed: false };
}
const urls = resolveDbUrls();
export const config = {
  databaseUrl: urls.app,
  ownerUrl: urls.owner,
  managedDb: urls.managed,
  port: Number(process.env.PORT ?? 4000),
  isProd: process.env.NODE_ENV === 'production' || !!process.env.VERCEL,
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),
  sessionIdleMinutes: Number(process.env.SESSION_IDLE_MINUTES ?? 120),
};
