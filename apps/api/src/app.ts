import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { authRoutes } from './core/auth.js';
import { AppError, mapDbError } from './core/errors.js';
import { orgRoutes } from './modules/org/routes.js';
import { catalogRoutes } from './modules/catalog/routes.js';
import { inventoryRoutes } from './modules/inventory/routes.js';
import { countRoutes } from './modules/counts/routes.js';
import { storageRoutes } from './modules/storage/routes.js';
import { barcodeRoutes } from './modules/barcode/routes.js';
import { dashboardRoutes } from './modules/dashboard/routes.js';
import { reportRoutes } from './modules/reports/routes.js';
import { disposalRoutes } from './modules/disposal/routes.js';
import { attachmentRoutes } from './modules/attachments/routes.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { transferRoutes } from './modules/transfers/routes.js';
import { procurementRoutes } from './modules/procurement/routes.js';
import { recallRoutes } from './modules/recalls/routes.js';
import { shiftRoutes } from './modules/shifts/routes.js';
import { forecastRoutes } from './modules/forecast/routes.js';
import { assistantRoutes } from './modules/assistant/routes.js';
import { adminRoutes } from './modules/admin/routes.js';
import { reportCenterRoutes } from './modules/reports/catalog.js';
import { excelRoutes } from './modules/reports/excel.js';
import { shelfRoutes } from './modules/shelves/routes.js';
import { db, sql } from './db.js';

export async function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { level: 'info' }, trustProxy: true, bodyLimit: 8 * 1024 * 1024 });
  await app.register(helmet, { contentSecurityPolicy: false }); // CSP تُضبط في Nginx للواجهة
  await app.register(cookie);
  // جسم JSON فارغ في طلبات الإجراءات (مثل «إرسال» و«اعتماد») يُعامل ككائن فارغ
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = String(body ?? '').trim();
    if (!text) return done(null, {});
    try { done(null, JSON.parse(text)); } catch { done(new AppError(400, 'bad_json', 'صيغة البيانات المرسلة غير صحيحة'), undefined); }
  });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });

  // حماية CSRF: الطلبات المعدِّلة يجب أن تحمل ترويسة لا تستطيع النماذج العابرة للمواقع إرسالها
  app.addHook('onRequest', async (req) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers['x-madad-client'] !== 'web') {
      throw new AppError(403, 'csrf', 'طلب غير موثوق');
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'validation', message: err.issues[0]?.message ?? 'مدخلات غير صالحة',
        fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } });
    }
    const mapped = err instanceof AppError ? err : mapDbError(err);
    if (mapped) return reply.status(mapped.status).send({ error: { code: mapped.code, message: mapped.message, details: mapped.details } });
    if (err.statusCode >= 400 && err.statusCode < 500 && err.statusCode !== 429)
      return reply.status(err.statusCode).send({ error: { code: err.statusCode === 413 ? 'too_large' : 'bad_request', message: err.statusCode === 413 ? 'حجم البيانات أكبر من المسموح (الحد 3 ميغابايت للملف)' : 'طلب غير صالح' } });
    if (err.statusCode === 429) return reply.status(429).send({ error: { code: 'rate_limited', message: 'محاولات كثيرة؛ انتظر قليلاً' } });
    req.log.error(err);
    return reply.status(500).send({ error: { code: 'internal', message: 'حدث خطأ غير متوقع، ولم تُحفظ العملية' } });
  });

  // فحص الصحة: يتأكد أن حساب التطبيق يتصل بقاعدة البيانات فعلاً
  app.get('/api/health', async (_req, reply) => {
    try {
      const r = await sql<{ n: number }>`SELECT count(*)::int AS n FROM midad.permissions`.execute(db);
      return { ok: true, db: true, permissions: r.rows[0].n };
    } catch { return reply.status(503).send({ ok: false, db: false }); }
  });
  await app.register(authRoutes);
  await app.register(orgRoutes);
  for (const r of [catalogRoutes, inventoryRoutes, countRoutes, storageRoutes, barcodeRoutes, dashboardRoutes, reportRoutes, disposalRoutes, attachmentRoutes, notificationRoutes, transferRoutes, procurementRoutes, recallRoutes, shiftRoutes, forecastRoutes, assistantRoutes, adminRoutes, reportCenterRoutes, excelRoutes, shelfRoutes]) await app.register(r);
  return app;
}
