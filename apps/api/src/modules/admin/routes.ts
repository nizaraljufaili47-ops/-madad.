import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { authenticate, hashPassword, requirePermission, tenant } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { isoDate, optText, pageParams, uuid } from '../../core/helpers.js';
import { db, sql, withTenant } from '../../db.js';

const KIND = ['pharmacy', 'hospital_pharmacy', 'health_center', 'warehouse', 'administration'] as const;
const LOC_KIND = ['shelf', 'room', 'fridge', 'freezer', 'controlled_cabinet', 'quarantine_area'] as const;
const tempPassword = () => `Md${randomBytes(6).toString('base64url')}${Math.floor(10 + Math.random() * 89)}`;
const isSysAdmin = (req: FastifyRequest) => req.auth!.user.memberships.some((m) => m.institutionId === req.auth!.institutionId && m.roleCode === 'system_admin');

export async function adminRoutes(app: FastifyInstance) {
  const auth = { preHandler: authenticate };
  const log = (tx: any, req: FastifyRequest, action: string, entityType: string, entityId: string, before?: unknown, after?: unknown) =>
    audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action, entityType, entityId, before, after, ip: req.ip });

  // ---------- المؤسسة والفروع والأقسام ومواقع التخزين ----------
  app.get('/api/admin/org', auth, async (req) => {
    requirePermission(req, 'org.manage');
    return withTenant(tenant(req), async (tx) => {
      const institution = await tx.selectFrom('institutions').selectAll().where('id', '=', req.auth!.institutionId!).executeTakeFirstOrThrow();
      const branches = await tx.selectFrom('branches as b').leftJoin('branches as p', 'p.id', 'b.parent_id').selectAll('b').select(['p.name_ar as parent_name',
        sql<number>`(SELECT count(*)::int FROM midad.user_memberships m WHERE m.branch_id = b.id AND m.is_active)`.as('users'),
        sql<string>`(SELECT coalesce(sum(qty_on_hand * 0),0) + count(DISTINCT batch_id) FROM midad.stock_balances s WHERE s.branch_id = b.id AND s.qty_on_hand > 0)`.as('batches')])
        .orderBy('b.is_active', 'desc').orderBy('b.name_ar').execute();
      const departments = await tx.selectFrom('departments').selectAll().orderBy('name_ar').execute();
      const locations = await tx.selectFrom('storage_locations').selectAll().orderBy('name_ar').execute();
      const stats = (await sql<any>`SELECT b.id branch_id, coalesce(sum(v.stock_value),0) value, coalesce(sum(v.qty_expired),0) expired,
          (SELECT count(*)::int FROM midad.disposal_reports d WHERE d.branch_id = b.id AND d.status NOT IN ('completed','rejected','cancelled')) open_reports,
          (SELECT count(*)::int FROM midad.stock_movements mv WHERE mv.branch_id = b.id AND mv.movement_type = 'dispense' AND mv.performed_at > now() - interval '30 days') dispenses_30d
        FROM midad.branches b LEFT JOIN midad.v_branch_medicine_stock v ON v.branch_id = b.id GROUP BY b.id`.execute(tx)).rows;
      const memberships = isSysAdmin(req) ? req.auth!.user.memberships.filter((m) => m.roleCode === 'system_admin').map((m) => ({ id: m.institutionId, name: m.institutionName })) : [];
      return { institution, branches, departments, locations, stats, canCreateInstitution: isSysAdmin(req), myInstitutions: memberships };
    });
  });
  app.put('/api/admin/institution', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const b = z.object({ nameAr: z.string().trim().min(3, 'اسم المؤسسة مطلوب').max(200), nameEn: optText(200), address: optText(300), phone: optText(40),
      email: z.string().trim().email('بريد غير صالح').optional().nullable().or(z.literal('').transform(() => null)) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('institutions').selectAll().where('id', '=', req.auth!.institutionId!).executeTakeFirstOrThrow();
      await tx.updateTable('institutions').set({ name_ar: b.nameAr, name_en: b.nameEn, address: b.address, phone: b.phone, email: b.email ?? null }).where('id', '=', req.auth!.institutionId!).execute();
      await log(tx, req, 'institution_update', 'institution', before.id, before, b);
      return { ok: true };
    });
  });
  app.post('/api/admin/institutions', auth, async (req) => {
    requirePermission(req, 'org.manage');
    if (!isSysAdmin(req)) throw Forbidden('إنشاء المؤسسات لمدير النظام');
    const b = z.object({ code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9-]+$/, 'الرمز بأحرف إنجليزية وأرقام'), nameAr: z.string().trim().min(3, 'اسم المؤسسة مطلوب').max(200),
      sector: z.enum(['government', 'private']), branchName: z.string().trim().min(2).max(120).default('الصيدلية الرئيسية') }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await sql<{ id: string }>`SELECT midad.create_institution(${b.code.toUpperCase()}, ${b.nameAr}, ${b.sector}, ${b.branchName}) id`.execute(tx);
      await log(tx, req, 'institution_create', 'institution', r.rows[0].id, null, b);
      return { id: r.rows[0].id };
    });
  });

  const BranchBody = z.object({ code: z.string().trim().min(1).max(30), nameAr: z.string().trim().min(2, 'اسم الفرع مطلوب').max(120), kind: z.enum(KIND),
    parentId: uuid.optional().nullable(), governorate: optText(60), wilayat: optText(60), isActive: z.boolean().default(true) });
  app.post('/api/admin/branches', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const b = BranchBody.parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.insertInto('branches').values({ institution_id: req.auth!.institutionId, code: b.code.toUpperCase(), name_ar: b.nameAr, kind: b.kind, parent_id: b.parentId ?? null, governorate: b.governorate, wilayat: b.wilayat })
        .returning('id').executeTakeFirstOrThrow();
      // موقعان أساسيان لكل فرع جديد: رف ومنطقة عزل
      await tx.insertInto('storage_locations').values([{ institution_id: req.auth!.institutionId, branch_id: r.id, code: 'SHELF-1', name_ar: 'الرفوف الرئيسية', kind: 'shelf', min_temp_c: 15, max_temp_c: 25 },
        { institution_id: req.auth!.institutionId, branch_id: r.id, code: 'QUAR', name_ar: 'منطقة العزل', kind: 'quarantine_area' }]).execute();
      await log(tx, req, 'branch_create', 'branch', r.id, null, b);
      return { id: r.id };
    });
  });
  app.put('/api/admin/branches/:id', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const { id } = z.object({ id: uuid }).parse(req.params); const b = BranchBody.parse(req.body);
    if (b.parentId === id) throw BadRequest('لا يكون الفرع تابعاً لنفسه');
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('branches').selectAll().where('id', '=', id).executeTakeFirst(); if (!before) throw NotFound('الفرع غير موجود');
      if (!b.isActive && before.is_active) {
        const stock = (await sql<any>`SELECT coalesce(sum(qty_on_hand),0) q FROM midad.stock_balances WHERE branch_id = ${id}`.execute(tx)).rows[0].q;
        if (Number(stock) > 0) throw BadRequest(`لا يمكن تعطيل فرع لديه مخزون (${Number(stock)} وحدة). حوّل المخزون أولاً`);
      }
      await tx.updateTable('branches').set({ code: b.code.toUpperCase(), name_ar: b.nameAr, kind: b.kind, parent_id: b.parentId ?? null, governorate: b.governorate, wilayat: b.wilayat, is_active: b.isActive }).where('id', '=', id).execute();
      await log(tx, req, 'branch_update', 'branch', id, before, b);
      return { ok: true };
    });
  });
  app.post('/api/admin/departments', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const b = z.object({ branchId: uuid, nameAr: z.string().trim().min(2, 'اسم القسم مطلوب').max(120) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.insertInto('departments').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, name_ar: b.nameAr }).returning('id').executeTakeFirstOrThrow();
      await log(tx, req, 'department_create', 'department', r.id, null, b); return { id: r.id };
    });
  });
  app.put('/api/admin/departments/:id', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ nameAr: z.string().trim().min(2).max(120), isActive: z.boolean() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.updateTable('departments').set({ name_ar: b.nameAr, is_active: b.isActive }).where('id', '=', id).executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw NotFound('القسم غير موجود');
      await log(tx, req, 'department_update', 'department', id, null, b); return { ok: true };
    });
  });
  const LocBody = z.object({ branchId: uuid, departmentId: uuid.optional().nullable(), code: z.string().trim().min(1).max(30), nameAr: z.string().trim().min(2, 'اسم الموقع مطلوب').max(120), kind: z.enum(LOC_KIND),
    minTemp: z.coerce.number().min(-40).max(40).optional().nullable(), maxTemp: z.coerce.number().min(-40).max(40).optional().nullable(), sensorRef: optText(80), isActive: z.boolean().default(true) })
    .refine((x) => x.minTemp == null || x.maxTemp == null || x.minTemp < x.maxTemp, 'الحد الأدنى للحرارة يجب أن يكون أقل من الأعلى')
    .refine((x) => !['fridge', 'freezer'].includes(x.kind) || (x.minTemp != null && x.maxTemp != null), 'حدد مدى الحرارة للثلاجة أو المجمد');
  app.post('/api/admin/locations', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const b = LocBody.parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const r = await tx.insertInto('storage_locations').values({ institution_id: req.auth!.institutionId, branch_id: b.branchId, department_id: b.departmentId ?? null, code: b.code.toUpperCase(), name_ar: b.nameAr, kind: b.kind,
        min_temp_c: b.minTemp ?? null, max_temp_c: b.maxTemp ?? null, sensor_ref: b.sensorRef }).returning('id').executeTakeFirstOrThrow();
      await log(tx, req, 'location_create', 'storage_location', r.id, null, b); return { id: r.id };
    });
  });
  app.put('/api/admin/locations/:id', auth, async (req) => {
    requirePermission(req, 'org.manage');
    const { id } = z.object({ id: uuid }).parse(req.params); const b = LocBody.parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('storage_locations').selectAll().where('id', '=', id).executeTakeFirst(); if (!before) throw NotFound('الموقع غير موجود');
      if (before.branch_id !== b.branchId) throw BadRequest('لا يمكن نقل موقع إلى فرع آخر؛ أنشئ موقعاً جديداً');
      if (!b.isActive && before.is_active) {
        const q = (await sql<any>`SELECT coalesce(sum(qty_on_hand),0) q FROM midad.stock_balances WHERE location_id = ${id}`.execute(tx)).rows[0].q;
        if (Number(q) > 0) throw BadRequest('لا يمكن تعطيل موقع فيه مخزون');
      }
      await tx.updateTable('storage_locations').set({ department_id: b.departmentId ?? null, code: b.code.toUpperCase(), name_ar: b.nameAr, kind: b.kind, min_temp_c: b.minTemp ?? null, max_temp_c: b.maxTemp ?? null, sensor_ref: b.sensorRef, is_active: b.isActive }).where('id', '=', id).execute();
      await log(tx, req, 'location_update', 'storage_location', id, before, b); return { ok: true };
    });
  });

  // ---------- المستخدمون والأدوار ----------
  app.get('/api/admin/users', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const q = pageParams.extend({ search: z.string().trim().max(100).optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      const rows = (await sql<any>`SELECT u.id, u.email, u.full_name_ar, u.phone, u.is_active user_active, u.last_login_at, u.locked_until, u.must_change_password,
          json_agg(json_build_object('id', m.id, 'role_id', r.id, 'role_code', r.code, 'role_name', r.name_ar, 'branch_id', m.branch_id, 'branch_name', b.name_ar, 'is_active', m.is_active) ORDER BY r.name_ar) memberships
        FROM midad.user_memberships m JOIN midad.users u ON u.id = m.user_id JOIN midad.roles r ON r.id = m.role_id LEFT JOIN midad.branches b ON b.id = m.branch_id
        WHERE m.institution_id = ${req.auth!.institutionId} AND (${q.search ?? null}::text IS NULL OR u.full_name_ar ILIKE '%' || ${q.search ?? null} || '%' OR u.email::text ILIKE '%' || ${q.search ?? null} || '%')
        GROUP BY u.id ORDER BY u.full_name_ar`.execute(tx)).rows;
      const roles = await tx.selectFrom('roles').select(['id', 'code', 'name_ar', 'is_system', 'institution_id']).orderBy('is_system', 'desc').orderBy('name_ar').execute();
      const rp = await tx.selectFrom('role_permissions').select(['role_id', 'permission_code']).where('role_id', 'in', roles.map((r) => r.id)).execute();
      return { items: rows.map((r: any) => ({ ...r, locked: r.locked_until && new Date(r.locked_until) > new Date() })),
        roles: roles.map((r) => ({ ...r, permissions: rp.filter((x) => x.role_id === r.id).map((x) => x.permission_code), editable: r.institution_id === req.auth!.institutionId })),
        permissions: (await tx.selectFrom('permissions').select(['code', 'module', 'name_ar as name']).orderBy('module').orderBy('code').execute()) };
    });
  });

  app.post('/api/admin/users', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const b = z.object({ email: z.string().trim().toLowerCase().email('بريد غير صالح'), fullName: z.string().trim().min(3, 'الاسم مطلوب').max(120), phone: optText(40), roleId: uuid, branchId: uuid.optional().nullable() }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const role = await tx.selectFrom('roles').select(['id', 'code']).where('id', '=', b.roleId).executeTakeFirst(); if (!role) throw BadRequest('دور غير صالح');
      if (role.code === 'system_admin' && !isSysAdmin(req)) throw Forbidden('منح دور مدير النظام لمدير نظام فقط');
      if (b.branchId) { const br = await tx.selectFrom('branches').select('id').where('id', '=', b.branchId).executeTakeFirst(); if (!br) throw BadRequest('فرع غير صالح'); }
      const existing = await tx.selectFrom('users').select(['id']).where('email', '=', b.email).executeTakeFirst();
      let password: string | null = null; let userId: string;
      if (existing) {
        // حساب موجود: نضيف عضوية في هذه المؤسسة فقط، دون كشف بياناته أو تغيير كلمة مروره
        userId = existing.id;
        const dup = await tx.selectFrom('user_memberships').select('id').where('user_id', '=', userId).where('institution_id', '=', req.auth!.institutionId!).executeTakeFirst();
        if (dup) throw new AppError(409, 'exists', 'المستخدم عضو في هذه المؤسسة مسبقاً؛ عدّل دوره من القائمة');
      } else {
        password = tempPassword();
        userId = (await tx.insertInto('users').values({ email: b.email, full_name_ar: b.fullName, phone: b.phone, password_hash: await hashPassword(password), must_change_password: true }).returning('id').executeTakeFirstOrThrow()).id;
      }
      await tx.insertInto('user_memberships').values({ user_id: userId, institution_id: req.auth!.institutionId, role_id: b.roleId, branch_id: b.branchId ?? null }).execute();
      await log(tx, req, 'user_create', 'user', userId, null, { email: b.email, role: role.code, branch: b.branchId, existing: !!existing });
      return { id: userId, temporaryPassword: password, existing: !!existing };
    });
  });

  app.put('/api/admin/users/:id', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ fullName: z.string().trim().min(3).max(120), phone: optText(40),
      memberships: z.array(z.object({ id: uuid.optional(), roleId: uuid, branchId: uuid.optional().nullable(), isActive: z.boolean().default(true) })).min(1, 'دور واحد على الأقل').max(10) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const cur = await tx.selectFrom('user_memberships as m').innerJoin('roles as r', 'r.id', 'm.role_id').select(['m.id', 'm.role_id', 'm.branch_id', 'm.is_active', 'r.code']).where('m.user_id', '=', id).execute();
      if (!cur.length) throw NotFound('المستخدم غير موجود في مؤسستك');
      if (id === req.auth!.userId && !b.memberships.some((m) => m.isActive)) throw BadRequest('لا يمكنك تعطيل حسابك بنفسك');
      const roles = await tx.selectFrom('roles').select(['id', 'code']).where('id', 'in', b.memberships.map((m) => m.roleId)).execute();
      if (roles.length !== new Set(b.memberships.map((m) => m.roleId)).size) throw BadRequest('دور غير صالح');
      if (!isSysAdmin(req) && (roles.some((r) => r.code === 'system_admin') || cur.some((c) => c.code === 'system_admin'))) throw Forbidden('تعديل أدوار مدير النظام لمدير نظام فقط');
      await db.updateTable('users').set({ full_name_ar: b.fullName, phone: b.phone }).where('id', '=', id).execute();
      const keep = new Set(b.memberships.filter((m) => m.id).map((m) => m.id));
      for (const c of cur) if (!keep.has(c.id)) await tx.deleteFrom('user_memberships').where('id', '=', c.id).execute();
      for (const m of b.memberships) {
        if (m.id) await tx.updateTable('user_memberships').set({ role_id: m.roleId, branch_id: m.branchId ?? null, is_active: m.isActive }).where('id', '=', m.id).where('user_id', '=', id).execute();
        else await tx.insertInto('user_memberships').values({ user_id: id, institution_id: req.auth!.institutionId, role_id: m.roleId, branch_id: m.branchId ?? null, is_active: m.isActive }).execute();
      }
      // تعطيل كل العضويات يُنهي الجلسات المفتوحة في هذه المؤسسة
      if (!b.memberships.some((m) => m.isActive)) await db.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', id).where('institution_id', '=', req.auth!.institutionId!).where('revoked_at', 'is', null).execute();
      await log(tx, req, 'user_update', 'user', id, cur, b);
      return { ok: true };
    });
  });

  app.post('/api/admin/users/:id/reset-password', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const m = await tx.selectFrom('user_memberships as m').innerJoin('roles as r', 'r.id', 'm.role_id').select(['r.code']).where('m.user_id', '=', id).execute();
      if (!m.length) throw NotFound('المستخدم غير موجود في مؤسستك');
      // المستخدم العضو في مؤسسات أخرى لا يُعاد تعيين كلمة مروره إلا من مدير نظام
      const other = (await sql<any>`SELECT count(DISTINCT institution_id)::int n FROM midad.auth_user_memberships(${id})`.execute(tx)).rows[0].n;
      if ((other > 1 || m.some((x) => x.code === 'system_admin')) && !isSysAdmin(req)) throw Forbidden('إعادة تعيين كلمة مرور هذا الحساب لمدير النظام');
      const u = await db.selectFrom('users').select(['is_demo']).where('id', '=', id).executeTakeFirstOrThrow();
      if (u.is_demo) throw BadRequest('حسابات العرض التجريبي تستخدم كلمة مرور ثابتة');
      const password = tempPassword();
      await db.updateTable('users').set({ password_hash: await hashPassword(password), must_change_password: true, failed_logins: 0, locked_until: null }).where('id', '=', id).execute();
      await db.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', id).where('revoked_at', 'is', null).execute();
      await log(tx, req, 'user_reset_password', 'user', id);
      return { temporaryPassword: password };
    });
  });
  app.post('/api/admin/users/:id/unlock', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    return withTenant(tenant(req), async (tx) => {
      const m = await tx.selectFrom('user_memberships').select('id').where('user_id', '=', id).executeTakeFirst(); if (!m) throw NotFound('المستخدم غير موجود');
      await db.updateTable('users').set({ failed_logins: 0, locked_until: null }).where('id', '=', id).execute();
      await log(tx, req, 'user_unlock', 'user', id); return { ok: true };
    });
  });

  // أدوار مخصصة للمؤسسة (الأدوار القياسية للعرض فقط)
  const RoleBody = z.object({ code: z.string().trim().min(2).max(40).regex(/^[a-z0-9_]+$/, 'الرمز بأحرف إنجليزية صغيرة'), nameAr: z.string().trim().min(2, 'اسم الدور مطلوب').max(80),
    permissions: z.array(z.string()).min(1, 'اختر صلاحية واحدة على الأقل') });
  // الصلاحيات المعروفة تُقرأ من جدول permissions (مصدرها البذر من الحزمة المشتركة)
  const checkPerms = async (tx: any, perms: string[]) => { const known = (await tx.selectFrom('permissions').select('code').execute()).map((x: any) => x.code);
    if (perms.some((p) => !known.includes(p))) throw BadRequest('صلاحية غير معروفة'); };
  app.post('/api/admin/roles', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const b = RoleBody.parse(req.body);
    if (!isSysAdmin(req) && b.permissions.some((p) => ['users.manage', 'org.manage', 'settings.manage', 'workflows.manage'].includes(p))) throw Forbidden('صلاحيات الإدارة يمنحها مدير النظام');
    return withTenant(tenant(req), async (tx) => {
      await checkPerms(tx, b.permissions);
      const r = await tx.insertInto('roles').values({ institution_id: req.auth!.institutionId, code: b.code, name_ar: b.nameAr, is_system: false }).returning('id').executeTakeFirstOrThrow();
      await tx.insertInto('role_permissions').values(b.permissions.map((p) => ({ role_id: r.id, permission_code: p }))).execute();
      await log(tx, req, 'role_create', 'role', r.id, null, b); return { id: r.id };
    });
  });
  app.put('/api/admin/roles/:id', auth, async (req) => {
    requirePermission(req, 'users.manage');
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = RoleBody.omit({ code: true }).parse(req.body);
    if (!isSysAdmin(req) && b.permissions.some((p) => ['users.manage', 'org.manage', 'settings.manage', 'workflows.manage'].includes(p))) throw Forbidden('صلاحيات الإدارة يمنحها مدير النظام');
    return withTenant(tenant(req), async (tx) => {
      await checkPerms(tx, b.permissions);
      const role = await tx.selectFrom('roles').selectAll().where('id', '=', id).executeTakeFirst();
      if (!role) throw NotFound('الدور غير موجود');
      if (role.institution_id !== req.auth!.institutionId) throw Forbidden('الأدوار القياسية لا تُعدّل؛ أنشئ دوراً مخصصاً');
      const before = await tx.selectFrom('role_permissions').select('permission_code').where('role_id', '=', id).execute();
      await tx.updateTable('roles').set({ name_ar: b.nameAr }).where('id', '=', id).execute();
      await tx.deleteFrom('role_permissions').where('role_id', '=', id).execute();
      await tx.insertInto('role_permissions').values(b.permissions.map((p) => ({ role_id: id, permission_code: p }))).execute();
      await log(tx, req, 'role_update', 'role', id, before.map((x) => x.permission_code), b); return { ok: true };
    });
  });

  // ---------- تخصيص سير الموافقات ----------
  app.get('/api/admin/workflows', auth, async (req) => {
    requirePermission(req, 'workflows.manage');
    return withTenant(tenant(req), async (tx) => {
      const t = await tx.selectFrom('workflow_templates').selectAll().where('doc_type', '=', 'disposal_report').where('is_active', '=', true).executeTakeFirst();
      const steps = t ? await tx.selectFrom('workflow_steps').selectAll().where('template_id', '=', t.id).orderBy('step_order').execute() : [];
      const history = await tx.selectFrom('workflow_templates').select(['id', 'version', 'is_active', 'created_at']).where('doc_type', '=', 'disposal_report').orderBy('version', 'desc').execute();
      const roles = await tx.selectFrom('roles').select(['code', 'name_ar']).orderBy('name_ar').execute();
      return { template: t, steps, history, roles };
    });
  });
  // كل تعديل يُنشئ إصداراً جديداً؛ التقارير القائمة تكمل على إصدارها الأصلي
  app.put('/api/admin/workflows/disposal_report', auth, async (req) => {
    requirePermission(req, 'workflows.manage');
    const b = z.object({ steps: z.array(z.object({ code: z.enum(['review', 'approve', 'refer', 'schedule_pickup', 'receive', 'close']), nameAr: z.string().trim().min(2).max(80), actorRoleCode: z.string().min(2).max(40),
      canReturn: z.boolean(), canReject: z.boolean(), requiredDocuments: z.array(z.string().trim().min(2).max(80)).max(5).default([]), slaHours: z.coerce.number().int().min(1).max(720).optional().nullable() })).length(6) }).parse(req.body);
    const order = ['review', 'approve', 'refer', 'schedule_pickup', 'receive', 'close'];
    if (b.steps.some((s, i) => s.code !== order[i])) throw BadRequest('ترتيب المراحل ثابت: مراجعة، اعتماد، إحالة، موعد، استلام، إغلاق');
    if (!b.steps.slice(0, 2).some((s) => s.canReject)) throw BadRequest('يجب أن تسمح مرحلة المراجعة أو الاعتماد بالرفض');
    return withTenant(tenant(req), async (tx) => {
      const roles = await tx.selectFrom('roles').select('code').execute();
      for (const s of b.steps) if (!roles.some((r) => r.code === s.actorRoleCode)) throw BadRequest(`الدور ${s.actorRoleCode} غير موجود`);
      const old = await tx.selectFrom('workflow_templates').selectAll().where('doc_type', '=', 'disposal_report').where('is_active', '=', true).executeTakeFirst();
      const oldSteps = old ? await tx.selectFrom('workflow_steps').selectAll().where('template_id', '=', old.id).orderBy('step_order').execute() : [];
      const ver = Number((await tx.selectFrom('workflow_templates').select(sql<number>`coalesce(max(version),0)`.as('v')).where('doc_type', '=', 'disposal_report').executeTakeFirstOrThrow()).v) + 1;
      if (old) await tx.updateTable('workflow_templates').set({ is_active: false }).where('id', '=', old.id).execute();
      const t = await tx.insertInto('workflow_templates').values({ institution_id: req.auth!.institutionId, doc_type: 'disposal_report', name_ar: old?.name_ar ?? 'تقرير التخلص', version: ver, is_active: true, created_by: req.auth!.userId })
        .returning('id').executeTakeFirstOrThrow();
      const ST: Record<string, [string, string]> = { review: ['submitted', 'under_review'], approve: ['under_review', 'approved'], refer: ['approved', 'referred'], schedule_pickup: ['referred', 'awaiting_pickup'], receive: ['awaiting_pickup', 'received'], close: ['received', 'completed'] };
      await tx.insertInto('workflow_steps').values(b.steps.map((s, i) => ({ institution_id: req.auth!.institutionId, template_id: t.id, step_order: i + 1, code: s.code, name_ar: s.nameAr, actor_role_code: s.actorRoleCode,
        status_on_enter: ST[s.code][0], status_on_done: ST[s.code][1], can_return: s.canReturn, can_reject: s.canReject, required_documents: s.requiredDocuments, sla_hours: s.slaHours ?? null, is_optional: false }))).execute();
      await log(tx, req, 'workflow_update', 'workflow_template', t.id, oldSteps, b);
      return { id: t.id, version: ver };
    });
  });

  // ---------- إعدادات المؤسسة ----------
  app.get('/api/admin/settings', auth, async (req) => {
    requirePermission(req, 'settings.manage');
    return withTenant(tenant(req), async (tx) => ({ settings: await tx.selectFrom('institution_settings').selectAll().executeTakeFirst() }));
  });
  app.put('/api/admin/settings', auth, async (req) => {
    requirePermission(req, 'settings.manage');
    const b = z.object({ fefoPolicy: z.enum(['enforce', 'suggest', 'off']), expiryWarnDays: z.array(z.coerce.number().int().min(1).max(365)).min(1).max(5),
      defaultLeadTimeDays: z.coerce.number().int().min(0).max(180), serviceLevel: z.coerce.number().min(0.8).max(0.995), deadStockDays: z.coerce.number().int().min(14).max(730) }).parse(req.body);
    return withTenant(tenant(req), async (tx) => {
      const before = await tx.selectFrom('institution_settings').selectAll().executeTakeFirst();
      const v = { fefo_policy: b.fefoPolicy, expiry_warn_days: [...new Set(b.expiryWarnDays)].sort((x, y) => x - y), default_lead_time_days: b.defaultLeadTimeDays, service_level: b.serviceLevel, dead_stock_days: b.deadStockDays, updated_at: new Date() };
      if (before) await tx.updateTable('institution_settings').set(v).execute();
      else await tx.insertInto('institution_settings').values({ institution_id: req.auth!.institutionId, ...v }).execute();
      await log(tx, req, 'settings_update', 'institution_settings', req.auth!.institutionId!, before, b);
      return { ok: true };
    });
  });

  // ---------- سجل التدقيق ----------
  app.get('/api/admin/audit', auth, async (req) => {
    requirePermission(req, 'audit.view');
    const q = pageParams.extend({ action: z.string().max(60).optional(), entityType: z.string().max(60).optional(), actorId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional(), search: z.string().trim().max(100).optional() }).parse(req.query);
    return withTenant(tenant(req), async (tx) => {
      let base = tx.selectFrom('audit_logs as a').leftJoin('users as u', 'u.id', 'a.actor_id').where('a.institution_id', '=', req.auth!.institutionId!);
      if (q.action) base = base.where('a.action', '=', q.action);
      if (q.entityType) base = base.where('a.entity_type', '=', q.entityType);
      if (q.actorId) base = base.where('a.actor_id', '=', q.actorId);
      if (q.from) base = base.where('a.created_at', '>=', new Date(q.from + 'T00:00:00+04:00'));
      if (q.to) base = base.where('a.created_at', '<', new Date(new Date(q.to + 'T00:00:00+04:00').getTime() + 86400_000));
      if (q.search) base = base.where((eb) => eb.or([eb('a.entity_id', '=', q.search!), eb('u.full_name_ar', 'ilike', `%${q.search}%`), eb('a.action', 'ilike', `%${q.search}%`)]));
      const total = await base.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow();
      const items = await base.select(['a.id', 'a.action', 'a.entity_type', 'a.entity_id', 'a.before_data', 'a.after_data', 'a.ip', 'a.created_at', 'u.full_name_ar as actor_name'])
        .orderBy('a.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
      const facets = { actions: (await tx.selectFrom('audit_logs').select('action').distinct().orderBy('action').execute()).map((x) => x.action),
        entities: (await tx.selectFrom('audit_logs').select('entity_type').distinct().orderBy('entity_type').execute()).map((x) => x.entity_type) };
      return { items, total: total.n, page: q.page, pageSize: q.pageSize, facets };
    });
  });
}
