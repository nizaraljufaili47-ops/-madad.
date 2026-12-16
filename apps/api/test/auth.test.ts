import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { db, pool, sql, withTenant } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { app = await buildApp(); await db.updateTable('users').set({ failed_logins: 0, locked_until: null }).execute(); });
afterAll(async () => { await app.close(); await pool.end(); });

describe('المصادقة والجلسات', () => {
  it('تسجيل دخول صحيح يعيد المستخدم وكوكي HttpOnly + SameSite=Strict', async () => {
    const { res } = await login(app, 'pharmacist@demo.madad.om');
    expect(res.statusCode).toBe(200);
    const c = res.cookies.find((c) => c.name === 'madad_sid')!;
    expect(c.httpOnly).toBe(true);
    expect(String(c.sameSite).toLowerCase()).toBe('strict');
    expect(res.json().user.permissions).toContain('inventory.dispense');
  });
  it('كلمة مرور خاطئة ترجع رسالة عامة لا تكشف وجود الحساب', async () => {
    const a = await login(app, 'pharmacist@demo.madad.om', 'wrong');
    const b = await login(app, 'nobody@demo.madad.om', 'wrong');
    expect(a.res.statusCode).toBe(401); expect(b.res.statusCode).toBe(401);
    expect(a.res.json().error.message).toBe(b.res.json().error.message);
  });
  it('كلمة المرور مخزنة بـ Argon2id وليست نصاً مكشوفاً', async () => {
    const u = await db.selectFrom('users').select('password_hash').where('email', '=', 'manager@demo.madad.om').executeTakeFirstOrThrow();
    expect(u.password_hash.startsWith('$argon2id$')).toBe(true);
  });
  it('قفل الحساب مؤقتاً بعد 5 محاولات فاشلة', async () => {
    for (let i = 0; i < 5; i++) await login(app, 'branch@demo.madad.om', 'bad');
    const r = await login(app, 'branch@demo.madad.om');
    expect(r.res.statusCode).toBe(423);
    await db.updateTable('users').set({ failed_logins: 0, locked_until: null }).where('email', '=', 'branch@demo.madad.om').execute();
  });
  it('رفض الطلبات المعدِّلة دون ترويسة العميل (CSRF)', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' },
      payload: { email: 'pharmacist@demo.madad.om', password: 'x' } });
    expect(r.statusCode).toBe(403);
  });
  it('تسجيل الخروج يلغي الجلسة من الخادم فوراً', async () => {
    const { cookie } = await login(app, 'manager@demo.madad.om');
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...H, cookie }, payload: {} });
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });
  it('الجلسة المنتهية بالخمول تُرفض', async () => {
    const { cookie } = await login(app, 'manager@demo.madad.om');
    await db.updateTable('sessions').set({ last_seen_at: new Date(Date.now() - 10 * 3600_000) }).where('revoked_at', 'is', null).execute();
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });
  it('تسجيل الدخول والخروج مسجلان في سجل التدقيق', async () => {
    const { res } = await login(app, 'manager@demo.madad.om');
    const u = res.json().user;
    const n = await withTenant({ userId: u.id, institutionId: u.institution.id }, (tx) =>
      sql<any>`SELECT count(*)::int n FROM midad.audit_logs WHERE action IN ('login','logout') AND actor_id = ${u.id}`.execute(tx));
    expect(n.rows[0].n).toBeGreaterThan(0);
  });
});

describe('الصلاحيات والعزل', () => {
  it('الصيدلي لا يرى إلا فرعه', async () => {
    const { cookie } = await login(app, 'pharmacist@demo.madad.om');
    const r = await app.inject({ url: '/api/org/branches', headers: { cookie } });
    expect(r.json().items.map((b: any) => b.code)).toEqual(['MAIN']);
  });
  it('إدارة المؤسسة ترى كل فروع مؤسستها فقط', async () => {
    const { cookie } = await login(app, 'admin.inst@demo.madad.om');
    const codes = (await app.inject({ url: '/api/org/branches', headers: { cookie } })).json().items.map((b: any) => b.code).sort();
    expect(codes).toEqual(expect.arrayContaining(['MAIN', 'OPD', 'WH']));
    const prv = await login(app, 'private@demo.madad.om');
    const prvCodes = (await app.inject({ url: '/api/org/branches', headers: { cookie: prv.cookie } })).json().items.map((b: any) => b.code);
    // فروع الاختبار المنشأة في مؤسسة أخرى لا تظهر
    expect(codes.some((c: string) => prvCodes.includes(c) && c !== 'MAIN')).toBe(false);
  });
  it('الجهة المختصة بالاستلام لا تملك صلاحيات المخزون', async () => {
    const { res } = await login(app, 'receiver@demo.madad.om');
    const p: string[] = res.json().user.permissions;
    expect(p).toContain('disposal.receive'); expect(p).not.toContain('inventory.view');
  });
  it('لا يمكن التبديل إلى مؤسسة لست عضواً فيها', async () => {
    const { cookie } = await login(app, 'pharmacist@demo.madad.om');
    const other = await sql<any>`SELECT institution_id FROM midad.auth_user_memberships((SELECT id FROM midad.users WHERE email='private@demo.madad.om'))`.execute(db);
    const r = await app.inject({ method: 'POST', url: '/api/auth/switch-institution', headers: { ...H, cookie }, payload: { institutionId: other.rows[0].institution_id } });
    expect(r.statusCode).toBe(403);
  });
  it('مدير النظام العضو في مؤسستين يستطيع التبديل وتتغير البيانات المرئية', async () => {
    const { res, cookie } = await login(app, 'sysadmin@demo.madad.om');
    const prvInst = (await login(app, 'private@demo.madad.om')).res.json().user.institution.id;
    const target = res.json().user.memberships.find((m: any) => m.institutionId === prvInst);
    const s = await app.inject({ method: 'POST', url: '/api/auth/switch-institution', headers: { ...H, cookie }, payload: { institutionId: target.institutionId } });
    expect(s.statusCode).toBe(200);
    const codes = (await app.inject({ url: '/api/org/branches', headers: { cookie } })).json().items.map((b: any) => b.code).sort();
    expect(codes).toEqual(expect.arrayContaining(['B01', 'B02'])); expect(codes).not.toContain('MAIN');
  });
  it('RLS: سياق مؤسسة لا يرى فروع مؤسسة أخرى حتى باستعلام مباشر', async () => {
    const u = await db.selectFrom('users').select('id').where('email', '=', 'private@demo.madad.om').executeTakeFirstOrThrow();
    const { rows } = await sql<any>`SELECT institution_id FROM midad.auth_user_memberships(${u.id})`.execute(db);
    const n = await withTenant({ userId: u.id, institutionId: rows[0].institution_id }, (tx) =>
      tx.selectFrom('branches').select('code').execute());
    const codes = n.map((b: any) => b.code);
    expect(codes).toEqual(expect.arrayContaining(['B01', 'B02'])); expect(codes.some((c: string) => ['MAIN', 'OPD', 'WH'].includes(c))).toBe(false);
  });
});
