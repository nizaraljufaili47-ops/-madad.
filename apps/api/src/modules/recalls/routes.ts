import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, NotFound } from '../../core/errors.js';
import { idempotent, isoDate, nextNumber, optText, pageParams, uuid } from '../../core/helpers.js';
import { notify } from '../../core/notify.js';
import { sql, withTenant } from '../../db.js';
import { post, setBatchStatus } from '../inventory/routes.js';

export const RECALL_STATUS: Record<string, string> = { open: 'جديد', in_progress: 'قيد التنفيذ', closed: 'مغلق' };
export const RECALL_ACTION: Record<string, string> = { quarantined: 'عُزل بانتظار الإعادة', returned_to_supplier: 'أُعيد للمورد', handed_to_authority: 'سُلّم للجهة المختصة', destroyed: 'أُتلف', none_found: 'لم يوجد' };

export async function recallRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  app.get('/api/recalls', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const q = pageParams.extend({ status: z.string().max(20).optional(), search: z.string().trim().max(100).optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('recalls as r').innerJoin('medicines as m', 'm.id', 'r.medicine_id');
      if (q.status) base = base.where('r.status', '=', q.status);
      if (q.search) base = base.where((eb) => eb.or([eb('r.number', 'ilike', `%${q.search}%`), eb('m.name_ar', 'ilike', `%${q.search}%`), eb('r.notice_ref', 'ilike', `%${q.search}%`)]));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['r.id', 'r.number', 'r.notice_ref', 'r.notice_source', 'r.notice_date', 'r.severity', 'r.status', 'r.batch_numbers', 'r.created_at', 'r.closed_at', 'm.name_ar',
        sql<string>`(SELECT coalesce(sum(sb.qty_on_hand),0) FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id WHERE b.medicine_id = r.medicine_id AND b.batch_no = ANY(r.batch_numbers))`.as('qty_remaining')])
        .orderBy(sql`r.status = 'closed'`).orderBy('r.created_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize };
    });
  });

  // تفاصيل السحب: الدفعات المتأثرة في كل فرع وموقع، والإجراءات المسجلة
  app.get('/api/recalls/:id', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.selectFrom('recalls as r').innerJoin('medicines as m', 'm.id', 'r.medicine_id').innerJoin('users as u', 'u.id', 'r.created_by')
        .selectAll('r').select(['m.name_ar', 'm.code', 'm.unit', 'u.full_name_ar as created_by_name']).where('r.id', '=', id).executeTakeFirst();
      if (!r) throw NotFound('إشعار السحب غير موجود');
      let aff = tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').innerJoin('branches as br', 'br.id', 'sb.branch_id').innerJoin('storage_locations as l', 'l.id', 'sb.location_id')
        .select(['sb.batch_id', 'sb.location_id', 'sb.branch_id', 'sb.qty_on_hand', 'b.batch_no', 'b.exp_date', 'b.status', 'br.name_ar as branch_name', 'l.name_ar as location_name',
          sql<string>`(SELECT coalesce(sum(qty_delta),0) FROM midad.stock_movements mv WHERE mv.batch_id = sb.batch_id AND mv.location_id = sb.location_id AND mv.movement_type = 'receipt')`.as('received')])
        .where('b.medicine_id', '=', r.medicine_id).where('b.batch_no', 'in', r.batch_numbers);
      if (req.auth!.branchScope) aff = aff.where('sb.branch_id', 'in', req.auth!.branchScope);
      const affected = await aff.orderBy('br.name_ar').execute();
      const actions = await tx.selectFrom('recall_actions as a').innerJoin('branches as b', 'b.id', 'a.branch_id').innerJoin('users as u', 'u.id', 'a.performed_by').innerJoin('batches as bt', 'bt.id', 'a.batch_id')
        .selectAll('a').select(['b.name_ar as branch_name', 'u.full_name_ar as performed_by_name', 'bt.batch_no']).where('a.recall_id', '=', id).orderBy('a.performed_at').execute();
      const pending = affected.filter((x) => Number(x.qty_on_hand) > 0).length;
      return { recall: { ...r, status_label: RECALL_STATUS[r.status] }, affected, actions, pending, can: { manage: req.auth!.permissions.has('recalls.manage') && r.status !== 'closed' } };
    });
  });

  // تسجيل إشعار سحب: يحدد كل الدفعات المطابقة ويوقف صرفها فوراً
  app.post('/api/recalls', auth, async (req) => {
    requirePermission(req, 'recalls.manage');
    const b = z.object({ medicineId: uuid, batchNumbers: z.array(z.string().trim().min(1).max(60)).min(1, 'أدخل رقم تشغيلة واحداً على الأقل').max(50),
      noticeRef: z.string().trim().min(1, 'رقم الإشعار أو التعميم مطلوب').max(80), noticeSource: z.string().trim().min(2, 'جهة الإشعار مطلوبة').max(200), noticeDate: isoDate,
      severity: z.enum(['class_1', 'class_2', 'class_3', 'unspecified']).default('unspecified'), instructions: optText(2000) }).parse(req.body);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'recall_create', async () => {
      const med = await tx.selectFrom('medicines').select(['name_ar']).where('id', '=', b.medicineId).executeTakeFirst();
      if (!med) throw NotFound('الدواء غير موجود');
      const number = await nextNumber(tx, req.auth!.institutionId!, 'recall', 'RCL');
      const batchNumbers = [...new Set(b.batchNumbers)];
      const r = await tx.insertInto('recalls').values({ institution_id: req.auth!.institutionId, number, notice_ref: b.noticeRef, notice_source: b.noticeSource, notice_date: b.noticeDate,
        medicine_id: b.medicineId, batch_numbers: batchNumbers, severity: b.severity, instructions: b.instructions, status: 'open', created_by: req.auth!.userId }).returning('id').executeTakeFirstOrThrow();
      const batches = await tx.selectFrom('batches').select(['id', 'batch_no']).where('medicine_id', '=', b.medicineId).where('batch_no', 'in', batchNumbers).execute();
      for (const bt of batches) await setBatchStatus(tx, req, bt.id, 'recalled', `سحب ${number}`, 'recall', r.id);
      const branches = await tx.selectFrom('stock_balances').select('branch_id').distinct().where('batch_id', 'in', batches.length ? batches.map((x) => x.id) : ['00000000-0000-0000-0000-000000000000']).where('qty_on_hand', '>', 0).execute();
      for (const br of branches) await notify(tx, req, { permission: 'inventory.view', branchId: br.branch_id }, { kind: 'recall', severity: 'critical', title: `سحب دواء: ${med.name_ar}`,
        body: `التشغيلات: ${batchNumbers.join('، ')} — أوقف الصرف واعزل الكمية`, link: `/recalls/${r.id}`, dedupeKey: `rcl:${r.id}` });
      if (batches.length) await tx.updateTable('recalls').set({ status: 'in_progress' }).where('id', '=', r.id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'recall_create', entityType: 'recall', entityId: r.id, after: { ...b, matched: batches.length } });
      return { id: r.id, number, matchedBatches: batches.length, branches: branches.length };
    }));
  });

  // إجراء على دفعة في موقع: يخصم الكمية المعادة/المسلمة/المتلفة من المخزون بحركة recall_return
  app.post('/api/recalls/:id/actions', auth, async (req) => {
    requirePermission(req, 'recalls.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ batchId: uuid, locationId: uuid, action: z.enum(['quarantined', 'returned_to_supplier', 'handed_to_authority', 'destroyed', 'none_found']),
      qtyFound: z.coerce.number().min(0), qtyReturned: z.coerce.number().min(0).default(0), notes: optText(500) }).parse(req.body);
    if (b.qtyReturned > b.qtyFound) throw BadRequest('الكمية المعادة أكبر من الموجودة');
    if (['returned_to_supplier', 'handed_to_authority', 'destroyed'].includes(b.action) && b.qtyReturned <= 0) throw BadRequest('أدخل الكمية التي خرجت من المخزون');
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'recall_action', async () => {
      const r = await tx.selectFrom('recalls').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw NotFound('إشعار السحب غير موجود');
      if (r.status === 'closed') throw BadRequest('السحب مغلق');
      const bal = await tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').select(['sb.branch_id', 'sb.qty_on_hand', 'b.batch_no', 'b.medicine_id'])
        .where('sb.batch_id', '=', b.batchId).where('sb.location_id', '=', b.locationId).executeTakeFirst();
      if (!bal || bal.medicine_id !== r.medicine_id || !r.batch_numbers.includes(bal.batch_no)) throw BadRequest('الدفعة غير مشمولة بهذا السحب');
      if (req.auth!.branchScope && !req.auth!.branchScope.includes(bal.branch_id)) throw BadRequest('الفرع خارج صلاحيتك');
      if (b.qtyReturned > Number(bal.qty_on_hand)) throw BadRequest(`الكمية أكبر من الرصيد الحالي (${Number(bal.qty_on_hand)})`);
      const a = await tx.insertInto('recall_actions').values({ institution_id: req.auth!.institutionId, recall_id: id, batch_id: b.batchId, branch_id: bal.branch_id, location_id: b.locationId,
        qty_found: b.qtyFound, qty_returned: b.qtyReturned, action: b.action, notes: b.notes, performed_by: req.auth!.userId }).returning('id').executeTakeFirstOrThrow();
      if (b.qtyReturned > 0) await post(tx, { batchId: b.batchId, locationId: b.locationId, type: 'recall_return', delta: -b.qtyReturned, reason: `سحب ${r.number}: ${RECALL_ACTION[b.action]}`, refType: 'recall_action', refId: id, refLineId: a.id });
      if (r.status === 'open') await tx.updateTable('recalls').set({ status: 'in_progress' }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'recall_action', entityType: 'recall', entityId: id, after: b });
      return { ok: true };
    }));
  });

  app.post('/api/recalls/:id/close', auth, async (req) => {
    requirePermission(req, 'recalls.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ comment: optText(500), force: z.boolean().default(false) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.selectFrom('recalls').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw NotFound('إشعار السحب غير موجود');
      if (r.status === 'closed') throw BadRequest('السحب مغلق مسبقاً');
      const left = (await sql<{ q: string }>`SELECT coalesce(sum(sb.qty_on_hand),0) q FROM midad.stock_balances sb JOIN midad.batches b ON b.id = sb.batch_id
        WHERE b.medicine_id = ${r.medicine_id} AND b.batch_no = ANY(${r.batch_numbers}::text[])`.execute(tx)).rows[0];
      if (Number(left.q) > 0 && !b.force) throw BadRequest(`ما زالت ${Number(left.q)} وحدة من الدفعات المسحوبة في المخزون. سجّل إجراءها أو أغلق مع ذكر السبب`);
      if (Number(left.q) > 0 && (!b.comment || b.comment.length < 5)) throw BadRequest('اذكر سبب الإغلاق مع وجود كمية متبقية');
      await tx.updateTable('recalls').set({ status: 'closed', closed_at: new Date() }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'recall_close', entityType: 'recall', entityId: id, after: { comment: b.comment, remaining: Number(left.q) } });
      return { ok: true };
    });
  });
}
