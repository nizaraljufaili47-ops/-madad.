import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { BadRequest, NotFound } from '../../core/errors.js';
import { optText, pageParams, pickBranch, uuid } from '../../core/helpers.js';
import { sql, withTenant } from '../../db.js';

// تصنيف الوصفة: «مراقب» يعني دائماً is_controlled = true، والعكس
export const rxFields = (rx: string | undefined, controlled: boolean | undefined) => {
  const rx_class = rx ?? (controlled ? 'controlled' : 'prescription');
  return { rx_class, is_controlled: rx_class === 'controlled' };
};
const MedicineBody = z.object({
  code: z.string().trim().min(1, 'الرمز مطلوب').max(50),
  nameAr: z.string().trim().min(2, 'اسم الدواء مطلوب').max(200),
  nameEn: optText(200), genericName: optText(200),
  categoryId: uuid.optional().nullable(),
  dosageForm: z.string().trim().min(1, 'الشكل الدوائي مطلوب').max(60),
  strength: optText(60), unit: z.string().trim().min(1, 'الوحدة مطلوبة').max(40),
  packSize: z.coerce.number().int().positive().optional().nullable(),
  storageRequirement: z.enum(['room', 'cool', 'fridge', 'freezer']).default('room'),
  isControlled: z.boolean().default(false),
  rxClass: z.enum(['otc', 'prescription', 'controlled']).optional(),
  defaultUnitPrice: z.coerce.number().min(0).optional().nullable(),
  barcode: optText(64),
});

export async function catalogRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };

  app.get('/api/categories', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    return withTenant(tenant(req), async (tx) => ({ items: await tx.selectFrom('categories').select(['id', 'name_ar']).orderBy('name_ar').execute() }));
  });
  app.post('/api/categories', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const { nameAr } = z.object({ nameAr: z.string().trim().min(2).max(100) }).parse(req.body);
    return withTenant(tenant(req), (tx) => tx.insertInto('categories').values({ institution_id: req.auth!.institutionId, name_ar: nameAr })
      .returning(['id', 'name_ar']).executeTakeFirstOrThrow());
  });

  app.get('/api/suppliers', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    return withTenant(tenant(req), async (tx) => ({ items: await tx.selectFrom('suppliers')
      .select(['id', 'name_ar', 'contact_person', 'phone', 'email', 'address', 'cr_number', 'management_notes', 'default_lead_time_days', 'is_active',
        sql<number>`(SELECT count(*)::int FROM midad.purchase_orders p WHERE p.supplier_id = suppliers.id)`.as('orders'),
        sql<number>`(SELECT count(*)::int FROM midad.purchase_orders p WHERE p.supplier_id = suppliers.id AND p.status IN ('sent','partially_received'))`.as('open_orders')])
      .orderBy('is_active', 'desc').orderBy('name_ar').execute() }));
  });
  app.post('/api/suppliers', auth, async (req) => {
    if (!req.auth!.permissions.has('suppliers.manage') && !req.auth!.permissions.has('inventory.manage_catalog')) requirePermission(req, 'suppliers.manage');
    const b = z.object({ nameAr: z.string().trim().min(2, 'اسم المورد مطلوب').max(200), contactPerson: optText(120), phone: optText(40),
      email: z.string().trim().email('بريد غير صالح').optional().nullable().or(z.literal('').transform(() => null)),
      leadTimeDays: z.coerce.number().int().min(0).max(365).optional().nullable() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const s = await tx.insertInto('suppliers').values({ institution_id: req.auth!.institutionId, name_ar: b.nameAr, contact_person: b.contactPerson,
        phone: b.phone, email: b.email, default_lead_time_days: b.leadTimeDays }).returning(['id', 'name_ar']).executeTakeFirstOrThrow();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'create', entityType: 'supplier', entityId: s.id, after: b });
      return s;
    });
  });

  // قائمة الأدوية مع الأرصدة في نطاق المستخدم
  app.get('/api/medicines', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const q = pageParams.extend({
      search: z.string().trim().max(100).optional(), categoryId: uuid.optional(), branchId: uuid.optional(),
      status: z.enum(['all', 'low', 'out', 'expiring', 'quarantined']).default('all'),
      rxClass: z.enum(['otc', 'prescription', 'controlled']).optional(),
      sort: z.enum(['name', 'qty', 'expiry']).default('name'),
    }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    const scope = branchId ? [branchId] : req.auth!.branchScope;
    return withTenant(tenant(req), async (tx) => {
      const stock = tx.selectFrom('v_branch_medicine_stock as s').select([
        's.medicine_id',
        sql<string>`sum(s.qty_on_hand)`.as('qty_on_hand'), sql<string>`coalesce(sum(s.qty_available),0)`.as('qty_available'),
        sql<string>`coalesce(sum(s.qty_quarantined),0)`.as('qty_quarantined'), sql<string>`coalesce(sum(s.qty_expired),0)`.as('qty_expired'),
        sql<string>`sum(s.stock_value)`.as('stock_value'), sql<string>`min(s.nearest_expiry)`.as('nearest_expiry'),
        sql<number>`sum(s.batch_count)::int`.as('batch_count')]).groupBy('s.medicine_id');
      const stockQ = scope ? stock.where('s.branch_id', 'in', scope) : stock;
      const minQ = tx.selectFrom('branch_medicine_settings').select(['medicine_id', sql<string>`sum(min_qty)`.as('min_qty')]).groupBy('medicine_id');
      const minScoped = scope ? minQ.where('branch_id', 'in', scope) : minQ;
      let base = tx.selectFrom('medicines as m')
        .leftJoin(stockQ.as('st'), 'st.medicine_id', 'm.id')
        .leftJoin(minScoped.as('mn'), 'mn.medicine_id', 'm.id')
        .leftJoin('categories as c', 'c.id', 'm.category_id')
        .where('m.is_active', '=', true);
      if (q.search) {
        const s = `%${q.search}%`;
        base = base.where((eb) => eb.or([eb('m.name_ar', 'ilike', s), eb('m.name_en', 'ilike', s), eb('m.generic_name', 'ilike', s), eb('m.code', 'ilike', s),
          eb.exists(eb.selectFrom('medicine_barcodes as mb').whereRef('mb.medicine_id', '=', 'm.id').where('mb.barcode', '=', q.search!))]));
      }
      if (q.categoryId) base = base.where('m.category_id', '=', q.categoryId);
      if (q.rxClass) base = base.where('m.rx_class', '=', q.rxClass);
      if (q.status === 'low') base = base.where(sql<boolean>`coalesce(st.qty_available,0) > 0 AND coalesce(st.qty_available,0) <= coalesce(mn.min_qty,0)`);
      if (q.status === 'out') base = base.where(sql<boolean>`coalesce(st.qty_available,0) = 0`);
      if (q.status === 'expiring') base = base.where(sql<boolean>`st.nearest_expiry <= current_date + 90`);
      if (q.status === 'quarantined') base = base.where(sql<boolean>`coalesce(st.qty_quarantined,0) > 0`);
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const order = q.sort === 'qty' ? sql`coalesce(st.qty_available,0) ASC` : q.sort === 'expiry' ? sql`st.nearest_expiry ASC NULLS LAST` : sql`m.name_ar ASC`;
      const items = await base.select(['m.id', 'm.code', 'm.name_ar', 'm.name_en', 'm.generic_name', 'm.dosage_form', 'm.strength', 'm.unit',
        'm.storage_requirement', 'm.is_controlled', 'm.rx_class', 'c.name_ar as category_name',
        sql<string>`coalesce(st.qty_on_hand,0)`.as('qty_on_hand'), sql<string>`coalesce(st.qty_available,0)`.as('qty_available'),
        sql<string>`coalesce(st.qty_quarantined,0)`.as('qty_quarantined'), sql<string>`coalesce(st.qty_expired,0)`.as('qty_expired'),
        sql<string>`coalesce(st.stock_value,0)`.as('stock_value'), 'st.nearest_expiry', sql<number>`coalesce(st.batch_count,0)`.as('batch_count'),
        sql<string>`coalesce(mn.min_qty,0)`.as('min_qty'),
        sql<string>`(SELECT ss.shelf_no || '-' || ss.level || '-' || ss.slot FROM midad.medicine_shelf_slots ss WHERE ss.medicine_id = m.id
          AND ${branchId ? sql`ss.branch_id = ${branchId}` : scope ? sql`ss.branch_id = ANY(${scope}::uuid[])` : sql`true`} ORDER BY ss.updated_at DESC LIMIT 1)`.as('shelf')])
        .orderBy(order).limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize, branchId };
    });
  });

  app.get('/api/medicines/:id', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const scope = req.auth!.branchScope;
    return withTenant(tenant(req), async (tx) => {
      const m = await tx.selectFrom('medicines as m').leftJoin('categories as c', 'c.id', 'm.category_id').selectAll('m')
        .select('c.name_ar as category_name').where('m.id', '=', id).executeTakeFirst();
      if (!m) throw NotFound('الدواء غير موجود');
      let bal = tx.selectFrom('stock_balances as sb').innerJoin('batches as b', 'b.id', 'sb.batch_id')
        .innerJoin('branches as br', 'br.id', 'sb.branch_id').innerJoin('storage_locations as l', 'l.id', 'sb.location_id')
        .leftJoin('suppliers as s', 's.id', 'b.supplier_id')
        .select(['b.id as batch_id', 'b.batch_no', 'b.exp_date', 'b.mfg_date', 'b.status', 'b.status_reason', 'b.unit_cost', 'b.qty_received_total',
          'sb.branch_id', 'br.name_ar as branch_name', 'sb.location_id', 'l.name_ar as location_name', 'sb.qty_on_hand', 'sb.qty_reserved',
          's.name_ar as supplier_name', sql<number>`(b.exp_date - current_date)`.as('days_left')])
        .where('b.medicine_id', '=', id).where('sb.qty_on_hand', '>', 0).orderBy('b.exp_date');
      if (scope) bal = bal.where('sb.branch_id', 'in', scope);
      let mv = tx.selectFrom('stock_movements as mv').innerJoin('batches as b', 'b.id', 'mv.batch_id').innerJoin('users as u', 'u.id', 'mv.performed_by')
        .innerJoin('branches as br', 'br.id', 'mv.branch_id')
        .select(['mv.id', 'mv.movement_type', 'mv.qty_delta', 'mv.balance_after', 'mv.reason', 'mv.performed_at', 'b.batch_no', 'u.full_name_ar as user_name', 'br.name_ar as branch_name'])
        .where('mv.medicine_id', '=', id).orderBy('mv.performed_at', 'desc').limit(50);
      if (scope) mv = mv.where('mv.branch_id', 'in', scope);
      const barcodes = await tx.selectFrom('medicine_barcodes').select(['id', 'barcode', 'symbology']).where('medicine_id', '=', id).execute();
      let settings = tx.selectFrom('branch_medicine_settings as s').innerJoin('branches as b', 'b.id', 's.branch_id')
        .select(['s.branch_id', 'b.name_ar as branch_name', 's.min_qty', 's.max_qty', 's.lead_time_days']).where('s.medicine_id', '=', id);
      if (scope) settings = settings.where('s.branch_id', 'in', scope);
      let shelves = tx.selectFrom('medicine_shelf_slots as s').innerJoin('branches as b', 'b.id', 's.branch_id').leftJoin('storage_locations as l', 'l.id', 's.location_id')
        .select(['s.branch_id', 'b.name_ar as branch_name', 's.shelf_no', 's.level', 's.slot', 's.note', 's.location_id', 'l.name_ar as location_name']).where('s.medicine_id', '=', id).orderBy('b.name_ar');
      if (scope) shelves = shelves.where('s.branch_id', 'in', scope);
      return { medicine: m, batches: await bal.execute(), movements: await mv.execute(), barcodes, settings: await settings.execute(), shelves: await shelves.execute() };
    });
  });

  app.post('/api/medicines', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const b = MedicineBody.parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const exists = await tx.selectFrom('medicines').select('id').where('code', '=', b.code).executeTakeFirst();
      if (exists) throw BadRequest('رمز الدواء مستخدم مسبقاً');
      const m = await tx.insertInto('medicines').values({ institution_id: req.auth!.institutionId, code: b.code, name_ar: b.nameAr, name_en: b.nameEn,
        generic_name: b.genericName, category_id: b.categoryId ?? null, dosage_form: b.dosageForm, strength: b.strength, unit: b.unit, pack_size: b.packSize ?? null,
        storage_requirement: b.storageRequirement, ...rxFields(b.rxClass, b.isControlled), default_unit_price: b.defaultUnitPrice ?? null })
        .returning(['id', 'code', 'name_ar']).executeTakeFirstOrThrow();
      if (b.barcode) await tx.insertInto('medicine_barcodes').values({ institution_id: req.auth!.institutionId, medicine_id: m.id, barcode: b.barcode }).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'create', entityType: 'medicine', entityId: m.id, after: b });
      return m;
    });
  });

  app.patch('/api/medicines/:id', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = MedicineBody.omit({ barcode: true }).partial().parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('medicines').selectAll().where('id', '=', id).executeTakeFirst();
      if (!before) throw NotFound('الدواء غير موجود');
      const map: Record<string, unknown> = { code: b.code, name_ar: b.nameAr, name_en: b.nameEn, generic_name: b.genericName, category_id: b.categoryId,
        dosage_form: b.dosageForm, strength: b.strength, unit: b.unit, pack_size: b.packSize, storage_requirement: b.storageRequirement,
        ...(b.rxClass !== undefined || b.isControlled !== undefined ? rxFields(b.rxClass, b.isControlled ?? before.is_controlled) : {}), default_unit_price: b.defaultUnitPrice };
      const set = Object.fromEntries(Object.entries(map).filter(([, v]) => v !== undefined));
      if (!Object.keys(set).length) throw BadRequest('لا توجد تغييرات');
      const after = await tx.updateTable('medicines').set(set).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'update', entityType: 'medicine', entityId: id, before, after });
      return after;
    });
  });

  // تغيير تصنيف الوصفة (يُسجل في التدقيق)
  app.put('/api/medicines/:id/rx-class', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ rxClass: z.enum(['otc', 'prescription', 'controlled']) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('medicines').select(['rx_class', 'is_controlled', 'name_ar']).where('id', '=', id).executeTakeFirst();
      if (!before) throw NotFound('الدواء غير موجود');
      await tx.updateTable('medicines').set(rxFields(b.rxClass, undefined)).where('id', '=', id).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'rx_class_change', entityType: 'medicine', entityId: id, before, after: b });
      return { ok: true };
    });
  });

  app.get('/api/prescriptions/summary', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    return withTenant(tenant(req), async (tx) => {
      const counts = await tx.selectFrom('medicines').select(['rx_class', sql<number>`count(*)::int`.as('n')]).where('is_active', '=', true).groupBy('rx_class').execute();
      const sc = req.auth!.branchScope;
      let d = tx.selectFrom('dispense_prescriptions').select([sql<number>`count(*)::int`.as('n'), sql<string>`coalesce(sum(qty),0)`.as('qty')]).where('created_at', '>', sql<Date>`now() - interval '30 days'`);
      if (sc) d = d.where('branch_id', 'in', sc);
      return { counts: Object.fromEntries(counts.map((c) => [c.rx_class, c.n])), last30: await d.executeTakeFirstOrThrow() };
    });
  });

  // سجل الصرف بوصفة طبية
  app.get('/api/prescriptions/log', auth, async (req) => {
    requirePermission(req, 'inventory.view');
    const q = pageParams.extend({ branchId: uuid.optional(), search: z.string().trim().max(100).optional(), rxClass: z.enum(['prescription', 'controlled']).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const branchId = pickBranch(req, q.branchId);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('dispense_prescriptions as p').innerJoin('medicines as m', 'm.id', 'p.medicine_id').innerJoin('branches as b', 'b.id', 'p.branch_id').innerJoin('users as u', 'u.id', 'p.dispensed_by');
      if (branchId) base = base.where('p.branch_id', '=', branchId); else if (req.auth!.branchScope) base = base.where('p.branch_id', 'in', req.auth!.branchScope);
      if (q.rxClass) base = base.where('p.rx_class', '=', q.rxClass);
      if (q.search) base = base.where((eb) => eb.or([eb('p.rx_number', 'ilike', `%${q.search}%`), eb('p.prescriber', 'ilike', `%${q.search}%`), eb('m.name_ar', 'ilike', `%${q.search}%`), eb('p.patient_ref', 'ilike', `%${q.search}%`)]));
      if (q.from) base = base.where('p.created_at', '>=', new Date(q.from + 'T00:00:00+04:00'));
      if (q.to) base = base.where('p.created_at', '<', new Date(new Date(q.to + 'T00:00:00+04:00').getTime() + 86400_000));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['p.id', 'p.rx_number', 'p.prescriber', 'p.issuer', 'p.rx_date', 'p.patient_ref', 'p.qty', 'p.rx_class', 'p.created_at', 'm.id as medicine_id', 'm.name_ar', 'm.unit', 'b.name_ar as branch_name', 'u.full_name_ar as dispensed_by_name'])
        .orderBy('p.created_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      return { items, total: total.n, page: q.page, pageSize: q.pageSize };
    });
  });

  // الحد الأدنى ومدة التوريد لكل فرع
  app.put('/api/medicines/:id/settings', auth, async (req) => {
    requirePermission(req, 'inventory.manage_catalog');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ branchId: uuid, minQty: z.coerce.number().min(0), maxQty: z.coerce.number().min(0).optional().nullable(),
      leadTimeDays: z.coerce.number().int().min(0).max(365).optional().nullable() }).parse(req.body);
    pickBranch(req, b.branchId);
    if (b.maxQty != null && b.maxQty < b.minQty) throw BadRequest('الحد الأعلى يجب أن يكون أكبر من الحد الأدنى');
    return withTenant(tenant(req), async (tx) => {
      await tx.insertInto('branch_medicine_settings').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, medicine_id: id,
        min_qty: b.minQty, max_qty: b.maxQty ?? null, lead_time_days: b.leadTimeDays ?? null })
        .onConflict((oc) => oc.columns(['branch_id', 'medicine_id']).doUpdateSet({ min_qty: b.minQty, max_qty: b.maxQty ?? null, lead_time_days: b.leadTimeDays ?? null })).execute();
      await audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'update_settings', entityType: 'medicine', entityId: id, after: b });
      return { ok: true };
    });
  });
}
