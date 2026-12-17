import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { assertBranch, idempotent, isoDate, optText, pageParams, pickBranch, qty, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';

const COLD = ['fridge', 'freezer'];
export async function post(tx: Transaction<any>, p: { batchId: string; locationId: string; type: string; delta: number; reason?: string | null;
  refType?: string | null; refId?: string | null; refLineId?: string | null; consumeReservation?: boolean }) {
  const r = await sql<{ id: number }>`SELECT midad.post_stock_movement(${p.batchId}, ${p.locationId}, ${p.type}, ${p.delta}, ${p.reason ?? null},
    ${p.refType ?? null}, ${p.refId ?? null}, ${p.refLineId ?? null}, NULL, ${p.consumeReservation ?? false}) AS id`.execute(tx);
  return r.rows[0].id;
}

export async function setBatchStatus(tx: Transaction<any>, req: FastifyRequest, batchId: string, to: string, reason: string, refType?: string, refId?: string) {
  const b = await tx.selectFrom('batches').select(['status']).where('id', '=', batchId).forUpdate().executeTakeFirst();
  if (!b) throw NotFound('الدفعة غير موجودة');
  if (b.status === to) return false;
  await tx.updateTable('batches').set({ status: to, status_reason: reason }).where('id', '=', batchId).execute();
  await tx.insertInto('batch_status_history').values({ institution_id: req.auth!.institutionId, batch_id: batchId, from_status: b.status, to_status: to,
    reason, ref_type: refType ?? null, ref_id: refId ?? null, changed_by: req.auth!.userId }).execute();
  return true;
}

// إيجاد الدفعة أو إنشاؤها مع منع تكرار رقم التشغيلة بتاريخ انتهاء مختلف
export async function ensureBatch(tx: Transaction<any>, req: FastifyRequest, b: { medicineId: string; batchNo: string; expDate: string; mfgDate?: string | null; supplierId?: string | null; unitCost?: number | null }) {
  let batch = await tx.selectFrom('batches').select(['id', 'status']).where('medicine_id', '=', b.medicineId)
    .where('batch_no', '=', b.batchNo).where('exp_date', '=', b.expDate).executeTakeFirst();
  if (!batch) {
    const other = await tx.selectFrom('batches').select(['exp_date']).where('medicine_id', '=', b.medicineId).where('batch_no', '=', b.batchNo).executeTakeFirst();
    if (other) throw BadRequest(`التشغيلة ${b.batchNo} مسجلة بتاريخ انتهاء مختلف (${String(other.exp_date).slice(0, 10)}). تحقق من البيانات`);
    batch = await tx.insertInto('batches').values({ institution_id: req.auth!.institutionId, medicine_id: b.medicineId, batch_no: b.batchNo,
      exp_date: b.expDate, mfg_date: b.mfgDate ?? null, supplier_id: b.supplierId ?? null, unit_cost: b.unitCost ?? null })
      .returning(['id', 'status']).executeTakeFirstOrThrow();
  }
  if (!['active', 'depleted'].includes(batch.status)) throw BadRequest(`التشغيلة ${b.batchNo} بحالة لا تسمح بالاستلام (${batch.status})`);
  return batch;
}
export const COLD_KINDS = ['fridge', 'freezer'];

const ReceiveBody = z.object({
  medicineId: uuid, branchId: uuid, locationId: uuid,
  batchNo: z.string().trim().min(1, 'رقم التشغيلة مطلوب').max(60),
  expDate: isoDate, mfgDate: isoDate.optional().nullable().or(z.literal('').transform(() => null)),
  qty, unitCost: z.coerce.number().min(0).optional().nullable(), supplierId: uuid.optional().nullable().or(z.literal('').transform(() => null)),
  note: optText(300),
});

export async function inventoryRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  app.get('/api/org/locations', auth, async (req) => {
    const { branchId } = z.object({ branchId: uuid.optional() }).parse(req.query);
    const b = pickBranch(req, branchId);
    return withTenant(tenant(req), async (tx) => {
      let q = tx.selectFrom('storage_locations as l').innerJoin('branches as b', 'b.id', 'l.branch_id')
        .select(['l.id', 'l.code', 'l.name_ar', 'l.kind', 'l.min_temp_c', 'l.max_temp_c', 'l.branch_id', 'b.name_ar as branch_name'])
        .where('l.is_active', '=', true).orderBy('b.name_ar').orderBy('l.name_ar');
      if (b) q = q.where('l.branch_id', '=', b); else if (req.auth!.branchScope) q = q.where('l.branch_id', 'in', req.auth!.branchScope);
      return { items: await q.execute() };
    });
  });

  // استلام (وارد): إنشاء الدفعة أو استخدامها ثم حركة receipt
  app.post('/api/stock/receive', auth, async (req) => {
    requirePermission(req, 'inventory.receive');
    const b = ReceiveBody.parse(req.body);
    assertBranch(req, b.branchId);
    if (b.mfgDate && b.mfgDate >= b.expDate) throw BadRequest('تاريخ التصنيع يجب أن يسبق تاريخ الانتهاء');
    if (b.expDate < new Date().toISOString().slice(0, 10)) throw BadRequest('لا يمكن استلام دفعة منتهية الصلاحية');
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'receive', async () => {
      const med = await tx.selectFrom('medicines').select(['id', 'name_ar', 'storage_requirement']).where('id', '=', b.medicineId).executeTakeFirst();
      if (!med) throw NotFound('الدواء غير موجود');
      const loc = await tx.selectFrom('storage_locations').select(['id', 'branch_id', 'kind', 'name_ar']).where('id', '=', b.locationId).executeTakeFirst();
      if (!loc || loc.branch_id !== b.branchId) throw BadRequest('موقع التخزين لا يتبع الفرع المحدد');
      if (loc.kind === 'quarantine_area') throw BadRequest('لا يمكن الاستلام في منطقة العزل');
      if (COLD.includes(med.storage_requirement) && !COLD.includes(loc.kind))
        throw BadRequest(`«${med.name_ar}» يتطلب تخزيناً مبرداً؛ اختر ثلاجة أو مجمداً`);
      const batch = await ensureBatch(tx, req, { medicineId: b.medicineId, batchNo: b.batchNo, expDate: b.expDate, mfgDate: b.mfgDate, supplierId: b.supplierId, unitCost: b.unitCost });
      const ref = randomUUID();
      const mv = await post(tx, { batchId: batch.id, locationId: b.locationId, type: 'receipt', delta: b.qty, reason: b.note ?? 'استلام',
        refType: 'manual_receipt', refId: ref, refLineId: ref });
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'receive', entityType: 'batch', entityId: batch.id, after: b, ip: req.ip });
      return { batchId: batch.id, movementId: mv };
    }));
  });

  // اقتراح الصرف حسب FEFO (بدون تنفيذ) لعرضه قبل التأكيد
  app.get('/api/stock/fefo', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const q = z.object({ medicineId: uuid, branchId: uuid }).parse(req.query);
    assertBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => ({ items: await tx.selectFrom('v_dispensable_stock as d').innerJoin('storage_locations as l', 'l.id', 'd.location_id')
      .select(['d.batch_id', 'd.batch_no', 'd.exp_date', 'd.location_id', 'l.name_ar as location_name', 'd.qty_available', 'd.fefo_rank'])
      .where('d.medicine_id', '=', q.medicineId).where('d.branch_id', '=', q.branchId).orderBy('d.exp_date').orderBy('d.qty_available').execute() }));
  });

  // الصرف: FEFO تلقائياً عبر عدة دفعات، أو دفعة محددة بتجاوز موثق
  app.post('/api/stock/dispense', auth, async (req) => {
    requirePermission(req, 'inventory.dispense');
    const b = z.object({ medicineId: uuid, branchId: uuid, qty, batchId: uuid.optional().nullable(),
      overrideReason: optText(300), note: optText(300),
      prescription: z.object({ rxNumber: z.string().trim().min(1, 'رقم الوصفة مطلوب').max(60), prescriber: z.string().trim().min(2, 'اسم الطبيب الواصف مطلوب').max(120),
        issuer: optText(150), rxDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().or(z.literal('').transform(() => null)), patientRef: optText(80) }).optional().nullable() }).parse(req.body);
    assertBranch(req, b.branchId);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'dispense', async () => {
      // الأدوية التي تحتاج وصفة لا تُصرف إلا ببيانات الوصفة؛ المراقبة تحتاج أيضاً مرجع المريض
      const med = await tx.selectFrom('medicines').select(['rx_class', 'name_ar']).where('id', '=', b.medicineId).executeTakeFirst();
      if (!med) throw NotFound('الدواء غير موجود');
      if (med.rx_class !== 'otc') {
        if (!b.prescription) throw new AppError(400, 'prescription_required', `«${med.name_ar}» ${med.rx_class === 'controlled' ? 'دواء مراقب' : 'دواء بوصفة طبية'}: أدخل رقم الوصفة واسم الطبيب الواصف`);
        if (med.rx_class === 'controlled' && !b.prescription.patientRef) throw new AppError(400, 'patient_required', 'الدواء المراقب يتطلب مرجع المريض (الرقم المدني أو رقم الملف)');
        if (b.prescription.rxDate && b.prescription.rxDate > new Date().toISOString().slice(0, 10)) throw BadRequest('تاريخ الوصفة في المستقبل');
      }
      const settings = await tx.selectFrom('institution_settings').select('fefo_policy').executeTakeFirst();
      const policy = settings?.fefo_policy ?? 'enforce';
      const rows = await tx.selectFrom('v_dispensable_stock').select(['batch_id', 'batch_no', 'exp_date', 'location_id', 'qty_available'])
        .where('medicine_id', '=', b.medicineId).where('branch_id', '=', b.branchId).orderBy('exp_date').orderBy('qty_available').execute();
      const available = rows.reduce((s, r) => s + Number(r.qty_available), 0);
      if (!rows.length) {
        const any = await tx.selectFrom('v_branch_medicine_stock').select(['qty_expired', 'qty_quarantined'])
          .where('medicine_id', '=', b.medicineId).where('branch_id', '=', b.branchId).executeTakeFirst();
        if (any && Number(any.qty_quarantined) > 0) throw new AppError(409, 'batch_not_dispensable', 'كل الكمية الموجودة معزولة ولا يمكن صرفها');
        if (any && Number(any.qty_expired) > 0) throw new AppError(409, 'expired_batch', 'كل الكمية الموجودة منتهية الصلاحية ولا يمكن صرفها');
        throw new AppError(409, 'insufficient_stock', 'لا يوجد رصيد متاح لهذا الدواء في الفرع');
      }
      if (b.qty > available) throw new AppError(409, 'insufficient_stock', `الكمية المطلوبة (${b.qty}) أكبر من المتاح للصرف (${available})`);
      let plan: { batch_id: string; batch_no: string; location_id: string; take: number }[] = [];
      let overridden = false;
      if (b.batchId && rows[0].batch_id !== b.batchId) {
        // اختيار دفعة غير الأقرب انتهاءً = تجاوز FEFO
        if (policy === 'enforce') {
          if (!req.auth!.permissions.has('inventory.fefo_override')) throw Forbidden('سياسة FEFO مفعّلة: يجب الصرف من الدفعة الأقرب انتهاءً. التجاوز يحتاج صلاحية مسؤول');
          if (!b.overrideReason || b.overrideReason.length < 5) throw BadRequest('اكتب سبب تجاوز FEFO (5 أحرف على الأقل)');
        }
        const sel = rows.filter((r) => r.batch_id === b.batchId);
        if (!sel.length) throw BadRequest('الدفعة المحددة غير متاحة للصرف (منتهية أو معزولة أو بلا رصيد)');
        let left = b.qty;
        for (const r of sel) { const t = Math.min(left, Number(r.qty_available)); if (t > 0) plan.push({ ...r, take: t }); left -= t; }
        if (left > 0) throw new AppError(409, 'insufficient_stock', 'رصيد الدفعة المحددة لا يكفي');
        overridden = true;
      } else {
        let left = b.qty;
        for (const r of rows) { if (left <= 0) break; const t = Math.min(left, Number(r.qty_available)); plan.push({ ...r, take: t }); left -= t; }
      }
      const ref = randomUUID();
      const reason = overridden ? `صرف بتجاوز FEFO: ${b.overrideReason}` : (b.note ?? 'صرف');
      for (const p of plan) await post(tx, { batchId: p.batch_id, locationId: p.location_id, type: 'dispense', delta: -p.take, reason: med.rx_class !== 'otc' ? `${reason} · وصفة ${b.prescription!.rxNumber}` : reason, refType: 'dispense', refId: ref });
      if (med.rx_class !== 'otc') await tx.insertInto('dispense_prescriptions').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, medicine_id: b.medicineId, dispense_ref: ref,
        rx_class: med.rx_class, rx_number: b.prescription!.rxNumber, prescriber: b.prescription!.prescriber, issuer: b.prescription!.issuer, rx_date: b.prescription!.rxDate ?? null,
        patient_ref: b.prescription!.patientRef, qty: b.qty, dispensed_by: req.auth!.userId }).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: overridden ? 'dispense_fefo_override' : 'dispense',
        entityType: 'medicine', entityId: b.medicineId, after: { ...b, plan }, ip: req.ip });
      return { reference: ref, allocations: plan.map((p) => ({ batchNo: p.batch_no, qty: p.take })), fefoOverride: overridden };
    }));
  });

  // تسويات: تالف، إرجاع من مريض، تصحيح موثق
  app.post('/api/stock/adjust', auth, async (req) => {
    const b = z.object({ batchId: uuid, locationId: uuid, type: z.enum(['damage', 'return_from_patient', 'correction']),
      qty, direction: z.enum(['in', 'out']).default('out'), reason: z.string().trim().min(5, 'اكتب السبب (5 أحرف على الأقل)').max(300) }).parse(req.body);
    requirePermission(req, b.type === 'correction' ? 'counts.approve' : 'inventory.dispense');
    const delta = b.type === 'damage' ? -b.qty : b.type === 'return_from_patient' ? b.qty : (b.direction === 'in' ? b.qty : -b.qty);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'adjust', async () => {
      const loc = await tx.selectFrom('storage_locations').select('branch_id').where('id', '=', b.locationId).executeTakeFirst();
      if (!loc) throw NotFound('الموقع غير موجود');
      assertBranch(req, loc.branch_id);
      const id = await post(tx, { batchId: b.batchId, locationId: b.locationId, type: b.type, delta, reason: b.reason, refType: 'manual' });
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'adjust_' + b.type, entityType: 'batch', entityId: b.batchId, after: b, ip: req.ip });
      return { movementId: id };
    }));
  });

  app.get('/api/movements', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const q = pageParams.extend({ branchId: uuid.optional(), medicineId: uuid.optional(), type: z.string().max(40).optional(),
      from: isoDate.optional(), to: isoDate.optional(), search: z.string().trim().max(100).optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('stock_movements as mv').innerJoin('medicines as m', 'm.id', 'mv.medicine_id').innerJoin('batches as b', 'b.id', 'mv.batch_id')
        .innerJoin('users as u', 'u.id', 'mv.performed_by').innerJoin('branches as br', 'br.id', 'mv.branch_id').innerJoin('storage_locations as l', 'l.id', 'mv.location_id');
      if (branchId) base = base.where('mv.branch_id', '=', branchId); else if (req.auth!.branchScope) base = base.where('mv.branch_id', 'in', req.auth!.branchScope);
      if (q.medicineId) base = base.where('mv.medicine_id', '=', q.medicineId);
      if (q.type) base = base.where('mv.movement_type', '=', q.type);
      if (q.from) base = base.where('mv.performed_at', '>=', new Date(q.from + 'T00:00:00+04:00'));
      if (q.to) base = base.where('mv.performed_at', '<', new Date(new Date(q.to + 'T00:00:00+04:00').getTime() + 86400_000));
      if (q.search) base = base.where((eb) => eb.or([eb('m.name_ar', 'ilike', `%${q.search}%`), eb('b.batch_no', 'ilike', `%${q.search}%`)]));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['mv.id', 'mv.movement_type', 'mv.qty_delta', 'mv.balance_after', 'mv.reason', 'mv.performed_at', 'mv.unit_cost',
        'm.name_ar as medicine_name', 'm.unit', 'b.batch_no', 'u.full_name_ar as user_name', 'br.name_ar as branch_name', 'l.name_ar as location_name'])
        .orderBy('mv.performed_at', 'desc').orderBy('mv.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize };
    });
  });

  // متابعة الصلاحية: دفعات لها رصيد مع تصنيف الأيام المتبقية
  app.get('/api/expiry', auth, async (req) => {
    requirePermission(req, 'expiry.view');
    const q = pageParams.extend({ branchId: uuid.optional(), bucket: z.enum(['all', 'expired', 'within_30', 'within_60', 'within_90', 'safe']).default('all'),
      search: z.string().trim().max(100).optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      const bucket = sql<string>`CASE WHEN b.exp_date < current_date THEN 'expired' WHEN b.exp_date <= current_date + 30 THEN 'within_30'
        WHEN b.exp_date <= current_date + 60 THEN 'within_60' WHEN b.exp_date <= current_date + 90 THEN 'within_90' ELSE 'safe' END`;
      let base = tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
        .innerJoin('branches as br', 'br.id', 'sb.branch_id').innerJoin('storage_locations as l', 'l.id', 'sb.location_id').where('sb.qty_on_hand', '>', 0);
      if (branchId) base = base.where('sb.branch_id', '=', branchId); else if (req.auth!.branchScope) base = base.where('sb.branch_id', 'in', req.auth!.branchScope);
      if (q.search) base = base.where((eb) => eb.or([eb('m.name_ar', 'ilike', `%${q.search}%`), eb('b.batch_no', 'ilike', `%${q.search}%`), eb('m.code', 'ilike', `%${q.search}%`)]));
      const counts = await base.select([bucket.as('bucket'), sql<number>`count(*)::int`.as('n'), sql<string>`sum(sb.qty_on_hand * coalesce(b.unit_cost,0))`.as('value')])
        .groupBy(sql`1`).execute();
      if (q.bucket !== 'all') base = base.where(bucket, '=', q.bucket);
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['b.id as batch_id', 'b.batch_no', 'b.exp_date', 'b.status', 'b.unit_cost', 'm.id as medicine_id', 'm.name_ar as medicine_name',
        'm.code', 'm.unit', 'br.name_ar as branch_name', 'sb.location_id', 'l.name_ar as location_name', 'sb.qty_on_hand',
        sql<number>`(b.exp_date - current_date)`.as('days_left'), bucket.as('bucket')])
        .orderBy('b.exp_date').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, counts, page: q.page, pageSize: q.pageSize };
    });
  });

  // عزل دفعة يدوياً أو فك عزلها بعد التقييم
  app.post('/api/batches/:id/status', auth, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ action: z.enum(['quarantine', 'release']), reason: z.string().trim().min(5, 'اكتب السبب (5 أحرف على الأقل)').max(300) }).parse(req.body);
    requirePermission(req, b.action === 'release' ? 'storage.assess' : 'storage.record');
    return withTenant(tenant(req), async (tx) => {
      const cur = await tx.selectFrom('batches').select(['status', 'exp_date']).where('id', '=', id).executeTakeFirst();
      if (!cur) throw NotFound('الدفعة غير موجودة');
      if (b.action === 'release' && cur.status !== 'quarantined') throw BadRequest('الدفعة ليست معزولة');
      if (b.action === 'quarantine' && cur.status !== 'active') throw BadRequest('لا يمكن عزل دفعة بحالة ' + cur.status);
      await setBatchStatus(tx, req, id, b.action === 'quarantine' ? 'quarantined' : 'active', b.reason, 'manual');
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'batch_' + b.action, entityType: 'batch', entityId: id, after: b });
      return { ok: true };
    });
  });
}
