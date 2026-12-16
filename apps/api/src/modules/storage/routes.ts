import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, NotFound } from '../../core/errors.js';
import { assertBranch, optText, pickBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';
import { setBatchStatus } from '../inventory/routes.js';

export async function storageRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  app.get('/api/storage/locations', auth, async (req) => {
    requirePermission(req, 'storage.record');
    const { branchId } = z.object({ branchId: uuid.optional() }).parse(req.query);
    const b = pickBranch(req, branchId);
    return withTenant(tenant(req), async (tx) => {
      let q = tx.selectFrom('storage_locations as l').innerJoin('branches as br', 'br.id', 'l.branch_id')
        .select(['l.id', 'l.name_ar', 'l.kind', 'l.min_temp_c', 'l.max_temp_c', 'br.name_ar as branch_name', 'l.branch_id',
          sql<any>`(SELECT row_to_json(r) FROM (SELECT temp_c, humidity, measured_at, is_out_of_range FROM midad.temperature_readings t WHERE t.location_id = l.id ORDER BY measured_at DESC LIMIT 1) r)`.as('last_reading'),
          sql<any>`(SELECT row_to_json(e) FROM (SELECT id, started_at, ended_at, status, min_temp_c, max_temp_c FROM midad.temperature_excursions e WHERE e.location_id = l.id AND e.status <> 'closed' ORDER BY started_at DESC LIMIT 1) e)`.as('open_excursion'),
          sql<number>`(SELECT count(*)::int FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id WHERE sb.location_id = l.id AND sb.qty_on_hand > 0 AND b.status = 'quarantined')`.as('quarantined_batches')])
        .where('l.is_active', '=', true).where('l.min_temp_c', 'is not', null).orderBy('br.name_ar').orderBy('l.name_ar');
      if (b) q = q.where('l.branch_id', '=', b); else if (req.auth!.branchScope) q = q.where('l.branch_id', 'in', req.auth!.branchScope);
      return { items: await q.execute() };
    });
  });

  // تسجيل قراءة: خارج المدى ⇒ فتح انحراف وعزل الدفعات في الموقع تلقائياً حتى تقييم المختص
  app.post('/api/storage/readings', auth, async (req) => {
    requirePermission(req, 'storage.record');
    const b = z.object({ locationId: uuid, tempC: z.coerce.number().min(-80, 'قيمة غير منطقية').max(80, 'قيمة غير منطقية'),
      humidity: z.coerce.number().min(0).max(100).optional().nullable(), measuredAt: z.string().datetime({ offset: true }).optional(), notes: optText(300) }).parse(req.body);
    const measuredAt = b.measuredAt ? new Date(b.measuredAt) : new Date();
    if (measuredAt.getTime() > Date.now() + 5 * 60_000) throw BadRequest('لا يمكن تسجيل قراءة بوقت مستقبلي');
    return withTenant(tenant(req), async (tx) => {
      const loc = await tx.selectFrom('storage_locations').select(['id', 'branch_id', 'name_ar', 'min_temp_c', 'max_temp_c']).where('id', '=', b.locationId).forUpdate().executeTakeFirst();
      if (!loc) throw NotFound('الموقع غير موجود');
      assertBranch(req, loc.branch_id);
      const out = (loc.min_temp_c != null && b.tempC < Number(loc.min_temp_c)) || (loc.max_temp_c != null && b.tempC > Number(loc.max_temp_c));
      await tx.insertInto('temperature_readings').values({ institution_id: req.auth!.institutionId, location_id: b.locationId, temp_c: b.tempC, humidity: b.humidity ?? null,
        measured_at: measuredAt, source: 'manual', recorded_by: req.auth!.userId, is_out_of_range: out, notes: b.notes }).execute();
      const open = await tx.selectFrom('temperature_excursions').selectAll().where('location_id', '=', b.locationId).where('status', '=', 'open').executeTakeFirst();
      let excursionId: string | null = open?.id ?? null, quarantined = 0;
      if (out) {
        if (!open) {
          const e = await tx.insertInto('temperature_excursions').values({ institution_id: req.auth!.institutionId, location_id: b.locationId, started_at: measuredAt,
            min_temp_c: b.tempC, max_temp_c: b.tempC }).returning('id').executeTakeFirstOrThrow();
          excursionId = e.id;
        } else {
          await tx.updateTable('temperature_excursions').set({ min_temp_c: sql`least(min_temp_c, ${b.tempC})`, max_temp_c: sql`greatest(max_temp_c, ${b.tempC})`, ended_at: null })
            .where('id', '=', open.id).execute();
        }
        const affected = await tx.selectFrom('stock_balances as sb').innerJoin('batches as bt', 'bt.id', 'sb.batch_id')
          .select(['sb.batch_id', 'sb.qty_on_hand', 'bt.status']).where('sb.location_id', '=', b.locationId).where('sb.qty_on_hand', '>', 0).execute();
        for (const a of affected) {
          await tx.insertInto('excursion_affected_batches').values({ institution_id: req.auth!.institutionId, excursion_id: excursionId, batch_id: a.batch_id, qty_at_time: a.qty_on_hand })
            .onConflict((oc) => oc.columns(['excursion_id', 'batch_id']).doNothing()).execute();
          if (a.status === 'active' && await setBatchStatus(tx, req, a.batch_id, 'quarantined', `تجاوز حرارة في ${loc.name_ar}: ${b.tempC}°C`, 'temperature_excursion', excursionId!)) quarantined++;
        }
      } else if (open && !open.ended_at) {
        await tx.updateTable('temperature_excursions').set({ ended_at: measuredAt, status: 'under_assessment' }).where('id', '=', open.id).execute();
      }
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: out ? 'temperature_out_of_range' : 'temperature_reading',
        entityType: 'storage_location', entityId: b.locationId, after: { ...b, out, quarantined } });
      return { outOfRange: out, excursionId: out ? excursionId : null, quarantined, range: [loc.min_temp_c, loc.max_temp_c] };
    });
  });

  app.get('/api/storage/readings', auth, async (req) => {
    requirePermission(req, 'storage.record');
    const q = z.object({ locationId: uuid, days: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      const loc = await tx.selectFrom('storage_locations').select(['branch_id', 'min_temp_c', 'max_temp_c', 'name_ar']).where('id', '=', q.locationId).executeTakeFirst();
      if (!loc) throw NotFound('الموقع غير موجود');
      assertBranch(req, loc.branch_id);
      const items = await tx.selectFrom('temperature_readings as t').leftJoin('users as u', 'u.id', 't.recorded_by')
        .select(['t.id', 't.temp_c', 't.humidity', 't.measured_at', 't.is_out_of_range', 't.notes', 'u.full_name_ar as recorded_by_name'])
        .where('t.location_id', '=', q.locationId).where('t.measured_at', '>=', new Date(Date.now() - q.days * 86400_000)).orderBy('t.measured_at', 'desc').execute();
      return { location: loc, items };
    });
  });

  app.get('/api/storage/excursions', auth, async (req) => {
    requirePermission(req, 'storage.record');
    return withTenant(tenant(req), async (tx) => {
      let q = tx.selectFrom('temperature_excursions as e').innerJoin('storage_locations as l', 'l.id', 'e.location_id').innerJoin('branches as br', 'br.id', 'l.branch_id')
        .leftJoin('users as u', 'u.id', 'e.assessed_by')
        .select(['e.id', 'e.started_at', 'e.ended_at', 'e.duration_minutes', 'e.min_temp_c', 'e.max_temp_c', 'e.status', 'e.action_taken', 'e.assessment', 'e.assessed_at',
          'l.name_ar as location_name', 'l.min_temp_c as range_min', 'l.max_temp_c as range_max', 'br.name_ar as branch_name', 'u.full_name_ar as assessed_by_name'])
        .orderBy(sql`CASE e.status WHEN 'open' THEN 0 WHEN 'under_assessment' THEN 1 ELSE 2 END`).orderBy('e.started_at', 'desc').limit(50);
      if (req.auth!.branchScope) q = q.where('l.branch_id', 'in', req.auth!.branchScope);
      const items = await q.execute();
      const ids = items.map((i) => i.id);
      const batches = ids.length ? await tx.selectFrom('excursion_affected_batches as a').innerJoin('batches as b', 'b.id', 'a.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
        .select(['a.excursion_id', 'a.batch_id', 'a.qty_at_time', 'a.decision', 'b.batch_no', 'b.status', 'm.name_ar as medicine_name']).where('a.excursion_id', 'in', ids).execute() : [];
      return { items: items.map((i) => ({ ...i, batches: batches.filter((b) => b.excursion_id === i.id) })) };
    });
  });

  // تقييم المختص: قرار لكل دفعة متأثرة ثم إغلاق الانحراف
  app.post('/api/storage/excursions/:id/assess', auth, async (req) => {
    requirePermission(req, 'storage.assess');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ assessment: z.string().trim().min(10, 'اكتب تقييماً واضحاً (10 أحرف على الأقل)').max(1000), actionTaken: z.string().trim().min(3, 'اذكر الإجراء المتخذ').max(500),
      decisions: z.array(z.object({ batchId: uuid, decision: z.enum(['released', 'dispose', 'return_to_supplier']) })) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const e = await tx.selectFrom('temperature_excursions as e').innerJoin('storage_locations as l', 'l.id', 'e.location_id')
        .select(['e.id', 'e.status', 'e.ended_at', 'l.branch_id']).where('e.id', '=', id).forUpdate().executeTakeFirst();
      if (!e) throw NotFound('الانحراف غير موجود');
      assertBranch(req, e.branch_id);
      if (e.status === 'closed') throw BadRequest('تم تقييم هذا الانحراف وإغلاقه مسبقاً');
      if (!e.ended_at) throw BadRequest('الحرارة ما زالت خارج المدى. سجّل قراءة ضمن المدى أولاً ثم قيّم');
      const affected = await tx.selectFrom('excursion_affected_batches').select('batch_id').where('excursion_id', '=', id).execute();
      const decided = new Map(b.decisions.map((d) => [d.batchId, d.decision]));
      const missing = affected.filter((a) => !decided.has(a.batch_id));
      if (missing.length) throw BadRequest(`حدد قراراً لكل الدفعات المتأثرة (${missing.length} دون قرار)`);
      for (const [batchId, decision] of decided) {
        if (!affected.some((a) => a.batch_id === batchId)) throw BadRequest('دفعة غير مرتبطة بهذا الانحراف');
        await tx.updateTable('excursion_affected_batches').set({ decision, decided_by: req.auth!.userId, decided_at: new Date() }).where('excursion_id', '=', id).where('batch_id', '=', batchId).execute();
        if (decision === 'released') {
          // لا تُفك الدفعة إذا كانت متأثرة بانحراف آخر غير مقيّم
          const other = await tx.selectFrom('excursion_affected_batches as a').innerJoin('temperature_excursions as x', 'x.id', 'a.excursion_id')
            .select('x.id').where('a.batch_id', '=', batchId).where('x.id', '<>', id).where('x.status', '<>', 'closed').executeTakeFirst();
          if (!other) await setBatchStatus(tx, req, batchId, 'active', 'فك العزل بعد تقييم الانحراف الحراري', 'temperature_excursion', id);
        }
      }
      await tx.updateTable('temperature_excursions').set({ status: 'closed', assessment: b.assessment, action_taken: b.actionTaken, assessed_by: req.auth!.userId, assessed_at: new Date() })
        .where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'excursion_assess', entityType: 'temperature_excursion', entityId: id, after: b });
      return { ok: true };
    });
  });
}
