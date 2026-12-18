import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { H, login } from './helpers.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const S: Record<string, any> = {};
const tag = Date.now().toString(36).toUpperCase();
const call = (cookie: string, method: string, url: string, payload?: unknown) => app.inject({ method: method as any, url, headers: { ...H, cookie }, payload: payload as any });

beforeAll(async () => {
  app = await buildApp();
  for (const [k, e] of [['ph', 'pharmacist'], ['mgr', 'manager'], ['rcv', 'receiver']]) S[k] = (await login(app, `${e}@demo.madad.om`)).cookie;
  S.branch = (await call(S.ph, 'GET', '/api/org/branches')).json().items[0].id;
  S.med = (await call(S.mgr, 'POST', '/api/medicines', { code: `SH-${tag}`, nameAr: `دواء رف ${tag}`, dosageForm: 'أقراص', unit: 'علبة', rxClass: 'otc' })).json().id;
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('مكان الدواء على الرف', () => {
  it('أماكن الفرع التجريبية موجودة وتُعرض للمجسم', async () => {
    const r = (await call(S.ph, 'GET', `/api/shelves?branchId=${S.branch}`)).json();
    expect(r.items.length).toBeGreaterThan(5);
    expect(r.shelves.length).toBeGreaterThan(0);
    expect(r.items[0]).toHaveProperty('shelf_no'); expect(r.items[0]).toHaveProperty('qty_available');
  });
  it('تحديد المكان ثم ظهوره في المخزون وبطاقة الدواء', async () => {
    const put = await call(S.mgr, 'PUT', `/api/medicines/${S.med}/shelf`, { branchId: S.branch, shelfNo: 'z9', level: 2, slot: 3 });
    expect(put.statusCode).toBe(200); expect(put.json().label).toContain('رف Z9');
    const d = (await call(S.ph, 'GET', `/api/medicines/${S.med}`)).json();
    expect(d.shelves[0]).toMatchObject({ shelf_no: 'Z9', level: 2, slot: 3 });
    const list = (await call(S.ph, 'GET', `/api/medicines?branchId=${S.branch}&search=SH-${tag}`)).json();
    expect(list.items[0].shelf).toBe('Z9-2-3');
  });
  it('الخانة المشغولة بدواء آخر تُرفض برسالة واضحة', async () => {
    const other = (await call(S.ph, 'GET', `/api/shelves?branchId=${S.branch}`)).json().items.find((i: any) => i.medicine_id !== S.med);
    const r = await call(S.mgr, 'PUT', `/api/medicines/${S.med}/shelf`, { branchId: S.branch, shelfNo: other.shelf_no, level: other.level, slot: other.slot });
    expect(r.statusCode).toBe(409); expect(r.json().error.message).toContain(other.name_ar);
  });
  it('تحقق المدخلات والصلاحيات', async () => {
    expect((await call(S.mgr, 'PUT', `/api/medicines/${S.med}/shelf`, { branchId: S.branch, shelfNo: 'رف', level: 1, slot: 1 })).statusCode).toBe(400);
    expect((await call(S.mgr, 'PUT', `/api/medicines/${S.med}/shelf`, { branchId: S.branch, shelfNo: 'A', level: 0, slot: 1 })).statusCode).toBe(400);
    expect((await call(S.rcv, 'PUT', `/api/medicines/${S.med}/shelf`, { branchId: S.branch, shelfNo: 'Z8', level: 1, slot: 1 })).statusCode).toBe(403);
  });
  it('إزالة المكان', async () => {
    expect((await call(S.mgr, 'DELETE', `/api/medicines/${S.med}/shelf?branchId=${S.branch}`)).statusCode).toBe(200);
    expect((await call(S.ph, 'GET', `/api/medicines/${S.med}/shelf`)).json().items).toHaveLength(0);
  });
});

describe('ربط التقارير بـ Excel', () => {
  it('المصنّف الشامل: فهرس + ورقة لكل تقرير مسموح', async () => {
    const cat = (await call(S.ph, 'GET', '/api/reports/catalog')).json().items;
    const r = await call(S.ph, 'GET', '/api/reports/workbook');
    expect(r.statusCode).toBe(200); expect(r.headers['content-type']).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.rawPayload as any);
    expect(wb.worksheets[0].name).toBe('الفهرس'); expect(wb.worksheets.length).toBe(cat.length + 1);
  });
  it('رابط مباشر يعمل بلا جلسة ويُلغى', async () => {
    const c = await call(S.ph, 'POST', '/api/reports/excel-links', { reportKey: 'inventory', branchId: S.branch });
    expect(c.statusCode).toBe(200);
    const path = c.json().path as string; expect(path).toMatch(/^\/api\/reports\/feed\/[A-Za-z0-9_-]{43}\.csv$/);
    const feed = await app.inject({ method: 'GET', url: path });
    expect(feed.statusCode).toBe(200); expect(feed.headers['content-type']).toContain('text/csv'); expect(feed.body.charCodeAt(0)).toBe(0xfeff); expect(feed.body).toContain('الدواء');
    const xl = await app.inject({ method: 'GET', url: path.replace('.csv', '.xlsx') }); expect(xl.headers['content-type']).toContain('spreadsheetml');
    const mine = (await call(S.ph, 'GET', '/api/reports/excel-links')).json().items; const l = mine.find((x: any) => x.id === c.json().id);
    expect(l.use_count).toBe(2); expect(l).not.toHaveProperty('token_hash');
    expect((await call(S.ph, 'DELETE', `/api/reports/excel-links/${l.id}`)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
  });
  it('رمز غير صالح، ومستخدم آخر لا يلغي رابطاً ليس له', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/reports/feed/abc.csv' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/reports/feed/${'x'.repeat(43)}.csv` })).statusCode).toBe(401);
    const c = (await call(S.ph, 'POST', '/api/reports/excel-links', { reportKey: 'expiring' })).json();
    expect((await call(S.mgr, 'DELETE', `/api/reports/excel-links/${c.id}`)).statusCode).toBe(404);
    await call(S.ph, 'DELETE', `/api/reports/excel-links/${c.id}`);
  });
});

describe('المساعد في كل المنصة', () => {
  const ask = async (message: string, page?: string) => (await call(S.ph, 'POST', '/api/assistant/ask', { message, page })).json();
  it('يجيب عن مكان الدواء على الرف', async () => {
    const r = await ask('وين مكان باراسيتامول؟'); expect(r.tool).toBe('shelf'); expect(r.text).toContain('رف');
    expect(r.links.some((l: any) => l.href.startsWith('/pharmacy-3d?medicine='))).toBe(true);
  });
  it('يشرح الخطوات «كيف…؟» ويوجه للصفحة', async () => {
    const r = await ask('كيف أنشئ تقرير تخلص؟'); expect(r.tool).toBe('howto'); expect(r.links[0].href).toBe('/disposal/new');
    expect((await ask('كيف أربط التقارير بملف Excel؟')).links[0].href).toBe('/reports?excel=1');
  });
  it('يشرح الصفحة الحالية', async () => {
    const r = await ask('اشرح هذه الصفحة', '/reports'); expect(r.tool).toBe('page_help'); expect(r.text).toContain('التقارير');
    expect((await call(S.ph, 'POST', '/api/assistant/ask', { message: 'اشرح هذه الصفحة', page: 'javascript:alert(1)' })).statusCode).toBe(400);
  });
});
