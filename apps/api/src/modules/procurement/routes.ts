import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { assertBranch, idempotent, isoDate, nextNumber, optText, pageParams, pickBranch, qty, uuid } from '../../core/helpers.js';
import { notify } from '../../core/notify.js';
import { sql, withTenant } from '../../db.js';
import { ensureBatch, post } from '../inventory/routes.js';

export const PO_STATUS: Record<string, string> = { new: 'جديد', under_review: 'قيد المراجعة', approved: 'معتمد', sent: 'مرسل للمورد', partially_received: 'استلام جزئي',
  completed: 'مكتمل', rejected: 'مرفوض', cancelled: 'ملغى' };

export async function procurementRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const canSee = (req: FastifyRequest) => ['procurement.request', 'procurement.approve', 'procurement.receive'].some((p) => req.auth!.permissions.has(p));

  // تعديل وتعطيل المورد
  app.put('/api/suppliers/:id', auth, async (req) => {
    requirePermission(req, 'suppliers.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ nameAr: z.string().trim().min(2, 'اسم المورد مطلوب').max(200), contactPerson: optText(120), phone: optText(40), email: z.string().email('بريد غير صالح').optional().nullable().or(z.literal('').transform(() => null)),
      address: optText(300), crNumber: optText(40), defaultLeadTimeDays: z.coerce.number().int().min(0).max(365).optional().nullable(), managementNotes: optText(1000), isActive: z.boolean().default(true) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('suppliers').selectAll().where('id', '=', id).executeTakeFirst();
      if (!before) throw NotFound('المورد غير موجود');
      await tx.updateTable('suppliers').set({ name_ar: b.nameAr, contact_person: b.contactPerson, phone: b.phone, email: b.email ?? null, address: b.address, cr_number: b.crNumber,
        default_lead_time_days: b.defaultLeadTimeDays ?? null, management_notes: b.managementNotes, is_active: b.isActive }).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'supplier_update', entityType: 'supplier', entityId: id, before, after: b });
      return { ok: true };
    });
  });
  // سجل المورد: الطلبات وأداء التوريد
  app.get('/api/suppliers/:id', auth, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const s = await tx.selectFrom('suppliers').selectAll().where('id', '=', id).executeTakeFirst();
      if (!s) throw NotFound('المورد غير موجود');
      const orders = await tx.selectFrom('purchase_orders').select(['id', 'number', 'status', 'created_at', 'expected_at',
        sql<string>`(SELECT coalesce(sum(qty_ordered*unit_price),0) FROM midad.purchase_order_items i WHERE i.po_id = purchase_orders.id)`.as('value')])
        .where('supplier_id', '=', id).orderBy('created_at', 'desc').limit(50).execute();
      const perf = (await sql<any>`SELECT count(DISTINCT po.id)::int orders, count(DISTINCT gr.id)::int receipts,
          round(avg(EXTRACT(epoch FROM gr.received_at - po.sent_at)/86400)::numeric, 1) avg_days,
          coalesce(sum(gl.rejected_qty),0) rejected, coalesce(sum(gl.qty),0) received
        FROM midad.purchase_orders po LEFT JOIN midad.goods_receipts gr ON gr.po_id = po.id LEFT JOIN midad.goods_receipt_lines gl ON gl.receipt_id = gr.id
        WHERE po.supplier_id = ${id}`.execute(tx)).rows[0];
      return { supplier: s, orders, performance: perf };
    });
  });

  // اقتراحات الشراء من حدود المخزون: الكمية = الحد الأعلى (أو ضعف الحد الأدنى) − المتاح − الوارد المفتوح
  app.get('/api/procurement/suggestions', auth, async (req) => {
    requirePermission(req, 'procurement.request');
    const q = z.object({ branchId: uuid.optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      const rows = (await sql<any>`
        WITH a AS (SELECT branch_id, medicine_id, sum(qty_available) avail FROM midad.v_branch_medicine_stock GROUP BY 1,2),
        o AS (SELECT po.branch_id, i.medicine_id, sum(i.qty_ordered - i.qty_received) open_qty FROM midad.purchase_orders po JOIN midad.purchase_order_items i ON i.po_id = po.id
               WHERE po.status IN ('new','under_review','approved','sent','partially_received') GROUP BY 1,2),
        c AS (SELECT branch_id, medicine_id, sum(-qty_delta)/30.0 daily FROM midad.stock_movements WHERE movement_type = 'dispense' AND performed_at > now() - interval '30 days' GROUP BY 1,2)
        SELECT s.branch_id, b.name_ar branch_name, m.id medicine_id, m.code, m.name_ar, m.unit, m.default_unit_price, s.min_qty, s.max_qty, s.safety_stock, coalesce(s.lead_time_days, ist.default_lead_time_days, 7) lead_time,
               coalesce(a.avail,0) available, coalesce(o.open_qty,0) on_order, round(coalesce(c.daily,0),2) daily_use,
               (SELECT b2.supplier_id FROM midad.batches b2 WHERE b2.medicine_id = m.id AND b2.supplier_id IS NOT NULL ORDER BY b2.created_at DESC LIMIT 1) last_supplier
          FROM midad.branch_medicine_settings s JOIN midad.medicines m ON m.id = s.medicine_id AND m.is_active JOIN midad.branches b ON b.id = s.branch_id
          LEFT JOIN midad.institution_settings ist ON ist.institution_id = s.institution_id
          LEFT JOIN a ON a.branch_id = s.branch_id AND a.medicine_id = s.medicine_id
          LEFT JOIN o ON o.branch_id = s.branch_id AND o.medicine_id = s.medicine_id
          LEFT JOIN c ON c.branch_id = s.branch_id AND c.medicine_id = s.medicine_id
         WHERE s.min_qty > 0 AND coalesce(a.avail,0) + coalesce(o.open_qty,0) <= s.min_qty + coalesce(c.daily,0) * coalesce(s.lead_time_days, ist.default_lead_time_days, 7)
           AND (${branchId ?? null}::uuid IS NULL OR s.branch_id = ${branchId ?? null})
           AND (${req.auth!.branchScope ?? null}::uuid[] IS NULL OR s.branch_id = ANY(${req.auth!.branchScope ?? null}::uuid[]))
         ORDER BY coalesce(a.avail,0) / nullif(s.min_qty,0) NULLS FIRST LIMIT 200`.execute(tx)).rows;
      return { items: rows.map((r: any) => {
        const target = Number(r.max_qty ?? 0) || Number(r.min_qty) * 2 + Number(r.daily_use) * Number(r.lead_time);
        const suggested = Math.max(Math.ceil(target - Number(r.available) - Number(r.on_order)), 0);
        return { ...r, suggested_qty: suggested, basis: { formula: 'الحد الأعلى − المتاح − الكمية تحت الطلب', target: Math.round(target), available: Number(r.available), on_order: Number(r.on_order), daily_use: Number(r.daily_use), lead_time: Number(r.lead_time) } };
      }).filter((r: any) => r.suggested_qty > 0) };
    });
  });

  app.get('/api/purchase-orders', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    const q = pageParams.extend({ status: z.string().max(30).optional(), branchId: uuid.optional(), supplierId: uuid.optional(), search: z.string().trim().max(60).optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('purchase_orders as p').innerJoin('branches as b', 'b.id', 'p.branch_id').innerJoin('suppliers as s', 's.id', 'p.supplier_id').innerJoin('users as u', 'u.id', 'p.requested_by');
      if (branchId) base = base.where('p.branch_id', '=', branchId); else if (req.auth!.branchScope) base = base.where('p.branch_id', 'in', req.auth!.branchScope);
      if (q.status === 'open') base = base.where('p.status', 'in', ['new', 'under_review', 'approved', 'sent', 'partially_received']); else if (q.status) base = base.where('p.status', '=', q.status);
      if (q.supplierId) base = base.where('p.supplier_id', '=', q.supplierId);
      if (q.search) base = base.where((eb) => eb.or([eb('p.number', 'ilike', `%${q.search}%`), eb('s.name_ar', 'ilike', `%${q.search}%`)]));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['p.id', 'p.number', 'p.status', 'p.origin', 'p.expected_at', 'p.created_at', 'p.updated_at', 'b.name_ar as branch_name', 's.name_ar as supplier_name', 'u.full_name_ar as requested_by_name',
        sql<number>`(SELECT count(*)::int FROM midad.purchase_order_items i WHERE i.po_id = p.id)`.as('lines'),
        sql<string>`(SELECT coalesce(sum(i.qty_ordered*i.unit_price),0) FROM midad.purchase_order_items i WHERE i.po_id = p.id)`.as('value')])
        .orderBy('p.updated_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize };
    });
  });

  app.get('/api/purchase-orders/:id', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const po = await tx.selectFrom('purchase_orders as p').innerJoin('branches as b', 'b.id', 'p.branch_id').innerJoin('suppliers as s', 's.id', 'p.supplier_id')
        .innerJoin('users as u', 'u.id', 'p.requested_by').leftJoin('users as a', 'a.id', 'p.approved_by')
        .selectAll('p').select(['b.name_ar as branch_name', 's.name_ar as supplier_name', 's.phone as supplier_phone', 's.email as supplier_email', 'u.full_name_ar as requested_by_name', 'a.full_name_ar as approved_by_name'])
        .where('p.id', '=', id).executeTakeFirst();
      if (!po) throw NotFound('طلب الشراء غير موجود');
      assertBranch(req, po.branch_id);
      const items = await tx.selectFrom('purchase_order_items as i').innerJoin('medicines as m', 'm.id', 'i.medicine_id')
        .selectAll('i').select(['m.name_ar', 'm.code', 'm.unit', 'm.storage_requirement']).where('i.po_id', '=', id).orderBy('m.name_ar').execute();
      const receipts = await tx.selectFrom('goods_receipts as g').innerJoin('users as u', 'u.id', 'g.received_by').selectAll('g').select('u.full_name_ar as received_by_name')
        .where('g.po_id', '=', id).orderBy('g.received_at').execute();
      const lines = receipts.length ? await tx.selectFrom('goods_receipt_lines as l').innerJoin('batches as b', 'b.id', 'l.batch_id').innerJoin('storage_locations as sl', 'sl.id', 'l.location_id')
        .selectAll('l').select(['b.batch_no', 'b.exp_date', 'sl.name_ar as location_name']).where('l.receipt_id', 'in', receipts.map((r) => r.id)).execute() : [];
      const p = req.auth!.permissions; const mine = po.requested_by === req.auth!.userId;
      return { po: { ...po, status_label: PO_STATUS[po.status] }, items, receipts: receipts.map((r) => ({ ...r, lines: lines.filter((l) => l.receipt_id === r.id) })), can: {
        edit: po.status === 'new' && (mine || p.has('procurement.approve')),
        submit: po.status === 'new' && (mine || p.has('procurement.request')),
        approve: ['new', 'under_review'].includes(po.status) && p.has('procurement.approve') && !mine,
        send: po.status === 'approved' && p.has('procurement.approve'),
        receive: ['sent', 'partially_received'].includes(po.status) && p.has('procurement.receive'),
        close: po.status === 'partially_received' && p.has('procurement.approve'),
        cancel: ['new', 'under_review', 'approved'].includes(po.status) && (mine || p.has('procurement.approve')) } };
    });
  });

  const PoBody = z.object({ branchId: uuid, supplierId: uuid, expectedAt: isoDate.optional().nullable().or(z.literal('').transform(() => null)), notes: optText(1000),
    origin: z.enum(['manual', 'min_level_suggestion', 'forecast_suggestion']).default('manual'),
    items: z.array(z.object({ medicineId: uuid, qty, unitPrice: z.coerce.number().min(0).default(0), basis: z.record(z.string(), z.any()).optional().nullable() })).min(1, 'أضف صنفاً واحداً على الأقل').max(200) });

  app.post('/api/purchase-orders', auth, async (req) => {
    requirePermission(req, 'procurement.request');
    const b = PoBody.parse(req.body);
    assertBranch(req, b.branchId);
    if (new Set(b.items.map((i) => i.medicineId)).size !== b.items.length) throw BadRequest('الصنف مكرر في الطلب');
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'po_create', async () => {
      const sup = await tx.selectFrom('suppliers').select(['is_active']).where('id', '=', b.supplierId).executeTakeFirst();
      if (!sup?.is_active) throw BadRequest('المورد غير نشط');
      const number = await nextNumber(tx, req.auth!.institutionId!, 'purchase_order', 'PO');
      const po = await tx.insertInto('purchase_orders').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, supplier_id: b.supplierId, number, origin: b.origin,
        status: 'new', expected_at: b.expectedAt ?? null, requested_by: req.auth!.userId, notes: b.notes }).returning('id').executeTakeFirstOrThrow();
      await tx.insertInto('purchase_order_items').values(b.items.map((i) => ({ institution_id: req.auth!.institutionId, po_id: po.id, medicine_id: i.medicineId, qty_ordered: i.qty, unit_price: i.unitPrice,
        suggestion_basis: i.basis ? JSON.stringify(i.basis) : null }))).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'po_create', entityType: 'purchase_order', entityId: po.id, after: b });
      return { id: po.id, number };
    }));
  });

  app.put('/api/purchase-orders/:id', auth, async (req) => {
    requirePermission(req, 'procurement.request');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = PoBody.omit({ branchId: true, origin: true }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const po = await tx.selectFrom('purchase_orders').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!po) throw NotFound('طلب الشراء غير موجود');
      assertBranch(req, po.branch_id);
      if (po.status !== 'new') throw BadRequest('لا يمكن التعديل بعد إرسال الطلب للمراجعة');
      await tx.updateTable('purchase_orders').set({ supplier_id: b.supplierId, expected_at: b.expectedAt ?? null, notes: b.notes, row_version: sql`row_version + 1` }).where('id', '=', id).execute();
      await tx.deleteFrom('purchase_order_items').where('po_id', '=', id).execute();
      await tx.insertInto('purchase_order_items').values(b.items.map((i) => ({ institution_id: req.auth!.institutionId, po_id: id, medicine_id: i.medicineId, qty_ordered: i.qty, unit_price: i.unitPrice,
        suggestion_basis: i.basis ? JSON.stringify(i.basis) : null }))).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'po_edit', entityType: 'purchase_order', entityId: id, after: b });
      return { ok: true };
    });
  });

  app.post('/api/purchase-orders/:id/action', auth, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ action: z.enum(['submit', 'approve', 'reject', 'send', 'receive', 'close', 'cancel']), comment: optText(1000),
      receipt: z.object({ supplierInvoiceNo: optText(60), notes: optText(500), lines: z.array(z.object({ poItemId: uuid, batchNo: z.string().trim().min(1, 'رقم التشغيلة مطلوب').max(60), expDate: isoDate,
        mfgDate: isoDate.optional().nullable().or(z.literal('').transform(() => null)), locationId: uuid, qty: z.coerce.number().min(0), rejectedQty: z.coerce.number().min(0).default(0), rejectionNote: optText(300) })).min(1) }).optional() }).parse(req.body);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, `po_${b.action}`, async () => {
      const po = await tx.selectFrom('purchase_orders').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!po) throw NotFound('طلب الشراء غير موجود');
      assertBranch(req, po.branch_id);
      const p = req.auth!.permissions; const mine = po.requested_by === req.auth!.userId;
      const from = (...s: string[]) => { if (!s.includes(po.status)) throw BadRequest(`لا يمكن تنفيذ الإجراء والطلب بحالة «${PO_STATUS[po.status]}»`); };
      const set = (patch: Record<string, unknown>) => tx.updateTable('purchase_orders').set({ ...patch, row_version: sql`row_version + 1` }).where('id', '=', id).execute();
      const link = `/procurement/${id}`;
      switch (b.action) {
        case 'submit': from('new'); if (!p.has('procurement.request')) throw Forbidden(); await set({ status: 'under_review' });
          await notify(tx, req, { permission: 'procurement.approve', excludeSelf: true }, { kind: 'po_review', title: `طلب شراء ${po.number} بانتظار الاعتماد`, link, dedupeKey: `po:${id}:review` }); break;
        case 'approve': from('new', 'under_review'); if (!p.has('procurement.approve')) throw Forbidden(); if (mine) throw Forbidden('لا يعتمد مقدم الطلب طلبه (فصل المهام)');
          await set({ status: 'approved', approved_by: req.auth!.userId, approved_at: new Date() });
          await notify(tx, req, { userIds: [po.requested_by] }, { kind: 'po_approved', title: `اعتُمد طلب الشراء ${po.number}`, link, dedupeKey: `po:${id}:approved` }); break;
        case 'reject': from('new', 'under_review'); if (!p.has('procurement.approve')) throw Forbidden(); if (!b.comment || b.comment.length < 3) throw BadRequest('سبب الرفض مطلوب');
          await set({ status: 'rejected', rejection_reason: b.comment, closed_at: new Date() });
          await notify(tx, req, { userIds: [po.requested_by] }, { kind: 'po_rejected', severity: 'warning', title: `رُفض طلب الشراء ${po.number}`, body: b.comment, link, dedupeKey: `po:${id}:rejected` }); break;
        case 'send': from('approved'); if (!p.has('procurement.approve')) throw Forbidden(); await set({ status: 'sent', sent_at: new Date() });
          await notify(tx, req, { permission: 'procurement.receive', branchId: po.branch_id }, { kind: 'po_sent', title: `طلب الشراء ${po.number} أُرسل للمورد — بانتظار التوريد`, link, dedupeKey: `po:${id}:sent` }); break;
        case 'cancel': from('new', 'under_review', 'approved'); if (!mine && !p.has('procurement.approve')) throw Forbidden(); if (!b.comment || b.comment.length < 3) throw BadRequest('سبب الإلغاء مطلوب');
          await set({ status: 'cancelled', rejection_reason: b.comment, closed_at: new Date() }); break;
        case 'close': from('partially_received'); if (!p.has('procurement.approve')) throw Forbidden(); if (!b.comment || b.comment.length < 3) throw BadRequest('اذكر سبب إغلاق الطلب قبل اكتمال التوريد');
          await set({ status: 'completed', closed_at: new Date(), notes: `${po.notes ? po.notes + '\n' : ''}إغلاق قبل الاكتمال: ${b.comment}` }); break;
        case 'receive': {
          from('sent', 'partially_received'); if (!p.has('procurement.receive')) throw Forbidden();
          if (!b.receipt) throw BadRequest('أدخل بيانات الاستلام');
          const items = await tx.selectFrom('purchase_order_items as i').innerJoin('medicines as m', 'm.id', 'i.medicine_id').selectAll('i').select(['m.name_ar', 'm.storage_requirement']).where('i.po_id', '=', id).execute();
          const number = await nextNumber(tx, req.auth!.institutionId!, 'goods_receipt', 'GRN');
          const gr = await tx.insertInto('goods_receipts').values({ institution_id: req.auth!.institutionId, po_id: id, number, supplier_invoice_no: b.receipt.supplierInvoiceNo, received_by: req.auth!.userId, notes: b.receipt.notes })
            .returning('id').executeTakeFirstOrThrow();
          const today = new Date().toISOString().slice(0, 10); let n = 0;
          const add = new Map<string, number>();
          for (const l of b.receipt.lines) {
            const it = items.find((i) => i.id === l.poItemId); if (!it) throw BadRequest('صنف غير تابع للطلب');
            if (l.qty <= 0 && l.rejectedQty <= 0) continue;
            if (l.rejectedQty > 0 && !l.rejectionNote) throw BadRequest(`اذكر سبب رفض كمية من «${it.name_ar}»`);
            const done = Number(it.qty_received) + (add.get(it.id) ?? 0) + l.qty;
            if (done > Number(it.qty_ordered)) throw BadRequest(`الكمية المستلمة من «${it.name_ar}» تتجاوز المطلوبة (${Number(it.qty_ordered)})`);
            if (l.qty > 0 && l.expDate <= today) throw BadRequest(`لا يمكن استلام «${it.name_ar}» منتهي الصلاحية`);
            const loc = await tx.selectFrom('storage_locations').select(['branch_id', 'kind']).where('id', '=', l.locationId).executeTakeFirst();
            if (!loc || loc.branch_id !== po.branch_id) throw BadRequest('موقع التخزين لا يتبع فرع الطلب');
            if (loc.kind === 'quarantine_area' && l.qty > 0) throw BadRequest('لا يمكن الاستلام في منطقة العزل');
            if (['fridge', 'freezer'].includes(it.storage_requirement) && !['fridge', 'freezer'].includes(loc.kind)) throw BadRequest(`«${it.name_ar}» يتطلب تخزيناً مبرداً`);
            const batch = await ensureBatch(tx, req, { medicineId: it.medicine_id, batchNo: l.batchNo, expDate: l.expDate, mfgDate: l.mfgDate, supplierId: po.supplier_id, unitCost: Number(it.unit_price) || null });
            if (l.qty > 0) {
              const line = await tx.insertInto('goods_receipt_lines').values({ institution_id: req.auth!.institutionId, receipt_id: gr.id, po_item_id: it.id, batch_id: batch.id, location_id: l.locationId,
                qty: l.qty, rejected_qty: l.rejectedQty, rejection_note: l.rejectionNote }).returning('id').executeTakeFirstOrThrow();
              await post(tx, { batchId: batch.id, locationId: l.locationId, type: 'receipt', delta: l.qty, reason: `توريد ${po.number} / ${number}`, refType: 'purchase_receipt', refId: gr.id, refLineId: line.id });
              add.set(it.id, (add.get(it.id) ?? 0) + l.qty); n++;
            }
          }
          if (!n) throw BadRequest('أدخل كمية مستلمة واحدة على الأقل');
          for (const [itemId, q] of add) await tx.updateTable('purchase_order_items').set({ qty_received: sql`qty_received + ${q}` }).where('id', '=', itemId).execute();
          const left = await tx.selectFrom('purchase_order_items').select(sql<number>`count(*)::int`.as('n')).where('po_id', '=', id).whereRef('qty_received', '<', 'qty_ordered').executeTakeFirstOrThrow();
          await set({ status: left.n ? 'partially_received' : 'completed', closed_at: left.n ? null : new Date() });
          await notify(tx, req, { userIds: [po.requested_by] }, { kind: 'po_received', title: left.n ? `استلام جزئي لطلب الشراء ${po.number}` : `اكتمل توريد طلب الشراء ${po.number}`, link, dedupeKey: `po:${id}:rcv:${gr.id}` });
          break;
        }
      }
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: `po_${b.action}`, entityType: 'purchase_order', entityId: id, before: { status: po.status }, after: { comment: b.comment, receipt: b.receipt } });
      return { ok: true };
    }));
  });
}
