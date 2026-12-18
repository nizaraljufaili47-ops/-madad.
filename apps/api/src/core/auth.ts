import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';
import { db, sql, withTenant } from '../db.js';
import { config } from '../config.js';
import { audit } from './audit.js';
import { AppError, Forbidden, Unauthorized } from './errors.js';
import type { SessionUser } from '@madad/shared';

export const COOKIE = 'madad_sid';
const MAX_FAILED = 5, LOCK_MINUTES = 15;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const PasswordSchema = z.string().min(10, 'كلمة المرور 10 أحرف على الأقل').max(128)
  .refine((p) => /[A-Za-z\u0600-\u06FF]/.test(p) && /\d/.test(p), 'يجب أن تحتوي كلمة المرور على حروف وأرقام');
export const hashPassword = (p: string) => hash(p, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });

export interface AuthState {
  sessionId: string; userId: string; institutionId: string | null; platformAdmin: boolean;
  permissions: Set<string>; branchScope: string[] | null; user: SessionUser;
}
declare module 'fastify' { interface FastifyRequest { auth?: AuthState } }

export async function loadSessionUser(userId: string, institutionId: string | null) {
  const u = await db.selectFrom('users').select(['id', 'email', 'full_name_ar', 'is_platform_admin', 'is_demo', 'is_active', 'must_change_password'])
    .where('id', '=', userId).executeTakeFirst();
  if (!u || !u.is_active) return null;
  const { rows: memberships } = await sql<any>`SELECT * FROM midad.auth_user_memberships(${userId})`.execute(db);
  let perms: string[] = [], scope: string[] | null = null;
  if (institutionId) {
    const { rows } = await sql<any>`SELECT permission_code FROM midad.auth_user_permissions(${userId}, ${institutionId})`.execute(db);
    perms = rows.map((r) => r.permission_code);
    const s = await sql<any>`SELECT midad.auth_user_branch_scope(${userId}, ${institutionId}) AS s`.execute(db);
    scope = s.rows[0]?.s ?? null;
  }
  const inst = memberships.find((m: any) => m.institution_id === institutionId);
  const user: SessionUser = {
    id: u.id, email: u.email, fullName: u.full_name_ar, isPlatformAdmin: u.is_platform_admin, isDemo: u.is_demo, mustChangePassword: u.must_change_password,
    institution: inst ? { id: inst.institution_id, name: inst.institution_name, isDemo: inst.institution_is_demo } : null,
    memberships: memberships.map((m: any) => ({ institutionId: m.institution_id, institutionName: m.institution_name,
      roleCode: m.role_code, roleName: m.role_name, branchId: m.branch_id, branchName: m.branch_name })),
    permissions: perms,
  };
  return { user, perms: new Set(perms), scope, platformAdmin: u.is_platform_admin as boolean };
}

function setCookie(reply: FastifyReply, token: string) {
  reply.setCookie(COOKIE, token, { httpOnly: true, secure: config.isProd, sameSite: 'strict', path: '/', maxAge: config.sessionHours * 3600 });
}

// يُشغَّل قبل كل مسار محمي
export async function authenticate(req: FastifyRequest) {
  const token = req.cookies[COOKIE];
  if (!token) throw Unauthorized();
  const s = await db.selectFrom('sessions').selectAll().where('token_hash', '=', sha(token)).executeTakeFirst();
  const now = Date.now();
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() < now
      || now - new Date(s.last_seen_at).getTime() > config.sessionIdleMinutes * 60_000) {
    if (s && !s.revoked_at) await db.updateTable('sessions').set({ revoked_at: new Date() }).where('id', '=', s.id).execute();
    throw Unauthorized('انتهت الجلسة، يرجى تسجيل الدخول مجدداً');
  }
  const loaded = await loadSessionUser(s.user_id, s.institution_id);
  if (!loaded) throw Unauthorized('الحساب غير مفعّل');
  if (s.institution_id && !loaded.user.memberships.some((m) => m.institutionId === s.institution_id)) throw Unauthorized();
  await db.updateTable('sessions').set({ last_seen_at: new Date() }).where('id', '=', s.id).execute();
  req.auth = { sessionId: s.id, userId: s.user_id, institutionId: s.institution_id, platformAdmin: loaded.platformAdmin,
    permissions: loaded.perms, branchScope: loaded.scope, user: loaded.user };
}

export function requirePermission(req: FastifyRequest, perm: string) {
  if (!req.auth) throw Unauthorized();
  if (!req.auth.permissions.has(perm)) throw Forbidden();
}
export function requireBranchAccess(req: FastifyRequest, branchId: string) {
  const scope = req.auth?.branchScope;
  if (scope && !scope.includes(branchId)) throw Forbidden('لا تملك صلاحية على هذا الفرع');
}
export const tenant = (req: FastifyRequest) => {
  if (!req.auth?.institutionId) throw new AppError(400, 'no_institution', 'اختر المؤسسة أولاً');
  return { userId: req.auth.userId, institutionId: req.auth.institutionId };
};

const LoginBody = z.object({ email: z.string().trim().email('بريد إلكتروني غير صالح').max(200), password: z.string().min(1).max(200) });


// إنشاء جلسة بعد التحقق من الهوية (بكلمة المرور أو الدخول التجريبي السريع)
async function startSession(req: FastifyRequest, reply: FastifyReply, u: any) {
  const body = { email: u.email };
  const logAttempt = (ok: boolean) => db.insertInto('login_attempts').values({ email: body.email, ip: req.ip, success: ok }).execute();
    const { rows: ms } = await sql<any>`SELECT DISTINCT institution_id FROM midad.auth_user_memberships(${u.id})`.execute(db);
    if (!ms.length && !u.is_platform_admin) throw new AppError(403, 'no_membership', 'لا توجد مؤسسة مرتبطة بهذا الحساب');
    // المؤسسة الافتراضية: آخر مؤسسة عمل عليها المستخدم إن كان ما زال عضواً فيها
    const last = await db.selectFrom('sessions').select('institution_id').where('user_id', '=', u.id).where('institution_id', 'is not', null).orderBy('created_at', 'desc').limit(1).executeTakeFirst();
    const institutionId: string | null = (last && ms.some((m: any) => m.institution_id === last.institution_id) ? last.institution_id : ms[0]?.institution_id) ?? null;
    const token = randomBytes(32).toString('base64url');
    const s = await db.insertInto('sessions').values({ user_id: u.id, token_hash: sha(token), institution_id: institutionId,
      ip: req.ip, user_agent: req.headers['user-agent']?.slice(0, 300) ?? null,
      expires_at: new Date(Date.now() + config.sessionHours * 3600_000) }).returning('id').executeTakeFirstOrThrow();
    await db.updateTable('users').set({ failed_logins: 0, locked_until: null, last_login_at: new Date() }).where('id', '=', u.id).execute();
    await logAttempt(true);
    if (institutionId) await withTenant({ userId: u.id, institutionId }, (tx) =>
      audit(tx, { institutionId, actorId: u.id, action: 'login', entityType: 'session', entityId: s.id, ip: req.ip, requestId: req.id }));
    setCookie(reply, token);
    const loaded = await loadSessionUser(u.id, institutionId);
    return { user: loaded!.user };
}

// الدخول التجريبي السريع: مفعّل فقط في بيئة العرض (SEED_DEMO=true)، ولحسابات العرض داخل المؤسسات التجريبية فقط
export const demoLoginEnabled = () => process.env.SEED_DEMO === 'true' || process.env.DEMO_QUICK_LOGIN === 'true';

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', { config: { rateLimit: { max: Number(process.env.LOGIN_RATE_LIMIT ?? 10), timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = LoginBody.parse(req.body);
    const generic = new AppError(401, 'invalid_credentials', 'البريد الإلكتروني أو كلمة المرور غير صحيحة');
    const u = await db.selectFrom('users').selectAll().where('email', '=', body.email).executeTakeFirst();
    const logAttempt = (ok: boolean) => db.insertInto('login_attempts').values({ email: body.email, ip: req.ip, success: ok }).execute();
    if (!u || !u.is_active) { await hashPassword('timing-equalizer'); await logAttempt(false); throw generic; }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      await logAttempt(false);
      throw new AppError(423, 'locked', 'الحساب مقفل مؤقتاً بسبب محاولات متكررة؛ حاول بعد قليل');
    }
    if (!(await verify(u.password_hash, body.password))) {
      const failed = u.failed_logins + 1;
      await db.updateTable('users').set({ failed_logins: failed,
        locked_until: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null }).where('id', '=', u.id).execute();
      await logAttempt(false);
      throw generic;
    }
    return startSession(req, reply, u);
  });

  app.get('/api/auth/demo-accounts', async () => {
    if (!demoLoginEnabled()) return { enabled: false, items: [] };
    const rows = (await sql<any>`SELECT DISTINCT ON (u.email) u.email, u.full_name_ar, m.role_name, m.branch_name, m.institution_name
      FROM midad.users u CROSS JOIN LATERAL midad.auth_user_memberships(u.id) m WHERE u.is_demo AND u.is_active AND m.institution_is_demo ORDER BY u.email`.execute(db)).rows;
    const order = ['pharmacist', 'manager', 'admin.inst', 'receiver', 'procurement', 'branch', 'sysadmin', 'private'];
    rows.sort((a: any, b: any) => order.indexOf(a.email.split('@')[0]) - order.indexOf(b.email.split('@')[0]));
    return { enabled: true, items: rows.map((r: any) => ({ email: r.email, name: r.full_name_ar, role: r.role_name, branch: r.branch_name, institution: r.institution_name })) };
  });
  app.post('/api/auth/demo-login', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!demoLoginEnabled()) throw new AppError(404, 'not_found', 'غير متاح');
    const { email } = z.object({ email: z.string().trim().email().max(200) }).parse(req.body);
    const u = await db.selectFrom('users').selectAll().where('email', '=', email).where('is_demo', '=', true).where('is_active', '=', true).executeTakeFirst();
    const demoInst = u ? (await sql<any>`SELECT bool_and(institution_is_demo) ok FROM midad.auth_user_memberships(${u.id})`.execute(db)).rows[0]?.ok : false;
    if (!u || !demoInst) throw new AppError(403, 'not_demo', 'الدخول بدون كلمة مرور متاح لحسابات العرض التجريبي فقط');
    return startSession(req, reply, u);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[COOKIE];
    if (token) {
      const s = await db.updateTable('sessions').set({ revoked_at: new Date() }).where('token_hash', '=', sha(token))
        .where('revoked_at', 'is', null).returning(['id', 'user_id', 'institution_id']).executeTakeFirst();
      if (s?.institution_id) await withTenant({ userId: s.user_id, institutionId: s.institution_id }, (tx) =>
        audit(tx, { institutionId: s.institution_id, actorId: s.user_id, action: 'logout', entityType: 'session', entityId: s.id, ip: req.ip }));
    }
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: authenticate }, async (req) => ({ user: req.auth!.user }));

  // تغيير كلمة المرور: يتطلب الحالية، ويلغي الجلسات الأخرى
  app.post('/api/auth/password', { preHandler: authenticate, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ current: z.string().min(1, 'أدخل كلمة المرور الحالية'), next: PasswordSchema }).parse(req.body);
    const u = await db.selectFrom('users').select(['password_hash', 'is_demo']).where('id', '=', req.auth!.userId).executeTakeFirstOrThrow();
    if (!(await verify(u.password_hash, b.current))) throw new AppError(400, 'bad_password', 'كلمة المرور الحالية غير صحيحة');
    if (b.current === b.next) throw new AppError(400, 'same_password', 'اختر كلمة مرور مختلفة عن الحالية');
    await db.updateTable('users').set({ password_hash: await hashPassword(b.next), must_change_password: false }).where('id', '=', req.auth!.userId).execute();
    await db.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', req.auth!.userId).where('id', '<>', req.auth!.sessionId).where('revoked_at', 'is', null).execute();
    if (req.auth!.institutionId) await withTenant(tenant(req), (tx) => audit(tx, { institutionId: req.auth!.institutionId, actorId: req.auth!.userId, action: 'password_change', entityType: 'user', entityId: req.auth!.userId, ip: req.ip }));
    return { ok: true };
  });

  app.post('/api/auth/switch-institution', { preHandler: authenticate }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.body);
    if (!req.auth!.user.memberships.some((m) => m.institutionId === institutionId)) throw Forbidden('لست عضواً في هذه المؤسسة');
    await db.updateTable('sessions').set({ institution_id: institutionId }).where('id', '=', req.auth!.sessionId).execute();
    const loaded = await loadSessionUser(req.auth!.userId, institutionId);
    await withTenant({ userId: req.auth!.userId, institutionId }, (tx) =>
      audit(tx, { institutionId, actorId: req.auth!.userId, action: 'switch_institution', entityType: 'session', entityId: req.auth!.sessionId, ip: req.ip }));
    return { user: loaded!.user };
  });
}
