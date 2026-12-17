import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login, PW } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const tag = Date.now().toString(36);
const call = (cookie: string, method: string, url: string, payload?: unknown) => app.inject({ method: method as any, url, headers: { ...H, cookie }, payload: payload as any });

beforeAll(async () => {
  app = await buildApp();
  for (const [k, e] of [['ph', 'pharmacist'], ['mgr', 'manager'], ['adm', 'admin.inst'], ['sys', 'sysadmin'], ['prv', 'private'], ['rcv', 'receiver']]) S[k] = (await login(app, `${e}@demo.madad.om`)).cookie;
  // مدير النظام عضو في عدة مؤسسات: نثبّته على مؤسسة الاختبار الحكومية
  const gov = (await call(S.adm, 'GET', '/api/auth/me')).json().user.institution.id;
  await call(S.sys, 'POST', '/api/auth/switch-institution', { institutionId: gov });
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('الفروع والمواقع', () => {
  it('الصيدلي لا يدير الفروع', async () => { expect((await call(S.ph, 'GET', '/api/admin/org')).statusCode).toBe(403); });
  it('مدير النظام ينشئ فرعاً بموقعين أساسيين ويضيف ثلاجة', async () => {
    const r = await call(S.sys, 'POST', '/api/admin/branches', { code: `T${tag}`.slice(0, 20), nameAr: 'فرع اختبار', kind: 'health_center' });
    expect(r.statusCode).toBe(200); S.branch = r.json().id;
    const org = (await call(S.sys, 'GET', '/api/admin/org')).json();
    expect(org.locations.filter((l: any) => l.branch_id === S.branch).length).toBe(2);
    expect((await call(S.sys, 'POST', '/api/admin/locations', { branchId: S.branch, code: 'FR1', nameAr: 'ثلاجة', kind: 'fridge' })).statusCode).toBe(400);
    expect((await call(S.sys, 'POST', '/api/admin/locations', { branchId: S.branch, code: 'FR1', nameAr: 'ثلاجة', kind: 'fridge', minTemp: 2, maxTemp: 8 })).statusCode).toBe(200);
    expect((await call(S.sys, 'POST', '/api/admin/departments', { branchId: S.branch, nameAr: 'الطوارئ' })).statusCode).toBe(200);
  });
  it('مؤسسة أخرى لا ترى الفرع', async () => {
    const r = (await call(S.prv, 'GET', '/api/org/branches')).json();
    expect(r.items.some((b: any) => b.id === S.branch)).toBe(false);
  });
});

describe('المستخدمون والأدوار', () => {
  it('إنشاء مستخدم بكلمة مرور مؤقتة وإجبار تغييرها', async () => {
    const roles = (await call(S.sys, 'GET', '/api/admin/users')).json().roles;
    const ph = roles.find((r: any) => r.code === 'pharmacist');
    const r = await call(S.sys, 'POST', '/api/admin/users', { email: `u${tag}@test.madad.om`, fullName: 'صيدلي جديد', roleId: ph.id, branchId: S.branch });
    expect(r.statusCode).toBe(200); S.uid = r.json().id; S.tmp = r.json().temporaryPassword; expect(S.tmp).toBeTruthy();
    const l = await login(app, `u${tag}@test.madad.om`, S.tmp); expect(l.res.statusCode).toBe(200); expect(l.res.json().user.mustChangePassword).toBe(true);
    expect((await call(l.cookie, 'POST', '/api/auth/password', { current: S.tmp, next: 'short' })).statusCode).toBe(400);
    expect((await call(l.cookie, 'POST', '/api/auth/password', { current: S.tmp, next: 'NewPass12345' })).statusCode).toBe(200);
    const l2 = await login(app, `u${tag}@test.madad.om`, 'NewPass12345'); expect(l2.res.json().user.mustChangePassword).toBe(false);
    const br = (await call(l2.cookie, 'GET', '/api/org/branches')).json().items; expect(br.length).toBe(1); expect(br[0].id).toBe(S.branch);
    S.newCookie = l2.cookie;
  });
  it('مدير المؤسسة لا يمنح دور مدير النظام', async () => {
    const roles = (await call(S.sys, 'GET', '/api/admin/users')).json().roles;
    const sa = roles.find((r: any) => r.code === 'system_admin');
    expect((await call(S.adm, 'POST', '/api/admin/users', { email: `x${tag}@test.madad.om`, fullName: 'محاولة', roleId: sa.id })).statusCode).toBe(403);
  });
  it('دور مخصص بصلاحيات محددة، والأدوار القياسية محمية', async () => {
    const r = await call(S.sys, 'POST', '/api/admin/roles', { code: `viewer_${tag}`, nameAr: 'مطلع فقط', permissions: ['dashboard.view', 'inventory.view'] });
    expect(r.statusCode).toBe(200); S.role = r.json().id;
    const roles = (await call(S.sys, 'GET', '/api/admin/users')).json().roles;
    const ph = roles.find((x: any) => x.code === 'pharmacist');
    expect((await call(S.sys, 'PUT', `/api/admin/roles/${ph.id}`, { nameAr: 'تعديل', permissions: ['dashboard.view'] })).statusCode).toBe(403);
    const u = await call(S.sys, 'PUT', `/api/admin/users/${S.uid}`, { fullName: 'صيدلي جديد', memberships: [{ roleId: S.role, branchId: S.branch }] });
    expect(u.statusCode).toBe(200);
    expect((await call(S.newCookie, 'GET', '/api/auth/me')).json().user.permissions.sort()).toEqual(['dashboard.view', 'inventory.view']);
  });
  it('تعطيل المستخدم ينهي جلسته', async () => {
    await call(S.sys, 'PUT', `/api/admin/users/${S.uid}`, { fullName: 'صيدلي جديد', memberships: [{ roleId: S.role, branchId: S.branch, isActive: false }] });
    expect((await call(S.newCookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });
  it('إعادة تعيين كلمة المرور', async () => {
    const r = await call(S.sys, 'POST', `/api/admin/users/${S.uid}/reset-password`, {}); expect(r.statusCode).toBe(200); expect(r.json().temporaryPassword).toBeTruthy();
  });
});

describe('الموافقات والإعدادات والتدقيق', () => {
  it('تخصيص سير الموافقات ينشئ إصداراً جديداً', async () => {
    const w = (await call(S.sys, 'GET', '/api/admin/workflows')).json();
    const steps = w.steps.map((s: any) => ({ code: s.code, nameAr: s.name_ar, actorRoleCode: s.actor_role_code, canReturn: s.can_return, canReject: s.can_reject, requiredDocuments: s.required_documents, slaHours: s.code === 'review' ? 24 : s.sla_hours }));
    const r = await call(S.sys, 'PUT', '/api/admin/workflows/disposal_report', { steps });
    expect(r.statusCode).toBe(200); expect(r.json().version).toBeGreaterThan(w.template.version);
    expect((await call(S.mgr, 'PUT', '/api/admin/workflows/disposal_report', { steps })).statusCode).toBe(403);
  });
  it('الإعدادات', async () => {
    const s = (await call(S.sys, 'GET', '/api/admin/settings')).json().settings;
    expect((await call(S.sys, 'PUT', '/api/admin/settings', { fefoPolicy: 'enforce', expiryWarnDays: [90, 30, 60], defaultLeadTimeDays: 14, serviceLevel: 0.95, deadStockDays: s.dead_stock_days })).statusCode).toBe(200);
    expect((await call(S.sys, 'PUT', '/api/admin/settings', { fefoPolicy: 'x', expiryWarnDays: [], defaultLeadTimeDays: 1, serviceLevel: 2, deadStockDays: 1 })).statusCode).toBe(400);
  });
  it('سجل التدقيق يعرض العمليات', async () => {
    const a = (await call(S.adm, 'GET', '/api/admin/audit?entityType=user')).json();
    expect(a.items.length).toBeGreaterThan(0); expect(a.facets.actions.length).toBeGreaterThan(3);
    expect((await call(S.ph, 'GET', '/api/admin/audit')).statusCode).toBe(403);
  });
  it('إنشاء مؤسسة جديدة مستقلة', async () => {
    const r = await call(S.sys, 'POST', '/api/admin/institutions', { code: `NEW-${tag}`.slice(0, 30), nameAr: 'مؤسسة اختبار', sector: 'private' });
    expect(r.statusCode).toBe(200);
    expect((await call(S.adm, 'POST', '/api/admin/institutions', { code: `NO-${tag}`.slice(0, 30), nameAr: 'ممنوع', sector: 'private' })).statusCode).toBe(403);
    const me = (await call(S.sys, 'GET', '/api/auth/me')).json().user;
    expect(me.memberships.some((m: any) => m.institutionId === r.json().id)).toBe(true);
  });
});

describe('مركز التقارير', () => {
  it('19 تقريراً تعمل بالصيغ الثلاث', async () => {
    const cat = (await call(S.adm, 'GET', '/api/reports/catalog')).json().items;
    expect(cat.length).toBe(19);
    for (const r of cat) {
      const j = await call(S.adm, 'GET', `/api/reports/center/${r.key}?from=2025-01-01`);
      expect(j.statusCode, r.key).toBe(200); expect(Array.isArray(j.json().rows)).toBe(true);
    }
    const x = await call(S.adm, 'GET', '/api/reports/center/inventory?format=xlsx'); expect(x.headers['content-type']).toMatch(/spreadsheet/);
    const c = await call(S.adm, 'GET', '/api/reports/center/branch_performance?format=csv'); expect(c.body.charCodeAt(0)).toBe(0xfeff);
  });
  it('نطاق الفروع يُطبَّق على التقارير', async () => {
    const all = (await call(S.adm, 'GET', '/api/reports/center/branch_performance')).json().rows.length;
    const mine = (await call(S.mgr, 'GET', '/api/reports/center/branch_performance')).json().rows.length;
    expect(mine).toBe(1); expect(all).toBeGreaterThan(1);
  });
  it('لوحة التحكم تعرض مؤشرات العمليات والهدر المحتمل والتوقعات', async () => {
    const d = (await call(S.adm, 'GET', '/api/dashboard')).json();
    expect(d.operations).toBeTruthy(); expect(d.monthly.length).toBe(12); expect(Number(d.operations.waste_potential_value)).toBeGreaterThanOrEqual(0);
  });
  it('الإشعارات تولّد تنبيهات آلية', async () => {
    const n = (await call(S.mgr, 'GET', '/api/notifications')).json();
    expect(n.items.length).toBeGreaterThan(0);
    expect((await call(S.mgr, 'POST', '/api/notifications/read', { all: true })).statusCode).toBe(200);
    expect((await call(S.mgr, 'GET', '/api/notifications')).json().unread).toBe(0);
  });
  it('المساعد يرفض الأسئلة العلاجية ويجهز تقرير الاستهلاك', async () => {
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'ما جرعة الباراسيتامول للطفل؟' })).json().tool).toBe('clinical_refusal');
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'جهز تقرير استهلاك الشهر' })).json().tool).toBe('consumption_report');
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'ما قيمة الأدوية التي تم التخلص منها هذا الشهر' })).json().tool).toBe('disposal_value');
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'ما الأدوية المتوقع ارتفاع الطلب عليها' })).json().tool).toBe('forecast_rise');
  });
});
