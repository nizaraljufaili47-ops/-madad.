// أماكن الأدوية على الرفوف + بيانات المجسم ثلاثي الأبعاد للصيدلية
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, NotFound } from '../../core/errors.js';
import { assertBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';

export const SHELF_RE = /^[A-Z0-9][A-Z0-9-]{0,11}$/;
const SlotBody = z.object({
  branchId: uuid,
  shelfNo: z.string().trim().toUpperCase().regex(SHELF_RE, 'رقم الرف: حروف إنجليزية وأرقام فقط (مثل A أو F1)'),
  level: z.coerce.number().int().min(1, 'المستوى من 1 إلى 12').max(12, 'المستوى من 1 إلى 12'),
  slot: z.coerce.number().int().min(1, 'الخانة من 1 إلى 40').max(40, 'الخانة من 1 إلى 40'),
  locationId: uuid.optional().nullable(),
  note: z.string().trim().max(120).optional().nullable(),
});
export const shelfLabel = (r: { shelf_no: string; level: number; slot: number }) => `رف ${r.shelf_no} · المستوى ${r.level} · الخانة ${r.slot}`;

// الفرع المعروض: المطلوب، أو فرع العضوية، أو أول فرع ضمن النطاق
async function resolveBranch(tx: Transaction<any>, req: FastifyRequest, branchId?: string) {
  if (branchId) { assertBranch(req, branchId); return branchId; }
  const scope = req.auth!.branchScope;
  const own = req.auth!.user.memberships.find((m) => m.institutionId === req.auth!.institutionId && m.branchId)?.branchId;
  if (own && (!scope || scope.includes(own))) return own;
  let q = tx.selectFrom('branches').select('id').where('is_active', '=', true).orderBy('code');
  if (scope) q = q.where('id', 'in', scope);
  const b = await q.executeTakeFirst();
  if (!b) throw NotFound('لا يوجد فرع متاح');
  return b.id as string;
}

export async function shelfRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  // كل أماكن فرع: للمجسم ثلاثي الأبعاد وقائمة الرفوف
  app.get('/api/shelves', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const q = z.object({ branchId: uuid.optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      const branchId = await resolveBranch(tx, req, q.branchId);
      let bq = tx.selectFrom('branches').select(['id', 'name_ar']).where('is_active', '=', true).orderBy('code');
      if (req.auth!.branchScope) bq = bq.where('id', 'in', req.auth!.branchScope);
      const items = (await sql<any>`
        SELECT s.medicine_id, m.code, m.name_ar, m.name_en, m.strength, m.unit, m.rx_class, m.storage_requirement,
               s.shelf_no, s.level, s.slot, s.note, l.name_ar location_name, l.kind location_kind,
               coalesce(v.qty_available,0) qty_available, coalesce(v.qty_on_hand,0) qty_on_hand, coalesce(v.qty_expired,0) qty_expired,
               v.nearest_expiry, (v.nearest_expiry - current_date) days_left, coalesce(bs.min_qty,0) min_qty
          FROM midad.medicine_shelf_slots s
          JOIN midad.medicines m ON m.id = s.medicine_id AND m.is_active
          LEFT JOIN midad.storage_locations l ON l.id = s.location_id
          LEFT JOIN midad.v_branch_medicine_stock v ON v.medicine_id = s.medicine_id AND v.branch_id = s.branch_id
          LEFT JOIN midad.branch_medicine_settings bs ON bs.medicine_id = s.medicine_id AND bs.branch_id = s.branch_id
         WHERE s.branch_id = ${branchId}
         ORDER BY s.shelf_no, s.level, s.slot`.execute(tx)).rows;
      const unplaced = (await sql<any>`
        SELECT m.id medicine_id, m.name_ar, coalesce(v.qty_available,0) qty_available FROM midad.v_branch_medicine_stock v JOIN midad.medicines m ON m.id = v.medicine_id
         WHERE v.branch_id = ${branchId} AND v.qty_on_hand > 0
           AND NOT EXISTS (SELECT 1 FROM midad.medicine_shelf_slots s WHERE s.branch_id = ${branchId} AND s.medicine_id = m.id)
         ORDER BY m.name_ar LIMIT 100`.execute(tx)).rows;
      const shelves = Object.values(items.reduce((acc: any, r: any) => {
        const s = (acc[r.shelf_no] ??= { shelfNo: r.shelf_no, location: r.location_name, kind: r.location_kind, levels: 0, slots: 0, count: 0 });
        s.levels = Math.max(s.levels, r.level); s.slots = Math.max(s.slots, r.slot); s.count++; return acc; }, {}));
      return { branchId, branches: await bq.execute(), shelves, items, unplaced };
    });
  });

  // مكان دواء في كل فرع
  app.get('/api/medicines/:id/shelf', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      let q = tx.selectFrom('medicine_shelf_slots as s').innerJoin('branches as b', 'b.id', 's.branch_id').leftJoin('storage_locations as l', 'l.id', 's.location_id')
        .select(['s.branch_id', 'b.name_ar as branch_name', 's.shelf_no', 's.level', 's.slot', 's.note', 's.location_id', 'l.name_ar as location_name', 's.updated_at'])
        .where('s.medicine_id', '=', id).orderBy('b.name_ar');
      if (req.auth!.branchScope) q = q.where('s.branch_id', 'in', req.auth!.branchScope);
      return { items: await q.execute() };
    });
  });

  app.put('/api/medicines/:id/shelf', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = SlotBody.parse(req.body);
    assertBranch(req, b.branchId);
    return withTenant(tenant(req), async (tx) => {
      const med = await tx.selectFrom('medicines').select(['id', 'name_ar']).where('id', '=', id).executeTakeFirst();
      if (!med) throw NotFound('الدواء غير موجود');
      if (b.locationId) {
        const loc = await tx.selectFrom('storage_locations').select('branch_id').where('id', '=', b.locationId).executeTakeFirst();
        if (!loc || loc.branch_id !== b.branchId) throw new AppError(400, 'bad_location', 'موقع التخزين لا يتبع هذا الفرع');
      }
      const taken = await tx.selectFrom('medicine_shelf_slots as s').innerJoin('medicines as m', 'm.id', 's.medicine_id').select(['m.name_ar'])
        .where('s.branch_id', '=', b.branchId).where('s.shelf_no', '=', b.shelfNo).where('s.level', '=', b.level).where('s.slot', '=', b.slot)
        .where('s.medicine_id', '<>', id).executeTakeFirst();
      if (taken) throw new AppError(409, 'slot_taken', `هذه الخانة مشغولة بـ «${taken.name_ar}». اختر خانة أخرى أو انقل ذلك الدواء أولاً`);
      const before = await tx.selectFrom('medicine_shelf_slots').selectAll().where('branch_id', '=', b.branchId).where('medicine_id', '=', id).executeTakeFirst();
      const vals = { shelf_no: b.shelfNo, level: b.level, slot: b.slot, location_id: b.locationId ?? null, note: b.note || null, updated_by: req.auth!.userId, updated_at: new Date() };
      if (before) await tx.updateTable('medicine_shelf_slots').set(vals).where('id', '=', before.id).execute();
      else await tx.insertInto('medicine_shelf_slots').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, medicine_id: id, ...vals }).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'shelf_set', entityType: 'medicine', entityId: id,
        before: before ? { branchId: b.branchId, shelf: before.shelf_no, level: before.level, slot: before.slot } : null, after: { branchId: b.branchId, shelf: b.shelfNo, level: b.level, slot: b.slot } });
      return { ok: true, label: shelfLabel({ shelf_no: b.shelfNo, level: b.level, slot: b.slot }) };
    });
  });

  app.delete('/api/medicines/:id/shelf', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { branchId } = z.object({ branchId: uuid }).parse(req.query);
    assertBranch(req, branchId);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.deleteFrom('medicine_shelf_slots').where('branch_id', '=', branchId).where('medicine_id', '=', id).returningAll().executeTakeFirst();
      if (!before) throw NotFound('لا يوجد مكان محفوظ لهذا الدواء في الفرع');
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'shelf_clear', entityType: 'medicine', entityId: id, before: { branchId, shelf: before.shelf_no, level: before.level, slot: before.slot } });
      return { ok: true };
    });
  });
}
