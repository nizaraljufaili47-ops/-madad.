import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequest, NotFound } from '../../core/errors.js';
import { assertBranch, nextNumber, optText, pickBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';
import { post } from '../inventory/routes.js';

export async function countRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const load = async (tx: any, id: string) => {
    const c = await tx.selectFrom('stock_counts').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c) throw NotFound('جلسة الجرد غير موجودة');
    return c;
  };

  app.get('/api/counts', auth, async (req) => {
    requirePermission(req, 'counts.perform');
    const { branchId } = z.object({ branchId: uuid.optional() }).parse(req.query);
    const b = pickBranch(req, branchId);
    return withTenant(tenant(req), async (tx) => {
      let q = tx.selectFrom('stock_counts as c').innerJoin('branches as br', 'br.id', 'c.branch_id').innerJoin('users as u', 'u.id', 'c.started_by')
        .select(['c.id', 'c.number', 'c.status', 'c.scope', 'c.is_blind', 'c.started_at', 'c.approved_at', 'br.name_ar as branch_name', 'u.full_name_ar as started_by_name',
          sql<number>`(SELECT count(*)::int FROM midad.stock_count_lines l WHERE l.count_id = c.id)`.as('lines'),
          sql<number>`(SELECT count(*)::int FROM midad.stock_count_lines l WHERE l.count_id = c.id AND l.counted_qty IS NOT NULL)`.as('counted'),
          sql<number>`(SELECT count(*)::int FROM midad.stock_count_lines l WHERE l.count_id = c.id AND l.variance <> 0)`.as('variances')])
        .orderBy('c.started_at', 'desc').limit(50);
      if (b) q = q.where('c.branch_id', '=', b); else if (req.auth!.branchScope) q = q.where('c.branch_id', 'in', req.auth!.branchScope);
      return { items: await q.execute() };
    });
  });

  app.post('/api/counts', auth, async (req) => {
    requirePermission(req, 'counts.perform');
    const b = z.object({ branchId: uuid, medicineIds: z.array(uuid).max(500).optional(), isBlind: z.boolean().default(true), notes: optText(300) }).parse(req.body);
    assertBranch(req, b.branchId);
    return withTenant(tenant(req), async (tx) => {
      const open = await tx.selectFrom('stock_counts').select('number').where('branch_id', '=', b.branchId).where('status', 'in', ['in_progress', 'submitted']).executeTakeFirst();
      if (open) throw BadRequest(`توجد جلسة جرد مفتوحة لهذا الفرع (${open.number}). أكملها أو ألغها أولاً`);
      const number = await nextNumber(tx, req.auth!.institutionId!, 'stock_count', 'CNT');
      const c = await tx.insertInto('stock_counts').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, number,
        scope: b.medicineIds?.length ? 'partial' : 'full', is_blind: b.isBlind, started_by: req.auth!.userId, notes: b.notes }).returning(['id', 'number']).executeTakeFirstOrThrow();
      let lines = tx.selectFrom('stock_balances as sb').innerJoin('batches as bt', 'bt.id', 'sb.batch_id')
        .select(['sb.batch_id', 'sb.location_id', 'sb.qty_on_hand']).where('sb.branch_id', '=', b.branchId).where('sb.qty_on_hand', '>', 0);
      if (b.medicineIds?.length) lines = lines.where('bt.medicine_id', 'in', b.medicineIds);
      const rows = await lines.execute();
      if (!rows.length) throw BadRequest('لا توجد أرصدة لجردها في هذا الفرع');
      await tx.insertInto('stock_count_lines').values(rows.map((r) => ({ institution_id: req.auth!.institutionId, count_id: c.id, batch_id: r.batch_id,
        location_id: r.location_id, system_qty: r.qty_on_hand }))).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'count_start', entityType: 'stock_count', entityId: c.id, after: { ...b, lines: rows.length } });
      return { ...c, lines: rows.length };
    });
  });

  app.get('/api/counts/:id', auth, async (req) => {
    requirePermission(req, 'counts.perform');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const c = await load(tx, id);
      assertBranch(req, c.branch_id);
      const showSystem = !c.is_blind || c.status !== 'in_progress' || req.auth!.permissions.has('counts.approve');
      const lines = await tx.selectFrom('stock_count_lines as l').innerJoin('batches as b', 'b.id', 'l.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
        .innerJoin('storage_locations as loc', 'loc.id', 'l.location_id').leftJoin('users as u', 'u.id', 'l.counted_by')
        .select(['l.id', 'l.counted_qty', 'l.variance', 'l.variance_reason', 'l.counted_at', 'l.system_qty', 'b.batch_no', 'b.exp_date', 'm.name_ar as medicine_name',
          'm.code', 'm.unit', 'loc.name_ar as location_name', 'u.full_name_ar as counted_by_name'])
        .where('l.count_id', '=', id).orderBy('loc.name_ar').orderBy('m.name_ar').execute();
      return { count: c, showSystem, lines: showSystem ? lines : lines.map(({ system_qty, variance, ...r }) => r) };
    });
  });

  app.patch('/api/counts/:id/lines/:lineId', auth, async (req) => {
    requirePermission(req, 'counts.perform');
    const p = z.object({ id: uuid, lineId: uuid }).parse(req.params);
    const b = z.object({ countedQty: z.coerce.number().min(0, 'لا يمكن أن تكون الكمية سالبة').max(10_000_000), varianceReason: optText(300) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const c = await load(tx, p.id);
      assertBranch(req, c.branch_id);
      if (c.status !== 'in_progress') throw BadRequest('الجرد لم يعد قابلاً للتعديل');
      const r = await tx.updateTable('stock_count_lines').set({ counted_qty: b.countedQty, variance_reason: b.varianceReason, counted_by: req.auth!.userId, counted_at: new Date() })
        .where('id', '=', p.lineId).where('count_id', '=', p.id).returning(['id']).executeTakeFirst();
      if (!r) throw NotFound('البند غير موجود');
      return { ok: true };
    });
  });

  app.post('/api/counts/:id/submit', auth, async (req) => {
    requirePermission(req, 'counts.perform');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const c = await load(tx, id); assertBranch(req, c.branch_id);
      if (c.status !== 'in_progress') throw BadRequest('لا يمكن إرسال هذا الجرد');
      const missing = await tx.selectFrom('stock_count_lines').select(sql<number>`count(*)::int`.as('n')).where('count_id', '=', id).where('counted_qty', 'is', null).executeTakeFirstOrThrow();
      if (missing.n) throw BadRequest(`لم يُعدّ ${missing.n} بنداً بعد`);
      const noReason = await tx.selectFrom('stock_count_lines').select(sql<number>`count(*)::int`.as('n')).where('count_id', '=', id)
        .where('variance', '<>', 0).where((eb) => eb.or([eb('variance_reason', 'is', null), eb('variance_reason', '=', '')])).executeTakeFirstOrThrow();
      if (noReason.n) throw BadRequest(`يوجد ${noReason.n} بنداً بفرق دون سبب. اكتب سبب كل فرق`);
      await tx.updateTable('stock_counts').set({ status: 'submitted' }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'count_submit', entityType: 'stock_count', entityId: id });
      return { ok: true };
    });
  });

  // الاعتماد: ترحيل الفروقات كحركات تسوية موثقة
  app.post('/api/counts/:id/approve', auth, async (req) => {
    requirePermission(req, 'counts.approve');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const c = await load(tx, id); assertBranch(req, c.branch_id);
      if (c.status !== 'submitted') throw BadRequest('يمكن اعتماد الجرد بعد إرساله فقط');
      const lines = await tx.selectFrom('stock_count_lines as l').innerJoin('stock_balances as sb', (j) => j.onRef('sb.batch_id', '=', 'l.batch_id').onRef('sb.location_id', '=', 'l.location_id'))
        .innerJoin('batches as b', 'b.id', 'l.batch_id').select(['l.id', 'l.batch_id', 'l.location_id', 'l.system_qty', 'l.counted_qty', 'l.variance', 'l.variance_reason', 'sb.qty_on_hand', 'b.batch_no'])
        .where('l.count_id', '=', id).where('l.variance', '<>', 0).execute();
      const changed = lines.filter((l) => Number(l.qty_on_hand) !== Number(l.system_qty));
      if (changed.length) throw new AppError(409, 'stale_count', `تغيّر رصيد ${changed.map((l) => l.batch_no).join('، ')} بعد بدء الجرد بسبب حركات جديدة. أعد عدّ هذه البنود في جلسة جديدة`);
      for (const l of lines) await post(tx, { batchId: l.batch_id, locationId: l.location_id, type: 'count_adjustment', delta: Number(l.variance),
        reason: `جرد ${c.number}: ${l.variance_reason}`, refType: 'stock_count', refId: id, refLineId: l.id });
      await tx.updateTable('stock_counts').set({ status: 'posted', approved_by: req.auth!.userId, approved_at: new Date() }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'count_approve', entityType: 'stock_count', entityId: id, after: { adjustments: lines.length } });
      return { ok: true, adjustments: lines.length };
    });
  });

  app.post('/api/counts/:id/return', auth, async (req) => {
    requirePermission(req, 'counts.approve');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const c = await load(tx, id); assertBranch(req, c.branch_id);
      if (c.status !== 'submitted') throw BadRequest('يمكن إعادة الجرد المرسل فقط');
      await tx.updateTable('stock_counts').set({ status: 'in_progress' }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'count_return', entityType: 'stock_count', entityId: id });
      return { ok: true };
    });
  });

  app.post('/api/counts/:id/cancel', auth, async (req) => {
    requirePermission(req, 'counts.perform');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const c = await load(tx, id); assertBranch(req, c.branch_id);
      if (!['in_progress', 'submitted'].includes(c.status)) throw BadRequest('لا يمكن إلغاء جرد معتمد');
      await tx.updateTable('stock_counts').set({ status: 'cancelled' }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'count_cancel', entityType: 'stock_count', entityId: id });
      return { ok: true };
    });
  });
}
