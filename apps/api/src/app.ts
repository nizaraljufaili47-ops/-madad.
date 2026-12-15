import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { authRoutes } from './core/auth.js';
import { AppError, mapDbError } from './core/errors.js';
import { orgRoutes } from './modules/org/routes.js';
import { db, sql } from './db.js';

export async function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { level: 'info' }, trustProxy: true, bodyLimit: 5 * 1024 * 1024 });
  await app.register(helmet, { contentSecurityPolicy: false }); // CSP تُضبط في Nginx للواجهة
  await app.register(cookie);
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
  return app;
}
