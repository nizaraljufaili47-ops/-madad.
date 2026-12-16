import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { idempotent, isoDate, nextNumber, optText, pageParams, qty, uuid } from '../../core/helpers.js';
import { notify } from '../../core/notify.js';
import { sql, withTenant } from '../../db.js';
import { post } from '../inventory/routes.js';

export const TRANSFER_STATUS: Record<string, string> = { pending_approval: 'بانتظار الموافقة', approved: 'معتمد', dispatched: 'تم الإرسال', partially_received: 'استلام جزئي',
  received: 'تم الاستلام', rejected: 'مرفوض', cancelled: 'ملغى', draft: 'مسودة' };
const inScope = (req: FastifyRequest, branchId: string) => !req.auth!.branchScope || req.auth!.branchScope.includes(branchId);

export async function transferRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const canSee = (req: FastifyRequest) => ['transfers.request', 'transfers.approve', 'transfers.dispatch'].some((p) => req.auth!.permissions.has(p));

  // كل فروع المؤسسة النشطة (لطلب دواء من فرع آخر خارج نطاق المستخدم)
  app.get('/api/transfers/branches', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    return withTenant(tenant(req), async (tx) => ({ items: await tx.selectFrom('branches').select(['id', 'name_ar', 'code', 'kind']).where('is_active', '=', true).orderBy('name_ar').execute() }));
  });

  // مخزون متاح للتحويل في فرع (المصدر) — رصيد متاح غير محجوز لدفعات صالحة
  app.get('/api/transfers/source-stock', auth, async (req) => {
    requirePermission(req, 'transfers.request');
    const q = z.object({ branchId: uuid, medicineId: uuid.optional(), search: z.string().trim().max(100).optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      let b = tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
        .innerJoin('storage_locations as l', 'l.id', 'sb.location_id')
        .select(['sb.batch_id', 'sb.location_id', 'b.batch_no', 'b.exp_date', 'm.id as medicine_id', 'm.name_ar', 'm.unit', 'm.storage_requirement', 'l.name_ar as location_name',
          sql<string>`sb.qty_on_hand - sb.qty_reserved`.as('available')])
        .where('sb.branch_id', '=', q.branchId).where('b.status', '=', 'active').where('b.exp_date', '>=', sql<string>`current_date`)
        .where(sql<boolean>`sb.qty_on_hand - sb.qty_reserved > 0`).orderBy('m.name_ar').orderBy('b.exp_date').limit(200);
      if (q.medicineId) b = b.where('m.id', '=', q.medicineId);
      if (q.search) b = b.where((eb) => eb.or([eb('m.name_ar', 'ilike', `%${q.search}%`), eb('m.code', 'ilike', `%${q.search}%`)]));
      return { items: await b.execute() };
    });
  });

  app.get('/api/transfers', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    const q = pageParams.extend({ status: z.string().max(30).optional(), direction: z.enum(['in', 'out', 'all']).default('all'), search: z.string().trim().max(60).optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('transfers as t').innerJoin('branches as f', 'f.id', 't.from_branch_id').innerJoin('branches as d', 'd.id', 't.to_branch_id').innerJoin('users as u', 'u.id', 't.requested_by');
      const sc = req.auth!.branchScope;
      if (sc) base = base.where((eb) => q.direction === 'in' ? eb('t.to_branch_id', 'in', sc) : q.direction === 'out' ? eb('t.from_branch_id', 'in', sc) : eb.or([eb('t.to_branch_id', 'in', sc), eb('t.from_branch_id', 'in', sc)]));
      if (q.status === 'open') base = base.where('t.status', 'in', ['pending_approval', 'approved', 'dispatched', 'partially_received']); else if (q.status) base = base.where('t.status', '=', q.status);
      if (q.search) base = base.where('t.number', 'ilike', `%${q.search}%`);
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['t.id', 't.number', 't.status', 't.reason', 't.created_at', 't.updated_at', 't.from_branch_id', 't.to_branch_id', 'f.name_ar as from_name', 'd.name_ar as to_name', 'u.full_name_ar as requested_by_name',
        sql<number>`(SELECT count(*)::int FROM midad.transfer_items i WHERE i.transfer_id = t.id)`.as('lines'),
        sql<string>`(SELECT sum(i.qty_requested) FROM midad.transfer_items i WHERE i.transfer_id = t.id)`.as('qty')])
        .orderBy('t.updated_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize };
    });
  });

  app.get('/api/transfers/:id', auth, async (req) => {
    if (!canSee(req)) throw Forbidden();
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const t = await tx.selectFrom('transfers as t').innerJoin('branches as f', 'f.id', 't.from_branch_id').innerJoin('branches as d', 'd.id', 't.to_branch_id')
        .innerJoin('users as u', 'u.id', 't.requested_by').leftJoin('users as a', 'a.id', 't.approved_by').leftJoin('users as s', 's.id', 't.dispatched_by').leftJoin('users as r', 'r.id', 't.received_by')
        .selectAll('t').select(['f.name_ar as from_name', 'd.name_ar as to_name', 'u.full_name_ar as requested_by_name', 'a.full_name_ar as approved_by_name', 's.full_name_ar as dispatched_by_name', 'r.full_name_ar as received_by_name'])
        .where('t.id', '=', id).executeTakeFirst();
      if (!t) throw NotFound('التحويل غير موجود');
      if (!inScope(req, t.from_branch_id) && !inScope(req, t.to_branch_id)) throw Forbidden();
      const items = await tx.selectFrom('transfer_items as i').innerJoin('batches as b', 'b.id', 'i.batch_id').innerJoin('medicines as m', 'm.id', 'b.medicine_id')
        .innerJoin('storage_locations as fl', 'fl.id', 'i.from_location_id').leftJoin('storage_locations as tl', 'tl.id', 'i.to_location_id')
        .selectAll('i').select(['b.batch_no', 'b.exp_date', 'm.name_ar', 'm.unit', 'm.storage_requirement', 'fl.name_ar as from_location', 'tl.name_ar as to_location']).where('i.transfer_id', '=', id).execute();
      const p = req.auth!.permissions;
      const from = inScope(req, t.from_branch_id), to = inScope(req, t.to_branch_id);
      const mine = t.requested_by === req.auth!.userId;
      return { transfer: { ...t, status_label: TRANSFER_STATUS[t.status] }, items, can: {
        approve: t.status === 'pending_approval' && p.has('transfers.approve') && from && !mine,
        dispatch: t.status === 'approved' && p.has('transfers.dispatch') && from,
        receive: ['dispatched', 'partially_received'].includes(t.status) && (p.has('transfers.dispatch') || p.has('inventory.receive')) && to,
        cancel: ['pending_approval', 'approved'].includes(t.status) && (mine || p.has('transfers.approve')) } };
    });
  });

  // إنشاء طلب تحويل: يحجز الكميات فوراً حتى لا تُصرف أثناء انتظار الموافقة
  app.post('/api/transfers', auth, async (req) => {
    requirePermission(req, 'transfers.request');
    const b = z.object({ fromBranchId: uuid, toBranchId: uuid, reason: optText(500),
      items: z.array(z.object({ batchId: uuid, locationId: uuid, qty })).min(1, 'أضف دواءً واحداً على الأقل').max(100) }).parse(req.body);
    if (b.fromBranchId === b.toBranchId) throw BadRequest('لا يمكن التحويل إلى الفرع نفسه');
    if (!inScope(req, b.fromBranchId) && !inScope(req, b.toBranchId)) throw Forbidden('يجب أن يكون أحد الفرعين ضمن صلاحيتك');
    return withTenant(tenant(req), (tx) => idempotent(tx, req, 'transfer_create', async () => {
      const br = await tx.selectFrom('branches').select(['id', 'name_ar']).where('id', 'in', [b.fromBranchId, b.toBranchId]).where('is_active', '=', true).execute();
      if (br.length !== 2) throw BadRequest('فرع غير صالح');
      const number = await nextNumber(tx, req.auth!.institutionId!, 'transfer', 'TRF');
      const t = await tx.insertInto('transfers').values({ institution_id: req.auth!.institutionId, number, from_branch_id: b.fromBranchId, to_branch_id: b.toBranchId,
        status: 'pending_approval', reason: b.reason, requested_by: req.auth!.userId }).returning('id').executeTakeFirstOrThrow();
      for (const it of b.items) {
        const loc = await tx.selectFrom('storage_locations').select(['branch_id']).where('id', '=', it.locationId).executeTakeFirst();
        if (!loc || loc.branch_id !== b.fromBranchId) throw BadRequest('موقع الدفعة لا يتبع الفرع المرسل');
        const line = await tx.insertInto('transfer_items').values({ institution_id: req.auth!.institutionId, transfer_id: t.id, batch_id: it.batchId, from_location_id: it.locationId, qty_requested: it.qty })
          .returning('id').executeTakeFirstOrThrow();
        await sql`SELECT midad.reserve_stock(${it.batchId}, ${it.locationId}, ${it.qty}, 'transfer', ${line.id})`.execute(tx);
      }
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'transfer_request', entityType: 'transfer', entityId: t.id, after: b });
      await notify(tx, req, { permission: 'transfers.approve', branchId: b.fromBranchId, excludeSelf: true }, { kind: 'transfer_request', title: `طلب تحويل ${number} بانتظار الموافقة`,
        body: `${br.find((x) => x.id === b.fromBranchId)!.name_ar} ← ${br.find((x) => x.id === b.toBranchId)!.name_ar}`, link: `/transfers/${t.id}`, dedupeKey: `trf:${t.id}:req` });
      return { id: t.id, number };
    }));
  });

  app.post('/api/transfers/:id/action', auth, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ action: z.enum(['approve', 'reject', 'dispatch', 'receive', 'cancel']), comment: optText(500),
      lines: z.array(z.object({ itemId: uuid, qtySent: z.coerce.number().min(0).optional(), qtyReceived: z.coerce.number().min(0).optional(), toLocationId: uuid.optional(), varianceReason: optText(300) })).optional() }).parse(req.body);
    return withTenant(tenant(req), (tx) => idempotent(tx, req, `transfer_${b.action}`, async () => {
      const t = await tx.selectFrom('transfers').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!t) throw NotFound('التحويل غير موجود');
      const items = await tx.selectFrom('transfer_items').selectAll().where('transfer_id', '=', id).execute();
      const p = req.auth!.permissions;
      const from = (...s: string[]) => { if (!s.includes(t.status)) throw BadRequest(`لا يمكن تنفيذ الإجراء والتحويل بحالة «${TRANSFER_STATUS[t.status]}»`); };
      const set = (patch: Record<string, unknown>) => tx.updateTable('transfers').set({ ...patch, row_version: sql`row_version + 1` }).where('id', '=', id).execute();
      const releaseAll = async () => { for (const i of items) await sql`SELECT midad.release_reservation('transfer', ${i.id})`.execute(tx); };
      const link = `/transfers/${id}`;
      switch (b.action) {
        case 'approve':
        case 'reject': {
          from('pending_approval');
          if (!p.has('transfers.approve') || !inScope(req, t.from_branch_id)) throw Forbidden('الموافقة لمسؤول الفرع المرسل');
          if (t.requested_by === req.auth!.userId) throw Forbidden('لا يوافق مقدم الطلب على طلبه (فصل المهام)');
          if (b.action === 'reject') {
            if (!b.comment || b.comment.length < 3) throw BadRequest('سبب الرفض مطلوب');
            await releaseAll(); await set({ status: 'rejected', rejection_reason: b.comment });
          } else await set({ status: 'approved', approved_by: req.auth!.userId, approved_at: new Date() });
          await notify(tx, req, { userIds: [t.requested_by] }, { kind: `transfer_${b.action}`, severity: b.action === 'reject' ? 'warning' : 'info', title: `${b.action === 'approve' ? 'اعتُمد' : 'رُفض'} التحويل ${t.number}`, body: b.comment ?? undefined, link, dedupeKey: `trf:${id}:${b.action}` });
          if (b.action === 'approve') await notify(tx, req, { permission: 'transfers.dispatch', branchId: t.from_branch_id }, { kind: 'transfer_dispatch', title: `جهّز وأرسل التحويل ${t.number}`, link, dedupeKey: `trf:${id}:todispatch` });
          break;
        }
        case 'dispatch': {
          from('approved');
          if (!p.has('transfers.dispatch') || !inScope(req, t.from_branch_id)) throw Forbidden('الإرسال لفرع المصدر');
          let sentAny = 0;
          for (const i of items) {
            const l = b.lines?.find((x) => x.itemId === i.id);
            const sent = l?.qtySent ?? Number(i.qty_requested);
            if (sent > Number(i.qty_requested)) throw BadRequest('الكمية المرسلة أكبر من المطلوبة');
            // نفك الحجز كاملاً ثم نخصم المرسل فعلاً داخل المعاملة نفسها (صف الرصيد مقفل حتى نهايتها)
            await sql`SELECT midad.release_reservation('transfer', ${i.id})`.execute(tx);
            if (sent > 0) {
              await post(tx, { batchId: i.batch_id, locationId: i.from_location_id, type: 'transfer_out', delta: -sent, reason: `تحويل ${t.number}`, refType: 'transfer', refId: id, refLineId: i.id });
              sentAny++;
            }
            await tx.updateTable('transfer_items').set({ qty_sent: sent }).where('id', '=', i.id).execute();
          }
          if (!sentAny) throw BadRequest('لم تُرسل أي كمية');
          await set({ status: 'dispatched', dispatched_by: req.auth!.userId, dispatched_at: new Date() });
          await notify(tx, req, { permission: 'inventory.receive', branchId: t.to_branch_id }, { kind: 'transfer_dispatched', title: `التحويل ${t.number} في الطريق إليكم`, link, dedupeKey: `trf:${id}:dispatched` });
          break;
        }
        case 'receive': {
          from('dispatched', 'partially_received');
          if (!(p.has('transfers.dispatch') || p.has('inventory.receive')) || !inScope(req, t.to_branch_id)) throw Forbidden('الاستلام لفرع الوجهة');
          if (!b.lines?.length) throw BadRequest('أدخل الكميات المستلمة');
          for (const i of items) {
            if (i.qty_received !== null) continue;
            const l = b.lines.find((x) => x.itemId === i.id); if (!l) continue;
            const got = l.qtyReceived ?? Number(i.qty_sent);
            if (got > Number(i.qty_sent)) throw BadRequest('الكمية المستلمة أكبر من المرسلة');
            if (got !== Number(i.qty_sent) && (!l.varianceReason || l.varianceReason.length < 3)) throw BadRequest('اذكر سبب فرق الكمية (تلف، نقص، ...)');
            if (!l.toLocationId) throw BadRequest('اختر موقع التخزين في الفرع المستلم');
            const loc = await tx.selectFrom('storage_locations').select(['branch_id', 'kind']).where('id', '=', l.toLocationId).executeTakeFirst();
            if (!loc || loc.branch_id !== t.to_branch_id) throw BadRequest('موقع التخزين لا يتبع الفرع المستلم');
            const med = await tx.selectFrom('batches as b').innerJoin('medicines as m', 'm.id', 'b.medicine_id').select(['m.storage_requirement', 'm.name_ar']).where('b.id', '=', i.batch_id).executeTakeFirstOrThrow();
            if (['fridge', 'freezer'].includes(med.storage_requirement) && !['fridge', 'freezer'].includes(loc.kind)) throw BadRequest(`«${med.name_ar}» يتطلب تخزيناً مبرداً`);
            if (got > 0) await post(tx, { batchId: i.batch_id, locationId: l.toLocationId, type: 'transfer_in', delta: got, reason: `تحويل ${t.number}`, refType: 'transfer', refId: id, refLineId: i.id });
            await tx.updateTable('transfer_items').set({ qty_received: got, to_location_id: l.toLocationId, variance_reason: l.varianceReason ?? null }).where('id', '=', i.id).execute();
          }
          const left = await tx.selectFrom('transfer_items').select(sql<number>`count(*)::int`.as('n')).where('transfer_id', '=', id).where('qty_received', 'is', null).where('qty_sent', '>', 0).executeTakeFirstOrThrow();
          await set({ status: left.n ? 'partially_received' : 'received', received_by: req.auth!.userId, received_at: left.n ? null : new Date() });
          await notify(tx, req, { userIds: [t.requested_by, t.dispatched_by].filter(Boolean) as string[] }, { kind: 'transfer_received', title: `تم استلام التحويل ${t.number}`, link, dedupeKey: `trf:${id}:rcv:${left.n}` });
          break;
        }
        case 'cancel': {
          from('pending_approval', 'approved');
          if (t.requested_by !== req.auth!.userId && !p.has('transfers.approve')) throw Forbidden();
          await releaseAll(); await set({ status: 'cancelled', rejection_reason: b.comment ?? 'إلغاء' });
          break;
        }
      }
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: `transfer_${b.action}`, entityType: 'transfer', entityId: id, before: { status: t.status }, after: { comment: b.comment, lines: b.lines } });
      return { ok: true };
    }));
  });
}
