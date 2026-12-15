import 'dotenv/config';
function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`متغير البيئة ${name} غير مضبوط`);
  return v;
}
export const config = {
  databaseUrl: req('DATABASE_URL'),
  ownerUrl: process.env.DATABASE_OWNER_URL,
  port: Number(process.env.PORT ?? 4000),
  isProd: process.env.NODE_ENV === 'production',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),
  sessionIdleMinutes: Number(process.env.SESSION_IDLE_MINUTES ?? 120),
};
