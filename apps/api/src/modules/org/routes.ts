import type { FastifyInstance } from 'fastify';
import { authenticate, tenant } from '../../core/auth.js';
import { withTenant } from '../../db.js';

// نواة المؤسسة: الفروع المتاحة للمستخدم (تُستخدم في المرشحات من المرحلة الأولى). الإدارة الكاملة في المرحلة الخامسة.
export async function orgRoutes(app: FastifyInstance) {
  app.get('/api/org/branches', { preHandler: authenticate }, async (req) => {
    const scope = req.auth!.branchScope;
    return withTenant(tenant(req), async (tx) => {
      let q = tx.selectFrom('branches').select(['id', 'code', 'name_ar', 'kind', 'governorate']).where('is_active', '=', true).orderBy('name_ar');
      if (scope) q = q.where('id', 'in', scope);
      return { items: await q.execute() };
    });
  });
}
