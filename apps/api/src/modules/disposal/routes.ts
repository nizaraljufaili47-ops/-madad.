import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { authenticate, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { assertBranch, idempotent, isoDate, nextNumber, optText, pageParams, pickBranch, qty, uuid } from '../../core/helpers.js';
import { notify } from '../../core/notify.js';
import { sql, withTenant } from '../../db.js';
import { post } from '../inventory/routes.js';

export const DISPOSAL_STATUS: Record<string, string> = { draft: 'مسودة', submitted: 'مرسل للمراجعة', under_review: 'قيد المراجعة', returned: 'معاد للتعديل',
  approved: 'معتمد', referred: 'محال للجهة المختصة', awaiting_pickup: 'بانتظار الاستلام', received: 'تم الاستلام', completed: 'مكتمل', rejected: 'مرفوض', cancelled: 'ملغى' };
const REASONS = ['expired', 'damaged', 'temperature_excursion', 'recalled', 'contaminated', 'returned_unusable', 'other'] as const;
const ItemsBody = z.array(z.object({ batchId: uuid, locationId: uuid, qty, reason: z.enum(REASONS), reasonNote: optText(300) })).min(1, 'أضف دواءً واحداً على الأقل').max(300);

async function template(tx: Transaction<any>, templateId?: string | null) {
  const t = templateId ? { id: templateId } : await tx.selectFrom('workflow_templates').select('id').where('doc_type', '=', 'disposal_report').where('is_active', '=', true).executeTakeFirst();
  if (!t) throw BadRequest('لا يوجد قالب موافقات نشط لتقارير التخلص. اضبطه من إعدادات المؤسسة');
  const steps = await tx.selectFrom('workflow_steps').selectAll().where('template_id', '=', t.id).orderBy('step_order').execute();
  return { id: t.id, steps };
}
// يحق للمستخدم تنفيذ الخطوة إذا كان دوره هو الدور المحدد لها في قالب مؤسسته (أو مدير النظام)
function canStep(req: FastifyRequest, steps: any[], code: string) {
  const s = steps.find((x) => x.code === code);
  const roles = req.auth!.user.memberships.filter((m) => m.institutionId === req.auth!.institutionId).map((m) => m.roleCode);
  return { step: s, allowed: !!s && (roles.includes(s.actor_role_code) || roles.includes('system_admin')) };
}

async function writeItems(tx: Transaction<any>, req: FastifyRequest, reportId: string, branchId: string, items: z.infer<typeof ItemsBody>) {
  await tx.deleteFrom('disposal_report_items').where('report_id', '=', reportId).execute();
  const seen = new Set<string>();
  for (const it of items) {
    const k = it.batchId + it.locationId; if (seen.has(k)) throw BadRequest('الدفعة نفسها مكررة في التقرير'); seen.add(k);
    const b = await tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
      .leftJoin('categories as c', 'c.id', 'm.category_id')
      .select(['sb.qty_on_hand', 'sb.branch_id', 'b.batch_no', 'b.mfg_date', 'b.exp_date', 'b.unit_cost', 'm.name_ar', 'm.dosage_form', 'm.strength', 'm.unit', 'c.name_ar as category'])
      .where('sb.batch_id', '=', it.batchId).where('sb.location_id', '=', it.locationId).executeTakeFirst();
    if (!b) throw BadRequest('دفعة غير موجودة في الموقع المحدد');
    if (b.branch_id !== branchId) throw BadRequest(`الدفعة ${b.batch_no} لا تتبع فرع التقرير`);
    if (it.qty > Number(b.qty_on_hand)) throw new AppError(409, 'insufficient_stock', `الكمية (${it.qty}) أكبر من رصيد التشغيلة ${b.batch_no} (${Number(b.qty_on_hand)})`);
    if (it.reason === 'expired' && b.exp_date >= new Date().toISOString().slice(0, 10)) throw BadRequest(`التشغيلة ${b.batch_no} لم تنتهِ بعد؛ اختر سبباً آخر`);
    await tx.insertInto('disposal_report_items').values({ institution_id: req.auth!.institutionId, report_id: reportId, batch_id: it.batchId, location_id: it.locationId,
      medicine_name: b.name_ar, category_name: b.category, dosage_form: b.dosage_form, strength: b.strength, unit: b.unit, batch_no: b.batch_no, mfg_date: b.mfg_date,
      exp_date: b.exp_date, unit_cost: b.unit_cost, qty: it.qty, reason: it.reason, reason_note: it.reasonNote }).execute();
  }
}

async function act(tx: Transaction<any>, req: FastifyRequest, d: any, action: string, to: string, comment?: string | null, stepId?: string | null) {
  await tx.insertInto('workflow_actions').values({ institution_id: req.auth!.institutionId, doc_type: 'disposal_report', doc_id: d.id, step_id: stepId ?? null, action,
    from_status: d.status, to_status: to, comment: comment ?? null, actor_id: req.auth!.userId }).execute();
  await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: `disposal_${action}`, entityType: 'disposal_report', entityId: d.id,
    before: { status: d.status }, after: { status: to, comment } });
}

export async function disposalRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const canSee = (req: FastifyRequest) => ['disposal.create', 'disposal.review', 'disposal.approve', 'disposal.refer', 'disposal.receive', 'disposal.view_all'].some((p) => req.auth!.permissions.has(p));
  const receiverOnly = (req: FastifyRequest) => !['disposal.create', 'disposal.review', 'disposal.approve', 'disposal.refer', 'disposal.view_all'].some((p) => req.auth!.permissions.has(p));

  // دفعات مرشحة للتخلص (منتهية، معزولة، أو أي دفعة لها رصيد عند البحث)
  app.get('/api/disposal/candidates', auth, async (req) => {
    if (!req.auth!.permissions.has('disposal.create')) throw Forbidden();
    const q = z.object({ branchId: uuid, search: z.string().trim().max(100).optional() }).parse(req.query);
    assertBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      let b = tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
        .innerJoin('storage_locations as l', 'l.id', 'sb.location_id')
        .select(['sb.batch_id', 'sb.location_id', 'sb.qty_on_hand', 'b.batch_no', 'b.exp_date', 'b.status', 'b.unit_cost', 'm.name_ar', 'm.unit', 'l.name_ar as location_name',
          sql<number>`(b.exp_date - current_date)`.as('days_left'),
          sql<string>`coalesce((SELECT sum(i.qty - i.qty_received) FROM midad.disposal_report_items i JOIN midad.disposal_reports r ON r.id = i.report_id
            WHERE i.batch_id = sb.batch_id AND i.location_id = sb.location_id AND r.status NOT IN ('completed','rejected','cancelled','draft')), 0)`.as('in_open_reports')])
        .where('sb.branch_id', '=', q.branchId).where('sb.qty_on_hand', '>', 0).orderBy('b.exp_date').limit(200);
      if (q.search) b = b.where((eb) => eb.or([eb('m.name_ar', 'ilike', `%${q.search}%`), eb('b.batch_no', 'ilike', `%${q.search}%`)]));
      else b = b.where((eb) => eb.or([eb('b.exp_date', '<', sql<string>`current_date`), eb('b.status', 'in', ['quarantined', 'recalled'])]));
      return { items: await b.execute() };
    });
  });

  app.get('/api/disposal', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    const q = pageParams.extend({ status: z.string().max(30).optional(), search: z.string().trim().max(100).optional(), branchId: uuid.optional(),
      from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('disposal_reports as d').innerJoin('branches as b', 'b.id', 'd.branch_id').innerJoin('users as u', 'u.id', 'd.prepared_by');
      if (branchId) base = base.where('d.branch_id', '=', branchId); else if (req.auth!.branchScope) base = base.where('d.branch_id', 'in', req.auth!.branchScope);
      if (receiverOnly(req)) base = base.where('d.status', 'in', ['referred', 'awaiting_pickup', 'received', 'completed']);
      if (q.status === 'open') base = base.where('d.status', 'not in', ['completed', 'rejected', 'cancelled']); else if (q.status) base = base.where('d.status', '=', q.status);
      if (q.search) base = base.where((eb) => eb.or([eb('d.number', 'ilike', `%${q.search}%`), eb.exists(eb.selectFrom('disposal_report_items as i').whereRef('i.report_id', '=', 'd.id')
        .where((e2) => e2.or([e2('i.medicine_name', 'ilike', `%${q.search}%`), e2('i.batch_no', 'ilike', `%${q.search}%`)])))]));
      if (q.from) base = base.where('d.prepared_at', '>=', new Date(q.from + 'T00:00:00+04:00'));
      if (q.to) base = base.where('d.prepared_at', '<', new Date(new Date(q.to + 'T00:00:00+04:00').getTime() + 86400_000));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['d.id', 'd.number', 'd.status', 'd.prepared_at', 'd.updated_at', 'd.referred_to', 'b.name_ar as branch_name', 'u.full_name_ar as prepared_by_name',
        sql<number>`(SELECT count(*)::int FROM midad.disposal_report_items i WHERE i.report_id = d.id)`.as('items'),
        sql<string>`(SELECT coalesce(sum(i.qty * coalesce(i.unit_cost,0)),0) FROM midad.disposal_report_items i WHERE i.report_id = d.id)`.as('value')])
        .orderBy('d.updated_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      const counts = await (receiverOnly(req) ? base.where('d.status', 'in', ['referred', 'awaiting_pickup', 'received', 'completed']) : base)
        .select(['d.status', sql<number>`count(*)::int`.as('n')]).groupBy('d.status').execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize, counts };
    });
  });

  app.get('/api/disposal/:id', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const d = await tx.selectFrom('disposal_reports as d').innerJoin('branches as b', 'b.id', 'd.branch_id').innerJoin('institutions as i', 'i.id', 'd.institution_id')
        .leftJoin('departments as dp', 'dp.id', 'd.department_id').innerJoin('users as u', 'u.id', 'd.prepared_by')
        .leftJoin('users as ap', 'ap.id', 'd.approved_by').leftJoin('users as rv', 'rv.id', 'd.reviewed_by')
        .selectAll('d').select(['b.name_ar as branch_name', 'i.name_ar as institution_name', 'i.sector', 'dp.name_ar as department_name', 'u.full_name_ar as prepared_by_name',
          'ap.full_name_ar as approved_by_name', 'rv.full_name_ar as reviewed_by_name']).where('d.id', '=', id).executeTakeFirst();
      if (!d) throw NotFound('التقرير غير موجود');
      assertBranch(req, d.branch_id);
      if (receiverOnly(req) && !['referred', 'awaiting_pickup', 'received', 'completed'].includes(d.status)) throw Forbidden();
      const items = await tx.selectFrom('disposal_report_items').selectAll().where('report_id', '=', id).orderBy('medicine_name').execute();
      const history = await tx.selectFrom('workflow_actions as a').innerJoin('users as u', 'u.id', 'a.actor_id').select(['a.id', 'a.action', 'a.from_status', 'a.to_status', 'a.comment', 'a.acted_at', 'u.full_name_ar as actor_name'])
        .where('a.doc_type', '=', 'disposal_report').where('a.doc_id', '=', id).orderBy('a.acted_at').orderBy('a.id').execute();
      const receipts = await tx.selectFrom('disposal_receipts as r').innerJoin('users as u', 'u.id', 'r.recorded_by').selectAll('r').select('u.full_name_ar as recorded_by_name')
        .where('r.report_id', '=', id).orderBy('r.received_at').execute();
      const tpl = await template(tx, d.template_id);
      const can = Object.fromEntries(['review', 'approve', 'refer', 'schedule_pickup', 'receive', 'close'].map((c) => [c, canStep(req, tpl.steps, c).allowed]));
      const isOwner = d.prepared_by === req.auth!.userId || req.auth!.permissions.has('disposal.review');
      return { report: { ...d, status_label: DISPOSAL_STATUS[d.status] }, items, history, receipts, steps: tpl.steps, can: { ...can, edit: isOwner && ['draft', 'returned'].includes(d.status) && req.auth!.permissions.has('disposal.create') } };
    });
  });

  app.post('/api/disposal', auth, async (req) => {
    if (!req.auth!.permissions.has('disposal.create')) throw Forbidden();
    const b = z.object({ branchId: uuid, departmentId: uuid.optional().nullable(), notes: optText(1000), reasonSummary: optText(300), items: ItemsBody, submit: z.boolean().default(false) }).parse(req.body);
    assertBranch(req, b.branchId);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'disposal_create', async () => {
      const tpl = await template(tx);
      const number = await nextNumber(tx, req.auth!.institutionId!, 'disposal_report', 'DSP');
      const d = await tx.insertInto('disposal_reports').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, department_id: b.departmentId ?? null, number,
        template_id: tpl.id, status: 'draft', notes: b.notes, reason_summary: b.reasonSummary, prepared_by: req.auth!.userId }).returningAll().executeTakeFirstOrThrow();
      await writeItems(tx, req, d.id, b.branchId, b.items);
      await act(tx, req, { ...d, status: null }, 'create', 'draft');
      if (b.submit) await submit(tx, req, d);
      return { id: d.id, number };
    }));
  });

  app.put('/api/disposal/:id', auth, async (req) => {
    if (!req.auth!.permissions.has('disposal.create')) throw Forbidden();
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ notes: optText(1000), reasonSummary: optText(300), items: ItemsBody, rowVersion: z.number().int() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const d = await tx.selectFrom('disposal_reports').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!d) throw NotFound('التقرير غير موجود');
      assertBranch(req, d.branch_id);
      if (!['draft', 'returned'].includes(d.status)) throw BadRequest('لا يمكن تعديل التقرير بعد إرساله إلا إذا أُعيد للتعديل');
      if (d.row_version !== b.rowVersion) throw new AppError(409, 'stale', 'عدّل شخص آخر التقرير منذ فتحته. حدّث الصفحة وأعد المحاولة');
      await tx.updateTable('disposal_reports').set({ notes: b.notes, reason_summary: b.reasonSummary, row_version: d.row_version + 1 }).where('id', '=', id).execute();
      await writeItems(tx, req, id, d.branch_id, b.items);
      await act(tx, req, d, 'edit', d.status);
      return { ok: true };
    });
  });

  async function submit(tx: Transaction<any>, req: FastifyRequest, d: any) {
    const n = await tx.selectFrom('disposal_report_items').select(sql<number>`count(*)::int`.as('n')).where('report_id', '=', d.id).executeTakeFirstOrThrow();
    if (!n.n) throw BadRequest('التقرير فارغ');
    await tx.updateTable('disposal_reports').set({ status: 'submitted', submitted_at: new Date(), row_version: sql`row_version + 1` }).where('id', '=', d.id).execute();
    await act(tx, req, d, 'submit', 'submitted');
    const tpl = await template(tx, d.template_id); const s = tpl.steps.find((x: any) => x.code === 'review');
    await notify(tx, req, { roleCodes: s ? [s.actor_role_code] : ['pharmacy_manager'], branchId: d.branch_id, excludeSelf: true },
      { kind: 'disposal_submitted', title: `تقرير تخلص ${d.number} بانتظار المراجعة`, link: `/disposal/${d.id}`, dedupeKey: `dsp:${d.id}:submitted:${Date.now()}` });
  }

  // كل انتقالات دورة الاعتماد
  app.post('/api/disposal/:id/action', auth, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ action: z.enum(['submit', 'start_review', 'approve', 'return', 'reject', 'refer', 'schedule_pickup', 'receive', 'close', 'cancel']),
      comment: optText(1000), referredTo: optText(200), pickupAt: z.string().datetime({ offset: true }).optional(),
      receipt: z.object({ receiverOrg: z.string().trim().min(2, 'اسم الجهة المستلمة مطلوب').max(200), receiverName: z.string().trim().min(2, 'اسم المستلم مطلوب').max(120),
        receivedAt: z.string().datetime({ offset: true }).optional(), handoverDocNo: optText(80), notes: optText(500),
        lines: z.array(z.object({ itemId: uuid, qty: z.coerce.number().min(0), varianceNote: optText(300) })).min(1) }).optional() }).parse(req.body);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, `disposal_${b.action}`, async () => {
      const d = await tx.selectFrom('disposal_reports').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!d) throw NotFound('التقرير غير موجود');
      assertBranch(req, d.branch_id);
      const tpl = await template(tx, d.template_id);
      const need = (code: string) => { const c = canStep(req, tpl.steps, code); if (!c.allowed) throw Forbidden(`هذه الخطوة مخصصة لدور «${c.step?.actor_role_code ?? 'غير محدد'}» في قالب موافقات مؤسستك`); return c.step; };
      const from = (...s: string[]) => { if (!s.includes(d.status)) throw BadRequest(`لا يمكن تنفيذ هذا الإجراء والتقرير بحالة «${DISPOSAL_STATUS[d.status]}»`); };
      const set = (patch: Record<string, unknown>) => tx.updateTable('disposal_reports').set({ ...patch, row_version: sql`row_version + 1` }).where('id', '=', id).execute();
      switch (b.action) {
        case 'submit': {
          from('draft', 'returned');
          if (d.prepared_by !== req.auth!.userId && !req.auth!.permissions.has('disposal.review')) throw Forbidden('يرسل التقرير معدّه');
          await submit(tx, req, d); break;
        }
        case 'start_review': { from('submitted'); const s = need('review'); await set({ status: 'under_review', reviewed_by: req.auth!.userId, reviewed_at: new Date(), current_step_id: s.id }); await act(tx, req, d, 'start_review', 'under_review', b.comment, s.id); break; }
        case 'approve': {
          from('under_review'); const s = need('approve');
          if (d.prepared_by === req.auth!.userId && !req.auth!.user.memberships.some((m) => m.roleCode === 'system_admin')) throw Forbidden('لا يعتمد معدّ التقرير تقريره بنفسه (فصل المهام)');
          await set({ status: 'approved', approved_by: req.auth!.userId, approved_at: new Date(), is_locked: true, current_step_id: s.id });
          await act(tx, req, d, 'approve', 'approved', b.comment, s.id);
          const r = tpl.steps.find((x: any) => x.code === 'refer');
          await notify(tx, req, { roleCodes: [r?.actor_role_code ?? 'institution_admin'], excludeSelf: true }, { kind: 'disposal_approved', title: `تقرير ${d.number} معتمد وجاهز للإحالة`, link: `/disposal/${id}`, dedupeKey: `dsp:${id}:approved` });
          await notify(tx, req, { userIds: [d.prepared_by], excludeSelf: true }, { kind: 'disposal_approved', title: `اعتُمد تقريرك ${d.number}`, link: `/disposal/${id}`, dedupeKey: `dsp:${id}:approved:owner` });
          break;
        }
        case 'return': {
          from('submitted', 'under_review'); const s = need(d.status === 'submitted' ? 'review' : 'approve');
          if (!s.can_return) throw Forbidden('الإعادة غير مسموحة في هذه الخطوة');
          if (!b.comment || b.comment.length < 5) throw BadRequest('اكتب سبب الإعادة والتعديل المطلوب');
          await set({ status: 'returned' }); await act(tx, req, d, 'return', 'returned', b.comment, s.id);
          await notify(tx, req, { userIds: [d.prepared_by], excludeSelf: true }, { kind: 'disposal_returned', severity: 'warning', title: `أُعيد التقرير ${d.number} للتعديل`, body: b.comment, link: `/disposal/${id}`, dedupeKey: `dsp:${id}:ret:${Date.now()}` });
          break;
        }
        case 'reject': {
          from('submitted', 'under_review'); const s = need(d.status === 'submitted' ? 'review' : 'approve');
          if (!s.can_reject && !tpl.steps.some((x: any) => x.can_reject && canStep(req, tpl.steps, x.code).allowed)) throw Forbidden('الرفض غير مسموح لك في هذه الخطوة');
          if (!b.comment || b.comment.length < 5) throw BadRequest('سبب الرفض مطلوب');
          await set({ status: 'rejected', rejection_reason: b.comment, closed_at: new Date() }); await act(tx, req, d, 'reject', 'rejected', b.comment, s.id);
          await notify(tx, req, { userIds: [d.prepared_by], excludeSelf: true }, { kind: 'disposal_rejected', severity: 'warning', title: `رُفض التقرير ${d.number}`, body: b.comment, link: `/disposal/${id}`, dedupeKey: `dsp:${id}:rej` });
          break;
        }
        case 'refer': {
          from('approved'); const s = need('refer');
          if (!b.referredTo || b.referredTo.length < 2) throw BadRequest('حدد الجهة المحال إليها');
          await set({ status: 'referred', referred_to: b.referredTo, referred_at: new Date(), current_step_id: s.id }); await act(tx, req, d, 'refer', 'referred', b.comment ?? `إحالة إلى ${b.referredTo}`, s.id);
          const n = tpl.steps.find((x: any) => x.code === 'schedule_pickup');
          await notify(tx, req, { roleCodes: [n?.actor_role_code ?? 'disposal_receiver'] }, { kind: 'disposal_referred', title: `تقرير ${d.number} محال إليكم للاستلام`, link: `/disposal/${id}`, dedupeKey: `dsp:${id}:ref` });
          break;
        }
        case 'schedule_pickup': {
          from('referred', 'awaiting_pickup'); const s = need('schedule_pickup');
          if (!b.pickupAt) throw BadRequest('حدد موعد الاستلام');
          await set({ status: 'awaiting_pickup', pickup_scheduled_at: new Date(b.pickupAt), current_step_id: s.id }); await act(tx, req, d, 'schedule_pickup', 'awaiting_pickup', b.comment ?? `موعد الاستلام ${new Date(b.pickupAt).toLocaleString('en-GB', { timeZone: 'Asia/Muscat', dateStyle: 'short', timeStyle: 'short' })}`, s.id);
          await notify(tx, req, { userIds: [d.prepared_by], permission: 'disposal.refer' }, { kind: 'disposal_pickup', title: `موعد استلام التقرير ${d.number}`, body: new Date(b.pickupAt).toLocaleString('en-GB', { timeZone: 'Asia/Muscat', dateStyle: 'short', timeStyle: 'short' }), link: `/disposal/${id}`, dedupeKey: `dsp:${id}:pickup:${b.pickupAt}` });
          break;
        }
        case 'receive': {
          from('awaiting_pickup'); const s = need('receive');
          if (!b.receipt) throw BadRequest('أدخل بيانات الاستلام');
          const items = await tx.selectFrom('disposal_report_items').selectAll().where('report_id', '=', id).execute();
          const rc = await tx.insertInto('disposal_receipts').values({ institution_id: req.auth!.institutionId, report_id: id, receiver_org: b.receipt.receiverOrg, receiver_name: b.receipt.receiverName,
            received_at: b.receipt.receivedAt ? new Date(b.receipt.receivedAt) : new Date(), recorded_by: req.auth!.userId, handover_doc_no: b.receipt.handoverDocNo, notes: b.receipt.notes }).returning('id').executeTakeFirstOrThrow();
          let any = 0;
          for (const l of b.receipt.lines) {
            const it = items.find((i) => i.id === l.itemId); if (!it) throw BadRequest('بند غير تابع للتقرير');
            if (l.qty <= 0) continue;
            const remaining = Number(it.qty) - Number(it.qty_received);
            if (l.qty > remaining) throw BadRequest(`الكمية المستلمة للتشغيلة ${it.batch_no} أكبر من المتبقي (${remaining})`);
            const line = await tx.insertInto('disposal_receipt_lines').values({ institution_id: req.auth!.institutionId, receipt_id: rc.id, item_id: it.id, qty_received: l.qty, variance_note: l.varianceNote }).returning('id').executeTakeFirstOrThrow();
            // الخصم من المخزون يحدث هنا فقط: عند الاستلام الفعلي
            await post(tx, { batchId: it.batch_id, locationId: it.location_id, type: 'disposal', delta: -l.qty, reason: `تقرير تخلص ${d.number}`, refType: 'disposal_receipt', refId: id, refLineId: line.id });
            await tx.updateTable('disposal_report_items').set({ qty_received: sql`qty_received + ${l.qty}` }).where('id', '=', it.id).execute();
            any++;
          }
          if (!any) throw BadRequest('أدخل كمية مستلمة واحدة على الأقل');
          const left = await tx.selectFrom('disposal_report_items').select(sql<number>`count(*)::int`.as('n')).where('report_id', '=', id).whereRef('qty_received', '<', 'qty').executeTakeFirstOrThrow();
          const to = left.n ? 'awaiting_pickup' : 'received';
          await set({ status: to, received_at: to === 'received' ? new Date() : null, current_step_id: s.id });
          await act(tx, req, d, left.n ? 'partial_receive' : 'receive', to, b.receipt.notes ?? `استلام بواسطة ${b.receipt.receiverName} (${b.receipt.receiverOrg})`, s.id);
          await notify(tx, req, { userIds: [d.prepared_by], permission: 'disposal.refer' }, { kind: 'disposal_received', title: left.n ? `استلام جزئي للتقرير ${d.number}` : `اكتمل استلام التقرير ${d.number}`, link: `/disposal/${id}`, dedupeKey: `dsp:${id}:rcv:${rc.id}` });
          break;
        }
        case 'close': {
          from('received'); const s = need('close');
          const required = tpl.steps.flatMap((x: any) => x.required_documents ?? []);
          if (required.length) {
            const docs = await tx.selectFrom('attachments').select('label').where('owner_type', '=', 'disposal_report').where('owner_id', '=', id).where('deleted_at', 'is', null).execute();
            const missing = required.filter((r: string) => !docs.some((x) => x.label === r));
            if (missing.length) throw BadRequest(`لا يمكن الإغلاق قبل إرفاق: ${missing.join('، ')}`);
          }
          await set({ status: 'completed', closed_at: new Date(), current_step_id: s.id }); await act(tx, req, d, 'close', 'completed', b.comment, s.id);
          break;
        }
        case 'cancel': {
          from('draft', 'returned');
          if (d.prepared_by !== req.auth!.userId && !req.auth!.permissions.has('disposal.review')) throw Forbidden();
          await set({ status: 'cancelled', closed_at: new Date() }); await act(tx, req, d, 'cancel', 'cancelled', b.comment); break;
        }
      }
      return { ok: true };
    }));
  });
}
