import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { assertBranch, optText, pageParams, pickBranch, uuid } from '../../core/helpers.js';
import { notify } from '../../core/notify.js';
import { sql, withTenant } from '../../db.js';

export const SHIFT_STATUS: Record<string, string> = { draft: 'مسودة', submitted: 'بانتظار الاستلام', acknowledged: 'اطّلع عليها المستلم', accepted: 'مستلمة' };

// لقطة تلقائية لحالة الفرع عند التسليم
async function snapshot(tx: Transaction<any>, branchId: string, since: Date) {
  const one = async (q: any) => (await q.execute(tx)).rows;
  const low = await one(sql`WITH a AS (SELECT medicine_id, sum(qty_available) avail FROM midad.v_branch_medicine_stock WHERE branch_id = ${branchId} GROUP BY 1)
    SELECT m.id, m.name_ar, coalesce(a.avail,0) avail, s.min_qty FROM midad.branch_medicine_settings s JOIN midad.medicines m ON m.id = s.medicine_id LEFT JOIN a ON a.medicine_id = s.medicine_id
    WHERE s.branch_id = ${branchId} AND s.min_qty > 0 AND coalesce(a.avail,0) <= s.min_qty ORDER BY coalesce(a.avail,0) LIMIT 15`);
  const expiring = await one(sql`SELECT m.name_ar, b.batch_no, b.exp_date, sum(sb.qty_on_hand) qty FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id JOIN midad.medicines m ON m.id = b.medicine_id
    WHERE sb.branch_id = ${branchId} AND sb.qty_on_hand > 0 AND b.exp_date <= current_date + 14 GROUP BY 1,2,3 ORDER BY 3 LIMIT 15`);
  const excursions = await one(sql`SELECT e.id, l.name_ar, e.status FROM midad.temperature_excursions e JOIN midad.storage_locations l ON l.id = e.location_id WHERE l.branch_id = ${branchId} AND e.status <> 'closed'`);
  const disposal = await one(sql`SELECT id, number, status FROM midad.disposal_reports WHERE branch_id = ${branchId} AND status IN ('draft','returned','submitted','under_review','awaiting_pickup')`);
  const transfers = await one(sql`SELECT id, number, status FROM midad.transfers WHERE (from_branch_id = ${branchId} OR to_branch_id = ${branchId}) AND status IN ('pending_approval','approved','dispatched','partially_received')`);
  const orders = await one(sql`SELECT id, number, status FROM midad.purchase_orders WHERE branch_id = ${branchId} AND status IN ('new','under_review','approved','sent','partially_received')`);
  const counts = await one(sql`SELECT id, number, status FROM midad.stock_counts WHERE branch_id = ${branchId} AND status IN ('in_progress','submitted')`);
  const activity = (await one(sql`SELECT movement_type, count(*)::int n, sum(abs(qty_delta)) qty FROM midad.stock_movements WHERE branch_id = ${branchId} AND performed_at >= ${since} GROUP BY 1`));
  return { low, expiring, excursions, disposal, transfers, orders, counts, activity, taken_at: new Date().toISOString() };
}

function autoItems(s: Awaited<ReturnType<typeof snapshot>>) {
  const items: { kind: string; title: string; details?: string; ref_type?: string; ref_id?: string; priority: string }[] = [];
  for (const x of s.low) items.push({ kind: 'low_stock', title: `نقص: ${x.name_ar}`, details: `المتاح ${Number(x.avail)} / الحد الأدنى ${Number(x.min_qty)}`, ref_type: 'medicine', ref_id: x.id, priority: Number(x.avail) === 0 ? 'urgent' : 'high' });
  for (const x of s.excursions) items.push({ kind: 'storage_issue', title: `انحراف حراري في ${x.name_ar}`, details: x.status === 'open' ? 'ما زال مستمراً' : 'بانتظار التقييم', ref_type: 'temperature_excursion', ref_id: x.id, priority: 'urgent' });
  for (const x of s.disposal) items.push({ kind: 'pending_report', title: `تقرير تخلص ${x.number}`, details: x.status, ref_type: 'disposal_report', ref_id: x.id, priority: 'normal' });
  for (const x of s.transfers) items.push({ kind: 'incomplete_operation', title: `تحويل ${x.number}`, details: x.status, ref_type: 'transfer', ref_id: x.id, priority: x.status === 'dispatched' ? 'high' : 'normal' });
  for (const x of s.orders) items.push({ kind: 'pending_order', title: `طلب شراء ${x.number}`, details: x.status, ref_type: 'purchase_order', ref_id: x.id, priority: 'normal' });
  for (const x of s.counts) items.push({ kind: 'incomplete_operation', title: `جرد ${x.number}`, details: x.status, ref_type: 'stock_count', ref_id: x.id, priority: 'normal' });
  return items;
}

export async function shiftRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const load = async (tx: Transaction<any>, req: FastifyRequest, id: string) => {
    const h = await tx.selectFrom('shift_handovers').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!h) throw NotFound('التسليم غير موجود');
    assertBranch(req, h.branch_id);
    return h;
  };

  // المستلمون المحتملون: مستخدمو الفرع ممن يملكون صلاحية المناوبات
  app.get('/api/shifts/colleagues', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const { branchId } = z.object({ branchId: uuid }).parse(req.query);
    assertBranch(req, branchId);
    return withTenant(tenant(req), async (tx) => ({ items: (await sql<any>`SELECT DISTINCT u.id, u.full_name_ar, r.name_ar role_name FROM midad.user_memberships m JOIN midad.users u ON u.id = m.user_id AND u.is_active
      JOIN midad.roles r ON r.id = m.role_id JOIN midad.role_permissions rp ON rp.role_id = m.role_id AND rp.permission_code = 'shifts.handover'
      WHERE m.institution_id = ${req.auth!.institutionId} AND m.is_active AND (m.branch_id IS NULL OR m.branch_id = ${branchId}) AND u.id <> ${req.auth!.userId} ORDER BY 2`.execute(tx)).rows }));
  });

  app.get('/api/shifts', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const q = pageParams.extend({ branchId: uuid.optional(), status: z.string().max(20).optional(), mine: z.coerce.boolean().optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('shift_handovers as h').innerJoin('branches as b', 'b.id', 'h.branch_id').innerJoin('users as u', 'u.id', 'h.handed_by').leftJoin('users as r', 'r.id', 'h.received_by');
      if (branchId) base = base.where('h.branch_id', '=', branchId); else if (req.auth!.branchScope) base = base.where('h.branch_id', 'in', req.auth!.branchScope);
      if (q.status) base = base.where('h.status', '=', q.status);
      if (q.mine) base = base.where((eb) => eb.or([eb('h.handed_by', '=', req.auth!.userId), eb('h.received_by', '=', req.auth!.userId)]));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['h.id', 'h.shift_label', 'h.shift_start', 'h.shift_end', 'h.status', 'h.submitted_at', 'h.accepted_at', 'b.name_ar as branch_name', 'u.full_name_ar as handed_by_name', 'r.full_name_ar as received_by_name',
        sql<number>`(SELECT count(*)::int FROM midad.shift_handover_items i WHERE i.handover_id = h.id AND i.status <> 'done')`.as('open_items')])
        .orderBy('h.shift_end', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize };
    });
  });

  app.get('/api/shifts/:id', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const h = await tx.selectFrom('shift_handovers as h').innerJoin('branches as b', 'b.id', 'h.branch_id').innerJoin('users as u', 'u.id', 'h.handed_by').leftJoin('users as r', 'r.id', 'h.received_by')
        .selectAll('h').select(['b.name_ar as branch_name', 'u.full_name_ar as handed_by_name', 'r.full_name_ar as received_by_name']).where('h.id', '=', id).executeTakeFirst();
      if (!h) throw NotFound('التسليم غير موجود');
      assertBranch(req, h.branch_id);
      const items = await tx.selectFrom('shift_handover_items as i').leftJoin('users as u', 'u.id', 'i.updated_by').selectAll('i').select('u.full_name_ar as updated_by_name').where('i.handover_id', '=', id)
        .orderBy(sql`CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`).execute();
      const comments = await tx.selectFrom('shift_handover_comments as c').innerJoin('users as u', 'u.id', 'c.author_id').selectAll('c').select('u.full_name_ar as author_name').where('c.handover_id', '=', id).orderBy('c.created_at').execute();
      const me = req.auth!.userId;
      return { handover: { ...h, status_label: SHIFT_STATUS[h.status] }, items, comments, can: {
        edit: h.status === 'draft' && h.handed_by === me, submit: h.status === 'draft' && h.handed_by === me,
        acknowledge: h.status === 'submitted' && h.received_by === me, accept: ['submitted', 'acknowledged'].includes(h.status) && h.received_by === me,
        updateItems: h.handed_by === me || h.received_by === me } };
    });
  });

  // إنشاء تسليم مع لقطة تلقائية وبنود مقترحة
  app.post('/api/shifts', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const b = z.object({ branchId: uuid, shiftLabel: z.string().trim().min(2, 'اسم المناوبة مطلوب').max(60), shiftStart: z.string().datetime({ offset: true }), shiftEnd: z.string().datetime({ offset: true }),
      receivedBy: uuid.optional().nullable(), summary: optText(2000) }).parse(req.body);
    assertBranch(req, b.branchId);
    if (new Date(b.shiftEnd) <= new Date(b.shiftStart)) throw BadRequest('نهاية المناوبة يجب أن تكون بعد بدايتها');
    if (b.receivedBy === req.auth!.userId) throw BadRequest('لا يمكن التسليم لنفسك');
    return withTenant(tenant(req), async (tx) => {
      const snap = await snapshot(tx, b.branchId, new Date(b.shiftStart));
      const h = await tx.insertInto('shift_handovers').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, shift_label: b.shiftLabel, shift_start: new Date(b.shiftStart), shift_end: new Date(b.shiftEnd),
        handed_by: req.auth!.userId, received_by: b.receivedBy ?? null, status: 'draft', summary: b.summary, auto_snapshot: JSON.stringify(snap) }).returning('id').executeTakeFirstOrThrow();
      const items = autoItems(snap);
      if (items.length) await tx.insertInto('shift_handover_items').values(items.map((i) => ({ institution_id: req.auth!.institutionId, handover_id: h.id, kind: i.kind, title: i.title, details: i.details ?? null,
        ref_type: i.ref_type ?? null, ref_id: i.ref_id ?? null, priority: i.priority, status: 'open', updated_by: req.auth!.userId }))).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'shift_create', entityType: 'shift_handover', entityId: h.id, after: b });
      return { id: h.id, autoItems: items.length };
    });
  });

  app.patch('/api/shifts/:id', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ summary: optText(2000), receivedBy: uuid.optional().nullable() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const h = await load(tx, req, id);
      if (h.status !== 'draft' || h.handed_by !== req.auth!.userId) throw BadRequest('يُعدَّل التسليم قبل إرساله ومن قبل المسلِّم فقط');
      if (b.receivedBy === req.auth!.userId) throw BadRequest('لا يمكن التسليم لنفسك');
      await tx.updateTable('shift_handovers').set({ summary: b.summary, received_by: b.receivedBy ?? null }).where('id', '=', id).execute();
      return { ok: true };
    });
  });

  app.post('/api/shifts/:id/items', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ kind: z.enum(['task', 'note', 'storage_issue', 'incomplete_operation', 'low_stock', 'pending_order', 'pending_report']).default('task'), title: z.string().trim().min(2, 'العنوان مطلوب').max(200),
      details: optText(1000), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal') }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const h = await load(tx, req, id);
      if (h.status === 'accepted' || (h.handed_by !== req.auth!.userId && h.received_by !== req.auth!.userId)) throw Forbidden();
      await tx.insertInto('shift_handover_items').values({ institution_id: req.auth!.institutionId, handover_id: id, kind: b.kind, title: b.title, details: b.details, priority: b.priority, status: 'open', updated_by: req.auth!.userId }).execute();
      return { ok: true };
    });
  });

  app.patch('/api/shifts/:id/items/:itemId', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const p = z.object({ id: uuid, itemId: uuid }).parse(req.params);
    const b = z.object({ status: z.enum(['open', 'in_progress', 'done']) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const h = await load(tx, req, p.id);
      if (h.handed_by !== req.auth!.userId && h.received_by !== req.auth!.userId) throw Forbidden();
      const r = await tx.updateTable('shift_handover_items').set({ status: b.status, updated_by: req.auth!.userId, updated_at: new Date() }).where('id', '=', p.itemId).where('handover_id', '=', p.id).executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw NotFound('البند غير موجود');
      return { ok: true };
    });
  });

  app.post('/api/shifts/:id/comments', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { body } = z.object({ body: z.string().trim().min(1, 'اكتب التعليق').max(1000) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const h = await load(tx, req, id);
      await tx.insertInto('shift_handover_comments').values({ institution_id: req.auth!.institutionId, handover_id: id, author_id: req.auth!.userId, body }).execute();
      const other = [h.handed_by, h.received_by].filter((u) => u && u !== req.auth!.userId) as string[];
      await notify(tx, req, { userIds: other }, { kind: 'shift_comment', title: `تعليق جديد على تسليم ${h.shift_label}`, body: body.slice(0, 120), link: `/shifts/${id}` });
      return { ok: true };
    });
  });

  app.post('/api/shifts/:id/action', auth, async (req) => {
    requirePermission(req, 'shifts.handover');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { action } = z.object({ action: z.enum(['submit', 'acknowledge', 'accept']) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const h = await load(tx, req, id); const me = req.auth!.userId;
      if (action === 'submit') {
        if (h.status !== 'draft' || h.handed_by !== me) throw BadRequest('لا يمكن الإرسال');
        if (!h.received_by) throw BadRequest('اختر الزميل المستلم أولاً');
        await tx.updateTable('shift_handovers').set({ status: 'submitted', submitted_at: new Date() }).where('id', '=', id).execute();
        await notify(tx, req, { userIds: [h.received_by] }, { kind: 'shift_handover', title: `تسليم مناوبة ${h.shift_label} بانتظارك`, link: `/shifts/${id}`, dedupeKey: `shf:${id}:sub` });
      } else {
        if (h.received_by !== me) throw Forbidden('هذا الإجراء للزميل المستلم');
        if (action === 'acknowledge') { if (h.status !== 'submitted') throw BadRequest('لا يمكن'); await tx.updateTable('shift_handovers').set({ status: 'acknowledged', acknowledged_at: new Date() }).where('id', '=', id).execute(); }
        else { if (!['submitted', 'acknowledged'].includes(h.status)) throw BadRequest('لا يمكن');
          await tx.updateTable('shift_handovers').set({ status: 'accepted', accepted_at: new Date(), acknowledged_at: h.acknowledged_at ?? new Date() }).where('id', '=', id).execute();
          await notify(tx, req, { userIds: [h.handed_by] }, { kind: 'shift_accepted', title: `استُلمت مناوبتك ${h.shift_label}`, link: `/shifts/${id}`, dedupeKey: `shf:${id}:acc` }); }
      }
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: me, action: `shift_${action}`, entityType: 'shift_handover', entityId: id });
      return { ok: true };
    });
  });
}
